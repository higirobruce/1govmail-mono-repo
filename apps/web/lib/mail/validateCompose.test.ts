import { describe, it, expect } from 'vitest';
import { validateCompose } from './validateCompose';

/**
 * Validation for compose drafts: subject must be non-empty after trim, and
 * recipients must be present. Recipients are checked first so the user learns
 * the first thing missing before moving to the next rule.
 */
describe('validateCompose', () => {
  it('accepts a draft with a recipient and a subject', () => {
    const result = validateCompose({ to: ['user@example.com'], subject: 'Hello' });
    expect(result).toBe(null);
  });

  it('rejects an empty recipient list before checking the subject', () => {
    const result = validateCompose({ to: [], subject: '' });
    expect(result).toEqual({
      field: 'to',
      message: 'Please add at least one recipient',
    });
  });

  it('rejects an empty subject', () => {
    const result = validateCompose({ to: ['user@example.com'], subject: '' });
    expect(result).toEqual({
      field: 'subject',
      message: 'Please add a subject',
    });
  });

  it('rejects a whitespace-only subject', () => {
    const result = validateCompose({ to: ['user@example.com'], subject: '   ' });
    expect(result).toEqual({
      field: 'subject',
      message: 'Please add a subject',
    });
  });

  it('accepts a subject with leading and trailing spaces around real text', () => {
    const result = validateCompose({ to: ['user@example.com'], subject: '  Budget  ' });
    expect(result).toBe(null);
  });
});
