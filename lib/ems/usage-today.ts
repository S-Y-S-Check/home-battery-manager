import { localDate, localDayStart, QUARTER_S, quarterStart } from '../db/time';
import type { Aggregate, Storage } from '../db/types';
import { META } from '../recorder/summarizer';
import type { ApplianceDevice } from './appliances';
import { LEARN_B_CONFIG, quarterHouseW, type LearnKeys } from './learner';
import { localTime } from './planner';
import { hangingQuarters, meterKeyOf, pvGuard } from './pv-guard';
import {
  countedPlugs,
  keptPrices,
  period,
  plugsBehind,
  usePerBehind,
  usePerDevice,
  type UsagePeriod,
  type UseSource,
} from './usage';

/**
 * 0.4.29: what the house and each device used today so far, in whole
 * quarters, beside "Gisteren" and "7 dagen" on tab Apparaten. The same rows
 * as `usage.ts`, from the same quarter values: the house as the profile has
 * it (`learner.ts`), which only reads finished days. Worked out when the
 * page asks, not on every plan run. Reads only.
 */

export interface UsageToday extends UsagePeriod {
  /** Up to here (epoch s): the end of the last whole quarter. */
  untilS: number;
  /** Whole quarters without a value of the house: they do not count. */
  gaps: number;
}

/** House power (W) per quarter of the day from startS on; null = not known. */
function houseToday(
  storage: Storage,
  keys: LearnKeys,
  startS: number,
  untilS: number,
  timeZone: string,
  dark?: (startS: number, endS: number) => boolean,
  roofMaxW: number = LEARN_B_CONFIG.roofMaxW
): Array<number | null> {
  const load = Array<number | null>(96).fill(null);
  const byKey = new Map(storage.listSignals().map(s => [s.key, s.id]));
  const id = (k: string | null): number | undefined =>
    k === null ? undefined : byKey.get(k);
  const ids = {
    consumed: id(keys.consumed),
    returned: id(keys.returned),
    grid: id(keys.gridPower),
    pv: keys.pvAc.map(id),
    bat: keys.batteryAc.map(id),
  };
  const meters = keys.pvAc.map(k => id(meterKeyOf(k)));
  const known = (xs: ReadonlyArray<number | undefined>): number[] =>
    xs.filter((x): x is number => x !== undefined);
  // Solar from a day back: a hang shows after an hour, the steps of its
  // meter over a day (as `pvZeroNow` in shadow.ts).
  const solar = storage.readAggregatesFor(
    'quarter',
    known([...ids.pv, ...meters]),
    untilS - 86_400,
    untilS
  );
  const zero = pvGuard(
    ids.pv.map((p, i) =>
      p === undefined || meters[i] === undefined
        ? new Set<number>()
        : hangingQuarters(
            solar.filter(a => a.signalId === p),
            solar.filter(a => a.signalId === meters[i])
          )
    ),
    dark
  );
  const quarters = new Map<number, Map<number, Aggregate>>();
  for (const row of [
    ...solar.filter(a => a.ts >= startS),
    ...storage.readAggregatesFor(
      'quarter',
      known([ids.consumed, ids.returned, ids.grid, ...ids.bat]),
      startS,
      untilS
    ),
  ]) {
    const q = quarters.get(row.ts) ?? new Map<number, Aggregate>();
    q.set(row.signalId, row);
    quarters.set(row.ts, q);
  }
  for (const [ts, q] of quarters) {
    const get = (x: number | undefined): Aggregate | undefined =>
      x === undefined ? undefined : q.get(x);
    const h = quarterHouseW(
      {
        consumed: get(ids.consumed),
        returned: get(ids.returned),
        grid: get(ids.grid),
        pv: ids.pv.map(get),
        bat: ids.bat.map(get),
      },
      ids.pv.map((_, i) => zero(i, ts))
    );
    if (
      h !== null &&
      h.roofW <= roofMaxW &&
      h.houseW <= LEARN_B_CONFIG.houseMaxW
    ) {
      load[localTime(ts * 1000, timeZone).slot] = h.houseW;
    }
  }
  return load;
}

/**
 * Today so far, or null before the first whole quarter. `roofMaxW`: above it
 * the roof was measured wrong, as the profile has it (`measure-limits.ts`).
 */
export function usageToday(
  storage: Storage,
  keys: LearnKeys,
  plugs: readonly ApplianceDevice[],
  lamps: readonly UseSource[],
  timeZone: string,
  nowS: number,
  dark?: (startS: number, endS: number) => boolean,
  roofMaxW?: number
): UsageToday | null {
  const startS = localDayStart(nowS, timeZone);
  const summarised = Number(storage.getMeta(META.quarterNext) ?? 0);
  const untilS = Math.min(quarterStart(nowS), quarterStart(summarised));
  if (!(untilS > startS)) return null;
  const house = houseToday(
    storage,
    keys,
    startS,
    untilS,
    timeZone,
    dark,
    roofMaxW
  );
  const valid = house.filter(h => h !== null).length;
  if (valid === 0) return null;
  const counted = countedPlugs(plugs);
  const behind = plugsBehind(plugs);
  const ids = [...counted, ...behind, ...lamps].map(p => p.signalId);
  const rows =
    ids.length === 0
      ? []
      : storage.readAggregatesFor('quarter', ids, startS, untilS);
  const use = usePerDevice(house, counted, lamps, rows, timeZone);
  // A quarter without the house would make the devices add up to more.
  const known = <T extends { w: ReadonlyArray<number | null> }>(p: T): T => ({
    ...p,
    w: p.w.map((v, q) => (house[q] === null ? null : v)),
  });
  const date = localDate(nowS, timeZone);
  const prices = keptPrices(storage, startS, startS).get(date) ?? null;
  const sure = (prices ?? []).filter((p): p is number => p !== null);
  const mean =
    sure.length === 0 ? null : sure.reduce((s, p) => s + p, 0) / sure.length;
  const all = period(
    [
      {
        date,
        house,
        plugs: use.map(known),
        behind: usePerBehind(behind, rows, timeZone).map(known),
        prices,
      },
    ],
    () => mean
  );
  if (all === null) return null;
  return {
    ...all,
    date,
    untilS,
    gaps: Math.max(0, Math.round((untilS - startS) / QUARTER_S) - valid),
  };
}
