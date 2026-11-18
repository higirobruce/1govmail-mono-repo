import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConnectorForm } from './ConnectorForm';
import { ConnectorPicker } from './ConnectorPicker';
import { HealthBadge } from './HealthBadge';
import { CapabilityToggles } from './CapabilityToggles';
import { exchangeConnector, unavailableExchange, zimbraConnector } from './test-fixtures';

// jsdom + userEvent forms run 2-5s on a busy machine; the 5s default is too close.
vi.setConfig({ testTimeout: 20000 });

describe('ConnectorForm', () => {
  it('renders a field per connector schema entry, with secrets as empty password inputs', () => {
    render(<ConnectorForm connector={exchangeConnector} value={{}} secretsSet={['clientSecret']} />);
    expect(screen.getByLabelText(/NetBIOS/i)).toBeInTheDocument();
    const secret = screen.getByLabelText(/client secret/i);
    expect(secret).toHaveValue('');
    expect(secret).toHaveAttribute('type', 'password');
    expect(screen.getByText('Set')).toBeInTheDocument();
  });

  it('labels a secret that has never been stored as not set', () => {
    render(<ConnectorForm connector={exchangeConnector} value={{}} secretsSet={[]} />);
    expect(screen.getByText('Not set')).toBeInTheDocument();
  });

  it('maps each field type to its control, from the schema alone', () => {
    const invented = {
      ...zimbraConnector,
      key: 'gmail',
      label: 'Gmail',
      fields: [
        { key: 'a', label: 'Alpha', type: 'text' as const, required: false },
        { key: 'b', label: 'Beta', type: 'boolean' as const, required: false },
        { key: 'c', label: 'Gamma', type: 'number' as const, required: false },
        { key: 'd', label: 'Delta', type: 'select' as const, required: false, options: [{ value: 'x', label: 'X' }] },
      ],
    };
    render(<ConnectorForm connector={invented} value={{}} secretsSet={[]} />);
    expect(screen.getByLabelText('Alpha')).toHaveAttribute('type', 'text');
    expect(screen.getByRole('switch', { name: 'Beta' })).toBeInTheDocument();
    expect(screen.getByLabelText('Gamma')).toHaveAttribute('type', 'number');
    expect(screen.getByRole('combobox', { name: 'Delta' })).toBeInTheDocument();
  });

  it('reports typed values, and a typed secret goes through the secrets channel', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onSecretsChange = vi.fn();
    render(
      <ConnectorForm connector={exchangeConnector} value={{}} onChange={onChange}
        secretsSet={[]} secrets={{}} onSecretsChange={onSecretsChange} />,
    );
    await user.type(screen.getByLabelText(/NetBIOS/i), 'M');
    expect(onChange).toHaveBeenCalledWith({ ntlmDomain: 'M' });
    await user.type(screen.getByLabelText(/client secret/i), 'x');
    expect(onSecretsChange).toHaveBeenCalledWith({ clientSecret: 'x' });
    expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ clientSecret: expect.anything() }));
  });

  it('clearing a stored secret needs an explicit control, only on edit', async () => {
    const user = userEvent.setup();
    const onSecretsChange = vi.fn();
    const { rerender } = render(
      <ConnectorForm connector={exchangeConnector} value={{}} mode="create" secretsSet={[]} secrets={{}} />,
    );
    expect(screen.queryByRole('button', { name: /clear/i })).not.toBeInTheDocument();
    rerender(
      <ConnectorForm connector={exchangeConnector} value={{}} mode="edit" secretsSet={['clientSecret']}
        secrets={{}} onSecretsChange={onSecretsChange} />,
    );
    await user.click(screen.getByRole('button', { name: /clear stored client secret/i }));
    expect(onSecretsChange).toHaveBeenCalledWith({ clientSecret: null });
  });

  it('places a server field error next to its own field', () => {
    render(
      <ConnectorForm connector={exchangeConnector} value={{}} secretsSet={[]}
        errors={{ ntlmDomain: 'Required' }} />,
    );
    const input = screen.getByLabelText(/NetBIOS/i);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Required')).toBeInTheDocument();
    expect(input.closest('[data-field]')).toContainElement(screen.getByText('Required'));
  });
});

describe('ConnectorForm secret routing', () => {
  it('treats secret:true as a password input even when declared type text', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onSecretsChange = vi.fn();
    const oauth = { ...zimbraConnector, key: 'oauth', fields: [
      { key: 'refreshToken', label: 'Refresh token', type: 'text' as const, required: false, secret: true },
    ] };
    render(<ConnectorForm connector={oauth} value={{}} onChange={onChange} secretsSet={[]}
      secrets={{}} onSecretsChange={onSecretsChange} />);
    const input = screen.getByLabelText('Refresh token');
    expect(input).toHaveAttribute('type', 'password');
    await user.type(input, 'k');
    expect(onSecretsChange).toHaveBeenCalledWith({ refreshToken: 'k' });
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('ConnectorPicker', () => {
  it('greys out an unavailable connector and states the reason', () => {
    render(<ConnectorPicker connectors={[unavailableExchange]} value="" onChange={() => {}} />);
    expect(screen.getByRole('radio', { name: /exchange/i })).toBeDisabled();
    expect(screen.getByText(/MAIL_CRED_KEY/)).toBeInTheDocument();
  });

  it('selects an available connector', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ConnectorPicker connectors={[zimbraConnector, unavailableExchange]} value="" onChange={onChange} />);
    await user.click(screen.getByRole('radio', { name: /zimbra/i }));
    expect(onChange).toHaveBeenCalledWith('zimbra');
  });
});

describe('HealthBadge', () => {
  it('shows when health was last checked, not a bare tick', () => {
    const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000);
    render(<HealthBadge ok lastHealthAt={threeDaysAgo} />);
    expect(screen.getByText(/checked 3 days ago/i)).toBeInTheDocument();
  });

  it('says so when it has never been checked', () => {
    render(<HealthBadge ok={null} lastHealthAt={null} />);
    expect(screen.getByText(/never checked/i)).toBeInTheDocument();
  });
});

describe('CapabilityToggles', () => {
  it('only offers what the connector can do, and records a narrowing as an override', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<CapabilityToggles capabilities={exchangeConnector.capabilities} overrides={{}} onChange={onChange} />);
    expect(screen.queryByRole('switch', { name: /two-factor/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: /signatures/i }));
    expect(onChange).toHaveBeenCalledWith({ signatures: false });
  });
});
