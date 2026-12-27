import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SupportDesk, type SupportDevice } from '../lib/homey/support-desk';
import { withZone } from '../lib/view/zone';
import { WIDGET_KINDS } from '../lib/widgets/view';
import { appClass } from './app-class';
import { MASTER, USE_B, world } from './set-world';

/**
 * 0.6.7: what the page gets about a tested or an untested battery (GET
 * /plan/settings, /ems/shadow and /recorder/status) and the route that
 * keeps the tick.
 */

type Handler = (args: {
  homey: unknown;
  body?: unknown;
}) => Promise<Record<string, unknown>>;

async function api(): Promise<Record<string, Handler>> {
  const file = 'api';
  const mod = (await import(`../${file}.ts`)) as unknown as {
    default?: Record<string, Handler>;
  } & Record<string, Handler>;
  return mod.default ?? mod;
}

function setup(settings: Record<string, unknown>, withDesk = true) {
  const store: Record<string, unknown> = {};
  const battery = {
    getName: () => 'Thuisaccu',
    getData: () => ({ id: 'A' }),
    getSettings: () => ({
      brand: 'sunpura',
      model: 'GTSW0000',
      firmware: '1.4.9.9.9.3.8',
    }),
    getStoreValue: (k: string) => store[k] ?? null,
    setStoreValue: async (k: string, v: unknown) => void (store[k] = v),
    getCapabilityValue: () => null,
  } as SupportDevice;
  const get = (k: string): unknown => settings[k] ?? null;
  const supportDesk = new SupportDesk({
    settings: () => ({ get }),
    devices: () => [battery],
    inUse: () => ({ id: null, stack: 1 }),
    language: () => 'nl',
    appVersion: () => '0.6.7',
    now: () => Date.UTC(2026, 11, 22),
    error: () => undefined,
  });
  return {
    store,
    homey: {
      app: withDesk ? { supportDesk } : {},
      settings: { get },
      i18n: { getLanguage: () => 'nl' },
      clock: { getTimezone: () => 'Europe/Amsterdam' },
      drivers: { getDriver: () => ({ getDevices: () => [battery] }) },
    },
  };
}
interface PlanAnswer {
  model: string | null;
  support: {
    now: { status: string; ask: boolean } | null;
    models: Record<string, { badge: string; ask: boolean }>;
  } | null;
}

describe('the answers for the page', () => {
  it('GET /plan/settings: a badge for every choice, and the battery now', async () => {
    const { homey } = setup({ batteryModel: 'S2400' });
    const r = (await (
      await api()
    ).getPlanSettings!({ homey })) as unknown as PlanAnswer;
    expect(
      Object.fromEntries(
        Object.entries(r.support!.models).map(([id, v]) => [id, v.badge])
      )
    ).toEqual({
      S2400: 'getest',
      S2400AC: 'niet getest',
      S4800: 'niet getest',
      U6000: 'niet getest',
      U6000ACPRO: 'niet getest',
      U8000AC: 'niet getest',
      other: 'niet getest',
    });
    expect(r.support!.now).toMatchObject({ status: 'tested', ask: false });
  });

  // 0.7.2: the most the app may ask of the battery, by its settings in Homey.
  it('the powers of the battery in Homey; not with two of them', async () => {
    const { homey } = setup({});
    const powers = async () =>
      (await (await api()).getPlanSettings!({ homey })).powers;
    expect(await powers()).toEqual({ chargeW: 800, dischargeW: 800 });
    const [one] = homey.drivers.getDriver().getDevices();
    one!.getSettings = () => ({
      brand: 'sunpura',
      max_charge_power: 2400,
      max_discharge_power: 1000,
    });
    expect(await powers()).toEqual({ chargeW: 2400, dischargeW: 1000 });
    homey.drivers.getDriver = () => ({ getDevices: () => [one!, one!] });
    expect(await powers()).toBe(null);
    homey.drivers.getDriver = () => ({ getDevices: () => [] });
    expect(await powers()).toBe(null);
  });

  it('the model of the pairing is the one the page shows', async () => {
    const { homey, store } = setup({});
    store.support = { model: 'S4800' };
    const r = (await (
      await api()
    ).getPlanSettings!({ homey })) as unknown as PlanAnswer;
    expect(r.model).toBe('S4800');
  });

  it('a guess only from a capacity that was saved, not from the default', async () => {
    const guess = async (settings: Record<string, unknown>) =>
      (await (await api()).getPlanSettings!({ homey: setup(settings).homey }))
        .modelGuess;
    expect(await guess({})).toEqual([]);
    // Only the tariff was saved (tab Prijzen en kosten).
    expect(await guess({ planSettings: { salderingEnd: 2027 } })).toEqual([]);
    expect(await guess({ planSettings: { capKwh: 7.2 } })).toEqual(['S2400']);
    // Settings from before 0.5.6 kept only what differs from the default.
    expect(await guess({ planSettings: { reservePct: 20 } })).toEqual([
      'S2400',
    ]);
  });

  it('GET /ems/shadow: whether Live asks for the tick', async () => {
    const a = await api();
    const s4800 = setup({ batteryModel: 'S4800' });
    expect((await a.getEmsShadow!({ homey: s4800.homey })).support).toEqual(
      expect.objectContaining({ ask: true, badge: 'niet getest' })
    );
    const s2400 = setup({ batteryModel: 'S2400' });
    expect((await a.getEmsShadow!({ homey: s2400.homey })).support).toEqual(
      expect.objectContaining({ ask: false, badge: 'getest' })
    );
    expect(
      (await a.getEmsShadow!({ homey: setup({}, false).homey })).support
    ).toBeNull();
  });
});

// 0.7.2: the battery at the top of Vandaag, with its own modules.
describe('the battery that is drawn', () => {
  const SAVED = { batteryModel: 'S2400', planSettings: { capKwh: 7.2 } };
  const S2400 = { model: 'S2400', name: 'S2400', units: 3 };

  it('GET /ems/shadow: its model and its modules, or that nobody knows', async () => {
    const a = await api();
    const of = async (x: { homey: unknown }) =>
      (await a.getEmsShadow!({ homey: x.homey })).battery;
    expect(await of(setup(SAVED))).toEqual(S2400);
    expect(await of(setup({}))).toEqual({
      model: null,
      name: null,
      units: null,
    });
    expect(await of(setup(SAVED, false))).toBeNull();
  });

  it('the widget "Thuisaccu nu" gets the same one', async () => {
    const App = appClass<{ widgetData(kind: string): Promise<unknown> }>({
      './lib/view/zone': { withZone },
      './lib/widgets/view': {
        WIDGET_KINDS,
        widgetLang: () => 'nl',
        batteryWidget: (i: { shape: unknown }) => ({ shape: i.shape }),
      },
      './lib/diag/mem-probe': {
        memProbe: { runAsync: (_: string, f: () => unknown) => f() },
      },
    });
    const { homey } = setup(SAVED);
    const app = Object.assign(new App(), {
      homey,
      supportDesk: homey.app.supportDesk,
      error: () => undefined,
    });
    expect(await app.widgetData('battery')).toMatchObject({ shape: S2400 });
  });
});

describe('POST /battery/support', () => {
  it('keeps the tick with the battery and answers what counts now', async () => {
    const { homey, store } = setup({ batteryModel: 'S4800' });
    const r = await (
      await api()
    ).postBatterySupport!({
      homey,
      body: { accept: true, subject: 'model:S4800' },
    });
    expect(r).toMatchObject({ ok: true, support: { ask: false } });
    expect(store.support).toMatchObject({ risk: { app: '0.6.7' } });
  });

  it('is in the manifest, for who is logged in only', () => {
    const compose = JSON.parse(
      readFileSync('.homeycompose/app.json', 'utf8')
    ) as { api: Record<string, object> };
    expect(compose.api.postBatterySupport).toEqual({
      method: 'POST',
      path: '/battery/support',
    });
  });
});

describe('batteryInUse of the plan service', () => {
  it('nothing known before the first run, then the battery in use', async () => {
    const x = world({ second: true, saved: USE_B });
    expect(x.service.batteryInUse()).toEqual({ id: null, stack: 1 });
    await x.run();
    expect(x.service.batteryInUse()).toEqual({ id: 'data-b', stack: 1 });
  });

  it('tells a Master with Slaves', async () => {
    const x = world({ saved: MASTER });
    await x.run();
    expect(x.service.batteryInUse().stack).toBeGreaterThan(1);
  });
});
