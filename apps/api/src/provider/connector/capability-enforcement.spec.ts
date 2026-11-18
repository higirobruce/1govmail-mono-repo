import { BadRequestException } from '@nestjs/common';
import { CalendarService } from '../../calendar/calendar.service';
import { ContactsService } from '../../contacts/contacts.service';
import { MailService } from '../../mail/mail.service';
import { SettingsService } from '../../settings/settings.service';
import { ZimbraService } from '../../zimbra/zimbra.service';
import { CapabilityNotSupportedError } from '../capability.error';
import { connectorCache } from './connector.cache';
import { testRegistry, testResolver } from './testing';

const USER = {
  id: 'u1', email: 'me@risa.gov.rw', zimbraHost: 'mail.risa.gov.rw', authToken: 'tok', csrfToken: 'c',
  tokenExpiry: new Date(Date.now() + 60_000), provider: 'zimbra', institutionId: 'risa',
};

/** Bind the cache to one institution whose overrides disable the given keys. */
async function disable(...keys: string[]) {
  const overrides = Object.fromEntries(keys.map((k) => [k, false]));
  connectorCache.clear();
  connectorCache.bind({
    registry: testRegistry(new ZimbraService()),
    prisma: {
      institution: {
        findMany: async () => [
          { id: 'risa', provider: 'zimbra', enabled: true, config: {}, capabilityOverrides: overrides, policy: {} },
        ],
        findUnique: async () => null,
      },
    } as any,
  });
  await connectorCache.refresh();
}

const prismaWithUser = (extra: Record<string, unknown> = {}) =>
  ({ user: { findUnique: jest.fn().mockResolvedValue(USER) }, ...extra }) as any;

describe('server-side capability enforcement', () => {
  afterEach(() => connectorCache.clear());

  describe('calendar', () => {
    const zimbra = { getFreeBusy: jest.fn(), sendInviteReply: jest.fn() };
    const make = () =>
      new CalendarService(
        prismaWithUser({ calendarEvent: { findFirst: jest.fn().mockResolvedValue({ id: 'e1', zimbraId: 'z1' }) } }),
        testResolver(zimbra as any),
        {} as any,
      );
    beforeEach(() => jest.clearAllMocks());

    it('refuses freeBusy when disabled, and never reaches the provider', async () => {
      await disable('freeBusy');
      await expect(make().getFreeBusy('u1', 'a@risa.gov.rw', new Date(0), new Date(1))).rejects.toThrow(CapabilityNotSupportedError);
      await expect(make().getFreeBusyBatch('u1', ['a@risa.gov.rw'], new Date(0), new Date(1))).rejects.toThrow(CapabilityNotSupportedError);
      expect(zimbra.getFreeBusy).not.toHaveBeenCalled();
    });

    it('serves freeBusy when the capability is left on', async () => {
      await disable('inviteReply');
      zimbra.getFreeBusy.mockResolvedValue({ busy: [], tentative: [], unavailable: [] });
      await expect(make().getFreeBusy('u1', 'a@risa.gov.rw', new Date(0), new Date(1))).resolves.toMatchObject({ email: 'a@risa.gov.rw' });
    });

    it('refuses an invite reply when disabled', async () => {
      await disable('inviteReply');
      await expect(make().rsvpEvent('u1', 'e1', 'ACCEPT')).rejects.toThrow(CapabilityNotSupportedError);
      expect(zimbra.sendInviteReply).not.toHaveBeenCalled();
    });
  });

  describe('contacts', () => {
    it('skips directory search (without failing autocomplete) when galSearch is off', async () => {
      await disable('galSearch');
      const searchGal = jest.fn().mockResolvedValue([{ email: 'gal@risa.gov.rw', display: 'Gal' }]);
      const provider = {
        autoCompleteContacts: jest.fn().mockResolvedValue([{ email: 'p@risa.gov.rw', display: 'P' }]),
        searchGal,
      };
      const prisma = prismaWithUser({ $queryRaw: jest.fn().mockResolvedValue([]), contactGroup: { findMany: jest.fn() } });
      const svc = new ContactsService(prisma, { forUser: () => provider } as any);
      const out = await svc.autocomplete('u1', 'p');
      expect(searchGal).not.toHaveBeenCalled();
      expect(out.map((o: any) => o.email)).toEqual(['p@risa.gov.rw']);
    });
  });

  describe('settings', () => {
    const zimbra = () => ({
      capabilities: new ZimbraService().capabilities, name: 'zimbra' as const,
      getPrefs: jest.fn().mockResolvedValue({}), getIdentities: jest.fn().mockResolvedValue([]),
      getSignatures: jest.fn().mockResolvedValue([]),
      modifyPrefs: jest.fn(), modifyIdentity: jest.fn(), createSignature: jest.fn(),
      modifySignature: jest.fn(), deleteSignature: jest.fn(), changePassword: jest.fn(),
    });
    const make = (z: any) =>
      new SettingsService(
        { ...prismaWithUser(), userAiProfile: { findUnique: jest.fn() } } as any,
        testResolver(z),
      );

    it.each([
      ['serverPrefs', (s: SettingsService) => s.updatePrefs('u1', { a: 'b' }), 'modifyPrefs'],
      ['identities', (s: SettingsService) => s.updateIdentity('u1', 'i', { a: 'b' }), 'modifyIdentity'],
      ['signatures', (s: SettingsService) => s.createSignature('u1', { name: 'n', contentHtml: '<p/>' }), 'createSignature'],
      ['signatures', (s: SettingsService) => s.updateSignature('u1', 's', { name: 'n', contentHtml: '<p/>' }), 'modifySignature'],
      ['signatures', (s: SettingsService) => s.deleteSignature('u1', 's'), 'deleteSignature'],
      ['changePassword', (s: SettingsService) => s.changePassword('u1', 'oldpass', 'newpass1'), 'changePassword'],
    ])('refuses a disabled %s server-side', async (cap, call, providerMethod) => {
      await disable(cap);
      const z = zimbra();
      await expect(call(make(z))).rejects.toThrow(CapabilityNotSupportedError);
      expect((z as any)[providerMethod]).not.toHaveBeenCalled();
    });

    it('reports the effective capabilities to the client', async () => {
      await disable('signatures');
      const z = zimbra();
      const out = await make(z).getSettings('u1');
      expect(out.capabilities.signatures).toBe(false);
      expect(out.capabilities.identities).toBe(true);
      expect(z.getSignatures).not.toHaveBeenCalled();
    });
  });

  describe('mail', () => {
    const makeMail = (zimbra: any, prisma: any) =>
      new MailService(prisma, testResolver(zimbra), {} as any, {} as any);

    it('falls back to text search instead of throwing when structuredSearch is off', async () => {
      await disable('structuredSearch');
      const zimbra = {
        searchStructured: jest.fn(),
        searchMessages: jest.fn().mockResolvedValue({ messages: [], total: 0, more: false }),
      };
      const prisma = prismaWithUser({
        folder: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        message: { upsert: jest.fn() },
        $transaction: jest.fn((ops: any[]) => Promise.all(ops)),
      });
      await makeMail(zimbra, prisma).searchStructured('u1', { subject: 'Budget', from: 'ann' }, 50, 0);
      expect(zimbra.searchMessages).toHaveBeenCalledWith(expect.anything(), 'Budget ann', 50, 0);
      expect(zimbra.searchStructured).not.toHaveBeenCalled();
    });

    it('still uses structured search when it is left on', async () => {
      await disable('freeBusy');
      const zimbra = {
        searchStructured: jest.fn().mockResolvedValue({ messages: [], total: 0, more: false }),
        searchMessages: jest.fn(),
      };
      const prisma = prismaWithUser({
        folder: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        message: { upsert: jest.fn() },
        $transaction: jest.fn((ops: any[]) => Promise.all(ops)),
      });
      await makeMail(zimbra, prisma).searchStructured('u1', { subject: 'Budget' }, 50, 0);
      expect(zimbra.searchStructured).toHaveBeenCalled();
      expect(zimbra.searchMessages).not.toHaveBeenCalled();
    });

    it('gives a clear 400 (not a silent full-mailbox search) when only non-text filters are given', async () => {
      await disable('structuredSearch');
      const zimbra = { searchStructured: jest.fn(), searchMessages: jest.fn() };
      await expect(makeMail(zimbra, prismaWithUser()).searchStructured('u1', { unread: true }, 50, 0))
        .rejects.toThrow(BadRequestException);
      expect(zimbra.searchMessages).not.toHaveBeenCalled();
    });

    it('refuses an upload-bearing send when attachmentUpload is off, before anything is sent', async () => {
      await disable('attachmentUpload');
      const zimbra = { uploadAttachment: jest.fn(), sendMessage: jest.fn() };
      const prisma = prismaWithUser({
        message: { findFirst: jest.fn() },
        userAiProfile: { findUnique: jest.fn() },
      });
      const file = { originalname: 'a.txt', mimetype: 'text/plain', buffer: Buffer.from('x') } as any;
      await expect(
        makeMail(zimbra, prisma).sendMessage('u1', { to: ['b@risa.gov.rw'], subject: 's', body: '<p>hi</p>' }, [file]),
      ).rejects.toThrow(CapabilityNotSupportedError);
      expect(zimbra.uploadAttachment).not.toHaveBeenCalled();
      expect(zimbra.sendMessage).not.toHaveBeenCalled();
    });
  });
});
