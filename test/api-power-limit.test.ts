import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AMS, world } from './set-world';

/**
 * 0.7.2: somebody with another brand fills in 800 W when he adds the battery,
 * and the plan goes on counting with the 2.400 W of an S2400. GET /ems/shadow
 * tells it, for "Moet ik iets doen?" (`setup.power`, lib/view/setup-facts.ts).
 */

type Handler = (args: { homey: unknown }) => Promise<unknown>;
let api: Record<string, Handler>;
beforeEach(async () => {
  vi.resetModules();
  const file = 'api';
  const m = (await import(`../${file}.ts`)) as { default?: typeof api };
  api = m.default ?? (m as unknown as typeof api);
});

/** `most`: the limits of each battery in Homey (W). */
async function power(plan: Record<string, unknown> | null, most: number[]) {
  const x = world({ mode: 'shadow' });
  if (plan) x.settings.set('planSettings', plan);
  else x.settings.delete('planSettings');
  await x.run();
  const batteries = most.map(w => ({
    getCapabilityValue: () => 10,
    getSetting: () => null,
    getSettings: () => ({ max_charge_power: w, max_discharge_power: 800 }),
  }));
  const homey = {
    app: {
      shadowService: x.service,
      solarService: null,
      recorderService: {
        storageHandle: () => x.s,
        backfillBrief: () => null,
        recorderBrief: () => null,
      },
    },
    settings: { get: (k: string) => x.settings.get(k) ?? null },
    clock: { getTimezone: () => AMS },
    i18n: { getLanguage: () => 'nl' },
    drivers: { getDriver: () => ({ getDevices: () => batteries }) },
  };
  const r = (await api.getEmsShadow!({ homey })) as {
    setup: { power?: unknown };
  };
  return r.setup.power;
}

describe('the plan uses more than the battery may do in Homey', () => {
  it('… is told once the numbers were chosen', async () => {
    const chosen = { capKwh: 5.12 };
    expect(await power(chosen, [800])).toEqual({
      kind: 'charge',
      asks: 2400,
      most: 800,
    });
    expect(await power({ ...chosen, chargeW: 800 }, [800])).toBeUndefined();
    expect(await power(chosen, [2400])).toBeUndefined();
    // Nothing chosen yet: that is the third step.
    expect(await power(null, [800])).toBeUndefined();
    // Two batteries: about which of them is not known.
    expect(await power(chosen, [800, 800])).toBeUndefined();
  });
});
