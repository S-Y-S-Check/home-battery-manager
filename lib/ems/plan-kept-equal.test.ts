import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { coldModel } from './cold';
import type { BatteryModel, QuarterData } from './evaluate';
import {
  planB,
  PLAN_B_CONFIG,
  type PlannerConfig,
  type PlannerInput,
} from './planner';
import type { BlockAction } from './schedule';
import { strategyDay, strategyDaySteps } from './strategies';

/**
 * 0.5.7 (memory): the plan writes each step of its search into one kept
 * answer, and the strategies of a past day pause between their plans. Both
 * only change what is held in memory: every number must stay as 0.5.6 made
 * it, to the last bit. The hashes below were made with the planner and the
 * strategies of 0.5.6 (tag v0.5.6) on exactly these days; they change only
 * when the plan itself is meant to change.
 */

/** A fixed series of numbers between 0 and 1 (mulberry32). */
function series(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const T0 = Date.parse('2026-12-07T23:00:00Z') / 1000; // Tue 08-12 00:00 local
const KOU = {
  capKwh: 2.4,
  coldW: 0,
  coldC: 10,
  chargeW: 2400,
  dischargeW: 2400,
};

/** A past day: prices that move, a house, sun on some days, cold on some. */
function dayOf(seed: number, n = 96): QuarterData[] {
  const r = series(seed);
  const sunny = r() < 0.6;
  const dc = r() < 0.4;
  const cold = r() < 0.5;
  const low = 0.05 + r() * 0.2;
  const coldest = -12 + r() * 20;
  return Array.from({ length: n }, (_, i) => {
    const hour = (i % 96) / 4;
    const price =
      low +
      0.15 * Math.sin(((hour - 7) / 24) * 2 * Math.PI) ** 2 +
      (hour >= 17 && hour < 21 ? 0.25 : 0) +
      (r() - 0.5) * 0.06;
    const light = Math.max(0, Math.sin(((hour - 8) / 9) * Math.PI));
    const sun = sunny && hour > 8 && hour < 17 ? light : 0;
    return {
      t: T0 + i * 900,
      houseW: 150 + r() * 900 + (hour >= 17 && hour < 20 ? 1500 * r() : 0),
      roofW: sun * 2200 * (0.5 + r() * 0.5),
      dcW: dc ? sun * 700 * r() : 0,
      gridKwh: (r() - 0.3) * 0.4,
      price,
      exportPrice: r() < 0.5 ? price : Math.max(0, price - 0.12),
      cellT: cold ? coldest + light * 9 + r() : r() < 0.2 ? null : 18,
      actual: null,
      app: null,
    };
  });
}

interface Case {
  config: PlannerConfig;
  model: BatteryModel;
}

/** The kinds of battery and plan rules the app knows. */
function cases(): Case[] {
  const of = (
    over: Partial<PlannerConfig>,
    battery: Partial<PlannerConfig['battery']> = {},
    table = false
  ): Case => {
    const config: PlannerConfig = {
      ...PLAN_B_CONFIG,
      ...over,
      battery: { ...PLAN_B_CONFIG.battery, ...battery },
    };
    return {
      config,
      model: {
        ...config.battery,
        reserveSoc: config.noodSoc,
        coldC: 10,
        coldW: 1600,
        chgTop: config.chgTop ?? [],
        ...(table
          ? {
              coldMap: coldModel({
                ...KOU,
                capKwh: config.battery.capKwh,
                chargeW: config.battery.pChgKw * 1000,
                dischargeW: config.battery.pDisKw * 1000,
              }),
            }
          : {}),
      },
    };
  };
  return [
    // The owner's kind: one pack, Sunpura's table for the cold.
    of({}, { capKwh: 2.4, pDisKw: 2.4 }, true),
    // Three packs, a small inverter, the table.
    of({ step: 0.05 }, { pDisKw: 0.8 }, true),
    // As the script: no limit near full, charging counted the old way.
    of({ chgTop: null, chgAc: false, holdTakesAc: true }),
    // The limit near full only, no backup reserve, another end worth.
    of({ noodSoc: 0.1, endFactor: 0.6, sw: 0.03 }, { capKwh: 4.8 }),
    // A reserve at a fixed hour and a high weight on feeding in.
    of({ reserveKwh: 1.5, exportPen: 0.3, fc: 0 }, { capKwh: 4.8 }, true),
  ];
}

const hash = (x: unknown): string =>
  createHash('sha256').update(JSON.stringify(x)).digest('hex');

/** Every strategy day of the test, in a fixed order. */
function strategyDays(): Array<() => ReturnType<typeof strategyDay>> {
  const out: Array<() => ReturnType<typeof strategyDay>> = [];
  cases().forEach((c, k) => {
    for (let d = 0; d < 4; d++) {
      const seed = 100 * (k + 1) + d;
      const r = series(seed + 7);
      const qs = dayOf(seed, d === 3 ? 92 : 96);
      const soc = 12 + Math.round(r() * 80);
      const end = r() < 0.2 ? null : 10 + Math.round(r() * 85);
      const tradeW = [800, 1100, 2400][Math.floor(r() * 3)]!;
      const minEur = r() < 0.5 ? 0.05 : 0.02;
      out.push(() =>
        strategyDay(
          `day-${seed}`,
          qs,
          soc,
          end,
          c.model,
          c.config,
          Math.min(tradeW, c.config.battery.pDisKw * 1000),
          'k',
          minEur
        )
      );
    }
  });
  return out;
}

/** Plans as the steering asks for them: two days, rules of the schedule. */
function plans(): unknown[] {
  const out: unknown[] = [];
  cases().forEach((c, k) => {
    for (let d = 0; d < 3; d++) {
      const seed = 1000 * (k + 1) + d;
      const r = series(seed + 3);
      const qs = dayOf(seed, 96 + Math.round(r() * 60));
      const n = qs.length;
      const profile = Array.from({ length: 96 }, () => 200 + r() * 600);
      const rules: Array<BlockAction | null> = qs.map((_, i) => {
        if (d === 0) return null;
        if (i >= 8 && i < 14) return { kind: 'charge', w: 1200 };
        if (i >= 70 && i < 76) return { kind: 'discharge', w: 600 };
        if (i >= 30 && i < 40) return { kind: 'strategy', strategy: 'hold' };
        if (i >= 40 && i < 50) {
          return { kind: 'strategy', strategy: d === 1 ? 'trade' : 'self' };
        }
        return i >= 50 && i < 60
          ? { kind: 'strategy', strategy: 'no_discharge' }
          : null;
      });
      const table = c.model.coldMap;
      const input: PlannerInput = {
        // Seven minutes into a quarter: the first one counts in part.
        nowMs: qs[0]!.t * 1000 + 7 * 60000,
        prices: qs.map(q => q.price),
        exportPrices: qs.map(q => q.exportPrice),
        roofW: qs.map(q => q.roofW),
        dcW: qs.map(q => q.dcW),
        profile: { werkdag: profile, weekend: profile.map(x => x * 1.2) },
        socPct: 8 + Math.round(r() * 90),
        socAgeMs: 30000,
        houseNowW: d === 2 ? null : 300 + r() * 900,
        devMinSocPct: d === 1 ? 20 : null,
        constraints: rules,
        chargeCapW: qs.map((_, i) => (i % 17 === 3 ? 900 : Infinity)),
        ...(d === 2
          ? { extraLoadW: qs.map((_, i) => (i < 6 ? 1800 : 0)) }
          : {}),
        ...(d === 1
          ? {
              trade: { w: 800, minEur: 0.05, marked: true, keepReserve: true },
              startAction: 'HOLD' as const,
            }
          : {}),
        ...(d === 2 && table === undefined
          ? { chargeCeilingW: (f: number) => (f > 0.8 ? 600 : 2400) }
          : {}),
        ...(table === undefined
          ? {}
          : {
              coldCellW: qs.map(q =>
                q.cellT === null ? null : table.cells(q.cellT)
              ),
              coldCellOutW: qs.map(q =>
                q.cellT === null ? null : (table.out?.(q.cellT) ?? null)
              ),
            }),
      };
      expect(n).toBeGreaterThan(90);
      out.push(planB(input, c.config));
    }
  });
  return out;
}

describe('the plan and the strategies give the numbers of 0.5.6 (memory work 0.5.7)', () => {
  it('twenty past days under every strategy, to the last bit', () => {
    const days = strategyDays().map(f => f());
    expect(days).toHaveLength(20);
    // Real plans were made: not every day fell back to "no plan".
    expect(days.filter(d => d.eur.ems !== null).length).toBeGreaterThan(15);
    expect(days.some(d => d.eur.trade !== d.eur.ems)).toBe(true);
    // 0.6.9: without the price of the next day every strategy is as it was.
    // Not in the hash: the version, what the charge counts at (new), and
    // `best`, which no longer follows the user's own worth of the end (the
    // cases with `endFactor`): it was not the best there was.
    const same = days.map(({ date, quarters, ownEur, eur }) => ({
      date,
      quarters,
      ownEur,
      eur,
    }));
    expect(hash(same)).toBe(
      'd64b07924e1669d7374346458c33a6533a87ca42906542f79d89ec1a13c0c3fa'
    );
  });

  it('fifteen plans with rules of the schedule, every row and every total', () => {
    const all = plans();
    expect(all).toHaveLength(15);
    expect(hash(all)).toBe(
      '35895b2eae768e329f1388d04fdf374533c08aa8b0d109d57a7482277037c123'
    );
  });

  it('with a pause after each plan the day is the same, in the same order', async () => {
    let pauses = 0;
    const cs = cases();
    for (let k = 0; k < cs.length; k++) {
      const c = cs[k]!;
      const qs = dayOf(100 * (k + 1) + 1);
      const plain = strategyDay('d', qs, 35, 60, c.model, c.config, 800, 'k');
      const before = pauses;
      const stepped = await strategyDaySteps(
        async () => {
          pauses += 1;
        },
        ...(['d', qs, 35, 60, c.model, c.config, 800, 'k'] as const)
      );
      // One pause after each of the four plans of the day.
      expect(pauses - before).toBe(4);
      expect(JSON.stringify(stepped)).toBe(JSON.stringify(plain));
    }
  });

  it('a pause that takes long changes nothing: the day was read before it', async () => {
    const c = cases()[0]!;
    const qs = dayOf(101);
    const plain = strategyDay('d', qs, 35, null, c.model, c.config, 800, 'k');
    const stepped = await strategyDaySteps(
      () => new Promise<void>(resolve => setTimeout(resolve, 5)),
      ...(['d', qs, 35, null, c.model, c.config, 800, 'k', 0.02] as const)
    );
    expect(stepped.eur.real).toBeNull();
    expect({ ...stepped, eur: { ...stepped.eur, trade: 0 } }).toEqual({
      ...plain,
      eur: { ...plain.eur, trade: 0 },
    });
  });
});
