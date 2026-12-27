import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startReserve } from '../lib/ems/reserve';
import { AMS, world } from './set-world';

/**
 * 0.7.2: the question about the backup outlet in the real answers of api.ts,
 * with the real plan service: for "Begin hier" and tab Sturing (GET
 * /ems/shadow), and for Instellen, Accu (GET /plan/settings).
 */

type Handler = (args: { homey: unknown }) => Promise<unknown>;
interface Reserve {
  pct: number;
  ask?: string;
  outage: { w: number; own: boolean; capKwh: number; minPct: number };
}
let api: Record<string, Handler>;
beforeEach(async () => {
  vi.resetModules();
  const file = 'api';
  const m = (await import(`../${file}.ts`)) as { default?: typeof api };
  api = m.default ?? (m as unknown as typeof api);
});

/** A user with these settings; `min`: the lower limit of his battery. */
async function user(settings: Record<string, unknown>, baseW: number | null) {
  const x = world({ mode: 'shadow' });
  for (const [k, v] of Object.entries(settings)) x.settings.set(k, v);
  await x.run();
  // What the nights of this house gave (usage.ts).
  Object.assign(x.service, { usage: { at: Infinity, view: { baseW } } });
  const battery = {
    getCapabilityValue: (id: string) => (id === 'battery_min_soc' ? 15 : 100),
    getSetting: () => null,
  };
  const status = x.service.status.bind(x.service);
  x.service.status = () => ({ ...status(), usage: { baseW } as never });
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
    drivers: { getDriver: () => ({ getDevices: () => [battery] }) },
  };
  const now = (await api.getEmsShadow!({ homey })) as {
    start: { steps: Array<{ id: string; done: boolean; ask?: true }> } | null;
    quick: { reserve: Reserve };
  };
  const sheet = (await api.getPlanSettings!({ homey })) as {
    reserve: Reserve;
    capStored: boolean | null;
  };
  return {
    step: now.start?.steps.find(s => s.id === 'numbers'),
    quick: now.quick.reserve,
    sheet: sheet.reserve,
    capStored: sheet.capStored,
  };
}
const fresh = (more: Record<string, unknown> = {}) => {
  const { plan, kept } = startReserve(null, null, false, 1)!;
  return { planSettings: { ...plan, ...more }, emsReserve: kept };
};

describe('the question about the backup outlet in the answers of the app', () => {
  it('a new installation: open in both, and what is left of the third step', async () => {
    const a = await user(fresh(), null);
    expect(a.step).toEqual({ id: 'numbers', done: false });
    expect(a.capStored).toBeNull(); // the capacity is still to choose
    for (const r of [a.quick, a.sheet])
      expect(r).toMatchObject({ pct: 0, ask: 'open' });
    const b = await user(fresh({ capKwh: 4.8 }), null);
    expect(b.step).toEqual({ id: 'numbers', done: false, ask: true });
    expect(b.sheet.outage.capKwh).toBe(4.8);
  });

  it('the hours go by this house and by the lower limit of its battery', async () => {
    const a = await user(fresh({ capKwh: 7.2 }), 190);
    for (const r of [a.quick, a.sheet])
      expect(r.outage).toMatchObject({ w: 190, own: true, capKwh: 7.2 });
    expect(a.sheet.outage.minPct).toBe(15);
    // The plan service reads it from Homey itself: 10 % in this world.
    expect(a.quick.outage.minPct).toBe(10);
    const b = await user(fresh({ capKwh: 7.2 }), null);
    expect(b.quick.outage).toMatchObject({ w: 100, own: false });
  });

  it('who had the app: his 30 %, and nothing asked', async () => {
    const { plan } = startReserve({ capKwh: 7.2 }, null, true, 1)!;
    const a = await user({ planSettings: plan }, 190);
    expect(a.step ?? { done: true }).toMatchObject({ done: true });
    for (const r of [a.quick, a.sheet]) {
      expect(r.pct).toBe(30);
      expect(r).not.toHaveProperty('ask');
    }
  });
});
