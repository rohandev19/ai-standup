import { StandupStatus } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { AnalyticsService } from './analytics.service';

describe('AnalyticsService', () => {
  const workspaceId = 'workspace-1';
  const cutoff = new Date(2026, 9, 31, 12);
  const prisma = {
    workspace: { findUniqueOrThrow: jest.fn() },
    workspaceMember: { findMany: jest.fn() },
    standupEntry: { groupBy: jest.fn() },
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
            StandupStatus.MISSED,
            StandupStatus.MISSED,
            StandupStatus.PENDING_AI,
            StandupStatus.MISSED,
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
            StandupStatus.SUBMITTED, // before the miss, so not part of the streak
            StandupStatus.MISSED,
            StandupStatus.MISSED, // three misses, but not in a row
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
        totalMissed30d: 3,
      },
      {
        userId: 'missed',
        name: 'Mira',
        avatarUrl: null,
        currentStreak: 0,
        needsAttention: true,
        totalMissed30d: 4,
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
              select: { status: true },
            },
          },
        },
      },
    });
  });

  it('measures each day against its own entries, and today against the whole team', async () => {
    const day = (date: string, status: StandupStatus, count: number) => ({
      standupDate: new Date(date),
      status,
      _count: { _all: count },
    });
    prisma.workspace.findUniqueOrThrow.mockResolvedValue({
      timezone: 'UTC',
      _count: { members: 10 },
    });
    prisma.standupEntry.groupBy.mockResolvedValue([
      day('2026-11-30', StandupStatus.SUBMITTED, 4), // today, window still open
      day('2026-11-26', StandupStatus.SUBMITTED, 2), // the team had 4 people then
      day('2026-11-26', StandupStatus.LATE, 1),
      day('2026-11-26', StandupStatus.MISSED, 1),
      day('2026-11-27', StandupStatus.MISSED, 4),
    ]);

    await expect(service.getSubmissionRate(workspaceId)).resolves.toEqual([
      { date: '2026-11-26', rate: 75 },
      { date: '2026-11-27', rate: 0 },
      { date: '2026-11-30', rate: 40 },
    ]);
  });

  it.each([
    { resolved: 2, unresolved: 1, resolutionRate: 67, score: 57 },
    { resolved: 0, unresolved: 0, resolutionRate: 100, score: 70 },
    { resolved: 0, unresolved: 3, resolutionRate: 0, score: 30 },
  ])(
    'calculates health with $resolved resolved and $unresolved unresolved blockers',
    async ({ resolved, unresolved, resolutionRate, score }) => {
      prisma.standupEntry.groupBy.mockResolvedValue([
        { status: StandupStatus.SUBMITTED, _count: { _all: 2 } },
        { status: StandupStatus.LATE, _count: { _all: 1 } },
        { status: StandupStatus.MISSED, _count: { _all: 3 } },
      ]);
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
