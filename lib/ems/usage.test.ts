import { describe, expect, it, vi } from 'vitest';
import type { Aggregate, ContextRow, Storage } from '../db/types';
import type { ApplianceDevice } from './appliances';
import type { DayLoad, GapCause } from './learner';
import { ACTUAL_LOG_KEY, PRICE_SOURCE } from './price-log';
import {
  baseRest,
  keptPrices,
  keptSpots,
  mainGap,
  quietQuarters,
  usageFrom,
  usageView,
  type UsageDayInput,
} from './usage';

describe('kept prices and market prices (0.4.22)', () => {
  it('reads both per date, the newest row with them wins', () => {
    const row = (ts: number, v: unknown): ContextRow => ({
      ts,
      source: PRICE_SOURCE,
      key: ACTUAL_LOG_KEY,
      value: JSON.stringify(v),
    });
    const ctx: ContextRow[] = [
      // Kept by 0.4.21: import prices only.
      row(100, { date: '2026-12-14', at: 0, prices: [0.3, 0.31] }),
      // Kept again by 0.4.22 after its start: with the market prices.
      row(200, {
        date: '2026-12-14',
        at: 0,
        prices: [0.3, 0.31],
        spots: [0.08, 0.09],
      }),
      row(300, { date: '2026-12-15', at: 0, prices: [0.4] }),
      { ts: 400, source: PRICE_SOURCE, key: ACTUAL_LOG_KEY, value: '{' },
    ];
    const s = { readContextFor: () => ctx } as unknown as Storage;
    expect(keptPrices(s, 0, 1)).toEqual(
      new Map([
        ['2026-12-14', [0.3, 0.31]],
        ['2026-12-15', [0.4]],
      ])
    );
    expect(keptSpots(s, 0, 1)).toEqual(new Map([['2026-12-14', [0.08, 0.09]]]));
  });
});

const AMS = 'Europe/Amsterdam';

/** A day like 11-12: a quiet night of ± 177 W, busy evening. */
function house(night: number): Array<number | null> {
  return Array.from({ length: 96 }, (_, k) =>
    k < 24 ? night + (k % 6) * 4 : k >= 68 && k < 80 ? 900 : 450
  );
}
const flat = (w: number): number[] => Array<number>(96).fill(w);

function day(
  date: string,
  night: number,
  servers: number,
  prices: number | null = 0.35
): UsageDayInput {
  return {
    date,
    house: house(night),
    plugs: [
      { id: 's', name: 'Servers', w: flat(servers) },
      { id: 'm', name: 'Modem', w: flat(22) },
      {
        id: 'k',
        name: 'Kitchen',
        w: Array.from({ length: 96 }, (_, k) => (k >= 70 && k < 74 ? 1200 : 0)),
      },
    ],
    prices: prices === null ? null : Array<number>(96).fill(prices),
  };
}

describe('usage: sluipverbruik and use per plug (0.4.14)', () => {
  it('takes the 4 quietest night quarters, and only with enough night', () => {
    const h = house(177);
    expect(quietQuarters(h)).toEqual([0, 6, 12, 18]);
    const sparse = h.map((v, k) => (k < 20 ? null : v));
    expect(quietQuarters(sparse)).toBeNull();
  });

  it('a week of days: median, per year, the plugs at the quiet moments', () => {
    const v = usageFrom([
      day('2026-12-06', 230, 148),
      day('2026-12-07', 140, 66),
      day('2026-12-08', 150, 66),
      day('2026-12-09', 145, 66),
      day('2026-12-10', 140, 66),
      day('2026-12-11', 177, 66),
      day('2026-12-12', 256, 148),
    ]);
    expect(v.days).toBe(7);
    expect(v.baseW).toBe(150);
    expect(v.baseKwhYear).toBe(1314);
    expect(v.priceAvg).toBe(0.35);
    expect(v.baseEurYear).toBe(460);
    expect(v.perDay.map(d => d.baseW)).toEqual([
      230, 140, 150, 145, 140, 177, 256,
    ]);
    // The middle night (08-12, 150 W) and what was on then: the parts
    // add up to the number (66 + 22 + 62).
    expect(v.baseDate).toBe('2026-12-08');
    expect(v.basePlugs).toEqual([
      { name: 'Servers', w: 66 },
      { name: 'Modem', w: 22 },
    ]);
    expect(v.baseRestW).toBe(62);
    // 0.4.15: every night keeps its own split (tap a night on the page).
    expect(v.perDay[6]).toEqual({
      date: '2026-12-12',
      baseW: 256,
      plugs: [
        { name: 'Servers', w: 148 },
        { name: 'Modem', w: 22 },
      ],
      restW: 86,
    });
    // Use on the last day (12-12): Servers at 148 W all day = 3,55 kWh.
    expect(v.yesterday).toMatchObject({
      days: 1,
      plugs: [
        { name: 'Servers', kwh: 3.55, eur: 1.24 },
        { name: 'Kitchen', kwh: 1.2, eur: 0.42 },
        { name: 'Modem', kwh: 0.53, eur: 0.18 },
      ],
    });
    expect(v.yesterday!.houseKwh).toBeGreaterThan(v.yesterday!.restKwh);
    expect(v.week!.days).toBe(7);
    expect(v.week!.plugs[0]!.name).toBe('Servers');
    expect(v.week!.restPct).toBeGreaterThan(0);
    // 0.4.28: the days it is about, and none left out.
    expect(v.week).toMatchObject({
      from: '2026-12-06',
      to: '2026-12-12',
      missing: [],
    });
    // 0.4.28: the rest in euros; the card adds up to the total.
    for (const p of [v.yesterday!, v.week!]) {
      const plugs = p.plugs.reduce((s, x) => s + x.eur!, 0);
      expect(p.restEur).toBeGreaterThan(0);
      expect(plugs + p.restEur!).toBeCloseTo(p.eur!, 6);
    }
  });

  it('without prices: kWh and W, no euros; no days: nothing', () => {
    const v = usageFrom([day('2026-12-11', 177, 66, null)]);
    expect(v.baseW).toBe(177);
    expect(v.baseEurYear).toBeNull();
    expect(v.yesterday!.eur).toBeNull();
    expect(v.yesterday!.plugs[0]!.eur).toBeNull();
    expect(v.yesterday!.restEur).toBeNull();
    const none = usageFrom([]);
    expect(none).toMatchObject({
      days: 0,
      baseW: null,
      yesterday: null,
      week: null,
    });
  });

  it('reads one day at a time, the kept prices, and skips hidden plugs', () => {
    const start = Date.parse('2026-12-10T23:00:00Z') / 1000;
    const rows: Aggregate[] = [];
    for (let k = 0; k < 96; k++) {
      rows.push(agg(1, start + k * 900, 66));
      rows.push(agg(2, start + k * 900, 5));
    }
    const asked: number[][] = [];
    const ctx: ContextRow[] = [
      {
        ts: start - 30000,
        source: PRICE_SOURCE,
        key: ACTUAL_LOG_KEY,
        value: JSON.stringify({
          date: '2026-12-11',
          at: 0,
          prices: Array<number>(96).fill(0.3),
        }),
      },
      {
        ts: start - 20000,
        source: PRICE_SOURCE,
        key: ACTUAL_LOG_KEY,
        value: '{',
      },
    ];
    const s = {
      readAggregatesFor: (
        _l: string,
        ids: readonly number[],
        from: number,
        to: number
      ) => {
        asked.push([...ids]);
        return rows.filter(
          r => ids.includes(r.signalId) && r.ts >= from && r.ts < to
        );
      },
      readContextFor: () => ctx,
    } as unknown as Storage;
    const learned: DayLoad[] = [
      {
        date: '2026-11-20',
        wd: 'Fri',
        load: house(200),
        fallbackQuarters: 0,
        badQuarters: 0,
        source: 'insights',
      },
      {
        date: '2026-12-11',
        wd: 'Fri',
        load: house(177),
        fallbackQuarters: 0,
        badQuarters: 0,
        source: 'quarters',
      },
    ];
    const plugs: ApplianceDevice[] = [
      dev('s', 'Servers', 1, null),
      dev('z', 'Lamp 1', 2, 's'),
      dev('o', 'Oud', 3, null, 'off'),
    ];
    const v = usageView(s, learned, plugs, AMS);
    // 0.6.10: the lamp behind it is read too, and named under it.
    expect(asked).toEqual([[1, 2]]);
    expect(v.days).toBe(1);
    const lamp = (v: number, eur?: number) => [
      {
        name: 'Servers',
        list: [
          { id: 'z', name: 'Lamp 1', v, ...(eur === undefined ? {} : { eur }) },
        ],
      },
    ];
    expect(v.basePlugs).toEqual([{ name: 'Servers', w: 66, behind: lamp(5) }]);
    expect(v.priceAvg).toBe(0.3);
    expect(v.yesterday!.plugs).toEqual([
      {
        id: 's',
        name: 'Servers',
        kwh: 1.58,
        eur: 0.48,
        pct: 15,
        behind: lamp(0.12, 0.04),
      },
    ]);
  });
});

describe('0.4.29: lamps without a meter, estimated', () => {
  const DAY0 = Date.parse('2026-12-10T23:00:00Z') / 1000; // 11-12 local
  const learned: DayLoad[] = [
    {
      date: '2026-12-11',
      wd: 'Fri',
      load: flat(200),
      fallbackQuarters: 0,
      badQuarters: 0,
      source: 'quarters',
    },
  ];
  const s = {
    readAggregatesFor: (_l: string, ids: readonly number[], from: number) =>
      Array.from({ length: 96 }, (_, k) => from + k * 900).flatMap(ts =>
        ids.map(id =>
          // The plug 150 W, in the evening 190; the lamps 6 and 30 W.
          agg(
            id,
            ts,
            id === 1 ? (ts >= DAY0 + 72 * 900 ? 190 : 150) : id === 2 ? 6 : 30
          )
        )
      ),
    readContextFor: () => [],
  } as unknown as Storage;
  const plugs = [dev('s', 'Servers', 1, null)];
  const lamps = [
    { id: 'l', name: 'Hal', signalId: 2 },
    { id: 'm', name: 'Muur', signalId: 3 },
  ];

  it('stand between the plugs, and only take from the rest', () => {
    const v = usageView(s, learned, plugs, AMS, [], null, lamps);
    const day = v.yesterday!;
    expect(day.houseKwh).toBe(4.8);
    // 18 hours at 6 W, 6 hours with 10 W left for 36 W of lamps.
    const hal = (18 * 6 + 6 * 6 * (10 / 36)) / 1000;
    expect(day.plugs).toEqual([
      expect.objectContaining({ id: 's', kwh: 3.84 }),
      expect.objectContaining({ id: 'm', est: true }),
      expect.objectContaining({
        id: 'l',
        est: true,
        kwh: Math.round(hal * 100) / 100,
      }),
    ]);
    expect(day.plugs[0]).not.toHaveProperty('est');
    // Rest: 14 W for 18 hours, nothing in the evening.
    expect(day.restKwh).toBe(0.25);
    expect(v.basePlugs).toEqual([
      { name: 'Servers', w: 150 },
      { name: 'Muur', w: 30, est: true },
      { name: 'Hal', w: 6, est: true },
    ]);
    expect(v.baseRestW).toBe(14);
  });

  it('without a lamp everything is as in 0.4.28', () => {
    const v = usageView(s, learned, plugs, AMS);
    expect(v).toEqual(usageView(s, learned, plugs, AMS, [], null, []));
    expect(v.yesterday!.restKwh).toBe(0.96);
    expect(JSON.stringify(v)).not.toContain('est"');
  });
});

describe('0.4.29: peaks with a name, beside the plugs', () => {
  const DAY0 = Date.parse('2026-12-10T23:00:00Z') / 1000; // 11-12 local
  const load = (w: number): DayLoad[] => [
    {
      date: '2026-12-11',
      wd: 'Fri',
      load: flat(w),
      fallbackQuarters: 0,
      badQuarters: 0,
      source: 'quarters',
    },
  ];
  const at = (h: number): number => DAY0 + h * 3600;
  const s = {
    readAggregatesFor: (_l: string, ids: readonly number[], from: number) =>
      Array.from({ length: 96 }, (_, k) => from + k * 900).flatMap(ts =>
        ids.map(id => agg(id, ts, 150))
      ),
    readContextFor: (sources: readonly string[]) =>
      sources[0] !== 'ems:peaks'
        ? []
        : [
            {
              ts: DAY0,
              source: 'ems:peaks',
              key: 'day',
              value: JSON.stringify({
                v: 1,
                date: '2026-12-11',
                p: [
                  [at(3), 3, 1950, 0.098],
                  [at(18), 3, 1950, 0.098],
                  [at(19), 15, 1000, 0.25],
                ],
              }),
            },
          ],
  } as unknown as Storage;
  const plugs = [dev('s', 'Servers', 1, null)];
  const names = [{ name: 'Waterkoker', w: 1900, minutes: 4 }];
  const view = (w: number, n = names, of = plugs) =>
    usageView(s, load(w), of, AMS, [], null, [], n);

  it('a row of its own, out of the rest; the night does not know it', () => {
    const v = view(200);
    const plain = view(200, []);
    for (const per of [v.yesterday!, v.week!]) {
      expect(per.plugs).toEqual([
        expect.objectContaining({ id: 's', kwh: 3.6 }),
        expect.objectContaining({ name: 'Waterkoker', kwh: 0.2, peak: true }),
      ]);
      expect(per.houseKwh).toBe(4.8);
      expect(per.restKwh).toBe(1.0); // 1,2 − 0,195
    }
    expect(plain.yesterday!.restKwh).toBe(1.2);
    expect(v.perDay).toEqual(plain.perDay);
    expect(v.basePlugs).toEqual(plain.basePlugs);
    expect(v.baseRestW).toBe(plain.baseRestW);
  });

  it('never more than the rest of that day', () => {
    const day = view(155).yesterday!;
    expect(day.plugs[1]).toMatchObject({ name: 'Waterkoker', kwh: 0.12 });
    expect(day.restKwh).toBe(0);
    expect(view(150).yesterday!.plugs).toHaveLength(1);
  });

  it('0.7.2: measured first and recognised since: one row, with the mark', () => {
    const mine = { ...names[0]!, lost: 's', from: at(12), name: 'Servers' };
    const day = view(200, [mine]).yesterday!;
    // 3,6 kWh measured and the peak of 18:00; the one of 03:00 was not it.
    expect(day.plugs).toEqual([
      expect.objectContaining({
        id: 's',
        name: 'Servers',
        kwh: 3.7,
        peak: true,
        lost: at(12),
      }),
    ]);
    expect(day.restKwh).toBe(1.1);
    // The page stores the name of the plug without a space at its end.
    const spaced = view(
      200,
      [mine],
      [dev('s', 'Servers ', 1, null)]
    ).yesterday!;
    expect(spaced.plugs.map(p => [p.id, p.kwh])).toEqual([['s', 3.7]]);
    // The plug is back since: then that is said, not "not measured since".
    const back = { ...mine, until: at(20), plug: 's' };
    expect(view(200, [back]).yesterday!.plugs).toEqual([
      expect.objectContaining({ kwh: 3.7, lost: at(12), back: at(20) }),
    ]);
    // Another name: a row of its own beside the plug.
    const other = view(200, [{ ...mine, name: 'Theepot' }]).yesterday!;
    expect(other.plugs.map(p => [p.id, p.kwh, p.lost])).toEqual([
      ['s', 3.6, undefined],
      ['peak:Theepot', 0.1, at(12)],
    ]);
  });

  it('without a name nothing is read or changed', () => {
    const read = vi.spyOn(s, 'readContextFor');
    const v = view(200, []);
    expect(read.mock.calls.flatMap(c => c[0])).not.toContain('ems:peaks');
    expect(JSON.stringify(v)).not.toContain('peak');
    read.mockRestore();
  });
});

describe('0.4.27: every night of the last week, or why it is missing', () => {
  const no = (
    over: Partial<Record<GapCause, number>> = {}
  ): Record<GapCause, number> => ({
    battery: 0,
    grid: 0,
    solar: 0,
    bad: 0,
    app: 0,
    ...over,
  });
  const own = (
    date: string,
    over: Partial<DayLoad> = {},
    w = 142
  ): DayLoad => ({
    date,
    wd: 'Fri',
    load: house(w),
    fallbackQuarters: 0,
    badQuarters: 0,
    source: 'quarters',
    night: { valid: 24, no: no() },
    unsteady: [],
    ...over,
  });
  const without = (from: number, to: number, w = 218): Array<number | null> =>
    house(w).map((v, k) => (k >= from && k < to ? null : v));
  const empty = {
    readAggregatesFor: () => [],
    readContextFor: () => [],
  } as unknown as Storage;

  it('picks the quietest of the steady quarters, if there are enough', () => {
    const h = house(177);
    // Slot 0 and 6 look quiet because the battery starts charging there.
    expect(quietQuarters(h, [0, 6])).toEqual([12, 18, 1, 7]);
    // Fewer than 8 steady ones: all of them, as before.
    const most = Array.from({ length: 17 }, (_, k) => k);
    expect(quietQuarters(h, most)).toEqual([0, 6, 12, 18]);
    // The night rule itself still counts every quarter with a value.
    expect(quietQuarters(without(11, 24), [])).toBeNull();
  });

  it('13-12: the battery meter silent from 04:30 to 07:45 costs the day, not the night', () => {
    const short = own('2026-12-13', {
      load: without(18, 31),
      night: { valid: 18, no: no({ battery: 6 }) },
    });
    const v = usageView(
      empty,
      [own('2026-12-11'), own('2026-12-12')],
      [],
      AMS,
      [short],
      '2026-12-14'
    );
    expect(v.perDay.map(d => [d.date, d.baseW, d.gap, d.valid])).toEqual([
      ['2026-12-11', 142, undefined, undefined],
      ['2026-12-12', 142, undefined, undefined],
      ['2026-12-13', 219, 'battery', 18],
    ]);
    expect(v.days).toBe(3);
    // Use per device stays on whole days, and says which day it is.
    expect(v.yesterday!.date).toBe('2026-12-12');
    expect(v.week!.days).toBe(2);
    // 0.4.28: and the week which day it leaves out.
    expect(v.week).toMatchObject({
      from: '2026-12-11',
      to: '2026-12-13',
      missing: ['2026-12-13'],
    });
  });

  it('0.4.28: "6 dagen" is 08-12 to 14-12 without 13-12', () => {
    const days = ['08', '09', '10', '11', '12', '14'].map(d =>
      own(`2026-12-${d}`)
    );
    const short = own('2026-12-13', { load: without(18, 31) });
    const v = usageView(empty, days, [], AMS, [short], '2026-12-15');
    expect(v.week).toMatchObject({
      days: 6,
      from: '2026-12-08',
      to: '2026-12-14',
      missing: ['2026-12-13'],
    });
    expect(v.yesterday).toMatchObject({ date: '2026-12-14' });
    expect(v.yesterday!.from).toBeUndefined();
  });

  it('a night with too little is listed with what was missing, and does not count', () => {
    const asked: number[] = [];
    const s = {
      readAggregatesFor: (_l: string, _i: unknown, from: number) => {
        asked.push(from);
        return [];
      },
      readContextFor: () => [],
    } as unknown as Storage;
    const v = usageView(
      s,
      [own('2026-12-12')],
      [dev('s', 'Servers', 1, null)],
      AMS,
      [
        own('2026-12-13', {
          load: without(6, 40),
          night: { valid: 6, no: no({ grid: 15, app: 3 }) },
        }),
      ],
      // Nothing at all was recorded on 14-12.
      '2026-12-15'
    );
    expect(v.perDay).toEqual([
      expect.objectContaining({ date: '2026-12-12', baseW: 142 }),
      { date: '2026-12-13', baseW: null, gap: 'grid', valid: 6 },
      { date: '2026-12-14', baseW: null, gap: 'app', valid: 0 },
    ]);
    expect(v.baseW).toBe(142);
    expect(v.days).toBe(1);
    // Plugs are read for the one night that counts.
    expect(asked).toHaveLength(1);
  });

  it('seven calendar nights: an older night no longer fills a hole', () => {
    const days = [3, 4, 5, 6, 7, 8, 9, 10].map(d =>
      own(`2026-12-${String(d).padStart(2, '0')}`)
    );
    const v = usageView(empty, days, [], AMS, [], '2026-12-12');
    expect(v.perDay.map(d => d.date.slice(8))).toEqual([
      '05',
      '06',
      '07',
      '08',
      '09',
      '10',
      '11',
    ]);
    expect(v.perDay[6]).toMatchObject({ baseW: null, gap: 'app' });
  });

  it('nights before the app was installed are no holes', () => {
    // Installed on 10-12 at 14:00: that night was never there.
    const first = own('2026-12-10', {
      load: without(0, 56),
      night: { valid: 0, no: no({ app: 24 }) },
    });
    const v = usageView(
      empty,
      [own('2026-12-11')],
      [],
      AMS,
      [first],
      '2026-12-12'
    );
    expect(v.perDay.map(d => d.date)).toEqual(['2026-12-11']);
    expect(usageView(empty, [], [], AMS, [first], '2026-12-11')).toMatchObject({
      days: 0,
      baseW: null,
      perDay: [],
    });
  });

  it('an hour without a value is not worth a word; more is', () => {
    const at = (valid: number): string | undefined =>
      usageFrom([
        {
          ...day('2026-12-12', 150, 66),
          night: { valid, no: no({ solar: 24 - valid }) },
        },
      ]).perDay[0]!.gap;
    expect(at(24)).toBeUndefined();
    expect(at(20)).toBeUndefined();
    expect(at(19)).toBe('solar');
    expect(mainGap({ valid: 0, no: no({ battery: 8, app: 16 }) })).toBe('app');
  });
});

function agg(signalId: number, ts: number, mean: number): Aggregate {
  return {
    signalId,
    ts,
    n: 15,
    mean,
    min: mean,
    max: mean,
    first: mean,
    last: mean,
    delta: null,
    rise: null,
  };
}

function dev(
  id: string,
  name: string,
  signalId: number,
  parent: string | null,
  role: ApplianceDevice['role'] = 'fixed'
): ApplianceDevice {
  return { id, name, className: 'socket', signalId, role, parent };
}

// 0.6.0: tab Apparaten said 29 W and the widget 30 W for the same night.
describe('baseRest: what no plug measures, rounded once', () => {
  it('the use minus all plugs, never below zero', () => {
    expect(baseRest(138.6, [{ w: 66.4 }, { w: 22.4 }, { w: 20.8 }])).toBe(29);
    expect(baseRest(150, [{ w: 66 }, { w: 54.6 }])).toBe(29);
    expect(baseRest(40, [{ w: 30 }, { w: 30 }])).toBe(0);
    expect(baseRest(177, [])).toBe(177);
  });

  it('plugs that are not shown apart count with the rest', () => {
    expect(baseRest(29, [], [{ w: 7.6 }, { w: 3.4 }])).toBe(40);
    expect(baseRest(29, [], [])).toBe(29);
  });
});
