import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { QueuesModule } from './queues/queues.module';
import { PrismaModule } from './common/prisma/prisma.module';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { RedisModule } from './common/redis/redis.module';
import { WorkspacesModule } from './workspaces/workspaces.module';
import { TeamsModule } from './teams/teams.module';
import { EventsModule } from './events/events.module';
import { AiModule } from './ai/ai.module';
import { StandupsModule } from './standups/standups.module';
import { SummariesModule } from './summaries/summaries.module';
import { SchedulerModule } from './scheduler/scheduler.module';
import { NotificationsModule } from './notifications/notifications.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { BillingModule } from './billing/billing.module';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { RequestIdMiddleware } from './common/middleware/request-id.middleware';
import { requestTracker } from './common/guards/request-tracker';
import { Request } from 'express';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        genReqId: (req: Request) => (req as any).id,
        customProps: (req: Request, res) => ({
          reqId: (req as any).id,
        }),
        transport:
          process.env.NODE_ENV !== 'production'
            ? { target: 'pino-pretty', options: { colorize: true } }
            : undefined,
        redact: [
          'req.headers.authorization',
          'req.headers.cookie',
          'res.headers["set-cookie"]',
          'req.body.password',
          'req.body.currentPassword',
          'req.body.newPassword',
        ],
      },
    }),
    RedisModule,
    PrismaModule,
    QueuesModule,
    UsersModule,
    AuthModule,
    WorkspacesModule,
    TeamsModule,
    EventsModule,
    AiModule,
    StandupsModule,
    SummariesModule,
    SchedulerModule,
    NotificationsModule,
    AnalyticsModule,
    BillingModule,
    EventEmitterModule.forRoot(),
    ThrottlerModule.forRoot({
      getTracker: requestTracker,
      throttlers: [
        {
          ttl: 60000,
          limit: 100,
        },
      ],
    }),
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: 'APP_GUARD',
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestIdMiddleware).forRoutes('*');
  }
}
