import { describe, expect, it } from 'vitest';

/**
 * 0.5.6: GET /plan/settings carries the switch "Slim
 * verbruiksprofiel" for tab Instellingen (`profile.smart`); the page saves
 * it as the app setting `profileOptions`. On unless switched off.
 */

type Handler = (args: { homey: unknown }) => Promise<Record<string, unknown>>;

async function planSettings(
  stored: Record<string, unknown>
): Promise<Record<string, unknown>> {
  // As test/api-symbols.test.ts loads api.ts.
  const file = 'api';
  const api = (await import(`../${file}.ts`)) as unknown as {
    default?: Record<string, Handler>;
  } & Record<string, Handler>;
  const getPlanSettings = (api.default ?? api).getPlanSettings!;
  const homey = {
    app: { shadowService: null },
    settings: { get: (k: string) => stored[k] },
    drivers: {
      getDriver: () => ({ getDevices: () => [] }),
    },
  };
  return getPlanSettings({ homey });
}

describe('GET /plan/settings: the switch "Slim verbruiksprofiel"', () => {
  it('is on when nothing is stored, next to the settings as they were', async () => {
    const r = await planSettings({});
    expect(r.profile).toEqual({ smart: true });
    expect(Array.isArray(r.defs)).toBe(true);
    expect(r.changed).toEqual([]);
  });

  it('0.6.7: says whether the capacity was chosen, in the same answer', async () => {
    const chosen = async (stored?: unknown) =>
      (await planSettings({ planSettings: stored })).capStored;
    expect(await chosen()).toBe(null);
    expect(await chosen({ chargeW: 2000 })).toBe(false);
    expect(await chosen({ capKwh: 7.2 })).toBe(true);
  });

  it('follows the stored app setting profileOptions', async () => {
    expect(
      (await planSettings({ profileOptions: { smart: false } })).profile
    ).toEqual({ smart: false });
    expect(
      (await planSettings({ profileOptions: { smart: true } })).profile
    ).toEqual({ smart: true });
  });
});
