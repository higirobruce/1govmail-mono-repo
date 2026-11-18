import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import AdminHomePage from './page';
import { adminApi } from '@/lib/adminApi';
import { useAdminAuth } from '@/stores/adminAuth.store';
import { exchangeConnector, zimbraConnector, minaffetDetail } from '@/components/admin/test-fixtures';

// jsdom + userEvent forms run 2-5s on a busy machine; the 5s default is too close.
vi.setConfig({ testTimeout: 20000 });

const push = vi.fn();
const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace }) }));
vi.mock('@/lib/adminApi', async (orig) => ({
  ...(await orig<typeof import('@/lib/adminApi')>()),
  adminApi: {
    auth: { login: vi.fn(), logout: vi.fn(), me: vi.fn() },
    connectors: { list: vi.fn() },
    institutions: { list: vi.fn() },
  },
}));

const admin = { id: 'a1', email: 'it@risa.gov.rw', displayName: 'IT' };

describe('admin home (institution list)', () => {
  beforeEach(() => {
    push.mockClear();
    replace.mockClear();
    localStorage.clear();
    useAdminAuth.setState({ token: 't', admin });
    (adminApi.connectors.list as any).mockResolvedValue([zimbraConnector, exchangeConnector]);
  });

  it('redirects to sign-in rather than hanging when there is no token', async () => {
    useAdminAuth.setState({ token: null, admin: null });
    const { container } = render(<AdminHomePage />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/admin/login'));
    expect(container).toBeEmptyDOMElement();
    expect(adminApi.institutions.list).not.toHaveBeenCalled();
  });

  it('lists institutions with connector, status and a dated health line', async () => {
    (adminApi.institutions.list as any).mockResolvedValue([
      { ...minaffetDetail },
      { id: 'risa', label: 'RISA', provider: 'zimbra', emailDomain: 'risa.gov.rw', enabled: false, position: 0, activeSessions: 0,
        lastHealthOk: null, lastHealthAt: null },
    ]);
    render(<AdminHomePage />);
    expect(await screen.findByText('MINAFFET')).toBeInTheDocument();
    expect(screen.getByText('Exchange')).toBeInTheDocument();
    expect(screen.getByText('Zimbra')).toBeInTheDocument();
    expect(screen.getByText(/checked 3 days ago/i)).toBeInTheDocument();
    expect(screen.getByText(/never checked/i)).toBeInTheDocument();
    expect(screen.getByText('Disabled')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /minaffet/i })).toHaveAttribute('href', '/admin/institutions/minaffet');
    expect(screen.getByRole('link', { name: /add institution/i })).toHaveAttribute('href', '/admin/institutions/new');
  });

  it('shows a loading state until the list arrives', async () => {
    (adminApi.institutions.list as any).mockReturnValue(new Promise(() => {}));
    render(<AdminHomePage />);
    expect(await screen.findByText(/loading institutions/i)).toBeInTheDocument();
  });

  it('shows the server message when the list cannot load', async () => {
    (adminApi.institutions.list as any).mockRejectedValue(new Error('Boom'));
    render(<AdminHomePage />);
    expect(await screen.findByText('Boom')).toBeInTheDocument();
  });
});
