'use client';

import { useEffect } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { adminApi, type AdminProfile } from '@/lib/adminApi';

interface AdminAuthState {
  token: string | null;
  admin: AdminProfile | null;
  /** True once the persisted state has been read. Not persisted; flipped by
   *  `useAdminAuthHydration()` so server and first client render agree. */
  hydrated: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

/** Persisted under its own key — never the mailbox user's `auth`. */
export const useAdminAuth = create<AdminAuthState>()(
  persist(
    (set) => ({
      token: null,
      admin: null,
      hydrated: false,

      login: async (email, password) => {
        const { token, admin } = await adminApi.auth.login(email, password);
        set({ token, admin });
      },

      logout: async () => {
        await adminApi.auth.logout().catch(() => {});
        set({ token: null, admin: null });
      },
    }),
    {
      name: 'admin-auth',
      partialize: (state) => ({ token: state.token, admin: state.admin }),
    },
  ),
);

/**
 * The project's hydration guard (persist.onFinishHydration + hasHydrated),
 * exposed as the store's `hydrated` flag. Call once in any admin page before
 * redirecting on `token`; render nothing until it returns true.
 */
export function useAdminAuthHydration(): boolean {
  const hydrated = useAdminAuth((s) => s.hydrated);
  useEffect(() => {
    const mark = () => useAdminAuth.setState({ hydrated: true });
    const unsub = useAdminAuth.persist.onFinishHydration(mark);
    if (useAdminAuth.persist.hasHydrated()) mark();
    return unsub;
  }, []);
  return hydrated;
}
