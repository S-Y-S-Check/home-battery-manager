import { quarterStart, QUARTER_S } from '../db/time';
import type { Storage } from '../db/types';
import {
  coldStretches,
  emptyCold,
  fitRoom,
  fitThermal,
  mergeCold,
  type ColdLearned,
  type ColdMinute,
  type ThermalQuarter,
} from './cold';

/**
 * 0.4.27: the reading behind `cold.ts`: what the app's own database
 * says about charging in the cold, once a day, kept in the meta table so it
 * outlives the minute values (kept 90 days by default: the cold nights of
 * 30-11 and 01-12 are gone from them around 28-02).
 *
 * Minutes are needed: one quarter mixes standing still, the setpoint's
 * start and the limit. But only of the quarters in which the battery
 * charged (known from the quarter summaries), one quarter at a time and at
 * most MAX_QUARTERS per plan run, so the memory stays low. A long
 * history is read in parts, a part per run. Each quarter holds every value
 * in its first minute (recorder rule), so it stands on its own.
 */

/** Meta key in the database. */
export const COLD_META = 'cold_learned';

export interface ColdKeys {
  power: string;
  setpoint: string;
  soc: string;
  /** The sensor on the battery. */
  sensor: string;
  ambient: string | null;
  outdoor: string | null;
  /** Solar straight on the battery. */
  dc: readonly string[];
}

const DAY_S = 86_400;
const EVERY_MS = 20 * 3_600_000;
export const MAX_QUARTERS = 24;
/** The plain files (no SQLite) read a whole day for each quarter. */
const MAX_QUARTERS_FILES = 4;
const CHARGE_W = 300;
const FIT_DAYS = 14;
/** The quarter summaries follow the minutes; leave them an hour. */
const BEHIND_S = 3600;

/** Time for (the rest of) the daily pass. */
export function coldDue(learned: ColdLearned | null, nowMs: number): boolean {
  return learned === null || learned.busy || nowMs - learned.at >= EVERY_MS;
}

/** The minutes of one quarter, each value carried on until it changes. */
function minutesOf(
  storage: Storage,
  q: number,
  ids: {
    power: number;
    setpoint: number | undefined;
    soc: number;
    sensor: number;
    dc: ReadonlyArray<number | undefined>;
  }
): ColdMinute[] {
  const last = new Map<number, number | null>();
  const out: ColdMinute[] = [];
  const push = (t: number): void => {
    const at = (id: number | undefined): number | null =>
      id === undefined ? null : (last.get(id) ?? null);
    out.push({
      t,
      w: at(ids.power),
      sp: at(ids.setpoint),
      soc: at(ids.soc),
      dc: ids.dc.reduce<number>((s, id) => s + Math.max(0, at(id) ?? 0), 0),
      sensor: at(ids.sensor),
    });
  };
  const ticks = storage.readMinutes(q, q + QUARTER_S).map(m => m.ts);
  const rows = storage.readRaw(q, q + QUARTER_S);
  let i = 0;
  for (const t of ticks) {
    while (i < rows.length && rows[i]!.ts <= t) {
      last.set(rows[i]!.signalId, rows[i]!.value);
      i++;
    }
    push(t);
  }
  return out;
}

/** The quarters in which the battery charged, oldest first. */
function* chargingQuarters(
  storage: Storage,
  powerId: number,
  fromS: number,
  toS: number
): Generator<number> {
  for (let d = fromS; d < toS; d += 7 * DAY_S) {
    const rows = storage.readAggregatesFor(
      'quarter',
      [powerId],
      d,
      Math.min(toS, d + 7 * DAY_S)
    );
    for (const a of rows) {
      if (a.n > 0 && a.mean !== null && a.mean >= CHARGE_W) yield a.ts;
    }
  }
}

/** The last two weeks per quarter, for the fits (a read per day). */
function history(
  storage: Storage,
  ids: {
    power: number;
    sensor: number;
    ambient: number | undefined;
    outdoor: number | undefined;
  },
  toS: number
): ThermalQuarter[] {
  const out: ThermalQuarter[] = [];
  const wanted = [ids.power, ids.sensor, ids.ambient, ids.outdoor].filter(
    (x): x is number => x !== undefined
  );
  for (let d = toS - FIT_DAYS * DAY_S; d < toS; d += DAY_S) {
    let q: ThermalQuarter | null = null;
    for (const a of storage.readAggregatesFor(
      'quarter',
      wanted,
      d,
      Math.min(toS, d + DAY_S)
    )) {
      if (q === null || q.t !== a.ts) {
        q = { t: a.ts, battery: null, ambient: null, outdoor: null, kw: null };
        out.push(q);
      }
      if (a.n === 0 || a.mean === null) continue;
      if (a.signalId === ids.power) q.kw = a.mean / 1000;
      if (a.signalId === ids.sensor) q.battery = a.mean;
      if (a.signalId === ids.ambient) q.ambient = a.mean;
      if (a.signalId === ids.outdoor) q.outdoor = a.mean;
    }
  }
  return out;
}

/**
 * One pass (or the next part of it): the charging since the last one, and
 * once a day the warm-up over the last two weeks. A fit that does not
 * succeed keeps the previous one.
 */
export function learnCold(
  storage: Storage,
  keys: ColdKeys,
  prev: ColdLearned | null,
  o: {
    nowMs: number;
    zone: string;
    chargeW: number;
    maxQuarters?: number;
  }
): ColdLearned {
  const byKey = new Map(storage.listSignals().map(s => [s.key, s.id]));
  const id = (k: string | null): number | undefined =>
    k === null ? undefined : byKey.get(k);
  const power = id(keys.power);
  const soc = id(keys.soc);
  const sensor = id(keys.sensor);
  let next = prev ?? emptyCold();
  const daily = prev === null || o.nowMs - prev.at >= EVERY_MS;
  if (daily) next = { ...next, at: o.nowMs };
  // Not recorded (yet): nothing to learn from; look again tomorrow.
  if (power === undefined || soc === undefined || sensor === undefined) {
    return { ...next, busy: false };
  }
  const endS = quarterStart(Math.floor(o.nowMs / 1000) - BEHIND_S);
  if (daily) {
    const quarters = history(
      storage,
      { power, sensor, ambient: id(keys.ambient), outdoor: id(keys.outdoor) },
      endS
    );
    const via = id(keys.ambient) === undefined ? 'outdoor' : 'ambient';
    next = {
      ...next,
      thermal: fitThermal(quarters, via) ?? next.thermal,
      room: fitRoom(quarters) ?? next.room,
    };
  }
  const oldest = storage.firstMinuteFrom(
    Math.max(next.until, endS - 400 * DAY_S)
  );
  const fromS = oldest === null ? endS : quarterStart(oldest);
  const ids = {
    power,
    soc,
    sensor,
    setpoint: id(keys.setpoint),
    dc: keys.dc.map(id),
  };
  const max =
    o.maxQuarters ??
    (storage.kind === 'files' ? MAX_QUARTERS_FILES : MAX_QUARTERS);
  const minutes: ColdMinute[] = [];
  let count = 0;
  let until = endS;
  for (const q of chargingQuarters(storage, power, fromS, endS)) {
    if (count >= max) {
      until = q;
      break;
    }
    minutes.push(...minutesOf(storage, q, ids));
    count++;
  }
  return {
    ...mergeCold(next, coldStretches(minutes), o.chargeW, o.zone),
    until: Math.max(next.until, until),
    busy: until < endS,
  };
}
