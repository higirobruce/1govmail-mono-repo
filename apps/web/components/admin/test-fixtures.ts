import type { ConnectorInfo, InstitutionDetail } from '@/lib/adminApi';

const allOn = {
  signatures: true, identities: true, serverPrefs: true, changePassword: true, twoFactor: true,
  structuredSearch: true, galSearch: true, freeBusy: true, attachmentUpload: true, inviteReply: true,
};
const allOff = Object.fromEntries(Object.keys(allOn).map((k) => [k, false])) as typeof allOn;

export const zimbraConnector: ConnectorInfo = {
  key: 'zimbra',
  label: 'Zimbra',
  description: 'Zimbra SOAP/REST',
  capabilities: allOn,
  available: { ok: true },
  fields: [
    { key: 'host', label: 'Server host', type: 'host', required: true, placeholder: 'mail.risa.gov.rw' },
    { key: 'verifyTls', label: 'Verify TLS certificate', type: 'boolean', required: false, default: true },
  ],
};

export const exchangeConnector: ConnectorInfo = {
  key: 'ews',
  label: 'Exchange',
  description: 'Exchange Web Services',
  capabilities: { ...allOn, twoFactor: false },
  available: { ok: true },
  fields: [
    { key: 'host', label: 'Server host', type: 'host', required: true, placeholder: 'webmail.minaffet.gov.rw' },
    { key: 'ntlmDomain', label: 'NetBIOS domain', type: 'text', required: true, placeholder: 'MINAFFET' },
    { key: 'version', label: 'Exchange version', type: 'select', required: false, default: '2016',
      options: [{ value: '2013', label: 'Exchange 2013' }, { value: '2016', label: 'Exchange 2016' }] },
    { key: 'timeoutSec', label: 'Timeout (seconds)', type: 'number', required: false, default: 30 },
    { key: 'clientSecret', label: 'Client secret', type: 'password', required: false, secret: true },
  ],
};

export const unavailableExchange: ConnectorInfo = {
  ...exchangeConnector,
  capabilities: allOff,
  available: { ok: false, reason: 'This server is missing MAIL_CRED_KEY' },
};

export const minaffetDetail: InstitutionDetail = {
  id: 'minaffet',
  label: 'MINAFFET',
  provider: 'ews',
  emailDomain: 'minaffet.gov.rw',
  enabled: true,
  position: 1,
  activeSessions: 47,
  lastHealthOk: true,
  lastHealthAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
  config: { host: 'webmail.minaffet.gov.rw', ntlmDomain: 'MINAFFET', version: '2016', timeoutSec: 30 },
  capabilityOverrides: {},
  policy: {},
  secretsSet: ['clientSecret'],
  createdByAdminId: 'a1',
  updatedByAdminId: 'a1',
};
