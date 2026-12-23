import { Module } from '@nestjs/common';
import { StandupsService } from './standups.service';
import { StandupsController } from './standups.controller';
import { AiBlockerProcessor } from '../queues/processors/ai-blocker.processor';
import { AiModule } from '../ai/ai.module';
import { EventsModule } from '../events/events.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [AiModule, EventsModule, NotificationsModule],
  providers: [StandupsService, AiBlockerProcessor],
  controllers: [StandupsController],
})
export class StandupsModule {}
