import { AiBlockerProcessor } from './ai-blocker.processor';

describe('AiBlockerProcessor', () => {
  const ai = { extractBlockers: jest.fn() };
  const prisma = {
    standupEntry: { findUnique: jest.fn() },
    blockerFlag: { upsert: jest.fn() },
  };
  const gateway = { broadcastToWorkspace: jest.fn() };
  const notifications = { notifyAdmins: jest.fn() };
  const processor = new AiBlockerProcessor(
    prisma as any,
    ai as any,
    gateway as any,
    notifications as any,
  );
  const run = () =>
    processor.process({
      id: 'job-1',
      data: { standupId: 'se-1', blockerText: 'I am stuck' },
    } as any);

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.standupEntry.findUnique.mockResolvedValue({
      workspaceId: 'ws-1',
      blockerText: 'I am stuck',
    });
    prisma.blockerFlag.upsert.mockImplementation(({ update }) =>
      Promise.resolve({ id: 'flag-1', ...update }),
    );
  });

  it.each([
    ['HIGH', 1],
    ['MEDIUM', 0],
  ])(
    'saves a %s rating, refreshes dashboards and alerts admins %i time(s)',
    async (severity, alerts) => {
      ai.extractBlockers.mockResolvedValue({
        severity,
        reason: 'x'.repeat(600), // the column holds 500
      });

      await run();

      expect(prisma.blockerFlag.upsert.mock.calls[0][0].update).toEqual({
        severity,
        reason: 'x'.repeat(500),
      });
      expect(gateway.broadcastToWorkspace).toHaveBeenCalledWith(
        'ws-1',
        'blocker_alert',
        expect.objectContaining({ severity }),
      );
      expect(notifications.notifyAdmins).toHaveBeenCalledTimes(alerts);
    },
  );

  it('lets BullMQ retry when the AI is unreachable', async () => {
    ai.extractBlockers.mockRejectedValue(new Error('AI Failed'));
    await expect(run()).rejects.toThrow('AI Failed');
  });

  it.each([
    ['the text was edited', { workspaceId: 'ws-1', blockerText: 'Other' }],
    ['the blocker was cleared', { workspaceId: 'ws-1', blockerText: null }],
    ['the standup is gone', null],
  ])('drops an old rating when %s', async (_why, entry) => {
    ai.extractBlockers.mockResolvedValue({ severity: 'HIGH', reason: 'old' });
    prisma.standupEntry.findUnique.mockResolvedValue(entry);

    await run();

    expect(prisma.blockerFlag.upsert).not.toHaveBeenCalled();
    expect(notifications.notifyAdmins).not.toHaveBeenCalled();
  });
});
