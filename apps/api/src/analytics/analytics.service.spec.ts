import { StandupStatus } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { AnalyticsService } from './analytics.service';

describe('AnalyticsService', () => {
  const workspaceId = 'workspace-1';
  const cutoff = new Date(2026, 9, 31, 12);
  const prisma = {
    workspaceMember: { findMany: jest.fn(), count: jest.fn() },
    standupEntry: { count: jest.fn() },
    blockerFlag: { groupBy: jest.fn() },
  };
  const service = new AnalyticsService(prisma as unknown as PrismaService);

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers({ now: new Date(2026, 10, 30, 12) });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('loads the latest entries in one workspace-scoped Prisma call', async () => {
    const members = [
      {
        userId: 'missed',
        user: {
          name: 'Mira',
          avatarUrl: null,
          standupEntries: [
            StandupStatus.MISSED,
            StandupStatus.PENDING_AI,
            StandupStatus.MISSED,
            StandupStatus.MISSED,
            StandupStatus.SUBMITTED,
          ].map((status) => ({ status })),
        },
      },
      {
        userId: 'consistent',
        user: {
          name: 'Nara',
          avatarUrl: '/avatar.png',
          standupEntries: [
            StandupStatus.SUBMITTED,
            StandupStatus.LATE,
            StandupStatus.MISSED,
          ].map((status) => ({ status })),
        },
      },
      {
        userId: 'new',
        user: { name: 'Ari', avatarUrl: null, standupEntries: [] },
      },
    ];
    prisma.workspaceMember.findMany.mockResolvedValue(members);

    await expect(service.getMemberStreaks(workspaceId)).resolves.toEqual([
      {
        userId: 'consistent',
        name: 'Nara',
        avatarUrl: '/avatar.png',
        currentStreak: 2,
        needsAttention: false,
        totalMissed30d: 1,
      },
      {
        userId: 'missed',
        name: 'Mira',
        avatarUrl: null,
        currentStreak: 0,
        needsAttention: true,
        totalMissed30d: 3,
      },
      {
        userId: 'new',
        name: 'Ari',
        avatarUrl: null,
        currentStreak: 0,
        needsAttention: false,
        totalMissed30d: 0,
      },
    ]);
    expect(prisma.workspaceMember.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.workspaceMember.findMany).toHaveBeenCalledWith({
      where: { workspaceId, isActive: true },
      select: {
        userId: true,
        user: {
          select: {
            name: true,
            avatarUrl: true,
            standupEntries: {
              where: { workspaceId, standupDate: { gte: cutoff } },
              orderBy: { standupDate: 'desc' },
              take: 10,
              select: { status: true },
            },
          },
        },
      },
    });
  });

  it.each([
    { resolved: 2, unresolved: 1, resolutionRate: 67, score: 57 },
    { resolved: 0, unresolved: 0, resolutionRate: 100, score: 70 },
    { resolved: 0, unresolved: 3, resolutionRate: 0, score: 30 },
  ])(
    'calculates health with $resolved resolved and $unresolved unresolved blockers',
    async ({ resolved, unresolved, resolutionRate, score }) => {
      prisma.workspaceMember.count.mockResolvedValue(1);
      prisma.standupEntry.count.mockResolvedValue(11);
      prisma.blockerFlag.groupBy.mockResolvedValue(
        [
          { isResolved: true, _count: { _all: resolved } },
          { isResolved: false, _count: { _all: unresolved } },
        ].filter(({ _count }) => _count._all > 0),
      );

      await expect(service.getHealthScore(workspaceId)).resolves.toEqual({
        score,
        submissionRate: 50,
        resolutionRate,
        totalBlockers: resolved + unresolved,
        resolvedBlockers: resolved,
      });
      expect(prisma.blockerFlag.groupBy).toHaveBeenCalledWith({
        by: ['isResolved'],
        where: {
          standupEntry: { workspaceId, standupDate: { gte: cutoff } },
        },
        _count: { _all: true },
      });
    },
  );
});
