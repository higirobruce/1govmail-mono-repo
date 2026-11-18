import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { HealthHistory } from './HealthHistory';
import type { HealthRecord } from '@/lib/adminApi';

const row = (over: Partial<HealthRecord>): HealthRecord => ({
  id: 'h', institutionId: 'i', ok: true, latencyMs: 120, message: 'Signed in',
  checkedAt: '2026-11-18T08:00:00.000Z', checkedByAdminId: null, ...over,
});
const older = row({ id: 'a', message: 'Older check', latencyMs: 90, checkedAt: '2026-11-17T08:00:00.000Z' });
const newest = row({ id: 'b', ok: false, message: 'Newest check failed', latencyMs: 2300, checkedAt: '2026-11-18T08:00:00.000Z' });

describe('HealthHistory', () => {
  it('says so plainly when there are no checks, without implying health', () => {
    render(<HealthHistory rows={[]} />);
    expect(screen.getByText(/no checks recorded yet/i)).toBeInTheDocument();
    expect(screen.getByText(/only when an administrator runs a test/i)).toBeInTheDocument();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.queryByText(/passed|healthy/i)).toBeNull();
  });

  it('lists past checks newest first with their latency, whatever order they arrive in', () => {
    render(<HealthHistory rows={[older, newest]} />);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent(newest.message);
    expect(items[0]).toHaveTextContent('2300 ms');
    expect(items[0]).toHaveTextContent('Failed');
    expect(items[1]).toHaveTextContent(older.message);
    expect(items[1]).toHaveTextContent('90 ms');
    expect(items[1]).toHaveTextContent('Passed');
  });

  it('dates every check absolutely, so an old pass cannot read as current', () => {
    render(<HealthHistory rows={[older]} />);
    expect(screen.getByRole('listitem').querySelector('time')).toHaveAttribute('datetime', older.checkedAt);
  });

  it('says it could not load, and not "no checks", when told the fetch failed', () => {
    render(<HealthHistory rows={[]} error />);
    expect(screen.getByRole('alert')).toHaveTextContent(/could not load check history/i);
    expect(screen.queryByText(/no checks recorded yet/i)).toBeNull();
  });

  it('states the 20-row cap', () => {
    render(<HealthHistory rows={[]} />);
    expect(screen.getByText(/most recent 20/i)).toBeInTheDocument();
  });
});
