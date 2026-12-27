import type { ApplianceView } from '../ems/appliances';
import { splitHouseByPlugs } from '../ems/day-energy';
import type { DayQuarter } from '../ems/day-view';
import { localTime, type PlanBlock, type PlanRow } from '../ems/planner';
import type { NowReading, ShadowStatus } from '../ems/shadow';
import { batteryBase, type UsageView } from '../ems/usage';
import type { SolarStatus } from '../solar/service';
import {
  appliancesWidget,
  baseWidget,
  batteryWidget,
  costWidget,
  energyWidget,
  planWidget,
  pricesWidget,
  sunWidget,
  type WidgetInput,
  type WidgetKind,
  type WidgetLang,
} from './view';

/**
 * 0.4.22 (owner, 13-12: "kleine voorbeelden van de widgets ... zodat
 * het visueler wordt"): the nine dashboard widgets with example numbers,
 * for the help card "Widgets op het dashboard". 0.4.23: the pictures in
 * assets/help (light and dark) are each widget's own page drawn with these
 * data (made with a script outside the repo); after a change of a widget
 * or of these numbers the pictures are made again. Not loaded by the app.
 *
 * One fixed moment: Friday 11-12-2026 18:40, the app in Schaduw, the
 * battery giving the house what it asks in the evening. The numbers are
 * those of 07–11 December (prices, costs, sun, stand-by), the names of the
 * devices generic. Pure: built from these constants only.
 */

export const EXAMPLE_AT = Date.parse('2026-12-11T17:40:00Z'); // 18:40 local
export const EXAMPLE_ZONE = 'Europe/Amsterdam';

export interface WidgetExample {
  kind: WidgetKind;
  /** The widget's own settings (as chosen on the dashboard). */
  settings: Record<string, string>;
  /** What the widget's API would answer. */
  data: unknown;
}

const Q = 900_000;
const MIDNIGHT = Date.parse('2026-12-10T23:00:00Z'); // Fri 11-12 00:00 local
const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;

// Mean price per local hour of an ordinary December day (€/kWh, tax and
// VAT included): cheap in the night, dear in the morning and at 17:00.
const HOURS = [
  0.349, 0.333, 0.324, 0.311, 0.306, 0.317, 0.335, 0.369, 0.387, 0.392, 0.378,
  0.367, 0.348, 0.339, 0.339, 0.34, 0.356, 0.368, 0.36, 0.35, 0.34, 0.325, 0.33,
  0.34,
];

function dayPrices(shift: number): number[] {
  return HOURS.flatMap(p =>
    [0, 1, 2, 3].map(k => r4(p + shift + (k - 1.5) * 0.002))
  );
}

function hmOf(k: number): string {
  const m = k * 15;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

function priceDay(date: string, start: number, q: number[]) {
  let min = 0;
  let max = 0;
  q.forEach((p, k) => {
    if (p < q[min]!) min = k;
    if (p > q[max]!) max = k;
  });
  return {
    date,
    n: q.length,
    avg: r4(q.reduce((s, p) => s + p, 0) / q.length),
    min: q[min]!,
    minAt: hmOf(min),
    max: q[max]!,
    maxAt: hmOf(max),
    start,
    q,
  };
}

/** The sun of 12-12 per quarter (W): a low December arc, 09:00–16:00. */
function sunAt(minuteOfDay: number, peak: number): number {
  const h = minuteOfDay / 60;
  return h <= 9 || h >= 16
    ? 0
    : Math.round(peak * Math.sin((Math.PI * (h - 9)) / 7));
}

/**
 * The plan from 18:30 to the end of 12-12: the evening from the battery
 * until 19:30,
 * holding through the night, charging in the cheapest hours (03:00–05:00,
 * ± 28 % cheaper than the morning), the morning and the day from the
 * battery and the sun, the evening down to the backup reserve (30 %).
 */
function examplePlan(today: number[], tomorrow: number[]): PlanRow[] {
  const rows: PlanRow[] = [];
  const t0 = MIDNIGHT + 74 * Q; // 18:30
  let soc = 46;
  for (let i = 0; i < 118; i++) {
    const m = 18 * 60 + 30 + i * 15;
    const day = Math.floor(m / 1440);
    const md = m % 1440;
    const k = md / 15;
    const p = day === 0 ? today[k]! : tomorrow[k]!;
    const rw = day === 1 ? sunAt(md, 190) : 0;
    const dw = day === 1 ? sunAt(md, 105) : 0;
    let a = 'HOLD';
    let x = 0;
    if (day === 0) a = md < 19 * 60 + 30 ? 'SELF' : 'HOLD';
    else if (md >= 3 * 60 && md < 5 * 60) a = 'G1800';
    else if (md >= 7 * 60) a = 'SELF';
    if (a === 'G1800') {
      x = 1800;
      soc = Math.min(100, soc + 5.75);
    } else if (a === 'SELF') {
      // The house ± 650 W, less what the sun gives.
      const use = Math.max(0, 650 - rw - dw);
      const next = soc - (use * 0.25) / 1000 / 0.072;
      if (next < 30) {
        a = 'HOLD';
        soc = 30;
      } else soc = next;
    }
    rows.push({
      t: t0 + i * Q,
      a: a as PlanRow['a'],
      x,
      soc: Math.round(soc * 100) / 100,
      p,
      rw,
      dw,
    });
  }
  return rows;
}

/** Runs of the same action, as the planner sums them up. */
function blocksOf(rows: readonly PlanRow[]): PlanBlock[] {
  const out: PlanBlock[] = [];
  let from = 0;
  for (let i = 1; i <= rows.length; i++) {
    if (i < rows.length && rows[i]!.a === rows[from]!.a) continue;
    const part = rows.slice(from, i);
    const first = localTime(part[0]!.t, EXAMPLE_ZONE);
    const end = localTime(part[part.length - 1]!.t + Q, EXAMPLE_ZONE);
    out.push({
      a: part[0]!.a,
      date: first.date,
      startHm: first.hm,
      endHm: end.hm,
      n: part.length,
      avgPrice: r4(part.reduce((s, r) => s + r.p, 0) / part.length),
      socEnd: Math.round(part[part.length - 1]!.soc * 10) / 10,
    });
    from = i;
  }
  return out;
}

/**
 * 0.5.4: where each day's difference with "no battery" came from:
 * stand-by, loss and shifting (€), adding up to measured − none as
 * lib/ems/evaluate.ts splits a day.
 */
const EXAMPLE_SPLIT: Record<string, [number, number, number]> = {
  '2026-12-10': [0.3, 0.22, 0.06],
  '2026-12-09': [0.31, 0.19, 0.09],
  '2026-12-08': [0.4, 0.33, 1.03],
  '2026-12-07': [0.46, 0.32, 1.24],
};

/** 07–10 December as the app worked them out. */
function exampleDays(): unknown[] {
  const day = (
    date: string,
    measured: number,
    app: number,
    self: number,
    none: number,
    house: number,
    mean: number,
    storeCost: number | null
  ) => ({
    date,
    quarters: 96,
    planned: 96,
    measured: { net: measured, cost: measured, socEnd: 30 },
    app: { net: app, cost: app, socEnd: 30 },
    self: { net: self, cost: self, socEnd: 30 },
    none: { cost: none },
    houseKwh: house,
    meanPrice: mean,
    store: { costPerKwh: storeCost },
    split: {
      standby: EXAMPLE_SPLIT[date]![0],
      loss: EXAMPLE_SPLIT[date]![1],
      shift: EXAMPLE_SPLIT[date]![2],
      sun: 0,
    },
  });
  // Newest first, as the evaluation rows come.
  return [
    day('2026-12-10', 3.67, 3.52, 3.5, 3.21, 9.51, 0.346, null),
    day('2026-12-09', 2.98, 2.96, 2.87, 2.57, 8.19, 0.357, 0.452),
    day('2026-12-08', 3.47, 3.54, 4.24, 3.77, 8.32, 0.438, 0.431),
    day('2026-12-07', 3.74, 3.84, 4.77, 4.2, 7.73, 0.535, 0.497),
  ];
}

const PLUGS_NOW = [
  { name: 'Server', w: 184 },
  { name: 'Tv', w: 145 },
  { name: 'Koelkast', w: 94 },
  { name: 'Lampen', w: 90 },
  { name: 'Slaapkamer', w: 80 },
  { name: 'Werkplek', w: 41 },
  { name: 'Modem', w: 23 },
  { name: 'Pc', w: 13 },
];

function exampleToday() {
  const flows = splitHouseByPlugs(
    [
      { from: 'grid', to: 'house', w: 7400 },
      { from: 'sun', to: 'house', w: 1060 },
      { from: 'sun', to: 'grid', w: 40 },
      { from: 'sunDc', to: 'battery', w: 520 },
      { from: 'battery', to: 'house', w: 2050 },
      { from: 'grid', to: 'battery', w: 2400 },
      { from: 'grid', to: 'own', w: 700 },
    ],
    [
      { name: 'Server', wh: 3600 },
      { name: 'Koken', wh: 1400 },
      { name: 'Koelkast', wh: 590 },
      { name: 'Tv', wh: 560 },
      { name: 'Modem', wh: 540 },
      { name: 'Werkplek', wh: 350 },
      { name: 'Slaapkamer', wh: 300 },
      { name: 'Pc', wh: 250 },
    ]
  );
  return {
    quarters: 74,
    sunKwh: 1.62,
    sunAcKwh: 1.1,
    sunDcKwh: 0.52,
    importKwh: 8.95,
    exportKwh: 0.04,
    houseKwh: 11.21,
    batteryInKwh: 3.1,
    batteryOutKwh: 2.05,
    sunToBatteryKwh: 0,
    flows,
    selfPct: 34,
    sunUsedPct: 98,
    salderingEur: null,
  };
}

function exampleAppliances(): ApplianceView[] {
  const learn = (
    n: number,
    kwh: number,
    peakW: number,
    perWeek: number
  ): ApplianceView['learn'] => ({
    n,
    kwh,
    quarters: 6,
    shape: [],
    peakW,
    startHours: Array<number>(24).fill(0),
    perWeek,
    last: null,
  });
  // Tomorrow's prices are known (after 13:00): until 12-12 24:00.
  const pricesEndMs = MIDNIGHT + 2 * 86_400_000;
  const at = (hm: number): number => MIDNIGHT + 86_400_000 + hm * 60_000;
  const view = (
    id: string,
    name: string,
    role: ApplianceView['role'],
    className: string
  ): ApplianceView => ({
    id,
    name,
    role,
    parent: null,
    className,
    learn: null,
    advice: null,
    hours: null,
  });
  return [
    {
      ...view('dw', 'Vaatwasser', 'shift', 'dishwasher'),
      learn: learn(4, 1.95, 2685, 1),
      advice: {
        startQ: 33,
        cost: 0.6,
        nowCost: 0.7,
        saving: 0.1,
        worstCost: 0.77,
        goodNow: false,
        startMs: at(3 * 60),
        endMs: at(4 * 60 + 30),
        pricesEndMs,
      },
    },
    {
      ...view('wm', 'Wasmachine', 'shift', 'washer_and_dryer'),
      learn: learn(7, 1.22, 2400, 1.8),
      // A later start, as an example (the advice does not yet weigh the group).
      advice: {
        startQ: 39,
        cost: 0.38,
        nowCost: 0.44,
        saving: 0.06,
        worstCost: 0.48,
        goodNow: false,
        startMs: at(4 * 60 + 30),
        endMs: at(6 * 60),
        pricesEndMs,
      },
    },
    view('dr', 'Droger', 'shift', 'dryer'),
    view('kk', 'Koken', 'fixed', 'oven_and_microwave'),
    view('sv', 'Server', 'fixed', 'networkrouter'),
  ];
}

/** Stand-by of 05–11 December: the middle night 150 W. */
function exampleUsage(): UsageView {
  const nights: Array<[string, number]> = [
    ['2026-12-05', 230],
    ['2026-12-06', 140],
    ['2026-12-07', 145],
    ['2026-12-08', 150],
    ['2026-12-09', 140],
    ['2026-12-10', 177],
    ['2026-12-11', 256],
  ];
  return {
    days: 7,
    baseW: 150,
    baseKwhYear: 1314,
    baseEurYear: 517,
    priceAvg: 0.393,
    baseDate: '2026-12-08',
    basePlugs: [
      { name: 'Server', w: 66 },
      { name: 'Modem', w: 22.2 },
      { name: 'Pc', w: 12.6 },
      { name: 'Tv', w: 8.8 },
      { name: 'Slaapkamer', w: 7.6 },
      { name: 'Koelkast', w: 3.4 },
    ],
    baseRestW: 29,
    perDay: nights.map(([date, baseW]) => ({ date, baseW })),
    yesterday: null,
    week: null,
    // 0.5.4: the battery's stand-by, measured at its socket.
    battery: batteryBase(36, 36, 0.393, true),
  };
}

/** The nine examples, in the order of the help card (0.4.27: or in English). */
export function widgetExamples(lang: WidgetLang = 'nl'): WidgetExample[] {
  const today = dayPrices(0);
  const tomorrow = dayPrices(0.01);
  const rows = examplePlan(today, tomorrow);
  const nowK = Math.floor((EXAMPLE_AT - MIDNIGHT) / Q);
  const nowPrice = today[nowK]!;
  const status = {
    enabled: true,
    lastRunAt: EXAMPLE_AT - 70_000,
    lastError: null,
    notes: [],
    last: { res: 30, soc: 45, min: 10, house: 600 },
    plan: { rows, blocks: blocksOf(rows) },
    steer: { mode: 'shadow' },
    reasons: [
      'De accu levert wat het huis vraagt (NOM): naar verwachting ± 0,9 kWh, bij gemiddeld € 0,35 per kWh.',
    ],
    prices: {
      intervalMin: 15,
      now: {
        price: nowPrice,
        rank: 1 + today.filter(p => p < nowPrice).length,
        of: today.length,
      },
      days: [
        priceDay('2026-12-11', MIDNIGHT, today),
        priceDay('2026-12-12', MIDNIGHT + 86_400_000, tomorrow),
      ],
    },
    today: exampleToday(),
  } as unknown as ShadowStatus;
  const now: NowReading = {
    at: EXAMPLE_AT - 20_000,
    socPct: 45,
    batteryW: -593,
    p1W: 7,
    socketW: -593,
    pvAcW: 0,
    pvDcW: 0,
    houseW: 600,
  };
  // What the battery did today: holding until 17:00, then the evening.
  const measured: DayQuarter[] = [];
  for (let k = 0; k < nowK; k++) {
    const evening = k >= 68;
    measured.push({
      t: MIDNIGHT + k * Q,
      soc: evening ? Math.round(50 - (k - 68) * 1.1) : 50,
      w: evening ? -600 : 0,
    });
  }
  // 0.5.0 (D3b): with a month of sun behind it and the weather, so the
  // widget Zon shows its steps (the best day of the month 3,0 kWh: today
  // "goed", tomorrow "matig") and the weather of both days.
  const solar = {
    location: { source: 'homey', lat: 52.1, lon: 5.1 },
    planes: [
      { name: 'Dak', kind: 'ac', todayKwh: 0.96, tomorrowKwh: 0.83 },
      { name: 'Accu-panelen', kind: 'dc', todayKwh: 0.63, tomorrowKwh: 0.46 },
    ],
    backtest: {
      list: [2.1, 0.4, 1.5, 0.9, 3.0, 1.2, 0.8, 1.9, 1.1, 2.6].map(
        (meas, k) => ({
          date: `2026-12-${String(k + 1).padStart(2, '0')}`,
          meas,
          pred: meas,
        })
      ),
    },
    weather: {
      at: EXAMPLE_AT,
      days: [
        { date: '2026-12-11', code: 2, tMin: 3, tMax: 8, cloud: 55, rain: 0 },
        {
          date: '2026-12-12',
          code: 61,
          tMin: 4,
          tMax: 7,
          cloud: 90,
          rain: 3.2,
        },
      ],
      hours: [],
    },
  } as unknown as SolarStatus;
  const input: WidgetInput = {
    lang,
    nowMs: EXAMPLE_AT,
    timeZone: EXAMPLE_ZONE,
    status,
    now,
    // 0.7.2: the battery of the example, drawn upright in "Thuisaccu nu".
    shape: { model: 'S2400', name: 'S2400', units: 3 },
    measured,
    evaluation: exampleDays(),
    solar,
    solarMeasuredKwh: 1.42,
  };
  return [
    { kind: 'battery', settings: {}, data: batteryWidget(input) },
    { kind: 'energy', settings: {}, data: energyWidget(input) },
    {
      kind: 'flows',
      settings: { plugs: '5', period: 'now' },
      data: energyWidget(input, PLUGS_NOW),
    },
    { kind: 'plan', settings: { day: 'next24' }, data: planWidget(input) },
    { kind: 'prices', settings: { day: 'both' }, data: pricesWidget(input) },
    { kind: 'cost', settings: {}, data: costWidget(input) },
    { kind: 'sun', settings: {}, data: sunWidget(input) },
    {
      kind: 'appliances',
      settings: {},
      data: appliancesWidget(
        exampleAppliances(),
        EXAMPLE_ZONE,
        EXAMPLE_AT,
        lang
      ),
    },
    {
      kind: 'base',
      settings: {},
      data: baseWidget(exampleUsage(), undefined, lang),
    },
  ];
}
