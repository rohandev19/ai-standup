import { Test, TestingModule } from '@nestjs/testing';
import { SummariesService } from './summaries.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { AiService } from '../ai/ai.service';
import { EventsGateway } from '../events/events.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { getQueueToken } from '@nestjs/bullmq';

describe('SummariesService', () => {
  let service: SummariesService;
  let prismaService: PrismaService;
  let aiService: AiService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SummariesService,
        {
          provide: PrismaService,
          useValue: {
            standupEntry: { findMany: jest.fn() },
            aiSummary: { upsert: jest.fn(), findMany: jest.fn() },
            weeklyDigest: { upsert: jest.fn() },
            workspace: {
              findUnique: jest.fn(),
              findUniqueOrThrow: jest.fn(),
            },
            workspaceMember: { findMany: jest.fn().mockResolvedValue([]) },
          },
        },
        {
          provide: AiService,
          useValue: {
            generateDailySummary: jest.fn(),
            generateWeeklyDigest: jest.fn(),
          },
        },
        {
          provide: EventsGateway,
          useValue: { broadcastToWorkspace: jest.fn() },
        },
        {
          provide: NotificationsService,
          useValue: { notifyAdmins: jest.fn() },
        },
        {
          provide: getQueueToken('ai-summary'),
          useValue: { add: jest.fn() },
        },
        {
          provide: getQueueToken('ai-weekly-digest'),
          useValue: { add: jest.fn() },
        },
      ],
    }).compile();

    service = module.get<SummariesService>(SummariesService);
    prismaService = module.get<PrismaService>(PrismaService);
    aiService = module.get<AiService>(AiService);
  });

  describe('generateDailySummary', () => {
    it('skips AI call when there are 0 entries', async () => {
      jest.spyOn(prismaService.standupEntry, 'findMany').mockResolvedValue([]);
      const aiSpy = jest.spyOn(aiService, 'generateDailySummary');

      const result = await service.generateDailySummary('ws-1', new Date());

      expect(aiSpy).not.toHaveBeenCalled();
      expect(result).toBeUndefined();
    });

    it('uses upsert to overwrite existing daily summary on regeneration', async () => {
      jest.spyOn(prismaService.standupEntry, 'findMany').mockResolvedValue([
        {
          id: '1',
          yesterdayText: 'A',
          todayText: 'B',
          blockerText: 'C',
          user: { name: 'User 1' },
        } as any,
      ]);
      jest
        .spyOn(aiService, 'generateDailySummary')
        .mockResolvedValue('Mocked summary content');

      const upsertSpy = jest
        .spyOn(prismaService.aiSummary, 'upsert')
        .mockResolvedValue({ id: 'summary-1' } as any);

      await service.generateDailySummary('ws-1', new Date());

      expect(upsertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.any(Object),
          update: expect.any(Object),
          create: expect.any(Object),
        }),
      );
    });

    it('saves who did not submit and the real submission rate', async () => {
      jest
        .spyOn(prismaService.standupEntry, 'findMany')
        .mockResolvedValue([{ userId: 'u1', user: { name: 'Ana' } } as any]);
      (prismaService.workspaceMember.findMany as jest.Mock).mockResolvedValue([
        { userId: 'u1', user: { name: 'Ana' } },
        { userId: 'u2', user: { name: 'Budi' } },
        { userId: 'u3', user: { name: 'Citra' } },
      ]);
      jest.spyOn(aiService, 'generateDailySummary').mockResolvedValue('text');
      const upsert = prismaService.aiSummary.upsert as jest.Mock;
      upsert.mockResolvedValue({ id: 'summary-1' });

      await service.generateDailySummary('ws-1', new Date('2026-12-21'));

      const numbers = {
        entryCount: 1,
        submissionRate: 33,
        missedMembers: ['Budi', 'Citra'],
      };
      const { create, update } = upsert.mock.calls[0][0];
      expect(create).toMatchObject(numbers);
      expect(update).toMatchObject(numbers);
    });
  });

  it('keeps an existing summary when a later try fails', async () => {
    const upsert = prismaService.aiSummary.upsert as jest.Mock;
    await service.saveSummary('ws-1', new Date('2026-12-21'), 'AI failed');
    expect(upsert.mock.calls[0][0].update).toEqual({});
  });

  it('gives the weekly digest the real rate and only repeated misses', async () => {
    const entry = (name: string, status: string) => ({
      status,
      user: { name },
      standupDate: new Date('2026-12-21'),
      blockerFlag: null,
    });
    jest
      .spyOn(prismaService.standupEntry, 'findMany')
      .mockResolvedValue([
        entry('Ana', 'SUBMITTED'),
        entry('Ana', 'LATE'),
        entry('Budi', 'MISSED'),
        entry('Budi', 'MISSED'),
        entry('Citra', 'MISSED'),
      ] as any);
    (prismaService.workspace.findUnique as jest.Mock).mockResolvedValue({
      name: 'Team',
      _count: { members: 3 },
    });
    (prismaService.aiSummary.findMany as jest.Mock).mockResolvedValue([]);
    const ask = jest
      .spyOn(aiService, 'generateWeeklyDigest')
      .mockResolvedValue('digest');
    const upsert = prismaService.weeklyDigest.upsert as jest.Mock;
    upsert.mockResolvedValue({ id: 'digest-1' });

    await service.generateWeeklyDigest('ws-1', new Date('2026-12-25'));

    expect(ask.mock.calls[0].slice(3, 8)).toEqual([3, 40, 0, 0, 'Budi']);
    expect(upsert.mock.calls[0][0].create).toMatchObject({
      totalEntries: 2,
      avgSubmissionRate: 40,
      topMissers: ['Budi'],
    });
  });
});
