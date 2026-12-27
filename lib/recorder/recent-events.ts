import type { EventRow } from '../db/types';

/** The most events in one status answer (tab Systeem). */
export const RECENT_EVENTS = 60;

/**
 * 0.4.28: the newest events for tab Systeem, newest first. Without
 * 'mem': those steps have their own table there and pushed the real events
 * out. Without data: the page does not show it and the answer stays small.
 */
export function recentEvents(
  rows: readonly EventRow[],
  max = RECENT_EVENTS
): EventRow[] {
  return rows
    .filter(e => e.kind !== 'mem')
    .slice(-max)
    .reverse()
    .map(({ ts, kind, text }) => ({ ts, kind, text }));
}
