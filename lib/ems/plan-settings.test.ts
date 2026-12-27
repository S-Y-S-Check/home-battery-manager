import { describe, expect, it } from 'vitest';
import {
  changedText,
  plannerConfig,
  readPlanSettings,
  SETTING_DEFS,
  withDeviceLimits,
  keepOldDefaults,
  NEAR_FULL,
} from './plan-settings';
import { PLAN_B_CONFIG } from './planner';

describe('plan settings (0.3.3)', () => {
  it('defaults are the script’s numbers: the plan stays as ems-plan-b', () => {
    const r = readPlanSettings(undefined);
    expect(r.changed).toEqual([]);
    expect(r.notes).toEqual([]);
    // Only the solar factor differs: the own forecast is measured already;
    // 0.4.8: and the discharge power, 800 W (the factory value); 0.4.27: and
    // the charging near full, as measured on 04-12 and 07-12.
    expect(plannerConfig(r.values)).toEqual({
      ...PLAN_B_CONFIG,
      battery: { ...PLAN_B_CONFIG.battery, pDisKw: 0.8 },
      solarFactor: 1,
      chgTop: NEAR_FULL,
    });
    expect(r.values).toMatchObject({
      capKwh: 7.2,
      minSocPct: 10,
      chargeW: 2400,
      dischargeW: 800,
      etaCPct: 91,
      ownW: 37,
      minProfitEur: 0.02,
      reservePct: 30,
      salderingEnd: '2027-01-01',
      exportEur: 0.05,
      coldC: 10,
      coldW: 1600,
    });
  });

  it('takes what the user changed, also as text, and says what differs', () => {
    const r = readPlanSettings({
      minProfitEur: 0.03,
      reservePct: '20',
      solarPct: 90,
      capKwh: 7.2, // the default: not a change
    });
    expect(r.changed).toEqual(['solarPct', 'minProfitEur', 'reservePct']);
    const c = plannerConfig(r.values);
    expect(c.fc).toBe(0.03);
    expect(c.noodSoc).toBe(0.2);
    expect(c.solarFactor).toBe(0.9);
    expect(changedText(r)).toBe(
      'solarPct=90 · minProfitEur=0.03 · reservePct=20'
    );
  });

  it('keeps the default for a value it cannot use, and names it', () => {
    const r = readPlanSettings({
      capKwh: -1,
      salderingEnd: '2027-13-45',
      chargeW: 'veel',
      other: 5,
    });
    expect(r.changed).toEqual([]);
    expect(r.notes).toEqual([
      'instelling capKwh ongeldig: standaard gebruikt',
      'instelling chargeW ongeldig: standaard gebruikt',
    ]);
    expect(r.values.capKwh).toBe(7.2);
  });

  it('ignores a stored lower and upper limit (0.3.6: fixed)', () => {
    const r = readPlanSettings({ minSocPct: 30, maxSocPct: 95, ownW: 30 });
    expect(r.values.minSocPct).toBe(10);
    expect(r.values.maxSocPct).toBe(100);
    expect(r.changed).toEqual(['ownW']);
    expect(r.notes).toEqual([]);
    const fixed = SETTING_DEFS.filter(d => d.fixed).map(d => d.id);
    // 0.4.2: the end of net metering is information only (owner, 10-12).
    expect(fixed).toEqual(['minSocPct', 'maxSocPct', 'salderingEnd']);
    // 0.3.9: no "hard limit" line at the upper limit (the
    // Sunpura Plus app has an upper limit only inside its schedules).
    const sunpura = SETTING_DEFS.filter(d => d.sunpura).map(d => d.id);
    // The On Grid Output also limits the power of a sale.
    expect(sunpura).toEqual(['minSocPct', 'chargeW', 'dischargeW', 'tradeW']);
    // 0.3.9: a slider for the backup reserve (the limits have one on the
    // page as device values); the capacity's default named in words.
    // 0.4.2: also the solar share and both efficiencies.
    expect(SETTING_DEFS.filter(d => d.slider).map(d => d.id)).toEqual([
      'solarPct',
      'etaCPct',
      'etaDPct',
      'reservePct',
    ]);
    expect(SETTING_DEFS.filter(d => d.defText).map(d => d.id)).toEqual([
      'capKwh',
    ]);
  });

  it('takes the lower and upper limit from the battery device (0.3.7)', () => {
    const v = readPlanSettings(undefined).values;
    expect(withDeviceLimits(v, 20, 90)).toMatchObject({
      minSocPct: 20,
      maxSocPct: 90,
    });
    const c = plannerConfig(withDeviceLimits(v, 20, 90)).battery;
    expect([c.minSoc, c.maxSoc]).toEqual([0.2, 0.9]);
    // Missing or odd values keep the defaults; upper stays above lower.
    expect(withDeviceLimits(v, null, null)).toEqual(v);
    expect(withDeviceLimits(v, NaN, 150)).toEqual(v);
    expect(withDeviceLimits(v, 50, 40)).toMatchObject({
      minSocPct: 50,
      maxSocPct: 100,
    });
    expect(v.minSocPct).toBe(10); // the input is not changed
  });

  it('maps every battery value onto the planner', () => {
    const r = readPlanSettings({
      capKwh: 10,
      chargeW: 3000,
      dischargeW: 2000,
      etaCPct: 90,
      etaDPct: 92,
      ownW: 20,
      switchEur: 0.02,
      storeSunEur: 0.05,
      salderingEnd: '2027-07-01',
      exportEur: 0.07,
    });
    expect(plannerConfig(r.values).battery).toEqual({
      ...PLAN_B_CONFIG.battery,
      capKwh: 10,
      pChgKw: 3,
      pDisKw: 2,
      etaC: 0.9,
      etaD: 0.92,
      ownW: 20,
    });
    const c = plannerConfig(r.values);
    expect([c.sw, c.exportPen, c.salderingEnd, c.exportEur]).toEqual([
      0.02,
      0.05,
      '2027-01-01', // 0.4.2: fixed, a stored date is ignored
      0.07,
    ]);
  });

  it('has one definition per id, each default within its own bounds', () => {
    const ids = SETTING_DEFS.map(d => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of SETTING_DEFS) {
      if (d.kind !== 'number') continue;
      expect(d.def as number).toBeGreaterThanOrEqual(d.min!);
      expect(d.def as number).toBeLessThanOrEqual(d.max!);
    }
  });
});

describe('0.4.8: a changed default keeps what an install used', () => {
  it('writes the old discharge power in once, when it was never set', () => {
    expect(keepOldDefaults(undefined)).toEqual({ dischargeW: 1100 });
    expect(keepOldDefaults({ ownW: 36 })).toEqual({
      ownW: 36,
      dischargeW: 1100,
    });
    expect(keepOldDefaults({ dischargeW: '' })).toEqual({ dischargeW: 1100 });
    expect(keepOldDefaults({ dischargeW: 800 })).toBeNull();
    const kept = keepOldDefaults({ etaCPct: 83 })!;
    expect(readPlanSettings(kept).values.dischargeW).toBe(1100);
    expect(readPlanSettings(kept).changed).toContain('dischargeW');
  });
});

describe('0.5.6: the worth of the remaining charge (endValuePct)', () => {
  // Release gate (criterion 8): the page shows a def with `offer: 'tune'`
  // only when `tune.settings[id].offer` is true or its stored value is not
  // the default. Covered by test/settings/tune-page.test.ts ("a number the
  // app checks itself has no field until it matters").

  it('with the default the planner gets no endFactor: the plan as before', () => {
    const def = SETTING_DEFS.find(d => d.id === 'endValuePct')!;
    expect(def).toMatchObject({
      group: 'plan',
      unit: '%',
      def: 90,
      min: 50,
      max: 110,
      offer: 'tune',
    });
    // The only setting that waits for the recalculation to offer it.
    expect(SETTING_DEFS.filter(d => d.offer).map(d => d.id)).toEqual([
      'endValuePct',
    ]);
    expect('endFactor' in plannerConfig(readPlanSettings({}).values)).toBe(
      false
    );
    const same = readPlanSettings({ endValuePct: 90 });
    expect(same.changed).toEqual([]);
    expect('endFactor' in plannerConfig(same.values)).toBe(false);
  });

  it('another value goes to the planner as a share, and is named', () => {
    const r = readPlanSettings({ endValuePct: '80' });
    expect(r.changed).toEqual(['endValuePct']);
    expect(plannerConfig(r.values).endFactor).toBe(0.8);
    expect(changedText(r)).toBe('endValuePct=80');
    expect(
      plannerConfig(readPlanSettings({ endValuePct: 105 }).values)
    ).toMatchObject({ endFactor: 1.05 });
    // Out of bounds: the default, and said so.
    const odd = readPlanSettings({ endValuePct: 20 });
    expect(odd.values.endValuePct).toBe(90);
    expect(odd.notes).toHaveLength(1);
  });
});
