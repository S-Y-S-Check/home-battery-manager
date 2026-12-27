import { describe, expect, it } from 'vitest';
import { chargeCapsW } from './cell-map';
import {
  cellLimits,
  DEFAULT_THERMAL,
  expectedSensor,
  mapBattery,
  type ColdManual,
} from './cold';
import {
  cellCaps,
  coldNowInput,
  coldSeen,
  coldText,
  firstHours,
  planKw,
  planWithCold,
  socPath,
  tooFast,
  warmUp,
  type ColdRun,
  type ColdStart,
} from './cold-plan';
import { plannerConfig, readPlanSettings } from './plan-settings';
import {
  localTime,
  planB,
  type PlannerInput,
  type PlanResult,
} from './planner';

const AMS = 'Europe/Amsterdam';
const CONFIG = plannerConfig(readPlanSettings(undefined).values);
const M = { coldC: 10, coldW: 1600, chargeW: 2400 };
const N = 112;
// Saturday 12-12-2026 20:00 local, as the plan of that evening.
const NOW = Date.parse('2026-12-12T19:00:01Z');

/** Cheap from 04:00 to 06:30, dear from 17:00 to 21:00. */
function input(over: Partial<PlannerInput> = {}): PlannerInput {
  const prices = Array.from({ length: N }, (_, i) => {
    const q = (80 + i) % 96;
    return q >= 16 && q < 26 ? 0.2 : q >= 68 && q < 84 ? 0.45 : 0.3;
  });
  return {
    nowMs: NOW,
    prices,
    roofW: prices.map(() => 0),
    dcW: prices.map(() => 0),
    profile: {
      werkdag: Array<number>(96).fill(380),
      weekend: Array<number>(96).fill(380),
    },
    socPct: 30,
    socAgeMs: 0,
    houseNowW: null,
    devMinSocPct: 10,
    ...over,
  };
}

const start = (sensorC: number, room: number, n = N): ColdStart => ({
  sensorC,
  around: Array<number>(n).fill(room),
  fit: DEFAULT_THERMAL,
  learned: null,
  manual: M,
});

/** [start, W per quarter] of the first block of charging. */
function charging(r: ReturnType<typeof planWithCold>): [string, number[]] {
  const b = r.plan.blocks.find(x => x.a.startsWith('G'))!;
  const kw = planKw(r.plan, CONFIG.battery, 0.25);
  const i = r.plan.rows.findIndex(x => x.a.startsWith('G'));
  return [
    b.startHm,
    kw.slice(i, i + b.n).map(x => Math.round((x * 1000) / 50) * 50),
  ];
}

describe('the plan with the cold per quarter (12-12)', () => {
  it('a shed of 6.4 °C: slow at first, then full power', () => {
    const r = planWithCold(input(), CONFIG, start(9.9, 6.4));
    const [from, w] = charging(r);
    expect(from).toBe('04:00');
    expect(w.slice(0, 2)).toEqual([1600, 1600]);
    expect(w[2]).toBe(2400);
    // 0.5.5: Sunpura's table, 0,2C × 3 packs = 1 440 W at the
    // cells, 1 582 W at the socket (charging 91 %); was the setting 1 600 W.
    expect(coldText(r.plan, r.cold, 2400, AMS)).toBe(
      'accu nu 9,6 °C, bij het begin van het laden (04:00) naar verwachting 9,9 °C: de eerste 30 min laden met hooguit 1.582 W, daarna 2.400 W'
    );
    // 0.6.7: the same line with Homey in English.
    expect(coldText(r.plan, r.cold, 2400, AMS, 'en')).toBe(
      'battery now 9.6 °C, expected 9.9 °C when charging begins (04:00): the first 30 min it charges at 1,582 W at most, after that at 2,400 W'
    );
  });

  it('a few tenths on the sensor in the evening change nothing', () => {
    const plans = [9.9, 10.2, 10.4, 10.8].map(t =>
      charging(planWithCold(input(), CONFIG, start(t, 6.4)))
    );
    for (const p of plans) expect(p).toEqual(plans[0]);
  });

  it('a shed of 2 °C: slow all night, one planner run', () => {
    const r = planWithCold(input(), CONFIG, start(5.9, 2));
    expect(Math.max(...charging(r)[1])).toBe(1600);
    // 0.5.5: the table of 5–10 °C in every quarter, per 10 % of
    // charge (was 1 600 W flat).
    expect(r.plan.rows).toEqual(
      planB(
        {
          ...input(),
          coldCellW: Array<number[]>(N).fill(chargeCapsW(7, 3)),
          coldCellOutW: Array<null>(N).fill(null),
          coldCapW: Array<number>(N).fill(Infinity),
        },
        CONFIG
      ).rows
    );
    expect(coldText(r.plan, r.cold, 2400, AMS)).toMatch(
      /het laden gaat met hooguit 1\.582 W$/
    );
    expect(coldText(r.plan, r.cold, 2400, AMS, 'en')).toMatch(
      /^battery now 5\.6 °C.*: it charges at 1,582 W at most$/
    );
  });

  it('does not wait for quarters that are warm only by charging (13-12)', () => {
    // 04:05, in the cheap hours, the battery still cold: it starts now.
    const i = input();
    const late = input({
      nowMs: NOW + 32 * 900_000 + 300_000,
      prices: i.prices.slice(32),
      roofW: i.roofW.slice(32),
      dcW: i.dcW.slice(32),
    });
    const r = planWithCold(late, CONFIG, start(9.9, 6.2, N - 32));
    expect(r.plan.rows[0]!.a).toBe('G2400');
    expect(coldText(r.plan, r.cold, 2400, AMS)).toMatch(
      /^accu nu 9,6 °C: de eerste 30 min laden met hooguit 1\.582 W, daarna/
    );
  });

  it('warm enough all along: the plan without caps, no line', () => {
    const r = planWithCold(input(), CONFIG, start(13, 10));
    expect(r.cold).toBeNull();
    expect(r.plan.rows).toEqual(planB(input(), CONFIG).rows);
    expect(coldText(r.plan, r.cold, 2400, AMS)).toBeUndefined();
  });

  it('the circuit in the fuse box: the lowest cap wins', () => {
    const group = Array.from({ length: N }, (_, i) =>
      i === 33 ? 1150 : Infinity
    );
    const r = planWithCold(
      input({ chargeCapW: group }),
      CONFIG,
      start(9.9, 6.4)
    );
    const kw = planKw(r.plan, CONFIG.battery, 0.25);
    expect(kw[33]).toBeLessThan(1.16);
    expect(r.cold!.caps[33]).toBe(1582); // 0.5.5: the table, was 1 600
  });

  it('the weekly schedule keeps its quarters', () => {
    const constraints = Array.from({ length: N }, (_, i) =>
      i === 32 ? ({ kind: 'strategy', strategy: 'hold' } as const) : null
    );
    const r = planWithCold(
      { ...input(), constraints },
      CONFIG,
      start(9.9, 6.4)
    );
    expect(r.plan.rows[32]!.a).toBe('HOLD');
  });

  it('an unsafe input stays unsafe', () => {
    const r = planWithCold(input({ socPct: null }), CONFIG, start(5, 2));
    expect(r.plan.safe).toBe(true);
    expect(coldText(r.plan, r.cold, 2400, AMS)).toBeUndefined();
  });

  it('cold now but no charging planned: only what is possible now', () => {
    const flat = input({ prices: Array<number>(N).fill(0.3) });
    const r = planWithCold(flat, CONFIG, start(6, 2));
    expect(r.plan.rows.some(x => x.a.startsWith('G'))).toBe(false);
    expect(coldText(r.plan, r.cold, 2400, AMS)).toBe(
      'accu nu 5,7 °C: laden kan zo hooguit met 1.582 W' // 0.5.5: the table
    );
    expect(coldText(r.plan, r.cold, 2400, AMS, 'en')).toBe(
      'battery now 5.7 °C: like this it can charge at 1,582 W at most'
    );
  });
});

describe('0.5.5: Sunpura’s table in the plan', () => {
  const ALL: ColdManual = {
    ...M,
    capKwh: 7.2,
    etaC: 0.91,
    etaD: 0.91,
    dischargeW: 800,
  };

  it('owner, 16-12: ± 7 °C in the cells, ± 1,580 W', () => {
    // A shed of 3 °C keeps the cells at ± 7 °C while charging slowly.
    const r = planWithCold(input({ socPct: 40 }), CONFIG, start(7.3, 3));
    const [, w] = charging(r);
    const kw = planKw(r.plan, CONFIG.battery, 0.25);
    const i = r.plan.rows.findIndex(x => x.a.startsWith('G'));
    expect(Math.abs(kw[i]! * 1000 - 1580) / 1580).toBeLessThan(0.01);
    expect(Math.max(...w)).toBe(1600); // 1 582 W, by 50 W
  });

  it('nearly empty in the cold: faster at first, at its own charge', () => {
    const r = planWithCold(input({ socPct: 10 }), CONFIG, start(5.9, 2));
    const kw = planKw(r.plan, CONFIG.battery, 0.25);
    const path = socPath(r.plan);
    const i = r.plan.rows.findIndex(x => x.a.startsWith('G'));
    expect(path[i]).toBe(10);
    // Below 20 %: 0,5C, more than the inverter gives.
    expect(kw[i]! * 1000).toBeGreaterThan(2300);
    expect(r.cold!.caps[i]).toBe(Infinity);
    // From 30 %: 0,2C.
    const k = path.findIndex((s, j) => j > i && s >= 30);
    expect(Math.round(kw[k]! * 1000)).toBe(1582);
    expect(r.cold!.caps[k]).toBe(1582);
  });

  it('the coldest of the next 24 hours, with the charge then', () => {
    const r = planWithCold(input(), CONFIG, start(9.9, 2));
    const seen = coldSeen(r.plan, r.sensor, 9.6, 30, NOW, AMS);
    expect(seen.cellC).toBe(9.6);
    expect(seen.socPct).toBe(30);
    const low = seen.low!;
    const cells = r.sensor.slice(0, 96).map(x => x - 0.3);
    expect(low.cellC).toBeCloseTo(Math.min(...cells), 1);
    expect(low.i).toBeGreaterThan(0);
    expect(low.hm).toBe(localTime(r.plan.rows[low.i]!.t, AMS).hm);
    expect(low.socPct).toBe(Math.round(socPath(r.plan)[low.i]!));
    // No path: only now.
    expect(coldSeen(r.plan, null, 9.6, 30, NOW, AMS).low).toBeNull();
  });

  it('a warm night: the plan without the table, the path still known', () => {
    const r = planWithCold(input(), CONFIG, start(16, 14));
    expect(r.cold).toBeNull();
    expect(r.sensor).toHaveLength(N);
    expect(r.plan.rows).toEqual(planB(input(), CONFIG).rows);
  });

  it('without a temperature per quarter: the table at that of now', () => {
    expect(coldNowInput(null, ALL, N)).toEqual({});
    expect(coldNowInput(16, ALL, N)).toEqual({});
    const now = coldNowInput(7, ALL, N);
    expect(now.coldCellOutW).toBeUndefined(); // 3 packs
    // The planner asks at the edge of each 10 %.
    expect(now.chargeCeilingW!(0.1)).toBe(3956);
    expect(now.chargeCeilingW!(0.2)).toBe(2374);
    expect(now.chargeCeilingW!(0.5)).toBe(1582);
    expect(now.chargeCeilingW!(1)).toBe(1582);
    // An own lower limit counts too.
    expect(
      coldNowInput(7, { ...ALL, coldW: 1200 }, N).chargeCeilingW!(0.1)
    ).toBe(1200);
    // One pack below 0 °C at 1 200 W: discharging held back.
    const one = coldNowInput(-2, { ...ALL, capKwh: 2.4, dischargeW: 1200 }, 3);
    expect(one.coldCellOutW).toEqual([
      Array(10).fill(1200),
      Array(10).fill(1200),
      Array(10).fill(1200),
    ]);
  });
});

describe('0.5.5 (review): warmth the plan does not make itself', () => {
  const b = CONFIG.battery;
  const firstH = firstHours(NOW);
  const bat = {
    ...mapBattery({ ...M, capKwh: b.capKwh }),
    etaC: b.etaC,
    etaD: b.etaD,
    dischargeW: b.pDisKw * 1000,
  };

  it('deep frost: slow charging all night stays within the table', () => {
    // −8 °C on the sensor in a shed of −14 °C, nearly empty: the table
    // gives 0,03–0,05C (216–360 W at the cells), below 0,3 kW at the
    // socket. Before, the second plan counted on the warmth of that slow
    // charging, then left it out: 720 W where 216 W was possible.
    const inp = input({ socPct: 10, devMinSocPct: 5 });
    const st = start(-8, -14);
    const r = planWithCold(inp, CONFIG, st);
    const kw = planKw(r.plan, b, firstH);
    expect(kw.some(x => x > 0 && x < 0.3)).toBe(true);
    const sensor = expectedSensor(st.sensorC, st.around, kw, st.fit, firstH);
    const lim = cellLimits(sensor, [], inp.dcW, M, bat, 0);
    expect(tooFast(r.plan, b.capKwh, firstH, i => lim.chg[i] ?? null)).toEqual(
      []
    );
  });

  it('slow charging that warms the battery is fixed as warm-up', () => {
    const plan = {
      inp: { soc: 20 },
      rows: [{ x: 1800 }, { x: 1800 }, { x: 1800 }, { x: 0 }],
    } as unknown as PlanResult;
    const run = (caps: number[]): ColdRun => ({
      sensor: [],
      caps,
      kw: [0.24, 0.24, 0.24, 0],
    });
    const fixed = warmUp(
      plan,
      run([237, 237, 237, Infinity]),
      run([237, 237, 791, Infinity])
    );
    // Held back by the cold: asked at full power, as after it.
    expect([...fixed]).toEqual([
      [0, { kind: 'charge', w: 2400 }],
      [1, { kind: 'charge', w: 2400 }],
    ]);
  });

  it('tooFast: the least time per 10 % of charge against the quarter', () => {
    const plan = (from: number, ...soc: number[]): PlanResult =>
      ({
        inp: { soc: from },
        rows: soc.map(s => ({ soc: s })),
      }) as unknown as PlanResult;
    // 25 → 27,5 % of 7,2 kWh in a quarter: 720 W at the cells.
    const p = plan(25, 27.5);
    expect(tooFast(p, 7.2, 0.25, () => Array(10).fill(720))).toEqual([]);
    expect(tooFast(p, 7.2, 0.25, () => Array(10).fill(216))).toEqual([0]);
    expect(tooFast(p, 7.2, 0.25, () => null)).toEqual([]);
    // Across 30 %: fast below it, slow above it.
    const caps = [0, 0, 2000, 100, 0, 0, 0, 0, 0, 0];
    expect(tooFast(plan(28, 29.5), 7.2, 0.25, () => caps)).toEqual([]);
    expect(tooFast(plan(28, 32), 7.2, 0.25, () => caps)).toEqual([0]);
    // Not charging (or discharging): nothing to check, also at 0 W.
    expect(tooFast(plan(30, 30, 25), 7.2, 0.25, () => caps)).toEqual([]);
    // The current quarter counts with what is left of it.
    expect(tooFast(p, 7.2, 0.1, () => Array(10).fill(720))).toEqual([0]);
  });

  it('cellCaps: the table and the own lower limit, with the sun back in', () => {
    const lim = cellLimits(
      [5.3, 5.3],
      [],
      [0, 400],
      { ...M, coldW: 1000 },
      bat,
      0.5
    );
    // Band of 5–10 °C (cells 5 °C), 0,2C × 3 packs = 1 440 W from 30 %.
    expect(cellCaps(lim, 0, 0, 0.91)![5]).toBe(910); // own 1 000 W × 91 %
    // The own limit less the sun (400 × 0,5), and that sun put back.
    expect(lim.own[1]).toBe(800);
    expect(cellCaps(lim, 1, 182, 0.91)![5]).toBeCloseTo(910, 6);
    expect(cellCaps(lim, 1, 182, 0.91)![0]).toBeCloseTo(910, 6);
    expect(
      cellCaps(cellLimits([16], [], [0], M, bat, 0), 0, 0, 0.91)
    ).toBeNull();
  });
});
