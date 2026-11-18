import { BadRequestException } from '@nestjs/common';
import { ConnectorRegistry } from './connector.registry';
import { ConnectorDefinition } from './connector.types';
import { MailProvider } from '../mail-provider.interface';
import { MailProviderCapabilities } from '../provider-types';
import { MailProviderResolver } from '../mail-provider.resolver';

const caps = (over: Partial<MailProviderCapabilities> = {}): MailProviderCapabilities => ({
  signatures: true, identities: true, serverPrefs: true, changePassword: true, twoFactor: true,
  structuredSearch: true, galSearch: true, freeBusy: true, attachmentUpload: true, inviteReply: true,
  ...over,
});

function stub(
  key: string,
  provider: object,
  capabilities: MailProviderCapabilities,
  available: ConnectorDefinition['available'] = () => ({ ok: true }),
): ConnectorDefinition {
  return {
    key, label: key, description: key, capabilities, fields: [],
    provider: () => provider as MailProvider,
    normalize: (c) => c,
    validate: () => [],
    testConnection: async () => ({ ok: true, latencyMs: 0, message: 'ok' }),
    available,
  };
}

describe('ConnectorRegistry', () => {
  const zimbraService = { name: 'zimbra' };
  const ewsService = { name: 'ews' };
  const zimbra = stub('zimbra', zimbraService, caps());
  // Declares structuredSearch: false so the merge test can prove an override
  // cannot enable what the connector does not claim.
  const limited = stub('limited', {}, caps({ structuredSearch: false }));
  const ews = stub('ews', ewsService, caps(), () => ({ ok: false, reason: 'missing MAIL_CRED_KEY' }));

  it('resolves a registered connector and refuses an unknown one with the resolver message', () => {
    const registry = new ConnectorRegistry([zimbra]);
    expect(registry.require('zimbra').key).toBe('zimbra');
    expect(() => registry.require('pigeon')).toThrow(BadRequestException);
    expect(() => registry.require('pigeon')).toThrow(
      'Mail provider "pigeon" is not supported on this server yet.',
    );
  });

  it('lists every definition and looks one up without the availability check', () => {
    const registry = new ConnectorRegistry([zimbra, ews]);
    expect(registry.all().map((d) => d.key)).toEqual(['zimbra', 'ews']);
    expect(registry.get('ews')).toBe(ews);
    expect(registry.get('nope')).toBeUndefined();
  });

  it('refuses an unavailable connector with its stated reason', () => {
    const registry = new ConnectorRegistry([ews]);
    expect(() => registry.require('ews')).toThrow(BadRequestException);
    expect(() => registry.require('ews')).toThrow(/MAIL_CRED_KEY/);
  });

  it('merges capabilities one-directionally — an override can disable, never enable', () => {
    const registry = new ConnectorRegistry([zimbra, limited]);
    // disable what the connector claims
    expect(registry.effectiveCapabilities('zimbra', { structuredSearch: false }).structuredSearch).toBe(false);
    // enabling what it does not claim is ignored
    expect(registry.effectiveCapabilities('limited', { structuredSearch: true }).structuredSearch).toBe(false);
    // an explicit true on a claimed capability and an absent override both keep it
    expect(registry.effectiveCapabilities('zimbra', { twoFactor: true }).twoFactor).toBe(true);
    expect(registry.effectiveCapabilities('zimbra', {}).twoFactor).toBe(true);
    // untouched keys are unaffected by an override on another key
    expect(registry.effectiveCapabilities('zimbra', { structuredSearch: false }).freeBusy).toBe(true);
  });

  it('effectiveCapabilities refuses an unknown connector', () => {
    expect(() => new ConnectorRegistry([]).effectiveCapabilities('x', {})).toThrow(BadRequestException);
  });

  it('forUser still returns the same provider instances and the same error', () => {
    const resolver = new MailProviderResolver(
      zimbraService as any, undefined, ewsService as any,
      new ConnectorRegistry([stub('zimbra', zimbraService, caps()), stub('ews', ewsService, caps())]),
    );
    expect(resolver.forUser({ provider: 'zimbra' } as any)).toBe(zimbraService);
    expect(resolver.forUser({ provider: 'ews' } as any)).toBe(ewsService);
    expect(() => resolver.forUser({ provider: 'nope' } as any)).toThrow(
      'Mail provider "nope" is not supported on this server yet.',
    );
  });
});
