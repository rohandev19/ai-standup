import { Test, TestingModule } from '@nestjs/testing';
import { StandupsService } from './standups.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { getQueueToken } from '@nestjs/bullmq';
import { BadRequestException } from '@nestjs/common';
import { Queue } from 'bullmq';
import { EventsGateway } from '../events/events.gateway';
import { EventEmitter2 } from '@nestjs/event-emitter';

describe('StandupsService', () => {
  let service: StandupsService;
  let prisma: PrismaService;
  let queue: jest.Mocked<Pick<Queue, 'add'>>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        StandupsService,
        {
          provide: PrismaService,
          useValue: {
            standupEntry: {
              findUnique: jest.fn(),
              create: jest.fn(),
              update: jest.fn(),
              findMany: jest.fn(),
            },
            blockerFlag: {
              deleteMany: jest.fn(),
            },
            workspace: {
              findUnique: jest.fn(),
              findUniqueOrThrow: jest
                .fn()
                .mockResolvedValue({ timezone: 'UTC' }),
            },
            aiSummary: {
              findUnique: jest.fn(),
            },
          },
        },
        {
          provide: getQueueToken('ai-blocker'),
          useValue: {
            add: jest.fn(),
          },
        },
        {
          provide: EventsGateway,
          useValue: {
            broadcastToWorkspace: jest.fn(),
          },
        },
        {
          provide: EventEmitter2,
          useValue: {
            emit: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<StandupsService>(StandupsService);
    prisma = module.get<PrismaService>(PrismaService);
    prisma.$transaction = jest.fn((run) => run(prisma)) as any;
    queue = module.get(getQueueToken('ai-blocker'));
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('submitStandup', () => {
    it('should throw if standup already exists for today', async () => {
      (prisma.standupEntry.findUnique as jest.Mock).mockResolvedValue({
        id: 'exists',
      });
      await expect(
        service.submitStandup('ws-1', 'user-1', 'y', 't', 'b'),
      ).rejects.toThrow(BadRequestException);
    });

    it('should create and enqueue AI if blocker exists', async () => {
      (prisma.standupEntry.findUnique as jest.Mock).mockResolvedValue(null);
      (prisma.standupEntry.create as jest.Mock).mockResolvedValue({
        id: 'new-id',
        blockerText: 'b',
      });

      await service.submitStandup('ws-1', 'user-1', 'y', 't', 'blocker');
      expect(queue.add).toHaveBeenCalledWith('extract-blockers', {
        standupId: 'new-id',
        blockerText: 'blocker',
      });
    });

    it('keeps a late standup LATE and shows its blocker before the AI has rated it', async () => {
      (prisma.standupEntry.findUnique as jest.Mock).mockResolvedValue({
        id: 'missed-id',
        status: 'MISSED',
      });
      (prisma.standupEntry.update as jest.Mock).mockResolvedValue({
        id: 'missed-id',
      });

      await service.submitStandup('ws-1', 'user-1', 'y', 't', 'blocker');
      expect(prisma.standupEntry.update).toHaveBeenCalledWith({
        where: { id: 'missed-id' },
        data: expect.objectContaining({
          status: 'LATE',
          blockerFlag: { create: expect.objectContaining({ severity: 'LOW' }) },
        }),
      });
    });

    it('does not fail a saved standup when the queue is down', async () => {
      (prisma.standupEntry.findUnique as jest.Mock).mockResolvedValue(null);
      (prisma.standupEntry.create as jest.Mock).mockResolvedValue({
        id: 'new-id',
      });
      queue.add.mockRejectedValue(new Error('Connection is closed.'));

      await expect(
        service.submitStandup('ws-1', 'user-1', 'y', 't', 'blocker'),
      ).resolves.toEqual({ id: 'new-id' });
    });

    it('uses the calendar day of the workspace, not of UTC', async () => {
      jest.useFakeTimers({ now: new Date('2026-12-20T17:30:00Z') }); // 00:30 on the 21st in Jakarta
      (prisma.workspace.findUniqueOrThrow as jest.Mock).mockResolvedValue({
        timezone: 'Asia/Jakarta',
      });
      (prisma.standupEntry.findUnique as jest.Mock).mockResolvedValue(null);
      (prisma.standupEntry.create as jest.Mock).mockResolvedValue({
        id: 'new-id',
      });

      await service.submitStandup('ws-1', 'user-1', 'y', 't', '');
      jest.useRealTimers();
      expect(prisma.standupEntry.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          standupDate: new Date('2026-12-21T00:00:00Z'),
        }),
      });
    });

    it('should create and NOT enqueue AI if no blocker', async () => {
      (prisma.standupEntry.findUnique as jest.Mock).mockResolvedValue(null);
      (prisma.standupEntry.create as jest.Mock).mockResolvedValue({
        id: 'new-id',
      });

      await service.submitStandup('ws-1', 'user-1', 'y', 't', '');
      expect(queue.add).not.toHaveBeenCalled();
    });
  });

  describe('editStandup', () => {
    const entry = {
      id: 'entry-1',
      workspaceId: 'ws-1',
      userId: 'user-1',
      status: 'LATE',
      blockerText: 'waiting on API keys',
    };
    beforeEach(() => {
      (prisma.standupEntry.findUnique as jest.Mock).mockResolvedValue(entry);
    });

    it('leaves status and blocker alone when only other text changes', async () => {
      await service.editStandup('ws-1', 'user-1', 'entry-1', {
        todayText: 'new plan',
        blockerText: entry.blockerText,
      });
      expect(prisma.standupEntry.update).toHaveBeenCalledWith({
        where: { id: 'entry-1' },
        data: expect.objectContaining({ status: 'LATE' }),
      });
      expect(prisma.blockerFlag.deleteMany).not.toHaveBeenCalled();
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('removes the flag when the blocker is cleared', async () => {
      await service.editStandup('ws-1', 'user-1', 'entry-1', {
        blockerText: '',
      });
      expect(prisma.blockerFlag.deleteMany).toHaveBeenCalledWith({
        where: { standupEntryId: 'entry-1' },
      });
      expect(queue.add).not.toHaveBeenCalled();
    });
  });

  describe('getDashboardState', () => {
    const workspace = {
      id: 'ws-1',
      timezone: 'UTC',
      workingDays: [1, 2, 3, 4, 5, 6, 7],
      standupWindowStart: '00:00',
      standupWindowEnd: '23:59',
      members: [
        {
          userId: 'u-on-time',
          user: { id: 'u-on-time', name: 'A', avatarUrl: null },
        },
        {
          userId: 'u-late',
          user: { id: 'u-late', name: 'B', avatarUrl: null },
        },
        {
          userId: 'u-pending',
          user: { id: 'u-pending', name: 'C', avatarUrl: null },
        },
      ],
    };

    afterEach(() => {
      jest.useRealTimers();
    });

    beforeEach(() => {
      // Mid-morning on a weekday so the 00:00-23:59 window is deterministically open.
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      jest.setSystemTime(new Date('2026-10-21T10:00:00Z'));
      (prisma.workspace.findUnique as jest.Mock).mockResolvedValue(workspace);
      (prisma.aiSummary.findUnique as jest.Mock).mockResolvedValue(null);
      (prisma.standupEntry.findMany as jest.Mock).mockResolvedValue([
        {
          userId: 'u-on-time',
          status: 'SUBMITTED',
          submittedAt: new Date(),
          blockerText: null,
          blockerFlag: null,
        },
        {
          userId: 'u-late',
          status: 'LATE',
          submittedAt: new Date(),
          blockerText: 'waiting on API keys',
          blockerFlag: { id: 'bf-1', severity: 'MEDIUM', isResolved: false },
        },
      ]);
    });

    it('keeps LATE distinct from SUBMITTED', async () => {
      const state = await service.getDashboardState('ws-1');
      const byId = Object.fromEntries(state.members.map((m) => [m.id, m]));
      expect(byId['u-on-time'].status).toBe('submitted');
      expect(byId['u-late'].status).toBe('late');
      expect(byId['u-pending'].status).toBe('not_yet');
    });

    it('does not count MISSED entries as submitted', async () => {
      (prisma.standupEntry.findMany as jest.Mock).mockResolvedValue([
        { userId: 'u-on-time', status: 'MISSED', submittedAt: new Date() },
        { userId: 'u-late', status: 'LATE', submittedAt: new Date() },
      ]);
      const state = await service.getDashboardState('ws-1');
      expect(state.stats.submitted).toBe(1);
      expect(state.members[0]).toMatchObject({ status: 'missed', time: null });
    });

    it.each([
      ['before the window opens', '2026-10-21T07:59:00Z', 'not_yet'],
      ['after the window closes', '2026-10-21T11:01:00Z', 'missed'],
      ['on a day off', '2026-10-25T10:00:00Z', 'not_yet'],
    ])('shows people without an entry %s', async (_when, now, status) => {
      jest.setSystemTime(new Date(now));
      (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
        ...workspace,
        workingDays: [1, 2, 3, 4, 5],
        standupWindowStart: '08:00',
        standupWindowEnd: '11:00',
      });
      (prisma.standupEntry.findMany as jest.Mock).mockResolvedValue([]);
      const state = await service.getDashboardState('ws-1');
      expect(state.stats.windowStatus).toBe('closed');
      expect(state.members.map((m) => m.status)).toEqual([
        status,
        status,
        status,
      ]);
    });

    it('exposes the real blocker severity instead of assuming HIGH', async () => {
      const state = await service.getDashboardState('ws-1');
      const late = state.members.find((m) => m.id === 'u-late');
      expect(late?.blocker).toMatchObject({ severity: 'MEDIUM' });
    });

    it('scopes standup and summary queries to the requested workspace', async () => {
      await service.getDashboardState('ws-1');

      expect(prisma.standupEntry.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ workspaceId: 'ws-1' }),
        }),
      );

      expect(prisma.aiSummary.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            workspaceId_summaryDate: expect.objectContaining({
              workspaceId: 'ws-1',
            }),
          },
        }),
      );
    });
  });
});
