import type { Storage } from '../db/types';

/**
 * 0.4.27: which plugs are on the group of the
 * battery in the fuse box? They all fall silent when that group goes out,
 * and come back together. The app keeps per quarter how many minutes of it
 * a device gave a reading, so an outage of the last 28 days can be found
 * afterwards (the night of 13-12: 04:26–07:51), and so can a test: the
 * group off for about half an hour, then on again.
 *
 * The battery's own plug is the anchor: it is on the group for certain, and
 * it does not have the short daily gap of the Zigbee plugs (11:00–11:02).
 * Homey takes 2–11 minutes to see that a plug is gone, so a few readings
 * right after the start do not count against a plug.
 *
 * Only a proposal: the user takes it over. Reads only. No Homey, no clock.
 */

/** Minutes with a reading in a quarter (a row without any has n = 0). */
export interface QN {
  ts: number;
  n: number;
}

export interface Outage {
  /** The first and the last quarter it touches (epoch s). */
  firstQ: number;
  lastQ: number;
  /** The moments themselves, to the minute. */
  fromS: number;
  toS: number;
  /** Minutes without a reading of the battery's plug. */
  missing: number;
}

export interface GroupFind {
  fromS: number;
  toS: number;
  /** Fell silent with the battery's plug. */
  sure: string[];
  /** Was silent already before it, so nothing can be said. */
  unsure: string[];
}

const Q_S = 900;
export const FIND_DAYS = 28;
/** The grid meter (on another group) must have this many minutes. */
const P1_MIN = 10;
/** From this many minutes missing a quarter counts. */
const GAP_MIN = 3;
/** Shorter than this in total is a glitch, not a group that was off. */
const OUT_MIN = 18;
/** A plug may go on this long after the battery's plug (minutes). */
const LATE_MIN = 15;
/** Of a long outage the first hours tell enough (memory). */
const LOOK_S = 12 * 3600;
const MAX_TRIES = 5;

/** Outages of the battery's plug while the grid meter went on, newest first. */
export function findOutages(
  socket: readonly QN[],
  p1: readonly QN[]
): Outage[] {
  const ref = new Map(p1.map(q => [q.ts, q.n]));
  const out: Outage[] = [];
  let cur: QN[] = [];
  let missing = 0;
  let before = 0; // readings in the quarter before
  const close = (): void => {
    const a = cur[0];
    const b = cur[cur.length - 1];
    if (a && b && missing >= OUT_MIN) {
      out.unshift({
        firstQ: a.ts,
        lastQ: b.ts,
        fromS: a.ts + a.n * 60,
        toS: b.ts + Q_S - (b === a ? 0 : b.n * 60),
        missing,
      });
    }
    cur = [];
    missing = 0;
  };
  for (const q of [...socket].sort((x, y) => x.ts - y.ts)) {
    const n1 = ref.get(q.ts) ?? 0;
    const miss = n1 >= P1_MIN ? Math.max(0, n1 - q.n) : 0;
    const last = cur[cur.length - 1];
    if (last && (miss < GAP_MIN || q.ts - last.ts !== Q_S)) close();
    // It starts where the plug still gave readings just before.
    if (miss >= GAP_MIN && (cur.length > 0 || before > 0 || q.n > 0)) {
      cur.push(q);
      missing += miss;
    }
    before = q.n;
  }
  close();
  return out;
}

/** Which plugs fell silent with it. */
export function outageMembers(
  o: Outage,
  socket: readonly QN[],
  p1: readonly QN[],
  plugs: ReadonlyArray<{ id: string; q: readonly QN[] }>
): GroupFind {
  const ref = new Map(p1.map(q => [q.ts, q.n]));
  const own = new Map(socket.map(q => [q.ts, q.n]));
  const end = Math.min(o.lastQ, o.firstQ + LOOK_S);
  const span: number[] = [];
  for (let t = o.firstQ; t <= end; t += Q_S) span.push(t);
  const missOf = (n: (t: number) => number): number =>
    span.reduce((s, t) => s + Math.max(0, (ref.get(t) ?? 0) - n(t)), 0);
  const socketMiss = missOf(t => own.get(t) ?? 0);
  /** The battery's plug silent all quarter, the first such one apart. */
  const dead = span.filter(t => (own.get(t) ?? 0) === 0).slice(1);
  const sure: string[] = [];
  const unsure: string[] = [];
  for (const p of plugs) {
    const n = new Map(p.q.map(q => [q.ts, q.n]));
    const at = (t: number): number => n.get(t) ?? 0;
    // A reading while the group was off: not on this group.
    if (dead.some(t => at(t) > 0)) continue;
    const silentBefore = at(o.firstQ - Q_S) === 0;
    const enough = missOf(at) >= Math.max(GAP_MIN * 2, socketMiss - LATE_MIN);
    if (!enough) continue;
    (silentBefore ? unsure : sure).push(p.id);
  }
  return { fromS: o.fromS, toS: o.toS, sure, unsure };
}

/**
 * The newest outage in which at least one plug fell silent together with
 * the battery's plug; null when there is none. The plugs are read only
 * around it (memory).
 */
export function findGroup(
  storage: Pick<Storage, 'readAggregatesFor'>,
  ids: { socket: number; p1: number },
  plugs: ReadonlyArray<{ id: string; signalId: number }>,
  nowS: number
): GroupFind | null {
  const read = (id: number, from: number, to: number): QN[] =>
    storage
      .readAggregatesFor('quarter', [id], from, to)
      .map(a => ({ ts: a.ts, n: a.n }));
  const from = nowS - FIND_DAYS * 86_400;
  const socket = read(ids.socket, from, nowS);
  const p1 = read(ids.p1, from, nowS);
  for (const o of findOutages(socket, p1).slice(0, MAX_TRIES)) {
    const end = Math.min(o.lastQ, o.firstQ + LOOK_S) + Q_S;
    const found = outageMembers(
      o,
      socket,
      p1,
      plugs.map(p => ({
        id: p.id,
        q: read(p.signalId, o.firstQ - Q_S, end),
      }))
    );
    if (found.sure.length > 0) return found;
  }
  return null;
}
