import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { exportCsv } from './export';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Scheduler } from '../session';
import { parseDevice, type DeviceSnapshot } from '../webapi/devices';
import { batteryState, STATE_KEY } from './battery-state';
import { Recorder } from './recorder';

/** 0.7.1: per minute what the battery is on, as the app knows it. */

const OWN = 'homey:app:nl.syscheck.ems:battery';
function battery(
  mode: unknown,
  w: unknown = 0,
  over: Record<string, unknown> = {}
): DeviceSnapshot {
  return parseDevice({
    id: 'bat',
    name: 'S2400',
    driverId: OWN,
    available: true,
    capabilitiesObj: {
      measure_power: { type: 'number', title: 'Power', units: 'W', value: 5 },
      target_power_mode: { type: 'string', title: 'Mode', value: mode },
      target_power: { type: 'number', title: 'Set', units: 'W', value: w },
    },
    ...over,
  })!;
}

describe('batteryState', () => {
  it('a word for each', () => {
    expect(batteryState(battery('homey', 2400))).toBe('charging');
    expect(batteryState(battery('homey', 0))).toBe('holding');
    expect(batteryState(battery('homey', -800))).toBe('delivering');
    expect(batteryState(battery('self', 0))).toBe('self-consumption');
    expect(batteryState(battery('device', 0))).toBe('self-consumption (AI)');
  });

  it('not known is not one of them', () => {
    expect(batteryState(battery(null))).toBeNull();
    expect(batteryState(battery('homey', null))).toBeNull();
    expect(batteryState(battery('vpp', 100))).toBeNull();
    expect(
      batteryState(battery('homey', 2400, { available: false }))
    ).toBeNull();
    expect(
      batteryState(battery('self', 0, { capabilitiesObj: {} }))
    ).toBeNull();
  });

  it('only of the battery of this app', () => {
    expect(
      batteryState(battery('homey', 5, { driverId: 'homey:app:x:battery' }))
    ).toBeUndefined();
    expect(batteryState(null)).toBeUndefined();
  });

  // The export has these words in English, whatever language the page has; and
  // in Dutch the page calls holding "Bewaren" everywhere.
  it('the help on the export names each word', () => {
    const words = ['charging', 'holding', 'delivering', 'self-consumption'];
    for (const [lang, own] of [
      ['nl', ['laden', 'bewaren', 'leveren', 'zelfconsumptie']],
      ['en', []],
    ] as const) {
      const { settings } = JSON.parse(
        readFileSync(path.join(__dirname, `../../locales/${lang}.json`), 'utf8')
      ) as { settings: { help: { formulas_5: string } } };
      for (const word of [STATE_KEY, ...words, ...own]) {
        expect(settings.help.formulas_5, lang).toContain(word);
      }
    }
  });
});

describe('the recorder', () => {
  const sqlite = (
    process as unknown as { getBuiltinModule(id: string): unknown }
  ).getBuiltinModule('node:sqlite') as SqliteModule;
  const T0 = Date.parse('2026-12-25T10:00:00Z');

  function setup() {
    const storage = new SqliteStorage(sqlite, null);
    let ms = T0;
    let device: DeviceSnapshot | null | Error = battery('self');
    const scheduler = {
      now: () => ms,
      setTimeout: () => 0,
      clearTimeout: () => undefined,
    } as Scheduler;
    const make = () =>
      new Recorder({
        storage,
        readDevice: async () => {
          if (device instanceof Error) throw device;
          return device;
        },
        selection: () => ({
          devices: { bat: { name: 'S2400', caps: ['measure_power'] } },
        }),
        enabled: () => true,
        scheduler,
        log: () => undefined,
        error: () => undefined,
      });
    let recorder = make();
    return {
      storage,
      minutes: async (n: number, d: DeviceSnapshot | null | Error) => {
        device = d;
        for (let i = 0; i < n; i++) {
          await recorder.tick();
          ms += 60_000;
        }
      },
      restart: () => {
        recorder = make();
      },
    };
  }

  it('keeps it with the minute it changed, and nothing in between', async () => {
    const t = setup();
    await t.minutes(20, battery('self'));
    await t.minutes(30, battery('homey', 2400));
    await t.minutes(10, battery('homey', 1300)); // still charging
    await t.minutes(5, battery('homey', 0));
    await t.minutes(3, new Error('timeout'));
    await t.minutes(5, battery('homey', 0));
    t.restart();
    await t.minutes(5, battery('homey', -800));
    const csv = exportCsv(
      t.storage,
      { table: 'context', from: '2026-12-25', to: '2026-12-25' },
      'Europe/Amsterdam'
    ).csv;
    expect(csv.trim().split('\n').slice(1)).toEqual(
      [
        ['11:00', 'self-consumption'],
        ['11:20', 'charging'],
        ['12:00', 'holding'],
        ['12:05', ''],
        ['12:08', 'holding'],
        ['12:13', 'delivering'],
      ].map(([hm, word]) => {
        const at = Date.parse(`2026-12-25T${hm}:00+01:00`) / 1000;
        return `2026-12-25 ${hm}:00,${at},device:bat,${STATE_KEY},${word}`;
      })
    );
  });

  it('nothing of a device that is no battery of the app', async () => {
    const t = setup();
    await t.minutes(5, battery('homey', 5, { driverId: 'homey:app:x:y' }));
    await t.minutes(5, null);
    expect(t.storage.readContext(0, 4e9)).toEqual([]);
  });
});
