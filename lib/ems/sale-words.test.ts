import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { ContextRow } from '../db/types';
import type { Action } from './evaluate';
import { EXEC_CONFIG, type ExecConfig } from './exec';
import {
  EXEC_RUN_KEY,
  EXEC_SOURCE,
  PaperExec,
  paperText,
  planSells,
  saleText,
  SALE_HOW,
  sellsNow,
  TRADE_HOWS,
  type PaperRecord,
} from './exec-paper';
import { PLAN_B_CONFIG, type PlanAction, type PlanResult } from './planner';
import { blockReasons } from './reasons';
import { RUN_KEY, SHADOW_SOURCE, toldText } from './shadow';
import {
  comparePaper,
  saleCompare,
  saleQuarters,
  shadowReport,
} from './shadow-report';

/**
 * 0.5.0: a sale to the grid (plan row `tr`, the run's `how`
 * "verkopen (handelen)") is called "verkopen aan het net (800 W)" in the
 * comparisons, as in the widgets, not "ontladen 800 W". A discharge of the
 * weekly schedule stays "ontladen". The stored records keep no `tr`: their
 * `how` says it, so nothing new is stored and older records read as before.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const Q = 900_000;
const q0 = Date.parse('2026-12-21T16:00:00Z'); // Mon 17:00 local
const qs = q0 / 1000;
const SALE = 'verkopen aan het net (800 W)';

const base = { q: qs, a: 'D800', why: 'Q' as const };

describe('paperText', () => {
  it('a run that sells is a sale; the kind stays OTHER', () => {
    expect(
      paperText({ ...base, m: 'H', sp: -800, how: 'verkopen (handelen)' })
    ).toEqual({ category: 'OTHER', text: SALE, w: -800 });
    expect(paperText({ ...base, m: 'H', sp: -1100, how: SALE_HOW }).text).toBe(
      'verkopen aan het net (1100 W)'
    );
  });

  it('the schedule\'s discharge and an old record without `how` stay "ontladen"', () => {
    for (const how of [
      'ontladen (schema)',
      'ontlaadgrens bereikt',
      undefined,
    ]) {
      expect(
        paperText({ ...base, m: 'H', sp: -800, ...(how ? { how } : {}) }),
        String(how)
      ).toEqual({ category: 'OTHER', text: 'ontladen 800 W', w: -800 });
    }
  });

  it('a sale that stopped at the reserve holds; self-consumption stays itself', () => {
    expect(
      paperText({ ...base, m: 'H', sp: 0, how: 'reserve bereikt (handelen)' })
    ).toEqual({ category: 'HOLD', text: 'bewaren', w: 0 });
    // The safety net took over (mode device): no sale, whatever `how` says.
    expect(paperText({ ...base, m: 'D', sp: 0, how: SALE_HOW })).toEqual({
      category: 'SELF',
      text: 'zelfconsumptie',
      w: 0,
    });
  });

  it('garbage in the record: never a sale', () => {
    const odd = [
      { m: 'H', sp: -800, how: 'VERKOPEN (handelen)' },
      { m: 'H', sp: -800, how: 1 },
      { m: 'H', sp: '-800', how: SALE_HOW },
      { m: 'X', sp: -800, how: SALE_HOW },
    ];
    for (const r of odd) {
      expect(sellsNow(r as unknown as PaperRecord), JSON.stringify(r)).toBe(
        false
      );
    }
  });
});

describe('what the runs say', () => {
  it('planSells: a D<watt> with any text of a sale quarter', () => {
    for (const how of TRADE_HOWS) {
      expect(planSells({ a: 'D800', how }), how).toBe(true);
    }
    expect(planSells({ a: 'D800', how: 'ontladen (schema)' })).toBe(false);
    expect(planSells({ a: 'D800' })).toBe(false);
    expect(planSells({ a: 'HOLD', how: SALE_HOW })).toBe(false);
    expect(planSells({ a: 'G1200', how: SALE_HOW })).toBe(false);
    expect(
      planSells({ a: undefined as unknown as string, how: SALE_HOW })
    ).toBe(false);
  });

  it('every "(handelen)" text the execution can write is known', () => {
    const src = ['exec.ts', 'live.ts']
      .map(f => readFileSync(join(__dirname, f), 'utf8'))
      .join('\n');
    const found = new Set(
      [...src.matchAll(/'([^'\n]* \(handelen\))'/g)].map(m => m[1]!)
    );
    expect([...found].sort()).toEqual([...TRADE_HOWS].sort());
  });

  it('saleText as the widgets say it', () => {
    expect(saleText(800)).toBe(SALE);
    expect(saleText(-800)).toBe(SALE);
    expect(saleText(799.6)).toBe(SALE);
  });
});

describe('the execution on paper writes what the words need', () => {
  const CFG: ExecConfig = {
    ...EXEC_CONFIG,
    liveNotBefore: 0,
    disMaxW: 1100,
    tradeMaxW: 800,
    tradeFloorPct: 30,
  };
  const plan = (tr: boolean): PlanResult =>
    ({
      safe: false,
      reason: null,
      start: q0,
      n: 2,
      rows: [0, 1].map(i => ({
        t: q0 + i * Q,
        a: 'D800' as PlanAction,
        x: -800,
        soc: 58 - i * 3,
        p: 0.5,
        rw: 0,
        dw: 0,
        ...(tr ? { tr: 1 as const } : {}),
      })),
      blocks: [],
      plan: null,
      ref: null,
      inp: { soc: 60, socAgeS: 5, houseNow: 300 },
    }) as unknown as PlanResult;
  const run = (tr: boolean, soc = 60): PaperRecord =>
    new PaperExec(CFG).run({
      nowMs: q0 + 90_000,
      plan: plan(tr),
      battery: { mode: 'device', targetPower: 0, soc, dataAgeS: 5 },
      p1W: 400,
      socketW: -400,
      pvW: 0,
    }).record;

  it('a sale row: "verkopen aan het net"; the same row of the schedule: "ontladen"', () => {
    const sale = run(true);
    expect(sale.how).toBe(SALE_HOW);
    expect(planSells(sale)).toBe(true);
    expect(paperText(sale).text).toBe(SALE);
    const dis = run(false);
    expect(dis.how).toBe('ontladen (schema)');
    expect(planSells(dis)).toBe(false);
    expect(paperText(dis).text).toBe('ontladen 800 W');
  });

  it('at the reserve the sale row holds, and still counts as the plan selling', () => {
    const r = run(true, 31);
    expect(r).toMatchObject({ sp: 0, how: 'reserve bereikt (handelen)' });
    expect(paperText(r).text).toBe('bewaren');
    expect(planSells(r)).toBe(true);
  });
});

describe('toldText (what the battery did, from the meters)', () => {
  it('a discharge is a sale only when told so', () => {
    const dis: Action = { kind: 'DISCHARGE', w: 750 };
    expect(toldText(dis)).toEqual({
      category: 'OTHER',
      text: 'ontladen 750 W',
    });
    expect(toldText(dis, true)).toEqual({
      category: 'OTHER',
      text: 'verkopen aan het net (750 W)',
    });
  });

  it('the other kinds and no measurement do not change', () => {
    const kinds: Action[] = [
      { kind: 'SELF' },
      { kind: 'HOLD' },
      { kind: 'CHARGE', w: 1200 },
    ];
    for (const a of kinds) expect(toldText(a, true)).toEqual(toldText(a));
    expect(toldText(null, true)).toBeNull();
  });
});

/** A stored run of the execution: on paper, or of Live with `lv`. */
const execRow = (ts: number, r: Partial<PaperRecord> & { lv?: 1 }) =>
  ({
    ts,
    source: EXEC_SOURCE,
    key: EXEC_RUN_KEY,
    value: JSON.stringify({
      q: ts - (ts % 900),
      a: 'SELF',
      m: 'D',
      sp: 0,
      why: 'Q',
      ...r,
    }),
  }) as ContextRow;
const selling = { a: 'D800', m: 'H' as const, sp: -800, how: SALE_HOW };

describe('saleQuarters', () => {
  it('the plan sold in a quarter; the app really sold only in Live', () => {
    const s = saleQuarters([
      { ts: qs + 90, r: { ...base, ...selling } },
      { ts: qs + 990, r: { ...base, ...selling, lv: 1 } },
      {
        ts: qs + 1890,
        r: { ...base, m: 'H', sp: 0, how: 'reserve bereikt (handelen)', lv: 1 },
      },
      {
        ts: qs + 2790,
        r: { ...base, m: 'H', sp: -800, how: 'ontladen (schema)', lv: 1 },
      },
    ]);
    expect([...s.plan]).toEqual([
      `${qs}|D800`,
      `${qs + 900}|D800`,
      `${qs + 1800}|D800`,
    ]);
    expect([...s.live]).toEqual([qs + 900]);
  });
});

describe('comparePaper names the sale', () => {
  const did = (list: Array<[number, Action]>) =>
    new Map<number, Action>(list.map(([k, a]) => [qs + k * 900, a]));

  it('the app side, and the counts as before', () => {
    const rows = [
      execRow(qs + 90, selling),
      execRow(qs + 990, selling),
      execRow(qs + 1890, { ...selling, how: 'ontladen (schema)' }),
    ];
    const actual = did([
      [0, { kind: 'SELF' }],
      [1, { kind: 'DISCHARGE', w: 800 }],
      [2, { kind: 'SELF' }],
    ]);
    const [d] = comparePaper(rows, actual, AMS);
    expect(d!.differences.map(x => `${x.hm} ${x.app} / ${x.done}`)).toEqual([
      `17:00 ${SALE} / zelfconsumptie`,
      '17:30 ontladen 800 W / zelfconsumptie',
    ]);
    // Old records (no `how`): the same counts, only the words differ.
    const old = rows.map(r => {
      const v = JSON.parse(r.value!) as Record<string, unknown>;
      delete v.how;
      return { ...r, value: JSON.stringify(v) };
    });
    const [o] = comparePaper(old, actual, AMS);
    expect(o!.differences.map(x => x.app)).toEqual([
      'ontladen 800 W',
      'ontladen 800 W',
    ]);
    const counts = (x: typeof d) => ({
      ...x!,
      differences: x!.differences.length,
    });
    expect(counts(d)).toEqual(counts(o));
  });

  it('what the battery did: a sale only when Live sold in that quarter', () => {
    // First run holds, a later one sells (the plan changed): the meters see
    // the battery feed the grid in that quarter.
    const live = [
      execRow(qs + 90, { a: 'HOLD', m: 'H', sp: 0, lv: 1 }),
      execRow(qs + 390, { ...selling, lv: 1 }),
    ];
    const actual = did([[0, { kind: 'DISCHARGE', w: 750 }]]);
    const [d] = comparePaper(live, actual, AMS);
    expect(d!.differences[0]).toMatchObject({
      app: 'bewaren',
      done: 'verkopen aan het net (750 W)',
      same: false,
    });
    // The same on paper (Shadow): the app did not steer, so "ontladen".
    const paper = live.map(r => {
      const v = JSON.parse(r.value!) as Record<string, unknown>;
      delete v.lv;
      return { ...r, value: JSON.stringify(v) };
    });
    expect(comparePaper(paper, actual, AMS)[0]!.differences[0]!.done).toBe(
      'ontladen 750 W'
    );
  });

  it('empty, null and broken rows are skipped', () => {
    const rows: ContextRow[] = [
      { ts: qs + 90, source: EXEC_SOURCE, key: EXEC_RUN_KEY, value: 'null' },
      { ts: qs + 190, source: EXEC_SOURCE, key: EXEC_RUN_KEY, value: '{' },
      { ts: qs + 290, source: EXEC_SOURCE, key: EXEC_RUN_KEY, value: null },
      execRow(qs + 390, selling),
    ];
    const [d] = comparePaper(rows, did([[0, { kind: 'SELF' }]]), AMS);
    expect(d!.differences.map(x => x.app)).toEqual([SALE]);
  });
});

describe('“App tegen wat de accu deed” (shadowReport compare)', () => {
  const shadowRow = (ts: number, a0: string): ContextRow => ({
    ts,
    source: SHADOW_SOURCE,
    key: RUN_KEY,
    value: JSON.stringify({ a0, x0: 0, soc0: 50, n: 96, blocks: '' }),
  });
  const report = (exec: ContextRow[]) => {
    const s = new SqliteStorage(sqlite, null);
    s.writeContext([
      shadowRow(qs + 60, 'D800'),
      shadowRow(qs + 960, 'D800'),
      shadowRow(qs + 1860, 'HOLD'),
      ...exec,
    ]);
    return shadowReport(s, null, q0 + 3 * Q, AMS, null, 1, undefined, [
      [qs, 'SELF'],
      [qs + 900, 'SELF'],
      [qs + 1800, 'D750'],
    ]).compare[0]!;
  };

  it("a sale quarter of the plan is marked; the schedule's discharge is not", () => {
    const day = report([
      execRow(qs + 90, selling),
      execRow(qs + 990, { ...selling, how: 'ontladen (schema)' }),
    ]);
    expect(day.quarters).toBe(3);
    expect(day.same).toBe(0);
    expect(day.differences).toEqual([
      expect.objectContaining({ app: 'D800', sale: 1, done: 'zelfconsumptie' }),
      expect.not.objectContaining({ sale: 1 }),
      expect.objectContaining({ app: 'HOLD', done: 'ontladen 750 W' }),
    ]);
    expect(day.differences[1]!.app).toBe('D800');
  });

  it('records from before 0.5.0 (no `how`): as before, no mark', () => {
    const day = report([execRow(qs + 90, { a: 'D800', m: 'H', sp: -800 })]);
    expect(day.differences.some(q => 'sale' in q)).toBe(false);
    expect(day.differences.map(q => q.done)).toEqual([
      'zelfconsumptie',
      'zelfconsumptie',
      'ontladen 750 W',
    ]);
  });

  it('Live sold in a quarter the plan held at first: what the battery did is a sale', () => {
    const day = report([
      execRow(qs + 1890, { a: 'HOLD', m: 'H', sp: 0, lv: 1 }),
      execRow(qs + 2190, { ...selling, lv: 1 }),
    ]);
    expect(day.differences[2]).toMatchObject({
      app: 'HOLD',
      done: 'verkopen aan het net (750 W)',
      same: false,
    });
  });

  it('saleCompare leaves a quarter without a sale alone', () => {
    const q = {
      t: qs,
      hm: '17:00',
      app: 'D800',
      done: 'ontladen 800 W',
      same: true,
    };
    const none = { plan: new Set<string>(), live: new Set<number>() };
    expect(saleCompare(q, none, new Map())).toEqual(q);
    // A mark of another quarter or another power does not count.
    const other = {
      plan: new Set([`${qs + 900}|D800`, `${qs}|D1100`]),
      live: none.live,
    };
    expect(saleCompare(q, other, new Map())).toEqual(q);
  });
});

describe('the reason of a sale block (reasons.ts)', () => {
  it('starts as its label does', () => {
    const nl = JSON.parse(
      readFileSync(join(__dirname, '../../locales/nl.json'), 'utf8')
    ) as { settings: { shadow: { act_sell: string } } };
    const rows = [0, 1].map(i => ({
      t: q0 + i * Q,
      a: 'D800' as PlanAction,
      x: -800,
      soc: 50 - i * 3,
      p: 0.6,
      rw: 0,
      dw: 0,
      tr: 1 as const,
    }));
    const [why] = blockReasons({
      rows,
      blocks: [
        {
          a: 'D800',
          date: '2026-12-21',
          startHm: '17:00',
          endHm: '17:30',
          n: 2,
          avgPrice: 0.6,
          socEnd: 47,
        },
      ],
      houseW: [400, 400],
      res: 30,
      rte: 0.83,
      zone: AMS,
      soc0: 53,
      floorPct: 10,
      battery: PLAN_B_CONFIG.battery,
    });
    expect(why!.startsWith(`${nl.settings.shadow.act_sell} `)).toBe(true);
    expect(why).not.toMatch(/^aan het net verkopen/i);
  });
});
