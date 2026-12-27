import { describe, expect, it } from 'vitest';
import { world } from '../../test/set-world';
import { isNotThere, WebApiError } from '../webapi/homey-web-api';
import { FORMULA_SEEN_META } from './energy-tax';
import { loadEnergyPrices, type EnergyPriceSource } from './shadow';

/**
 * 0.7.2: a dynamic contract, and nobody filled in a cost formula in Homey
 * Energie. What Homey answers then is not in Athom's docs; "not found" (as it
 * says of prices that are not published yet) made the app say that there are no
 * prices at all.
 */

const none = (status: number, text = 'NotFound: Not Found'): WebApiError =>
  new WebApiError(`GET /x/user-costs: HTTP ${status} (${text})`, status);

const day = (date: string) => {
  const from = Date.parse(`${date}T00:00:00+01:00`);
  return {
    interval: 15,
    pricesPerInterval: Array.from({ length: 96 }, (_, i) => ({
      periodStart: new Date(from + i * 900_000).toISOString(),
      value: 0.05 + (i % 40) / 400,
    })),
  };
};
const source = (costs: () => unknown): EnergyPriceSource => ({
  getDynamicElectricityUserCosts: async () => costs(),
  getDynamicElectricityPrices: async date => day(date),
});
const fail = (error: Error) => (): never => {
  throw error;
};

function user(costs: () => unknown) {
  const x = world({ mode: 'shadow' });
  const deps = (
    x.service as unknown as { deps: { energy?: () => EnergyPriceSource } }
  ).deps;
  deps.energy = () => source(costs);
  const run = async () => {
    await x.run();
    const s = x.service.status();
    return { code: s.errorCode, formula: s.hasFormula, route: s.routes?.price };
  };
  return { x, run, now: (f: () => unknown) => void (costs = f) };
}

describe('no cost formula in Homey Energie', () => {
  it('what counts as “there is none”', () => {
    expect([404, 500].map(s => isNotThere(none(s)))).toEqual([true, true]);
    expect(isNotThere(none(503, 'busy'))).toBe(false);
    expect(isNotThere(new Error('NotFound'))).toBe(false);
  });

  it('not found: the prices as they are, and that there is no formula', async () => {
    for (const status of [404, 500]) {
      const { run } = user(fail(none(status)));
      const r = await run();
      expect(r).toMatchObject({ code: null, formula: false });
      expect(r.route).toMatch(/^Homey Energie .*zonder formule/);
    }
  });

  it('any other error is still one', async () => {
    const { run } = user(fail(none(503, 'busy')));
    expect((await run()).route ?? '').not.toMatch(/^Homey Energie/);
    await expect(
      loadEnergyPrices(
        source(fail(none(404))),
        Date.parse('2026-12-14T09:00:00Z'),
        'Europe/Amsterdam'
      )
    ).rejects.toThrow('404');
  });

  // Without the tax in the prices the plan would be another one.
  it('not of who has a formula: that it is gone for a moment is a fault', async () => {
    const u = user(() => ({ mathExpression: '([[price]] + 0.1) * 1.21' }));
    expect(await u.run()).toMatchObject({ code: null, formula: true });
    expect(u.x.s.getMeta(FORMULA_SEEN_META)).not.toBeNull();
    u.now(fail(none(404)));
    const r = await u.run();
    expect(r.formula).toBe(true);
    expect(r.route ?? '').not.toMatch(/zonder formule/);
  });
});
