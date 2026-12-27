import { describe, expect, it } from 'vitest';
import type { PlanResult } from '../ems/planner';
import type { ShadowStatus } from '../ems/shadow';
import { actionKind } from '../view/symbols';
import {
  actCode,
  actWords,
  batteryWidget,
  blockSale,
  planWidget,
  type WidgetInput,
} from './view';

/**
 * 0.5.0: a sale to the grid (strategy trade, `PlanRow.tr`) has
 * its own code `t` in the widgets: "verkopen aan het net", purple as a
 * discharge and with its own symbol. A discharge of the weekly schedule
 * (`D<watt>` without `tr`) stays "ontladen". Without a sale everything is
 * as before.
 */

const AMS = 'Europe/Amsterdam';
// Saturday 12-12-2026 21:10 local.
const NOW = Date.parse('2026-12-12T20:10:00Z');
const Q0 = NOW - (NOW % 900_000);
type Row = PlanResult['rows'][number];
type Block = PlanResult['blocks'][number];

/** 4 quarters SELF, 8 quarters D800 (sale where `sale` says), 4 HOLD. */
function planOf(sale: (i: number) => boolean): PlanResult {
  const rows: Row[] = Array.from({ length: 16 }, (_, i) => ({
    t: Q0 + i * 900_000,
    a: (i < 4 ? 'SELF' : i < 12 ? 'D800' : 'HOLD') as Row['a'],
    x: i >= 4 && i < 12 ? -800 : 0,
    soc: 60 - i,
    p: 0.4,
    rw: 0,
    dw: 0,
    ...(i >= 4 && i < 12 && sale(i) ? { tr: 1 as const } : {}),
  }));
  const block = (a: string, n: number, s: string, e: string): Block => ({
    a: a as Block['a'],
    date: '2026-12-12',
    startHm: s,
    endHm: e,
    n,
    avgPrice: 0.4,
    socEnd: 50,
  });
  return {
    safe: false,
    reason: null,
    start: Q0,
    n: rows.length,
    rows,
    blocks: [
      block('SELF', 4, '21:00', '22:00'),
      block('D800', 8, '22:00', '00:00'),
      block('HOLD', 4, '00:00', '01:00'),
    ],
    plan: null,
    ref: null,
    inp: { soc: 60, socAgeS: 10, houseNow: 420 },
  } as unknown as PlanResult;
}

function input(plan: PlanResult | null, lang?: 'nl' | 'en'): WidgetInput {
  return {
    nowMs: NOW,
    timeZone: AMS,
    status: {
      enabled: true,
      lastRunAt: NOW - 60_000,
      lastError: null,
      notes: [],
      last: { res: 20, min: 10, soc: 60 },
      plan,
      prices: null,
      steer: null,
      reasons: [],
    } as unknown as ShadowStatus,
    now: null,
    measured: [],
    evaluation: [],
    solar: null,
    solarMeasuredKwh: null,
    ...(lang ? { lang } : {}),
  };
}

const ALL = (): boolean => true;
const NONE = (): boolean => false;

describe('which block is a sale to the grid', () => {
  it('every quarter of the block a sale: yes; one quarter not: no', () => {
    expect(blockSale(planOf(ALL), 1)).toBe(true);
    expect(blockSale(planOf(NONE), 1)).toBe(false);
    expect(
      blockSale(
        planOf(i => i !== 7),
        1
      )
    ).toBe(false);
    // The blocks around it are no sale.
    expect(blockSale(planOf(ALL), 0)).toBe(false);
    expect(blockSale(planOf(ALL), 2)).toBe(false);
  });

  it('garbage is no sale', () => {
    const p = planOf(ALL);
    expect(blockSale(null, 1)).toBe(false);
    expect(blockSale(p, -1)).toBe(false);
    expect(blockSale(p, 1.5)).toBe(false);
    expect(blockSale(p, 3)).toBe(false);
    // Blocks that do not add up to the rows.
    const short = { ...p, rows: p.rows.slice(0, 10) };
    expect(blockSale(short, 1)).toBe(false);
    const shifted = {
      ...p,
      blocks: [{ ...p.blocks[0]!, n: 3 }, ...p.blocks.slice(1)],
    };
    expect(blockSale(shifted, 1)).toBe(false);
    const broken = {
      ...p,
      blocks: [{ ...p.blocks[0]!, n: 0 }, ...p.blocks.slice(1)],
    };
    expect(blockSale(broken, 1)).toBe(false);
    const empty = {
      ...p,
      blocks: [p.blocks[0]!, { ...p.blocks[1]!, n: 0 }],
    };
    expect(blockSale(empty, 1)).toBe(false);
    expect(blockSale({ rows: [], blocks: [] }, 0)).toBe(false);
  });
});

describe('codes and words of a sale', () => {
  it('a D<watt> that sells is t; any other code ignores the sale', () => {
    expect(actCode('D800', 50, 20, true)).toBe('t');
    expect(actCode('D800', 50, 20, false)).toBe('d');
    expect(actCode('D800', 50, 20)).toBe('d');
    expect(actCode('SELF', 50, 20, true)).toBe('s');
    expect(actCode('G1800', 50, 20, true)).toBe('c');
    expect(actCode('HOLD', 21, 20, true)).toBe('r');
    expect(actionKind('D1100', 50, 20, true)).toBe('sell');
    expect(actionKind('HOLD', 60, 20, true)).toBe('hold');
  });

  it('in Dutch and English, with the power', () => {
    expect(actWords('D800', 50, 20, 'nl', undefined, true)).toBe(
      'verkopen aan het net (800 W)'
    );
    expect(actWords('D1100', 50, 20, 'en', undefined, true)).toBe(
      'selling to the grid (1,100 W)'
    );
    // The weekly schedule's discharge stays as it was.
    expect(actWords('D800', 50, 20, 'nl')).toBe('ontladen (800 W)');
    expect(actWords('D800', 50, 20, 'en', undefined, false)).toBe(
      'discharging (800 W)'
    );
  });
});

describe('Thuisaccu nu and Energieplan with a sale in the plan', () => {
  it('Thuisaccu nu: "Daarna" sells to the grid', () => {
    const w = batteryWidget(input(planOf(ALL)));
    expect(w.action?.code).toBe('s');
    expect(w.next).toEqual({
      code: 't',
      text: 'verkopen aan het net (800 W)',
      from: '22:00',
    });
    const en = batteryWidget(input(planOf(ALL), 'en'));
    expect(en.next?.text).toBe('selling to the grid (800 W)');
  });

  it('Thuisaccu nu: a sale now', () => {
    const p = planOf(ALL);
    const now = {
      ...p,
      rows: p.rows.slice(4),
      blocks: p.blocks.slice(1),
    } as PlanResult;
    const w = batteryWidget(input(now));
    expect(w.action).toMatchObject({
      code: 't',
      text: 'verkopen aan het net (800 W)',
      until: '00:00',
    });
    expect(w.next?.code).toBe('h');
  });

  it('a discharge of the weekly schedule stays a discharge', () => {
    const w = batteryWidget(input(planOf(NONE)));
    expect(w.next).toEqual({
      code: 'd',
      text: 'ontladen (800 W)',
      from: '22:00',
    });
  });

  it('Energieplan: the quarters that sell are t, the others as before', () => {
    const codes = (p: PlanResult): Array<string | null> =>
      planWidget(input(p))
        .days.flatMap(d => d.cells)
        .filter(c => c[0] !== null)
        .map(c => c[0]);
    const sale = codes(planOf(i => i < 8));
    expect(sale).toEqual([
      ...Array<string>(4).fill('s'),
      ...Array<string>(4).fill('t'),
      ...Array<string>(4).fill('d'),
      ...Array<string>(4).fill('h'),
    ]);
    // Without a sale: exactly as without the new field.
    expect(codes(planOf(NONE))).toEqual([
      ...Array<string>(4).fill('s'),
      ...Array<string>(8).fill('d'),
      ...Array<string>(4).fill('h'),
    ]);
  });
});

describe('0.6.9: a full battery in the widgets', () => {
  // The first four quarters charge a battery that is full (plan-show.ts).
  const plan = (): PlanResult => {
    const p = planOf(NONE);
    p.rows.forEach((r, i) => {
      if (i < 4) Object.assign(r, { a: 'G2400', soc: 100, f: 1 });
    });
    Object.assign(p.blocks[0]!, { a: 'G2400', socEnd: 100, full: true });
    return p;
  };
  it('"vol", with a code of its own: grey, and no charging', () => {
    const b = batteryWidget(input(plan()));
    expect(b.action).toMatchObject({ code: 'f', text: 'vol', until: '22:00' });
    expect(batteryWidget(input(plan(), 'en')).action!.text).toBe('full');
    const cells = planWidget(input(plan())).days[0]!.cells;
    expect(cells.filter(c => c[0] === 'f')).toHaveLength(4);
    expect(cells.some(c => c[0] === 'c')).toBe(false);
  });
  it('standing still is then the same as the plan', () => {
    const i = input(plan());
    Object.assign(i.status!, { steer: { mode: 'shadow' } });
    i.now = {
      at: NOW,
      socketW: 33,
      batteryW: 2,
      p1W: 480,
      socPct: 100,
    } as unknown as WidgetInput['now'];
    expect(batteryWidget(i).match).toMatchObject({ same: true });
  });
});
