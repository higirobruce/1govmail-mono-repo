'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Menu } from 'lucide-react';
import Sidebar from '@/components/layout/Sidebar';
import { MobileSidebarSheet } from '@/components/layout/MobileSidebarSheet';
import { MyDayView } from '@/components/today/MyDayView';
import { useAuthStore } from '@/stores/auth.store';

/** My Day as a tab (the default display mode). The modal renders the same view. */
export default function TodayPage() {
  const router = useRouter();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [hydrated, setHydrated] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // `persist` does not exist on the server, so this must never run during SSR:
  // a useState initialiser would, and crashed the route with
  // "Cannot read properties of undefined (reading 'hasHydrated')".
  useEffect(() => {
    const unsub = useAuthStore.persist.onFinishHydration(() => setHydrated(true));
    if (useAuthStore.persist.hasHydrated()) setHydrated(true);
    return unsub;
  }, []);
  useEffect(() => {
    if (hydrated && !isAuthenticated) router.replace('/login');
  }, [hydrated, isAuthenticated, router]);

  if (!hydrated || !isAuthenticated) return null;

  const toMail = () => router.push('/mail');
  return (
    <div className="flex h-screen bg-background overflow-hidden">
      <Sidebar folders={[]} activeFolderId="" onFolderSelect={toMail} onCompose={toMail} />
      <MobileSidebarSheet
        open={sidebarOpen}
        onOpenChange={setSidebarOpen}
        folders={[]}
        activeFolderId=""
        onFolderSelect={toMail}
        onCompose={toMail}
      />
      <div className="flex-1 min-w-0 flex flex-col h-full">
        <div className="px-4 lg:px-6 py-3 lg:py-4 border-b border-border/40 flex items-center gap-2 shrink-0">
          <button
            onClick={() => setSidebarOpen(true)}
            className="lg:hidden p-1.5 -ml-1 rounded-md text-muted-foreground/60 hover:bg-muted/50 hover:text-foreground transition-colors"
            aria-label="Open navigation"
          >
            <Menu className="w-4 h-4" />
          </button>
          <h1 className="text-sm font-semibold text-foreground">My Day</h1>
        </div>
        <main className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-6xl">
            <MyDayView />
          </div>
        </main>
      </div>
    </div>
  );
}
