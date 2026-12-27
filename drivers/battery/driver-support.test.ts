import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadHomeyClass } from '../../test/plug-device';
import jetSingleUnit from '../../test/fixtures/jet-single-unit.json';
import { AeccSimulator, type Scenario } from '../../test/sim/aecc-simulator';
import { settingsFrom } from '../../lib/homey/device-settings';
import type { PairListDevice } from './driver-pairing';

/**
 * 0.6.7: adding a battery the app was not tested with: the real driver.ts
 * on a stand-in for Homey, with the scripts of its two pages. A tested
 * S2400 goes straight on; every other one passes a page with a tick.
 */

type Handler = (data?: unknown) => Promise<unknown>;
interface TestDriver {
  homey: unknown;
  onPair(session: {
    setHandler(name: string, fn: Handler): void;
  }): Promise<void>;
}

let sim: AeccSimulator;
let handlers: Record<string, Handler>;

/** The battery of the fixture, with this firmware. */
const withFirmware = (version: string): Scenario =>
  JSON.parse(
    JSON.stringify(jetSingleUnit).replace(/1\.4\.9\.[\d.]+/g, version)
  ) as Scenario;

beforeEach(async () => {
  // 0.7.1: the firmware the app really ran on.
  sim = await AeccSimulator.start({ scenario: withFirmware('1.4.9.9.9.3.8') });
  class FakeDriver {
    log = (): void => undefined;
    error = (): void => undefined;
    getDevices = (): unknown[] => [];
    getDiscoveryStrategy = () => ({
      getDiscoveryResults: () => ({
        a: {
          address: '192.0.2.7',
          txt: { s_sn: 'AAA', s_ip: '127.0.0.1', s_port: String(sim.port) },
        },
      }),
    });
  }
  const Driver = await loadHomeyClass<TestDriver>('drivers/battery/driver.ts', {
    Driver: FakeDriver,
  });
  const driver = new Driver();
  driver.homey = {
    manifest: { version: '0.6.7' },
    drivers: { getDriver: () => ({ getDevices: () => [] }) },
    __: (text: { nl: string }) => text.nl,
  };
  handlers = {};
  await driver.onPair({ setHandler: (name, fn) => void (handlers[name] = fn) });
  await handlers.list_devices!();
  await handlers.list_devices_selection!([{ data: { id: 'AAA' } }]);
});
afterEach(async () => {
  await sim.stop();
});

/** A pairing page: its script on small stand-ins for the DOM and Homey. */
class El {
  hidden = false;
  disabled = false;
  checked = false;
  textContent = '';
  value = '';
  options: El[] = [];
  classes = new Set<string>();
  on: Record<string, () => unknown> = {};
  classList = {
    add: (...c: string[]) => c.forEach(x => this.classes.add(x)),
    remove: (...c: string[]) => c.forEach(x => this.classes.delete(x)),
    toggle: (c: string, on: boolean) =>
      void (on ? this.classes.add(c) : this.classes.delete(c)),
  };
  addEventListener(type: string, fn: () => unknown): void {
    this.on[type] = fn;
  }
  appendChild(o: El): void {
    this.options.push(o);
  }
}
const fails = new Set<number>();
async function page(view: string) {
  const html = readFileSync(path.join(__dirname, `pair/${view}.html`), 'utf8');
  const els = new Map<string, El>();
  for (const [tag, id] of html.matchAll(/<\w+[^>]*?\bid="([\w-]+)"[^>]*>/g)) {
    const el = new El();
    el.hidden = /\shidden\b/.test(tag);
    el.disabled = /\sdisabled\b/.test(tag);
    el.value = /\bvalue="([^"]*)"/.exec(tag)?.[1] ?? '';
    els.set(id!, el);
  }
  const brand = els.get('brand');
  for (const [, value, text] of html.matchAll(
    /<option value="(\w+)"[^>]*>([^<]*)</g
  )) {
    const o = new El();
    o.value = value!;
    o.textContent = text!;
    brand?.options.push(o);
  }
  const shown: string[] = [];
  const created: PairListDevice[] = [];
  const alerts: string[] = [];
  const get = (id: string): El => {
    const el = els.get(id);
    if (!el) throw new Error(`no element ${id}`);
    return el;
  };
  runInNewContext(/<script[^>]*>([\s\S]*)<\/script>/.exec(html)![1]!, {
    document: { getElementById: get, createElement: () => new El() },
    Array,
    Number,
    Error,
    Homey: {
      __: (key: string) => key,
      emit: async (name: string, data?: unknown) => handlers[name]!(data),
      showView: (v: string) => void shown.push(v),
      alert: (t: string) => void alerts.push(t),
      createDevice: async (d: PairListDevice) => {
        // As Homey: only what the page itself hands over.
        if (fails.has(created.length + shown.length)) throw new Error('busy');
        created.push(d);
        return d;
      },
      done: () => void shown.push(`added ${created.length}`),
    },
  });
  await settle();
  return { el: get, shown, alerts, created };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

/** Chooses on the first page; the views it went to. */
async function choose(
  brand: 'sunpura' | 'other',
  model = ''
): Promise<string[]> {
  const p = await page('choose_brand');
  p.el('brand').value = brand;
  p.el('brand').on.change!();
  if (brand === 'other') p.el('other-brand').value = model;
  else p.el('model-list').value = model;
  await p.el('btn-next').on.click!();
  expect(p.alerts).toEqual([]);
  return p.shown;
}
const added = async (): Promise<PairListDevice> =>
  ((await handlers.chosen_devices!()) as PairListDevice[])[0]!;

describe('the page with the brand and the model', () => {
  it('0.7.2: Sunpura or another brand; no names nobody tested', async () => {
    const p = await page('choose_brand');
    expect(p.el('brand').options.map(o => o.value)).toEqual([
      'sunpura',
      'other',
    ]);
    expect(p.el('option-other').textContent).toBe('pair.brand.other');
    for (const lang of ['nl', 'en']) {
      const t = JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
        pair: { brand: Record<string, string> };
      };
      expect(t.pair.brand.other).toMatch(/\((niet getest|not tested)\)$/);
    }
  });

  it('says behind every model whether it was tested', async () => {
    const p = await page('choose_brand');
    expect(p.el('model-list').options.map(o => o.textContent)).toEqual([
      'pair.brand.pick_model',
      'S2400 (getest)',
      'S2400 AC (niet getest)',
      'S4800 (niet getest)',
      'U6000 (niet getest)',
      'U6000 AC Pro (niet getest)',
      'U8000 AC (niet getest)',
      'pair.brand.model_other (niet getest)',
    ]);
  });

  it('the list of models for a Sunpura, a name for another brand', async () => {
    const p = await page('choose_brand');
    const seen = (): boolean[] => [
      !p.el('model-list-group').hidden,
      !p.el('other-group').hidden,
    ];
    expect(seen()).toEqual([false, false]);
    p.el('brand').value = 'sunpura';
    p.el('brand').on.change!();
    expect(seen()).toEqual([true, false]);
    p.el('brand').value = 'other';
    p.el('brand').on.change!();
    expect(seen()).toEqual([false, true]);
  });

  // 0.7.2: both stood on 800 W for every battery; whoever left that had a
  // battery that charged at a third of what the plan counted with.
  it('fills in the powers of the maker, until somebody types one', async () => {
    const p = await page('choose_brand');
    const powers = (): unknown[] => [
      p.el('max-charge').value,
      p.el('max-discharge').value,
    ];
    const pick = (id: string, value: string): void => {
      p.el(id).value = value;
      p.el(id).on.change!();
    };
    expect(p.el('power-group').hidden).toBe(true);
    pick('brand', 'sunpura');
    expect(p.el('power-group').hidden).toBe(false);
    expect(powers()).toEqual([800, 800]);
    pick('model-list', 'S2400');
    expect(powers()).toEqual([2400, 800]);
    // The maker says 3500 W: no more than the app ever commands.
    pick('model-list', 'U6000');
    expect(powers()).toEqual([2400, 800]);
    // Nothing stated, or not known: as before.
    pick('model-list', 'S2400AC');
    expect(powers()).toEqual([2400, 800]);
    pick('model-list', 'other');
    expect(powers()).toEqual([800, 800]);
    p.el('max-charge').value = '1200';
    p.el('max-charge').on.input!();
    pick('model-list', 'S2400');
    expect(powers()).toEqual(['1200', 800]);
    pick('brand', 'other');
    expect(powers()).toEqual(['1200', 800]);
  });

  it('the powers go along with the battery', async () => {
    const p = await page('choose_brand');
    p.el('brand').value = 'sunpura';
    p.el('brand').on.change!();
    p.el('model-list').value = 'S2400';
    p.el('model-list').on.change!();
    await p.el('btn-next').on.click!();
    expect((await added()).settings).toMatchObject({
      max_charge_power: 2400,
      max_discharge_power: 800,
    });
  });

  it('goes nowhere without a brand, or without the model of a Sunpura', async () => {
    const p = await page('choose_brand');
    p.el('brand').value = '';
    await p.el('btn-next').on.click!();
    p.el('brand').value = 'sunpura';
    p.el('model-list').value = '';
    await p.el('btn-next').on.click!();
    expect(p.alerts).toEqual([
      'pair.brand.brand_required',
      'pair.brand.model_required',
    ]);
    expect(p.shown).toEqual([]);
  });
});

// 0.7.3 (owner, 27-12-2026): with an address typed by hand the last page closed
// and there was no battery. Homey's own page add_devices only adds what was
// ticked in its list; the made-up Homey of the tests was kinder than that.
describe('the last page adds the battery itself', () => {
  const PAIR = JSON.parse(
    readFileSync(path.join(__dirname, 'driver.compose.json'), 'utf8')
  ) as { pair: Array<{ id: string; template?: string }> };

  it('an address typed by hand: added, with its brand and its powers', async () => {
    handlers.list_devices_selection = undefined as never;
    await handlers.manual_connect!({
      host: '127.0.0.1',
      port: sim.port,
      name: 'S2400',
    });
    const p = await page('choose_brand');
    p.el('brand').value = 'sunpura';
    p.el('brand').on.change!();
    p.el('model-list').value = 'S2400';
    p.el('model-list').on.change!();
    p.el('max-discharge').value = '1.100';
    await p.el('btn-next').on.click!();
    expect(p.alerts).toEqual([]);
    expect(p.shown).toEqual(['added 1']);
    expect(p.created[0]).toMatchObject({
      name: 'S2400',
      settings: {
        host: '127.0.0.1',
        brand: 'sunpura',
        model: 'S2400',
        max_charge_power: 2400,
        max_discharge_power: 1100,
      },
    });
  });

  it('Homey refuses once: that is said, and a second tap still adds it', async () => {
    const p = await page('choose_brand');
    p.el('brand').value = 'sunpura';
    p.el('model-list').value = 'S2400';
    fails.add(0);
    await p.el('btn-next').on.click!();
    fails.clear();
    expect(p.alerts).toEqual(['busy']);
    expect(p.shown).toEqual([]);
    await p.el('btn-next').on.click!();
    expect(p.shown).toEqual(['added 1']);
  });

  it('no step of this driver leans on the list of Homey after that list', () => {
    expect(PAIR.pair.map(x => x.template ?? '')).not.toContain('add_devices');
  });
});

describe('a tested S2400', () => {
  it('is added at once: no page, no tick', async () => {
    expect(await choose('sunpura', 'S2400')).toEqual(['added 1']);
    const d = await added();
    expect(d.store.support).toEqual({
      model: 'S2400',
      brand: 'sunpura',
      parallel: false,
      risk: null,
    });
    expect(d.settings).toMatchObject({ brand: 'sunpura', model: 'S2400' });
  });
});

describe('any other battery', () => {
  it('first shows what is known and what is not, and waits for the tick', async () => {
    expect(await choose('sunpura', 'S4800')).toEqual(['accept_risk']);
    const p = await page('accept_risk');
    expect(p.el('risk-title').textContent).toBe(
      'Een S4800 is niet getest met deze app'
    );
    expect(p.el('risk-name').textContent).toBe('Sunpura S4800: niet getest');
    expect(p.el('risk-known').textContent).toContain('Dit weten we');
    expect(p.el('risk-unknown').textContent).toContain('Dit weten we niet');
    const next = p.el('btn-accept');
    const tick = p.el('risk-tick');
    expect(next.disabled).toBe(true);
    await next.on.click!();
    expect(p.shown).toEqual([]);
    tick.checked = true;
    tick.on.change!();
    expect(next.disabled).toBe(false);
    tick.checked = false;
    tick.on.change!();
    expect(next.disabled).toBe(true);
    tick.checked = true;
    tick.on.change!();
    await next.on.click!();
    expect(p.shown).toEqual(['added 1']);
    expect((await added()).store.support).toMatchObject({
      model: 'S4800',
      risk: { subject: 'model:S4800', model: 'S4800', app: '0.6.7' },
    });
  });

  it('the driver gives no device with its brand without the tick', async () => {
    await choose('other', 'Lunergy Hub');
    await expect(handlers.accept_risk!(false)).rejects.toThrow('vinkje');
    await expect(added()).rejects.toThrow();
    await handlers.accept_risk!(true);
    // 0.7.2: "another brand" in Homey, with its name; the app knows it.
    expect((await added()).settings).toMatchObject({
      brand: 'other',
      other_brand: 'Lunergy Hub',
    });
    expect(settingsFrom({ ...(await added()).settings }).brand).toBe('lunergy');
    expect((await added()).store.support!.risk).toMatchObject({
      status: 'unsupported',
      subject: 'brand:lunergy',
    });
  });

  it('back for another choice: the first tick does not count for it', async () => {
    await choose('sunpura', 'S4800');
    await handlers.accept_risk!(true);
    expect(await choose('sunpura', 'U6000')).toEqual(['accept_risk']);
    await expect(added()).rejects.toThrow();
    // And a S2400 after all: no question any more.
    expect(await choose('sunpura', 'S2400')).toEqual(['added 1']);
    await expect(handlers.accept_risk!(true)).rejects.toThrow();
  });

  it('a Sunpura of which the model is not known is untested', async () => {
    expect(await choose('sunpura', 'other')).toEqual(['accept_risk']);
    expect(await handlers.risk_info!()).toMatchObject({
      status: 'untested',
      reason: 'unknown',
    });
  });

  // 0.7.1: also of the same family: only what the app ran on is tested.
  it.each(['1.9.3.10.5', '1.4.9.9.9.4.0'])(
    'a S2400 with firmware %s is told so',
    async version => {
      await sim.stop();
      sim = await AeccSimulator.start({ scenario: withFirmware(version) });
      await handlers.list_devices!();
      await handlers.list_devices_selection!([{ data: { id: 'AAA' } }]);
      expect(await choose('sunpura', 'S2400')).toEqual(['accept_risk']);
      expect(await handlers.risk_info!()).toMatchObject({
        reason: 'firmware',
        known: expect.stringContaining(`Jouw accu meldt ${version}.`),
      });
    }
  );

  // 0.7.1: kept, so a model chosen later does not make it a Sunpura.
  it('"Other" is kept as what the user said', async () => {
    expect(await choose('other')).toEqual(['accept_risk']);
    const info = (await handlers.risk_info!()) as { advice: string };
    expect(info.advice).toContain('Andere merken op hetzelfde platform');
    await handlers.accept_risk!(true);
    expect((await added()).store.support).toMatchObject({
      brand: 'other',
      model: 'other',
      risk: { subject: 'brand:other' },
    });
  });
});

it('the page is in the manifest of the driver', () => {
  const compose = JSON.parse(
    readFileSync(path.join(__dirname, 'driver.compose.json'), 'utf8')
  ) as { pair: { id: string }[] };
  const ids = compose.pair.map(p => p.id);
  expect(ids.indexOf('accept_risk')).toBe(ids.indexOf('choose_brand') + 1);
});
