'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAdminAuth, useAdminAuthHydration } from '@/stores/adminAuth.store';

/**
 * The admin pages' hydration guard. Returns true only once the persisted state
 * is read AND an administrator is signed in; with no token it redirects to
 * /admin/login rather than hanging on a blank page.
 */
export function useAdminGuard(): boolean {
  const router = useRouter();
  const token = useAdminAuth((s) => s.token);
  const hydrated = useAdminAuthHydration();
  useEffect(() => {
    if (hydrated && !token) router.replace('/admin/login');
  }, [hydrated, token, router]);
  return hydrated && !!token;
}
