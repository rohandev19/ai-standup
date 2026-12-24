import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DateTime } from 'luxon';
import { atTime, isWorkingDay, toDateOnly } from '../common/workspace-time';

// A blocker is shown as LOW from the start; the AI job replaces this when it has an answer.
const UNRATED_BLOCKER = {
  severity: 'LOW',
  reason: 'Not rated by AI yet',
} as const;

@Injectable()
export class StandupsService {
  private readonly logger = new Logger(StandupsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue('ai-blocker') private aiBlockerQueue: Queue,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async submitStandup(
    workspaceId: string,
    userId: string,
    yesterdayText: string | undefined,
    todayText: string | undefined,
    blockerText: string | undefined,
  ) {
    // 1. Get current date in workspace timezone
    const workspace = await this.prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { timezone: true },
    });
    const today = toDateOnly(DateTime.now().setZone(workspace.timezone));

    // 2. Prevent duplicate submission for the same date (Requirement 5.2)
    const existing = await this.prisma.standupEntry.findUnique({
      where: {
        workspaceId_userId_standupDate: {
          workspaceId,
          userId,
          standupDate: today,
        },
      },
    });

    if (existing && existing.status !== 'MISSED') {
      throw new BadRequestException(
        'You have already submitted a standup for today',
      );
    }

    // 3. Save. An existing entry here is the MISSED one made at window close.
    const status = existing ? 'LATE' : 'SUBMITTED';
    const data = {
      yesterdayText,
      todayText,
      blockerText,
      status,
      submittedAt: new Date(),
      ...(blockerText?.trim() && { blockerFlag: { create: UNRATED_BLOCKER } }),
    } as const;
    const entry = existing
      ? await this.prisma.standupEntry.update({
          where: { id: existing.id },
          data,
        })
      : await this.prisma.standupEntry.create({
          data: { workspaceId, userId, standupDate: today, ...data },
        });

    // 4. Enqueue AI processing if needed
    if (blockerText?.trim()) {
      await this.queueBlockerRating(entry.id, blockerText);
    }

    // 5. Broadcast real-time presence update (Phase 5)
    this.eventEmitter.emit('standup.submitted', {
      workspaceId,
      userId,
      status,
    });

    return entry;
  }

  /** The standup is already saved, so a queue outage is logged, not returned as an error. */
  private async queueBlockerRating(standupId: string, blockerText: string) {
    try {
      await this.aiBlockerQueue.add('extract-blockers', {
        standupId,
        blockerText,
      });
    } catch (error) {
      this.logger.error(
        `AI rating not queued for standup ${standupId}, its blocker stays LOW`,
        error,
      );
    }
  }

  async editStandup(
    workspaceId: string,
    userId: string,
    entryId: string,
    data: { yesterdayText?: string; todayText?: string; blockerText?: string },
  ) {
    const entry = await this.prisma.standupEntry.findUnique({
      where: { id: entryId },
    });
    if (!entry) throw new NotFoundException('Standup entry not found');
    if (entry.workspaceId !== workspaceId || entry.userId !== userId) {
      throw new ForbiddenException('You can only edit your own standup');
    }

    // TODO: Verify if within grace period (Requirement 6.3 - edits allowed before window closes)
    // For now, we allow simple edits. If blocker text changes, we might need to re-run AI.
    const blockerChanged =
      data.blockerText !== undefined && data.blockerText !== entry.blockerText;
    const newBlocker = blockerChanged && data.blockerText?.trim();

    const updated = await this.prisma.$transaction(async (tx) => {
      if (blockerChanged) {
        await tx.blockerFlag.deleteMany({
          where: { standupEntryId: entryId },
        });
      }
      return tx.standupEntry.update({
        where: { id: entryId },
        data: {
          ...data,
          ...(newBlocker && { blockerFlag: { create: UNRATED_BLOCKER } }),
          status: entry.status === 'MISSED' ? 'LATE' : entry.status,
          editedAt: new Date(),
        },
      });
    });

    if (newBlocker) {
      await this.queueBlockerRating(entryId, data.blockerText!);
    }

    return updated;
  }

  async getDashboardState(workspaceId: string) {
    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      include: {
        members: {
          where: { isActive: true },
          include: {
            user: {
              select: { id: true, name: true, avatarUrl: true },
            },
          },
        },
      },
    });

    if (!workspace) throw new NotFoundException('Workspace not found');

    const localTime = DateTime.now().setZone(workspace.timezone);
    const today = toDateOnly(localTime);

    const [standups, aiSummary] = await Promise.all([
      this.prisma.standupEntry.findMany({
        where: {
          workspaceId,
          standupDate: today,
        },
        include: {
          blockerFlag: true,
        },
      }),
      this.prisma.aiSummary.findUnique({
        where: {
          workspaceId_summaryDate: {
            workspaceId,
            summaryDate: today,
          },
        },
        select: { content: true },
      }),
    ]);

    let windowStatus: 'open' | 'closed' = 'closed';
    let windowRemaining = '0m';
    let windowEnded = false; // stays false on days off and before the window opens

    if (isWorkingDay(localTime, workspace.workingDays)) {
      const windowStartTime = atTime(localTime, workspace.standupWindowStart);
      const windowEndTime = atTime(localTime, workspace.standupWindowEnd);
      windowEnded = localTime > windowEndTime;

      if (localTime >= windowStartTime && !windowEnded) {
        windowStatus = 'open';
        const diffInMinutes = windowEndTime.diff(localTime, 'minutes').minutes;
        if (diffInMinutes > 60) {
          const hours = Math.floor(diffInMinutes / 60);
          const mins = Math.floor(diffInMinutes % 60);
          windowRemaining = `${hours}h ${mins}m`;
        } else {
          windowRemaining = `${Math.floor(diffInMinutes)}m`;
        }
      }
    }

    // Map members to their status
    const entryByUser = new Map(standups.map((s) => [s.userId, s]));
    const members = workspace.members.map((member) => {
      const entry = entryByUser.get(member.userId);
      let status = 'not_yet';
      let time = null;
      let yesterday = null;
      let todayText = null;
      let blocker = null;

      if (entry) {
        // LATE must stay distinct from SUBMITTED: the dashboard colors them
        // differently (green vs amber) per the shared status palette.
        status =
          entry.status === 'MISSED'
            ? 'missed'
            : entry.status === 'LATE'
              ? 'late'
              : 'submitted';
        if (entry.submittedAt && status !== 'missed') {
          time = DateTime.fromJSDate(entry.submittedAt)
            .setZone(workspace.timezone)
            .toFormat('HH:mm');
        }
        yesterday = entry.yesterdayText;
        todayText = entry.todayText;
        if (entry.blockerFlag) {
          blocker = {
            id: entry.blockerFlag.id,
            text: entry.blockerText,
            severity: entry.blockerFlag.severity,
            isResolved: entry.blockerFlag.isResolved,
          };
        }
      } else if (windowEnded) {
        status = 'missed';
      }

      return {
        id: member.userId,
        name: member.user.name,
        avatarUrl: member.user.avatarUrl,
        status,
        time,
        yesterday,
        today: todayText,
        blocker,
      };
    });

    return {
      stats: {
        submitted: members.filter(
          (m) => m.status === 'submitted' || m.status === 'late',
        ).length,
        totalMembers: workspace.members.length,
        activeBlockers: members.filter(
          (m) => m.blocker && !m.blocker.isResolved,
        ).length,
        windowStatus,
        windowRemaining,
      },
      members,
      aiSummary: aiSummary?.content || null,
    };
  }

  async getWorkspaceStandups(workspaceId: string, dateStr: string) {
    const date = new Date(dateStr);
    date.setUTCHours(0, 0, 0, 0);

    return this.prisma.standupEntry.findMany({
      where: {
        workspaceId,
        standupDate: date,
      },
      include: {
        user: { select: { id: true, name: true, avatarUrl: true } },
        blockerFlag: true,
      },
      orderBy: { submittedAt: 'desc' },
    });
  }

  async resolveBlocker(
    workspaceId: string,
    blockerId: string,
    resolvedByUserId: string,
  ) {
    const blocker = await this.prisma.blockerFlag.findUnique({
      where: { id: blockerId },
      include: { standupEntry: true },
    });

    if (!blocker) {
      throw new NotFoundException('Blocker not found');
    }

    if (blocker.standupEntry.workspaceId !== workspaceId) {
      throw new ForbiddenException('Blocker does not belong to this workspace');
    }

    if (blocker.isResolved) {
      throw new BadRequestException('Blocker is already resolved');
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.blockerFlag.update({
        where: { id: blockerId },
        data: {
          isResolved: true,
          resolvedById: resolvedByUserId,
          resolvedAt: new Date(),
        },
      });

      await tx.auditLog.create({
        data: {
          workspaceId,
          userId: resolvedByUserId,
          action: 'blocker.resolved',
          entityType: 'BlockerFlag',
          entityId: blockerId,
          metadataJson: {
            standupEntryId: blocker.standupEntryId,
          },
        },
      });

      return updated;
    });
  }

  async getUserStandups(workspaceId: string, userId: string) {
    return this.prisma.standupEntry.findMany({
      where: {
        workspaceId,
        userId,
      },
      orderBy: { standupDate: 'desc' },
      take: 30, // Get the last 30 days of standups
    });
  }
}
