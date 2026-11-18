import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import InstitutionDetailPage from './page';
import { GlobalConfirmDialog } from '@/components/ui/confirm-dialog';
import { adminApi } from '@/lib/adminApi';
import { useAdminAuth } from '@/stores/adminAuth.store';
import { exchangeConnector, zimbraConnector, minaffetDetail } from '@/components/admin/test-fixtures';

// jsdom + userEvent forms run 2-5s on a busy machine; the 5s default is too close.
vi.setConfig({ testTimeout: 20000 });

const push = vi.fn();
const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace }),
  useParams: () => ({ id: 'minaffet' }),
}));
vi.mock('@/lib/adminApi', async (orig) => ({
  ...(await orig<typeof import('@/lib/adminApi')>()),
  adminApi: {
    auth: { login: vi.fn(), logout: vi.fn(), me: vi.fn() },
    connectors: { list: vi.fn() },
    institutions: { get: vi.fn(), update: vi.fn(), setEnabled: vi.fn(), test: vi.fn(), checkHealth: vi.fn(), healthHistory: vi.fn() },
  },
}));

const api = adminApi as any;

function renderPage() {
  return render(<><InstitutionDetailPage /><GlobalConfirmDialog /></>);
}

describe('InstitutionDetailPage', () => {
  beforeEach(() => {
    Object.values(api.institutions).forEach((f: any) => f.mockReset());
    localStorage.clear();
    useAdminAuth.setState({ token: 't', admin: { id: 'a1', email: 'it@risa.gov.rw', displayName: 'IT' } });
    api.connectors.list.mockResolvedValue([zimbraConnector, exchangeConnector]);
    api.institutions.get.mockResolvedValue({ ...minaffetDetail });
    api.institutions.healthHistory.mockResolvedValue([]);
  });

  it('says it could not load history rather than claiming there are no checks', async () => {
    api.institutions.healthHistory.mockRejectedValueOnce(new Error('down'));
    renderPage();
    expect(await screen.findByText(/could not load check history/i)).toBeInTheDocument();
    expect(screen.queryByText(/no checks recorded yet/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/NetBIOS/i)).toBeInTheDocument();
  });

  it('shows the recorded check history', async () => {
    api.institutions.healthHistory.mockResolvedValueOnce([
      { id: 'h1', institutionId: 'minaffet', ok: false, latencyMs: 2300, message: 'Login refused',
        checkedAt: '2026-11-18T08:00:00.000Z', checkedByAdminId: null },
    ]);
    renderPage();
    expect(await screen.findByText('Login refused')).toBeInTheDocument();
  });

  it('says there are no checks when the history is empty', async () => {
    renderPage();
    expect(await screen.findByText(/no checks recorded yet/i)).toBeInTheDocument();
  });

  it('shows the id as plain text and the connector as a fixed label', async () => {
    renderPage();
    expect(await screen.findByText('minaffet')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^id/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.getByText('Exchange')).toBeInTheDocument();
    expect(screen.getByLabelText(/NetBIOS/i)).toHaveValue('MINAFFET');
  });

  it('never puts a secret in the form: the stored one is "Set" and the input is empty', async () => {
    renderPage();
    const secret = await screen.findByLabelText('Client secret');
    expect(secret).toHaveValue('');
    expect(screen.getByText('Set')).toBeInTheDocument();
  });

  it('shows dated health', async () => {
    renderPage();
    expect(await screen.findByText(/checked 3 days ago/i)).toBeInTheDocument();
  });

  it('warns with the live session count before disabling, and only disables on confirm', async () => {
    const user = userEvent.setup();
    api.institutions.setEnabled.mockResolvedValue({ enabled: false, revokedSessions: 47 });
    renderPage();
    await user.click(await screen.findByRole('button', { name: /disable institution/i }));
    expect(await screen.findByText(/47 people are signed in/i)).toBeInTheDocument();
    expect(api.institutions.setEnabled).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /^disable$/i }));
    await waitFor(() => expect(api.institutions.setEnabled).toHaveBeenCalledWith('minaffet', false));
  });

  it('clears a stale error banner once a later action succeeds', async () => {
    const user = userEvent.setup();
    api.institutions.setEnabled.mockRejectedValueOnce(new Error('Boom')).mockResolvedValueOnce({ enabled: false, revokedSessions: 3 });
    renderPage();
    await user.click(await screen.findByRole('button', { name: /disable institution/i }));
    await user.click(await screen.findByRole('button', { name: /^disable$/i }));
    expect(await screen.findByText('Boom')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: /disable institution/i }));
    await user.click(await screen.findByRole('button', { name: /^disable$/i }));
    await waitFor(() => expect(screen.queryByText('Boom')).not.toBeInTheDocument());
    expect(screen.getByText(/3 sessions signed out/i)).toBeInTheDocument();
  });

  it('offers the save-without-testing override only once settings have changed', async () => {
    const user = userEvent.setup();
    renderPage();
    const host = await screen.findByLabelText(/server host/i);
    expect(screen.queryByRole('button', { name: /save without testing/i })).not.toBeInTheDocument();
    await user.type(host, 'x');
    expect(screen.getByRole('button', { name: /save without testing/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /^save$/i })).toBeDisabled();
  });

  it('a blank secret is omitted on save; a cleared one is sent as null', async () => {
    const user = userEvent.setup();
    api.institutions.update.mockResolvedValue({ ...minaffetDetail, secretsSet: [] });
    renderPage();
    await user.click(await screen.findByRole('button', { name: /clear stored client secret/i }));
    await user.click(screen.getByRole('button', { name: /save without testing/i }));
    await waitFor(() => expect(api.institutions.update).toHaveBeenCalled());
    const body = api.institutions.update.mock.calls[0][1];
    expect(body.secrets).toEqual({ clientSecret: null });
    expect(body.saveWithoutTesting).toBe(true);
    expect(body).not.toHaveProperty('provider');
  });

  it('saving a name-only change needs no test and sends no secrets', async () => {
    const user = userEvent.setup();
    api.institutions.update.mockResolvedValue({ ...minaffetDetail });
    renderPage();
    const name = await screen.findByLabelText(/^institution name/i);
    await user.type(name, ' HQ');
    await user.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(api.institutions.update).toHaveBeenCalled());
    expect(api.institutions.update.mock.calls[0][1].secrets).toBeUndefined();
  });
});
