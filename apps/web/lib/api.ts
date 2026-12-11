import {
  MOCK_FOLDERS,
  MOCK_MESSAGES,
  MOCK_MESSAGE_DETAIL,
} from './mock-data';
import type { TodayPayload, TodayPrefs, TodayMode } from '@/types/today';
import { clearCardCache } from './ai/briefingCache';
import { clearBodyCache } from './mailBodyCache';
import { clearAttachmentBlobCache } from './attachmentBlobCache';

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api';
const USE_MOCK = process.env.NEXT_PUBLIC_USE_MOCK === 'true';

const EMPTY_COUNTED = { items: [], total: 0 };
const EMPTY_TODAY: TodayPayload = {
  date: '', tz: 'UTC', generatedAt: '',
  events: { items: [], available: true },
  mail: EMPTY_COUNTED,
  tasks: { overdue: EMPTY_COUNTED, today: EMPTY_COUNTED, reminders: EMPTY_COUNTED },
  commitments: { owe: EMPTY_COUNTED, waiting: EMPTY_COUNTED, resolveHints: EMPTY_COUNTED },
  docs: EMPTY_COUNTED,
  unavailable: [],
};

/**
 * Read the JWT from the Zustand persist store (localStorage key 'auth').
 * This is the single source of truth — avoids a separate 'access_token' key
 * that can fall out of sync with the Zustand state (e.g. after switching
 * between mock and real mode, or after a previous 401 cleared the old key).
 */
function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem('auth');
    if (raw) {
      const parsed = JSON.parse(raw) as { state?: { token?: string | null } };
      return parsed?.state?.token ?? null;
    }
  } catch {
    // corrupted storage — fall through to null
  }
  return null;
}

/** An HTTP failure from the API, carrying the status so callers need not parse messages. */
export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function request<T>(
  path: string,
  options: RequestInit & { timeoutMs?: number; noAuthRedirect?: boolean } = {},
): Promise<T> {
  const token = getToken();
  const { timeoutMs, noAuthRedirect, signal: callerSignal, ...init } = options;

  // Optional client-side timeout. Without it, a request that hangs at the
  // network level (the server accepts the connection but never responds) leaves
  // the caller's await pending forever — an infinite spinner with no error,
  // because fetch itself has no default timeout. With `timeoutMs` we abort and
  // throw a clean error the caller's catch can surface. Composes with a
  // caller-supplied AbortSignal (e.g. semantic search cancels on unmount).
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  if (timeoutMs) {
    controller = new AbortController();
    timer = setTimeout(() => { timedOut = true; controller!.abort(); }, timeoutMs);
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort();
      else callerSignal.addEventListener('abort', () => controller!.abort(), { once: true });
    }
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...init,
      signal: controller ? controller.signal : callerSignal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers,
      },
    });
  } catch (err: any) {
    if (timedOut) throw new Error('Request timed out — please try again');
    throw err; // caller-initiated abort or a genuine network error
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!res.ok) {
    // Only hard-redirect to /login when a token WAS sent and the server
    // still rejected it (genuine expiry / revocation). If we sent no token
    // the 401 is expected (unauthenticated call) and we just throw.
    // `noAuthRedirect` opts out for background callers (the send queue), which
    // must not log the user out or navigate away mid-view.
    if (res.status === 401 && token && !noAuthRedirect && typeof window !== 'undefined') {
      // Clear the persisted auth state so the store starts fresh on /login
      localStorage.removeItem('auth');
      localStorage.removeItem('access_token'); // legacy key, safe to clear
      clearCardCache(); // don't leak this user's briefing cards to the next login
      clearBodyCache(); // …nor their message bodies
      clearAttachmentBlobCache(); // …nor their attachment blobs
      window.location.replace('/login');
      throw new ApiError('Session expired — please log in again', 401);
    }
    const err = await res.json().catch(() => ({ message: res.statusText }));
    throw new ApiError(err.message ?? 'Request failed', res.status);
  }

  return res.json() as Promise<T>;
}

function delay<T>(data: T, ms = 120): Promise<T> {
  return new Promise((r) => setTimeout(() => r(data), ms));
}

export type ContactAddressSuggestionDTO = { kind?: undefined; email: string; display: string };

export type ContactSuggestionDTO =
  | ContactAddressSuggestionDTO
  | {
      kind: 'group';
      groupId: string;
      display: string;
      memberCount: number;
      members: Array<{ email: string; name?: string }>;
    };

/**
 * Autocomplete email addresses / names from Zimbra contacts + GAL.
 * Pass `includeGroups` to also receive the caller's contact groups — only
 * the compose recipient field wants these; single-address search fields
 * must not offer a group.
 *
 * Overloaded rather than a single optional-arg signature so the many
 * existing call sites that never pass `opts` keep inferring the narrower
 * address-only shape they were written against, instead of suddenly having
 * to narrow a `kind: 'group'` case they can never actually receive.
 */
function contactsAutocomplete(q: string): Promise<ContactAddressSuggestionDTO[]>;
function contactsAutocomplete(
  q: string,
  opts: { includeGroups: true },
): Promise<ContactSuggestionDTO[]>;
function contactsAutocomplete(
  q: string,
  opts?: { includeGroups?: boolean },
): Promise<ContactSuggestionDTO[]> {
  if (USE_MOCK) return delay<ContactSuggestionDTO[]>([]);
  const qs = new URLSearchParams({ q });
  if (opts?.includeGroups) qs.set('groups', 'true');
  return request<ContactSuggestionDTO[]>(`/contacts/autocomplete?${qs.toString()}`);
}

/** An item surfaced on the org digest — a meeting, a document, or minutes.
 *  `href` is omitted when the reader has nothing of their own to link to
 *  (e.g. a meeting they weren't invited to, or a document with no share
 *  link); the client must never synthesize one. */
export interface OrgItem {
  kind: 'meeting' | 'document' | 'minutes';
  id: string;
  title: string;
  at: string;
  participantCount: number;
  href?: string;
}

/** A themed section of the AI-written digest narrative. `heading` and `body`
 *  are model output and must only ever be rendered as text. `itemRefs` are
 *  opaque `kind:id` strings the client resolves against its own `OrgItem`s —
 *  the model never supplies a title or an href directly. */
export interface NarrativeSection {
  heading: string;
  body: string;
  itemRefs: string[];
}

export interface OrgDigestResponse {
  window: 'day' | 'week' | 'month';
  institutionId: string | null;
  narrative: NarrativeSection[] | null;
  ahead: OrgItem[];
  concluded: OrgItem[];
}

export const api = {
  people: {
    /** Deterministic per-person dossier facts — GET /people/dossier. */
    dossier: (email: string): Promise<PersonDossier> => {
      if (USE_MOCK) return delay(EMPTY_DOSSIER);
      return request<PersonDossier>(`/people/dossier?email=${encodeURIComponent(email.trim().toLowerCase())}`);
    },
  },

  contacts: {
    autocomplete: contactsAutocomplete,
    /** Fetch all contacts; sync=true forces a fresh pull from Zimbra. */
    getAll: (q?: string, sync = false) => {
      if (USE_MOCK) return delay<any[]>([]);
      const qs = new URLSearchParams();
      if (q) qs.set('q', q);
      if (sync) qs.set('sync', 'true');
      const str = qs.toString();
      return request<any[]>(`/contacts${str ? `?${str}` : ''}`);
    },
    create: (data: any) => {
      if (USE_MOCK) return delay({ id: `c-${Date.now()}`, ...data });
      return request<any>('/contacts', { method: 'POST', body: JSON.stringify(data) });
    },
    update: (id: string, data: any) => {
      if (USE_MOCK) return delay({ id, ...data });
      return request<any>(`/contacts/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
    },
    delete: (id: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<{ success: boolean }>(`/contacts/${id}`, { method: 'DELETE' });
    },
    groups: {
      getAll: () => {
        if (USE_MOCK) return delay<any[]>([]);
        return request<any[]>('/contacts/groups');
      },
      create: (data: { name: string; description?: string; members?: { email: string; name?: string }[] }) => {
        if (USE_MOCK) return delay({ id: `g-${Date.now()}`, ...data });
        return request<any>('/contacts/groups', { method: 'POST', body: JSON.stringify(data) });
      },
      update: (id: string, data: { name?: string; description?: string; members?: { email: string; name?: string }[] }) => {
        if (USE_MOCK) return delay({ id, ...data });
        return request<any>(`/contacts/groups/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
      },
      delete: (id: string) => {
        if (USE_MOCK) return delay({ success: true });
        return request<{ success: boolean }>(`/contacts/groups/${id}`, { method: 'DELETE' });
      },
      shares: {
        list: (groupId: string) => {
          if (USE_MOCK) return delay<any[]>([]);
          return request<any[]>(`/contacts/groups/${groupId}/shares`);
        },
        add: (groupId: string, data: { email: string; role?: 'VIEWER' | 'EDITOR' }) => {
          if (USE_MOCK) return delay({ id: `i-${Date.now()}`, ...data });
          return request<any>(`/contacts/groups/${groupId}/shares`, {
            method: 'POST',
            body: JSON.stringify(data),
          });
        },
        remove: (groupId: string, inviteId: string) => {
          if (USE_MOCK) return delay({ success: true });
          return request<{ success: boolean }>(
            `/contacts/groups/${groupId}/shares/${inviteId}`,
            { method: 'DELETE' },
          );
        },
      },
    },
  },

  org: {
    /** The institution-level digest. The server derives the institution from
     *  the caller; there is deliberately no parameter for it. */
    digest: (window: 'day' | 'week' | 'month' = 'week') => {
      if (USE_MOCK) {
        return delay<OrgDigestResponse>({ window, institutionId: null, narrative: null, ahead: [], concluded: [] });
      }
      return request<OrgDigestResponse>(`/org/digest?window=${window}`);
    },
  },

  calendar: {
    /** Fetch events in a date range. start/end are ISO strings. */
    getEvents: (start: string, end: string) => {
      if (USE_MOCK) return delay<any[]>([]);
      return request<any[]>(
        `/calendar/events?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`,
      );
    },
    /** Fetch full event details from Zimbra (complete attendee list). */
    getEvent: (id: string) => {
      if (USE_MOCK) return delay<any>(null);
      return request<any>(`/calendar/events/${id}`);
    },
    createEvent: (data: {
      title: string;
      description?: string;
      location?: string;
      startAt: string;
      endAt: string;
      allDay?: boolean;
      attendees?: string[];
      linkedMessageId?: string;
      linkedSubject?: string;
    }) => {
      if (USE_MOCK) return delay({ id: `e-${Date.now()}`, ...data });
      return request<any>('/calendar/events', { method: 'POST', body: JSON.stringify(data) });
    },
    updateEvent: (id: string, data: {
      title: string;
      description?: string;
      location?: string;
      startAt: string;
      endAt: string;
      allDay?: boolean;
      attendees?: string[];
      linkedMessageId?: string;
      linkedSubject?: string;
    }) => {
      if (USE_MOCK) return delay({ id, ...data });
      return request<any>(`/calendar/events/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
    },
    deleteEvent: (id: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<{ success: boolean }>(`/calendar/events/${id}`, { method: 'DELETE' });
    },
    rsvp: (id: string, verb: 'ACCEPT' | 'DECLINE' | 'TENTATIVE') => {
      if (USE_MOCK) return delay({ success: true });
      return request<{ success: boolean }>(`/calendar/events/${id}/rsvp`, {
        method: 'POST',
        body: JSON.stringify({ verb }),
      });
    },
    /** Batch free/busy: query multiple users in one request (parallel Zimbra calls on server). */
    getFreeBusyBatch: (emails: string[], start: string, end: string) => {
      if (USE_MOCK) return delay<any[]>(emails.map((email) => ({ email, busy: [], tentative: [], unavailable: [] })));
      return request<any[]>('/calendar/freebusy/batch', {
        method: 'POST',
        body: JSON.stringify({ emails, start, end }),
      });
    },
    /**
     * Query the free/busy schedule for any user on the same Zimbra server.
     * start/end are ISO strings covering the window to query.
     */
    getFreeBusy: (email: string, start: string, end: string) => {
      if (USE_MOCK) return delay<{
        email: string;
        busy: Array<{ s: number; e: number }>;
        tentative: Array<{ s: number; e: number }>;
        unavailable: Array<{ s: number; e: number }>;
      }>({ email, busy: [], tentative: [], unavailable: [] });
      return request<{
        email: string;
        busy: Array<{ s: number; e: number }>;
        tentative: Array<{ s: number; e: number }>;
        unavailable: Array<{ s: number; e: number }>;
      }>(
        `/calendar/freebusy?email=${encodeURIComponent(email)}&start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`,
      );
    },
    /** Create (or open) the minutes document for this event's occurrence.
     *  `linked: false` means the meeting had no iCalendar UID, so this
     *  document is not the canonical record for other attendees. */
    createMinutes: (eventId: string, body: { title: string; content: string }) => {
      if (USE_MOCK) return delay({ documentId: 'mock-doc', linked: true });
      return request<{ documentId: string; linked: boolean }>(
        `/calendar/events/${eventId}/minutes`,
        { method: 'POST', body: JSON.stringify(body) },
      );
    },
  },

  auth: {
    // No `institution` argument: the server derives it from the address domain.
    // GET /auth/institutions still exists for ops and non-web clients, but the
    // login form no longer needs it.
    login: (email: string, password: string) => {
      if (USE_MOCK)
        return delay({ accessToken: 'mock-token', user: { id: 'u1', email, displayName: 'Demo User', zimbraHost: 'mail.company.com' } });
      return request<
        | { accessToken: string; user: any }
        | { requiresTwoFactor: true; twoFactorToken: string }
      >('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
    },
    twoFactor: (twoFactorToken: string, code: string) => {
      return request<{ accessToken: string; user: any }>('/auth/two-factor', {
        method: 'POST',
        body: JSON.stringify({ twoFactorToken, code }),
      });
    },
    me: () => {
      if (USE_MOCK) return delay({ id: 'u1', email: 'demo@company.com', displayName: 'Demo User', zimbraHost: 'mail.company.com' });
      return request<any>('/auth/me');
    },
    logout: () => {
      if (USE_MOCK) return delay(undefined);
      return request<void>('/auth/logout', { method: 'POST' });
    },
    getSessions: () => {
      if (USE_MOCK) return delay<any[]>([]);
      return request<any[]>('/auth/sessions');
    },
    revokeSession: (id: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<any>(`/auth/sessions/${id}`, { method: 'DELETE' });
    },
    revokeOtherSessions: () => {
      if (USE_MOCK) return delay({ success: true, revoked: 0 });
      return request<any>('/auth/sessions/revoke-others', { method: 'POST' });
    },
  },

  mail: {
    getFolders: (opts?: { signal?: AbortSignal }) => {
      if (USE_MOCK) return delay(MOCK_FOLDERS);
      return request<any[]>('/mail/folders', { signal: opts?.signal });
    },
    getMessages: (folderId: string, limit = 50, offset = 0, opts?: { signal?: AbortSignal }) => {
      if (USE_MOCK)
        return delay({ messages: MOCK_MESSAGES, total: 120, offset: 0, limit: 50, hasMore: true });
      return request<any>(`/mail/folders/${folderId}/messages?limit=${limit}&offset=${offset}`, { signal: opts?.signal });
    },
    getMessage: (messageId: string, opts?: { signal?: AbortSignal }) => {
      if (USE_MOCK)
        return delay(messageId === 'm1' ? MOCK_MESSAGE_DETAIL : MOCK_MESSAGES.find((m) => m.id === messageId) ?? MOCK_MESSAGE_DETAIL);
      return request<any>(`/mail/messages/${messageId}`, { signal: opts?.signal });
    },
    /** Fetch all messages in the same conversation, ordered oldest → newest.
     *  Body fields are omitted — fetch individual messages via getMessage on expand. */
    getConversation: (messageId: string) => {
      if (USE_MOCK) return delay<{ conversationId: string | null; messages: any[] }>({ conversationId: null, messages: [] });
      return request<{ conversationId: string | null; messages: any[] }>(
        `/mail/messages/${messageId}/conversation`,
      );
    },
    search: (query: string, limit = 50, offset = 0) => {
      if (USE_MOCK) return delay({ messages: MOCK_MESSAGES.filter(m => JSON.stringify(m).toLowerCase().includes(query.toLowerCase())), total: 0, offset: 0, limit: 50, hasMore: false });
      return request<any>(`/mail/search?q=${encodeURIComponent(query)}&limit=${limit}&offset=${offset}`, { timeoutMs: 20000 });
    },
    /** Structured (field-by-field) search — POST /mail/search/advanced. Same response shape as `search`. */
    searchAdvanced: (filter: MailSearchFilter, limit = 50, offset = 0) => {
      if (USE_MOCK) return delay({ messages: [], total: 0, offset: 0, limit, hasMore: false });
      return request<any>('/mail/search/advanced', {
        method: 'POST',
        body: JSON.stringify({ ...filter, limit, offset }),
        timeoutMs: 20000,
      });
    },
    /** Semantic (vector) mail search — phase 4. Same response shape as `search`. */
    semanticSearch: (query: string, limit = 5, opts?: { signal?: AbortSignal }) => {
      if (USE_MOCK) return delay({ messages: [], total: 0, offset: 0, limit, hasMore: false });
      return request<any>(`/mail/search/semantic?q=${encodeURIComponent(query)}&limit=${limit}`, { signal: opts?.signal });
    },
    send: (payload: any, opts?: { noAuthRedirect?: boolean }) => {
      if (USE_MOCK) return delay({ success: true });
      return request<any>('/mail/send', {
        method: 'POST',
        body: JSON.stringify(payload),
        noAuthRedirect: opts?.noAuthRedirect,
      });
    },
    /** Send a message with file attachments using multipart/form-data. */
    sendWithFiles: (payload: any, files: File[], opts?: { noAuthRedirect?: boolean }): Promise<any> => {
      if (USE_MOCK) return delay({ success: true });
      const token = getToken();
      const fd = new FormData();
      fd.append('payload', JSON.stringify(payload));
      files.forEach((f) => fd.append('attachments', f, f.name));
      return fetch(`${API_BASE}/mail/send-with-attachments`, {
        method: 'POST',
        // Do NOT set Content-Type — browser sets it with multipart boundary
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: fd,
      }).then(async (res) => {
        if (!res.ok) {
          if (res.status === 401 && token && !opts?.noAuthRedirect && typeof window !== 'undefined') {
            localStorage.removeItem('auth');
            window.location.replace('/login');
            throw new ApiError('Session expired — please log in again', 401);
          }
          const err = await res.json().catch(() => ({ message: res.statusText }));
          throw new ApiError(err.message ?? 'Request failed', res.status);
        }
        return res.json();
      });
    },
    /** Save or update a draft. Pass draftId to update an existing draft. */
    saveDraft: (payload: {
      to?: string[];
      cc?: string[];
      bcc?: string[];
      subject?: string;
      body?: string;
      draftId?: string;
    }) => {
      if (USE_MOCK) return delay({ zimbraId: `draft-${Date.now()}` });
      return request<{ zimbraId: string }>('/mail/drafts', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    /** Discard (move to trash) an auto-saved draft. */
    discardDraft: (zimbraId: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<{ success: boolean }>(
        `/mail/drafts/${encodeURIComponent(zimbraId)}`,
        { method: 'DELETE' },
      );
    },
    delete: (messageId: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<any>(`/mail/messages/${messageId}`, { method: 'DELETE' });
    },
    markRead: (messageId: string, read: boolean) => {
      if (USE_MOCK) return delay({ success: true });
      return request<any>(`/mail/messages/${messageId}/read`, {
        method: 'PATCH',
        body: JSON.stringify({ read }),
      });
    },
    moveMessage: (messageId: string, folderId: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<any>(`/mail/messages/${messageId}/move`, {
        method: 'PATCH',
        body: JSON.stringify({ folderId }),
      });
    },

    /** Rescue a message from the spam folder. Also clears whatever block put it
     *  there; `unblocked` says whether a rule actually changed. */
    notSpam: (messageId: string) => {
      if (USE_MOCK) return delay({ success: true, unblocked: false });
      return request<{ success: boolean; unblocked: boolean }>(
        `/mail/messages/${messageId}/not-spam`,
        { method: 'PATCH' },
      );
    },
    createFolder: (name: string) => {
      if (USE_MOCK) return delay({ id: `f-${Date.now()}`, name, path: `/${name}`, unreadCount: 0, totalCount: 0 });
      return request<any>('/mail/folders', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
    },
    deleteFolder: (folderId: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<any>(`/mail/folders/${folderId}`, { method: 'DELETE' });
    },
    emptyFolder: (folderId: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<any>(`/mail/folders/${folderId}/empty`, { method: 'POST' });
    },
    renameFolder: (folderId: string, name: string) => {
      if (USE_MOCK) return delay({ id: folderId, name });
      return request<any>(`/mail/folders/${folderId}`, {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      });
    },
    /**
     * Download an attachment and return a blob object-URL.
     * The caller must call URL.revokeObjectURL(url) when the download is done.
     */
    downloadAttachment: async (messageId: string, partId: string): Promise<string> => {
      if (USE_MOCK) return '';
      const token = getToken();
      const res = await fetch(
        `${API_BASE}/mail/messages/${messageId}/attachments/${encodeURIComponent(partId)}`,
        { headers: token ? { Authorization: `Bearer ${token}` } : {} },
      );
      if (!res.ok) throw new Error('Failed to download attachment');
      const blob = await res.blob();
      return URL.createObjectURL(blob);
    },

    /** Inline image as a blob: URL. The iframe is sandboxed and cannot send a
     *  bearer token, so the bytes are fetched here and handed over as a blob. */
    inlineImage: async (messageId: string, partId: string): Promise<string> => {
      if (USE_MOCK) return '';
      const token = getToken();
      const res = await fetch(
        `${API_BASE}/mail/messages/${messageId}/inline/${encodeURIComponent(partId)}`,
        { headers: token ? { Authorization: `Bearer ${token}` } : {} },
      );
      if (!res.ok) throw new Error('Failed to load inline image');
      return URL.createObjectURL(await res.blob());
    },

    // ── Snooze ────────────────────────────────────────────────────────────────
    snooze: (messageId: string, snoozedUntil: string, originalFolderId: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<any>('/mail/snooze', { method: 'POST', body: JSON.stringify({ messageId, snoozedUntil, originalFolderId }) });
    },
    unsnooze: (messageId: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<any>(`/mail/snooze/${messageId}`, { method: 'DELETE' });
    },
    getSnoozed: () => {
      if (USE_MOCK) return delay<any[]>([]);
      return request<any[]>('/mail/snoozed');
    },

    // ── Scheduled Send ────────────────────────────────────────────────────────
    scheduleMessage: (payload: { sendAt: string; to: string[]; cc?: string[]; bcc?: string[]; subject?: string; body?: string }) => {
      if (USE_MOCK) return delay({ id: `sched-${Date.now()}`, ...payload, status: 'PENDING' });
      return request<any>('/mail/scheduled', { method: 'POST', body: JSON.stringify(payload) });
    },
    cancelScheduled: (id: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<any>(`/mail/scheduled/${id}`, { method: 'DELETE' });
    },
    getScheduled: () => {
      if (USE_MOCK) return delay<any[]>([]);
      return request<any[]>('/mail/scheduled');
    },

    // ── Templates ─────────────────────────────────────────────────────────────
    getTemplates: () => {
      if (USE_MOCK) return delay<any[]>([]);
      return request<any[]>('/mail/templates');
    },
    createTemplate: (data: { name: string; subject?: string; body: string }) => {
      if (USE_MOCK) return delay({ id: `tmpl-${Date.now()}`, ...data });
      return request<any>('/mail/templates', { method: 'POST', body: JSON.stringify(data) });
    },
    updateTemplate: (id: string, data: { name?: string; subject?: string; body?: string }) => {
      if (USE_MOCK) return delay({ id, ...data });
      return request<any>(`/mail/templates/${id}`, { method: 'PUT', body: JSON.stringify(data) });
    },
    deleteTemplate: (id: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<any>(`/mail/templates/${id}`, { method: 'DELETE' });
    },

    // ── Rules ─────────────────────────────────────────────────────────────────
    getRules: () => {
      if (USE_MOCK) return delay<any[]>([]);
      return request<any[]>('/mail/rules');
    },
    createRule: (data: { name: string; enabled?: boolean; conditions: any[]; actions: any[] }) => {
      if (USE_MOCK) return delay({ id: `rule-${Date.now()}`, ...data });
      return request<any>('/mail/rules', { method: 'POST', body: JSON.stringify(data) });
    },
    updateRule: (id: string, data: Partial<{ name: string; enabled: boolean; conditions: any[]; actions: any[] }>) => {
      if (USE_MOCK) return delay({ id, ...data });
      return request<any>(`/mail/rules/${id}`, { method: 'PUT', body: JSON.stringify(data) });
    },
    deleteRule: (id: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<any>(`/mail/rules/${id}`, { method: 'DELETE' });
    },

    // ── Sender Rules ─────────────────────────────────────────────────────────
    senderRules: {
      list: () => {
        if (USE_MOCK) return delay<any[]>([]);
        return request<any[]>('/mail/sender-rules');
      },
      create: (data: { type: 'BLOCK' | 'ALLOW'; address: string }) => {
        if (USE_MOCK) return delay({ id: `sr-${Date.now()}`, ...data });
        return request<any>('/mail/sender-rules', { method: 'POST', body: JSON.stringify(data) });
      },
      remove: (id: string) => {
        if (USE_MOCK) return delay({ success: true });
        return request<any>(`/mail/sender-rules/${id}`, { method: 'DELETE' });
      },
    },

    // ── Mute ──────────────────────────────────────────────────────────────────
    muteConversation: (conversationId: string) => {
      if (USE_MOCK) return delay({ success: true, muted: true });
      return request<any>(`/mail/mute/${conversationId}`, { method: 'POST' });
    },
    unmuteConversation: (conversationId: string) => {
      if (USE_MOCK) return delay({ success: true, muted: false });
      return request<any>(`/mail/mute/${conversationId}`, { method: 'DELETE' });
    },
    getMuted: () => {
      if (USE_MOCK) return delay<string[]>([]);
      return request<string[]>('/mail/muted');
    },

    // ── Bulk ──────────────────────────────────────────────────────────────────
    bulkMarkRead: (messageIds: string[], read: boolean) => {
      if (USE_MOCK) return delay({ results: messageIds.map((id) => ({ id, success: true })) });
      return request<any>('/mail/bulk/mark-read', { method: 'POST', body: JSON.stringify({ messageIds, read }) });
    },
    bulkDelete: (messageIds: string[]) => {
      if (USE_MOCK) return delay({ results: messageIds.map((id) => ({ id, success: true })) });
      return request<any>('/mail/bulk/delete', { method: 'POST', body: JSON.stringify({ messageIds }) });
    },
    bulkMove: (messageIds: string[], folderId: string) => {
      if (USE_MOCK) return delay({ results: messageIds.map((id) => ({ id, success: true })) });
      return request<any>('/mail/bulk/move', { method: 'POST', body: JSON.stringify({ messageIds, folderId }) });
    },

    // ── Triage cards ──────────────────────────────────────────────────────────
    /** Fetch persisted triage cards for the given message ids (max ~100 per call). */
    getCards: (ids: string[]) => {
      if (USE_MOCK) return delay({ cards: {} });
      return request<any>(`/mail/cards?ids=${encodeURIComponent(ids.join(','))}`);
    },
    getWindowCards: (window: string, opts?: { signal?: AbortSignal }) => {
      if (USE_MOCK) return delay({ cards: [] });
      return request<any>(`/mail/cards/window?window=${window}`, { signal: opts?.signal });
    },

    // ── Commitments ledger ──────────────────────────────────────────────────
    getCommitments: (status: 'open' | 'archived', opts?: { signal?: AbortSignal }) => {
      if (USE_MOCK) return delay<CommitmentsResponse>({ promised: [], waiting: [], openCount: 0 });
      return request<CommitmentsResponse>(`/mail/commitments?status=${status}`, { signal: opts?.signal });
    },
    updateCommitment: (id: string, status: 'done' | 'dismissed' | 'open') => {
      if (USE_MOCK) return delay(undefined);
      return request<void>(`/mail/commitments/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
    },
    promoteCommitment: (
      id: string,
      overrides?: { title?: string; description?: string; dueDate?: string; priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT' },
    ) => {
      if (USE_MOCK) return delay({ taskId: `mock-task-${Date.now()}`, task: {} });
      return request<{ taskId: string; task: any }>(`/mail/commitments/${id}/promote`, {
        method: 'POST',
        body: JSON.stringify(overrides ?? {}),
      });
    },
  },

  settings: {
    /**
     * GET /settings
     * Fetches prefs, identities, signatures and basic profile in one shot.
     */
    get: () => {
      if (USE_MOCK) {
        return delay<SettingsResponse>({
          email: '', zimbraHost: '', displayName: '', prefs: {}, identities: [], signatures: [],
        });
      }
      return request<SettingsResponse>('/settings');
    },

    /** PATCH /settings/prefs — update one or more Zimbra preference keys */
    updatePrefs: (prefs: Record<string, string>) => {
      if (USE_MOCK) return delay({ success: true });
      return request<{ success: boolean }>('/settings/prefs', {
        method: 'PATCH',
        body: JSON.stringify(prefs),
      });
    },

    /** PATCH /settings/identity/:id — update identity attributes */
    updateIdentity: (identityId: string, attrs: Record<string, string>) => {
      if (USE_MOCK) return delay({ success: true });
      return request<{ success: boolean }>(`/settings/identity/${identityId}`, {
        method: 'PATCH',
        body: JSON.stringify(attrs),
      });
    },

    /** POST /settings/signatures — create a new email signature */
    createSignature: (data: { name: string; contentHtml: string }) => {
      if (USE_MOCK) return delay({ id: `sig-${Date.now()}`, name: data.name, contentHtml: data.contentHtml, contentText: '', imagesStripped: false });
      return request<{ id: string; name: string; contentHtml: string; contentText: string; imagesStripped?: boolean }>(
        '/settings/signatures',
        { method: 'POST', body: JSON.stringify(data) },
      );
    },

    /** PATCH /settings/signatures/:id — update an existing email signature */
    updateSignature: (id: string, data: { name: string; contentHtml: string }) => {
      if (USE_MOCK) return delay({ id, name: data.name, contentHtml: data.contentHtml, contentText: '', imagesStripped: false });
      return request<{ id: string; name: string; contentHtml: string; contentText: string; imagesStripped?: boolean }>(
        `/settings/signatures/${id}`,
        { method: 'PATCH', body: JSON.stringify(data) },
      );
    },

    /** DELETE /settings/signatures/:id — delete an email signature */
    deleteSignature: (id: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<{ success: boolean }>(`/settings/signatures/${id}`, { method: 'DELETE' });
    },

    /** POST /settings/password — change the user's Zimbra password */
    changePassword: (oldPassword: string, newPassword: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<{ success: boolean }>('/settings/password', {
        method: 'POST',
        body: JSON.stringify({ oldPassword, newPassword }),
      });
    },

    /** GET /settings/ai-profile — account-level AI personalization profile (DB-only). */
    getAiProfile: () => {
      if (USE_MOCK) {
        return delay<AiProfile>({
          instructions: null, jobTitle: null, institution: null, department: null, language: null,
        });
      }
      return request<AiProfile>('/settings/ai-profile');
    },

    /** PATCH /settings/ai-profile — upsert the AI personalization profile; empty strings clear a field. */
    updateAiProfile: (data: {
      instructions?: string;
      jobTitle?: string;
      institution?: string;
      department?: string;
      language?: string;
    }) => {
      if (USE_MOCK) {
        // Mirror the real endpoint's string|null shape — a field the caller
        // didn't pass comes back as null, never undefined.
        return delay<AiProfile>({
          instructions: data.instructions ?? null,
          jobTitle: data.jobTitle ?? null,
          institution: data.institution ?? null,
          department: data.department ?? null,
          language: data.language ?? null,
        });
      }
      return request<AiProfile>('/settings/ai-profile', {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
    },

    /** GET /settings/ai-profile/suggestions — best-effort form seed from the Zimbra GAL entry. */
    getAiProfileSuggestions: () => {
      if (USE_MOCK) {
        return delay<AiProfileSuggestions>({
          jobTitle: null, institution: null, department: null,
        });
      }
      return request<AiProfileSuggestions>('/settings/ai-profile/suggestions');
    },
  },

  tasks: {
    getAll: (status?: string, linkedMessageId?: string) => {
      if (USE_MOCK) return delay<any[]>([]);
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (linkedMessageId) params.set('linkedMessageId', linkedMessageId);
      const qs = params.toString();
      return request<any[]>(`/tasks${qs ? `?${qs}` : ''}`);
    },
    create: (data: {
      title: string;
      description?: string;
      status?: string;
      priority?: string;
      dueDate?: string;
      linkedMessageId?: string;
      linkedSubject?: string;
      assignees?: { email: string; name?: string }[];
      recurrence?: string;
      recurrenceEndDate?: string;
      reminderAt?: string;
    }) => {
      if (USE_MOCK) return delay({ id: `t-${Date.now()}`, ...data });
      return request<any>('/tasks', { method: 'POST', body: JSON.stringify(data) });
    },
    update: (id: string, data: Partial<{
      title: string;
      description: string;
      status: string;
      priority: string;
      dueDate: string;
      linkedMessageId: string;
      linkedSubject: string;
      assignees: { email: string; name?: string }[];
      recurrence: string;
      recurrenceEndDate: string;
      reminderAt: string;
    }>) => {
      if (USE_MOCK) return delay({ id, ...data });
      return request<any>(`/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
    },
    delete: (id: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<{ success: boolean }>(`/tasks/${id}`, { method: 'DELETE' });
    },
    assign: (id: string, assignees: { email: string; name?: string }[]) => {
      if (USE_MOCK) return delay({ id, assignees });
      return request<any>(`/tasks/${id}/assign`, {
        method: 'POST',
        body: JSON.stringify({ assignees }),
      });
    },
    createSubtask: (taskId: string, title: string) => {
      if (USE_MOCK) return delay({ id: `s-${Date.now()}`, taskId, title, completed: false, createdAt: new Date().toISOString() });
      return request<any>(`/tasks/${taskId}/subtasks`, { method: 'POST', body: JSON.stringify({ title }) });
    },
    updateSubtask: (taskId: string, subtaskId: string, data: { title?: string; completed?: boolean }) => {
      if (USE_MOCK) return delay({ id: subtaskId, taskId, ...data });
      return request<any>(`/tasks/${taskId}/subtasks/${subtaskId}`, { method: 'PATCH', body: JSON.stringify(data) });
    },
    deleteSubtask: (taskId: string, subtaskId: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<{ success: boolean }>(`/tasks/${taskId}/subtasks/${subtaskId}`, { method: 'DELETE' });
    },
    createComment: (taskId: string, body: string) => {
      if (USE_MOCK) return delay({ id: `c-${Date.now()}`, taskId, body, createdAt: new Date().toISOString() });
      return request<any>(`/tasks/${taskId}/comments`, { method: 'POST', body: JSON.stringify({ body }) });
    },
    deleteComment: (taskId: string, commentId: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<{ success: boolean }>(`/tasks/${taskId}/comments/${commentId}`, { method: 'DELETE' });
    },

    // ─── Attachments ───────────────────────────────────────────────────────────

    uploadAttachments: (taskId: string, files: File[]): Promise<any> => {
      if (USE_MOCK) return delay({});
      const token = getToken();
      const fd = new FormData();
      files.forEach((f) => fd.append('attachments', f, f.name));
      return fetch(`${API_BASE}/tasks/${taskId}/attachments`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: fd,
      }).then(async (res) => {
        if (!res.ok) {
          if (res.status === 401 && typeof window !== 'undefined') {
            localStorage.removeItem('auth');
            window.location.replace('/login');
            throw new Error('Session expired');
          }
          const err = await res.json().catch(() => ({}));
          throw new Error((err as any).message ?? 'Upload failed');
        }
        return res.json();
      });
    },

    deleteAttachment: (taskId: string, attId: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<{ success: boolean }>(`/tasks/${taskId}/attachments/${attId}`, { method: 'DELETE' });
    },

    downloadAttachment: async (taskId: string, attId: string): Promise<string> => {
      if (USE_MOCK) return '';
      const token = getToken();
      const res = await fetch(`${API_BASE}/tasks/${taskId}/attachments/${attId}/download`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Download failed');
      return URL.createObjectURL(await res.blob());
    },
  },

  today: {
    get: (tz: string, date?: string, opts?: { signal?: AbortSignal }) => {
      if (USE_MOCK) return delay<TodayPayload>(EMPTY_TODAY);
      const qs = new URLSearchParams({ tz });
      if (date) qs.set('date', date);
      return request<TodayPayload>(`/today?${qs.toString()}`, { signal: opts?.signal });
    },
    updatePrefs: (body: { mode?: TodayMode; introSeen?: boolean; lastShownDate?: string; tz?: string }) => {
      if (USE_MOCK) return delay<TodayPrefs>({ todayMode: body.mode ?? null, todayIntroSeenAt: null, todayLastShownDate: null, timeZone: null });
      return request<TodayPrefs>('/today/prefs', { method: 'PATCH', body: JSON.stringify(body) });
    },
  },

  notifications: {
    getAll: (limit = 50) => {
      if (USE_MOCK) return delay<any[]>([]);
      return request<any[]>(`/notifications?limit=${limit}`);
    },
    getUnreadCount: () => {
      if (USE_MOCK) return delay({ count: 0 });
      return request<{ count: number }>('/notifications/unread-count');
    },
    markRead: (id: string) => {
      if (USE_MOCK) return delay({});
      return request<any>(`/notifications/${id}/read`, { method: 'PATCH' });
    },
    markAllRead: () => {
      if (USE_MOCK) return delay({});
      return request<any>('/notifications/read-all', { method: 'PATCH' });
    },
    delete: (id: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<{ success: boolean }>(`/notifications/${id}`, { method: 'DELETE' });
    },
  },

  docs: {
    getAll: () => {
      if (USE_MOCK) return delay<Doc[]>([]);
      return request<Doc[]>('/docs');
    },
    getOne: (id: string) => {
      if (USE_MOCK) return delay<Doc>({ id, title: 'Untitled', emoji: null, parentId: null, position: 0, isFavorite: false, tags: [], coverColor: null, shareToken: null, isShared: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      return request<Doc>(`/docs/${id}`);
    },
    create: (data?: { title?: string; emoji?: string; parentId?: string; content?: string; tags?: string[] }) => {
      if (USE_MOCK) return delay<Doc>({ id: `mock-${Date.now()}`, title: data?.title ?? 'Untitled', emoji: data?.emoji ?? null, parentId: data?.parentId ?? null, position: 0, isFavorite: false, tags: data?.tags ?? [], coverColor: null, shareToken: null, isShared: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      return request<Doc>('/docs', { method: 'POST', body: JSON.stringify(data ?? {}) });
    },
    update: (id: string, data: Partial<{ title: string; content: string; emoji: string; position: number; parentId: string | null; isFavorite: boolean; tags: string[]; coverColor: string | null; orgVisible: boolean }>) => {
      if (USE_MOCK) return delay<Doc>({ id, title: 'Untitled', emoji: null, parentId: null, position: 0, isFavorite: false, tags: [], coverColor: null, shareToken: null, isShared: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      return request<Doc>(`/docs/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
    },
    delete: (id: string) => {
      if (USE_MOCK) return delay({ success: true });
      return request<{ success: boolean }>(`/docs/${id}`, { method: 'DELETE' });
    },
    duplicate: (id: string) => {
      if (USE_MOCK) return delay<Doc>({ id: `mock-${Date.now()}`, title: 'Untitled (copy)', emoji: null, parentId: null, position: 0, isFavorite: false, tags: [], coverColor: null, shareToken: null, isShared: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      return request<Doc>(`/docs/${id}/duplicate`, { method: 'POST' });
    },
    toggleFavorite: (id: string) => {
      if (USE_MOCK) return delay({ id, isFavorite: true });
      return request<{ id: string; isFavorite: boolean }>(`/docs/${id}/favorite`, { method: 'PATCH' });
    },
    getSharedWithMe: () => {
      if (USE_MOCK) return delay<InvitedDoc[]>([]);
      return request<InvitedDoc[]>('/docs/shared-with-me');
    },
    share: {
      enable:  (id: string, data?: { sharePermission?: 'VIEW' | 'EDIT' }) =>
        request<{ shareToken: string; isShared: boolean; sharePermission: 'VIEW' | 'EDIT' }>(`/docs/${id}/share`, { method: 'POST', body: JSON.stringify(data ?? {}) }),
      disable: (id: string) => request<{ shareToken: null; isShared: false }>(`/docs/${id}/share`, { method: 'DELETE' }),
    },
    invites: {
      list: (docId: string) => request<DocInvite[]>(`/docs/${docId}/invites`),
      add:  (docId: string, data: { email: string; role: 'VIEWER' | 'EDITOR' }) =>
        request<DocInvite>(`/docs/${docId}/invites`, { method: 'POST', body: JSON.stringify(data) }),
      updateRole: (docId: string, inviteId: string, role: 'VIEWER' | 'EDITOR') =>
        request<DocInvite>(`/docs/${docId}/invites/${inviteId}`, { method: 'PATCH', body: JSON.stringify({ role }) }),
      remove: (docId: string, inviteId: string) =>
        request<{ success: boolean }>(`/docs/${docId}/invites/${inviteId}`, { method: 'DELETE' }),
    },
    members: {
      list: (docId: string) => request<{ id: string; displayName: string | null; email: string }[]>(`/docs/${docId}/members`),
    },
    comments: {
      list: (docId: string) => request<any[]>(`/docs/${docId}/comments`),
      create: (docId: string, data: { anchorId: string; content: string; parentId?: string }) =>
        request<any>(`/docs/${docId}/comments`, { method: 'POST', body: JSON.stringify(data) }),
      update: (docId: string, commentId: string, data: { content?: string; resolved?: boolean }) =>
        request<any>(`/docs/${docId}/comments/${commentId}`, { method: 'PATCH', body: JSON.stringify(data) }),
      delete: (docId: string, commentId: string) =>
        request<{ success: boolean }>(`/docs/${docId}/comments/${commentId}`, { method: 'DELETE' }),
      toggleReaction: (docId: string, commentId: string, emoji: string) =>
        request<any[]>(`/docs/${docId}/comments/${commentId}/reactions`, { method: 'POST', body: JSON.stringify({ emoji }) }),
    },
    versions: {
      list: (docId: string) => request<any[]>(`/docs/${docId}/versions`),
      get: (docId: string, versionId: string) => request<any>(`/docs/${docId}/versions/${versionId}`),
      restore: (docId: string, versionId: string) =>
        request<{ success: boolean }>(`/docs/${docId}/versions/${versionId}/restore`, { method: 'POST' }),
    },
    activity: {
      list: (docId: string) => request<any[]>(`/docs/${docId}/activity`),
    },
    /**
     * Diagnostic endpoint — returns REST `content` vs Yjs `yjsState` stats
     * plus image-node counts for one doc. Used by the `?debug=docs` overlay
     * to diagnose images-not-rendering-in-prod issues.
     */
    debug: (docId: string) =>
      request<{
        id: string;
        title: string;
        createdAt: string;
        updatedAt: string;
        content: {
          bytes: number;
          isValidJson: boolean;
          imageCount: number;
          imageBytesTotal: number;
          images: Array<{ srcBytes: number; srcPrefix: string; alt: string | null }>;
        };
        yjsState: { bytes: number; present: boolean };
        drift: { likelyStale: boolean };
      }>(`/docs/${docId}/debug`),
  },

  shared: {
    getOne: (token: string) => request<Doc>(`/docs/shared/${token}`),
    update: (token: string, data: Partial<{ title: string; content: string }>) =>
      request<Doc>(`/docs/shared/${token}`, { method: 'PATCH', body: JSON.stringify(data) }),
  },

  aiHistory: {
    /** Saved Ask 1Gov conversations, newest first. `q` searches titles and turn text. */
    list: (opts?: { q?: string; cursor?: string }) => {
      if (USE_MOCK) return delay<{ items: any[]; nextCursor: string | null }>({ items: [], nextCursor: null });
      const p = new URLSearchParams();
      if (opts?.q) p.set('q', opts.q);
      if (opts?.cursor) p.set('cursor', opts.cursor);
      const qs = p.toString();
      return request<{ items: any[]; nextCursor: string | null }>(
        `/ai/conversations${qs ? `?${qs}` : ''}`,
      );
    },
    get: (id: string) => {
      if (USE_MOCK) return delay<any>(null);
      return request<any>(`/ai/conversations/${id}`);
    },
    create: (body: any) => {
      if (USE_MOCK) return delay<{ id: string }>({ id: 'mock' });
      return request<{ id: string }>('/ai/conversations', { method: 'POST', body: JSON.stringify(body) });
    },
    append: (id: string, body: any) => {
      if (USE_MOCK) return delay<void>(undefined as any);
      return request<void>(`/ai/conversations/${id}/turns`, { method: 'POST', body: JSON.stringify(body) });
    },
    remove: (id: string) => {
      if (USE_MOCK) return delay<void>(undefined as any);
      return request<void>(`/ai/conversations/${id}`, { method: 'DELETE' });
    },
    removeAll: () => {
      if (USE_MOCK) return delay<{ deleted: number }>({ deleted: 0 });
      return request<{ deleted: number }>('/ai/conversations', { method: 'DELETE' });
    },
  },
};

export interface PersonDossier {
  profile: {
    email: string;
    name: string | null;
    firstSeenAt: string | null;
    lastSeenAt: string | null;
    received90d: number;
    sent90d: number;
  };
  recentConversations: Array<{
    messageId: string;
    conversationId: string | null;
    subject: string | null;
    snippet: string | null;
    direction: 'in' | 'out';
    at: string;
  }>;
  commitments: Array<{
    id: string;
    type: 'promised' | 'waiting';
    text: string;
    dueHint: string | null;
    messageId: string;
    lastActivityAt: string;
  }>;
  sharedEvents: Array<{
    id: string;
    title: string;
    startAt: string;
    endAt: string;
    upcoming: boolean;
  }>;
  sharedDocs: Array<{
    id: string;
    title: string;
    emoji: string | null;
    direction: 'i-shared' | 'they-shared';
  }>;
}

const EMPTY_DOSSIER: PersonDossier = {
  profile: { email: '', name: null, firstSeenAt: null, lastSeenAt: null, received90d: 0, sent90d: 0 },
  recentConversations: [],
  commitments: [],
  sharedEvents: [],
  sharedDocs: [],
};

export interface Commitment {
  id: string;
  conversationId: string | null;
  messageId: string;
  type: 'promised' | 'waiting';
  text: string;
  dueHint: string | null;
  status: 'open' | 'done' | 'dismissed' | 'archived' | 'promoted';
  suggestResolve: boolean;
  hintMessageId: string | null;
  taskId: string | null;
  extractedAt: string;
  lastActivityAt: string;
  resolvedAt: string | null;
  counterparty: string | null;
}

export interface CommitmentsResponse {
  promised: Commitment[];
  waiting: Commitment[];
  openCount: number;
}

export interface AiProfile {
  instructions: string | null;
  jobTitle: string | null;
  institution: string | null;
  department: string | null;
  language: string | null;
}

export interface AiProfileSuggestions {
  jobTitle: string | null;
  institution: string | null;
  department: string | null;
}

/**
 * Which of the provider-backed settings sections the mail backend behind this
 * account can actually serve. Zimbra reports every flag true.
 *
 * Consumers must treat both an absent object and an absent individual flag as
 * "supported" — a server from before this field, a request that races a
 * deploy, and a backend that grows a capability this client does not know
 * about all have to keep rendering everything. Run it through
 * `resolveCapabilities` (app/(app)/settings/capabilities.ts) rather than
 * reading the flags off the response directly.
 */
export interface SettingsCapabilities {
  /** Stored signatures can be listed, created, edited and deleted. */
  signatures: boolean;
  /** Sending identities (display name, reply-to) can be read and edited. */
  identities: boolean;
  /** Server-side mail preferences (reading/composing/vacation) can be read and written. */
  serverPrefs: boolean;
  /** The account password can be changed from the settings page. */
  changePassword: boolean;
  /** The backend can run a two-factor challenge. Consumed at login, not in settings. */
  twoFactor: boolean;
  /** Structured (field-by-field) mail search. Off degrades to a text search. */
  structuredSearch: boolean;
  /** Directory (GAL) lookups in contact autocomplete. */
  galSearch: boolean;
  /** Free/busy lookups: the Availability panel and Find-a-time. */
  freeBusy: boolean;
  /** Attaching files to outgoing mail. Off, the server refuses the send. */
  attachmentUpload: boolean;
  /** Accepting/declining/tentatively answering meeting invitations. */
  inviteReply: boolean;
}

export interface SettingsResponse {
  email: string;
  zimbraHost: string;
  displayName: string | null;
  /** Optional: a server from before this field simply omits it. Used to gate
   *  provider-specific UI (e.g. hiding the Flagged filter for EWS accounts,
   *  whose backend intentionally ignores it). */
  provider?: string;
  prefs: Record<string, string>;
  identities: Array<{ id: string; name: string; attrs: Record<string, string> }>;
  signatures: Array<{ id: string; name: string; contentHtml: string; contentText: string }>;
  /** Optional: a server from before this field simply omits it, and a partial
   *  object is legal — every absent flag defaults to supported. */
  capabilities?: Partial<SettingsCapabilities>;
}

/** Provider-agnostic structured mail search filter — mirrors
 *  apps/api/src/provider/mail-search-filter.ts. Every field optional; present
 *  fields combine with AND. Booleans: true/false select that state, undefined
 *  means "either". Empty/absent fields should be omitted before posting. */
export interface MailSearchFilter {
  keyword?: string;
  from?: string;
  to?: string;
  subject?: string;
  dateFrom?: string;   // 'YYYY-MM-DD', inclusive
  dateTo?: string;     // 'YYYY-MM-DD', inclusive
  hasAttachment?: boolean;
  folderId?: string;
  unread?: boolean;
  flagged?: boolean;
}

export interface Doc {
  id: string;
  title: string;
  emoji: string | null;
  content?: string;
  parentId: string | null;
  position: number;
  isFavorite: boolean;
  tags: string[];
  coverColor: string | null;
  shareToken: string | null;
  isShared: boolean;
  sharePermission?: 'VIEW' | 'EDIT';
  /** Whether the document is announced on the institution's org digest.
   *  Optional because the list endpoints omit it — only `getOne` returns it. */
  orgVisible?: boolean;
  createdAt: string;
  updatedAt: string;
  /** Present when the requesting user is an invitee (not the owner) */
  _invite?: { role: 'VIEWER' | 'EDITOR' };
}

export interface DocInvite {
  id: string;
  invitedEmail: string;
  role: 'VIEWER' | 'EDITOR';
  createdAt: string;
  inviter?: { displayName: string | null; email: string };
}

export interface InvitedDoc {
  id: string;
  title: string;
  emoji: string | null;
  coverColor: string | null;
  tags: string[];
  isShared: boolean;
  shareToken: string | null;
  createdAt: string;
  updatedAt: string;
  _invite: {
    id: string;
    role: 'VIEWER' | 'EDITOR';
    invitedByName: string;
    invitedByEmail: string;
  };
}
