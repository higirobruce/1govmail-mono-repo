export interface TodayEvent {
  id: string; title: string; startAt: string; endAt: string; allDay: boolean;
  location: string | null; minutesDocId: string | null;
}
export interface TodayMail {
  messageId: string; conversationId: string | null; from: string; subject: string | null;
  gist: string; asksOfMe: string[]; deadlines: string[]; importance: string;
  unread: boolean; receivedAt: string; reasons: string[]; score: number;
}
export interface TodayTask {
  id: string; title: string; priority: string; status: string;
  dueDate: string | null; reminderAt: string | null;
}
export interface TodayCommitment {
  id: string; type: string; text: string; dueHint: string | null; messageId: string; suggestResolve: boolean;
}
export type TodayDocReason = 'commented' | 'shared' | 'edited' | 'favorite';
export interface TodayDoc { id: string; title: string; emoji: string | null; reason: TodayDocReason; at: string }
export interface Counted<T> { items: T[]; total: number }

export interface TodayPayload {
  date: string; tz: string; generatedAt: string;
  events: { items: TodayEvent[]; available: boolean };
  mail: Counted<TodayMail>;
  tasks: { overdue: Counted<TodayTask>; today: Counted<TodayTask>; reminders: Counted<TodayTask> };
  commitments: { owe: Counted<TodayCommitment>; waiting: Counted<TodayCommitment>; resolveHints: Counted<TodayCommitment> };
  docs: Counted<TodayDoc>;
  unavailable: string[];
}

export type TodayMode = 'tab' | 'modal';
export interface TodayPrefs {
  todayMode: TodayMode | null;
  todayIntroSeenAt: string | null;
  todayLastShownDate: string | null;
  timeZone: string | null;
}
