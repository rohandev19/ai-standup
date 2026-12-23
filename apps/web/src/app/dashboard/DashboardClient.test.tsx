import { act, render, screen } from '@testing-library/react';
import { io } from 'socket.io-client';
import { api } from '@/lib/api';
import DashboardClient from './DashboardClient';

jest.mock('socket.io-client', () => ({ io: jest.fn() }));
jest.mock('@/lib/api', () => ({ api: { get: jest.fn() } }));
jest.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ accessToken: 'token' }) }));
jest.mock('@/contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ activeWorkspace: { id: 'ws-1' } }),
}));

describe('DashboardClient live updates', () => {
  let handlers: Record<string, () => void>;
  const stateWith = (submitted: number) => ({
    data: {
      stats: { totalMembers: 4, submitted, activeBlockers: 0, windowStatus: 'open', windowRemaining: '1h 0m' },
      members: [],
      aiSummary: null,
    },
  });
  const serverSends = (event: string, waitMs = 0) =>
    act(async () => {
      handlers[event]?.();
      jest.advanceTimersByTime(waitMs);
    });

  beforeEach(async () => {
    jest.useFakeTimers();
    handlers = {};
    (io as jest.Mock).mockReturnValue({
      on: (event: string, handler: () => void) => {
        handlers[event] = handler;
      },
      emit: jest.fn(),
      disconnect: jest.fn(),
    });
    (api.get as jest.Mock).mockReset().mockResolvedValueOnce(stateWith(1)).mockResolvedValue(stateWith(2));
    await act(async () => {
      render(<DashboardClient />);
    });
  });

  afterEach(() => jest.useRealTimers());

  // The names the API's EventsGateway, blocker processor and summaries service send
  it.each(['presence_update', 'blocker_alert', 'summary_ready', 'member_joined', 'member_removed'])(
    'reloads the numbers on %s',
    async (event) => {
      expect(screen.getByText('1 of 4 submitted')).toBeInTheDocument();
      await serverSends(event, 500);
      expect(screen.getByText('2 of 4 submitted')).toBeInTheDocument();
    }
  );

  it('sends one request for a burst of submissions', async () => {
    for (let i = 0; i < 10; i++) await serverSends('presence_update', 50);
    await serverSends('presence_update', 500);
    expect(api.get).toHaveBeenCalledTimes(2); // the first load and one reload
  });

  it('makes a request when the token runs out, because that renews it', async () => {
    await serverSends('token_expired');
    expect(api.get).toHaveBeenCalledTimes(2);
  });
});
