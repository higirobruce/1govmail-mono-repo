/**
 * Route-group layout for the administrator surface (/admin, /admin/login, …).
 *
 * Administrators are a separate identity from mailbox users, so this layout
 * deliberately renders NONE of the `(app)` shell: no mail sidebar, no Ask
 * launcher, no notification alerts, no offline provider, and nothing that
 * reads the user `auth` store.
 *
 * `force-dynamic` for the same reason as `(app)/layout.tsx`: Turbopack's
 * prerender worker crashes on Radix components mounted in the root layout
 * ("Cannot read properties of null (reading 'useRef')").
 */
import { GlobalConfirmDialog } from '@/components/ui/confirm-dialog';

export const dynamic = 'force-dynamic';

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <GlobalConfirmDialog />
    </>
  );
}
