import { localDate, localDateStart, nextLocalDayStart } from '../db/time';
import type { Storage } from '../db/types';
import { applianceDevices, type ApplianceSettings } from '../ems/appliances';
import type { EnergyKeys } from '../ems/day-energy';
import { countedLamps, type LampSettings } from '../ems/lamps';
import type { LearnKeys } from '../ems/learner';
import { isNeverPlug } from '../ems/unrecorded';
import { meterIsNewer } from '../ems/year-energy';
import { countedPlugs, keptPrices, keptSpots } from '../ems/usage';
import { META } from '../recorder/summarizer';
import { addDays } from '../roles/battery-periods';
import { BATTERY_METER, type Roles } from '../roles/roles';
import type { DeviceSnapshot } from '../webapi/devices';
import {
  isReadable,
  REPORT_KEY,
  REPORT_META,
  REPORT_SOURCE,
  REPORT_VERSION,
  reportDay,
  reportDays,
  type ReportDay,
  type ReportDayInput,
} from './day';

/**
 * 0.6.2: keeps the rows of `day.ts`: at most one day per call, first up to
 * yesterday, then back to the day the grid meter was first recorded. What
 * is kept stands in the meta table (as `year-energy.ts`): looking for it
 * among the context rows would read every plan run.
 */

/** Of this many past days the prices may be asked again (`RecentPrices`). */
export const REPORT_RECENT_DAYS = 14;

/** What a plan run knows of the meters and devices, small enough to keep. */
export interface ReportFrom {
  learnKeys: LearnKeys;
  /** The battery's own panels (DC). */
  dcKeys: string[];
  batteryId: string;
  batteryMeter: boolean;
  /** The class per device id. */
  classes: Map<string, string | null>;
  /** Devices that are no plug: with a role, or a copy of another meter. */
  exclude: Set<string>;
  /** The recorded price of Power by the Hour, or null. */
  priceKey: string | null;
}

export function reportFrom(
  sources: {
    battery: { id: string };
    priceId: string | null;
    learnKeys: LearnKeys;
  },
  roles: Roles | null,
  devices: readonly DeviceSnapshot[],
  /** 0.7.1: this app's batteries, also one that was removed from Homey. */
  batteries: readonly string[] = []
): ReportFrom {
  const current = roles?.current ?? {};
  const batteryId = sources.battery.id;
  // The same rule as for the use per device (`appliancesAndReasons`).
  const exclude = new Set<string>([batteryId, ...batteries]);
  for (const list of Object.values(current)) {
    for (const r of list) exclude.add(r.deviceId);
  }
  for (const d of devices) if (isNeverPlug(d)) exclude.add(d.id);
  return {
    learnKeys: sources.learnKeys,
    dcKeys: (current.pv_dc ?? []).map(r => `${r.deviceId}/${r.capability}`),
    batteryId,
    batteryMeter: (current[`${BATTERY_METER}${batteryId}`] ?? []).length > 0,
    classes: new Map(devices.map(d => [d.id, d.className])),
    exclude,
    priceKey:
      sources.priceId === null ? null : `${sources.priceId}/meter_price_h0`,
  };
}

/** The meters a day of the report is worked out with. */
export const energyKeysOf = (
  from: Pick<ReportFrom, 'learnKeys' | 'dcKeys' | 'batteryId'>
): EnergyKeys => ({
  grid: from.learnKeys.gridPower,
  pvAc: from.learnKeys.pvAc,
  pvDc: from.dcKeys,
  batteryAc: from.learnKeys.batteryAc,
  cells: `${from.batteryId}/measure_power`,
  returned: from.learnKeys.returned,
  consumed: from.learnKeys.consumed,
});

/** The prices of a day by moment, as `ShadowService.pricesFor` gives them. */
export type RecentPrices = (
  date: string,
  startS: number,
  endS: number
) => Promise<{
  at: (tS: number) => number | null;
  spotAt?: (tS: number) => number | null;
} | null>;

export interface ReportFill extends Pick<
  ReportDayInput,
  'salderingEnd' | 'worth'
> {
  nowS: number;
  timeZone: string;
  dark?: (startS: number, endS: number) => boolean;
  appliances: ApplianceSettings;
  lamps: LampSettings;
  prices: RecentPrices;
}

interface DayRange {
  from: string;
  to: string;
}

/** `same`: done again for another reason than their prices (0.7.2). */
interface OldRange extends DayRange {
  same?: 1;
}

interface ReportMeta extends Partial<DayRange> {
  v?: unknown;
  old?: Partial<OldRange>;
}

const rangeOf = (m: Partial<DayRange> | undefined): DayRange | null =>
  typeof m?.from === 'string' && typeof m.to === 'string'
    ? { from: m.from, to: m.to }
    : null;

/** What the meta table says: done by this version, and by one before it. */
function readMeta(storage: Pick<Storage, 'getMeta'>): {
  done: DayRange | null;
  old: OldRange | null;
} {
  try {
    const m = JSON.parse(
      storage.getMeta(REPORT_META) ?? 'null'
    ) as ReportMeta | null;
    if (m === null || !isReadable(m.v)) return { done: null, old: null };
    if (m.v !== REPORT_VERSION) return { done: null, old: rangeOf(m) };
    const old = rangeOf(m.old);
    return {
      done: rangeOf(m),
      old: old !== null && m.old?.same === 1 ? { ...old, same: 1 } : old,
    };
  } catch {
    return { done: null, old: null };
  }
}

function writeMeta(
  storage: Storage,
  done: DayRange | null,
  old: OldRange | null
): void {
  // Rows of before only as long as some of them are still to be done.
  const open =
    old !== null && (done === null || old.from < done.from || old.to > done.to);
  storage.setMeta(
    REPORT_META,
    JSON.stringify({ v: REPORT_VERSION, ...done, ...(open ? { old } : {}) })
  );
}

/** The first and last date with a row, of this version or before; or null. */
export function reportRange(
  storage: Pick<Storage, 'getMeta'>
): DayRange | null {
  const { done, old } = readMeta(storage);
  if (old === null) return done;
  if (done === null) return { from: old.from, to: old.to };
  return {
    from: old.from < done.from ? old.from : done.from,
    to: old.to > done.to ? old.to : done.to,
  };
}

/**
 * 0.6.9: the days from `date` on are worked out again (their prices changed),
 * a day per plan run, as the days after an update. 0.7.2: `samePrices`: for
 * another reason; a day of which nobody knows the prices any more then keeps
 * what it cost.
 */
export function reportAgainFrom(
  storage: Storage,
  date: string,
  samePrices = false
): void {
  const { done, old } = readMeta(storage);
  if (done === null || date > done.to) {
    // Being done again already; now their prices changed as well.
    if (old?.same === 1 && !samePrices) {
      writeMeta(storage, done, { from: old.from, to: old.to });
    }
    return;
  }
  writeMeta(
    storage,
    date <= done.from ? null : { from: done.from, to: addDays(date, -1) },
    // The rows of now count until then.
    { ...reportRange(storage)!, ...(samePrices ? { same: 1 as const } : {}) }
  );
}

/** The prices of a day per quarter, as the row of that day gets them. */
export async function dayPrices(
  storage: Storage,
  fill: Pick<ReportFill, 'nowS' | 'timeZone' | 'prices'>,
  date: string,
  startS: number,
  endS: number
): Promise<Pick<ReportDayInput, 'prices' | 'spots'>> {
  const recent = addDays(
    localDate(fill.nowS, fill.timeZone),
    -REPORT_RECENT_DAYS
  );
  if (date < recent) {
    return {
      prices: keptPrices(storage, startS, startS).get(date) ?? null,
      spots: keptSpots(storage, startS, startS).get(date) ?? null,
    };
  }
  const p = await fill.prices(date, startS, endS);
  if (p === null) return { prices: null, spots: null };
  const quarters = Array.from(
    { length: Math.round((endS - startS) / 900) },
    (_, k) => startS + k * 900
  );
  return {
    prices: quarters.map(t => p.at(t)),
    spots: p.spotAt === undefined ? null : quarters.map(t => p.spotAt!(t)),
  };
}

/**
 * Works out one finished day that is not kept yet. 1 = a day was added
 * (also one without measurements), 0 = nothing left to do, null = the last
 * quarter of yesterday is not summarised yet.
 */
export async function fillReportDay(
  storage: Storage,
  from: ReportFrom,
  fill: ReportFill
): Promise<0 | 1 | null> {
  const { nowS, timeZone } = fill;
  const today = localDate(nowS, timeZone);
  const todayS = localDateStart(today, timeZone);
  const signals = storage.listSignals();
  const grid = signals.find(s => s.key === from.learnKeys.gridPower);
  if (todayS === null || grid === undefined) return 0;
  const summarised = storage.getMeta(META.quarterNext);
  if (summarised !== null && Number(summarised) < todayS) return null;
  const first = localDate(grid.firstSeen, timeZone);
  // 0.6.9: what this version did; rows of before are done again.
  const { done: kept, old } = readMeta(storage);
  const next = addDays(kept === null ? today : kept.to, kept === null ? -1 : 1);
  let date = next < first ? first : next;
  if (date >= today) {
    if (kept === null) return 0;
    date = addDays(kept.from, -1);
  }
  if (date < first || date >= today) return 0;
  const startS = localDateStart(date, timeZone);
  if (startS === null) return 0;
  const endS = nextLocalDayStart(startS, timeZone);

  const keys = energyKeysOf(from);
  // 0.6.9: worked out before with a meter that is another one now: it stays.
  // 0.7.2: `mg`: it came in beside a back-up that was put back (`lib/backup`).
  const older = (): (ReportDay & { mg?: 1 }) | undefined =>
    reportDays(
      storage.readContextFor([REPORT_SOURCE], startS, startS + 1, REPORT_KEY)
    )[0];
  const done = (): void =>
    writeMeta(
      storage,
      {
        from: kept === null || date < kept.from ? date : kept.from,
        to: kept === null || date > kept.to ? date : kept.to,
      },
      old
    );
  if (meterIsNewer(signals, keys, endS) && (older()?.q ?? 0) > 0) {
    done();
    return 1;
  }
  const day = reportDay(
    storage,
    {
      date,
      keys,
      batteryId: from.batteryId,
      batteryMeter: from.batteryMeter,
      batteryAcExtra: from.learnKeys.batteryAcExtra ?? [],
      plugs: countedPlugs(
        applianceDevices(signals, from.classes, fill.appliances, from.exclude)
      ),
      lamps: countedLamps(signals, fill.lamps),
      ...(await dayPrices(storage, fill, date, startS, endS)),
      salderingEnd: fill.salderingEnd,
      worth: fill.worth,
    },
    timeZone,
    fill.dark
  );
  if (day === null) return 0;
  const had = older();
  // 0.7.2: the meters of the back-up may know less of it than those of then.
  if (had?.mg === 1 && had.q > day.q) {
    done();
    return 1;
  }
  if (day.t === null) {
    // Worked out before, when the log still had this day.
    day.t = had?.t ?? null;
  }
  if (day.eur === null && (old?.same === 1 || had?.mg === 1)) {
    // What was bought and sold did not change.
    const { p, eur, eq, ek } = had ?? day;
    Object.assign(day, { p, eur, eq, ek });
  }
  storage.writeContext([
    {
      ts: startS,
      source: REPORT_SOURCE,
      key: REPORT_KEY,
      value: JSON.stringify(day),
    },
  ]);
  done();
  return 1;
}
