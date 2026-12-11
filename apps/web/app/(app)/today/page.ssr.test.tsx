import { describe, it, expect, vi } from 'vitest';
import { renderToString } from 'react-dom/server';

/**
 * My Day crashed on the server with "Cannot read properties of undefined
 * (reading 'hasHydrated')" after it shipped to 10.10.94.154 on 2026-12-11:
 * the page read `useAuthStore.persist` from a useState initialiser, which runs
 * during SSR, where `persist` does not exist. Every other page in this app
 * reads it inside useEffect, which never runs on the server.
 *
 * Client-side navigation never server-renders the route, so clicking through
 * from /mail cannot catch this — only a direct request to /today can. That is
 * what this test is: a real server render of the page with no `persist`.
 */
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

// The store as the server sees it: state readable, no `persist` attached.
vi.mock('@/stores/auth.store', () => {
  const useAuthStore = (sel?: (s: unknown) => unknown) => {
    const state = { isAuthenticated: false, user: null };
    return sel ? sel(state) : state;
  };
  return { useAuthStore };
});

import TodayPage from './page';

describe('My Day page on the server', () => {
  it('renders without touching persist', () => {
    expect(() => renderToString(<TodayPage />)).not.toThrow();
  });

  it('renders nothing until the client has hydrated', () => {
    // Guarding on `hydrated` is what keeps a signed-out visitor from seeing a
    // flash of the authenticated shell before the redirect runs.
    expect(renderToString(<TodayPage />)).toBe('');
  });
});
