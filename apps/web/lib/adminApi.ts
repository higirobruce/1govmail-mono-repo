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
    throw new Error(err.message ?? 'Request failed');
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
  // Task 9 fills these in.
  connectors: {
    list: () => request<unknown[]>('/admin/connectors'),
  },
  institutions: {
    list: () => request<unknown[]>('/admin/institutions'),
  },
};
