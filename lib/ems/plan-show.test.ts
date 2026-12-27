import { describe, expect, it } from 'vitest';
import { houseLoad } from './house-load';
import { plannerConfig, readPlanSettings } from './plan-settings';
import {
  localTime,
  planB,
  type PlannerInput,
  type PlanResult,
  type PlanRow,
} from './planner';
import { chargeKwh, showPlan, shownNet } from './plan-show';
import { markGuessed } from './price-guess-run';
import { blockReasons, noCharge, planNotes, type ReasonInput } from './reasons';
import type { BlockAction } from './schedule';
import { runRecord } from './shadow';

/**
 * 0.6.9: the quarters in which the plan "charges" a battery that is full
 * (`plan-show.ts`), and what the notes say of them. The night of 23-12-2026:
 * charged from 21:30 to 24:00, then eight hours of G2400 at 100 %. The
 * charts said "0,158 laden, + 10,6 ct per kWh" for a charge of 0,258.
 */

const ZONE = 'Europe/Amsterdam';
const Q = 900_000;
const T0 = Date.parse('2026-12-23T20:30:00Z'); // 21:30 local
const N = 106; // to 24:00 of the next day
const PRICES = Array.from({ length: N }, (_, i) => {
  const h = 21.5 + i / 4;
  const g = h - 24;
  if (h < 22) return 0.3;
  if (h < 23) return 0.26;
  if (h < 24) return 0.22;
  if (g < 7) return 0.165 - 0.024 * Math.sin((Math.PI * g) / 7);
  if (g < 8.25) return 0.19 + 0.06 * (g - 7);
  if (g < 10.5) return 0.3;
  if (g < 16) return 0.235;
  return g < 20 ? 0.313 : 0.25;
});
const none = PRICES.map(() => 0);
const config = (reservePct = 0) =>
  plannerConfig(readPlanSettings({ dischargeW: 1100, reservePct }).values);

function night(more: Partial<PlannerInput> = {}, reservePct = 0) {
  const c = config(reservePct);
  const input: PlannerInput = {
    nowMs: T0,
    prices: PRICES,
    roofW: none,
    dcW: none,
    profile: {
      werkdag: Array.from({ length: 96 }, () => 420),
      weekend: Array.from({ length: 96 }, () => 420),
    },
    socPct: 35,
    socAgeMs: 0,
    houseNowW: 400,
    devMinSocPct: 10,
    ...more,
  };
  const plan = planB(input, c);
  const shown = showPlan(plan, c.battery, 1, ZONE);
  const reasonIn = (p: PlanResult): ReasonInput => ({
    rows: p.rows,
    blocks: p.blocks,
    houseW: houseLoad(
      input,
      c,
      p.rows.map(r => r.t)
    ),
    res: p.inp.rs ?? null,
    rte: 0.8281,
    zone: ZONE,
    soc0: input.socPct!,
    floorPct: 10,
    battery: c.battery,
    ...(input.constraints ? { constraints: input.constraints } : {}),
  });
  return { c, plan, shown, reasonIn };
}
/** What the owner did: charge now, until midnight. */
const evening = (own: boolean): Array<BlockAction | null> =>
  PRICES.map((_, i) =>
    i < 10 ? { kind: 'charge', w: 2400, ...(own ? { own } : {}) } : null
  );
const list = (p: PlanResult): string[] =>
  p.blocks.map(b => `${b.startHm}-${b.endHm} ${b.a}${b.full ? ' full' : ''}`);

describe('showPlan: a full battery is not charging', () => {
  it('the night of 23-12: charged by midnight, then full until 08:00', () => {
    const { plan, shown } = night({ constraints: evening(true) });
    expect(list(plan).slice(0, 2)).toEqual([
      '21:30-00:00 G2400',
      '00:00-08:00 G2400',
    ]);
    expect(list(shown).slice(0, 3)).toEqual([
      '21:30-00:00 G2400',
      '00:00-00:15 G2400',
      '00:15-08:00 G2400 full',
    ]);
    const full = shown.rows.filter(r => r.f === 1);
    expect(full).toHaveLength(31);
    expect(localTime(full[0]!.t, ZONE).hm).toBe('00:15');
    expect(shown.blocks.reduce((s, b) => s + b.n, 0)).toBe(shown.rows.length);
  });

  it('changes nothing the execution reads: the action, its power, the charge', () => {
    const { plan, shown } = night({ constraints: evening(false) });
    expect(shown).not.toBe(plan);
    expect(shown.rows.map(({ f: _f, ...r }) => r)).toEqual(plan.rows);
    expect(plan.rows.some(r => 'f' in r)).toBe(false);
    expect(plan.blocks.some(b => 'full' in b)).toBe(false);
  });

  it('a block that gets full on the way has its own end, price and charge', () => {
    const { shown } = night();
    const k = shown.blocks.findIndex(b => b.full);
    const [a, z] = [shown.blocks[k - 1]!, shown.blocks[k]!];
    expect(a.a).toBe('G2400');
    expect(a.endHm).toBe(z.startHm);
    const at = shown.blocks.slice(0, k).reduce((s, b) => s + b.n, 0);
    const mean = (rows: PlanRow[]): number =>
      rows.reduce((s, r) => s + r.p, 0) / rows.length;
    expect(a.avgPrice).toBeCloseTo(mean(shown.rows.slice(at - a.n, at)), 9);
    expect(z.avgPrice).toBeCloseTo(mean(shown.rows.slice(at, at + z.n)), 9);
    expect(a.socEnd).toBeCloseTo(shown.rows[at - 1]!.soc, 1);
  });

  const cell = (a: string, soc: number, more: Partial<PlanRow> = {}) =>
    ({ t: T0, a, x: 0, soc, p: 0.2, rw: 0, dw: 0, ...more }) as PlanRow;
  const one = (rows: PlanRow[], soc: number, maxSocPct = 100): PlanResult => {
    const plan = {
      rows: rows.map((r, i) => ({ ...r, t: T0 + i * Q })),
      blocks: [
        {
          a: rows[0]!.a,
          date: '2026-12-23',
          startHm: '21:30',
          endHm: '22:00',
          n: rows.length,
          avgPrice: 0.2,
          socEnd: rows.at(-1)!.soc,
        },
      ],
      inp: { soc },
    } as unknown as PlanResult;
    return showPlan(
      plan,
      { ...config().battery, maxSoc: maxSocPct / 100 },
      1,
      ZONE
    );
  };
  const flags = (p: PlanResult): boolean[] => p.rows.map(r => r.f === 1);

  it('a block in two pieces: each counts its own guessed quarters', () => {
    const { plan, c } = night();
    const cut = showPlan(plan, c.battery, 1, ZONE);
    const k = cut.blocks.findIndex(b => b.full === true);
    expect(k).toBeGreaterThan(0);
    const starts = cut.blocks.map((_, j) =>
      cut.blocks.slice(0, j).reduce((s, b) => s + b.n, 0)
    );
    // Guessed from two quarters after the battery is full.
    markGuessed(plan, plan.rows[starts[k]! + 2]!.t);
    const shown = showPlan(plan, c.battery, 1, ZONE);
    shown.blocks.forEach((b, j) => {
      const n = shown.rows
        .slice(starts[j], starts[j]! + b.n)
        .filter(r => r.g === 1).length;
      expect(b.g ?? 0).toBe(n);
    });
    expect(shown.blocks[k]!.g).toBe(shown.blocks[k]!.n - 2);
  });

  it('counts from the upper limit the user set, not from 100 %', () => {
    const rows = [cell('G2400', 80), cell('G2400', 80)];
    expect(flags(one(rows, 80, 80))).toEqual([true, true]);
    expect(flags(one(rows, 80, 100))).toEqual([false, false]);
  });

  it('held back by the group or the own limit is waiting, not full', () => {
    expect(flags(one([cell('G2400', 99.5, { w: 0 })], 99.5))).toEqual([false]);
    expect(flags(one([cell('G2400', 99.5, { pk: 250, pw: 0 })], 99.5))).toEqual(
      [false]
    );
    expect(flags(one([cell('G2400', 99.5)], 99.5))).toEqual([true]);
  });

  it('the own sun that fills the last % is no charge from the grid', () => {
    // 200 W of sun on the battery for a quarter: 0,05 kWh.
    const r = [cell('G2400', 100, { dw: 200 })];
    expect(chargeKwh(r, 0, 99.4, 1, config().battery)).toBeLessThan(0.025);
    expect(flags(one(r, 99.4))).toEqual([true]);
  });

  it('holding and self-consumption at 100 % keep their name', () => {
    expect(flags(one([cell('HOLD', 100)], 100))).toEqual([false]);
    expect(flags(one([cell('SELF', 100)], 100))).toEqual([false]);
  });

  it('a plan without such a quarter comes back as it is', () => {
    const { plan, c } = night({ socPct: 35, prices: PRICES.map(() => 0.3) });
    expect(showPlan(plan, c.battery, 1, ZONE)).toBe(plan);
  });
});

describe('the run record: "f" behind a full block', () => {
  const learn = { n: { werkdag: 5, weekend: 2 }, days: [], used: [] };
  const record = (p: PlanResult, c: ReturnType<typeof config> | null) =>
    runRecord(
      p,
      learn as unknown as Parameters<typeof runRecord>[1],
      null,
      10,
      100,
      'nl',
      c
    );

  it('still says G2400, so what reads the action reads the same', () => {
    const { shown, plan, c } = night({ constraints: evening(true) });
    const r = record(shown, c);
    expect(r.blocks.split(' · ').slice(0, 3)).toEqual([
      '23-12 21:30-00:00 G2400 100%',
      '24-12 00:00-00:15 G2400 100%',
      '24-12 00:15-08:00 G2400 100% f',
    ]);
    const was = record(plan, c);
    expect([r.a0, r.x0, r.soc0]).toEqual([was.a0, was.x0, was.soc0]);
  });

  it('below the reserve the charge that goes in counts, as the text says', () => {
    // 10 %, reserve 30 %: the plan fills up to 30 % and has that charge left.
    const { shown, plan, c } = night({ socPct: 10 }, 30);
    const own = plan.plan!.netEur - plan.refRes!.netEur;
    const r = record(shown, c);
    const mean = PRICES.reduce((s, p) => s + p, 0) / N;
    const worth = (kwh: number): number =>
      (kwh - 0.72) * c.battery.etaD * mean * 0.9;
    const want =
      plan.plan!.costEur -
      worth(plan.plan!.endKwh) -
      (plan.refRes!.costEur - worth(plan.refRes!.endKwh));
    expect(plan.plan!.endKwh - plan.refRes!.endKwh).toBeGreaterThan(1);
    expect(r.net! - r.refNet!).toBeCloseTo(want, 1);
    // The planner's own number made that look dearer than it is.
    expect(own - want).toBeGreaterThan(0.2);
  });

  it('without a reserve the net is the planner’s own', () => {
    const { shown, plan, c } = night();
    expect(shownNet(shown, plan.plan!, c)).toBe(plan.plan!.netEur);
    expect(record(shown, c).net).toBe(record(shown, null).net);
  });
});

describe('the notes and the why count what goes in', () => {
  it('RP1: no note about the full hours after “Laad vannacht”', () => {
    const { shown, plan, reasonIn } = night({ constraints: evening(true) });
    for (const p of [plan, shown]) {
      expect(planNotes(reasonIn(p)).trade).toBeNull();
    }
    const nl = blockReasons(reasonIn(shown));
    expect(nl[0]).toBe(
      'Jij koos Laad vannacht: de accu laadt tot hij vol is, uiterlijk tot 07:00. Stroom kost dan gemiddeld € 0,26 per kWh.'
    );
    expect(nl[1]).toBe(
      'Alleen nog bijvullen: er gaat bijna niets meer in de accu. Meestal is hij dan zo goed als vol.'
    );
    expect(nl[2]).toBe(
      'De accu is vol, dus het huis gebruikt stroom uit het net (gemiddeld € 0,16 per kWh).'
    );
    const en = blockReasons(reasonIn(shown), 'en');
    expect(en[1]).toBe(
      'Just topping up: almost nothing more goes into the battery. It is usually as good as full by then.'
    );
    expect(en[2]).toBe(
      'The battery is full, so the house uses power from the grid (€ 0.16 per kWh on average).'
    );
  });

  it('RP1: a charge over midnight is one, at what was paid for it', () => {
    const { shown, plan, reasonIn, c } = night({
      constraints: evening(false),
    });
    let kwh = 0;
    let eur = 0;
    plan.rows.slice(0, 42).forEach((r, i) => {
      const k = chargeKwh(plan.rows, i, 35, 1, c.battery);
      kwh += k;
      eur += k * r.p;
    });
    expect(kwh).toBeCloseTo(5.14, 1);
    const t = planNotes(reasonIn(shown)).trade!;
    expect(t.charge.price).toBeCloseTo(eur / kwh, 3);
    expect(t.charge.price).toBeGreaterThan(0.25); // 0,158 before
    expect(t.charge.from).toBe(T0);
    expect(localTime(t.charge.to, ZONE).hm).toBe('00:15');
    // The cheapest quarters are those in which nothing goes in.
    expect(t.cheapest).toBe(false);
    const net = (t.use.price - t.charge.price) * 100 - t.lossCt;
    expect(net).toBeLessThan(0); // + 10,6 before
    // The same with the blocks as the planner makes them.
    expect(planNotes(reasonIn(plan)).trade).toEqual(t);
    expect(blockReasons(reasonIn(shown))[0]).toMatch(
      // Not "goedkoop": the loss there and back is more than the difference.
      /^De accu laadt voor gemiddeld € 0,26 per kWh\. Het huis gebruikt die stroom later/
    );
  });

  it('RP1: once the battery is full, no note about the rest of the block', () => {
    const { shown, reasonIn } = night({
      nowMs: T0 + 12 * Q,
      prices: PRICES.slice(12),
      roofW: none.slice(12),
      dcW: none.slice(12),
      socPct: 100,
      startAction: 'G2400',
    });
    expect(shown.blocks[0]).toMatchObject({ a: 'G2400', full: true });
    expect(planNotes(reasonIn(shown)).trade).toBeNull();
  });

  it('a charge the plan chose: weighted, and still the cheapest', () => {
    const { shown, reasonIn } = night();
    const t = planNotes(reasonIn(shown)).trade!;
    expect(t.cheapest).toBe(true);
    const full = shown.rows.find(r => r.f === 1)!;
    expect(t.charge.to).toBeLessThanOrEqual(full.t);
    expect(noCharge(shown, 0.8281, 0.02, ZONE)).toBeNull();
  });

  it('RP4: "bij gem." weighs what the house asks', () => {
    const rows = [0.2, 0.2, 0.2, 0.6].map(
      (p, i) =>
        ({
          t: T0 + i * Q,
          a: 'SELF',
          x: 0,
          soc: 80,
          p,
          rw: 0,
          dw: 0,
        }) as PlanRow
    );
    const i: ReasonInput = {
      rows,
      blocks: [
        {
          a: 'SELF',
          date: '2026-12-23',
          startHm: '21:30',
          endHm: '22:30',
          n: 4,
          avgPrice: 0.3,
          socEnd: 80,
        },
      ],
      houseW: [200, 200, 200, 1000],
      res: null,
      rte: 0.83,
      zone: ZONE,
      soc0: 90,
      floorPct: 10,
      battery: config().battery,
    };
    // 0,15 kWh at 0,20 and 0,25 kWh at 0,60.
    expect(blockReasons(i)[0]).toBe(
      'De accu levert wat het huis vraagt (NOM): naar verwachting ± 0,4 kWh, bij gemiddeld € 0,45 per kWh.'
    );
    expect(blockReasons(i, 'en')[0]).toContain('at € 0.45 per kWh on average');
    // Of the running quarter only what is still to come, also for the sun.
    const sun = {
      ...i,
      rows: rows.map((r, k) => ({ ...r, rw: k === 0 ? 1200 : 0 })),
    };
    expect(blockReasons(sun)[0]).toContain(
      'De zon op het dak geeft ± 0,3 kWh.'
    );
    expect(blockReasons({ ...sun, firstPart: 0.4 })[0]).toContain(
      'De zon op het dak geeft ± 0,1 kWh.'
    );
  });
});
