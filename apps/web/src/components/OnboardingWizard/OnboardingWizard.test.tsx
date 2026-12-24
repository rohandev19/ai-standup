import { act, fireEvent, render, screen } from '@testing-library/react';
import { api } from '@/lib/api';
import OnboardingWizard from './index';

jest.mock('@/lib/api', () => ({ api: jest.fn() }));

it('saves the time zone of the browser and shows why the API refused', async () => {
  (api as unknown as jest.Mock).mockRejectedValue({
    message: 'Request failed with status code 400',
    response: { data: { message: ['Pick at least one working day'] } },
  });
  const workspace = { id: 'ws-1', name: 'Team', timezone: 'Antarctica/Troll' }; // the database default
  const onComplete = jest.fn();
  render(<OnboardingWizard workspace={workspace} onComplete={onComplete} />);

  for (let step = 1; step < 4; step++) fireEvent.click(screen.getByText('Next Step'));
  await act(async () => void fireEvent.click(screen.getByText('Finish Setup')));

  const { data } = (api as unknown as jest.Mock).mock.calls[0][1];
  expect(data.timezone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  expect(screen.getByText('Pick at least one working day')).toBeInTheDocument();
  expect(onComplete).not.toHaveBeenCalled();
});
