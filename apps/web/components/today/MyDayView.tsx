'use client';

import { useCallback, useEffect } from 'react';
import { api } from '@/lib/api';
import { useTodayStore } from '@/stores/today.store';
import { useAuthStore } from '@/stores/auth.store';
import { TodayTimeline } from './TodayTimeline';
import { MailSection } from './MailSection';
import { TasksSection } from './TasksSection';
import { CommitmentsSection } from './CommitmentsSection';
import { DocsSection } from './DocsSection';
import type { TodayPayload } from '@/types/today';

export function summaryLine(d: TodayPayload): string {
  const parts: string[] = [];
  const meetings = d.events.items.length;
  if (meetings) parts.push(`${meetings} meeting${meetings === 1 ? '' : 's'}`);
  if (d.mail.total) parts.push(`${d.mail.total} mail${d.mail.total === 1 ? '' : 's'} need you`);
  const tasks = d.tasks.overdue.total + d.tasks.today.total;
  if (tasks) parts.push(`${tasks} task${tasks === 1 ? '' : 's'} due`);
  return parts.length ? parts.join(' · ') : 'Nothing pressing. Enjoy the clear day.';
}

function greeting(now = new Date()) {
  const h = now.getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

/** The one My Day view, rendered by both the /today tab and the modal. */
export function MyDayView({ onNavigate }: { onNavigate?: () => void }) {
  const { data, loading, error, load } = useTodayStore();
  const name = useAuthStore((s) => s.user?.displayName)?.split(' ')[0];

  useEffect(() => {
    void load();
  }, [load]);

  const act = useCallback(
    async (fn: () => Promise<unknown>) => {
      try {
        await fn();
      } finally {
        await load();
      }
    },
    [load],
  );

  if (!data) {
    return (
      <div className="p-8 text-sm text-muted-foreground" role="status">
        {error ? (
          <>
            Could not load My Day. <button className="text-primary underline" onClick={() => void load()}>Retry</button>
          </>
        ) : (
          'Loading your day…'
        )}
      </div>
    );
  }

  const un = (k: string) => data.unavailable.includes(k);
  const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString();

  return (
    <div className="space-y-4 p-4 sm:p-6" aria-busy={loading}>
      <div>
        <h2 className="text-xl font-semibold">
          {greeting()}
          {name ? `, ${name}` : ''}
        </h2>
        <p className="text-sm text-muted-foreground">
          {new Date(`${data.date}T12:00:00`).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })} · {summaryLine(data)}
        </p>
      </div>
      <div className="grid gap-4 lg:grid-cols-5">
        <div className="space-y-4 lg:col-span-2">
          <TodayTimeline events={data.events.items} available={data.events.available} />
        </div>
        <div className="space-y-4 lg:col-span-3">
          <MailSection items={data.mail.items} total={data.mail.total} unavailable={un('mail')} onNavigate={onNavigate} />
          <TasksSection
            {...data.tasks}
            unavailable={un('tasks')}
            onDone={(id) => void act(() => api.tasks.update(id, { status: 'DONE' }))}
            onTomorrow={(id) => void act(() => api.tasks.update(id, { dueDate: tomorrow() }))}
          />
          <CommitmentsSection
            {...data.commitments}
            unavailable={un('commitments')}
            onPromote={(id) => void act(() => api.mail.promoteCommitment(id))}
            onResolve={(id) => void act(() => api.mail.updateCommitment(id, 'done'))}
            onDismiss={(id) => void act(() => api.mail.updateCommitment(id, 'dismissed'))}
          />
          <DocsSection items={data.docs.items} total={data.docs.total} unavailable={un('docs')} onNavigate={onNavigate} />
        </div>
      </div>
    </div>
  );
}
