'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ShieldCheck, LogOut } from 'lucide-react';
import { useAdminAuth } from '@/stores/adminAuth.store';
import { Button } from '@/components/ui/button';

/** Bare admin chrome: no mail sidebar, nothing from the mailbox user's shell. */
export function AdminShell({ title, back, actions, children }: {
  title: string;
  back?: { href: string; label: string };
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const admin = useAdminAuth((s) => s.admin);
  const logout = useAdminAuth((s) => s.logout);

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border/60">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <Link href="/admin" className="flex items-center gap-2 text-sm font-semibold">
            <ShieldCheck className="w-4 h-4 text-primary" /> 1Gov Mail Administration
          </Link>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span>{admin?.email}</span>
            <Button variant="ghost" size="sm"
              onClick={async () => { await logout(); router.replace('/admin/login'); }}>
              <LogOut className="w-3.5 h-3.5" /> Sign out
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8 space-y-6">
        {back && <Link href={back.href} className="text-xs text-muted-foreground hover:text-foreground">← {back.label}</Link>}
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {actions}
        </div>
        {children}
      </main>
    </div>
  );
}
