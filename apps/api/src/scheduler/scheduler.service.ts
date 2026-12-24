import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { RedisService } from '../common/redis/redis.service';
import { DateTime } from 'luxon';
import { NotificationsService } from '../notifications/notifications.service';
import { atTime, isWorkingDay, toDateOnly } from '../common/workspace-time';

const SCHEDULE_FIELDS = {
  id: true,
  name: true,
  timezone: true,
  workingDays: true,
  standupWindowEnd: true,
  lastProcessedDate: true,
  subscriptionTier: true,
} satisfies Prisma.WorkspaceSelect;

type ScheduledWorkspace = Prisma.WorkspaceGetPayload<{
  select: typeof SCHEDULE_FIELDS;
}>;

/** Edits made directly in the database are noticed after this long at most. */
const SCHEDULE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/** The day whose standup window is over but not processed yet, if any. */
function dayToClose(workspace: ScheduledWorkspace): DateTime | null {
  const now = DateTime.now().setZone(workspace.timezone);
  // The last run of a day is at 23:55, so the first run after midnight
  // still belongs to the day before: it closes windows that end after 23:55.
  const day = now.minus({ minutes: 5 });
  const isDue =
    isWorkingDay(day, workspace.workingDays) &&
    now > atTime(day, workspace.standupWindowEnd) &&
    workspace.lastProcessedDate?.getTime() !== toDateOnly(day).getTime();
  return isDue ? day : null;
}

/** The local time, in the one run that falls 30 to 25 minutes before the window ends. */
function reminderTime(workspace: ScheduledWorkspace): DateTime | null {
  const now = DateTime.now().setZone(workspace.timezone);
  const end = atTime(now, workspace.standupWindowEnd);
  const isDue =
    isWorkingDay(now, workspace.workingDays) &&
    now >= end.minus({ minutes: 30 }) &&
    now < end.minus({ minutes: 25 });
  return isDue ? now : null;
}

@Injectable()
export class SchedulerService {
  private readonly logger = new Logger(SchedulerService.name);

  // Neon charges for a database until it has been idle for 5 minutes, and the crons
  // below run every 5 minutes. They look at this copy first, so that the database
  // can sleep while nothing is due.
  private schedule: ScheduledWorkspace[] = [];
  private loadedAt = 0;
  private changedAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue('ai-summary') private readonly aiSummaryQueue: Queue,
    @InjectQueue('ai-weekly-digest')
    private readonly aiWeeklyDigestQueue: Queue,
    @InjectQueue('email') private readonly emailQueue: Queue,
    private readonly notificationsService: NotificationsService,
    private readonly redis: RedisService,
  ) {}

  // shortcut: only the API instance that saved the change hears this and acts on time,
  // the others notice within SCHEDULE_MAX_AGE_MS. Use Redis if instances are often replaced.
  @OnEvent('workspace.schedule_changed')
  onScheduleChanged() {
    this.changedAt = Date.now();
  }

  private async loadSchedule() {
    const startedAt = Date.now(); // a change during the query must count as newer
    const workspaces = await this.prisma.workspace.findMany({
      select: SCHEDULE_FIELDS,
    });
    this.schedule = workspaces.filter(({ id, timezone, standupWindowEnd }) => {
      const end = DateTime.fromFormat(standupWindowEnd, 'H:mm', {
        zone: timezone,
      });
      if (!end.isValid) {
        this.logger.warn(
          `Skipping workspace ${id}, invalid window end ${standupWindowEnd} ${timezone}`,
        );
      }
      return end.isValid;
    });
    this.loadedAt = startedAt;
    return this.schedule;
  }

  /** All workspaces, fresh from the database, or none while nothing can be due. */
  private async workspacesToCheck(
    due: (workspace: ScheduledWorkspace) => DateTime | null,
  ) {
    const isOutdated =
      this.loadedAt <= this.changedAt ||
      Date.now() - this.loadedAt > SCHEDULE_MAX_AGE_MS;
    return isOutdated || this.schedule.some((workspace) => due(workspace))
      ? this.loadSchedule()
      : [];
  }

  /** Active members without any standup entry on `day`. */
  private membersWithoutEntry(workspaceId: string, day: Date) {
    return this.prisma.workspaceMember.findMany({
      where: {
        workspaceId,
        isActive: true,
        user: { standupEntries: { none: { workspaceId, standupDate: day } } },
      },
      select: {
        userId: true,
        isMuted: true,
        user: { select: { email: true, globalEmailPref: true } },
      },
    });
  }

  // Window Close Processor - Runs every 5 minutes (Phase 4.4)
  @Cron('*/5 * * * *')
  async processWindowClose() {
    this.logger.log('CRON: Running Window Close Processor');

    for (const workspace of await this.workspacesToCheck(dayToClose)) {
      try {
        const day = dayToClose(workspace);
        if (!day) continue;

        const standupDate = toDateOnly(day);
        const dateString = day.toISODate();
        this.logger.log(
          `Window closed for workspace ${workspace.id} on ${dateString}`,
        );

        // 1. Create MISSED entries for active members who haven't submitted
        const missedMembers = await this.membersWithoutEntry(
          workspace.id,
          standupDate,
        );
        if (missedMembers.length > 0) {
          await this.prisma.standupEntry.createMany({
            data: missedMembers.map((m) => ({
              workspaceId: workspace.id,
              userId: m.userId,
              standupDate,
              status: 'MISSED',
              submittedAt: new Date(), // UTC time of execution
            })),
            skipDuplicates: true,
          });
        }

        // The jobId makes a second API instance, or a retry on the next run,
        // reuse the job that is already queued for this day.
        const jobData = {
          workspaceId: workspace.id,
          targetDate: standupDate,
        };
        const jobSuffix = `${workspace.id}-${dateString}`;

        // 2. Dispatch AI Summary job (PRO and ENTERPRISE only)
        if (workspace.subscriptionTier !== 'FREE') {
          await this.aiSummaryQueue.add('generate-daily-summary', jobData, {
            jobId: `daily-${jobSuffix}`,
          });
        }

        // 3. Dispatch the Weekly Digest on the last working day of the week
        const jsDay = day.weekday % 7;
        if (
          jsDay === Math.max(...workspace.workingDays) &&
          workspace.subscriptionTier === 'ENTERPRISE'
        ) {
          this.logger.log(
            `Dispatching Weekly Digest for workspace ${workspace.id}`,
          );
          await this.aiWeeklyDigestQueue.add(
            'generate-weekly-digest',
            jobData,
            {
              jobId: `weekly-${jobSuffix}`,
              delay: 10 * 60 * 1000, // the digest reads today's summary, so let it finish first
            },
          );
        }

        // 4. Last, so that a failure above is retried on the next run
        await this.prisma.workspace.update({
          where: { id: workspace.id },
          data: { lastProcessedDate: standupDate },
        });
        workspace.lastProcessedDate = standupDate; // the copy in memory
      } catch (error) {
        this.logger.error(
          `Error processing window close for workspace ${workspace.id}`,
          error,
        );
      }
    }
  }

  // Submission Reminder Processor - Runs every 5 minutes (Phase 4.5)
  @Cron('*/5 * * * *')
  async sendSubmissionReminders() {
    this.logger.log('CRON: Running Submission Reminder Processor');

    for (const workspace of await this.workspacesToCheck(reminderTime)) {
      try {
        const localTime = reminderTime(workspace);
        if (!localTime) continue;

        // Every API instance runs this cron; only the first one sends.
        const isFirst = (await this.redis.set(
          `standup-reminder:${workspace.id}:${localTime.toISODate()}`,
          '1',
          'EX',
          3600,
          'NX',
        )) as 'OK' | null;
        if (!isFirst) continue;

        const membersToRemind = await this.membersWithoutEntry(
          workspace.id,
          toDateOnly(localTime),
        );

        for (const member of membersToRemind) {
          // In-app notification
          await this.notificationsService.createNotification(
            member.userId,
            'SUBMISSION_REMINDER',
            'Standup Reminder',
            `Your standup for ${workspace.name} is due in 30 minutes!`,
            workspace.id,
          );

          // Email check
          if (!member.isMuted && member.user.globalEmailPref !== 'OFF') {
            await this.emailQueue.add('send-reminder', {
              email: member.user.email,
              workspaceName: workspace.name,
              minutesRemaining: 30,
            });
          }
        }
      } catch (error) {
        this.logger.error(
          `Error sending reminders for workspace ${workspace.id}`,
          error,
        );
      }
    }
  }
}
