export interface TodayEvent {
  id: string;
  title: string;
  startAt: Date;
  endAt: Date;
  allDay: boolean;
  location: string | null;
  minutesDocId: string | null;
}

export interface TodayMail {
  messageId: string;
  conversationId: string | null;
  from: string;
  subject: string | null;
  gist: string;
  asksOfMe: string[];
  deadlines: string[];
  importance: string;
  unread: boolean;
  receivedAt: Date;
  reasons: string[];
  score: number;
}

export interface TodayTask {
  id: string;
  title: string;
  priority: string;
  status: string;
  dueDate: Date | null;
  reminderAt: Date | null;
}

export interface TodayCommitment {
  id: string;
  type: string;
  text: string;
  dueHint: string | null;
  messageId: string;
  suggestResolve: boolean;
}

export type DocReason = 'commented' | 'shared' | 'edited' | 'favorite';

export interface TodayDoc {
  id: string;
  title: string;
  emoji: string | null;
  reason: DocReason;
  at: Date;
}

export interface Counted<T> {
  items: T[];
  total: number;
}

export interface TodayPayload {
  date: string;
  tz: string;
  generatedAt: string;
  events: { items: TodayEvent[]; available: boolean };
  mail: Counted<TodayMail>;
  tasks: { overdue: Counted<TodayTask>; today: Counted<TodayTask>; reminders: Counted<TodayTask> };
  commitments: { owe: Counted<TodayCommitment>; waiting: Counted<TodayCommitment>; resolveHints: Counted<TodayCommitment> };
  docs: Counted<TodayDoc>;
  /** Names of sections that failed to load; the rest of the payload is still valid. */
  unavailable: string[];
}
