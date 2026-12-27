import { describe, expect, it } from 'vitest';
import { bestStart, type ApplianceView } from './appliances';
import { planB, PLAN_B_CONFIG } from './planner';
import {
  chargePlanned,
  chargeSeen,
  groupStart,
  groupStarts,
  groupStartText,
  type GroupStartsInput,
} from './group-start';

const AMS = 'Europe/Amsterdam';
const Q = 900_000;
const LIMIT = 16 * 230;
// The prices the owner paid on 13-12 from 02:00 (€/kWh per quarter).
const PRICES = [
  0.2987, 0.2844, 0.28, 0.2817, 0.2684, 0.2709, 0.268, 0.2617, 0.2634, 0.256,
  0.2552, 0.2554, 0.2603, 0.2594, 0.2627, 0.2646, 0.2605, 0.2605, 0.2679,
  0.2646, 0.2634, 0.2673, 0.2685, 0.272, 0.2891, 0.287, 0.2905, 0.2938, 0.3063,
  0.3123, 0.3099, 0.315,
];
const T0 = Date.parse('2026-12-13T02:00:00+01:00');
const at = (hm: string): number => Date.parse(`2026-12-13T${hm}:00+01:00`);

// His washing machine and dishwasher as the app learned them.
const WASH = {
  shape: [0.294, 0.121, 0.593, 0.211, 0.021, 0.033, 0.029],
  heatW: [1264, 2348, 2348, 2348, 956, 152, 152],
};
const DISH = {
  shape: [0.03, 0.52, 0.337, 0.031, 0.378, 0.604],
  heatW: [2080, 2080, 2080, 1512, 2416, 2416],
};

function view(id: string, name: string, l: typeof WASH): ApplianceView {
  const a = bestStart(l.shape, PRICES)!;
  const startMs = T0 + a.startQ * Q;
  return {
    id,
    name,
    role: 'shift',
    parent: null,
    className: null,
    learn: {
      n: 3,
      kwh: l.shape.reduce((s, x) => s + x, 0),
      quarters: l.shape.length,
      shape: l.shape,
      peakW: Math.max(...l.heatW),
      heatW: l.heatW,
      startHours: Array<number>(24).fill(0),
      perWeek: 2,
      last: null,
    },
    // As at 02:00 with the start still to come.
    advice: {
      ...a,
      goodNow: false,
      startMs,
      endMs: startMs + l.shape.length * Q,
    },
    hours: null,
  };
}

const dw = view('dw', 'Vaatwasser', DISH);
const wm = view('wm', 'Wasmachine', WASH);
const none = PRICES.map(() => 0);
/** The battery charges 2,400 W from 03:00 to 05:30. */
const CHARGE = PRICES.map((_, k) => (k >= 4 && k < 14 ? 2400 : 0));

function starts(over: Partial<GroupStartsInput> = {}) {
  return groupStarts({
    views: [dw, wm],
    plugs: ['dw', 'wm'],
    limitW: LIMIT,
    prices: PRICES,
    quarterMs: T0,
    opt: {},
    chargeW: none,
    seen: false,
    mayAct: true,
    busy: [],
    ...over,
  });
}
const text = (
  m: ReturnType<typeof starts>,
  id: string,
  now = T0
): string | null => groupStartText(m.get(id), 16, now, AMS);

describe('the start advice and the group (0.4.27)', () => {
  it('13-12: both machines best at about the same time: one after the other', () => {
    expect(dw.advice!.startMs).toBe(at('04:00'));
    expect(wm.advice!.startMs).toBe(at('04:15'));
    const m = starts();
    // Only the one for which waiting costs the least is told so.
    expect([...m.keys()]).toEqual(['wm']);
    const g = m.get('wm')!;
    expect(g).toMatchObject({ withName: 'Vaatwasser', chargeW: 0 });
    expect(g.sumW).toBe(2348 + 2416);
    expect(g.alt!.startMs).toBe(at('05:30'));
    expect(g.alt!.extraEur).toBeGreaterThan(0);
    expect(g.alt!.extraEur).toBeLessThanOrEqual(0.02);
    expect(text(m, 'wm')).toBe(
      'Draait Vaatwasser dan ook, dan vragen de twee apparaten samen ± 4,8 kW, meer dan de groep van 16 A kan geven (3,7 kW). Liever niet tegelijk? Start dan vannacht 05:30 (€ 0,01 duurder).'
    );
    expect(text(m, 'dw')).toBeNull();
  });

  it('0.4.28: a plug behind the other one is no other machine', () => {
    // The plug of the laundry room sees the same run as the washing machine.
    const room = view('lr', 'Washok', WASH);
    const on = { views: [room, wm], plugs: ['lr', 'wm'] };
    expect(starts(on).size).toBe(1); // before: told to wait for itself
    for (const parents of [
      new Map([['wm', 'lr']]),
      new Map([['lr', 'wm']]),
      new Map([
        ['wm', 'strip'],
        ['strip', 'lr'],
      ]),
    ]) {
      expect(starts({ ...on, parents }).size).toBe(0);
      const busy = [{ id: 'lr', heatW: PRICES.map(() => 2348) }];
      expect(starts({ ...on, busy, parents }).size).toBe(0);
    }
    // The dishwasher, beside it, still counts.
    expect(
      [
        ...starts({
          views: [dw, room, wm],
          plugs: ['dw', 'lr', 'wm'],
          parents: new Map([['wm', 'lr']]),
        }).values(),
      ].map(g => g.withName)
    ).toContain('Vaatwasser');
  });

  it('0.4.28: with the battery charging too: its limit, and that it waits for both', () => {
    const m = starts({ chargeW: CHARGE });
    expect(text(m, 'wm')).toMatch(
      /^De accu laadt dan ook, op dezelfde groep; tijdens de beurt laat de app hem met hooguit 1\.100 W laden\. Draait Vaatwasser dan ook, dan vragen de twee apparaten samen ± 4,8 kW, meer dan de groep van 16 A kan geven \(3,7 kW\); zolang wacht de accu\. Liever niet tegelijk\? Start dan /
    );
    // The app does not steer: nothing about a battery that waits.
    const seen = groupStartText(
      { ...m.get('wm')!, seen: true, mayAct: false },
      16,
      T0,
      AMS
    );
    expect(seen).toContain('Draait Vaatwasser dan ook');
    expect(seen).not.toContain('wacht');
    // Only just over the limit: the two numbers look the same.
    const g = { ...m.get('wm')!, sumW: 3700 };
    expect(groupStartText(g, 16, T0, AMS)).toContain(
      'samen ± 3,7 kW, iets meer dan de groep van 16 A kan geven (3,7 kW)'
    );
  });

  it('0.4.28: the busiest quarter of the card changes nothing here', () => {
    const low = (v: ApplianceView): ApplianceView => ({
      ...v,
      learn: { ...v.learn!, peakW: 1546 },
    });
    for (const over of [{}, { chargeW: CHARGE }]) {
      expect(starts({ ...over, views: [low(dw), low(wm)] })).toEqual(
        starts(over)
      );
    }
  });

  it('a machine already set ready keeps its time; the other moves', () => {
    const busy = [
      {
        id: 'wm',
        heatW: PRICES.map((_, k) => WASH.heatW[k - 9] ?? 0), // 04:15
      },
    ];
    const m = starts({ busy });
    expect([...m.keys()]).toEqual(['dw']);
    expect(m.get('dw')!.withName).toBe('Wasmachine');
  });

  it('the battery charges then: how far the app takes it down', () => {
    const m = starts({ chargeW: CHARGE, views: [wm] });
    expect(m.get('wm')).toMatchObject({
      chargeW: 2400,
      capW: 1100,
      withName: null,
      alt: null, // the cheapest start stays; the battery gives way
    });
    expect(text(m, 'wm')).toBe(
      'De accu laadt dan ook, op dezelfde groep; tijdens de beurt laat de app hem met hooguit 1.100 W laden.'
    );
    const full = starts({ chargeW: CHARGE, views: [wm], limitW: 10 * 230 });
    expect(full.get('wm')!.capW).toBe(0);
    expect(text(full, 'wm')).toContain('laat de app hem wachten');
  });

  it('the app does not steer: never says the battery will charge slower', () => {
    const m = starts({
      chargeW: CHARGE,
      views: [wm],
      seen: true,
      mayAct: false,
    });
    const g = m.get('wm')!;
    expect(g.alt).not.toBeNull();
    const s = text(m, 'wm')!;
    expect(s).toMatch(
      /^Rond die tijd laadde de accu de laatste dagen ook, op dezelfde groep\. Liever niet tegelijk\? Start dan /
    );
    expect(s).not.toContain('hooguit');
    // With the option "ook ingrijpen" the app may say it.
    const opt = starts({ chargeW: CHARGE, views: [wm], seen: true });
    expect(text(opt, 'wm')).toContain('hooguit 1.100 W');
  });

  it('nothing to say: own group, no charging, no plan', () => {
    expect(starts({ plugs: [] }).size).toBe(0);
    expect(starts({ views: [wm] }).size).toBe(0);
    expect(starts({ views: [wm], chargeW: [] }).size).toBe(0);
    expect(groupStartText(null, 16, T0, AMS)).toBeNull();
    // Both fit on the group together: 25 A.
    expect(starts({ limitW: 25 * 230 }).size).toBe(0);
  });

  it('no other start left: no line about the other machine', () => {
    const g = groupStart({
      startQ: 0,
      shape: [0.5],
      heatW: [2000],
      prices: [0.3],
      quarterMs: T0,
      chargeW: [],
      seen: false,
      mayAct: true,
      others: [{ name: 'Droger', heatW: [2500] }],
      limitW: LIMIT,
    });
    expect(g).toMatchObject({ withName: 'Droger', alt: null });
    expect(groupStartText(g, 16, T0, AMS)).toBeNull();
  });

  it('0.4.27: the plan charges only while the battery is not full yet', () => {
    // A charging block of six hours; the battery is full after two.
    const n = 48;
    const none = Array<number>(96).fill(300);
    const cap = Array<number>(n).fill(Infinity);
    cap[2] = 0; // the washing machine heats
    const plan = planB(
      {
        nowMs: T0 + 10 * 60_000,
        prices: Array<number>(n).fill(0.25),
        roofW: Array<number>(n).fill(0),
        dcW: Array<number>(n).fill(0),
        profile: { werkdag: none, weekend: none },
        socPct: 40,
        socAgeMs: 0,
        houseNowW: null,
        devMinSocPct: null,
        chargeCapW: cap,
        constraints: Array.from({ length: n }, (_, i) =>
          i < 24 ? ({ kind: 'charge', w: 2400 } as const) : null
        ),
      },
      PLAN_B_CONFIG
    );
    expect(plan.rows[20]).toMatchObject({ a: 'G2400', x: 2400, soc: 100 });
    const w = chargePlanned(plan, PLAN_B_CONFIG.battery, T0 + 10 * 60_000);
    for (const k of [0, 1, 3, 4, 5, 6]) {
      expect(Math.abs(w[k]! - 2400)).toBeLessThan(30);
    }
    expect(w[2]).toBe(2400); // held back: it would have charged
    expect(w.slice(12)).toEqual(Array<number>(n - 12).fill(0));
  });

  it('what the battery did at that hour the last three days', () => {
    const s = T0 / 1000;
    const seen = chargeSeen(
      [
        [s - 86_400, 'G1200'],
        [s - 2 * 86_400, 'G2350'],
        [s - 86_400 + 900, 'SELF'],
        [s - 3 * 86_400 + 1800, 'D800'],
        [s - 4 * 86_400 + 2700, 'G900'],
      ],
      T0,
      4
    );
    expect(seen).toEqual([2350, 0, 0, 0]);
  });
});
