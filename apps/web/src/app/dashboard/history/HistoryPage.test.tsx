import { act, fireEvent, render, screen } from '@testing-library/react';
import { api } from '@/lib/api';
import HistoryPage from './page';

const mockWorkspace = { id: 'ws-1', name: 'Team' };
jest.mock('@/contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ activeWorkspace: mockWorkspace }),
}));
jest.mock('@/lib/api', () => ({ api: jest.fn() }));

describe('HistoryPage', () => {
  const summary = (content: string) => ({ id: content, type: 'summary', date: '2026-12-21', content });
  const answer = (...data: object[]) => ({
    data: { data, meta: { total: data.length, page: 1, limit: 20, totalPages: 1 } },
  });
  const members = {
    data: [
      { userId: 'u1', user: { name: 'Ana' } },
      { userId: 'u2', user: { name: 'Ana' } },
    ],
  };
  const history = jest.fn();

  beforeEach(() => {
    history.mockReset();
    (api as unknown as jest.Mock).mockImplementation((url: string) =>
      url.endsWith('/members') ? Promise.resolve(members) : history(new URL(url, 'http://x').searchParams)
    );
  });
  const open = () => act(async () => void render(<HistoryPage />));

  it('shows the numbers of a weekly digest', async () => {
    history.mockResolvedValue(
      answer({ ...summary('Good week'), type: 'weekly_digest', metadata: { totalEntries: 18, avgSubmissionRate: 90 } })
    );
    await open();
    expect(screen.getByText('18 entries • 90% participation')).toBeInTheDocument();
  });

  it('keeps the newest filter when an older answer arrives late', async () => {
    let answerOld: (value: object) => void = () => {};
    history.mockImplementation((params: URLSearchParams) =>
      params.get('userId') === 'u2' // the second of two members called Ana
        ? Promise.resolve(answer(summary('only Ana 2')))
        : new Promise((resolve) => (answerOld = resolve))
    );
    await open();
    await act(async () => void fireEvent.change(screen.getByRole('combobox'), { target: { value: 'u2' } }));
    expect(screen.getByText('only Ana 2')).toBeInTheDocument();

    await act(async () => answerOld(answer(summary('everyone'))));
    expect(screen.getByText('only Ana 2')).toBeInTheDocument();
    expect(screen.queryByText('everyone')).not.toBeInTheDocument();
  });
});
