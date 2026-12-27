import { describe, expect, it } from 'vitest';
import { BATTERIES_KEY } from '../lib/ems/battery-set-read';
import { ID, USE_A, USE_B, USE_BOTH, world, type Options } from './set-world';

/**
 * 0.5.6: GET and PUT /batteries (which batteries the app uses, tab
 * Instellingen) and PUT /battery/limits, which now writes the charge
 * limits only to the batteries in use. The routes save a setting and read;
 * the only write to a battery is the existing one of the charge limits.
 */

type Handler = (args: {
  homey: unknown;
  body?: unknown;
}) => Promise<Record<string, unknown>>;

async function api(): Promise<Record<string, Handler>> {
  // As test/api-symbols.test.ts loads the app's api.ts.
  const file = 'api';
  const mod = (await import(`../${file}.ts`)) as unknown as {
    default?: Record<string, Handler>;
  } & Record<string, Handler>;
  return mod.default ?? mod;
}

function setup(o: Options = {}) {
  const x = world(o);
  const limits = { a: [] as number[][], b: [] as number[][] };
  const device = (
    which: 'a' | 'b',
    id: string,
    host: string
  ): Record<string, unknown> => ({
    getCapabilityValue: () => null,
    setSocLimits: async (min: number, max: number) =>
      void limits[which].push([min, max]),
    getData: () => ({ id }),
    getSettings: () => ({ host, port: 8080, secret: 'x' }),
  });
  const list = [
    device('a', 'data-a', '10.0.0.1'),
    ...(o.second ? [device('b', 'data-b', '10.0.0.2')] : []),
  ];
  let kicks = 0;
  const kick = x.service.kick.bind(x.service);
  x.service.kick = () => {
    kicks++;
    kick();
  };
  const homey = {
    app: { shadowService: x.service },
    settings: {
      get: (k: string) => x.settings.get(k),
      set: (k: string, v: unknown) => void x.settings.set(k, v),
    },
    drivers: {
      getDriver: () => ({
        getDevices: () => (o.listReversed ? [...list].reverse() : list),
      }),
    },
  };
  return { x, homey, limits, kicks: () => kicks };
}

describe('GET /batteries', () => {
  it('one battery: the list of one, and no set', async () => {
    const { homey } = setup();
    const r = await (await api()).getBatteries!({ homey });
    expect(r).toMatchObject({
      ok: true,
      stackMax: 3,
      base: { capKwh: 7.2, chargeW: 2400, dischargeW: 800 },
      view: null,
      live: { ok: true, why: null },
    });
    expect(r.list).toEqual([
      {
        id: ID.bat,
        name: 'Thuisaccu',
        use: true,
        stack: 1,
        capKwh: null,
        chargeW: null,
        dischargeW: null,
        available: true,
        socPct: 36,
      },
    ]);
  });

  it('a second one paired: listed, not in use', async () => {
    const { homey } = setup({ second: true });
    const r = await (await api()).getBatteries!({ homey });
    const list = r.list as Array<{ name: string; use: boolean }>;
    expect(list.map(b => [b.name, b.use])).toEqual([
      ['Thuisaccu', true],
      ['Tweede accu', false],
    ]);
    expect(r.view).toMatchObject({ set: false, paired: 2, inUse: 1 });
    // The address of a battery is not sent to the page.
    expect(JSON.stringify(r)).not.toMatch(/10\.0\.0\.|data-a|secret/);
  });

  it('without the plan service: unavailable', async () => {
    const r = await (await api()).getBatteries!({ homey: { app: {} } });
    expect(r).toEqual({ ok: false, error: 'unavailable' });
  });
});

describe('PUT /batteries', () => {
  it('takes the second battery into use: saved, a new plan, the totals back', async () => {
    const { x, homey, kicks } = setup({ second: true });
    const r = await (
      await api()
    ).putBatteries!({
      homey,
      body: {
        byId: {
          [ID.bat2]: { use: true, stack: 1, capKwh: 2.4, dischargeW: 800 },
        },
      },
    });
    expect(x.settings.get(BATTERIES_KEY)).toEqual({
      order: [ID.bat, ID.bat2],
      byId: {
        [ID.bat]: { use: true, stack: 1 },
        [ID.bat2]: { use: true, stack: 1, capKwh: 2.4, dischargeW: 800 },
      },
    });
    expect(kicks()).toBe(1);
    expect(r).toMatchObject({
      ok: true,
      live: { ok: false, why: 'many' },
      view: { set: true, inUse: 2, totals: { capKwh: 9.6, chargeW: 4800 } },
    });
  });

  it('a Master with 2 Slaves', async () => {
    const { homey } = setup();
    const r = await (
      await api()
    ).putBatteries!({
      homey,
      body: { byId: { [ID.bat]: { use: true, stack: 3 } } },
    });
    expect(r).toMatchObject({
      ok: true,
      live: { ok: false, why: 'stack' },
      view: { set: true, devices: 3, totals: { capKwh: 21.6, chargeW: 7200 } },
    });
  });

  it.each([
    ['one_needed', { byId: { [ID.bat]: { use: false } } }],
    ['invalid', { byId: { [ID.bat]: { use: true, stack: 5 } } }],
    ['invalid', 'x'],
    ['unknown', { byId: { other: { use: true } } }],
  ] as const)('refuses with %s and saves nothing', async (error, body) => {
    const { x, homey, kicks } = setup({ second: true });
    const r = await (await api()).putBatteries!({ homey, body });
    expect(r).toEqual({ ok: false, error });
    expect(x.settings.has(BATTERIES_KEY)).toBe(false);
    expect(kicks()).toBe(0);
  });

  it('in Live the steered battery cannot be swapped; a second one can be added', async () => {
    const { x, homey } = setup({ second: true, mode: 'live', saved: USE_A });
    const put = (await api()).putBatteries!;
    expect(
      await put({
        homey,
        body: { byId: { [ID.bat]: { use: false }, [ID.bat2]: { use: true } } },
      })
    ).toEqual({ ok: false, error: 'live' });
    expect(x.settings.get(BATTERIES_KEY)).toEqual(USE_A);
    const r = await put({
      homey,
      body: { byId: { [ID.bat2]: { use: true } } },
    });
    expect(r.ok).toBe(true);
  });

  it('Live left but its battery not handed back yet: no swap either', async () => {
    const { x, homey } = setup({ second: true, mode: 'live', saved: USE_A });
    for (let i = 0; i < 3; i++) await x.run();
    expect(x.w.a.mode).toBe('homey');
    x.settings.set('emsMode', 'shadow'); // the next plan run hands back
    const put = (await api()).putBatteries!;
    const swap = {
      byId: { [ID.bat]: { use: false }, [ID.bat2]: { use: true } },
    };
    expect(await put({ homey, body: swap })).toEqual({
      ok: false,
      error: 'owed',
    });
    expect(x.settings.get(BATTERIES_KEY)).toEqual(USE_A);
    await x.run();
    expect(x.w.a.mode).toBe('self');
    expect((await put({ homey, body: swap })).ok).toBe(true);
  });

  it('writes nothing to a battery', async () => {
    const { x, homey, limits } = setup({ second: true });
    await (
      await api()
    ).putBatteries!({
      homey,
      body: { byId: { [ID.bat2]: { use: true } } },
    });
    expect(x.w.a.writes).toEqual([]);
    expect(x.w.b!.writes).toEqual([]);
    expect(limits).toEqual({ a: [], b: [] });
  });
});

describe('PUT /battery/limits: only the batteries in use', () => {
  const body = { minSocPct: 15, maxSocPct: 95 };

  it('one battery: as before', async () => {
    const { homey, limits } = setup();
    const r = await (await api()).putBatteryLimits!({ homey, body });
    expect(r).toMatchObject({ ok: true });
    expect(limits).toEqual({ a: [[15, 95]], b: [] });
  });

  it.each([
    ['never saved: the first', {}, 'a'],
    ['the first in use', { saved: USE_A }, 'a'],
    ['the second in use', { saved: USE_B }, 'b'],
    [
      'the second in use, lists in opposite order',
      { saved: USE_B, listReversed: true },
      'b',
    ],
    [
      'the first in use, Homey lists the second first',
      { saved: USE_A, bFirst: true },
      'a',
    ],
  ] as const)('two paired, %s', async (_name, o, which) => {
    const { homey, limits } = setup({ second: true, ...o });
    const r = await (await api()).putBatteryLimits!({ homey, body });
    expect(r).toMatchObject({ ok: true });
    expect(limits[which]).toEqual([[15, 95]]);
    expect(limits[which === 'a' ? 'b' : 'a']).toEqual([]);
  });

  it('both in use: both', async () => {
    const { homey, limits } = setup({ second: true, saved: USE_BOTH });
    await (
      await api()
    ).putBatteryLimits!({ homey, body });
    expect(limits).toEqual({ a: [[15, 95]], b: [[15, 95]] });
  });

  it('two that cannot be told apart: nothing is written', async () => {
    const { homey, limits } = setup({ second: true, blind: true });
    const r = await (await api()).putBatteryLimits!({ homey, body });
    expect(r).toEqual({ ok: false, error: 'match' });
    expect(limits).toEqual({ a: [], b: [] });
  });
});
