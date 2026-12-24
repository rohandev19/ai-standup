import { act, render, screen } from '@testing-library/react';
import { useWorkspace } from '@/contexts/WorkspaceContext';
import { api } from '@/lib/api';
import SettingsPage from './page';

jest.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
jest.mock('@/contexts/WorkspaceContext', () => ({ useWorkspace: jest.fn() }));
jest.mock('@/lib/api', () => ({ api: { get: jest.fn() } }));

const openAs = async (role: string) => {
  (useWorkspace as jest.Mock).mockReturnValue({ activeWorkspace: { id: 'ws-1', members: [{ role }] } });
  (api.get as jest.Mock).mockReset().mockResolvedValue({ data: { joinCode: 'room-1', joinPassword: 'secret-1' } });
  await act(async () => void render(<SettingsPage />));
};

it.each(['OWNER', 'ADMIN'])('shows the room code to an %s', async (role) => {
  await openAs(role);
  expect(api.get).toHaveBeenCalledWith('/workspaces/ws-1/join-code');
  expect(screen.getByDisplayValue('room-1')).toBeInTheDocument();
  expect(screen.getByDisplayValue('secret-1')).toBeInTheDocument();
});

it('does not ask for the room code as a MEMBER', async () => {
  await openAs('MEMBER');
  expect(api.get).not.toHaveBeenCalled();
  expect(screen.queryByText('Workspace Invite Details')).not.toBeInTheDocument();
});
