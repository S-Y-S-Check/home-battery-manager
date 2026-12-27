import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadHomeyClass } from '../../test/plug-device';
import jetSingleUnit from '../../test/fixtures/jet-single-unit.json';
import { AeccSimulator, type Scenario } from '../../test/sim/aecc-simulator';
import {
  extractSelectedDevices,
  pairListWithRoles,
  resolveRole,
  slaveNote,
  type BatteryRole,
  type PairListDevice,
  type PairText,
} from './driver-pairing';

/** 0.6.7: `s_role` in the mDNS record, while pairing. */

const battery = (id: string): PairListDevice => ({
  name: `Home battery ${id}`,
  data: { id },
  store: { serial: id },
  settings: { host: id, port: 8080, poll_interval: 10 },
});

const en = (text: PairText): string => text.en;
const nl = (text: PairText): string => text.nl;

describe('resolveRole', () => {
  it('knows a master and a slave, however it is written', () => {
    expect(resolveRole({ s_role: 'master' })).toBe('master');
    expect(resolveRole({ s_role: ' Slave ' })).toBe('slave');
  });

  it.each([{}, { s_role: '' }, { s_role: 'single' }, { s_role: 1 }])(
    'reads no role from %j',
    txt => {
      expect(resolveRole(txt)).toBeNull();
    }
  );
});

describe('pairListWithRoles', () => {
  const found = ['A', 'B', 'C', 'D'].map(battery);

  it('changes nothing when no battery says a role', () => {
    const list = pairListWithRoles(found, new Map(), en);
    expect(list).toEqual(found);
    expect(slaveNote(found, new Map())).toBeNull();
  });

  it('puts the master first and names both roles', () => {
    const roles = new Map<string, BatteryRole>([
      ['B', 'slave'],
      ['C', 'master'],
    ]);
    expect(pairListWithRoles(found, roles, en).map(d => d.name)).toEqual([
      'Home battery C (Master)',
      'Home battery A',
      'Home battery B (Slave: choose the Master)',
      'Home battery D',
    ]);
    expect(pairListWithRoles(found, roles, nl)[2]!.name).toBe(
      'Home battery B (Slave: kies de Master)'
    );
  });

  it('gives the device itself its plain name', () => {
    const roles = new Map<string, BatteryRole>([['C', 'master']]);
    const list = pairListWithRoles(found, roles, en);
    const cache = new Map(found.map(d => [d.data.id, d]));
    // Homey sends back what it showed; the entry kept under that id counts.
    expect(extractSelectedDevices([list[0]], cache)).toEqual([battery('C')]);
  });

  it('says on the next screen that a slave is not the one to add', () => {
    const roles = new Map<string, BatteryRole>([
      ['B', 'slave'],
      ['C', 'master'],
    ]);
    expect(slaveNote([battery('C')], roles)).toBeNull();
    const note = slaveNote([battery('B')], roles)!;
    expect(note.nl).toContain('dat je de Master moet gebruiken');
    expect(note.nl).toContain('toch toevoegen');
    expect(note.en).toContain('says to use the Master');
  });
});

// The real driver.ts on a stand-in for Homey, and the script of the next
// screen as it stands in the page.
describe('adding a battery from the list', () => {
  type Handler = (data?: unknown) => Promise<unknown>;
  interface TestDriver {
    homey: unknown;
    onPair(session: {
      setHandler(name: string, fn: Handler): void;
    }): Promise<void>;
  }

  let sim: AeccSimulator;
  let found: Record<string, unknown>;
  let lines: string[];
  let handlers: Record<string, Handler>;

  const record = (sn: string, more: Record<string, unknown>) => ({
    address: `192.0.2.${sn.length}`,
    txt: {
      s_sn: sn,
      s_ip: '127.0.0.1',
      s_port: String(sim.port),
      s_type: '131',
      ...more,
    },
  });

  beforeEach(async () => {
    sim = await AeccSimulator.start({
      scenario: structuredClone(jetSingleUnit) as unknown as Scenario,
    });
    found = {};
    lines = [];
    class FakeDriver {
      log = (...args: unknown[]): void => void lines.push(args.join(' '));
      error = this.log;
      getDevices = (): unknown[] => [];
      getDiscoveryStrategy = () => ({ getDiscoveryResults: () => found });
    }
    const Driver = await loadHomeyClass<TestDriver>(
      'drivers/battery/driver.ts',
      { Driver: FakeDriver }
    );
    const driver = new Driver();
    driver.homey = {
      drivers: { getDriver: () => ({ getDevices: () => [] }) },
      __: (text: PairText) => text.nl,
    };
    handlers = {};
    await driver.onPair({
      setHandler: (name, fn) => void (handlers[name] = fn),
    });
  });

  afterEach(async () => {
    await sim.stop();
  });

  const list = async (): Promise<PairListDevice[]> =>
    (await handlers.list_devices!()) as PairListDevice[];

  /** What the last page adds itself (0.7.3). */
  const chosen = async (): Promise<PairListDevice[]> =>
    (await handlers.chosen_devices!()) as PairListDevice[];

  /** What choose_brand.html shows above its fields; null when hidden. */
  async function pageNote(): Promise<string | null> {
    const html = readFileSync(
      path.join(__dirname, 'pair/choose_brand.html'),
      'utf8'
    );
    const script = /<script[^>]*>([\s\S]*)<\/script>/.exec(html)![1]!;
    const els = new Map<string, Record<string, unknown>>();
    const el = (id: string): Record<string, unknown> => {
      if (!els.has(id)) {
        els.set(id, {
          hidden: new RegExp(`id="${id}"[^>]*\\bhidden\\b`).test(html),
          addEventListener: () => undefined,
        });
      }
      return els.get(id)!;
    };
    expect(html).toContain('id="pick-note"');
    runInNewContext(script, {
      document: { getElementById: el },
      Homey: {
        __: (key: string) => key,
        emit: async (name: string, data?: unknown) => handlers[name]!(data),
      },
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    const note = el('pick-note');
    return note.hidden === true ? null : String(note.textContent);
  }

  // 0.7.2: Homey's own empty list named no way on.
  it('nothing found: what to look at, and the button for the address', async () => {
    const button = (
      JSON.parse(
        readFileSync(path.join(__dirname, '../../locales/nl.json'), 'utf8')
      ) as { pair: { start: { manual: string } } }
    ).pair.start.manual;
    await expect(list()).rejects.toThrow('Geen accu gevonden.');
    await expect(list()).rejects.toThrow(`“${button}”`);
    found = { a: record('AAA', {}) };
    expect(await list()).toHaveLength(1);
  });

  /** The page with the brand, filled in and gone on; what it said, and where to. */
  async function goOn(charge: string, discharge: string): Promise<string[]> {
    const html = readFileSync(
      path.join(__dirname, 'pair/choose_brand.html'),
      'utf8'
    );
    const script = /<script[^>]*>([\s\S]*)<\/script>/.exec(html)![1]!;
    const said: string[] = [];
    const els = new Map<string, Record<string, unknown>>();
    const el = (id: string): Record<string, unknown> => {
      const on: Record<string, () => unknown> = {};
      const field = new RegExp(`<input[^>]*id="${id}"[^>]*>`).exec(html)?.[0];
      // A number field gives nothing for what it does not take for a number.
      const numbers = /type="number"/.test(field ?? '');
      let value = '';
      if (!els.has(id))
        els.set(id, {
          on,
          get value() {
            return value;
          },
          set value(v: unknown) {
            const text = String(v);
            value = numbers && !Number.isFinite(Number(text)) ? '' : text;
          },
          classList: { add: () => undefined, remove: () => undefined },
          appendChild: () => undefined,
          addEventListener: (name: string, f: () => unknown) => {
            on[name] = f;
          },
        });
      return els.get(id)!;
    };
    runInNewContext(script, {
      Set,
      document: { getElementById: el, createElement: () => el('new') },
      Homey: {
        __: (key: string) => key,
        alert: (text: string) => void said.push(text),
        showView: (name: string) => void said.push(name),
        emit: async (name: string, data?: unknown) => handlers[name]!(data),
      },
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    const fire = (id: string, name: string): unknown =>
      (el(id).on as Record<string, () => unknown>)[name]!();
    el('brand').value = 'sunpura';
    fire('brand', 'change');
    el('model-list').value = 'S2400';
    fire('model-list', 'change');
    for (const [id, text] of [
      ['max-charge', charge],
      ['max-discharge', discharge],
    ] as const) {
      el(id).value = text;
      fire(id, 'input');
    }
    await fire('btn-next', 'click');
    return said;
  }

  // "laden 2.400 W, ontladen 1.100 W" on a list: he typed what stood there, and
  // the battery was added with 2 W and 1 W at most.
  it('a power with a sign between the thousands is that power, on the page as well', async () => {
    found = { a: record('AAA', {}) };
    await handlers.list_devices_selection!([(await list())[0]]);
    expect(await goOn('2,4', '1.100')).toEqual([
      'Vul beide vermogens in watt in, bijvoorbeeld 2400. Het kleinste is 100 W.',
    ]);
    // The battery of this test is not the one that was tested: its tick first.
    expect(await goOn('2.400', '1.100')).toEqual(['accept_risk']);
    await handlers.accept_risk!(true);
    const [added] = await chosen();
    expect(added!.settings.max_charge_power).toBe(2400);
    expect(added!.settings.max_discharge_power).toBe(1100);
  });

  it('a slave: named in the list, told on the next screen, still added under its plain name', async () => {
    found = {
      a: record('AAA', { s_role: 'slave' }),
      b: record('BBBB', { s_role: 'master' }),
    };
    const shown = await list();
    expect(shown.map(d => d.name)).toEqual([
      'Thuisaccu 192.0.2.4 (Master)',
      'Thuisaccu 192.0.2.3 (Slave: kies de Master)',
    ]);
    expect(lines.join()).toContain('roles: slave, master');

    await handlers.list_devices_selection!([shown[1]]);
    expect(await pageNote()).toContain('zegt dat hij een Slave is');
    // 0.6.7: a Slave was never tested, so its page with the tick comes first.
    expect(
      await handlers.set_brand!({ brand: 'sunpura', model_id: 'S2400' })
    ).toBe('accept_risk');
    await handlers.accept_risk!(true);
    const added = await chosen();
    // 0.7.2: the only one: without the address of the list.
    expect(added.map(d => [d.data.id, d.name])).toEqual([['AAA', 'Thuisaccu']]);
    expect(added[0]!.settings.poll_interval).toBe(10);
  });

  it('without the field: the list, its order and the next screen as before', async () => {
    found = { a: record('AAA', {}), b: record('BBBB', {}) };
    const shown = await list();
    expect(shown.map(d => d.name)).toEqual([
      'Thuisaccu 192.0.2.3',
      'Thuisaccu 192.0.2.4',
    ]);
    await handlers.list_devices_selection!([shown[0]]);
    expect(await pageNote()).toBeNull();
  });
});
