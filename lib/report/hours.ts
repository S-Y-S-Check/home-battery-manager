import type { Storage } from '../db/types';
import { energyFinished, type FinishedEnergy } from '../ems/day-energy';
import { dayMeasured } from '../ems/day-view';
import { localTime } from '../ems/planner';
import { keptPrices, keptSpots } from '../ems/usage';
import {
  extraBatteries,
  keptForecast,
  priceRange,
  quarterMoney,
  reportFlows,
  type ReportDay,
  type ReportDayInput,
} from './day';
import {
  dayPrices,
  energyKeysOf,
  type RecentPrices,
  type ReportFrom,
} from './keeper';
import type { ReportData } from './period';

/**
 * 0.7.7 (M178): one day of the report from close by: the hours of that day as
 * the columns of its charts, and per quarter the price, what the battery did
 * and its charge.
 *
 * The figures of the whole day are those of its row (`day.ts`), as in every
 * other report. That row keeps no quarters, so they are read again, of this
 * one day only, with the meters of now. Those can be other ones than on the
 * day the row was made (a new grid meter, another feed-in price). So the hours
 * are added up first: only when they give the row are they shown, else the
 * page says why there are none. A report never holds two answers.
 */

/** What the app knows beyond the database; null = no plan run yet. */
export interface ReportDaySource {
  /** As the keeper reads it: with the history of a battery without a meter. */
  storage: Storage;
  from: Pick<ReportFrom, 'learnKeys' | 'dcKeys' | 'batteryId'>;
  salderingEnd: string;
  worth: ReportDayInput['worth'];
  dark?: (startS: number, endS: number) => boolean;
  prices: RecentPrices;
}

export interface ReportDetail {
  /** Quarters measured, and quarters in the day (92, 96 or 100). */
  q: number;
  of: number;
  /** "HH:MM" on the clock per quarter, in time order. */
  at: string[];
  /** Import price per quarter, €; null = not known any more. */
  price: Array<number | null> | null;
  /** Mean W of all batteries at their AC side per quarter, + = in. */
  bat: Array<number | null> | null;
  /** What they did then: 1 charged, -1 delivered, 0 stood still. */
  act: Array<1 | 0 | -1 | null> | null;
  /** 0.7.7: a meter on the panels was recorded, so no sun is really none. */
  sun?: true;
  /** Charge of the (first) battery at the end of each quarter, %. */
  soc: Array<number | null> | null;
  /** Sun expected per hour of `cols`, kWh; only of a day measured whole. */
  exp: number[] | null;
  /**
   * `ok`: `cols` holds the hours. `wait`: the app does not know the meters yet
   * (no plan since the start, or steering is Off). `other`: with the meters of
   * now the hours do not add up to the day.
   */
  hours: 'ok' | 'wait' | 'other';
  /** The euros of the hours add up to those of the day. */
  eur: boolean;
  /** Mean outdoor temperature. */
  t: number | null;
  /**
   * The biggest devices with a plug, the biggest first: kWh per hour of
   * `cols`, null = not measured.
   */
  dev: Array<{ name: string; kwh: Array<number | null> }>;
}

/** How the report names a device, and whose row it is (`alias.ts`). */
export interface ReportNames {
  names: ReadonlyMap<number, string>;
  idOf: (id: number, date: string, v?: number) => number | null;
}

const QUARTER_S = 900;
/** So many devices are shown per hour, and only from this much on a day. */
const HOUR_DEVICES = 6;
const HOUR_DEVICE_KWH = 0.05;
/** The row is rounded per flow to whole Wh, and holds up to four of them. */
const SAME_KWH = 0.005;
const SAME_EUR = 0.002;
/** As `measuredAction` (`ems/evaluate.ts`) tells moving from standing still. */
const CHARGES_W = 100;
const DELIVERS_W = 50;
/** Prices are kept in four decimals. */
const SAME_PRICE = 0.00015;

const r4 = (x: number): number => Math.round(x * 1e4) / 1e4 || 0; // never -0
const num = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);
const total = (list: ReadonlyArray<number | null>): number =>
  list.reduce<number>((t, x) => t + (x ?? 0), 0);

/**
 * The hours of a day on the clock: their name and first quarter. An hour that
 * comes twice (the clock goes back) has a "+" behind its second name.
 */
export function hoursOf(
  at: readonly string[]
): Array<{ k: string; from: number }> {
  const out: Array<{ k: string; from: number }> = [];
  const seen = new Set<string>();
  at.forEach((hm, k) => {
    const hour = hm.slice(0, 2);
    if (k > 0 && at[k - 1]!.slice(0, 2) === hour && !hm.endsWith('00')) return;
    out.push({ k: seen.has(hour) ? `${hm}+` : hm, from: k });
    seen.add(hour);
  });
  return out;
}

/** The prices the euros of the row were made with, or null. */
async function pricesOf(
  storage: Storage,
  source: ReportDaySource | null,
  row: ReportDay,
  startS: number,
  endS: number,
  nowS: number,
  timeZone: string
): Promise<Pick<ReportDayInput, 'prices' | 'spots'>> {
  const none = { prices: null, spots: null };
  if (row.p === null) return none;
  const { date } = row;
  let found: Pick<ReportDayInput, 'prices' | 'spots'> = {
    prices: keptPrices(storage, startS, startS).get(date) ?? null,
    spots: keptSpots(storage, startS, startS).get(date) ?? null,
  };
  if (found.prices === null && source !== null) {
    try {
      const ask = { nowS, timeZone, prices: source.prices };
      found = await dayPrices(storage, ask, date, startS, endS);
    } catch {
      return none; // no answer in time: the day itself is there
    }
  }
  const range = priceRange(found.prices, () => '');
  const same =
    range !== null &&
    ([0, 1, 3] as const).every(
      i => Math.abs(range[i] - row.p![i]) <= SAME_PRICE
    );
  return same ? found : none;
}

/** Whether the quarters give the flows and the grid meter of the row. */
function isSameDay(row: ReportDay, e: FinishedEnergy): boolean {
  const fl = reportFlows(e.parts!.flat(), x => x);
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= SAME_KWH;
  return (
    e.houseW.filter(w => w !== null).length === row.q &&
    fl.every((v, i) => near(v, row.fl[i]!)) &&
    near(total(e.inKwh), row.gi) &&
    near(total(e.outKwh), row.go)
  );
}

/** The sun expected per hour, kWh, as the row has it for the whole day. */
function expectedPerHour(
  storage: Storage,
  row: ReportDay,
  startS: number,
  hourOf: readonly number[],
  hours: number
): number[] | null {
  const f = row.ex === null ? null : keptForecast(storage, row.date, startS);
  if (f === null || f.from === null) return null;
  const first = Math.floor((f.from / 1000 - startS) / QUARTER_S);
  const out = Array<number>(hours).fill(0);
  for (const list of [f.roof, f.dc]) {
    list.forEach((w, i) => {
      const h = hourOf[first + i];
      if (h !== undefined && num(w)) out[h]! += (w * 0.25) / 1000;
    });
  }
  return out.map(r4);
}

/**
 * When the biggest devices used their power, while the house was measured (as
 * in the row). An estimated lamp has no hours of its own, and a device of
 * which the hours do not give the day of then is left out.
 */
function devicesPerHour(
  storage: Storage,
  row: ReportDay,
  startS: number,
  houseW: ReadonlyArray<number | null>,
  hourOf: readonly number[],
  hours: number,
  { names, idOf }: ReportNames
): ReportDetail['dev'] {
  const all = new Map<number, { name: string; kwh: number; est: boolean }>();
  for (const [rowId, name, kwh, , est] of row.u) {
    const id = idOf(rowId, row.date, row.v);
    if (id === null) continue;
    const x = all.get(id) ?? { name, kwh: 0, est: false };
    x.kwh += kwh;
    x.est ||= est === 1;
    all.set(id, x);
  }
  const top = [...all]
    .filter(([, x]) => !x.est && x.kwh >= HOUR_DEVICE_KWH)
    .sort((a, b) => b[1].kwh - a[1].kwh || a[0] - b[0])
    .slice(0, HOUR_DEVICES);
  if (top.length === 0) return [];
  const rows = new Map(
    top.map(([id]) => [id, Array<number | null>(hours).fill(null)])
  );
  for (const a of storage.readAggregatesFor(
    'quarter',
    [...rows.keys()],
    startS,
    startS + houseW.length * QUARTER_S
  )) {
    const k = (a.ts - startS) / QUARTER_S;
    const list = rows.get(a.signalId);
    const h = hourOf[k];
    if (list === undefined || h === undefined) continue;
    if (a.n === 0 || a.mean === null || houseW[k] === null) continue;
    list[h] = (list[h] ?? 0) + (Math.max(0, a.mean) * 0.25) / 1000;
  }
  return top.flatMap(([id, x]) => {
    const list = rows.get(id)!;
    return Math.abs(total(list) - x.kwh) > SAME_KWH
      ? []
      : [
          {
            name: names.get(id) ?? x.name,
            kwh: list.map(v => (v === null ? null : r4(v))),
          },
        ];
  });
}

/** The hours of a day and its quarters. `row`: what was kept of that day. */
export async function dayDetail(
  storage: Storage,
  source: ReportDaySource | null,
  row: ReportDay,
  startS: number,
  nowS: number,
  timeZone: string,
  who: ReportNames
): Promise<{ day: ReportDetail; cols: ReportData['cols'] }> {
  const { of } = row;
  const endS = startS + of * QUARTER_S;
  const at = Array.from(
    { length: of },
    (_, k) => localTime((startS + k * QUARTER_S) * 1000, timeZone).hm
  );
  const hours = hoursOf(at);
  const { prices, spots } = await pricesOf(
    storage,
    source,
    row,
    startS,
    endS,
    nowS,
    timeZone
  );
  const day: ReportDetail = {
    q: row.q,
    of,
    at,
    price: prices === null ? null : [...prices],
    bat: null,
    act: null,
    soc: null,
    exp: null,
    hours: 'wait',
    eur: false,
    t: row.t,
    dev: [],
  };
  if (source === null) return { day, cols: [] };

  // From here on as the keeper reads that day.
  const house = source.storage;
  const { from } = source;
  if (row.b !== null) {
    const soc = Array<number | null>(of).fill(null);
    for (const x of dayMeasured(house, from.batteryId, startS, endS)) {
      soc[Math.round((x.t / 1000 - startS) / QUARTER_S)] = x.soc;
    }
    if (soc.some(v => v !== null)) day.soc = soc;
  }
  const signals = new Map(house.listSignals().map(s => [s.key, s]));
  const keys = energyKeysOf(from);
  // Whether anything measures the panels: without a meter "0,0 kWh" is no fact.
  const panels = [...keys.pvAc, ...keys.pvDc].flatMap(k => {
    const s = signals.get(k);
    return s === undefined ? [] : [s.id];
  });
  if (
    panels.length > 0 &&
    [...house.readAggregatesFor('quarter', panels, startS, endS)].some(
      a => a.n > 0
    )
  )
    day.sun = true;
  const extra = from.learnKeys.batteryAcExtra ?? [];
  const e = energyFinished(
    house,
    {
      ...keys,
      batteryAc: [
        ...keys.batteryAc,
        ...extraBatteries(signals, extra, startS, endS),
      ],
    },
    startS,
    endS,
    source.dark,
    hours.map(h => h.from)
  );
  if (!isSameDay(row, e)) return { day: { ...day, hours: 'other' }, cols: [] };
  day.hours = 'ok';
  if (row.b !== null) {
    const own = row.b.sb ?? 0;
    // With the sun of its own panels: that fills the battery without passing
    // the socket. Passing that sun on to the house is giving power as well.
    const cells = e.batW.map((w, k) => (w === null ? null : w + e.dcW[k]!));
    day.act = cells.map((w, k) =>
      w === null
        ? null
        : w > own + CHARGES_W
          ? 1
          : w < -DELIVERS_W || e.batW[k]! < -DELIVERS_W
            ? -1
            : 0
    );
    // The power of that same thing.
    day.bat = cells.map((w, k) =>
      w === null
        ? null
        : Math.round(day.act![k] === -1 ? Math.min(w, e.batW[k]!) : w)
    );
  }
  const hourOf = at.map((_, k) => hours.findLastIndex(h => h.from <= k));
  const n = hours.length;
  day.exp = expectedPerHour(storage, row, startS, hourOf, n);
  day.dev = devicesPerHour(house, row, startS, e.houseW, hourOf, n, who);

  const money = quarterMoney(
    {
      date: row.date,
      prices,
      spots,
      salderingEnd: source.salderingEnd,
      worth: source.worth,
    },
    e,
    startS
  );
  const euros = at.map((_, k) => money(k));
  const sum = (f: 'bought' | 'returned'): number =>
    euros.reduce((t, x) => t + (x?.[f] ?? 0), 0);
  day.eur =
    row.eur !== null &&
    Math.abs(sum('bought') - row.eur[0]) <= SAME_EUR &&
    Math.abs(sum('returned') - row.eur[1]) <= SAME_EUR;

  const cols = hours.map(({ k, from: a }, i): ReportData['cols'][number] => {
    const b = hours[i + 1]?.from ?? of;
    const measured = e.houseW.slice(a, b).filter(w => w !== null).length;
    const paid = euros.slice(a, b).filter(x => x !== null);
    const range = priceRange(prices?.slice(a, b) ?? null, () => '');
    return {
      k,
      ...(measured > 0 && measured < b - a ? { part: 1 as const } : {}),
      fl: measured > 0 ? reportFlows(e.parts![i]!, r4) : null,
      gi: r4(total(e.inKwh.slice(a, b))),
      go: r4(total(e.outKwh.slice(a, b))),
      eur:
        day.eur && paid.length > 0
          ? r4(paid.reduce((t, x) => t + x.bought - x.returned, 0))
          : null,
      p: range === null ? null : [range[0], range[1], range[3]],
      t: null,
    };
  });
  return { day, cols };
}
