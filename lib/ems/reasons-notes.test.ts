import { describe, expect, it } from 'vitest';
import {
  localTime,
  PLAN_B_CONFIG,
  type PlanAction,
  type PlanBlock,
  type PlanRow,
} from './planner';
import { blockReasons, planNotes, type ReasonInput } from './reasons';

/**
 * 0.5.4: the numbers behind the reasons, for the notes on the
 * plan charts and the widget Energieplan (planNotes).
 */

const zone = 'Europe/Amsterdam';
const Q = 900_000;
const T0 = Date.parse('2026-12-12T23:00:00Z'); // 00:00 local on 13-12

type Cell = [PlanAction, number, number, number?, number?];
/** Rows and blocks of a plan from [action, price, SoC, roof W, DC W]. */
function input(
  list: readonly Cell[],
  houseW: number | number[],
  more: Partial<ReasonInput> = {}
): ReasonInput {
  const rows: PlanRow[] = list.map(([a, p, soc, rw = 0, dw = 0], i) => ({
    t: T0 + i * Q,
    a,
    x: 0,
    soc,
    p,
    rw,
    dw,
  }));
  const blocks: PlanBlock[] = [];
  const hm = (i: number): string => localTime(T0 + i * Q, zone).hm;
  rows.forEach((r, i) => {
    const last = blocks[blocks.length - 1];
    const { date } = localTime(r.t, zone);
    if (last && last.a === r.a && last.date === date) {
      last.avgPrice = (last.avgPrice * last.n + r.p) / (last.n + 1);
      last.n += 1;
      last.endHm = hm(i + 1);
      last.socEnd = r.soc;
    } else {
      blocks.push({
        a: r.a,
        date,
        startHm: hm(i),
        endHm: hm(i + 1),
        n: 1,
        avgPrice: r.p,
        socEnd: r.soc,
      });
    }
  });
  return {
    rows,
    blocks,
    houseW: Array.isArray(houseW) ? houseW : rows.map(() => houseW),
    res: null,
    rte: 0.83,
    zone,
    soc0: 50,
    floorPct: 10,
    battery: PLAN_B_CONFIG.battery,
    ...more,
  };
}

describe('planNotes: the charge and where it goes', () => {
  // The plan of the sketch: hold, charge cheap at 02:00, use it dear later.
  const plan = input(
    [
      ['HOLD', 0.3, 40],
      ['G1800', 0.235, 55],
      ['G1800', 0.235, 70],
      ['SELF', 0.328, 62],
      ['SELF', 0.328, 54],
      ['SELF', 0.25, 46],
    ],
    800
  );

  it('0.6.9: “Laad vannacht” is named by its button, not by its price, and is no note', () => {
    const own = { kind: 'charge', w: 2400, own: true } as const;
    const charged = plan.blocks.findIndex(b => b.a.startsWith('G'));
    const { n } = plan.blocks[charged]!;
    const at = plan.blocks.slice(0, charged).reduce((s, b) => s + b.n, 0);
    const some = (k: number) =>
      plan.rows.map((_, i) => (i >= at && i < at + k ? own : null));
    const say = (k: number, lang: 'nl' | 'en') =>
      blockReasons({ ...plan, constraints: some(k) }, lang)[charged];
    expect(say(n, 'nl')).toMatch(
      /^Jij koos Laad vannacht: de accu laadt tot hij vol is, uiterlijk tot 07:00/
    );
    expect(say(n, 'en')).toMatch(
      /^You chose Charge tonight: the battery charges until it is full, until 07:00 at the latest/
    );
    if (n > 1) {
      expect(say(1, 'nl')).toMatch(/^Deels jouw keuze \(Laad vannacht\)/);
      expect(say(1, 'en')).toMatch(/^Partly your choice \(Charge tonight\)/);
    }
    expect(planNotes(plan).trade).not.toBeNull();
    expect(planNotes({ ...plan, constraints: some(n) }).trade).toBeNull();
    // The small charge for an empty battery (`empty-charge.ts`).
    const low = { ...own, empty: true } as const;
    const with_ = { ...plan, constraints: some(n).map(c => c && low) };
    expect(blockReasons(with_)[charged]).toMatch(
      /^De accu is al meer dan 12 uur \(bijna\) leeg en laadt daarom een beetje bij\. Stroom kost dan gemiddeld /
    );
    expect(blockReasons(with_, 'en')[charged]).toMatch(
      /^The battery has been \(almost\) empty for more than 12 hours, so it charges a little/
    );
    expect(planNotes(with_).trade).toBeNull();
    // A fixed charge of the week schedule reads as before.
    const fixed = plan.rows.map(() => ({ kind: 'charge', w: 2400 }) as const);
    expect(blockReasons({ ...plan, constraints: fixed })).toEqual(
      blockReasons(plan)
    );
  });

  it('the block, its price, the use weighted by what the battery gives', () => {
    const n = planNotes(plan);
    expect(n.trade).not.toBeNull();
    const t = n.trade!;
    expect(t.charge).toEqual({ from: T0 + Q, to: T0 + 3 * Q, price: 0.235 });
    expect(t.use.from).toBe(T0 + 3 * Q);
    expect(t.use.to).toBe(T0 + 6 * Q);
    // Two quarters at 0,328 and one at 0,25, each the same 0,2 kWh.
    expect(t.use.price).toBeCloseTo((0.328 * 2 + 0.25) / 3, 4);
    // 0,235 × (1 ÷ 0,83 − 1) = 4,81 ct.
    expect(t.lossCt).toBeCloseTo(4.81, 2);
    expect(t.cheapest).toBe(true);
  });

  it('the same numbers as the reason of the block says', () => {
    const r = blockReasons(plan);
    expect(r[1]).toContain(
      `voor gemiddeld € ${(0.235).toFixed(2).replace('.', ',')} per kWh`
    );
    expect(r[1]).toContain('later bij gemiddeld € 0,30');
    const t = planNotes(plan).trade!;
    expect(Math.round(t.use.price * 100)).toBe(30);
  });

  it('stops where the battery is empty: the sun after that is new charge', () => {
    const n = planNotes(
      input(
        [
          ['G1800', 0.2, 14],
          ['SELF', 0.4, 12],
          ['SELF', 0.4, 10],
          ['SELF', 0.1, 10, 0, 1500],
          ['SELF', 0.1, 12, 0, 1500],
        ],
        [400, 400, 400, 2000, 2000],
        { soc0: 10 }
      )
    );
    expect(n.trade!.use.to).toBe(T0 + 3 * Q);
    expect(n.trade!.use.price).toBeCloseTo(0.4, 4);
    expect(n.trade!.cheapest).toBe(false);
  });

  it('none when the house uses the charge at the same price or less', () => {
    const n = planNotes(
      input(
        [
          ['G1200', 0.4, 50],
          ['SELF', 0.3, 45],
        ],
        800
      )
    );
    expect(n.trade).toBeNull();
  });

  it('none for a charge without use after it, nor without a charge', () => {
    expect(
      planNotes(
        input(
          [
            ['SELF', 0.3, 45],
            ['G1200', 0.2, 60],
          ],
          800
        )
      ).trade
    ).toBeNull();
    expect(
      planNotes(
        input(
          [
            ['SELF', 0.3, 45],
            ['SELF', 0.32, 40],
          ],
          800
        )
      )
    ).toEqual({ trade: null, hold: null });
  });

  it('skips a charge it cannot explain and takes the next one', () => {
    const n = planNotes(
      input(
        [
          ['G1200', 0.4, 50],
          ['SELF', 0.3, 45],
          ['G1200', 0.2, 60],
          ['SELF', 0.45, 50],
        ],
        800
      )
    );
    expect(n.trade!.charge.from).toBe(T0 + 2 * Q);
    expect(n.trade!.use.price).toBeCloseTo(0.45, 4);
  });

  it('no division by a round trip of 0', () => {
    expect(planNotes({ ...plan, rte: 0 }).trade).toBeNull();
  });
});

describe('planNotes: a hold that keeps the charge for dearer hours', () => {
  it('the hold, the charge it keeps and the dear hours, as its reason', () => {
    const p = input(
      [
        ['G1800', 0.2, 40],
        ['G1800', 0.22, 55],
        ['HOLD', 0.3, 55],
        ['SELF', 0.42, 45],
        ['SELF', 0.4, 35],
      ],
      [400, 400, 400, 800, 800],
      { res: 30 }
    );
    expect(blockReasons(p)[1]).toBe(
      'De accu bewaart zijn lading voor 00:45–01:15. Dan kost stroom gemiddeld € 0,41 per kWh, in deze uren € 0,30.'
    );
    const h = planNotes(p).hold!;
    expect(h).toEqual({
      from: T0 + 2 * Q,
      to: T0 + 3 * Q,
      socPct: 55,
      dear: { from: T0 + 3 * Q, to: T0 + 5 * Q, price: 0.41 },
    });
  });

  it('not at the backup reserve, not empty, not by the weekly schedule', () => {
    const rows: Cell[] = [
      ['HOLD', 0.3, 31],
      ['SELF', 0.45, 30],
    ];
    // At the reserve.
    expect(planNotes(input(rows, 800, { res: 30 })).hold).toBeNull();
    // Empty.
    expect(
      planNotes(
        input(
          [
            ['HOLD', 0.3, 10],
            ['SELF', 0.45, 10],
          ],
          800
        )
      ).hold
    ).toBeNull();
    // The weekly schedule holds every quarter of it.
    expect(
      planNotes(
        input(
          [
            ['HOLD', 0.3, 60],
            ['SELF', 0.45, 55],
          ],
          800,
          {
            constraints: [
              { kind: 'strategy', strategy: 'hold' } as never,
              null,
            ],
          }
        )
      ).hold
    ).toBeNull();
  });

  it('none when a charge comes before any use, or nothing is dearer', () => {
    expect(
      planNotes(
        input(
          [
            ['HOLD', 0.3, 60],
            ['G1200', 0.2, 70],
            ['SELF', 0.45, 60],
          ],
          800
        )
      ).hold
    ).toBeNull();
    expect(
      planNotes(
        input(
          [
            ['HOLD', 0.3, 60],
            ['SELF', 0.3, 55],
          ],
          800
        )
      ).hold
    ).toBeNull();
  });

  it('a plan of two days: the first trade and the first hold only', () => {
    const n = planNotes(
      input(
        [
          ['HOLD', 0.3, 60],
          ['SELF', 0.4, 50],
          ['G1200', 0.2, 70],
          ['SELF', 0.42, 60],
          ['HOLD', 0.25, 60],
          ['SELF', 0.5, 50],
          ['G1200', 0.1, 70],
          ['SELF', 0.6, 60],
        ],
        800
      )
    );
    expect(n.hold!.from).toBe(T0);
    expect(n.trade!.charge.from).toBe(T0 + 2 * Q);
  });
});
