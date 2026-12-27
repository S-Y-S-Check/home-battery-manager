import { localDate, localDateStart, nextLocalDayStart } from '../db/time';
import type { ContextRow, SignalRow, Storage } from '../db/types';
import { META } from '../recorder/summarizer';
import { addDays } from '../roles/battery-periods';
import { energyQuarters, energyTotals, type EnergyKeys } from './day-energy';
import { EVAL_KEY } from './evaluate-day';
import { RETURNED_MARGIN_S, returnedQuarters } from './returned';

/**
 * 0.4.29: the energy of every finished day in kWh, kept as one small
 * row per day (context, source `energy:day`), so the year overview adds up
 * at most 366 rows instead of reading a year of quarters.
 *
 * Grid: the rise of the meter's own counters per quarter (`returned.ts`),
 * else the mean power. Sun: without readings in the dark or that hang. The
 * house: grid + roof sun − the battery's socket, so the numbers add up.
 *
 * Reads only the signals it needs, one day at a time; a day is worked out
 * once, right after midnight, and the days from before 0.4.29 a few per
 * plan run.
 */

export const ENERGY_SOURCE = 'energy:day';
/** The key of the comparison per day: one read gives both. */
export const ENERGY_KEY = EVAL_KEY;
// 2 (0.6.9): the grid only over the quarters that are measured, as the house;
// without the battery's meter its own reading (`day-energy.ts`).
export const ENERGY_VERSION = 2;
/** Meta: the first and last date kept; every day in between is kept too. */
export const ENERGY_META = 'energyDays';
/** Days worked out per call while the past is filled in. */
export const ENERGY_PER_RUN = 4;

export interface YearEnergyKeys extends EnergyKeys {
  /** The grid meter's counter of what was taken (kWh). */
  consumed: string | null;
}

export interface EnergyDay {
  v: number;
  date: string;
  /** Quarters measured (0: nothing), and 0.6.9: in the day. */
  quarters: number;
  of?: number;
  houseKwh: number;
  /** Roof and the battery's own panels; `sunOutKwh` of it went to the grid. */
  sunKwh: number;
  sunOutKwh: number;
  gridInKwh: number;
  gridOutKwh: number;
  /** At the battery's socket, and its own panels (DC). */
  batteryInKwh: number;
  batteryOutKwh: number;
  batteryDcKwh: number;
  /** 0.7.2: it came in beside a back-up that was put back (`lib/backup`). */
  mg?: 1;
}

const KWH = 0.25 / 1000;
const r3 = (x: number): number => Math.round(x * 1000) / 1000;

/** One finished local day from its quarters. */
export function energyDay(
  storage: Storage,
  keys: YearEnergyKeys,
  date: string,
  fromS: number,
  toS: number,
  dark?: (startS: number, endS: number) => boolean
): EnergyDay {
  const qs = energyQuarters(storage, keys, fromS, toS, dark);
  const t = energyTotals(qs);
  const ids = new Map(storage.listSignals().map(s => [s.key, s.id]));
  const counter = (key: string | null | undefined): Array<number | null> => {
    const id = key ? ids.get(key) : undefined;
    return returnedQuarters(
      id === undefined
        ? []
        : storage.readAggregatesFor(
            'quarter',
            [id],
            fromS - RETURNED_MARGIN_S,
            toS + RETURNED_MARGIN_S
          ),
      fromS,
      qs.length
    );
  };
  const taken = counter(keys.consumed);
  const back = counter(keys.returned);
  let gridIn = 0;
  let gridOut = 0;
  let house = t.houseKwh;
  let sunOut =
    (t.flows.find(f => f.from === 'sun' && f.to === 'grid')?.w ?? 0) / 1000;
  qs.forEach((q, k) => {
    // 0.6.9: in no number: with the grid alone the sums did not add up.
    if (q === null) return;
    const meanIn = Math.max(0, q.p1W) * KWH;
    const meanOut = Math.max(0, -q.p1W) * KWH;
    const kwhIn = taken[k] ?? meanIn;
    const kwhOut = back[k] ?? meanOut;
    gridIn += kwhIn;
    gridOut += kwhOut;
    // What the counters know better than the mean power of the quarter.
    if (taken[k] !== null && back[k] !== null)
      house += kwhIn - kwhOut - (meanIn - meanOut);
    sunOut += Math.min(
      Math.max(0, kwhOut - meanOut),
      Math.max(0, q.pvAcW) * KWH
    );
  });
  return {
    v: ENERGY_VERSION,
    date,
    quarters: t.quarters,
    of: qs.length,
    houseKwh: r3(Math.max(0, house)),
    sunKwh: t.sunKwh,
    sunOutKwh: r3(Math.min(t.sunKwh, sunOut)),
    gridInKwh: r3(gridIn),
    gridOutKwh: r3(gridOut),
    batteryInKwh: t.batteryInKwh,
    batteryOutKwh: t.batteryOutKwh,
    batteryDcKwh: t.sunDcKwh,
  };
}

/**
 * The days among context rows, oldest first (the newest row of a date).
 * 0.6.9: also those of an older version, until they are done again.
 */
export function energyDays(rows: readonly ContextRow[]): EnergyDay[] {
  const byDate = new Map<string, EnergyDay>();
  for (const r of rows) {
    if (r.source !== ENERGY_SOURCE || r.key !== ENERGY_KEY) continue;
    try {
      const d = JSON.parse(r.value ?? '') as EnergyDay;
      if (d?.v <= ENERGY_VERSION && typeof d.date === 'string') {
        byDate.set(d.date, d);
      }
    } catch {
      // a damaged row: that day does not count
    }
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

function keptRange(
  storage: Pick<Storage, 'getMeta'>
): { from: string; to: string } | null {
  try {
    const m = JSON.parse(storage.getMeta(ENERGY_META) ?? 'null') as {
      v?: unknown;
      from?: unknown;
      to?: unknown;
    } | null;
    return m?.v === ENERGY_VERSION &&
      typeof m.from === 'string' &&
      typeof m.to === 'string'
      ? { from: m.from, to: m.to }
      : null;
  } catch {
    return null;
  }
}

/**
 * 0.7.2: the kept days from `date` on are worked out again, a few per plan run.
 * After "Vervangen door…": they were worked out without the meter that had
 * stopped, and what the new one measured since then stands in its place now.
 */
export function energyAgainFrom(
  storage: Pick<Storage, 'getMeta' | 'setMeta'>,
  date: string
): void {
  const kept = keptRange(storage);
  if (kept === null || date > kept.to) return;
  storage.setMeta(
    ENERGY_META,
    date <= kept.from
      ? ''
      : JSON.stringify({
          v: ENERGY_VERSION,
          from: kept.from,
          to: addDays(date, -1),
        })
  );
}

/**
 * 0.6.9: a meter of now was first seen at or after `endS` (or never): the
 * user chose another one since. A day before that which was worked out then
 * is not worked out again: this one knows nothing of it.
 */
export function meterIsNewer(
  signals: ReadonlyArray<Pick<SignalRow, 'key' | 'firstSeen'>>,
  keys: Pick<EnergyKeys, 'grid' | 'pvAc' | 'pvDc' | 'batteryAc' | 'cells'>,
  endS: number
): boolean {
  const seen = new Map(signals.map(s => [s.key, s.firstSeen]));
  const { grid, pvAc, pvDc, batteryAc, cells } = keys;
  return [
    grid,
    ...pvAc,
    ...pvDc,
    ...(batteryAc.length > 0 ? batteryAc : [cells]),
  ]
    .filter(k => k !== null)
    .some(k => (seen.get(k) ?? Infinity) >= endS);
}

/**
 * Works out up to ENERGY_PER_RUN finished days that are not kept yet: first
 * up to yesterday, then back to 1 January (in January: of last year) or the
 * first day the grid meter was recorded. Fewer than ENERGY_PER_RUN: the past
 * is complete. Null: the last quarter of yesterday is not in yet.
 *
 * What is kept stands in the meta table: searching a year of context rows
 * for it reads every plan run of that year.
 */
export function fillEnergyDays(
  storage: Storage,
  keys: YearEnergyKeys,
  nowS: number,
  timeZone: string,
  dark?: (startS: number, endS: number) => boolean
): number | null {
  const today = localDate(nowS, timeZone);
  const todayS = localDateStart(today, timeZone);
  const signals = storage.listSignals();
  const grid = signals.find(s => s.key === keys.grid);
  if (todayS === null || grid === undefined) return 0;
  const summarised = storage.getMeta(META.quarterNext);
  if (summarised !== null && Number(summarised) < todayS) return null;
  const jan1 = `${addDays(today, -31).slice(0, 4)}-01-01`;
  const seen = localDate(grid.firstSeen, timeZone);
  const first = seen > jan1 ? seen : jan1;
  let kept = keptRange(storage);
  for (let n = 0; n < ENERGY_PER_RUN; n++) {
    const next: string =
      kept === null ? addDays(today, -1) : addDays(kept.to, 1);
    let date = next < first ? first : next;
    if (date >= today) {
      if (kept === null) return n;
      date = addDays(kept.from, -1);
    }
    if (date < first || date >= today) return n;
    const startS = localDateStart(date, timeZone);
    if (startS === null) return n;
    const endS = nextLocalDayStart(startS, timeZone);
    const had = energyDays(
      storage.readContextFor([ENERGY_SOURCE], startS, startS + 1, ENERGY_KEY)
    ).find(d => d.date === date);
    const day =
      had !== undefined && had.quarters > 0 && meterIsNewer(signals, keys, endS)
        ? null
        : energyDay(storage, keys, date, startS, endS, dark);
    // 0.7.2: the meters of a back-up may know less of a day than those of then.
    if (day !== null && !(had?.mg === 1 && had.quarters > day.quarters)) {
      storage.writeContext([
        {
          ts: startS,
          source: ENERGY_SOURCE,
          key: ENERGY_KEY,
          value: JSON.stringify(day),
        },
      ]);
    }
    kept = {
      from: kept === null || date < kept.from ? date : kept.from,
      to: kept === null || date > kept.to ? date : kept.to,
    };
    storage.setMeta(
      ENERGY_META,
      JSON.stringify({ v: ENERGY_VERSION, ...kept })
    );
  }
  return ENERGY_PER_RUN;
}
