import { describe, expect, it, vi } from 'vitest';
import { BATTERY_MODEL_KEY } from '../ems/battery-models';
import { SUPPORT_KEY } from '../ems/battery-support';
import { LiveGate, SupportDesk, type SupportDevice } from './support-desk';

/**
 * 0.6.7: the tick for a battery the app was not tested with, kept with the
 * battery itself, and Live that may only be started after it.
 */

interface Bat extends SupportDevice {
  store: Record<string, unknown>;
}
function bat(
  id: string,
  settings: Record<string, unknown>,
  store: Record<string, unknown> = {}
): Bat {
  return {
    store,
    getName: () => `Thuisaccu ${id}`,
    getData: () => ({ id }),
    getSettings: () => settings,
    getStoreValue: k => store[k] ?? null,
    setStoreValue: async (k, v) => {
      await Promise.resolve();
      store[k] = v;
    },
  };
}
/** As a S2400 reports itself: the code of its network module. */
const SUNPURA = {
  brand: 'sunpura',
  model: 'GTSW0000',
  firmware: '1.4.9.9.9.3.8',
};

function desk(
  devices: SupportDevice[],
  settings: Record<string, unknown> = {},
  used: { id: string | null; stack: number } = { id: null, stack: 1 }
) {
  const error = vi.fn();
  const deps = {
    settings: () => ({ get: (k: string) => settings[k] ?? null }),
    devices: () => devices,
    inUse: () => used,
    language: () => 'nl' as const,
    appVersion: () => '0.6.7',
    now: () => Date.UTC(2026, 11, 22, 12),
    error,
  };
  return { d: new SupportDesk(deps), deps, settings, error };
}
const accept = (d: SupportDesk, model?: string) =>
  d.accept({
    accept: true,
    subject: model === undefined ? d.view()!.subject : `model:${model}`,
    ...(model === undefined ? {} : { model }),
  });

describe('the tested S2400 sees nothing of it', () => {
  it.each([
    ['chosen at Set up, Battery', SUNPURA, { [BATTERY_MODEL_KEY]: 'S2400' }],
    ['never chosen, 7.2 kWh saved', SUNPURA, { planSettings: { capKwh: 7.2 } }],
    [
      'saved before 0.5.6, which left the default capacity out',
      SUNPURA,
      { planSettings: { dischargeW: 1100 } },
    ],
    ['the device setting names it', { ...SUNPURA, model: 'S2400' }, {}],
  ])('%s', (_name, own, settings) => {
    const { d } = desk([bat('A', own)], settings);
    expect(d.liveRefusal()).toBeNull();
    expect(d.view()).toMatchObject({ status: 'tested', ask: false });
    expect(d.view()!.title).toBeUndefined();
  });

  it('while the app starts and the driver is not there yet: not yet, for any battery', () => {
    let ready = false;
    const d = new SupportDesk({
      ...desk([bat('A', { brand: 'lunergy' })]).deps,
      devices: () => {
        if (!ready) throw new Error('Driver Not Initialized: battery');
        return [];
      },
    });
    expect(d.liveRefusal()).toContain('Probeer het over een minuut opnieuw');
    expect(d.view()).toBeNull();
    // The driver is there, without a battery: Live waits for one, as before.
    ready = true;
    expect(d.liveRefusal()).toBeNull();
  });

  it('nothing saved at all, or only the tariff or the reserve: the model is not known', () => {
    // 0.6.9: the reserve set by its own card, with nothing stored before.
    const emsReserve = { prev: null, set: 50, atMs: 1, bare: 1 };
    for (const settings of [
      {},
      { planSettings: { exportEur: 0.03 } },
      { planSettings: { reservePct: 50 }, emsReserve },
      { planSettings: { reservePct: 50, exportEur: 0.03 }, emsReserve },
    ]) {
      const { d } = desk([bat('A', SUNPURA)], settings);
      expect(d.view()).toMatchObject({ reason: 'unknown', ask: true });
      // Choosing the S2400 is all it takes.
      expect(d.models().S2400).toMatchObject({ status: 'tested', ask: false });
    }
  });
});

describe('a battery that was not tested', () => {
  it('Live asks until the tick is kept, with date, model and version', async () => {
    const b = bat('A', SUNPURA);
    const { d } = desk([b], { [BATTERY_MODEL_KEY]: 'S4800' });
    expect(d.liveRefusal()).toContain('niet getest met een S4800');
    expect(await accept(d)).toMatchObject({ ok: true });
    expect(d.liveRefusal()).toBeNull();
    expect(b.store[SUPPORT_KEY]).toMatchObject({
      risk: {
        subject: 'model:S4800',
        status: 'untested',
        brand: 'sunpura',
        model: 'S4800',
        at: '2026-12-22T12:00:00.000Z',
        app: '0.6.7',
      },
    });
    // Read back after a restart of the app.
    expect(desk([b], { [BATTERY_MODEL_KEY]: 'S4800' }).d.liveRefusal()).toBe(
      null
    );
  });

  it('another untested model asks again, back to the S2400 does not', async () => {
    const b = bat('A', SUNPURA);
    const { d, settings } = desk([b], { [BATTERY_MODEL_KEY]: 'S4800' });
    await accept(d);
    settings[BATTERY_MODEL_KEY] = 'U6000';
    await d.modelChosen();
    expect(d.liveRefusal()).toContain('niet getest met een U6000');
    settings[BATTERY_MODEL_KEY] = 'S2400';
    await d.modelChosen();
    expect(d.liveRefusal()).toBeNull();
  });

  it('another brand is unsupported and asks as well', async () => {
    const { d } = desk([bat('A', { brand: 'lunergy' })]);
    expect(d.view()).toMatchObject({ status: 'unsupported', ask: true });
    expect(d.liveRefusal()).toContain('Lunergy');
    await accept(d);
    expect(d.liveRefusal()).toBeNull();
  });

  it('the model and the tick right after each other: both are kept', async () => {
    const b = bat('A', SUNPURA);
    const { d, settings } = desk([b]);
    settings[BATTERY_MODEL_KEY] = 'S4800';
    // Neither waits for the other, as the setting and the route.
    await Promise.all([d.modelChosen(), accept(d, 'S4800')]);
    expect(b.store[SUPPORT_KEY]).toMatchObject({
      model: 'S4800',
      risk: { subject: 'model:S4800' },
    });
  });

  it('takes only the tick for what the page showed', async () => {
    const b = bat('A', SUNPURA);
    const { d } = desk([b], { [BATTERY_MODEL_KEY]: 'S4800' });
    expect(await d.accept({ accept: true, subject: 'model:U6000' })).toEqual({
      ok: false,
      error: 'changed',
    });
    for (const body of [null, {}, { subject: 'model:S4800' }]) {
      expect(await d.accept(body)).toEqual({ ok: false, error: 'invalid' });
    }
    expect(await d.accept({ accept: true, model: 'X1' })).toEqual({
      ok: false,
      error: 'invalid',
    });
    expect(b.store).toEqual({});
    expect(d.liveRefusal()).not.toBeNull();
  });

  it('a tick that cannot be kept is no tick', async () => {
    const b = bat('A', SUNPURA);
    b.setStoreValue = async () => {
      throw new Error('full');
    };
    const { d, error } = desk([b], { [BATTERY_MODEL_KEY]: 'S4800' });
    expect(await accept(d)).toEqual({ ok: false, error: 'not_kept' });
    expect(error).toHaveBeenCalled();
    expect(d.liveRefusal()).not.toBeNull();
  });
});

// 0.7.1: "tested" is the S2400 with the firmware the app ran on.
describe('the firmware of a S2400', () => {
  const chosen = { [BATTERY_MODEL_KEY]: 'S2400' };

  it('not read yet: the tick, until the battery says it', () => {
    const own: Record<string, unknown> = { ...SUNPURA, firmware: undefined };
    const { d } = desk([bat('A', own)], chosen);
    expect(d.view()).toMatchObject({
      status: 'untested',
      reason: 'firmware',
      ask: true,
      badge: 'niet getest',
    });
    expect(d.liveRefusal()).toContain('welke firmware deze S2400 heeft');
    expect(d.models().S2400).toMatchObject({ badge: 'niet getest' });
    own.firmware = '1.4.9.9.9.3.8';
    expect(d.view()).toMatchObject({ status: 'tested', ask: false });
    expect(d.liveRefusal()).toBeNull();
  });

  it('another one: one tick, and it counts for that family', async () => {
    const own = { ...SUNPURA, firmware: '1.4.9.10.1' };
    const { d } = desk([bat('A', own)], chosen);
    expect(d.liveRefusal()).toContain('firmware van deze S2400');
    expect(await accept(d)).toMatchObject({ ok: true });
    expect(d.liveRefusal()).toBeNull();
    own.firmware = '1.4.9.10.2';
    expect(d.liveRefusal()).toBeNull();
    own.firmware = '1.9.3.10.5';
    expect(d.liveRefusal()).not.toBeNull();
  });
});

// 0.7.1: "Overig" at the pairing, and the S2400 later on the page.
describe('a battery of which the user said it is another brand', () => {
  const OTHER = { ...SUNPURA, brand: 'other' };
  const chosen = { [BATTERY_MODEL_KEY]: 'S2400' };
  const words = (d: SupportDesk): string =>
    JSON.stringify([d.view(), d.models(), d.list()]);

  it.each([
    ['paired with 0.7.1', { model: 'other', brand: 'other' }],
    [
      'paired before, with the tick of then',
      {
        model: 'other',
        risk: { subject: 'brand:other', at: '2026-12-22T12:00:00.000Z' },
      },
    ],
  ])('%s: never "tested", with a S2400 chosen later', async (_n, kept) => {
    const { d } = desk([bat('A', OTHER, { [SUPPORT_KEY]: kept })], chosen);
    await d.modelChosen();
    expect(d.view()).toMatchObject({ status: 'unsupported', reason: 'brand' });
    expect(d.models().S2400).toMatchObject({ badge: 'niet ondersteund' });
    expect(words(d)).not.toContain('"badge":"getest"');
  });

  it('a brand that nobody filled in: the chosen model tells it', () => {
    const { d } = desk([bat('A', OTHER)], chosen);
    expect(d.view()).toMatchObject({ status: 'tested', ask: false });
  });

  it('the brand in the settings of the battery in Homey counts from then on', async () => {
    const own = { ...SUNPURA };
    const b = bat('A', own);
    const { d } = desk([b], chosen);
    expect(d.view()!.status).toBe('tested');
    own.brand = 'other';
    await d.brandChosen('A', 'other');
    expect(d.view()!.status).toBe('unsupported');
    expect(b.store[SUPPORT_KEY]).toMatchObject({ brand: 'other' });
    own.brand = 'sunpura';
    await d.brandChosen('A', 'sunpura');
    expect(d.view()!.status).toBe('tested');
    // A battery that is not there, and a store that is full: no error here.
    await d.brandChosen('B', 'other');
    b.setStoreValue = async () => {
      throw new Error('full');
    };
    await expect(d.brandChosen('A', 'other')).resolves.toBeUndefined();
  });
});

describe('more batteries, or none', () => {
  const two = () => [
    bat('A', SUNPURA, { [SUPPORT_KEY]: { model: 'S2400' } }),
    bat('B', SUNPURA, { [SUPPORT_KEY]: { model: 'S4800' } }),
  ];

  it('the battery in use counts; not known which: every one', () => {
    expect(desk(two(), {}, { id: 'A', stack: 1 }).d.liveRefusal()).toBeNull();
    expect(desk(two(), {}, { id: 'B', stack: 1 }).d.liveRefusal()).toContain(
      'S4800'
    );
    expect(desk(two()).d.liveRefusal()).toContain('S4800');
    expect(desk(two()).d.view()).toBeNull();
  });

  it('the choice of Set up, Battery is about the battery in use only', () => {
    const plain = [bat('A', SUNPURA), bat('B', SUNPURA)];
    const { d } = desk(
      plain,
      { [BATTERY_MODEL_KEY]: 'S2400' },
      { id: 'A', stack: 1 }
    );
    expect(d.list().map(x => x.reason)).toEqual(['single', 'unknown']);
  });

  it('a Master with Slaves is not the tested battery', () => {
    const { d } = desk(
      [bat('A', SUNPURA)],
      { [BATTERY_MODEL_KEY]: 'S2400' },
      { id: null, stack: 2 }
    );
    expect(d.view()).toMatchObject({ status: 'untested', reason: 'parallel' });
  });

  it('without a battery: nothing to ask, the badges are still there', () => {
    const { d } = desk([]);
    expect(d.liveRefusal()).toBeNull();
    expect(d.view()).toBeNull();
    expect(d.models().S4800).toMatchObject({
      badge: 'niet getest',
      ask: false,
    });
    expect(d.models().S2400).toMatchObject({ badge: 'getest' });
  });

  it('a driver that is not there yet: nothing to show or to accept, and no Live', async () => {
    const { d } = desk([]);
    (d as unknown as { deps: { devices(): never } }).deps.devices = () => {
      throw new Error('Invalid Driver');
    };
    // Live is only asked to wait: which battery it is, is not known yet.
    expect(d.liveRefusal()).toContain('is net gestart');
    expect(d.list()).toEqual([]);
    expect(await d.accept({ accept: true, subject: 'x' })).toEqual({
      ok: false,
      error: 'no_battery',
    });
  });
});

// 0.7.2: the battery at the top of Vandaag and in the widget.
describe('which battery to draw', () => {
  const NONE = { model: null, name: null, units: null };
  const shape = (
    settings: Record<string, unknown>,
    raw: Record<string, unknown> = SUNPURA
  ) => desk([bat('A', raw)], settings).d.shape();

  it('the model and the modules of the user, also when only the capacity tells', () => {
    const three = { model: 'S2400', name: 'S2400', units: 3 };
    const planSettings = { capKwh: 7.2 };
    expect(shape({ planSettings })).toEqual(three);
    expect(shape({ planSettings, [BATTERY_MODEL_KEY]: 'S2400' })).toEqual(
      three
    );
    // Saved before 0.5.6: that kept only what differs from the default.
    expect(shape({ planSettings: { reservePct: 20 } })).toEqual(three);
    expect(shape({ planSettings, [BATTERY_MODEL_KEY]: 'S2400AC' })).toEqual({
      model: 'S2400AC',
      name: 'S2400 AC',
      units: 3,
    });
  });

  it('never a guess: the default is no answer, nor is another brand', () => {
    expect(shape({})).toEqual(NONE);
    expect(shape({ [BATTERY_MODEL_KEY]: 'S2400' })).toEqual(NONE);
    expect(
      shape({ planSettings: { capKwh: 7.2 } }, { ...SUNPURA, brand: 'aeg' })
    ).toEqual(NONE);
    expect(
      shape({ planSettings: { capKwh: 7 }, [BATTERY_MODEL_KEY]: 'S2400' })
    ).toEqual(NONE);
  });

  it('without a battery, or a driver that is not there yet: a plain cabinet', () => {
    const { d } = desk([], { planSettings: { capKwh: 7.2 } });
    expect(d.shape()).toEqual(NONE);
    (d as unknown as { deps: { devices(): never } }).deps.devices = () => {
      throw new Error('Invalid Driver');
    };
    expect(d.shape()).toEqual(NONE);
  });
});

describe('Help, System and the dump', () => {
  it('says the status, where the model comes from, and the tick', async () => {
    const b = bat('SN12345678', SUNPURA);
    const { d } = desk([b], { [BATTERY_MODEL_KEY]: 'S4800' });
    await accept(d);
    const [line] = d.list();
    expect(line).toMatchObject({
      name: 'Sunpura S4800',
      badge: 'niet getest',
      from: 'chosen',
      accepted: { app: '0.6.7' },
    });
    // The name of a battery of before 0.5.0 holds its serial.
    expect(JSON.stringify(line)).not.toContain('SN12345678');
    expect(d.dump('SN12345678')).toEqual({
      status: 'untested',
      reason: 'model',
      model: 'S4800',
      model_from: 'chosen',
      risk_accepted: { at: '2026-12-22T12:00:00.000Z', app_version: '0.6.7' },
    });
    expect(d.dump('other')).toBeNull();
  });
});

describe('LiveGate: only starting Live is refused', () => {
  const no = () => 'not tested';
  const yes = () => null;

  it('off and Shadow always work, Live waits for the tick', () => {
    const g = new LiveGate('shadow');
    expect(g.changed('off', no)).toBeNull();
    expect(g.changed('live', no)).toEqual({ back: 'off', why: 'not tested' });
    // Put back: that is the mode it was, so it passes.
    expect(g.changed('off', no)).toBeNull();
    expect(g.changed('shadow', no)).toBeNull();
    expect(g.changed('live', yes)).toBeNull();
  });

  it('Live that was on when the app started stays on', () => {
    const g = new LiveGate('live');
    expect(g.changed('live', no)).toBeNull();
    expect(g.refusal('live', no)).toBeNull();
    // Once switched off, starting again asks.
    expect(g.changed('shadow', no)).toBeNull();
    expect(g.changed('live', no)).toEqual({
      back: 'shadow',
      why: 'not tested',
    });
  });
});
