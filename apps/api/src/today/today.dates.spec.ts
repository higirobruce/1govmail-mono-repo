import { BadRequestException } from '@nestjs/common';
import { dayBounds, localDateStr, resolveTz } from './today.dates';

describe('resolveTz', () => {
  it('uses a valid requested zone', () => expect(resolveTz('Africa/Kigali', 'UTC')).toBe('Africa/Kigali'));
  it('falls back to the stored zone when the request is invalid', () =>
    expect(resolveTz('Not/AZone', 'Europe/Paris')).toBe('Europe/Paris'));
  it('falls back to UTC and never throws', () => {
    expect(resolveTz('Not/AZone', 'Also/Bad')).toBe('UTC');
    expect(resolveTz('', undefined)).toBe('UTC');
    expect(resolveTz(undefined, null)).toBe('UTC');
  });
});

describe('localDateStr', () => {
  it('23:30 in Kigali (UTC+2) is still that local day, not the next UTC day', () => {
    // 21:30Z = 23:30 Kigali on 2026-12-11
    expect(localDateStr(new Date('2026-12-11T21:30:00Z'), 'Africa/Kigali')).toBe('2026-12-11');
    // 22:30Z = 00:30 Kigali on the 12th
    expect(localDateStr(new Date('2026-12-11T22:30:00Z'), 'Africa/Kigali')).toBe('2026-12-12');
  });
});

describe('dayBounds', () => {
  it('spans local midnight to local midnight in Kigali', () => {
    const { start, end, dateStr } = dayBounds('Africa/Kigali', undefined, new Date('2026-12-11T21:30:00Z'));
    expect(dateStr).toBe('2026-12-11');
    expect(start.toISOString()).toBe('2026-12-10T22:00:00.000Z');
    expect(end.toISOString()).toBe('2026-12-11T22:00:00.000Z');
  });

  it('an event at 23:30 local falls inside the local day bounds', () => {
    const { start, end } = dayBounds('Africa/Kigali', '2026-12-11');
    const ev = new Date('2026-12-11T21:30:00Z');
    expect(ev >= start && ev < end).toBe(true);
  });

  it('gives a 23-hour day on a DST spring-forward date', () => {
    const { start, end } = dayBounds('America/New_York', '2026-03-08');
    expect((end.getTime() - start.getTime()) / 3600000).toBe(23);
  });

  it('gives a 25-hour day on a DST fall-back date', () => {
    const { start, end } = dayBounds('America/New_York', '2026-11-01');
    expect((end.getTime() - start.getTime()) / 3600000).toBe(25);
  });

  it('an explicit date overrides "now"', () => {
    const { dateStr } = dayBounds('UTC', '2026-01-05', new Date('2026-12-11T00:00:00Z'));
    expect(dateStr).toBe('2026-01-05');
  });

  it('rejects malformed or impossible dates', () => {
    for (const bad of ['2026-13-40', 'abc', '2026-02-30', '2026-1-1', '']) {
      expect(() => dayBounds('UTC', bad)).toThrow(BadRequestException);
    }
  });
});
