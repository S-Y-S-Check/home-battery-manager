import { describe, expect, it } from 'vitest';
import { recentCost } from '../ems/cost-periods';
import type { ShadowStatus } from '../ems/shadow';
import type { PlanResult } from '../ems/planner';
import type { ApplianceView } from '../ems/appliances';
import type { SolarStatus } from '../solar/service';
import { baseRest } from '../ems/usage';
import {
  actCode,
  actWords,
  appliancesWidget,
  batteryText,
  batteryWidget,
  costWidget,
  energyFlows,
  energyWidget,
  measuredCode,
  planWidget,
  pricesWidget,
  shortDay,
  steeringNow,
  sunWidget,
  type BatteryWidget,
  type WidgetInput,
  baseWidget,
  widgetLang,
} from './view';

const AMS = 'Europe/Amsterdam';
// Saturday 12-12-2026 21:10 local.
const NOW = Date.parse('2026-12-12T20:10:00Z');
const Q0 = NOW - (NOW % 900_000);
const MIDNIGHT = Date.parse('2026-12-11T23:00:00Z');

function planOf(n: number): PlanResult {
  const rows = Array.from({ length: n }, (_, i) => ({
    t: Q0 + i * 900_000,
    a: (i < 8
      ? 'SELF'
      : i < 20
        ? 'G1800'
        : 'HOLD') as PlanResult['rows'][number]['a'],
    x: 0,
    soc: i < 8 ? 40 - i : 32 + i,
    p: i < 8 ? 0.4 : 0.2,
    rw: 0,
    dw: i === 10 ? 120 : 0,
  }));
  return {
    safe: false,
    reason: null,
    start: Q0,
    n,
    rows,
    blocks: [
      {
        a: 'SELF',
        date: '2026-12-12',
        startHm: '21:00',
        endHm: '23:00',
        n: 8,
        avgPrice: 0.4,
        socEnd: 33,
      },
      {
        a: 'G1800',
        date: '2026-12-12',
        startHm: '23:00',
        endHm: '02:00',
        n: 12,
        avgPrice: 0.2,
        socEnd: 51,
      },
    ],
    plan: null,
    ref: null,
    inp: { soc: 40, socAgeS: 10, houseNow: 420 },
  };
}

function status(over: Partial<ShadowStatus> = {}): ShadowStatus {
  return {
    enabled: true,
    lastRunAt: NOW - 60_000,
    lastError: null,
    notes: [],
    last: {
      a0: 'SELF',
      x0: 0,
      soc0: 39,
      n: 30,
      blocks: '',
      res: 30,
      min: 10,
      soc: 40,
      house: 420,
      cellT: null,
      prof: 'w5 e2',
    },
    plan: planOf(30),
    sources: { price: null, battery: 'S2400', batteryId: 'bat' },
    prices: {
      intervalMin: 15,
      formula: null,
      exportFormula: null,
      now: { price: 0.356, rank: 47, of: 96 },
      days: [
        {
          date: '2026-12-12',
          n: 96,
          avg: 0.36,
          min: 0.31,
          minAt: '23:45',
          max: 0.4,
          maxAt: '09:00',
          start: MIDNIGHT,
          q: Array.from({ length: 96 }, (_, i) =>
            i >= 84 && i < 92 ? 0.31 : 0.36 + (i === 36 ? 0.04 : 0)
          ),
        },
      ],
    },
    steer: { mode: 'shadow' },
    reasons: ['de accu levert wat het huis vraagt', 'goedkoop laden'],
    ...over,
  } as ShadowStatus;
}

function input(over: Partial<WidgetInput> = {}): WidgetInput {
  return {
    nowMs: NOW,
    timeZone: AMS,
    status: status(),
    now: null,
    measured: [],
    evaluation: [],
    solar: null,
    solarMeasuredKwh: null,
    ...over,
  };
}

describe('widget data (0.4.7)', () => {
  it('codes and words of the plan actions', () => {
    expect(shortDay('2026-12-12')).toBe('za 12-12');
    expect(shortDay('x')).toBe('x');
    expect(actCode('G1800', 50, 30)).toBe('c');
    expect(actCode('D800', 50, 30)).toBe('d');
    expect(actCode('HOLD', 31, 30)).toBe('r');
    expect(actCode('HOLD', 60, 30)).toBe('h');
    expect(actWords('G1800', 50, 30)).toBe('laden uit het net (1.800 W)');
    // 0.4.27: a part held back by the group of the battery.
    expect(actWords('G2400', 50, 30, 'nl', { w: 1100, n: 4 })).toBe(
      'laden uit het net (2.400 W, deels 1.100 W)'
    );
    expect(actWords('G2400', 50, 30, 'nl', { w: 0, n: 1 })).toBe(
      'laden uit het net (2.400 W, deels niet)'
    );
    expect(actWords('HOLD', 30, 30)).toBe('noodstroomreserve bewaren (30 %)');
    expect(actWords('D800', 50, null)).toBe('ontladen (800 W)');
    expect(measuredCode(-300)).toBe('s');
    expect(measuredCode(900)).toBe('c');
    expect(measuredCode(10)).toBe('h');
    expect(measuredCode(null)).toBeNull();
  });

  it('battery now: the meters fresh, what it does now and next, and why', () => {
    const w = batteryWidget(
      input({
        now: {
          at: NOW,
          socPct: 41,
          batteryW: -380,
          p1W: 12,
          socketW: -380,
          pvAcW: 0,
          houseW: 392,
        },
      })
    );
    expect(w).toMatchObject({
      ok: true,
      socPct: 41,
      reservePct: 30,
      minPct: 10,
      houseW: 392,
      gridW: 12,
      mode: 'shadow',
      modeText: 'Schaduw · de app rekent mee, stuurt niet',
      action: {
        code: 's',
        text: 'zelfconsumptie',
        until: '23:00',
        why: 'de accu levert wat het huis vraagt',
      },
      next: { code: 'c', text: 'laden uit het net (1.800 W)', from: '23:00' },
    });
    const empty = batteryWidget(input({ status: null }));
    expect(empty.ok).toBe(false);
    expect(empty.action).toBeNull();
  });

  it('energy plan: today measured before now and planned after; tomorrow from the plan', () => {
    const w = planWidget(
      input({
        measured: [
          { t: MIDNIGHT, soc: 60, w: -500 },
          { t: MIDNIGHT + 900_000, soc: 59, w: 900 },
        ],
      })
    );
    expect(w.days.map(d => d.label)).toEqual([
      'vandaag za 12-12',
      'morgen zo 13-12',
    ]);
    const today = w.days[0]!.cells;
    expect(today).toHaveLength(96);
    expect(today[0]).toEqual(['s', 60, 0.36, null, 1]);
    expect(today[1]).toEqual(['c', 59, 0.36, null, 1]);
    // 21:00 is the first planned quarter.
    expect(today[84]).toEqual(['s', 40, 0.31, 0, 0]);
    // 23:30: charging with 120 W sun on the battery (DC).
    expect(today[94]).toEqual(['c', 42, 0.36, 120, 0]);
    // Tomorrow from the plan, its own price (no summary for tomorrow).
    expect(w.days[1]!.cells[2]).toEqual(['c', 46, 0.2, 0, 0]);
    expect(w.reservePct).toBe(30);
  });

  it('0.6.9: without prices the widget says what the page says', () => {
    const say = (x: object, mode?: 'off'): string | undefined =>
      pricesWidget(
        input({
          status: { ...input().status!, prices: null, ...x },
          ...(mode ? { mode } : {}),
        })
      ).none;
    const guess = { date: '2026-12-12', start: 0, q: [0.3], days: 4 };
    expect(say({ guess })).toBe(
      'De prijzen van vandaag zijn er nog niet. De app rekent met een schatting.'
    );
    const calm =
      'Er zijn nu geen stroomprijzen uit Homey Energie. Je hoeft niets te doen: ze komen vanzelf terug.';
    const gone = { lastError: 'x', errorCode: 'no_prices', hasFormula: true };
    expect(say({ guess, ...gone })).toBe(calm);
    expect(say({ guess, hasFormula: true }, 'off')).toBe(calm);
    // A new user without a contract: how to turn it on (the widget's own).
    expect(
      say({ lastError: 'x', errorCode: 'no_prices', last: null })
    ).toBeUndefined();
    expect(say({ lastRunAt: null })).toBe(
      'De app start nog op. De prijzen komen binnen enkele minuten.'
    );
    expect(pricesWidget(input())).not.toHaveProperty('none');
  });

  it('prices: the cheapest two hours still to come', () => {
    const w = pricesWidget(input());
    // 0.6.9: the quarter of now (21:00), not what the plan run left behind.
    expect(w.now).toEqual({ price: 0.31, rank: 1, of: 96 });
    expect(w.days[0]).toMatchObject({
      label: 'vandaag za 12-12',
      min: 0.31,
      best2h: { from: '21:00', to: '23:00', avg: 0.31 },
    });
  });

  it('what a kWh cost: the last seven days, oldest first, against no battery', () => {
    const day = (date: string, measured: number, none: number) => ({
      v: 4,
      date,
      quarters: 96,
      planned: 96,
      houseKwh: 10,
      meanPrice: 0.35,
      measured: { cost: measured, net: measured, socEnd: 40 },
      app: { cost: 3.6, net: 3.6, socEnd: 40 },
      self: { cost: 3.7, net: 3.7, socEnd: 40 },
      none: { cost: none },
      store: {
        outKwh: 2,
        costPerKwh: 0.29,
        valuePerKwh: 0.4,
        endKwh: 1,
        endCostEur: 0.3,
      },
    });
    const w = costWidget(
      input({
        evaluation: [
          day('2026-12-11', 3.4, 3.5),
          day('2026-12-10', 3.87, 3.39),
          { date: '2026-12-09', houseKwh: 0 },
        ],
      })
    );
    expect(w.days.map(d => [d.label, d.measured, d.none, d.store])).toEqual([
      ['do 10-12', 0.387, 0.339, 0.29],
      ['vr 11-12', 0.34, 0.35, 0.29],
    ]);
    expect(w.week).toEqual({
      n: 2,
      min: 3,
      measured: 0.364,
      none: 0.345,
      cheaper: 1,
      dearer: 1,
    });
    expect(costWidget(input()).week).toBeNull();
    // 0.4.28: Sunday 13-12 had 83 of its 96 quarters: six of the last seven
    // days, as on Overzicht, and no older day in its place.
    const list = [14, 13, 12, 11, 10, 9, 8, 7].map(n =>
      day(`2026-12-${String(n).padStart(2, '0')}`, 3.4, 3.5)
    );
    const six = (over: object) =>
      costWidget(
        input({
          evaluation: list.map((d, k) => (k === 1 ? { ...d, ...over } : d)),
        })
      );
    const gap = six({ quarters: 83, planned: 83 });
    expect(gap.days.map(d => d.date.slice(8))).toEqual([
      '08',
      '09',
      '10',
      '11',
      '12',
      '14',
    ]);
    expect(gap.week!.n).toBe(6);
    expect(six({}).week!.n).toBe(7);
    // Every quarter measured, but the plan of half a day is missing.
    expect(six({ planned: 48 }).week!.n).toBe(6);
  });

  it('0.6.9: what a kWh cost counts the same days as the page', () => {
    const day = (n: number, measured: number | null, app: number) => ({
      v: 4,
      date: `2026-12-${String(n).padStart(2, '0')}`,
      quarters: 96,
      planned: 96,
      houseKwh: 20,
      meanPrice: 0.35,
      measured:
        measured === null ? null : { cost: measured, net: measured, socEnd: 4 },
      app: { cost: app, net: app, socEnd: 40 },
      self: { cost: 7, net: 7, socEnd: 40 },
      none: { cost: 6 },
    });
    // 13-12 without a measured result (no charge known at the end): the
    // page leaves it out; the widget took the calculation of the app and
    // said "4 van de 7 dagen, 1 goedkoper, 3 duurder".
    const evaluation = [
      day(14, 6.4, 6.3),
      day(13, null, 6.5),
      // € 0,008 dearer: under half a tenth of a cent per kWh, but dearer to
      // the page, which counts in euros per day.
      day(12, 6.008, 6.1),
      day(11, 5.6, 5.8),
    ];
    const w = costWidget(input({ evaluation }));
    const page = recentCost(evaluation, 7)!;
    expect(w.days.map(d => d.date.slice(8))).toEqual(['11', '12', '14']);
    expect(w.week).toEqual({
      n: 3,
      min: 3,
      measured: 0.3,
      none: 0.3,
      cheaper: 1,
      dearer: 2,
    });
    expect([w.week!.n, w.week!.cheaper, w.week!.dearer]).toEqual([
      page.days,
      page.cheaper,
      page.dearer,
    ]);
    // The meter knows none of the days: as calculated by the app, and no
    // sums or counts, as the page has none.
    const none = costWidget(
      input({ evaluation: [day(14, null, 6.3), day(13, null, 6.5)] })
    );
    expect(none.days.map(d => [d.measured, d.app])).toEqual([
      [null, 0.325],
      [null, 0.315],
    ]);
    expect(none.week).toBeNull();
    expect(none.bridge).toBeNull();
    // An old or broken day never counts and breaks nothing.
    const odd = costWidget(
      input({
        evaluation: [
          day(14, 6.4, 6.3),
          { date: '2026-12-13', quarters: 96, planned: 96, houseKwh: 9 },
          { date: 5 },
        ],
      })
    );
    expect(odd.week!.n).toBe(1);
  });

  it('sun: today and tomorrow over the planes, measured so far, and the curve', () => {
    const solar = {
      planes: [
        { name: 'Dak', kind: 'ac', todayKwh: 0.71, tomorrowKwh: 0.85 },
        { name: 'Carport', kind: 'dc', todayKwh: 0.46, tomorrowKwh: null },
      ],
    } as unknown as SolarStatus;
    const w = sunWidget(input({ solar, solarMeasuredKwh: 0.333 }));
    expect(w).toMatchObject({
      todayKwh: 1.2,
      tomorrowKwh: 0.9,
      measuredKwh: 0.3,
    });
    expect(w.curve!.start).toBe(Q0);
    expect(w.curve!.w[10]).toBe(120);
    expect(sunWidget(input({ status: null })).todayKwh).toBeNull();
  });

  it('big consumers: the devices that can wait, with their advice', () => {
    const v: ApplianceView[] = [
      {
        id: 'dw',
        name: 'Vaatwasser',
        role: 'shift',
        parent: null,
        className: 'dishwasher',
        learn: {
          n: 4,
          kwh: 1.95,
          quarters: 6,
          shape: [],
          peakW: 2685,
          startHours: [],
          perWeek: 1,
          last: null,
        },
        advice: {
          startQ: 8,
          cost: 0.39,
          nowCost: 0.78,
          saving: 0.39,
          worstCost: 0.82,
          goodNow: false,
          startMs: Q0 + 8 * 900_000,
          endMs: Q0 + 14 * 900_000,
        },
        hours: null,
      },
      {
        id: 'tv',
        name: 'TV',
        role: 'fixed',
        parent: null,
        className: 'tv',
        learn: null,
        advice: null,
        hours: null,
      },
    ];
    expect(appliancesWidget(v, AMS)).toEqual({
      list: [
        {
          name: 'Vaatwasser',
          goodNow: false,
          start: '23:00',
          note: null,
          end: '00:30',
          cost: 0.39,
          nowCost: 0.78,
          saving: 0.39,
          kwh: 1.95,
          runs: 4,
        },
      ],
      fixed: 1,
      none: false,
    });
    expect(appliancesWidget([], AMS).none).toBe(true);
  });
});

describe('energy now and its flows (0.4.8)', () => {
  it('splits the power as it goes: sun first to the house, then the battery, then the grid', () => {
    // As the Energie Dashboard showed it at 15:31: sun 50 W, grid 580 W,
    // house 619 W, the battery charging 10 W (from the sun on the battery).
    expect(
      energyFlows({ pvAcW: 50, pvDcW: 10, p1W: 580, batteryW: 11, houseW: 619 })
    ).toEqual([
      { from: 'sun', to: 'house', w: 50 },
      { from: 'grid', to: 'house', w: 569 },
      { from: 'grid', to: 'battery', w: 11 },
      { from: 'sunDc', to: 'battery', w: 10 },
    ]);
    // A sunny noon: the roof covers the house, charges, and exports.
    expect(
      energyFlows({
        pvAcW: 2000,
        pvDcW: 0,
        p1W: -900,
        batteryW: 700,
        houseW: 400,
      })
    ).toEqual([
      { from: 'sun', to: 'house', w: 400 },
      { from: 'sun', to: 'battery', w: 700 },
      { from: 'sun', to: 'grid', w: 900 },
    ]);
    // The evening: the battery gives the house what it needs.
    expect(
      energyFlows({
        pvAcW: 0,
        pvDcW: null,
        p1W: 20,
        batteryW: -580,
        houseW: 600,
      })
    ).toEqual([
      { from: 'battery', to: 'house', w: 580 },
      { from: 'grid', to: 'house', w: 20 },
    ]);
    // Without a house reading it is worked out from the meters.
    expect(
      energyFlows({
        pvAcW: 100,
        pvDcW: null,
        p1W: 300,
        batteryW: 0,
        houseW: null,
      })
    ).toEqual([
      { from: 'sun', to: 'house', w: 100 },
      { from: 'grid', to: 'house', w: 300 },
    ]);
  });

  it('energy now: the sun of roof and battery, the socket as the battery', () => {
    const w = energyWidget(
      input({
        now: {
          at: NOW,
          socPct: 30,
          batteryW: 12,
          p1W: 577,
          socketW: 10,
          pvAcW: 50,
          pvDcW: 15,
          houseW: 617,
        },
      })
    );
    expect(w).toMatchObject({
      sunW: 65,
      sunAcW: 50,
      sunDcW: 15,
      gridW: 577,
      houseW: 617,
      batteryW: 10,
      socPct: 30,
    });
    expect(w.flows.map(f => `${f.from}>${f.to}`)).toEqual([
      'sun>house',
      'grid>house',
      // 0.4.9: the socket's 10 W is the battery's own use, not charging.
      'grid>own',
      'sunDc>battery',
    ]);
    expect(w.batteryOwnW).toBe(10);
    expect(energyWidget(input()).flows).toEqual([]);
    expect(
      batteryWidget(
        input({
          now: {
            at: NOW,
            socPct: 30,
            batteryW: 0,
            p1W: 0,
            socketW: 0,
            pvAcW: 50,
            pvDcW: 15,
            houseW: 50,
          },
        })
      ).solarW
    ).toBe(65);
  });

  it('0.4.9: the house split into its biggest plugs and the rest', () => {
    const f = energyFlows({
      pvAcW: 0,
      pvDcW: 0,
      p1W: 600,
      batteryW: 0,
      houseW: 600,
      plugs: [
        { name: 'Servers', w: 184 },
        { name: 'TV', w: 145 },
        { name: 'Dining area', w: 5 },
      ],
    });
    expect(f).toEqual([
      { from: 'grid', to: 'house:Servers', w: 184 },
      { from: 'grid', to: 'house:TV', w: 145 },
      { from: 'grid', to: 'house', w: 271 },
    ]);
    expect(
      batteryText({
        at: 0,
        socPct: 30,
        batteryW: 12,
        p1W: 0,
        socketW: 37,
        pvAcW: 0,
        pvDcW: 12,
        houseW: 0,
      })
    ).toBe('eigen verbruik');
    // 0.4.11: battery now shows the socket's 37 W, not 12 W.
    const idle = batteryWidget(
      input({
        now: {
          at: NOW,
          socPct: 30,
          batteryW: 0,
          p1W: 0,
          socketW: 37,
          pvAcW: 0,
          pvDcW: 0,
          houseW: 400,
        },
      })
    );
    expect(idle.batteryW).toBe(37);
    expect(idle.batteryText).toBe('eigen verbruik');
    expect(
      batteryText({
        at: 0,
        socPct: 30,
        batteryW: 1500,
        p1W: 0,
        socketW: 1560,
        pvAcW: 0,
        pvDcW: 0,
        houseW: 0,
      })
    ).toBe('laadt');
  });
});

describe('0.4.14: widget Sluipverbruik', () => {
  it('the number, the nights and the biggest plugs, then the rest', () => {
    const w = baseWidget({
      days: 3,
      baseW: 177,
      baseKwhYear: 1551,
      baseEurYear: 610,
      priceAvg: 0.393,
      baseDate: '2026-12-11',
      basePlugs: [
        { name: 'Servers', w: 65.9 },
        { name: 'Modem', w: 22.3 },
        { name: 'PC', w: 12.8 },
        { name: 'TV', w: 8.8 },
        { name: 'Slaapkamer', w: 7.1 },
      ],
      // 0.6.0: was 57, which did not fit the plugs above (177 − 116,9 =
      // 60); the widget now takes this number (plus the plug it does not
      // show apart: 60 + 7,1 = 67) instead of working out its own.
      baseRestW: 60,
      perDay: [
        { date: '2026-12-10', baseW: 140 },
        { date: '2026-12-11', baseW: null },
        { date: '2026-12-12', baseW: 256 },
      ],
      yesterday: null,
      week: null,
    });
    expect(w.nights).toEqual([
      { day: 'do 10-12', w: 140 },
      { day: 'za 12-12', w: 256 },
    ]);
    expect(w.parts).toEqual([
      { name: 'Servers', w: 66 },
      { name: 'Modem', w: 22 },
      { name: 'PC', w: 13 },
      { name: 'TV', w: 9 },
      { name: 'de rest', w: 67, rest: true },
    ]);
    // 0.6.0: the rest is the number of tab Apparaten (`baseRestW`, 29 W),
    // not the total minus the rounded plugs (139 − 108 = 31 W).
    const same = baseWidget({
      days: 1,
      baseW: 139,
      baseKwhYear: null,
      baseEurYear: null,
      priceAvg: null,
      baseDate: '2026-12-19',
      basePlugs: [
        { name: 'A', w: 66.4 },
        { name: 'B', w: 22.4 },
        { name: 'C', w: 12.4 },
        { name: 'D', w: 8.4 },
      ],
      baseRestW: baseRest(138.6, [
        { w: 66.4 },
        { w: 22.4 },
        { w: 12.4 },
        { w: 8.4 },
      ]),
      perDay: [],
      yesterday: null,
      week: null,
    });
    expect(same.parts[4]).toEqual({ name: 'de rest', w: 29, rest: true });
    // 0.4.29: a lamp without a meter says that it is estimated.
    const lamp = baseWidget({
      days: 1,
      baseW: 30,
      baseKwhYear: null,
      baseEurYear: null,
      priceAvg: null,
      baseDate: null,
      basePlugs: [{ name: 'Hal', w: 6, est: true }],
      baseRestW: 24,
      perDay: [],
      yesterday: null,
      week: null,
    });
    expect(lamp.parts[0]).toEqual({ name: 'Hal (geschat)', w: 6 });
    expect(baseWidget(null)).toMatchObject({
      baseW: null,
      nights: [],
      parts: [],
    });
  });
});

describe('0.4.15: today in the energy widgets', () => {
  it('passes the shares and the flows of today, or nothing', () => {
    const st = status();
    st.today = {
      quarters: 80,
      sunKwh: 1.6,
      sunAcKwh: 1.1,
      sunDcKwh: 0.5,
      importKwh: 8.2,
      exportKwh: 0,
      houseKwh: 9.4,
      batteryInKwh: 2.4,
      batteryOutKwh: 1.9,
      sunToBatteryKwh: 0,
      flows: [{ from: 'grid', to: 'house', w: 6500 }],
      selfPct: 31,
      sunUsedPct: 100,
      salderingEur: null,
    };
    const w = energyWidget(input({ status: st }));
    expect(w.today).toEqual({
      selfPct: 31,
      sunUsedPct: 100,
      sunKwh: 1.6,
      houseKwh: 9.4,
      importKwh: 8.2,
      exportKwh: 0,
    });
    expect(w.todayFlows).toEqual([{ from: 'grid', to: 'house', w: 6500 }]);
    const none = energyWidget(input());
    expect(none.today).toBeNull();
    expect(none.todayFlows).toEqual([]);
    // 0.7.0: the day before, kept because no plan run got through since.
    for (const [dayS, there] of [
      [MIDNIGHT / 1000, true],
      [MIDNIGHT / 1000 - 86_400, false],
    ] as const) {
      const old = energyWidget(
        input({ status: { ...st, today: { ...st.today, dayS } } })
      );
      expect(old.today !== null).toBe(there);
      expect(old.todayFlows.length > 0).toBe(there);
      expect(old.todayMix !== null).toBe(there);
    }
  });
});

describe('0.4.27: the same widgets in English', () => {
  const en = (over: Partial<WidgetInput> = {}): WidgetInput =>
    input({ lang: 'en', ...over });
  const now = {
    at: NOW,
    socPct: 41,
    batteryW: -380,
    p1W: 12,
    socketW: -380,
    pvAcW: 0,
    pvDcW: 0,
    houseW: 392,
  };

  it('the language asked for, else that of the Homey', () => {
    expect(widgetLang('en', 'nl')).toBe('en');
    expect(widgetLang('nl', 'en')).toBe('nl');
    expect(widgetLang(undefined, 'nl')).toBe('nl');
    expect(widgetLang('de', 'nl')).toBe('nl');
    expect(widgetLang(undefined, 'de')).toBe('en');
  });

  it('days and actions', () => {
    expect(shortDay('2026-12-12', 'en')).toBe('Sat 12-12');
    expect(shortDay('2026-12-13', 'en')).toBe('Sun 13-12');
    expect(actWords('G1800', 50, 30, 'en')).toBe(
      'charging from the grid (1,800 W)'
    );
    expect(actWords('D800', 50, null, 'en')).toBe('discharging (800 W)');
    expect(actWords('SELF', 50, 30, 'en')).toBe('self-consumption');
    expect(actWords('HOLD', 60, 30, 'en')).toBe('hold');
    expect(actWords('HOLD', 30, 30, 'en')).toBe(
      'keeping the backup reserve (30 %)'
    );
  });

  it('battery now: the same numbers, the words in English', () => {
    const w = batteryWidget(en({ now }));
    expect(w).toMatchObject({
      batteryText: 'delivering',
      modeText: 'Shadow · the app plans, does not steer',
      action: { code: 's', text: 'self-consumption', until: '23:00' },
      next: {
        code: 'c',
        text: 'charging from the grid (1,800 W)',
        from: '23:00',
      },
    });
    const dutch = batteryWidget(input({ now }));
    // 0.5.4: the line = / ≠ in words too; the sign the same.
    expect({
      ...w,
      batteryText: 0,
      modeText: 0,
      action: 0,
      next: 0,
      match: w.match?.same,
    }).toEqual({
      ...dutch,
      batteryText: 0,
      modeText: 0,
      action: 0,
      next: 0,
      match: dutch.match?.same,
    });
    const text = (socketW: number, batteryW: number): string =>
      batteryText({ ...now, socketW, batteryW }, 'en');
    expect([text(0, 0), text(37, 0), text(1560, 1500)]).toEqual([
      'idle',
      'own use',
      'charging',
    ]);
  });

  it('what the app does: live, off, and in the energy widgets', () => {
    const mode = (m: string, live?: object): string =>
      energyWidget(
        en({
          status: status({
            steer: { mode: m, ...(live ? { live } : {}) },
          } as Partial<ShadowStatus>),
        })
      ).modeText;
    expect(mode('live', { active: true })).toBe('Live · the app steers');
    expect(mode('off')).toBe('Off');
    expect(planWidget(en()).modeText).toBe(
      'Shadow · the app plans, does not steer'
    );
    // 0.5.3 (review): Live chosen, but the app does not steer now.
    expect(mode('live', { active: false })).toBe(
      'Live · waiting, not steering now'
    );
    expect(mode('live')).toBe('Live · waiting, not steering now');
    // 0.5.9: Live steered, but the battery is away since a moment.
    expect(mode('live', { active: true, awaySince: 1_797_000_000_000 })).toBe(
      'Live · waiting, not steering now'
    );
  });

  it('0.5.3 (review): steering only while Live really runs', () => {
    const steer = (s: object | null): ShadowStatus | null =>
      s === null ? null : ({ steer: s } as unknown as ShadowStatus);
    expect(steeringNow(null)).toBe(false);
    expect(steeringNow(steer({ mode: 'shadow' }))).toBe(false);
    expect(steeringNow(steer({ mode: 'shadow', live: { active: true } }))).toBe(
      false
    );
    expect(steeringNow(steer({ mode: 'live' }))).toBe(false);
    expect(
      steeringNow(
        steer({
          mode: 'live',
          live: {
            active: false,
            interlock: { ok: false, reasons: ['de accu is niet verbonden'] },
          },
        })
      )
    ).toBe(false);
    expect(steeringNow(steer({ mode: 'live', live: { active: true } }))).toBe(
      true
    );
    // 0.6.9: the last run made no plan: the battery regulates itself.
    for (const none of [{ lastError: 'x' }, { last: { safe: 'horizon' } }]) {
      expect(
        steeringNow({
          ...steer({ mode: 'live', live: { active: true } })!,
          ...none,
        } as unknown as ShadowStatus)
      ).toBe(false);
    }
    // 0.5.9: the battery went away under a Live that steered.
    expect(
      steeringNow(
        steer({
          mode: 'live',
          live: { active: true, awaySince: 1_797_000_000_000 },
        })
      )
    ).toBe(false);
    const w = (live: object): BatteryWidget =>
      batteryWidget(
        input({
          status: status({
            steer: { mode: 'live', live },
          } as Partial<ShadowStatus>),
        })
      );
    expect(w({ active: true })).toMatchObject({
      mode: 'live',
      steering: true,
      modeText: 'Live · de app stuurt',
    });
    expect(w({ active: false })).toMatchObject({
      mode: 'live',
      steering: false,
      modeText: 'Live · wacht, stuurt nu niet',
    });
    expect(batteryWidget(input()).steering).toBe(false);
  });

  it('the days of the plan, the prices and the cost', () => {
    expect(planWidget(en()).days.map(d => d.label)).toEqual([
      'today Sat 12-12',
      'tomorrow Sun 13-12',
    ]);
    expect(pricesWidget(en()).days[0]!.label).toBe('today Sat 12-12');
    const day = {
      date: '2026-12-11',
      quarters: 96,
      planned: 96,
      houseKwh: 10,
      measured: null,
      app: { net: 3.6 },
      self: { net: 3.7 },
      none: { cost: 3.5 },
    };
    expect(costWidget(en({ evaluation: [day] })).days[0]!.label).toBe(
      'Fri 11-12'
    );
  });

  it('big consumers and stand-by', () => {
    const v: ApplianceView = {
      id: 'dw',
      name: 'Vaatwasser',
      role: 'shift',
      parent: null,
      className: 'dishwasher',
      learn: null,
      advice: {
        startQ: 8,
        cost: 0.39,
        nowCost: 0.78,
        saving: 0.39,
        worstCost: 0.82,
        goodNow: false,
        startMs: Q0 + 8 * 900_000,
        endMs: Q0 + 14 * 900_000,
        pricesEndMs: Q0 + 12 * 900_000,
      },
      hours: null,
    };
    const list = appliancesWidget([v], AMS, NOW, 'en').list;
    expect(list[0]).toMatchObject({ start: 'this evening 23:00', note: null });
    v.advice!.goodNow = true;
    v.advice!.nowCost = 0.394;
    expect(appliancesWidget([v], AMS, NOW, 'en').list[0]!.note).toMatch(
      /^It will not get cheaper for the rest of today;/
    );
    // 0.4.28: a little cheaper later: not "will not get cheaper".
    v.advice!.nowCost = 0.41;
    expect(appliancesWidget([v], AMS, NOW, 'en').list[0]!.note).toMatch(
      /^Waiting saves at most € 0\.02 per run today;/
    );
    const b = baseWidget(
      {
        days: 1,
        baseW: 100,
        baseKwhYear: 876,
        baseEurYear: 300,
        priceAvg: 0.34,
        baseDate: '2026-12-12',
        basePlugs: [{ name: 'Server', w: 60 }],
        baseRestW: 40,
        perDay: [{ date: '2026-12-12', baseW: 100 }],
        yesterday: null,
        week: null,
      },
      undefined,
      'en'
    );
    expect(b.nights).toEqual([{ day: 'Sat 12-12', w: 100 }]);
    expect(b.parts).toEqual([
      { name: 'Server', w: 60 },
      { name: 'the rest', w: 40, rest: true },
    ]);
  });
});
