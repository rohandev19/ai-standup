import { Injectable } from '@nestjs/common';
import { StandupStatus } from '@prisma/client';
import { DateTime } from 'luxon';
import { PrismaService } from '../common/prisma/prisma.service';

type MemberStreak = {
  userId: string;
  name: string;
  avatarUrl: string | null;
  currentStreak: number;
  needsAttention: boolean;
  totalMissed30d: number;
};

@Injectable()
export class AnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async getSubmissionRate(workspaceId: string, days: number = 30) {
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);

    const [groups, workspace] = await Promise.all([
      this.prisma.standupEntry.groupBy({
        by: ['standupDate', 'status'],
        where: { workspaceId, standupDate: { gte: startDate } },
        _count: { _all: true },
      }),
      this.prisma.workspace.findUniqueOrThrow({
        where: { id: workspaceId },
        select: {
          timezone: true,
          _count: { select: { members: { where: { isActive: true } } } },
        },
      }),
    ]);

    // Once a window closes, everyone who was a member that day has an entry (MISSED included),
    // so a day is measured against its own entries and not against today's team size.
    const byDate = new Map<string, { submitted: number; expected: number }>();
    for (const { standupDate, status, _count } of groups) {
      const date = standupDate.toISOString().split('T')[0];
      const day = byDate.get(date) ?? { submitted: 0, expected: 0 };
      day.expected += _count._all;
      if (status !== StandupStatus.MISSED) day.submitted += _count._all;
      byDate.set(date, day);
    }

    // Today has no MISSED entries until its window closes
    const today = DateTime.now().setZone(workspace.timezone).toISODate();
    const open = today && byDate.get(today);
    if (open) open.expected = Math.max(open.expected, workspace._count.members);

    return [...byDate]
      .map(([date, { submitted, expected }]) => ({
        date,
        rate: Math.round((submitted / expected) * 100),
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  async getBlockerTrend(workspaceId: string, days: number = 30) {
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);

    const blockers = await this.prisma.blockerFlag.findMany({
      where: {
        standupEntry: {
          workspaceId,
          standupDate: { gte: startDate },
        },
      },
      select: {
        severity: true,
        standupEntry: {
          select: { standupDate: true },
        },
      },
    });

    const trend = blockers.reduce(
      (acc, curr) => {
        const date = curr.standupEntry.standupDate.toISOString().split('T')[0];
        if (!acc[date]) {
          acc[date] = { LOW: 0, MEDIUM: 0, HIGH: 0 };
        }
        acc[date][curr.severity] += 1;
        return acc;
      },
      {} as Record<string, any>,
    );

    return Object.entries(trend)
      .map(([date, counts]) => ({
        date,
        ...counts,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  async getMemberStreaks(workspaceId: string): Promise<MemberStreak[]> {
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const members = await this.prisma.workspaceMember.findMany({
      where: { workspaceId, isActive: true },
      select: {
        userId: true,
        user: {
          select: {
            name: true,
            avatarUrl: true,
            standupEntries: {
              where: { workspaceId, standupDate: { gte: thirtyDaysAgo } },
              orderBy: { standupDate: 'desc' },
              select: { status: true },
            },
          },
        },
      },
    });

    const stats = members.map(({ userId, user }) => {
      // Newest first: a streak is how many entries come before the first one of the other kind
      const missed = user.standupEntries.map(
        ({ status }) => status === StandupStatus.MISSED,
      );
      const lengthBefore = (kind: boolean) =>
        missed.includes(kind) ? missed.indexOf(kind) : missed.length;

      return {
        userId,
        name: user.name,
        avatarUrl: user.avatarUrl,
        currentStreak: lengthBefore(true),
        needsAttention: lengthBefore(false) >= 3,
        totalMissed30d: missed.filter(Boolean).length,
      };
    });

    return stats.sort((a, b) => b.currentStreak - a.currentStreak);
  }

  async getHealthScore(workspaceId: string) {
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const [entryCounts, blockerCounts] = await Promise.all([
      this.prisma.standupEntry.groupBy({
        by: ['status'],
        where: { workspaceId, standupDate: { gte: thirtyDaysAgo } },
        _count: { _all: true },
      }),
      this.prisma.blockerFlag.groupBy({
        by: ['isResolved'],
        where: {
          standupEntry: {
            workspaceId,
            standupDate: { gte: thirtyDaysAgo },
          },
        },
        _count: { _all: true },
      }),
    ]);

    // 1. Submission rate over 30 days. MISSED entries are the days people skipped.
    const totalEntries = entryCounts.reduce(
      (total, { _count }) => total + _count._all,
      0,
    );
    const missedEntries =
      entryCounts.find(({ status }) => status === StandupStatus.MISSED)?._count
        ._all ?? 0;
    const submissionRate =
      totalEntries > 0
        ? Math.round((1 - missedEntries / totalEntries) * 100)
        : 100;

    // 2. Blocker resolution rate

    const resolvedBlockers =
      blockerCounts.find(({ isResolved }) => isResolved)?._count._all ?? 0;
    const totalBlockers = blockerCounts.reduce(
      (total, { _count }) => total + _count._all,
      0,
    );

    const resolutionRate =
      totalBlockers > 0
        ? Math.round((resolvedBlockers / totalBlockers) * 100)
        : 100;

    // Weighted score: 60% submission, 40% resolution
    const score = Math.round(submissionRate * 0.6 + resolutionRate * 0.4);

    return {
      score,
      submissionRate,
      resolutionRate,
      totalBlockers,
      resolvedBlockers,
    };
  }
}
