import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { io } from 'socket.io-client';
import { api } from '@/lib/api';
import DashboardLayout from './layout';
import { useAuth } from '@/contexts/AuthContext';
import { useWorkspace } from '@/contexts/WorkspaceContext';
import { useRouter } from 'next/navigation';

// Mock the context hooks
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: jest.fn(),
}));

jest.mock('@/contexts/WorkspaceContext', () => ({
  useWorkspace: jest.fn(),
}));

jest.mock('socket.io-client', () => ({ io: jest.fn() }));
jest.mock('@/lib/api', () => ({ api: { get: jest.fn() } }));

// Mock next/navigation
jest.mock('next/navigation', () => ({
  useRouter: jest.fn(),
  usePathname: () => '/dashboard',
}));

describe('DashboardLayout (Protected Route)', () => {
  const mockPush = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (useRouter as jest.Mock).mockReturnValue({ push: mockPush });
    (useWorkspace as jest.Mock).mockReturnValue({
      workspaces: [{ id: 'w1', name: 'Test Workspace' }],
      activeWorkspace: { name: 'Test Workspace', members: [{ role: 'ADMIN' }], onboardingCompleted: true },
      isLoading: false,
    });
  });

  it('renders loading state when auth is loading', () => {
    (useAuth as jest.Mock).mockReturnValue({
      user: null,
      isLoading: true,
      logout: jest.fn(),
    });

    render(
      <DashboardLayout>
        <div>Dashboard Content</div>
      </DashboardLayout>
    );

    expect(screen.getByText('Loading...')).toBeInTheDocument();
  });

  it('redirects to login when unauthenticated', () => {
    (useAuth as jest.Mock).mockReturnValue({
      user: null,
      isLoading: false,
      logout: jest.fn(),
    });

    render(
      <DashboardLayout>
        <div>Dashboard Content</div>
      </DashboardLayout>
    );

    expect(mockPush).toHaveBeenCalledWith('/login');
  });

  it('renders dashboard content when authenticated', () => {
    (useAuth as jest.Mock).mockReturnValue({
      user: { id: 'u1', email: 'test@example.com' },
      isLoading: false,
      logout: jest.fn(),
    });

    render(
      <DashboardLayout>
        <div data-testid="dashboard-content">Dashboard Content</div>
      </DashboardLayout>
    );

    // Sidebar should be rendered
    expect(screen.getByText('AI Standup')).toBeInTheDocument();
    expect(screen.getByText('Test Workspace')).toBeInTheDocument();
    
    // Content should be rendered
    expect(screen.getByTestId('dashboard-content')).toBeInTheDocument();
  });

  describe('with an open workspace', () => {
    const openWorkspace = (id: string) =>
      (useWorkspace as jest.Mock).mockReturnValue({
        workspaces: [{ id, name: id }],
        activeWorkspace: { id, name: id, members: [{ role: 'ADMIN' }], onboardingCompleted: true },
        isLoading: false,
      });
    const page = () => (
      <DashboardLayout>
        <input aria-label="question" />
      </DashboardLayout>
    );
    const signIn = (accessToken?: string) =>
      (useAuth as jest.Mock).mockReturnValue({
        user: { id: 'u1', email: 'test@example.com' },
        accessToken,
        isLoading: false,
        logout: jest.fn(),
      });

    it('clears the open page when the workspace changes', () => {
      signIn();
      openWorkspace('w1');
      const { rerender } = render(page());
      fireEvent.change(screen.getByLabelText('question'), { target: { value: 'about w1' } });

      rerender(page());
      expect(screen.getByLabelText('question')).toHaveValue('about w1');

      openWorkspace('w2');
      rerender(page());
      expect(screen.getByLabelText('question')).toHaveValue('');
    });

    it('shows unread notifications that arrived before the page was opened', async () => {
      const handlers: Record<string, () => void> = {};
      (io as jest.Mock).mockReturnValue({
        on: (event: string, handler: () => void) => {
          handlers[event] = handler;
        },
        emit: jest.fn(),
        disconnect: jest.fn(),
      });
      (api.get as jest.Mock).mockResolvedValue({ data: { items: [], unreadCount: 7 } });
      signIn('token');
      openWorkspace('w1');
      render(page());

      await act(async () => handlers.connect());
      expect(screen.getByLabelText('Notifications')).toHaveTextContent('7');
    });
  });
});
