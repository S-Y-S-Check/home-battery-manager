import { describe, expect, it } from 'vitest';
import { planB as planB055 } from '../../test/frozen/planner-055';
import {
  planB,
  PLAN_B_CONFIG,
  type PlanAction,
  type PlannerConfig,
  type PlannerInput,
} from './planner';

/**
 * 0.5.6 (step 0): the planner reuses two value tables instead of a new
 * one per quarter. `test/frozen/planner-055.ts` is the planner of 0.5.5
 * (commit a7ad0a0), unchanged but for its import paths: on random inputs
 * both must give the same plan to the last digit.
 */

/** A small seeded generator (mulberry32): the same inputs every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const T0 = Date.parse('2026-12-07T23:00:00Z'); // Tue 08-12 00:00 local
const STARTS: readonly PlanAction[] = ['SELF', 'HOLD', 'G1200', 'G2400'];

function randomCase(k: number): { input: PlannerInput; config: PlannerConfig } {
  const r = rng(1000 + k);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const n = 24 + Math.floor(r() * 120);
  const sunny = r() < 0.6;
  const prices = Array.from({ length: n }, (_, i) =>
    Math.max(
      -0.05,
      0.25 + 0.15 * Math.sin((i / 96) * 2 * Math.PI + r()) + (r() - 0.5) * 0.1
    )
  );
  const bell = (i: number): number =>
    Math.max(0, Math.sin((((i + 96) % 96) / 96) * Math.PI * 2 - Math.PI / 2));
  const cold = r() < 0.4;
  const trade = r() < 0.3;
  const start = r() < 0.4;
  const cells = Array.from(
    { length: 10 },
    (_, b) => 300 + Math.round(r() * 2000) - (b > 7 ? 200 : 0)
  );
  const outs = Array.from({ length: 10 }, () => 300 + Math.round(r() * 900));
  const input: PlannerInput = {
    nowMs: T0 + Math.floor(r() * 96) * 900_000 + Math.floor(r() * 800_000),
    prices,
    roofW: prices.map((_, i) => (sunny ? Math.round(bell(i) * 3000 * r()) : 0)),
    dcW: prices.map((_, i) =>
      sunny && k % 3 === 0 ? Math.round(bell(i) * 600) : 0
    ),
    profile: {
      werkdag: Array.from({ length: 96 }, () => 150 + Math.round(r() * 900)),
      weekend: Array.from({ length: 96 }, () => 150 + Math.round(r() * 900)),
    },
    socPct: 5 + Math.round(r() * 95),
    socAgeMs: 0,
    houseNowW: r() < 0.5 ? null : Math.round(r() * 2500),
    devMinSocPct: pick([null, 10, 15]),
    ...(r() < 0.3 ? { exportPrices: prices.map(p => p * 0.3) } : {}),
    ...(cold && k % 2 === 0
      ? { chargeCeilingW: f => (f < 0.5 ? 1600 : 800) }
      : {}),
    ...(cold && k % 2 === 1
      ? {
          coldCellW: prices.map((_, i) => (i % 7 === 0 ? null : cells)),
          coldCellOutW: prices.map((_, i) => (i % 5 === 0 ? null : outs)),
          coldCapW: prices.map((_, i) => (i % 11 === 0 ? 900 : Infinity)),
        }
      : {}),
    ...(trade
      ? {
          trade: {
            w: pick([400, 800]),
            minEur: pick([0.01, 0.05]),
            ...(r() < 0.5 ? { keepReserve: true } : {}),
          },
        }
      : {}),
    ...(start ? { startAction: pick(STARTS) } : {}),
  };
  const config: PlannerConfig = {
    ...PLAN_B_CONFIG,
    battery: {
      ...PLAN_B_CONFIG.battery,
      pDisKw: pick([0.8, 1.1]),
      capKwh: pick([2.4, 4.8, 7.2]),
    },
    step: pick([0.02, 0.05]),
    fc: pick([0, 0.02, 0.05]),
    sw: pick([0, 0.01, 0.02]),
    noodSoc: pick([0.1, 0.3]),
    exportPen: pick([0, 0.1]),
    reserveKwh: r() < 0.15 ? 1 : 0,
  };
  return { input, config };
}

describe('0.5.6 (step 0): two value tables that take turns', () => {
  it('gives the plan of 0.5.5 on 300 random inputs, to the last digit', () => {
    let made = 0;
    const seen = { cold: 0, trade: 0, start: 0, fine: 0, coarse: 0 };
    for (let k = 0; k < 300; k++) {
      const { input, config } = randomCase(k);
      const now = planB(input, config);
      const then = planB055(input, config);
      expect(JSON.stringify(now), `case ${k}`).toBe(JSON.stringify(then));
      if (!now.safe) made++;
      if (input.chargeCeilingW || input.coldCellW) seen.cold++;
      if (input.trade) seen.trade++;
      if (input.startAction) seen.start++;
      if (config.step === 0.02) seen.fine++;
      else seen.coarse++;
    }
    // The cases are real plans, and every kind is among them.
    expect(made).toBeGreaterThan(250);
    for (const n of Object.values(seen)) expect(n).toBeGreaterThan(40);
  }, 300_000);
});

describe('0.5.6: the worth of the charge at the end (endFactor)', () => {
  it('absent and 0.9 give the same plan; another worth another end value', () => {
    for (let k = 0; k < 40; k++) {
      const { input, config } = randomCase(k);
      const none = planB(input, config);
      const given = planB(input, { ...config, endFactor: 0.9 });
      // 90 / 100, as the setting makes it.
      const pct = planB(input, { ...config, endFactor: 90 / 100 });
      expect(JSON.stringify(given)).toBe(JSON.stringify(none));
      expect(JSON.stringify(pct)).toBe(JSON.stringify(none));
    }
    const { input, config } = randomCase(3);
    const at = (endFactor: number) =>
      planB({ ...input, socPct: 80 }, { ...config, endFactor }).ref!;
    // Only self-consumption: the same end charge, worth 8/9 of it.
    expect(at(0.8).endKwh).toBe(at(0.9).endKwh);
    expect(at(0.9).endValueEur).toBeGreaterThan(0);
    expect(at(0.8).endValueEur).toBeCloseTo((at(0.9).endValueEur * 8) / 9, 12);
  });

  it('a lower worth leaves less in the battery at the end of the plan', () => {
    const prices = Array.from({ length: 96 }, (_, i) => (i < 48 ? 0.2 : 0.3));
    const input: PlannerInput = {
      nowMs: T0,
      prices,
      roofW: prices.map(() => 0),
      dcW: prices.map(() => 0),
      profile: {
        werkdag: Array<number>(96).fill(300),
        weekend: Array<number>(96).fill(300),
      },
      socPct: 90,
      socAgeMs: 0,
      houseNowW: null,
      devMinSocPct: 10,
    };
    const end = (endFactor: number) =>
      planB(input, { ...PLAN_B_CONFIG, noodSoc: 0.1, endFactor }).plan!.endKwh;
    expect(end(0.5)).toBeLessThanOrEqual(end(1.1));
  });
});
