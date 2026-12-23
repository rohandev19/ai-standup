import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '../common/prisma/prisma.service';
import { RedisService } from '../common/redis/redis.service';
import { DateTime } from 'luxon';
import { NotificationsService } from '../notifications/notifications.service';
import { atTime, isWorkingDay, toDateOnly } from '../common/workspace-time';

@Injectable()
export class SchedulerService {
  private readonly logger = new Logger(SchedulerService.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue('ai-summary') private readonly aiSummaryQueue: Queue,
    @InjectQueue('ai-weekly-digest')
    private readonly aiWeeklyDigestQueue: Queue,
    @InjectQueue('email') private readonly emailQueue: Queue,
    private readonly notificationsService: NotificationsService,
    private readonly redis: RedisService,
  ) {}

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

    const workspaces = await this.prisma.workspace.findMany({
      select: {
        id: true,
        timezone: true,
        workingDays: true,
        standupWindowEnd: true,
        lastProcessedDate: true,
        subscriptionTier: true,
      },
    });

    for (const workspace of workspaces) {
      try {
        const now = DateTime.now().setZone(workspace.timezone);
        if (!now.isValid) {
          this.logger.warn(
            `Invalid timezone ${workspace.timezone} for workspace ${workspace.id}`,
          );
          continue;
        }

        // The last run of a day is at 23:55, so the first run after midnight
        // still belongs to the day before: it closes windows that end after 23:55.
        const day = now.minus({ minutes: 5 });
        const workingDays = workspace.workingDays;
        if (!isWorkingDay(day, workingDays)) {
          continue;
        }

        const standupDate = toDateOnly(day);
        const alreadyProcessed =
          workspace.lastProcessedDate?.getTime() === standupDate.getTime();

        if (
          now > atTime(day, workspace.standupWindowEnd) &&
          !alreadyProcessed
        ) {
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
            jsDay === Math.max(...workingDays) &&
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
        }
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

    const workspaces = await this.prisma.workspace.findMany({
      select: {
        id: true,
        name: true,
        timezone: true,
        workingDays: true,
        standupWindowEnd: true,
      },
    });

    for (const workspace of workspaces) {
      try {
        const localTime = DateTime.now().setZone(workspace.timezone);
        if (!localTime.isValid) continue;
        if (!isWorkingDay(localTime, workspace.workingDays)) continue;

        const windowCloseTime = atTime(localTime, workspace.standupWindowEnd);
        const thirtyMinsBefore = windowCloseTime.minus({ minutes: 30 });
        const twentyFiveMinsBefore = windowCloseTime.minus({ minutes: 25 });

        // Check if current time is exactly in the [T-30, T-25) window
        if (localTime >= thirtyMinsBefore && localTime < twentyFiveMinsBefore) {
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
