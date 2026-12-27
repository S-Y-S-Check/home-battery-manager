import { describe, expect, it } from 'vitest';
import {
  DISCHARGE_DEFAULT_W,
  keepOldDefaults,
  OLD_DEFAULTS,
  plannerConfig,
  readPlanSettings,
  SETTING_DEFS,
  TRADE_DEFAULT_W,
} from './plan-settings';
import { PLAN_B_CONFIG, type PlannerConfig } from './planner';
import type { BlockAction } from './schedule';
import {
  strategyKey,
  strategyRows,
  strategyView,
  STRAT_VERSION,
  type StrategyDay,
} from './strategies';
import {
  TRADE_MIN_W,
  TRADE_SHARED_SAFE_W,
  tradeExec,
  tradeFor,
  tradeView,
  tradeWatts,
} from './trade';

/**
 * Owner, 17-12: "niet een vaste beperking, maar instelbaar net als
 * het ontlaadvermogen": the power of a sale to the grid is the setting
 * "Vermogen bij handelen" (`tradeW`, default 800 W). The fixed 800 W on a
 * shared group is gone: above it the page warns. What a battery on a
 * shared group with the default did before this setting, it does now.
 */

const TRADE: BlockAction = { kind: 'strategy', strategy: 'trade' };

/**
 * The cap before this setting (0.4.29 `tradePower`, 0.5.0 `tradeWatts`), as a
 * reference: the discharge power, at most what the device lets the app
 * ask, at most 800 W on a shared group.
 */
function before(
  dischargeW: number,
  deviceMaxW: number | null,
  shared: boolean
) {
  const dev = deviceMaxW !== null && deviceMaxW > 0 ? deviceMaxW : Infinity;
  const w = Math.min(dischargeW, dev);
  return Math.round(shared ? Math.min(w, 800) : w);
}

describe('the setting "Vermogen bij handelen"', () => {
  const def = SETTING_DEFS.find(d => d.id === 'tradeW')!;
  const dis = SETTING_DEFS.find(d => d.id === 'dischargeW')!;

  it('is a number in W next to the discharge power, with its bounds and 800 W', () => {
    expect(def).toMatchObject({
      group: dis.group,
      kind: 'number',
      unit: 'W',
      min: dis.min,
      max: dis.max,
      step: dis.step,
      sunpura: true,
      def: 800,
    });
    expect(TRADE_DEFAULT_W).toBe(DISCHARGE_DEFAULT_W);
    expect(def.fixed).toBeUndefined();
    const ids = SETTING_DEFS.map(d => d.id);
    expect(ids.indexOf('tradeW')).toBe(ids.indexOf('dischargeW') + 1);
  });

  it('old saved settings without it read 800 W; odd values the default', () => {
    // The owner's settings as kept since 0.4.8: only the discharge power.
    const kept = readPlanSettings({ dischargeW: 1100 });
    expect(kept.values.tradeW).toBe(800);
    expect(kept.changed).toEqual(['dischargeW']);
    expect(kept.notes).toEqual([]);
    expect(readPlanSettings(undefined).values.tradeW).toBe(800);
    expect(readPlanSettings({ tradeW: '1100' }).values.tradeW).toBe(1100);
    expect(readPlanSettings({ tradeW: null }).values.tradeW).toBe(800);
    expect(readPlanSettings({ tradeW: '' }).values.tradeW).toBe(800);
    for (const bad of [50, 20001, 'x', NaN, -800, {}]) {
      const r = readPlanSettings({ tradeW: bad });
      expect(r.values.tradeW, String(bad)).toBe(800);
      expect(r.notes, String(bad)).toEqual([
        'instelling tradeW ongeldig: standaard gebruikt',
      ]);
    }
    // Not an old default to keep: the default is the safe value.
    expect(OLD_DEFAULTS).not.toHaveProperty('tradeW');
    expect(keepOldDefaults({ dischargeW: 1100 })).toBeNull();
  });

  it('does not reach the planner itself', () => {
    const a = plannerConfig(readPlanSettings({}).values);
    const b = plannerConfig(readPlanSettings({ tradeW: 1500 }).values);
    expect(b).toEqual(a);
  });
});

describe('the power of a sale (tradeWatts)', () => {
  it('is the setting, at most the discharge power and the device', () => {
    expect(tradeWatts(800, 1100, null)).toBe(800);
    expect(tradeWatts(1100, 1100, null)).toBe(1100);
    expect(tradeWatts(500, 1100, 2400)).toBe(500);
    expect(tradeWatts(1500, 1100, null)).toBe(1100); // the discharge power
    expect(tradeWatts(1100, 1100, 700)).toBe(700); // the device
    expect(tradeWatts('1100', '1100', '900')).toBe(900);
    expect(tradeWatts(812.6, 1100, null)).toBe(813);
  });

  it('no sale without a setting or a discharge power; an odd device limit counts as unknown', () => {
    for (const bad of [null, undefined, 'x', '', 0, -800, NaN, Infinity, {}]) {
      expect(tradeWatts(bad, 1100, null), String(bad)).toBe(0);
      expect(tradeWatts(800, bad, null), String(bad)).toBe(0);
      expect(tradeWatts(800, 1100, bad), String(bad)).toBe(800);
    }
  });

  it('the plan and the execution use it, and never the group', () => {
    const setup = {
      tradeW: 1100,
      dischargeW: 1100,
      deviceMaxW: null,
      minEur: undefined,
      capKwh: 7.2,
      minSocPct: 10,
      reservePct: 30,
    };
    const t = tradeFor([TRADE], setup)!;
    expect(t.w).toBe(1100);
    expect(tradeExec(setup).tradeMaxW).toBe(1100);
    expect(tradeFor([TRADE], { ...setup, tradeW: 500 })!.w).toBe(500);
    expect(tradeExec({ ...setup, tradeW: 500 }).tradeMaxW).toBe(500);
    // A setting too low to be worth a write: no sale in the plan.
    expect(tradeFor([TRADE], { ...setup, tradeW: TRADE_MIN_W - 1 })).toBe(
      undefined
    );
    expect(tradeFor([TRADE], { ...setup, tradeW: 'x' })).toBeUndefined();
    expect(tradeExec({ ...setup, tradeW: 'x' }).tradeMaxW).toBe(0);
    // Without the strategy nothing, whatever the setting (the plan of 0.4.29).
    expect(tradeFor([null], { ...setup, tradeW: 1500 })).toBeUndefined();
  });

  it('with the default it is what it was before this setting on a shared group', () => {
    const v = readPlanSettings({ dischargeW: 1100 }).values; // The owner
    for (const dev of [null, 0, 600, 800, 1100, 2400]) {
      const now = tradeExec({
        tradeW: v.tradeW,
        dischargeW: v.dischargeW,
        deviceMaxW: dev,
        reservePct: 30,
      });
      expect(now.tradeMaxW, String(dev)).toBe(before(1100, dev, true));
      const plan = tradeFor([TRADE], {
        tradeW: v.tradeW,
        dischargeW: v.dischargeW,
        deviceMaxW: dev,
        minEur: v.tradeMinEur,
        capKwh: v.capKwh,
        minSocPct: v.minSocPct,
        reservePct: 30,
      })!;
      expect(plan.w, String(dev)).toBe(before(1100, dev, true));
    }
    // A group of its own: the same as before once the setting is the
    // discharge power.
    for (const dis of [800, 1100, 2400]) {
      expect(tradeWatts(dis, dis, null)).toBe(before(dis, null, false));
    }
  });
});

describe('the comparison of strategies keeps its days (strategyKey)', () => {
  const model = (c: PlannerConfig) => ({
    ...c.battery,
    reserveSoc: c.noodSoc,
    coldC: 10,
    coldW: 1600,
    chgTop: c.chgTop ?? [],
  });
  // As shadow.ts works it out: the setting, at most the discharge power.
  const keyNow = (raw: Record<string, unknown>): string => {
    const v = readPlanSettings(raw).values;
    const c = plannerConfig(v);
    const disW = Math.round(c.battery.pDisKw * 1000);
    return strategyKey(model(c), c, tradeWatts(v.tradeW, disW, null), null);
  };
  const keyBefore = (raw: Record<string, unknown>, shared: boolean) => {
    const c = plannerConfig(readPlanSettings(raw).values);
    const disW = Math.round(c.battery.pDisKw * 1000);
    return strategyKey(model(c), c, before(disW, null, shared), null);
  };

  it('the owner: shared group, 1 100 W discharge, default trade power: the same key', () => {
    const now = keyNow({ dischargeW: 1100 });
    expect(now).toBe(keyBefore({ dischargeW: 1100 }, true));
    // The trade power sits after the feed-in price and before the formula.
    expect(now.split('|').slice(-2)).toEqual(['800', '']);
    // A day kept under that key is read back as it was.
    const day: StrategyDay = {
      v: STRAT_VERSION,
      date: '2026-12-14',
      key: keyBefore({ dischargeW: 1100 }, true),
      quarters: 96,
      eur: { ems: 1, self: 2, self_charge: 3, trade: 0.5, none: 4, real: null },
      ownEur: 0,
    };
    const rows = strategyRows([
      { ts: 0, source: 'ems:strat', key: 'day', value: JSON.stringify(day) },
    ]);
    expect(rows.get('2026-12-14')?.key).toBe(now);
  });

  it('another power is another key: those days are worked out again', () => {
    expect(keyNow({ dischargeW: 1100, tradeW: 1100 })).not.toBe(
      keyNow({ dischargeW: 1100 })
    );
    // Above the discharge power: the same as at it.
    expect(keyNow({ dischargeW: 1100, tradeW: 1500 })).toBe(
      keyNow({ dischargeW: 1100, tradeW: 1100 })
    );
    // A group of its own sold at the discharge power before: with the
    // default now 800 W, so a 1 100 W install works its days out again.
    expect(keyNow({ dischargeW: 1100 })).not.toBe(
      keyBefore({ dischargeW: 1100 }, false)
    );
    expect(keyNow({ dischargeW: 1100, tradeW: 1100 })).toBe(
      keyBefore({ dischargeW: 1100 }, false)
    );
  });

  it('the card carries the warning, not a reason', () => {
    const v = strategyView([], 0, 30, 1100, { tradeWarn: true });
    expect(v).toMatchObject({ tradeW: 1100, tradeWarn: true });
    expect(v).not.toHaveProperty('tradeShared');
    expect(strategyView([], 0, 30, 800).tradeWarn).toBe(false);
    expect(PLAN_B_CONFIG.battery.pDisKw).toBe(1.1); // the scripts' value
  });
});

describe('what the page says (tradeView)', () => {
  it('warns above 800 W on a shared group only', () => {
    expect(TRADE_SHARED_SAFE_W).toBe(800);
    const at = (tradeW: unknown, shared: boolean, dischargeW: unknown = 1100) =>
      tradeView({ tradeW, dischargeW }, shared);
    expect(at(800, true)).toEqual({
      setW: 800,
      w: 800,
      dischargeW: 1100,
      safeW: 800,
      shared: true,
      warn: false,
      over: false,
    });
    expect(at(850, true).warn).toBe(true);
    expect(at(1100, true)).toMatchObject({ w: 1100, warn: true, over: false });
    expect(at(1100, false)).toMatchObject({ warn: false, over: false });
    // What it really sells counts: 1 500 W set, 800 W discharge power.
    expect(at(1500, true, 800)).toMatchObject({
      w: 800,
      warn: false,
      over: true,
    });
    expect(at(1500, true)).toMatchObject({ w: 1100, warn: true, over: true });
  });

  it('odd values: nothing sold, nothing to warn about', () => {
    for (const bad of [null, undefined, 'x', -5, NaN]) {
      const v = tradeView({ tradeW: bad, dischargeW: 1100 }, true);
      expect(v, String(bad)).toMatchObject({ setW: 0, w: 0, warn: false });
      expect(
        tradeView({ tradeW: 1100, dischargeW: bad }, true),
        String(bad)
      ).toMatchObject({ w: 0, dischargeW: 0, warn: false, over: false });
    }
    expect(tradeView({}, true)).toMatchObject({ w: 0, warn: false });
  });
});
