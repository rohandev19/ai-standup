import { act, render, screen } from '@testing-library/react';
import { api } from '@/lib/api';
import StandupsPage from './page';

const mockWorkspace = { id: 'ws-1', timezone: 'Pacific/Auckland' };
jest.mock('@/contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ activeWorkspace: mockWorkspace }),
}));
jest.mock('@/lib/api', () => ({ api: { get: jest.fn() } }));

it('labels standups by the calendar of the workspace, not of the browser', async () => {
  jest.useFakeTimers({ now: new Date('2026-12-21T12:00:00Z') }); // 01:00 on the 22nd in Auckland
  (api.get as jest.Mock).mockResolvedValue({
    data: ['2026-12-22', '2026-12-21', '2026-12-18'].map((day) => ({
      id: day,
      standupDate: `${day}T00:00:00.000Z`,
      submittedAt: `${day}T00:00:00.000Z`,
    })),
  });

  await act(async () => void render(<StandupsPage />));
  jest.useRealTimers();

  for (const text of ['Today', '(Dec 22, 2026)', 'Yesterday', '(Dec 21, 2026)', '4 days ago', '(Dec 18, 2026)']) {
    expect(screen.getByText(text)).toBeInTheDocument();
  }
});
