import { Test, TestingModule } from '@nestjs/testing';
import { SchedulerService } from './scheduler.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { getQueueToken } from '@nestjs/bullmq';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { DateTime } from 'luxon';
import { NotificationsService } from '../notifications/notifications.service';
import { RedisService } from '../common/redis/redis.service';

describe('SchedulerService', () => {
  let service: SchedulerService;
  let prisma: PrismaService;
  let aiSummaryQueue: any;
  let weeklyQueue: any;
  let emailQueue: any;
  let redis: any;
  let events: EventEmitter2;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        SchedulerService,
        {
          provide: PrismaService,
          useValue: {
            workspace: {
              findMany: jest.fn(),
              update: jest.fn(),
            },
            workspaceMember: { findMany: jest.fn().mockResolvedValue([]) },
            standupEntry: { createMany: jest.fn() },
          },
        },
        {
          provide: RedisService,
          useValue: { set: jest.fn().mockResolvedValue('OK') },
        },
        {
          provide: getQueueToken('ai-summary'),
          useValue: { add: jest.fn() },
        },
        {
          provide: getQueueToken('ai-weekly-digest'),
          useValue: { add: jest.fn() },
        },
        {
          provide: getQueueToken('email'),
          useValue: { add: jest.fn() },
        },
        {
          provide: NotificationsService,
          useValue: {
            sendReminder: jest.fn(),
            createNotification: jest.fn(),
          },
        },
      ],
    }).compile();
    await module.init(); // connects @OnEvent

    service = module.get<SchedulerService>(SchedulerService);
    prisma = module.get<PrismaService>(PrismaService);
    aiSummaryQueue = module.get(getQueueToken('ai-summary'));
    weeklyQueue = module.get(getQueueToken('ai-weekly-digest'));
    emailQueue = module.get(getQueueToken('email'));
    redis = module.get(RedisService);
    events = module.get(EventEmitter2);
  });

  const at = (iso: string) =>
    jest
      .spyOn(DateTime, 'now')
      .mockReturnValue(DateTime.fromISO(iso) as DateTime<true>);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('Window Close Processor', () => {
    it('should skip if not a working day', async () => {
      jest
        .spyOn(DateTime, 'now')
        .mockReturnValue(DateTime.fromISO('2026-08-23T10:00:00.000Z') as any); // Sunday
      (prisma.workspace.findMany as jest.Mock).mockResolvedValue([
        {
          id: 'ws-1',
          timezone: 'UTC',
          workingDays: [1, 2, 3, 4, 5], // Mon-Fri
          standupWindowEnd: '17:00',
          lastProcessedDate: null,
          members: [],
        },
      ]);

      await service.processWindowClose();
      expect(prisma.standupEntry.createMany).not.toHaveBeenCalled();
    });

    it('should process if window is closed and working day', async () => {
      // Mock time to be Friday 18:00 UTC (Window closed)
      jest
        .spyOn(DateTime, 'now')
        .mockReturnValue(DateTime.fromISO('2026-08-21T18:00:00.000Z') as any);

      (prisma.workspace.findMany as jest.Mock).mockResolvedValue([
        {
          id: 'ws-1',
          timezone: 'UTC',
          workingDays: [1, 2, 3, 4, 5], // Mon-Fri
          standupWindowEnd: '17:00',
          lastProcessedDate: null,
        },
      ]);

      // u1 submitted, u2 didn't
      (prisma.workspaceMember.findMany as jest.Mock).mockResolvedValue([
        { userId: 'u2' },
      ]);

      await service.processWindowClose();

      expect(prisma.standupEntry.createMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.arrayContaining([
            expect.objectContaining({ userId: 'u2', status: 'MISSED' }),
          ]),
        }),
      );
      expect(prisma.workspace.update).toHaveBeenCalled();
      expect(aiSummaryQueue.add).toHaveBeenCalledWith(
        'generate-daily-summary',
        expect.any(Object),
        expect.any(Object),
      );
    });

    const jakarta = {
      id: 'ws-1',
      timezone: 'Asia/Jakarta',
      workingDays: [1, 2, 3, 4, 5],
      standupWindowEnd: '11:00',
      lastProcessedDate: null as Date | null,
      subscriptionTier: 'ENTERPRISE',
    };
    const useWorkspace = (changes: Partial<typeof jakarta> = {}) =>
      (prisma.workspace.findMany as jest.Mock).mockResolvedValue([
        { ...jakarta, ...changes },
      ]);

    it('stores the local calendar day and handles it only once', async () => {
      at('2026-12-21T04:05:00.000Z'); // Monday 11:05 in Jakarta
      useWorkspace();
      await service.processWindowClose();

      const monday = new Date('2026-12-21T00:00:00.000Z');
      expect(prisma.workspaceMember.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            user: {
              standupEntries: {
                none: { workspaceId: 'ws-1', standupDate: monday },
              },
            },
          }),
        }),
      );
      expect(prisma.workspace.update).toHaveBeenCalledWith({
        where: { id: 'ws-1' },
        data: { lastProcessedDate: monday },
      });
      expect(aiSummaryQueue.add).toHaveBeenCalledWith(
        'generate-daily-summary',
        { workspaceId: 'ws-1', targetDate: monday },
        { jobId: 'daily-ws-1-2026-12-21' },
      );

      useWorkspace({ lastProcessedDate: monday });
      await service.processWindowClose();
      expect(aiSummaryQueue.add).toHaveBeenCalledTimes(1);
    });

    it('closes a window that ends after the last run of the day', async () => {
      useWorkspace({ standupWindowEnd: '23:57' });
      at('2026-12-21T16:55:00.000Z'); // Monday 23:55
      await service.processWindowClose();
      expect(prisma.workspace.update).not.toHaveBeenCalled();

      at('2026-12-21T17:00:00.000Z'); // Tuesday 00:00
      await service.processWindowClose();
      expect(prisma.workspace.update).toHaveBeenCalledWith({
        where: { id: 'ws-1' },
        data: { lastProcessedDate: new Date('2026-12-21T00:00:00.000Z') },
      });
    });

    it('sends the weekly digest only on the last working day, after the daily summary', async () => {
      useWorkspace();
      at('2026-12-24T04:05:00.000Z'); // Thursday
      await service.processWindowClose();
      expect(weeklyQueue.add).not.toHaveBeenCalled();

      at('2026-12-25T04:05:00.000Z'); // Friday
      await service.processWindowClose();
      expect(weeklyQueue.add).toHaveBeenCalledWith(
        'generate-weekly-digest',
        expect.any(Object),
        { jobId: 'weekly-ws-1-2026-12-25', delay: 600_000 },
      );
    });

    it('tries again on the next run when the queue is down', async () => {
      at('2026-12-21T04:05:00.000Z');
      useWorkspace();
      aiSummaryQueue.add.mockRejectedValueOnce(new Error('Redis is down'));
      await service.processWindowClose();
      expect(prisma.workspace.update).not.toHaveBeenCalled();

      await service.processWindowClose();
      expect(prisma.workspace.update).toHaveBeenCalledTimes(1);
    });
  });

  describe('Letting the database sleep', () => {
    const jakarta = {
      id: 'ws-1',
      name: 'WS1',
      timezone: 'Asia/Jakarta',
      workingDays: [1, 2, 3, 4, 5],
      standupWindowEnd: '11:00',
      lastProcessedDate: null as Date | null,
      subscriptionTier: 'FREE',
    };
    let stored: (typeof jakarta)[];
    let reads: string[];
    let now: DateTime;

    const jakartaTime = (iso: string) =>
      DateTime.fromISO(iso, { zone: 'Asia/Jakarta' });
    /** Runs both crons every 5 minutes, up to and including `end`. */
    const runUntil = async (end: string) => {
      for (; now <= jakartaTime(end); now = now.plus({ minutes: 5 })) {
        jest.setSystemTime(now.toMillis());
        await service.processWindowClose();
        await service.sendSubmissionReminders();
      }
    };
    const closedDays = () =>
      (prisma.workspace.update as jest.Mock).mock.calls.map(
        ([{ where, data }]) =>
          `${where.id} ${data.lastProcessedDate.toISOString().slice(0, 10)}`,
      );

    beforeEach(() => {
      jest.useFakeTimers();
      now = jakartaTime('2026-12-21T00:00'); // Monday
      stored = [{ ...jakarta }];
      reads = [];
      // Copies, because a real query never returns the same object twice
      (prisma.workspace.findMany as jest.Mock).mockImplementation(() => {
        reads.push(
          DateTime.now().setZone('Asia/Jakarta').toFormat('ccc HH:mm'),
        );
        return Promise.resolve(stored.map((workspace) => ({ ...workspace })));
      });
      (prisma.workspace.update as jest.Mock).mockImplementation(
        ({ where, data }) =>
          Promise.resolve(
            Object.assign(
              stored.find(({ id }) => id === where.id)!,
              data,
            ),
          ),
      );
    });
    afterEach(() => jest.useRealTimers());

    it('reads the workspaces a few times a day instead of every 5 minutes', async () => {
      await runUntil('2026-12-21T23:55');

      expect(closedDays()).toEqual(['ws-1 2026-12-21']);
      // The start, the reminder, the close, and otherwise once per 6 hours
      expect(reads).toEqual([
        'Mon 00:00',
        'Mon 06:05',
        'Mon 10:30',
        'Mon 11:05',
        'Mon 17:10',
        'Mon 23:15',
      ]);
    });

    it('follows changed settings and new workspaces on the next run', async () => {
      await runUntil('2026-12-21T07:00');
      stored[0].standupWindowEnd = '08:00';
      stored.push({ ...jakarta, id: 'ws-2', standupWindowEnd: '09:00' });
      events.emit('workspace.schedule_changed');
      await runUntil('2026-12-21T09:05');

      expect(closedDays()).toEqual(['ws-1 2026-12-21', 'ws-2 2026-12-21']);
    });

    it('checks the current settings before it closes a window', async () => {
      await runUntil('2026-12-21T10:00');
      stored[0].standupWindowEnd = '15:00'; // another instance handled this change
      await runUntil('2026-12-21T14:55');
      expect(closedDays()).toEqual([]);

      await runUntil('2026-12-21T15:05');
      expect(closedDays()).toEqual(['ws-1 2026-12-21']);
    });

    it('reads again on the next run when the database did not answer', async () => {
      await runUntil('2026-12-21T07:00');
      stored[0].standupWindowEnd = '08:00';
      events.emit('workspace.schedule_changed');
      (prisma.workspace.findMany as jest.Mock).mockRejectedValueOnce(
        new Error("P1001: Can't reach database server"),
      );
      await expect(runUntil('2026-12-21T07:05')).rejects.toThrow('P1001');
      await runUntil('2026-12-21T08:05');

      expect(closedDays()).toEqual(['ws-1 2026-12-21']);
    });

    it('skips a workspace with broken settings, not the others', async () => {
      stored.unshift(
        { ...jakarta, id: 'bad-zone', timezone: 'Mars/Base' },
        { ...jakarta, id: 'bad-time', standupWindowEnd: 'noon' },
      );
      await runUntil('2026-12-21T11:05');

      expect(closedDays()).toEqual(['ws-1 2026-12-21']);
    });
  });

  describe('Submission Reminder', () => {
    it('should send email reminder 30 mins before window closes', async () => {
      // Window closes 17:00. We are at 16:30.
      jest
        .spyOn(DateTime, 'now')
        .mockReturnValue(DateTime.fromISO('2026-08-21T16:30:00.000Z') as any);

      (prisma.workspace.findMany as jest.Mock).mockResolvedValue([
        {
          id: 'ws-1',
          name: 'WS1',
          timezone: 'UTC',
          workingDays: [1, 2, 3, 4, 5],
          standupWindowEnd: '17:00',
        },
      ]);

      (prisma.workspaceMember.findMany as jest.Mock).mockResolvedValue([
        {
          userId: 'u1',
          isMuted: false,
          user: { email: 'u1@test.com', globalEmailPref: 'IMMEDIATE' },
        },
      ]);

      await service.sendSubmissionReminders();

      expect(emailQueue.add).toHaveBeenCalledWith('send-reminder', {
        email: 'u1@test.com',
        workspaceName: 'WS1',
        minutesRemaining: 30,
      });

      // A second API instance runs the same cron but does not get the lock
      redis.set.mockResolvedValue(null);
      await service.sendSubmissionReminders();
      expect(emailQueue.add).toHaveBeenCalledTimes(1);
    });
  });
});
