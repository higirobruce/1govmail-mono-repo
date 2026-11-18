import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AdminLoginPage from './page';
import { adminApi } from '@/lib/adminApi';
import { useAdminAuth } from '@/stores/adminAuth.store';

// jsdom + userEvent forms run 2-5s on a busy machine; the 5s default is too close.
vi.setConfig({ testTimeout: 20000 });

const push = vi.fn();
const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace }) }));
vi.mock('@/lib/adminApi', () => ({
  adminApi: {
    auth: { login: vi.fn(), logout: vi.fn(), me: vi.fn() },
    connectors: { list: vi.fn() },
    institutions: {},
  },
}));

const login = adminApi.auth.login as unknown as ReturnType<typeof vi.fn>;

async function fillAndSubmit(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/email/i), 'it@risa.gov.rw');
  await user.type(screen.getByLabelText(/password/i), 'pw');
  await user.click(screen.getByRole('button', { name: /sign in/i }));
}

describe('AdminLoginPage', () => {
  beforeEach(() => {
    push.mockClear();
    replace.mockClear();
    login.mockReset();
    localStorage.clear();
    useAdminAuth.setState({ token: null, admin: null });
  });

  it('signs in and redirects to the institution list', async () => {
    const user = userEvent.setup();
    login.mockResolvedValue({ token: 't', admin: { id: 'a1', email: 'it@risa.gov.rw', displayName: 'IT' } });
    render(<AdminLoginPage />);
    await fillAndSubmit(user);
    await waitFor(() => expect(push).toHaveBeenCalledWith('/admin'));
    expect(login).toHaveBeenCalledWith('it@risa.gov.rw', 'pw');
    expect(useAdminAuth.getState().token).toBe('t');
  });

  it('shows the server message on a failed sign-in and keeps the email', async () => {
    const user = userEvent.setup();
    login.mockRejectedValue(new Error('Invalid email or password.'));
    render(<AdminLoginPage />);
    await fillAndSubmit(user);
    expect(await screen.findByText('Invalid email or password.')).toBeInTheDocument();
    expect(screen.getByLabelText(/email/i)).toHaveValue('it@risa.gov.rw');
    expect(push).not.toHaveBeenCalled();
  });

  it('does not read or write the user auth store', async () => {
    const user = userEvent.setup();
    login.mockResolvedValue({ token: 't', admin: { id: 'a1', email: 'it@risa.gov.rw', displayName: 'IT' } });
    render(<AdminLoginPage />);
    await fillAndSubmit(user);
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(localStorage.getItem('auth')).toBeNull();
    expect(localStorage.getItem('admin-auth')).toContain('"token":"t"');
  });

  it('sends an already signed-in administrator straight to the list', async () => {
    useAdminAuth.setState({ token: 't', admin: { id: 'a1', email: 'it@risa.gov.rw', displayName: 'IT' } });
    render(<AdminLoginPage />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/admin'));
  });
});

describe('AdminLoginPage hydration', () => {
  it('renders no form before the persisted state has been read', () => {
    useAdminAuth.setState({ token: 't', admin: { id: 'a1', email: 'it@risa.gov.rw', displayName: 'IT' }, hydrated: false });
    const hasHydrated = vi.spyOn(useAdminAuth.persist, 'hasHydrated').mockReturnValue(false);
    const { container } = render(<AdminLoginPage />);
    expect(container).toBeEmptyDOMElement();
    hasHydrated.mockRestore();
  });
});
