import { describe, expect, it } from 'vitest';
import { firstPart, houseLoad } from './house-load';
import {
  localTime,
  PLAN_B_CONFIG,
  planB,
  type PlanAction,
  type PlanBlock,
  type PlannerInput,
  type PlanRow,
  type PlanTotals,
} from './planner';
import { blockReasons, noCharge, spanText } from './reasons';
import type { BlockAction } from './schedule';

const zone = 'Europe/Amsterdam';
/** The battery of the plan: 7,2 kWh down to 10 %, 1 100 W, own use 37 W. */
const bat = {
  zone,
  soc0: 50,
  floorPct: 10,
  battery: PLAN_B_CONFIG.battery,
};

type Cell = [PlanAction, number, number, number?, number?];
/** Rows of a plan from a list of [action, price, SoC, roof W, DC W]. */
function plan(
  list: readonly Cell[],
  from = '2026-12-12T23:00:00Z' // 00:00 local on 13-12
): { rows: PlanRow[]; blocks: PlanBlock[] } {
  const t0 = Date.parse(from);
  const rows: PlanRow[] = list.map(([a, p, soc, rw = 0, dw = 0], i) => ({
    t: t0 + i * 900_000,
    a,
    x: 0,
    soc,
    p,
    rw,
    dw,
  }));
  const blocks: PlanBlock[] = [];
  const hm = (i: number): string => localTime(t0 + i * 900_000, zone).hm;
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
  return { rows, blocks };
}

describe('why the plan does what it does (0.4.7)', () => {
  it('0.4.28: the later price without the hours after the battery is empty', () => {
    const p = plan([
      ['G1800', 0.2, 14],
      ['SELF', 0.4, 12],
      ['SELF', 0.4, 10],
      ['SELF', 0.1, 10],
      ['SELF', 0.1, 10],
    ]);
    const r = blockReasons({
      ...p,
      ...bat,
      soc0: 10,
      houseW: [400, 400, 400, 2000, 2000],
      rte: 0.83,
      res: null,
    });
    // By what the house asks it would be € 0,15: the battery gives nothing then.
    expect(r[0]).toContain(
      'Het huis gebruikt die stroom later bij gemiddeld € 0,40'
    );
  });

  it('charging: the price now against the price the house pays later', () => {
    const p = plan([
      ['G1800', 0.2, 40],
      ['G1800', 0.22, 55],
      ['HOLD', 0.3, 55],
      ['SELF', 0.42, 45],
      ['SELF', 0.4, 35],
    ]);
    const r = blockReasons({
      ...p,
      ...bat,
      soc0: 25,
      houseW: [400, 400, 400, 800, 800],
      res: 30,
      rte: 0.83,
    });
    expect(r).toHaveLength(3);
    expect(r[0]).toBe(
      'De accu laadt goedkoop, voor gemiddeld € 0,21 per kWh. Het huis gebruikt die stroom later bij gemiddeld € 0,41: 2,0 keer zo duur. Bij laden en ontladen gaat ± 17 % verloren.'
    );
    expect(r[1]).toBe(
      'De accu bewaart zijn lading voor 00:45–01:15. Dan kost stroom gemiddeld € 0,41 per kWh, in deze uren € 0,30.'
    );
    expect(r[2]).toBe(
      'De accu levert wat het huis vraagt (NOM): naar verwachting ± 0,4 kWh, bij gemiddeld € 0,41 per kWh.'
    );
  });

  it('charging that is not cheaper than later is not called cheap', () => {
    const p = plan([
      ['G1200', 0.4, 50],
      ['SELF', 0.3, 45],
    ]);
    const r = blockReasons({
      ...p,
      ...bat,
      soc0: 45,
      houseW: [500, 800],
      res: null,
      rte: 0.83,
    });
    expect(r[0]).toMatch(
      /^De accu laadt voor gemiddeld € 0,40 per kWh\. Het huis gebruikt die stroom later bij gemiddeld € 0,30, dus als stroom goedkoper is\./
    );
  });

  it('holding at the reserve, sun on the battery, and charging for later', () => {
    const p = plan([
      ['HOLD', 0.3, 30],
      ['HOLD', 0.3, 30],
      ['SELF', 0.35, 29],
      ['HOLD', 0.31, 50],
      ['HOLD', 0.31, 52, 0, 400],
      ['G600', 0.2, 60, 0, 400],
    ]);
    const r = blockReasons({
      ...p,
      ...bat,
      houseW: [300, 300, 300, 300, 300, 300],
      res: 30,
      rte: 0.83,
    });
    expect(r[0]).toBe(
      'De accu levert niets meer: de noodstroomreserve van 30 % blijft bewaard.'
    );
    expect(r[2]).toBe(
      'Ontladen levert dan te weinig op (gemiddeld € 0,31 per kWh). Intussen laadt de zon de accu bij.'
    );
    expect(r[3]).toBe(
      'De accu laadt alvast voor later, voor gemiddeld € 0,20 per kWh. De zon doet er ± 0,1 kWh bij.'
    );
  });

  it('self-consumption names the sun and the plugs that use most', () => {
    const p = plan([
      ['SELF', 0.4, 50, 400],
      ['SELF', 0.4, 48, 400],
      ['D800', 0.45, 40],
    ]);
    const r = blockReasons({
      ...p,
      ...bat,
      houseW: [600, 600, 600],
      res: null,
      rte: 0.83,
      devices: [
        [
          { name: 'Servers', kwh: 0.05 },
          { name: 'TV', kwh: 0.04 },
        ],
        [
          { name: 'Servers', kwh: 0.05 },
          { name: 'TV', kwh: 0.04 },
          { name: 'Modem', kwh: 0.005 },
        ],
        [],
      ],
    });
    expect(r[0]).toBe(
      'De accu levert wat het huis vraagt (NOM): naar verwachting ± 0,1 kWh, bij gemiddeld € 0,40 per kWh. De zon op het dak geeft ± 0,2 kWh. Het meeste gaat naar Servers.'
    );
    expect(r[1]).toBe(
      'Het weekschema vraagt om ontladen met een vast vermogen. Stroom kost dan gemiddeld € 0,45 per kWh.'
    );
    // Too little use to name: only the general sentence.
    const q = plan([['SELF', 0.4, 50]]);
    expect(
      blockReasons({ ...q, ...bat, houseW: [100], res: null, rte: 0.83 })
    ).toEqual([
      'De accu levert wat het huis vraagt (NOM), en dat is bijna niets.',
    ]);
  });
});

describe('what the battery gives of what the house asks (0.4.28)', () => {
  /** n quarters of self-consumption at one price. */
  const self = (
    n: number,
    p: number,
    soc: (k: number) => number,
    roofW = 0,
    dcW = 0
  ): Cell[] =>
    Array.from({ length: n }, (_, k): Cell => ['SELF', p, soc(k), roofW, dcW]);
  // The evening of 15-12: 18 % at 18:30, with 400 W (and 37 W of its own)
  // 1,67 % per quarter: on the floor of 10 % before 19:45.
  const evening = self(22, 0.33, k => Math.max(10, 18 - 1.67 * (k + 1)));
  const rte = 0.83;

  it('the evening of 15-12 and the day after: a part, then empty', () => {
    const p = plan(
      [...evening, ...self(96, 0.31, () => 10, 20)],
      '2026-12-15T17:30:00Z'
    );
    const r = blockReasons({
      ...p,
      ...bat,
      soc0: 18,
      houseW: p.rows.map((_, k) => (k < 22 ? 400 : 358)),
      res: null,
      rte,
      devices: p.rows.map(() => [
        { name: 'Wasmachine', kwh: 0.03 },
        { name: 'TV', kwh: 0.02 },
      ]),
    });
    // 8 % of 7,2 kWh × 0,91, less the own use of the battery.
    expect(r).toEqual([
      'Het huis vraagt ± 2,2 kWh bij gemiddeld € 0,33 per kWh, vooral voor Wasmachine en TV. De accu levert daarvan ± 0,5 kWh, de rest komt uit het net.',
      'De accu staat op zijn minimum, dus het huis haalt ± 8,1 kWh uit het net, voor gemiddeld € 0,31 per kWh. Het meeste gaat naar Wasmachine en TV. De zon op het dak geeft ± 0,5 kWh.',
    ]);
  });

  it('almost all is all, with room to spare in the battery', () => {
    const p = plan(self(8, 0.35, k => 50 - k));
    const at = (soc0: number, floorPct: number): string =>
      blockReasons({
        ...p,
        ...bat,
        soc0,
        floorPct,
        houseW: p.rows.map(() => 400),
        res: null,
        rte,
      })[0]!;
    const all =
      'De accu levert wat het huis vraagt (NOM): naar verwachting ± 0,8 kWh, bij gemiddeld € 0,35 per kWh.';
    expect(at(51, 10)).toBe(all);
    // Empty in the last quarter only: still (almost) all.
    expect(at(51, 43)).toBe(all);
  });

  it('a battery that is empty gives the sun on it, after its own use', () => {
    const text = (dcW: number): string =>
      blockReasons({
        ...plan(self(8, 0.3, () => 10, 0, dcW)),
        ...bat,
        soc0: 10,
        houseW: Array(8).fill(400) as number[],
        res: null,
        rte,
      })[0]!;
    // 2 h of 200 W × 0,95 × 0,91 less 37 W.
    expect(text(200)).toBe(
      'Het huis vraagt ± 0,8 kWh bij gemiddeld € 0,30 per kWh. De accu staat op zijn minimum, maar geeft ± 0,3 kWh zon van zijn eigen panelen door; de rest komt uit het net.'
    );
    expect(text(40)).toBe(
      'De accu staat op zijn minimum, dus het huis haalt ± 0,8 kWh uit het net, voor gemiddeld € 0,30 per kWh.'
    );
    // One quarter: too little to name an amount, but not "levert".
    expect(
      blockReasons({
        ...plan(self(1, 0.3, () => 10)),
        ...bat,
        soc0: 10,
        houseW: [150],
        res: null,
        rte,
      })
    ).toEqual([
      'De accu staat op zijn minimum, dus het huis gebruikt een klein beetje stroom uit het net, voor gemiddeld € 0,30 per kWh.',
    ]);
  });

  it('no more than the discharge power, also with a full battery', () => {
    const p = plan(self(4, 0.4, k => 90 - 4 * k));
    expect(
      blockReasons({
        ...p,
        ...bat,
        soc0: 94,
        houseW: [3000, 3000, 3000, 3000],
        res: null,
        rte,
      })
    ).toEqual([
      'Het huis vraagt ± 3,0 kWh bij gemiddeld € 0,40 per kWh. De accu levert daarvan ± 1,1 kWh, de rest komt uit het net.',
    ]);
  });

  it('agrees with the kWh the planner itself counts', () => {
    const n = 40;
    const houseW = 350;
    const res = planB(
      {
        nowMs: Date.parse('2026-12-15T17:30:00Z'),
        prices: Array(n).fill(0.33) as number[],
        roofW: Array(n).fill(0) as number[],
        dcW: Array(n).fill(0) as number[],
        profile: { werkdag: Array(96).fill(houseW), weekend: [houseW] },
        socPct: 18,
        socAgeMs: 0,
        houseNowW: null,
        devMinSocPct: null,
      },
      { ...PLAN_B_CONFIG, noodSoc: 0 }
    );
    expect(res.blocks.map(b => b.a)).toEqual(['SELF', 'SELF']);
    const r = blockReasons({
      rows: res.rows,
      blocks: res.blocks,
      ...bat,
      soc0: 18,
      houseW: res.rows.map(() => houseW),
      res: null,
      rte,
    });
    // The planner: 10 h × (350 + 37) W less the import = what it discharges.
    const out = (n * 0.25 * (houseW + 37)) / 1000 - res.plan!.importKwh;
    expect(out).toBeCloseTo(0.524, 2);
    expect(r[0]).toContain('De accu levert daarvan ± 0,5 kWh');
    expect(r[1]).toMatch(
      /^De accu staat op zijn minimum, dus het huis haalt ± 1,6 kWh/
    );
  });

  describe('with the runs and the load of now, as the plan has them', () => {
    const n = 40;
    const now = Date.parse('2026-12-15T11:00:00Z'); // 12:00 local
    // Without its own use the import with an empty battery is what the house
    // asks, and what a charged one saves of it what the battery gives.
    const config = {
      ...PLAN_B_CONFIG,
      noodSoc: 0,
      battery: { ...PLAN_B_CONFIG.battery, ownW: 0 },
    };
    const compare = (
      over: Partial<PlannerInput>
    ): { text: string; ask: string; given: string } => {
      const input: PlannerInput = {
        nowMs: now,
        prices: Array(n).fill(0.33) as number[],
        roofW: Array(n).fill(0) as number[],
        dcW: Array(n).fill(0) as number[],
        profile: { werkdag: [250], weekend: [250] },
        socPct: 40,
        socAgeMs: 0,
        houseNowW: null,
        devMinSocPct: null,
        ...over,
      };
      const res = planB(input, config);
      const empty = planB({ ...input, socPct: 10 }, config);
      expect(res.blocks.map(b => b.a)).toEqual(['SELF']);
      const ask = empty.plan!.importKwh;
      const given = ask - res.plan!.importKwh;
      const [text] = blockReasons({
        rows: res.rows,
        blocks: res.blocks,
        ...bat,
        battery: config.battery,
        soc0: 40,
        houseW: houseLoad(
          input,
          config,
          res.rows.map(r => r.t)
        ),
        firstPart: firstPart(input.nowMs),
        res: null,
        rte,
      });
      const nl = (v: number): string => v.toFixed(1).replace('.', ',');
      return { text: text!, ask: nl(ask), given: nl(given) };
    };
    const extra = (from: number, w: readonly number[]): number[] =>
      Array.from({ length: n }, (_, i) => w[i - from] ?? 0);
    const says = (c: { ask: string; given: string }): string =>
      `Het huis vraagt ± ${c.ask} kWh bij gemiddeld € 0,33 per kWh. De accu levert daarvan ± ${c.given} kWh, de rest komt uit het net.`;

    it('a washing machine that runs', () => {
      const c = compare({ extraLoadW: extra(0, [2000, 2000, 200, 200]) });
      expect([c.ask, c.given]).toEqual(['3,6', '2,0']);
      expect(c.text).toBe(says(c));
    });

    it('a dishwasher set ready for 20:00', () => {
      const c = compare({ extraLoadW: extra(32, [2000, 350, 2000, 350]) });
      // The profile alone: 2,5 kWh, of which the battery gives 2,0.
      expect([c.ask, c.given]).toEqual(['3,7', '2,0']);
      expect(c.text).toBe(says(c));
    });

    it('cooking now', () => {
      const c = compare({ houseNowW: 3000 });
      expect([c.ask, c.given]).toEqual(['3,4', '2,0']);
      expect(c.text).toBe(says(c));
    });

    it('the same ten minutes into the quarter, with the rest of it', () => {
      const c = compare({
        nowMs: now + 600_000,
        extraLoadW: extra(0, [2000, 2000, 200, 200]),
      });
      // 3,6 at 12:00; two thirds of the first quarter are over.
      expect([c.ask, c.given]).toEqual(['3,2', '2,0']);
      expect(c.text).toBe(says(c));
    });

    it('enough in the battery: all of it, the run too', () => {
      const c = compare({
        extraLoadW: extra(32, [600, 100, 600, 180]),
        profile: { werkdag: [140], weekend: [140] },
      });
      expect(c.ask).toBe(c.given);
      expect(c.text).toBe(
        `De accu levert wat het huis vraagt (NOM): naar verwachting ± ${c.ask} kWh, bij gemiddeld € 0,33 per kWh.`
      );
    });
  });
});

describe('what a charge is kept for (0.4.28)', () => {
  const hold = (n: number, p: number, soc = 40): Cell[] =>
    Array.from({ length: n }, (): Cell => ['HOLD', p, soc]);
  const reasons = (
    list: readonly Cell[],
    from: string,
    over: { soc0?: number; floorPct?: number } = {}
  ): string[] => {
    const p = plan(list, from);
    return blockReasons({
      ...p,
      ...bat,
      soc0: 40,
      ...over,
      houseW: p.rows.map(() => 300),
      res: null,
      rte: 0.83,
    });
  };

  it('15-12: the peak of the evening, not the mean of the block until midnight', () => {
    // Hold 10:15–14:30 at € 0,34, then self-consumption to midnight, also
    // € 0,34 on average: dear around 16:15, cheap late in the evening.
    const prices = Array.from({ length: 38 }, (_, k) =>
      k < 4 ? 0.34 : k < 14 ? 0.365 + (k === 7 ? 0.007 : 0) : 0.33
    );
    const list: Cell[] = [
      ...hold(17, 0.34),
      ...prices.map((p, k): Cell => ['SELF', p, 39 - 0.5 * k]),
    ];
    const r = reasons(list, '2026-12-15T09:15:00Z');
    const mean = prices.reduce((s, p) => s + p, 0) / prices.length;
    expect(mean.toFixed(2)).toBe('0.34');
    expect(r[0]).toBe(
      'De accu bewaart zijn lading voor 15:30–18:00. Dan kost stroom gemiddeld € 0,37 per kWh, in deze uren € 0,34.'
    );
  });

  it('only the hours in which the battery still gives power', () => {
    // Empty after two quarters: the peak behind that is not what it is for.
    const r = reasons(
      [
        ...hold(4, 0.3, 14),
        ['SELF', 0.35, 12],
        ['SELF', 0.35, 10],
        ['SELF', 0.5, 10],
        // The sun of later on the battery is not what is kept now.
        ['SELF', 0.5, 11, 0, 600],
      ],
      '2026-12-15T09:00:00Z',
      { soc0: 14 }
    );
    expect(r[0]).toBe(
      'De accu bewaart zijn lading voor 11:00–11:30. Dan kost stroom gemiddeld € 0,35 per kWh, in deze uren € 0,30.'
    );
  });

  it('never two equal amounts, and tomorrow is called tomorrow', () => {
    const equal = reasons(
      [...hold(4, 0.341), ['SELF', 0.343, 39], ['SELF', 0.342, 38]],
      '2026-12-15T09:00:00Z'
    );
    expect(equal[0]).toBe(
      'De accu bewaart zijn lading voor later: ontladen levert in deze uren (gemiddeld € 0,34 per kWh) niet meer op dan straks.'
    );
    const night = reasons(
      [
        ...hold(2, 0.3),
        ...hold(2, 0.28),
        ['SELF', 0.35, 39],
        ['SELF', 0.35, 38],
      ],
      '2026-12-15T22:30:00Z'
    );
    expect(night[0]).toBe(
      'De accu bewaart zijn lading voor morgen 00:30–01:00. Dan kost stroom gemiddeld € 0,35 per kWh, in deze uren € 0,30.'
    );
    // Up to midnight says so.
    const late = reasons(
      [...hold(2, 0.3), ['SELF', 0.35, 39], ['SELF', 0.35, 38]],
      '2026-12-15T22:00:00Z'
    );
    expect(late[0]).toContain('voor 23:30 tot middernacht. ');
  });

  it('0.4.28: held by the weekly schedule says so, not that it pays', () => {
    const of = (
      list: readonly Cell[],
      fixed: ReadonlyArray<BlockAction | null>,
      soc0 = 60
    ): string => {
      const p = plan(list, '2026-12-15T15:00:00Z'); // 16:00 local
      return blockReasons({
        ...p,
        ...bat,
        soc0,
        houseW: p.rows.map(() => 300),
        constraints: p.rows.map((_, k) => fixed[k] ?? null),
        res: 30,
        rte: 0.83,
      })[0]!;
    };
    // 08-12: held at € 0,55 while the evening after it costs € 0,49.
    const dear: Cell[] = [...hold(4, 0.55, 60), ['SELF', 0.49, 58]];
    const keep: BlockAction = { kind: 'strategy', strategy: 'hold' };
    const noDis: BlockAction = { kind: 'strategy', strategy: 'no_discharge' };
    const text =
      'Het weekschema vraagt om bewaren. Stroom kost dan gemiddeld € 0,55 per kWh.';
    expect(of(dear, [keep, keep, keep, keep])).toBe(text);
    expect(of(dear, [noDis, noDis, keep, keep])).toBe(text);
    // Only a part of the block: the plan held the rest itself.
    expect(of(dear, [null, null, keep, keep])).toBe(
      'Het weekschema vraagt voor een deel van deze uren om bewaren; de rest koos het plan zelf. Stroom kost dan gemiddeld € 0,55 per kWh.'
    );
    // Other choices of the schedule do not make it hold.
    const free: BlockAction = { kind: 'strategy', strategy: 'no_grid_charge' };
    expect(of(dear, [free, free, free, free])).toBe(
      'De accu bewaart zijn lading voor later: ontladen levert in deze uren (gemiddeld € 0,55 per kWh) niet meer op dan straks.'
    );
    // The sun goes on charging; at the reserve that is the reason.
    expect(
      of([...hold(2, 0.5, 61), ...hold(2, 0.5, 63)], [keep, keep, keep, keep])
    ).toBe(
      'Het weekschema vraagt om bewaren. Stroom kost dan gemiddeld € 0,50 per kWh. Intussen laadt de zon de accu bij.'
    );
    expect(of(hold(2, 0.5, 30), [keep, keep], 30)).toMatch(
      /^De accu levert niets meer: de noodstroomreserve/
    );
  });

  it('an empty battery has nothing to keep', () => {
    const r = reasons(
      [...hold(4, 0.3, 10), ['SELF', 0.35, 10]],
      '2026-12-15T09:00:00Z',
      { soc0: 10 }
    );
    expect(r[0]).toBe(
      'De accu staat op zijn minimum (10 %) en kan niets leveren.'
    );
  });
});

describe('the hours of a block (0.4.28)', () => {
  it('midnight at the end says so, midnight to midnight the whole day', () => {
    expect(spanText('18:30', '00:00')).toBe('18:30 tot middernacht');
    expect(spanText('00:00', '00:00')).toBe('de hele dag');
    expect(spanText('00:00', '07:15')).toBe('00:00–07:15');
  });
});

describe('why the plan does not charge (0.4.28)', () => {
  const totals = (netEur: number, gridChargeKwh = 0): PlanTotals => ({
    importKwh: 10,
    exportKwh: 0,
    gridChargeKwh,
    costEur: netEur,
    socEndPct: 10,
    endKwh: 0.72,
    endValueEur: 0,
    netEur,
  });
  const why = (
    prices: readonly number[],
    over: { net?: number; charge?: number; fc?: number } = {}
  ): ReturnType<typeof noCharge> => {
    const { rows } = plan(
      prices.map((p): Cell => ['SELF', p, 10]),
      '2026-12-15T22:30:00Z'
    );
    return noCharge(
      {
        rows,
        plan: totals(over.net ?? 3.41, over.charge),
        ref: totals(3.2),
        refRes: totals(3.41),
      },
      0.91 * 0.91,
      over.fc ?? 0.02,
      zone
    );
  };

  it('15-12: the cheapest quarter, after the loss, and what comes after it', () => {
    // € 0,3563 is tonight, before the cheapest quarter: no use for a charge.
    const n = why([0.3563, 0.3, 0.2649, 0.31, 0.34])!;
    expect(n).toMatchObject({ until: '2026-12-16', low: 0.2649, high: 0.34 });
    expect(n.loss).toBeCloseTo(0.3199, 4);
    expect(n.min).toBeCloseTo(0.344, 4);
    // No minimum profit: then it is not named, and the loss must prove it.
    expect(why([0.3, 0.2649, 0.31], { fc: 0 })).toMatchObject({ min: null });
    expect(why([0.3, 0.2649, 0.34], { fc: 0 })).toBeNull();
  });

  it('no sentence when the numbers do not prove it', () => {
    expect(why([0.3, 0.2649, 0.3563])).toBeNull();
    // Not the cheapest, but with a dear quarter after it.
    expect(why([0.28, 0.37, 0.2649, 0.3])).toBeNull();
    // Nothing after the cheapest; power for nothing.
    expect(why([0.3, 0.29, 0.2])).toBeNull();
    expect(why([-0.1, -0.1, -0.1])).toBeNull();
  });

  it('no sentence when the plan charges or differs from without steering', () => {
    const flat = [0.3, 0.29, 0.3];
    expect(why(flat)).not.toBeNull();
    expect(why(flat, { charge: 1 })).toBeNull();
    expect(why(flat, { net: 3.35 })).toBeNull();
  });
});
