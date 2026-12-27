import type {
  Aggregate,
  AggregateLevel,
  InsightsRow,
  RawRow,
  SignalRow,
  Storage,
} from '../db/types';
import { HOUSE_SIDE, type RoleRef } from './roles';

/**
 * 0.7.2: HOUSE_SIDE (`house-side.ts`) in the database, also over the time in
 * which it was not recorded: before this version, before its first sun, or
 * while the battery had a meter of its own.
 *
 * Then it is worked out from what was recorded: the battery's own power less
 * its panels, per raw minute, and per quarter, hour and day (of two means the
 * difference is the mean of the difference). Without those panels in the
 * database (no solar device in Homey) it is the battery's own power, as until
 * 0.7.1; for a battery without panels that is the same thing.
 *
 * It is a look at the database, not a change of it: nothing is written, so
 * another choice of meters, a merge or an older version of the app find it as
 * it was. Only for a home that uses HOUSE_SIDE; with a meter at the battery the
 * database itself is given back, untouched.
 */

/** A battery without a meter of its own. Keys: "<device>/<value>". */
export interface HouseSideKeys {
  side: string;
  own: string;
  /** Its own panels; empty when they are not known (or not whose they are). */
  sun: readonly string[];
}

/**
 * Of the AC sides in use the ones that are HOUSE_SIDE. With more than one
 * battery nobody says whose panels a solar device is, so then none.
 */
export function houseSideKeys(
  sides: readonly RoleRef[],
  sun: readonly RoleRef[],
  batteries: number
): HouseSideKeys[] {
  const keyOf = (r: RoleRef): string => `${r.deviceId}/${r.capability}`;
  return sides
    .filter(r => r.capability === HOUSE_SIDE)
    .map(r => ({
      side: keyOf(r),
      own: `${r.deviceId}/measure_power`,
      sun: batteries === 1 ? sun.map(keyOf) : [],
    }));
}

/** The signals behind one HOUSE_SIDE; `id` is what the readers ask for. */
interface Side {
  key: string;
  id: number;
  real: number | null;
  own: number;
  sun: number[];
}

/** Recorded for so much of a period: nothing has to be worked out. */
const WHOLE = 0.9;
const HALF = 0.5;

const diff = (a: number | null, b: number | null): number | null =>
  a === null || b === null ? null : a - b;

function workedOut(
  id: number,
  real: Aggregate | undefined,
  own: Aggregate | undefined,
  sun: ReadonlyArray<Aggregate | undefined>
): Aggregate | null {
  const kept = real !== undefined && real.n > 0 ? real : null;
  if (own === undefined || own.n === 0 || own.mean === null) {
    return kept ?? (own === undefined ? null : { ...own, signalId: id });
  }
  if (kept !== null && kept.n >= WHOLE * own.n) return kept;
  const known = sun.filter(
    (a): a is Aggregate => a !== undefined && a.n > 0 && a.mean !== null
  );
  if (sun.length === 0 || known.length < sun.length) {
    return kept !== null && kept.n >= HALF * own.n
      ? kept
      : { ...own, signalId: id };
  }
  const sum = (f: (a: Aggregate) => number | null): number =>
    known.reduce((s, a) => s + Math.max(0, f(a) ?? a.mean!), 0);
  return {
    signalId: id,
    ts: own.ts,
    n: own.n,
    mean: own.mean - sum(a => a.mean),
    // Not further apart than this.
    min: diff(
      own.min,
      sum(a => a.max)
    ),
    max: diff(
      own.max,
      sum(a => a.min)
    ),
    first: diff(
      own.first,
      sum(a => a.first)
    ),
    last: diff(
      own.last,
      sum(a => a.last)
    ),
    delta: null,
    rise: null,
  };
}

/**
 * The raw minutes of a side up to where it was recorded: one where its own
 * power or its panels have one. Each quarter of an hour begins with a value of
 * every signal (`recorder.ts`), and after that only what changed is kept.
 */
function rawOf(side: Side, rows: readonly RawRow[]): RawRow[] {
  const out: RawRow[] = [];
  const last = new Map<number, number | null>();
  let quarter = NaN;
  let recorded = false;
  for (let i = 0; i < rows.length;) {
    const { ts } = rows[i]!;
    if (ts - (ts % 900) !== quarter) {
      quarter = ts - (ts % 900);
      last.clear();
      recorded = false;
    }
    let changed = false;
    for (; rows[i]?.ts === ts; i++) {
      const { signalId, value } = rows[i]!;
      if (signalId === side.real) recorded = true;
      if (signalId !== side.own && !side.sun.includes(signalId)) continue;
      last.set(signalId, value);
      changed = true;
    }
    if (recorded || !changed || !last.has(side.own)) continue;
    const own = last.get(side.own)!;
    const sun = side.sun.map(id => last.get(id) ?? null);
    const value =
      own === null || sun.includes(null)
        ? own
        : sun.reduce<number>((w, x) => w - Math.max(0, x!), own);
    out.push({ signalId: side.id, ts, value });
  }
  return out;
}

type Signals = ReadonlyMap<string, SignalRow>;
const byKey = (signals: readonly SignalRow[]): Signals =>
  new Map(signals.map(s => [s.key, s]));

function sideOf(k: HouseSideKeys, signals: Signals): Side | null {
  const own = signals.get(k.own);
  if (own === undefined) return null;
  const real = signals.get(k.side);
  const found = k.sun.flatMap(key => signals.get(key)?.id ?? []);
  const sun = found.length < k.sun.length ? [] : found;
  return {
    key: k.side,
    // Never recorded, and no panels to take off: its own power is the answer.
    id: real?.id ?? (sun.length === 0 ? own.id : -own.id),
    real: real?.id ?? null,
    own: own.id,
    sun,
  };
}

/** The signal as the readers see it: as old as the battery's own power. */
function rowOf(side: Side, signals: readonly SignalRow[]): SignalRow {
  const own = signals.find(s => s.id === side.own)!;
  const real = signals.find(s => s.id === side.real);
  return {
    ...own,
    ...real,
    id: side.id,
    key: side.key,
    capability: HOUSE_SIDE,
    firstSeen: Math.min(own.firstSeen, real?.firstSeen ?? Infinity),
    lastSeen: Math.max(own.lastSeen, real?.lastSeen ?? -Infinity),
  };
}

/** The last one made per database: some readers remember things of it. */
const made = new WeakMap<Storage, { of: string; view: Storage }>();

/** The database with HOUSE_SIDE for these batteries over all of its time. */
export function withHouseHistory(
  storage: Storage,
  keys: readonly HouseSideKeys[]
): Storage {
  if (keys.length === 0) return storage;
  const known = byKey(storage.listSignals());
  const sides = keys
    .map(k => sideOf(k, known))
    .filter((s): s is Side => s !== null);
  if (sides.length === 0) return storage;
  const of = JSON.stringify(sides);
  const before = made.get(storage);
  if (before?.of === of) return before.view;
  const view = viewOf(storage, sides);
  made.set(storage, { of, view });
  return view;
}

function viewOf(storage: Storage, sides: readonly Side[]): Storage {
  /** The sides asked for that are not simply a signal of the database. */
  const asked = (ids: readonly number[]): Side[] =>
    sides.filter(s => s.id !== s.own && ids.includes(s.id));
  const behind = (ids: readonly number[], of: readonly Side[]): number[] => [
    ...new Set([
      ...ids.filter(id => !of.some(s => s.id === id)),
      ...of.flatMap(s => [
        ...(s.real === null ? [] : [s.real]),
        s.own,
        ...s.sun,
      ]),
    ]),
  ];

  const mine: Partial<Storage> = {
    listSignals: () => {
      const signals = storage.listSignals();
      return [
        ...signals.filter(s => !sides.some(x => x.key === s.key)),
        ...sides.map(s => rowOf(s, signals)),
      ];
    },
    readAggregatesFor: (
      level: AggregateLevel,
      ids: readonly number[],
      fromS: number,
      toS: number
    ): Aggregate[] => {
      const of = asked(ids);
      if (of.length === 0) {
        return storage.readAggregatesFor(level, ids, fromS, toS);
      }
      const read = storage.readAggregatesFor(
        level,
        behind(ids, of),
        fromS,
        toS
      );
      const at = new Map<number, Map<number, Aggregate>>();
      for (const a of read) {
        const m = at.get(a.ts) ?? new Map<number, Aggregate>();
        m.set(a.signalId, a);
        at.set(a.ts, m);
      }
      const out = read.filter(
        a => ids.includes(a.signalId) && !of.some(s => s.id === a.signalId)
      );
      for (const m of at.values()) {
        for (const s of of) {
          const a = workedOut(
            s.id,
            s.real === null ? undefined : m.get(s.real),
            m.get(s.own),
            s.sun.map(id => m.get(id))
          );
          if (a !== null) out.push(a);
        }
      }
      return out.sort((a, b) => a.ts - b.ts || a.signalId - b.signalId);
    },
    readRaw: (fromS: number, toS: number, limit?: number): RawRow[] => {
      const rows = storage.readRaw(fromS, toS, limit);
      const more = sides
        .filter(s => s.id !== s.own)
        .flatMap(s => rawOf(s, rows));
      return more.length === 0
        ? rows
        : [...rows, ...more].sort(
            (a, b) => a.ts - b.ts || a.signalId - b.signalId
          );
    },
    readInsightsFor: (
      ids: readonly number[],
      fromS: number,
      toS: number
    ): InsightsRow[] => {
      const of = asked(ids);
      if (of.length === 0) return storage.readInsightsFor(ids, fromS, toS);
      const read = storage.readInsightsFor(behind(ids, of), fromS, toS);
      const block = (r: InsightsRow, id: number): string =>
        `${id} ${r.ts} ${r.res}`;
      const at = new Map(read.map(r => [block(r, r.signalId), r.value]));
      const out = read.filter(
        r => ids.includes(r.signalId) && !of.some(s => s.id === r.signalId)
      );
      for (const s of of) {
        for (const r of read) {
          if (r.signalId !== s.own) continue;
          const sun = s.sun.map(id => at.get(block(r, id)));
          out.push({
            ...r,
            signalId: s.id,
            value: sun.includes(undefined)
              ? r.value
              : r.value - sun.reduce<number>((t, w) => t + Math.max(0, w!), 0),
          });
        }
      }
      return out.sort(
        (a, b) => a.ts - b.ts || a.signalId - b.signalId || a.res - b.res
      );
    },
  };
  return new Proxy(storage, {
    get(target, name): unknown {
      const own = (mine as Record<PropertyKey, unknown>)[name];
      if (own !== undefined) return own;
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
