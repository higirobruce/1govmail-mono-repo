import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import NewInstitutionPage from './page';
import { adminApi, AdminApiError } from '@/lib/adminApi';
import { useAdminAuth } from '@/stores/adminAuth.store';
import { exchangeConnector, unavailableExchange, zimbraConnector } from '@/components/admin/test-fixtures';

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
    institutions: { create: vi.fn(), test: vi.fn() },
  },
}));

const api = adminApi as any;

async function pickExchangeAndFill(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('radio', { name: /exchange/i }));
  await user.type(screen.getByLabelText(/^institution name/i), 'MINAFFET');
  await user.type(screen.getByLabelText(/server host/i), 'webmail.minaffet.gov.rw');
  await user.type(screen.getByLabelText(/NetBIOS/i), 'MINAFFET');
}

async function runTest(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/test mailbox/i), 'it@minaffet.gov.rw');
  await user.type(screen.getByLabelText(/test password/i), 'pw');
  await user.click(screen.getByRole('button', { name: /test connection/i }));
}

describe('NewInstitutionPage', () => {
  it('clears the probe password once the test call returns', async () => {
    const user = userEvent.setup();
    api.connectors.list.mockResolvedValue([zimbraConnector, exchangeConnector]);
    api.institutions.test.mockResolvedValue({ ok: true, latencyMs: 1, message: 'Signed in' });
    render(<NewInstitutionPage />);
    await pickExchangeAndFill(user);
    await runTest(user);
    await screen.findByText(/signed in/i);
    expect(screen.getByLabelText(/test password/i)).toHaveValue('');
  });

  beforeEach(() => {
    push.mockClear();
    replace.mockClear();
    Object.values(api.institutions).forEach((f: any) => f.mockReset());
    localStorage.clear();
    useAdminAuth.setState({ token: 't', admin: { id: 'a1', email: 'it@risa.gov.rw', displayName: 'IT' } });
    api.connectors.list.mockResolvedValue([zimbraConnector, exchangeConnector]);
  });

  it('blocks save until the connection test passes, and has no override on create', async () => {
    render(<NewInstitutionPage />);
    expect(screen.getByRole('button', { name: /^save/i })).toBeDisabled();
    await screen.findByRole('radio', { name: /zimbra/i }); // let the connector list settle
    expect(screen.queryByRole('button', { name: /save without testing/i })).not.toBeInTheDocument();
  });

  it('prefills the id from the label, and creates with testPassed after a passing test', async () => {
    const user = userEvent.setup();
    api.institutions.test.mockResolvedValue({ ok: true, latencyMs: 120, message: 'Signed in' });
    api.institutions.create.mockResolvedValue({ id: 'minaffet' });
    render(<NewInstitutionPage />);
    await pickExchangeAndFill(user);
    expect(screen.getByLabelText(/^id/i)).toHaveValue('minaffet');
    await runTest(user);
    expect(await screen.findByText(/signed in/i)).toBeInTheDocument();
    expect(api.institutions.test).toHaveBeenCalledWith({
      provider: 'ews',
      config: expect.objectContaining({ host: 'webmail.minaffet.gov.rw', ntlmDomain: 'MINAFFET' }),
      probe: { email: 'it@minaffet.gov.rw', password: 'pw' },
    });
    const save = screen.getByRole('button', { name: /^save/i });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(api.institutions.create).toHaveBeenCalled());
    expect(api.institutions.create.mock.calls[0][0]).toMatchObject({
      id: 'minaffet', label: 'MINAFFET', provider: 'ews', testPassed: true,
    });
    expect(push).toHaveBeenCalledWith('/admin/institutions/minaffet');
  });

  it('a failed test keeps save blocked and shows the server message', async () => {
    const user = userEvent.setup();
    api.institutions.test.mockResolvedValue({ ok: false, latencyMs: 5, message: 'Connection refused' });
    render(<NewInstitutionPage />);
    await pickExchangeAndFill(user);
    await runTest(user);
    expect(await screen.findByText('Connection refused')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^save/i })).toBeDisabled();
  });

  it('editing a setting after a passing test puts the block back', async () => {
    const user = userEvent.setup();
    api.institutions.test.mockResolvedValue({ ok: true, latencyMs: 1, message: 'Signed in' });
    render(<NewInstitutionPage />);
    await pickExchangeAndFill(user);
    await runTest(user);
    await waitFor(() => expect(screen.getByRole('button', { name: /^save/i })).toBeEnabled());
    await user.type(screen.getByLabelText(/server host/i), 'x');
    expect(screen.getByRole('button', { name: /^save/i })).toBeDisabled();
  });

  it('places a server field error next to its own field', async () => {
    const user = userEvent.setup();
    api.institutions.test.mockResolvedValue({ ok: true, latencyMs: 1, message: 'Signed in' });
    api.institutions.create.mockRejectedValue(
      new AdminApiError('Validation failed', [{ field: 'ntlmDomain', message: 'Required' }]),
    );
    render(<NewInstitutionPage />);
    await pickExchangeAndFill(user);
    await runTest(user);
    await waitFor(() => expect(screen.getByRole('button', { name: /^save/i })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: /^save/i }));
    const msg = await screen.findByText('Required');
    expect(screen.getByLabelText(/NetBIOS/i).closest('[data-field]')).toContainElement(msg);
    expect(push).not.toHaveBeenCalled();
  });

  it('offers an unavailable connector greyed with its reason', async () => {
    api.connectors.list.mockResolvedValue([zimbraConnector, unavailableExchange]);
    render(<NewInstitutionPage />);
    expect(await screen.findByText(/MAIL_CRED_KEY/)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /exchange/i })).toBeDisabled();
  });
});
