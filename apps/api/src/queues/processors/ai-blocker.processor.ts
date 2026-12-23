import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AiService } from '../../ai/ai.service';
import { EventsGateway } from '../../events/events.gateway';
import { NotificationsService } from '../../notifications/notifications.service';
import { WORKER_OPTIONS } from '../queue-options';

@Processor('ai-blocker', WORKER_OPTIONS)
export class AiBlockerProcessor extends WorkerHost {
  private readonly logger = new Logger(AiBlockerProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly aiService: AiService,
    private readonly eventsGateway: EventsGateway,
    private readonly notificationsService: NotificationsService,
  ) {
    super();
  }

  /**
   * Replaces the LOW placeholder made on submit with the severity from the AI.
   * An AI failure throws, so BullMQ retries; the blocker stays visible as LOW meanwhile.
   */
  async process(
    job: Job<{ standupId: string; blockerText: string }, any, string>,
  ): Promise<void> {
    const { standupId, blockerText } = job.data;
    this.logger.log(
      `Processing ai-blocker job ${job.id} for standup ${standupId}`,
    );

    const rating = await this.aiService.extractBlockers(blockerText);
    if (!rating) return;

    const entry = await this.prisma.standupEntry.findUnique({
      where: { id: standupId },
      select: { workspaceId: true, blockerText: true },
    });
    // The text changed while this job waited. An edit queues its own job.
    if (!entry || entry.blockerText !== blockerText) return;

    const data = {
      severity: rating.severity,
      reason: rating.reason.slice(0, 500), // column limit
    };
    const blockerFlag = await this.prisma.blockerFlag.upsert({
      where: { standupEntryId: standupId },
      create: { standupEntryId: standupId, ...data },
      update: data,
    });

    this.eventsGateway.broadcastToWorkspace(
      entry.workspaceId,
      'blocker_alert',
      blockerFlag,
    );
    if (blockerFlag.severity === 'HIGH') {
      await this.notificationsService.notifyAdmins(
        entry.workspaceId,
        'BLOCKER_ALERT',
        'High Severity Blocker Detected',
        `A new HIGH severity blocker was reported.`,
        blockerFlag.id,
      );
    }
  }
}
