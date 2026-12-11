'use client';

import { useEffect, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/stores/auth.store';
import { useTodayStore } from '@/stores/today.store';
import { browserTz, localDate, shouldAutoOpen } from '@/lib/today/autoOpen';
import { MyDayView } from './MyDayView';

/**
 * Mounted once in the app layout. Decides whether My Day should open by itself
 * (see shouldAutoOpen) and renders the huge modal, including the one-time intro
 * where the user picks tab (default) or modal.
 */
export function MyDayModal() {
  const router = useRouter();
  const pathname = usePathname();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const { modalOpen, firstRun, openModal, closeModal, loadPrefs, setMode, markIntroSeen, markShownToday } =
    useTodayStore();
  const decided = useRef(false);

  // Decide once per page load, after auth hydrates. Opening the modal never repeats on
  // client-side navigation, and the daily date is stamped immediately so a reload can't reopen it.
  useEffect(() => {
    if (!isAuthenticated || decided.current) return;
    decided.current = true;
    void (async () => {
      const prefs = await loadPrefs();
      if (!prefs) return;
      const todayLocal = localDate(new Date(), prefs.timeZone || browserTz());
      const decision = shouldAutoOpen({
        introSeenAt: prefs.todayIntroSeenAt,
        mode: prefs.todayMode,
        lastShownDate: prefs.todayLastShownDate,
        todayLocal,
      });
      if (decision === 'first-run') {
        openModal({ firstRun: true });
      } else if (decision === 'daily' && !pathname?.startsWith('/today')) {
        openModal();
        void markShownToday(todayLocal);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  const choose = async (mode: 'tab' | 'modal') => {
    closeModal();
    await Promise.all([
      setMode(mode),
      markIntroSeen(),
      mode === 'modal' ? markShownToday(localDate(new Date(), browserTz())) : Promise.resolve(),
    ]);
    if (mode === 'tab') router.push('/today');
  };

  const onOpenChange = (open: boolean) => {
    if (open) return;
    // Esc / X during the intro counts as "seen" and keeps the default (tab).
    if (firstRun) void markIntroSeen();
    closeModal();
  };

  if (!isAuthenticated) return null;

  return (
    <Dialog open={modalOpen} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[90vh] w-[90vw] max-w-[1400px] flex-col gap-0 p-0 sm:max-w-[1400px] max-sm:h-screen max-sm:w-screen max-sm:max-w-none max-sm:rounded-none"
        aria-describedby="my-day-desc"
      >
        <DialogTitle className="sr-only">My Day</DialogTitle>
        <DialogDescription id="my-day-desc" className="sr-only">
          Your meetings, mail, tasks, commitments and documents for today.
        </DialogDescription>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <MyDayView onNavigate={closeModal} />
        </div>
        {firstRun && (
          <footer className="flex flex-col gap-3 border-t bg-muted/30 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted-foreground">
              Welcome to My Day. How would you like to see it from now on?
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => void choose('modal')}>
                Always open as a modal
              </Button>
              <Button onClick={() => void choose('tab')}>Show as a tab (recommended)</Button>
            </div>
          </footer>
        )}
      </DialogContent>
    </Dialog>
  );
}
