import { afterEach, describe, expect, it } from 'vitest';
import type { DeviceSnapshot } from '../webapi/devices';
import {
  goneDevices,
  goneStep,
  goneText,
  keptGone,
  readGone,
  type GoneDevice,
  type GoneKept,
} from './gone-devices';
import { setTone } from './text-lang';

/** 0.7.1: which devices are gone, when that is said, and in which words. */

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.parse('2026-12-25T20:00:00Z');
const own = (id: string, driver: string): DeviceSnapshot =>
  ({
    id,
    name: id,
    driverId: `homey:app:nl.syscheck.ems:${driver}`,
    available: true,
    capabilities: {},
  }) as unknown as DeviceSnapshot;
const ref = (deviceId: string, capability = 'measure_power') => ({
  deviceId,
  capability,
});
const ROLES = {
  current: {
    grid: [ref('p1'), ref('p1b'), ref('bat', 'measure_power.grid')],
    'battery_meter:bat': [ref('sock')],
    'battery_meter:oldbat': [ref('oldsock')],
    pv_ac: [ref('roof')],
    pv_dc: [ref('pv')],
    temp_battery: [ref('warm', 'measure_temperature')],
    price: [ref('price', 'meter_price_h0')],
    solar_forecast: [ref('sunny', 'meter_kwh_forecast.tomorrow')],
    ems_switch: [ref('ems', 'onoff')],
  },
  history: [],
};
const nameOf = (id: string): string | null =>
  ({ p1: 'P1-meter', sock: 'S2400 socket', wash: 'Wasmachine' })[id] ?? null;
const find = (ids: string[], group: string[] = []): GoneDevice[] =>
  goneDevices({
    roles: ROLES,
    group,
    devices: ids.map(id => own(id, id === 'bat' ? 'battery' : 'x')),
    nameOf,
  });

describe('goneDevices', () => {
  const ALL = ['bat', 'p1', 'p1b', 'sock', 'roof', 'warm', 'wash'];

  it('everything there: none; an empty list of Homey says nothing', () => {
    expect(find(ALL, ['wash'])).toEqual([]);
    expect(find([], ['wash'])).toEqual([]);
  });

  it('what has a task and is not there, with its tasks', () => {
    expect(find(['bat'], ['wash', 'sock'])).toEqual([
      { id: 'sock', name: 'S2400 socket', tasks: ['battery', 'group'] },
      { id: 'p1', name: 'P1-meter', tasks: ['grid'] },
      { id: 'p1b', name: null, tasks: ['grid'] },
      { id: 'roof', name: null, tasks: ['solar'] },
      { id: 'warm', name: null, tasks: ['warmth'] },
      { id: 'wash', name: 'Wasmachine', tasks: ['group'] },
    ]);
  });

  it('without roles: only the plugs of the group', () => {
    expect(
      goneDevices({
        roles: null,
        group: ['wash'],
        devices: [own('bat', 'battery')],
        nameOf,
      }).map(g => g.id)
    ).toEqual(['wash']);
  });
});

describe('goneStep', () => {
  const g: GoneDevice = { id: 'sock', name: 'Plug', tasks: ['battery'] };
  const h: GoneDevice = { id: 'p1', name: 'P1', tasks: ['grid'] };
  /** Runs every five minutes; the minutes at which something was said. */
  function days(
    gone: (min: number) => GoneDevice[],
    minutes: number,
    start = -DAY,
    kept: GoneKept = {}
  ): { said: Array<[number, string[]]>; kept: GoneKept } {
    const said: Array<[number, string[]]> = [];
    for (let m = 0; m <= minutes; m += 5) {
      const r = goneStep(kept, gone(m), NOW + m * MIN, NOW + start);
      kept = readGone(keptGone(r.kept)); // as the database gives it back
      if (r.tell.length > 0) said.push([m, r.tell.map(x => x.id)]);
    }
    return { said, kept };
  }

  it('at the second run in a row, once, all together', () => {
    expect(days(m => (m >= 20 ? [g, h] : []), 3 * 1440).said).toEqual([
      [25, ['sock', 'p1']],
    ]);
    expect(days(m => (m === 20 ? [g] : []), 1440).said).toEqual([]);
    // Another one later has its own.
    expect(days(m => (m >= 600 ? [g, h] : [g]), 1440).said).toEqual([
      [5, ['sock']],
      [605, ['p1']],
    ]);
  });

  it('not in the first ten minutes of the app', () => {
    expect(days(() => [g], 60, 0).said).toEqual([[10, ['sock']]]);
    // Known since before the restart: the patience is that of the start.
    const kept = { sock: { sinceMs: NOW - DAY, toldMs: null } };
    expect(days(() => [g], 60, 0, kept).said).toEqual([[10, ['sock']]]);
  });

  it('back and gone again: told again only after a day', () => {
    const out = (m: number): GoneDevice[] =>
      m % 120 < 60 && m < 1440 ? [g] : m >= 3000 ? [g] : [];
    expect(days(out, 4000).said).toEqual([
      [5, ['sock']],
      [3005, ['sock']],
    ]);
    // Nothing is kept for good.
    expect(days(m => (m < 60 ? [g] : []), 2 * 1440).kept).toEqual({});
  });

  it('a clock that was set back', () => {
    const kept = { sock: { sinceMs: NOW + 30 * MIN, toldMs: null } };
    expect(days(() => [g], 30, -DAY, kept).said).toEqual([[5, ['sock']]]);
    const told = { sock: { sinceMs: NOW, toldMs: NOW + 2 * DAY } };
    expect(goneStep(told, [], NOW, NOW - DAY).kept).toEqual({});
  });

  it('keeps nothing that is no entry', () => {
    for (const raw of [null, '', '{', '[]', '7', '{"a":1}', '{"a":null}']) {
      expect(readGone(raw)).toEqual({});
    }
    expect(readGone('{"a":{"sinceMs":"x"}}')).toEqual({
      a: { sinceMs: null, toldMs: null },
    });
    expect(keptGone({})).toBe('');
  });
});

describe('goneText', () => {
  afterEach(() => void setTone('plain'));
  const plug: GoneDevice = {
    id: 'sock',
    name: 'S2400 socket',
    tasks: ['battery'],
  };
  const p1: GoneDevice = { id: 'p1', name: 'P1-meter', tasks: ['grid'] };
  const wash: GoneDevice = { id: 'w', name: 'Wasmachine', tasks: ['group'] };

  it('one device, in Dutch and English', () => {
    expect(goneText([plug], null, 'nl')).toBe(
      'De app vindt S2400 socket (stekker van de accu) niet meer in Homey. Tot je iets kiest, rekent de app met wat de accu zelf meldt. Weg of vervangen? Kies opnieuw bij Instellen, Meters en zon. Staat het er nog? Geef deze app dan in Homey weer toegang.'
    );
    expect(goneText([plug], null, 'en')).toBe(
      'The app can no longer find S2400 socket (the battery’s plug) in Homey. Until you choose, the app uses what the battery itself reports. Removed or replaced? Choose another at Set up, Meters and sun. Still there? Then give this app access to it again in Homey.'
    );
    expect(goneText([wash], null, 'nl')).toBe(
      'De app vindt Wasmachine (groep van de accu) niet meer in Homey. Wat Wasmachine verbruikt, telt nu niet mee in de groep van de accu. Weg of vervangen? Kies opnieuw bij Instellen, Meterkast. Staat het er nog? Geef deze app dan in Homey weer toegang.'
    );
  });

  // 0.7.2: Homey says which of the two it is, when it is asked about that one.
  it('not shared with the app is not "no longer in Homey"', () => {
    const hidden = { ...plug, sight: 'hidden' as const };
    expect(goneText([hidden], null, 'nl')).toBe(
      'De app mag S2400 socket (stekker van de accu) niet meer zien: je deelt het niet met deze app. Zolang dat zo is, rekent de app met wat de accu zelf meldt. Deel het weer in Homey, bij de instellingen van deze app, onder Apprechten.'
    );
    expect(goneText([hidden], null, 'en')).toBe(
      'Homey no longer lets the app see S2400 socket (the battery’s plug): you do not share it with this app. As long as that is so, the app uses what the battery itself reports. Share it again in Homey, in the settings of this app, under Permissions.'
    );
    // Really gone: nothing about access.
    const gone = goneText([{ ...plug, sight: 'gone' }], null, 'nl');
    expect(gone).toMatch(
      /Weg of vervangen\? Kies opnieuw bij Instellen, Meters en zon\.$/
    );
  });

  it('both at once: each with its own way out', () => {
    const text = goneText(
      [
        { ...p1, sight: 'hidden' },
        { ...wash, sight: 'hidden' },
        { ...plug, sight: 'gone' },
      ],
      'Sunpura P1',
      'nl'
    );
    expect(text).toMatch(
      /^De app vindt S2400 socket \(stekker van de accu\) niet meer in Homey\. De app mag 2 apparaten niet meer zien, want je deelt ze niet met deze app: P1-meter \(netmeter\) en Wasmachine \(groep van de accu\)\. Tot je iets kiest/
    );
    expect(text).toContain(' Als netmeter telt nu Sunpura P1. ');
    expect(text).toContain('Wat Wasmachine verbruikt, telt nu niet mee');
    // Only the one that is gone is chosen anew.
    expect(text).toContain(
      'Kies opnieuw bij Instellen, Meters en zon. Deel ze weer in Homey, '
    );
    expect(text).not.toContain('Meterkast');
    expect(text).not.toContain('weer toegang');
  });

  it('a grid meter: which one counts now, or that there is none', () => {
    expect(goneText([p1], 'Sunpura P1', 'nl')).toContain(
      ' Als netmeter telt nu Sunpura P1. '
    );
    expect(goneText([p1], null, 'nl')).toContain(
      ' Zonder netmeter kan de app te veel stroom uit het net over het hoofd zien. '
    );
    expect(goneText([p1], null, 'en')).toContain(
      ' Without a grid meter the app can overlook too much power from the grid. '
    );
  });

  it('more at once: one message, each place once', () => {
    const text = goneText([plug, p1, wash], 'meter 2', 'en');
    expect(text).toMatch(
      /^The app can no longer find 3 devices in Homey: S2400 socket \(the battery’s plug\), P1-meter \(grid meter\) and Wasmachine \(the battery’s circuit\)\./
    );
    expect(text).toContain(
      'Choose others at Set up, Meters and sun and Set up, Fuse box.'
    );
  });

  it('a device without a name', () => {
    expect(goneText([{ ...p1, name: null }], null, 'nl')).toMatch(
      /^De app vindt een apparaat \(netmeter\) niet meer in Homey\./
    );
  });

  it('playful: the same facts, one emoji', () => {
    setTone('fun');
    for (const lang of ['nl', 'en'] as const) {
      const text = goneText([plug, wash], null, lang);
      expect(text).toContain('S2400 socket');
      expect(text).toContain(
        lang === 'nl' ? 'Instellen, Meterkast' : 'Set up, Fuse box'
      );
      expect(text.match(/\p{Extended_Pictographic}/gu)).toEqual(['🔌']);
      expect(text.endsWith(' 🔌')).toBe(true);
    }
  });
});
