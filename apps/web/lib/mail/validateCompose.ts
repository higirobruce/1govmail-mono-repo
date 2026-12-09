export type ComposeField = 'to' | 'subject';

export interface ComposeValidationError {
  field: ComposeField;
  message: string;
}

/**
 * Null when the draft may be sent. Recipients are checked before the
 * subject, so the first thing the user is told is the first thing missing.
 */
export function validateCompose(draft: {
  to: string[];
  subject: string;
}): ComposeValidationError | null {
  if (draft.to.length === 0) {
    return {
      field: 'to',
      message: 'Please add at least one recipient',
    };
  }

  if (draft.subject.trim() === '') {
    return {
      field: 'subject',
      message: 'Please add a subject',
    };
  }

  return null;
}
