import { Global, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ExpressAdapter } from '@bull-board/express';
import { BullBoardModule } from '@bull-board/nestjs';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { EmailProcessor } from './processors/email.processor';

import { queueAdminAuthMiddleware } from './queue-auth.middleware';
import { DEFAULT_JOB_OPTIONS, REDIS_CONNECTION } from './queue-options';

console.log('[QueuesModule] Redis connection config:', {
  host: REDIS_CONNECTION.host,
  port: REDIS_CONNECTION.port,
  hasTLS: !!REDIS_CONNECTION.tls,
  hasPassword: !!REDIS_CONNECTION.password,
});

// Global, so each queue is registered here only: every registerQueue() call opens
// one more Redis connection, even for a queue that already exists.
@Global()
@Module({
  imports: [
    BullModule.forRoot({
      connection: REDIS_CONNECTION,
      defaultJobOptions: DEFAULT_JOB_OPTIONS,
    }),
    BullModule.registerQueue({
      name: 'email',
    }),
    BullModule.registerQueue({
      name: 'ai-summary',
    }),
    BullModule.registerQueue({
      name: 'ai-blocker',
    }),
    BullModule.registerQueue({
      name: 'ai-weekly-digest',
    }),
    BullBoardModule.forRoot({
      route: '/admin/queues',
      adapter: ExpressAdapter,
      middleware: [queueAdminAuthMiddleware],
    }),
    BullBoardModule.forFeature({
      name: 'email',
      adapter: BullMQAdapter,
    }),
    BullBoardModule.forFeature({
      name: 'ai-summary',
      adapter: BullMQAdapter,
    }),
    BullBoardModule.forFeature({
      name: 'ai-blocker',
      adapter: BullMQAdapter,
    }),
    BullBoardModule.forFeature({
      name: 'ai-weekly-digest',
      adapter: BullMQAdapter,
    }),
  ],
  providers: [EmailProcessor],
  exports: [BullModule],
})
export class QueuesModule {}
