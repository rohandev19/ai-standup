import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { AiService } from '../ai/ai.service';
import { EventsGateway } from '../events/events.gateway';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { DateTime } from 'luxon';
import { NotificationsService } from '../notifications/notifications.service';
import { toDateOnly } from '../common/workspace-time';

type WeeklyStats = {
  totalEntries: number;
  totalBlockers: number;
  resolvedBlockers: number;
  avgSubmissionRate: number;
  topMissers: string[];
};

@Injectable()
export class SummariesService {
  private readonly logger = new Logger(SummariesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly aiService: AiService,
    private readonly eventsGateway: EventsGateway,
    @InjectQueue('ai-weekly-digest')
    private readonly aiWeeklyDigestQueue: Queue,
    @InjectQueue('ai-summary')
    private readonly aiSummaryQueue: Queue,
    private readonly notificationsService: NotificationsService,
  ) {}

  async generateDailySummary(workspaceId: string, targetDate: Date) {
    const startOfDay = new Date(targetDate);
    startOfDay.setUTCHours(0, 0, 0, 0);

    const standups = await this.prisma.standupEntry.findMany({
      where: {
        workspaceId,
        standupDate: startOfDay,
        status: { not: 'MISSED' },
      },
      include: {
        user: { select: { name: true } },
        blockerFlag: true,
      },
    });

    if (standups.length === 0) {
      this.logger.log(
        `No standups found for workspace ${workspaceId} on ${startOfDay.toISOString()}`,
      );
      return;
    }

    const compiledText = standups
      .map(
        (s) =>
          `[User: ${s.user.name}]\nYesterday: ${s.yesterdayText || '-'}\nToday: ${s.todayText || '-'}\nBlocker: ${s.blockerText || '-'}`,
      )
      .join('\n\n');

    const summaryContent =
      await this.aiService.generateDailySummary(compiledText);

    if (summaryContent) {
      const members = await this.prisma.workspaceMember.findMany({
        where: { workspaceId, isActive: true },
        select: { userId: true, user: { select: { name: true } } },
      });
      const submittedIds = new Set(standups.map((s) => s.userId));
      const missedMembers = members
        .filter((m) => !submittedIds.has(m.userId))
        .map((m) => m.user.name);
      const data = {
        content: summaryContent,
        entryCount: standups.length,
        blockerCount: standups.filter((s) => !!s.blockerFlag).length,
        submissionRate: Math.round(
          (1 - missedMembers.length / (members.length || 1)) * 100,
        ),
        missedMembers,
      };

      const summary = await this.prisma.aiSummary.upsert({
        where: {
          workspaceId_summaryDate: {
            workspaceId,
            summaryDate: startOfDay,
          },
        },
        create: { workspaceId, summaryDate: startOfDay, ...data },
        update: {
          ...data,
          generatedAt: new Date(),
          isManualTrigger: true, // If upserted, it's likely a manual re-trigger
        },
      });

      this.eventsGateway.broadcastToWorkspace(
        workspaceId,
        'summary_ready',
        summary,
      );
      this.logger.log(`Generated DAILY summary for workspace ${workspaceId}`);
      await this.notificationsService.notifyAdmins(
        workspaceId,
        'SUMMARY_READY',
        'Daily Summary Ready',
        `The daily summary for ${startOfDay.toISOString().split('T')[0]} is ready.`,
        summary.id,
      );
      return summary;
    }
  }

  async generateWeeklyDigest(workspaceId: string, targetDate: Date) {
    const endOfPeriod = new Date(targetDate);
    endOfPeriod.setUTCHours(23, 59, 59, 999);

    const startOfPeriod = new Date(endOfPeriod);
    startOfPeriod.setDate(startOfPeriod.getDate() - 6); // 7 days inclusive
    startOfPeriod.setUTCHours(0, 0, 0, 0);

    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: {
        name: true,
        _count: { select: { members: { where: { isActive: true } } } },
      },
    });

    if (!workspace) {
      throw new Error(`Workspace ${workspaceId} not found`);
    }

    const standups = await this.prisma.standupEntry.findMany({
      where: {
        workspaceId,
        standupDate: {
          gte: startOfPeriod,
          lte: endOfPeriod,
        },
      },
      include: {
        user: { select: { name: true } },
        blockerFlag: true,
      },
    });

    // The scheduler adds a MISSED row for everyone who did not submit,
    // so all rows together are what the team was expected to submit.
    const missedCounts = new Map<string, number>();
    for (const s of standups) {
      if (s.status === 'MISSED') {
        missedCounts.set(s.user.name, (missedCounts.get(s.user.name) || 0) + 1);
      }
    }
    const totalEntries = standups.filter((s) => s.status !== 'MISSED').length;
    const stats: WeeklyStats = {
      totalEntries,
      totalBlockers: standups.filter((s) => !!s.blockerFlag).length,
      resolvedBlockers: standups.filter((s) => s.blockerFlag?.isResolved)
        .length,
      avgSubmissionRate: Math.round(
        (totalEntries / (standups.length || 1)) * 100,
      ),
      // Only people who missed more than once
      topMissers: [...missedCounts]
        .filter(([, missed]) => missed > 1)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([name]) => name),
    };

    // Requirement 17.6: Skip AI call if 0 submissions
    if (totalEntries === 0) {
      this.logger.log(
        `0 submissions for workspace ${workspaceId} in the last 7 days. Skipping AI call.`,
      );
      return this.saveWeeklyDigest(
        workspaceId,
        startOfPeriod,
        endOfPeriod,
        'Tidak ada aktivitas standup minggu ini.',
        stats,
      );
    }

    const aiSummaries = await this.prisma.aiSummary.findMany({
      where: {
        workspaceId,
        summaryDate: {
          gte: startOfPeriod,
          lte: endOfPeriod,
        },
      },
      orderBy: { summaryDate: 'asc' },
    });

    // Text formatting
    const dailySummariesText = aiSummaries
      .map((s) => `[${s.summaryDate.toISOString().split('T')[0]}] ${s.content}`)
      .join('\n');

    const blockerLogText = standups
      .filter((s) => !!s.blockerFlag)
      .map(
        (s) =>
          `[${s.standupDate.toISOString().split('T')[0]}] ${s.user.name}: ${s.blockerText} -> ${s.blockerFlag?.severity}`,
      )
      .join('\n');

    const digestContent = await this.aiService.generateWeeklyDigest(
      workspace.name,
      startOfPeriod.toISOString().split('T')[0],
      endOfPeriod.toISOString().split('T')[0],
      workspace._count.members,
      stats.avgSubmissionRate,
      stats.totalBlockers,
      stats.resolvedBlockers,
      stats.topMissers.join(', ') || '-',
      dailySummariesText,
      blockerLogText,
    );

    if (digestContent) {
      return this.saveWeeklyDigest(
        workspaceId,
        startOfPeriod,
        endOfPeriod,
        digestContent,
        stats,
      );
    }
  }

  async saveWeeklyDigest(
    workspaceId: string,
    startOfPeriod: Date,
    endOfPeriod: Date,
    content: string,
    stats: WeeklyStats,
  ) {
    const digest = await this.prisma.weeklyDigest.upsert({
      where: {
        workspaceId_weekStartDate: {
          workspaceId,
          weekStartDate: startOfPeriod,
        },
      },
      create: {
        workspaceId,
        weekStartDate: startOfPeriod,
        weekEndDate: endOfPeriod,
        content,
        ...stats,
      },
      update: { content, ...stats, generatedAt: new Date() },
    });

    this.eventsGateway.broadcastToWorkspace(
      workspaceId,
      'digest_ready',
      digest,
    );
    this.logger.log(
      `Generated/Saved WEEKLY digest for workspace ${workspaceId}`,
    );
    await this.notificationsService.notifyAdmins(
      workspaceId,
      'WEEKLY_DIGEST_READY',
      'Weekly Digest Ready',
      `The weekly digest is ready.`,
      digest.id,
    );
    return digest;
  }

  async saveSummary(workspaceId: string, targetDate: Date, content: string) {
    const startOfDay = new Date(targetDate);
    startOfDay.setUTCHours(0, 0, 0, 0);

    const summary = await this.prisma.aiSummary.upsert({
      where: {
        workspaceId_summaryDate: {
          workspaceId,
          summaryDate: startOfDay,
        },
      },
      create: {
        workspaceId,
        summaryDate: startOfDay,
        content,
        entryCount: 0,
        blockerCount: 0,
        submissionRate: 0,
        missedMembers: [],
      },
      update: {}, // a summary that already exists is better than this message
    });

    this.eventsGateway.broadcastToWorkspace(
      workspaceId,
      'summary_ready',
      summary,
    );
    this.logger.log(`Saved fallback summary for workspace ${workspaceId}`);
    return summary;
  }

  async getSummaries(workspaceId: string, type?: 'DAILY' | 'WEEKLY') {
    if (type === 'WEEKLY') {
      return this.prisma.weeklyDigest.findMany({
        where: { workspaceId },
        orderBy: { weekStartDate: 'desc' },
        take: 10,
      });
    }
    return this.prisma.aiSummary.findMany({
      where: { workspaceId },
      orderBy: { summaryDate: 'desc' },
      take: 30,
    });
  }

  /** Today in the workspace's own time zone. */
  private async today(workspaceId: string) {
    const { timezone } = await this.prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { timezone: true },
    });
    return toDateOnly(DateTime.now().setZone(timezone));
  }

  async dispatchWeeklyDigestJob(workspaceId: string) {
    this.logger.log(
      `Manually dispatching Weekly Digest for workspace ${workspaceId}`,
    );
    return this.aiWeeklyDigestQueue.add('generate-weekly-digest', {
      workspaceId,
      targetDate: await this.today(workspaceId),
    });
  }

  async dispatchDailySummaryJob(workspaceId: string) {
    this.logger.log(
      `Manually dispatching Daily Summary for workspace ${workspaceId}`,
    );
    return this.aiSummaryQueue.add('generate-daily-summary', {
      workspaceId,
      targetDate: await this.today(workspaceId),
    });
  }
}
