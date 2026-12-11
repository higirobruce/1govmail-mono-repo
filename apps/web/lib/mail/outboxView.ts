/**
 * The id the sidebar and the mail page agree on for the Outbox view.
 *
 * Deliberately NOT a folder id: it must never reach api.mail.getMessages, and
 * it must never pass through Sidebar's `synced?.id ?? sf.id` resolution. It
 * lives here, rather than beside the component that renders the view, so that
 * importing it does not pull OutboxList into every page with a sidebar.
 */
export const OUTBOX_VIEW_ID = '__outbox__';
