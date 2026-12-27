import { describe, expect, it } from 'vitest';
import type { EventRow } from '../db/types';
import { RECENT_EVENTS, recentEvents } from './recent-events';

const row = (ts: number, kind: string): EventRow => ({
  ts,
  kind,
  text: `${kind} ${ts}`,
  data: '{"long":"json"}',
});

describe('the events bij Hulp, Systeem', () => {
  it('keeps the memory steps out before it takes the last ones', () => {
    // As seen: 15 memory steps after a start left room for 5 real events.
    const rows = [
      ...Array.from({ length: 25 }, (_, i) => row(i, 'notify')),
      ...Array.from({ length: 15 }, (_, i) => row(100 + i, 'mem')),
      row(200, 'start'),
    ];
    const out = recentEvents(rows);
    expect(out).toHaveLength(26);
    expect(out.some(e => e.kind === 'mem')).toBe(false);
    expect(out[0]).toEqual({ ts: 200, kind: 'start', text: 'start 200' });
    expect(out.at(-1)?.ts).toBe(0);
  });

  it('gives the newest 60 at most', () => {
    const rows = Array.from({ length: 70 }, (_, i) => row(i, 'write'));
    const out = recentEvents(rows);
    expect(out).toHaveLength(RECENT_EVENTS);
    expect(out[0]?.ts).toBe(69);
    expect(out.at(-1)?.ts).toBe(10);
  });
});
