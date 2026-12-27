import { coldModel } from '../lib/ems/cold';
import type { BatteryModel, QuarterData } from '../lib/ems/evaluate';
import { PLAN_B_CONFIG, type PlannerConfig } from '../lib/ems/planner';
import type { ReplayInput, ReplaySetup } from '../lib/ems/solar-replay';

/**
 * 0.5.6: synthetic past days for the replay tests (the paired test of the
 * solar advice against 0.5.5, and the recalculation of the plan settings).
 */

export const CONFIG: PlannerConfig = {
  ...PLAN_B_CONFIG,
  battery: { ...PLAN_B_CONFIG.battery, pDisKw: 0.8 },
};

export const MODEL: BatteryModel = {
  ...CONFIG.battery,
  reserveSoc: CONFIG.noodSoc,
  coldC: 10,
  coldW: 1600,
  chgTop: CONFIG.chgTop ?? [],
};

/** The same with Sunpura's table for the cold, as the service makes it. */
export const COLD_MODEL: BatteryModel = {
  ...MODEL,
  coldMap: coldModel({
    coldC: 10,
    coldW: 1600,
    chargeW: 2400,
    capKwh: 7.2,
    etaC: 0.91,
    etaD: 0.91,
    dischargeW: 800,
  }),
};

export const PROFILE = {
  werkdag: Array<number>(96).fill(400),
  weekend: Array<number>(96).fill(450),
};

export const SETUP: ReplaySetup = {
  model: MODEL,
  config: CONFIG,
  profile: PROFILE,
  devMinSocPct: 10,
};

export interface DayOptions {
  date: string;
  /** Local midnight, epoch s. */
  startS: number;
  quarters?: number;
  soc?: number;
  /** W of sun on the roof that came, and what was expected of it. */
  sun?: (i: number) => number;
  forecast?: (i: number) => number;
  price?: (i: number) => number;
  house?: (i: number) => number;
  cellT?: (i: number) => number | null;
  /** Quarters that were not measured. */
  gaps?: readonly number[];
  /** After net metering: what a kWh fed back is worth. */
  sell?: number;
  next?: boolean;
}

const noSun = (): number => 0;
export const springSun = (i: number): number =>
  i >= 32 && i < 72 ? 1500 * Math.sin(((i - 32) / 40) * Math.PI) : 0;
export const dayPrice = (i: number): number =>
  i < 24 ? 0.22 : i >= 68 && i < 88 ? 0.42 : 0.3;

export function makeDay(o: DayOptions): ReplayInput {
  const n = o.quarters ?? 96;
  const sun = o.sun ?? noSun;
  const forecast = o.forecast ?? sun;
  const price = o.price ?? dayPrice;
  const list = (f: (i: number) => number): number[] =>
    Array.from({ length: n }, (_, i) => f(i));
  const gaps = new Set(o.gaps ?? []);
  const qs: QuarterData[] = [];
  for (let i = 0; i < n; i++) {
    if (gaps.has(i)) continue;
    qs.push({
      t: o.startS + i * 900,
      houseW: (o.house ?? (() => 400))(i),
      roofW: sun(i),
      dcW: 0,
      gridKwh: 0,
      price: price(i),
      exportPrice: o.sell ?? price(i),
      cellT: o.cellT?.(i) ?? null,
      actual: null,
      app: null,
    });
  }
  const prices = {
    buy: list(price),
    ...(o.sell === undefined ? {} : { sell: list(() => o.sell!) }),
  };
  return {
    date: o.date,
    startS: o.startS,
    quarters: n,
    qs,
    socStartPct: o.soc ?? 35,
    prices,
    forecast: { date: o.date, roof: list(forecast), dc: list(noSun) },
    next:
      o.next === false
        ? null
        : {
            prices: {
              buy: Array.from({ length: 96 }, (_, i) => price(i)),
              ...(o.sell === undefined
                ? {}
                : { sell: Array<number>(96).fill(o.sell) }),
            },
            forecast: {
              date: 'next',
              roof: Array.from({ length: 96 }, (_, i) => forecast(i)),
              dc: Array<number>(96).fill(0),
            },
          },
  };
}

const at = (iso: string): number => Date.parse(iso) / 1000;

/** Six kinds of days (the day of 92 and of 100 quarters are one kind). */
export const DAYS: ReadonlyArray<{
  name: string;
  input: ReplayInput;
  model?: BatteryModel;
}> = [
  {
    name: 'winter without sun',
    input: makeDay({
      date: '2026-12-08',
      startS: at('2026-12-07T23:00:00Z'),
      house: i => (i >= 68 && i < 88 ? 900 : 350),
    }),
  },
  {
    name: 'spring sun, less than expected, after net metering',
    input: makeDay({
      date: '2027-04-08',
      startS: at('2027-04-07T22:00:00Z'),
      sun: i => springSun(i) * 0.7,
      forecast: springSun,
      sell: 0.05,
    }),
  },
  {
    name: 'a cold night (Sunpura’s table)',
    input: makeDay({
      date: '2026-12-09',
      startS: at('2026-12-08T23:00:00Z'),
      soc: 22,
      cellT: i => (i < 36 ? 2 : i < 60 ? 7 : 12),
      price: i => (i < 20 ? 0.12 : i >= 68 && i < 88 ? 0.45 : 0.3),
    }),
    model: COLD_MODEL,
  },
  {
    name: 'the day of 92 quarters',
    input: makeDay({
      date: '2027-03-28',
      startS: at('2027-03-27T23:00:00Z'),
      quarters: 92,
      sun: springSun,
    }),
  },
  {
    name: 'the day of 100 quarters',
    input: makeDay({
      date: '2026-10-25',
      startS: at('2026-10-24T22:00:00Z'),
      quarters: 100,
      sun: i => springSun(i) * 0.5,
    }),
  },
  {
    name: 'a day with gaps',
    input: makeDay({
      date: '2026-12-10',
      startS: at('2026-12-09T23:00:00Z'),
      gaps: [0, 10, 11, 12, 13, 50, 95],
      sun: i => springSun(i) * 0.2,
    }),
  },
  {
    name: 'no next day known',
    input: makeDay({
      date: '2026-12-11',
      startS: at('2026-12-10T23:00:00Z'),
      soc: 80,
      next: false,
    }),
  },
];
