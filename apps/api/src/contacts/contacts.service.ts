import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MailProviderResolver } from '../provider/mail-provider.resolver';
import { buildMailSession } from '../provider/mail-session';
import { capabilityEnabled } from '../provider/capability.guard';
import { ProviderContact } from '../provider/provider-types';

export type AutocompleteSuggestion =
  | { email: string; display: string }
  | {
      kind: 'group';
      groupId: string;
      display: string;
      memberCount: number;
      members: Array<{ email: string; name?: string }>;
    };

export interface ContactData {
  firstName?: string;
  lastName?: string;
  fullName?: string;
  nickname?: string;
  company?: string;
  jobTitle?: string;
  email?: string;
  email2?: string;
  email3?: string;
  phone?: string;
  mobile?: string;
  homePhone?: string;
  notes?: string;
}

@Injectable()
export class ContactsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly resolver: MailProviderResolver,
  ) {}

  private async getUser(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (!user.authToken)
      throw new UnauthorizedException('Please log in again to connect to Zimbra.');
    return user;
  }

  /**
   * The caller's normalised address, for local ACL reads only.
   *
   * Deliberately NOT `getUser`: that throws when `authToken` is null, which is
   * right before a provider call but wrong here — listing groups is a database
   * read and must keep working when a user's Zimbra token has expired.
   */
  private async getUserEmail(userId: string): Promise<string> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    if (!user) throw new NotFoundException('User not found');
    return user.email.trim().toLowerCase();
  }

  /**
   * Resolve what the caller may do with a group, or refuse.
   *
   * Refusal is always NotFoundException, never Forbidden — a stranger must not
   * be able to probe whether a group id exists.
   */
  private async requireGroupAccess(
    userId: string,
    groupId: string,
    need: 'read' | 'write' | 'own',
  ) {
    const email = await this.getUserEmail(userId);
    const group = await this.prisma.contactGroup.findFirst({
      where: {
        id: groupId,
        OR: [
          { userId },
          { invites: { some: { invitedEmail: email } } },
        ],
      },
      include: { invites: true },
    });
    if (!group) throw new NotFoundException('Group not found');

    const isOwner = group.userId === userId;
    if (need === 'own' && !isOwner) throw new NotFoundException('Group not found');
    if (need === 'write' && !isOwner) {
      const mine = group.invites.find(
        (i) => i.invitedEmail.trim().toLowerCase() === email,
      );
      if (mine?.role !== 'EDITOR') throw new NotFoundException('Group not found');
    }
    return { group, isOwner };
  }

  /**
   * Convert a flat ContactData object (the REST/form shape) into the neutral
   * Partial<ProviderContact> the provider layer speaks. Zimbra-wire
   * serialization (the attrs array) now lives in
   * zimbra.mappers.ts#mapProviderContactToZimbraAttrs — this only builds the
   * role-tagged emails/phones arrays, which are ALSO exactly the shape the
   * `Contact.emails`/`Contact.phones` JSON columns store (and what apps/web
   * reads off the REST response), so the same object serves both the Zimbra
   * call and the Prisma write below.
   */
  private dataToProviderContact(data: ContactData): Partial<ProviderContact> {
    const emails: ProviderContact['emails'] = [];
    if (data.email) emails.push({ email: data.email, type: 'work', primary: true });
    if (data.email2) emails.push({ email: data.email2, type: 'personal' });
    if (data.email3) emails.push({ email: data.email3, type: 'other' });

    const phones: ProviderContact['phones'] = [];
    if (data.phone) phones.push({ number: data.phone, type: 'work' });
    if (data.mobile) phones.push({ number: data.mobile, type: 'mobile' });
    if (data.homePhone) phones.push({ number: data.homePhone, type: 'home' });

    const fullName =
      data.fullName ??
      (data.firstName || data.lastName
        ? [data.firstName, data.lastName].filter(Boolean).join(' ')
        : null);

    return {
      displayName: fullName,
      firstName: data.firstName,
      lastName: data.lastName,
      nickname: data.nickname,
      company: data.company,
      jobTitle: data.jobTitle,
      emails,
      phones,
      notes: data.notes,
    };
  }

  // ── Autocomplete (used by compose form) ────────────────────────────────────

  /**
   * Run AutoCompleteRequest (personal contacts + GAL via includeGal:1) and
   * SearchGalRequest in parallel, then merge + deduplicate by email address.
   * This ensures organisation-wide contacts always appear even when the
   * AutoComplete index hasn't indexed a GAL entry yet.
   */
  async autocomplete(
    userId: string,
    query: string,
    opts: { includeGroups?: boolean } = {},
  ): Promise<AutocompleteSuggestion[]> {
    const q = (query ?? '').trim();
    if (!q) return [];
    const user = await this.getUser(userId);
    const provider = this.resolver.forUser(user);
    const session = buildMailSession(user);
    const [personal, gal, history] = await Promise.all([
      provider.autoCompleteContacts(session, q),
      // Directory search switched off for this institution: autocomplete still
      // works from personal contacts and mail history, so skip rather than fail.
      capabilityEnabled(session, 'galSearch')
        ? provider.searchGal(session, q)
        : Promise.resolve<Array<{ email: string; display: string }>>([]),
      this.autocompleteFromHistory(userId, q),
    ]);

    // Merge priority: Zimbra personal contacts + GAL first (richer display names
    // and organisational data), then fill in any addresses the user has seen in
    // their mail history — this matches Zimbra Web Client's behaviour where
    // previously-emailed-with addresses autocomplete even without being saved.
    const seen = new Set<string>();
    const merged: Array<{ email: string; display: string }> = [];
    for (const item of [...personal, ...gal, ...history]) {
      const key = item.email.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(item);
      }
    }
    // Groups rank above addresses — someone typing their group's name wants the
    // group — and sit outside the 20-address cap so a match is never crowded out.
    const groups = opts.includeGroups
      ? await this.autocompleteGroups(userId, q)
      : [];
    return [...groups, ...merged.slice(0, 20)];
  }

  /**
   * Search the user's own mail history for addresses matching the query —
   * covers senders of received mail and recipients of sent mail, so the user
   * can autocomplete anyone they've corresponded with even if that person
   * isn't saved as a contact or in the GAL.
   *
   * Postgres-specific: identifiers are camelCase in the schema so they need
   * double-quoting (otherwise Postgres folds to lowercase), and we use ILIKE
   * for case-insensitive matching. JSONB recipient columns are cast to text
   * so LIKE works — good enough since we re-filter each entry in JS below.
   */
  private async autocompleteFromHistory(
    userId: string,
    query: string,
  ): Promise<Array<{ email: string; display: string }>> {
    const q = query.trim();
    if (q.length < 2) return [];
    const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;

    type Row = {
      fromEmail: string;
      fromName: string | null;
      toRecipients: unknown;
      ccRecipients: unknown;
      bccRecipients: unknown;
    };
    let rows: Row[] = [];
    try {
      rows = await this.prisma.$queryRaw<Row[]>`
        SELECT "fromEmail", "fromName", "toRecipients", "ccRecipients", "bccRecipients"
        FROM messages
        WHERE "userId" = ${userId}
          AND (
            "fromEmail"              ILIKE ${like} OR
            "fromName"               ILIKE ${like} OR
            "toRecipients"::text     ILIKE ${like} OR
            "ccRecipients"::text     ILIKE ${like} OR
            "bccRecipients"::text    ILIKE ${like}
          )
        ORDER BY "receivedAt" DESC
        LIMIT 300
      `;
    } catch (err: any) {
      // Never throw — autocomplete must degrade gracefully to Zimbra-only results
      console.warn(`autocompleteFromHistory: ${err?.message ?? err}`);
      return [];
    }

    const qLower = q.toLowerCase();
    const map = new Map<string, { email: string; display: string }>();
    const consider = (email?: string | null, name?: string | null) => {
      if (!email) return;
      const trimmed = email.trim();
      if (!trimmed) return;
      const hay = `${trimmed} ${name ?? ''}`.toLowerCase();
      if (!hay.includes(qLower)) return;
      const key = trimmed.toLowerCase();
      if (map.has(key)) return;
      const display = name && name.trim() && name.trim() !== trimmed ? name.trim() : trimmed;
      map.set(key, { email: trimmed, display });
    };

    // JSONB columns are returned as already-parsed objects/arrays by the pg driver.
    const toArray = (v: unknown): Array<{ email?: string; name?: string | null }> => {
      if (Array.isArray(v)) return v as any[];
      if (typeof v === 'string') {
        try { const parsed = JSON.parse(v); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
      }
      return [];
    };

    for (const r of rows) {
      consider(r.fromEmail, r.fromName);
      for (const field of [r.toRecipients, r.ccRecipients, r.bccRecipients]) {
        for (const entry of toArray(field)) consider(entry?.email, entry?.name ?? null);
      }
      if (map.size >= 40) break;
    }

    return Array.from(map.values());
  }

  /**
   * Groups the caller may send to whose name matches the query.
   *
   * Never throws — a failure here must degrade to address-only suggestions
   * rather than breaking the recipient field.
   */
  private async autocompleteGroups(
    userId: string,
    query: string,
  ): Promise<AutocompleteSuggestion[]> {
    try {
      const email = await this.getUserEmail(userId);
      const groups = await this.prisma.contactGroup.findMany({
        where: {
          name: { contains: query, mode: 'insensitive' },
          OR: [
            { userId },
            { invites: { some: { invitedEmail: email } } },
          ],
        },
        orderBy: { name: 'asc' },
        take: 5,
      });
      return groups.map((g) => {
        const members = (Array.isArray(g.members) ? g.members : []) as Array<{
          email: string;
          name?: string;
        }>;
        return {
          kind: 'group' as const,
          groupId: g.id,
          display: g.name,
          memberCount: members.length,
          members,
        };
      });
    } catch (err: any) {
      console.warn(`autocompleteGroups: ${err?.message ?? err}`);
      return [];
    }
  }

  // ── List / sync ────────────────────────────────────────────────────────────

  async getContacts(userId: string, query?: string, sync = false): Promise<any[]> {
    const user = await this.getUser(userId);

    const count = await this.prisma.contact.count({ where: { userId } });
    if (count === 0 || sync) {
      await this.syncFromZimbra(userId, user);
    }

    const where: any = { userId };
    if (query && query.trim()) {
      const q = query.trim();
      // SQLite's LIKE is case-insensitive for ASCII by default; no mode needed.
      where.OR = [
        { firstName: { contains: q } },
        { lastName:  { contains: q } },
        { fullName:  { contains: q } },
        { company:   { contains: q } },
        { nickname:  { contains: q } },
      ];
    }

    return this.prisma.contact.findMany({
      where,
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      take: 300,
    });
  }

  private async syncFromZimbra(userId: string, user: any): Promise<void> {
    const contacts = await this.resolver.forUser(user).getContacts(buildMailSession(user));

    for (const c of contacts) {
      // `String(raw.id)` in the mapper always yields a non-empty string (even
      // "undefined" when Zimbra omits `id`), so this guard never actually
      // trips — kept to match the pre-Task-7 `if (!parsed.zimbraId) continue`
      // exactly rather than silently dropping a defensive check.
      if (!c.id) continue;

      await this.prisma.contact.upsert({
        where: { userId_zimbraId: { userId, zimbraId: c.id } },
        create: {
          userId,
          zimbraId: c.id,
          firstName: c.firstName ?? null,
          lastName:  c.lastName ?? null,
          fullName:  c.displayName,
          nickname:  c.nickname ?? null,
          company:   c.company ?? null,
          jobTitle:  c.jobTitle ?? null,
          emails:    c.emails as any,
          phones:    c.phones as any,
          notes:     c.notes ?? null,
          syncedAt:  new Date(),
        },
        update: {
          firstName: c.firstName ?? null,
          lastName:  c.lastName ?? null,
          fullName:  c.displayName,
          nickname:  c.nickname ?? null,
          company:   c.company ?? null,
          jobTitle:  c.jobTitle ?? null,
          emails:    c.emails as any,
          phones:    c.phones as any,
          notes:     c.notes ?? null,
          syncedAt:  new Date(),
        },
      });
    }
  }

  // ── Create ─────────────────────────────────────────────────────────────────

  async createContact(userId: string, data: ContactData): Promise<any> {
    const user = await this.getUser(userId);
    const providerContact = this.dataToProviderContact(data);
    const created = await this.resolver.forUser(user).createContact(buildMailSession(user), providerContact);

    return this.prisma.contact.create({
      data: {
        userId,
        zimbraId:  created.id,
        firstName: data.firstName ?? null,
        lastName:  data.lastName  ?? null,
        fullName:  providerContact.displayName ?? null,
        nickname:  data.nickname  ?? null,
        company:   data.company   ?? null,
        jobTitle:  data.jobTitle  ?? null,
        emails:    providerContact.emails as any,
        phones:    providerContact.phones as any,
        notes:     data.notes ?? null,
        syncedAt:  new Date(),
      },
    });
  }

  // ── Update ─────────────────────────────────────────────────────────────────

  async updateContact(
    userId: string,
    contactId: string,
    data: ContactData,
  ): Promise<any> {
    const user = await this.getUser(userId);
    const contact = await this.prisma.contact.findFirst({
      where: { id: contactId, userId },
    });
    if (!contact) throw new NotFoundException('Contact not found');

    const providerContact = this.dataToProviderContact(data);
    await this.resolver.forUser(user).modifyContact(buildMailSession(user), contact.zimbraId, providerContact);

    return this.prisma.contact.update({
      where: { id: contactId },
      data: {
        firstName: data.firstName ?? null,
        lastName:  data.lastName  ?? null,
        fullName:  providerContact.displayName ?? null,
        nickname:  data.nickname  ?? null,
        company:   data.company   ?? null,
        jobTitle:  data.jobTitle  ?? null,
        emails:    providerContact.emails as any,
        phones:    providerContact.phones as any,
        notes:     data.notes ?? null,
      },
    });
  }

  // ── Delete ─────────────────────────────────────────────────────────────────

  async deleteContact(
    userId: string,
    contactId: string,
  ): Promise<{ success: boolean }> {
    const user = await this.getUser(userId);
    const contact = await this.prisma.contact.findFirst({
      where: { id: contactId, userId },
    });
    if (!contact) throw new NotFoundException('Contact not found');

    await this.resolver.forUser(user).deleteContact(buildMailSession(user), contact.zimbraId);
    await this.prisma.contact.delete({ where: { id: contactId } });
    return { success: true };
  }

  // ── Contact Groups ────────────────────────────────────────────────────────

  async getGroups(userId: string) {
    const email = await this.getUserEmail(userId);
    return this.prisma.contactGroup.findMany({
      where: {
        OR: [
          { userId },
          { invites: { some: { invitedEmail: email } } },
        ],
      },
      include: { invites: true },
      orderBy: { name: 'asc' },
    });
  }

  async createGroup(userId: string, data: { name: string; description?: string; members?: { email: string; name?: string }[] }) {
    return this.prisma.contactGroup.create({
      data: {
        userId,
        name: data.name,
        description: data.description ?? null,
        members: (data.members ?? []) as any,
      },
    });
  }

  async updateGroup(userId: string, groupId: string, data: { name?: string; description?: string; members?: { email: string; name?: string }[] }) {
    await this.requireGroupAccess(userId, groupId, 'write');
    return this.prisma.contactGroup.update({
      where: { id: groupId },
      data: {
        ...(data.name !== undefined && { name: data.name }),
        ...(data.description !== undefined && { description: data.description }),
        ...(data.members !== undefined && { members: data.members as any }),
      },
      // Same shape as getGroups. The client decides whether to keep showing the
      // Edit control by looking for its own EDITOR invite, so a response without
      // `invites` reads as "no longer editable" and the button vanishes until the
      // next full load.
      include: { invites: true },
    });
  }

  async deleteGroup(userId: string, groupId: string): Promise<{ success: boolean }> {
    await this.requireGroupAccess(userId, groupId, 'own');
    await this.prisma.contactGroup.delete({ where: { id: groupId } });
    return { success: true };
  }

  // ── Group sharing ─────────────────────────────────────────────────────────

  async listShares(userId: string, groupId: string) {
    await this.requireGroupAccess(userId, groupId, 'read');
    return this.prisma.groupInvite.findMany({
      where: { groupId },
      orderBy: { createdAt: 'asc' },
    });
  }

  async addShare(
    userId: string,
    groupId: string,
    data: { email: string; role?: 'VIEWER' | 'EDITOR' },
  ) {
    await this.requireGroupAccess(userId, groupId, 'own');

    const invitedEmail = data.email.trim().toLowerCase();
    const me = await this.getUserEmail(userId);
    if (invitedEmail === me) {
      throw new BadRequestException('You already own this group');
    }

    const role = data.role ?? 'VIEWER';
    // Upsert rather than create: @@unique([groupId, invitedEmail]) means a
    // second invite to the same person is a role change, not an error.
    return this.prisma.groupInvite.upsert({
      where: { groupId_invitedEmail: { groupId, invitedEmail } },
      update: { role },
      create: { groupId, invitedEmail, invitedBy: userId, role },
    });
  }

  async removeShare(
    userId: string,
    groupId: string,
    inviteId: string,
  ): Promise<{ success: boolean }> {
    await this.requireGroupAccess(userId, groupId, 'own');
    // Scoped by groupId so an invite id from another group cannot be revoked
    // by someone who happens to own a different group.
    const invite = await this.prisma.groupInvite.findFirst({
      where: { id: inviteId, groupId },
    });
    if (!invite) throw new NotFoundException('Share not found');
    await this.prisma.groupInvite.delete({ where: { id: inviteId } });
    return { success: true };
  }
}
