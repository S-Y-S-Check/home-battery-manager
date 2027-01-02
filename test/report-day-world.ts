/**
 * 0.7.7 (M178): a day for the report of one day, recorded per quarter in the
 * house of `report-world.ts`, with its prices and the sun expected, and worked
 * out by the keeper as after a plan run.
 */
import { localDateStart, nextLocalDayStart } from '../lib/db/time';
import type { ContextRow, Storage } from '../lib/db/types';
import { readApplianceSettings } from '../lib/ems/appliances';
import { readLampSettings } from '../lib/ems/lamps';
import { ACTUAL_LOG_KEY, PRICE_SOURCE } from '../lib/ems/price-log';
import { FORECAST_ROW, reportDays } from '../lib/report/day';
import type { ReportDaySource } from '../lib/report/hours';
import { fillReportDay, type ReportFrom } from '../lib/report/keeper';
import type { ReportData } from '../lib/report/period';
import { reportAnswer, type ReportAsk } from '../lib/report/read';
import { AMS, fixture1, KEYS, reportWorld, type Quarter } from './report-world';

export const FROM: ReportFrom = {
  learnKeys: {
    gridPower: KEYS.grid,
    consumed: KEYS.consumed!,
    returned: KEYS.returned!,
    pvAc: KEYS.pvAc,
    batteryAc: KEYS.batteryAc,
  } as ReportFrom['learnKeys'],
  dcKeys: [],
  batteryId: 'bat',
  batteryMeter: true,
  classes: new Map(),
  exclude: new Set(['p1', 'roof', 'sock', 'bat']),
  priceKey: null,
};
const WORTH = { at: () => 0.05 };
const END = '2027-01-01';

export const source = (
  storage: Storage,
  over: Partial<ReportDaySource> = {}
): ReportDaySource => ({
  storage,
  from: FROM,
  salderingEnd: END,
  worth: WORTH,
  prices: async () => null,
  ...over,
});

export interface Day {
  date?: string;
  at?: (k: number) => Quarter;
  price?: ((k: number) => number | null) | null;
  /** Mean W of sun expected per quarter; the first one is that of 00:15. */
  sun?: (k: number) => number;
  salderingEnd?: string;
  spot?: (k: number) => number;
  storage?: ReturnType<typeof reportWorld>;
  lamps?: unknown;
  /** Other meters than `FROM`. */
  from?: ReportFrom;
  before?: (w: ReturnType<typeof reportWorld>) => void;
}

export const priceRow = (
  date: string,
  startS: number,
  prices: ReadonlyArray<number | null>,
  spots: readonly number[] = []
): ContextRow => ({
  ts: startS - 36_000,
  source: PRICE_SOURCE,
  key: ACTUAL_LOG_KEY,
  value: JSON.stringify({ date, at: 0, prices, spots }),
});

/** A recorded day, its prices and forecast kept, worked out by the keeper. */
export async function recorded(o: Day = {}) {
  const date = o.date ?? '2026-12-10';
  const startS = localDateStart(date, AMS)!;
  const endS = nextLocalDayStart(startS, AMS);
  const of = (endS - startS) / 900;
  const w = o.storage ?? reportWorld(startS);
  const quarter = o.at ?? fixture1;
  w.fill(startS, of, quarter);
  const ks = Array.from({ length: of }, (_, k) => k);
  const price =
    o.price === undefined ? (k: number) => fixture1(k).price : o.price;
  const prices = price === null ? null : ks.map(price);
  const spots = ks.map(o.spot ?? (() => 0.1));
  if (prices !== null) {
    w.s.writeContext([priceRow(date, startS, prices, spots)]);
  }
  if (o.sun !== undefined) {
    w.s.writeContext([
      {
        ts: startS + 1500,
        source: FORECAST_ROW.source,
        key: FORECAST_ROW.key,
        value: JSON.stringify({
          date,
          from: (startS + 900) * 1000,
          roof: ks.slice(1).map(o.sun),
          dc: [],
        }),
      },
    ]);
  }
  o.before?.(w);
  const nowS = endS + 600;
  await fillReportDay(w.s, o.from ?? FROM, {
    nowS,
    timeZone: AMS,
    appliances: readApplianceSettings(undefined),
    lamps: readLampSettings(o.lamps),
    salderingEnd: o.salderingEnd ?? END,
    worth: WORTH,
    prices: async (_date, fromS) =>
      prices === null
        ? null
        : {
            at: t => prices[(t - fromS) / 900] ?? null,
            spotAt: t => spots[(t - fromS) / 900] ?? null,
          },
  });
  const kept = reportDays(
    w.s.readContextFor(['report:day'], startS, startS + 1)
  )[0]!;
  return { ...w, date, startS, endS, of, prices, kept, nowS };
}

export const asking = (
  nowS: number,
  daySource: ReportAsk['daySource']
): ReportAsk => ({
  nowMs: nowS * 1000,
  timeZone: AMS,
  app: '0.7.7',
  weekStart: 1,
  capKwh: 5,
  gridKey: 'p1/measure_power',
  ...(daySource ? { daySource } : {}),
});

/** The answer of the app, or an error with its code. */
export async function asked(
  s: Storage,
  nowS: number,
  date: string,
  from: ReportDaySource | null = source(s),
  kind = 'day'
): Promise<ReportData> {
  const a = await reportAnswer(
    s,
    kind,
    date,
    asking(nowS, () => from)
  );
  if (!a.ok || !('data' in a)) throw new Error(JSON.stringify(a));
  return a.data;
}
