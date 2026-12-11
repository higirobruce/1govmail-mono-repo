'use client';

import type { Counted, TodayTask } from '@/types/today';
import { SectionShell, Row } from './SectionShell';

type Group = { label: string; data: Counted<TodayTask>; overdue?: boolean };

export function TasksSection({
  overdue,
  today,
  reminders,
  unavailable,
  onDone,
  onTomorrow,
}: {
  overdue: Counted<TodayTask>;
  today: Counted<TodayTask>;
  reminders: Counted<TodayTask>;
  unavailable?: boolean;
  onDone: (id: string) => void;
  onTomorrow: (id: string) => void;
}) {
  const groups: Group[] = [
    { label: 'Overdue', data: overdue, overdue: true },
    { label: 'Due today', data: today },
    { label: 'Reminders', data: reminders },
  ];
  const count = overdue.total + today.total + reminders.total;
  const shown = groups.reduce((n, g) => n + g.data.items.length, 0);
  return (
    <SectionShell
      title="Tasks"
      count={count}
      shown={shown}
      total={count}
      href="/tasks"
      empty="No tasks due today."
      unavailable={unavailable}
    >
      {groups.flatMap((g) =>
        g.data.items.length === 0
          ? []
          : [
              <li key={`h-${g.label}`} className={`pt-2 text-xs font-semibold uppercase tracking-wide ${g.overdue ? 'text-destructive' : 'text-muted-foreground'}`}>
                {g.label} ({g.data.total})
              </li>,
              ...g.data.items.map((t) => (
                <Row key={`${g.label}-${t.id}`}>
                  <div className="min-w-0 flex-1 truncate text-sm">{t.title}</div>
                  <button type="button" onClick={() => onDone(t.id)} className="shrink-0 text-xs text-primary hover:underline">
                    Done
                  </button>
                  <button type="button" onClick={() => onTomorrow(t.id)} className="shrink-0 text-xs text-muted-foreground hover:underline">
                    Tomorrow
                  </button>
                </Row>
              )),
            ],
      )}
    </SectionShell>
  );
}
