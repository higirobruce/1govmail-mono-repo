/**
 * Admin API client. Administrators are a separate identity from mailbox users,
 * so this is deliberately NOT built on `lib/api.ts`: it reads its token from
 * the `admin-auth` localStorage key and never touches the user's `auth` key.
 *
 * Error convention mirrors `api.ts`: a non-2xx response throws
 * `Error(serverMessage)`. A 401 on a call that carried a token means the admin
 * session is gone, so the admin state is cleared and the browser is sent to
 * /admin/login. A 401 on a call with no token (the sign-in itself) just throws,
 * so the form can show the server's message.
 */
const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api';
const ADMIN_STORAGE_KEY = 'admin-auth';
const ADMIN_LOGIN_PATH = '/admin/login';

export interface AdminProfile {
  id: string;
  email: string;
  displayName: string | null;
}

function getAdminToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(ADMIN_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { state?: { token?: string | null } };
      return parsed?.state?.token ?? null;
    }
  } catch {
    // corrupted storage — treat as signed out
  }
  return null;
}

export type FieldType = 'text' | 'host' | 'password' | 'boolean' | 'number' | 'select';

export interface ConnectorField {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  secret?: boolean;
  help?: string;
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  default?: string | number | boolean;
}

export type CapabilityKey =
  | 'signatures' | 'identities' | 'serverPrefs' | 'changePassword' | 'twoFactor'
  | 'structuredSearch' | 'galSearch' | 'freeBusy' | 'attachmentUpload' | 'inviteReply';
export type CapabilityFlags = Record<CapabilityKey, boolean>;

export interface ConnectorInfo {
  key: string;
  label: string;
  description: string;
  fields: ConnectorField[];
  capabilities: CapabilityFlags;
  available: { ok: true } | { ok: false; reason: string };
}

export interface InstitutionSummary {
  id: string;
  label: string;
  provider: string;
  emailDomain: string | null;
  enabled: boolean;
  position: number;
  /** Current unexpired sessions for users at this institution. */
  activeSessions: number;
  lastHealthOk: boolean | null;
  lastHealthAt: string | null;
}

/** Secret VALUES are never in this payload; `secretsSet` names which are stored. */
export interface InstitutionDetail extends InstitutionSummary {
  config: Record<string, unknown>;
  capabilityOverrides: Partial<Record<CapabilityKey, boolean>>;
  policy: Record<string, unknown>;
  secretsSet: string[];
  createdByAdminId: string | null;
  updatedByAdminId: string | null;
}

export interface HealthResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export interface HealthRecord extends HealthResult {
  id: string;
  institutionId: string;
  checkedAt: string;
  checkedByAdminId: string | null;
}

export interface Probe {
  email: string;
  password: string;
}

export interface FieldError {
  field: string;
  message: string;
}

export interface CreateInstitutionBody {
  id: string;
  label: string;
  provider: string;
  emailDomain?: string;
  config: Record<string, unknown>;
  secrets?: Record<string, string>;
  capabilityOverrides?: Partial<Record<CapabilityKey, boolean>>;
  position?: number;
  testPassed: boolean;
}

export interface UpdateInstitutionBody {
  label?: string;
  emailDomain?: string;
  config?: Record<string, unknown>;
  /** string sets, null clears, omitted or "" keeps. */
  secrets?: Record<string, string | null>;
  capabilityOverrides?: Partial<Record<CapabilityKey, boolean>>;
  position?: number;
  testPassed?: boolean;
  saveWithoutTesting?: boolean;
}

/** A failed admin call. `fieldErrors` carries the server's per-field messages. */
export class AdminApiError extends Error {
  fieldErrors: FieldError[];
  constructor(message: string, fieldErrors: FieldError[] = []) {
    super(message);
    this.name = 'AdminApiError';
    this.fieldErrors = fieldErrors;
  }
}

async function request<T>(
  path: string,
  options: RequestInit & { anonymous?: boolean } = {},
): Promise<T> {
  const { anonymous, ...init } = options;
  const token = anonymous ? null : getAdminToken();

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });

  if (!res.ok) {
    if (res.status === 401 && token && typeof window !== 'undefined') {
      localStorage.removeItem(ADMIN_STORAGE_KEY);
      window.location.replace(ADMIN_LOGIN_PATH);
      throw new Error('Session expired — please sign in again');
    }
    const err = await res.json().catch(() => ({ message: res.statusText }));
    const fieldErrors: FieldError[] = Array.isArray(err.errors) ? err.errors : [];
    const message = Array.isArray(err.message) ? err.message.join('; ') : err.message;
    throw new AdminApiError(message ?? 'Request failed', fieldErrors);
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const adminApi = {
  auth: {
    login: (email: string, password: string) =>
      request<{ token: string; admin: AdminProfile }>('/admin/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
        anonymous: true,
      }),
    logout: () => request<void>('/admin/auth/logout', { method: 'POST' }),
    me: () => request<AdminProfile>('/admin/auth/me'),
  },
  connectors: {
    list: () => request<ConnectorInfo[]>('/admin/connectors'),
  },
  institutions: {
    list: () => request<InstitutionSummary[]>('/admin/institutions'),
    get: (id: string) => request<InstitutionDetail>(`/admin/institutions/${encodeURIComponent(id)}`),
    create: (body: CreateInstitutionBody) =>
      request<InstitutionDetail>('/admin/institutions', { method: 'POST', body: JSON.stringify(body) }),
    update: (id: string, body: UpdateInstitutionBody) =>
      request<InstitutionDetail>(`/admin/institutions/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    setEnabled: (id: string, enabled: boolean) =>
      request<{ enabled: boolean; revokedSessions: number }>(
        `/admin/institutions/${encodeURIComponent(id)}/enabled`,
        { method: 'POST', body: JSON.stringify({ enabled }) },
      ),
    /** Tries the form's values against the real server; persists nothing. */
    test: (body: {
      provider: string;
      config: Record<string, unknown>;
      secrets?: Record<string, string>;
      probe: Probe;
    }) => request<HealthResult>('/admin/institutions/test', { method: 'POST', body: JSON.stringify(body) }),
    /** Past recorded checks, newest first (the last 20). */
    healthHistory: (id: string) =>
      request<HealthRecord[]>(`/admin/institutions/${encodeURIComponent(id)}/health`),
    /** Re-tests the SAVED institution and records the outcome. */
    checkHealth: (id: string, probe: Probe) =>
      request<HealthResult>(`/admin/institutions/${encodeURIComponent(id)}/health`, {
        method: 'POST',
        body: JSON.stringify(probe),
      }),
  },
};
