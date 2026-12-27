import { describe, expect, it, vi } from 'vitest';
import { buildDiagnostics, formatDiagnosticsLine } from '../diagnostics';
import type { Scheduler } from '../session';
import { BatteryDiagnostics } from './battery-diagnostics';
import {
  diagDisplayName,
  diagFileStem,
  dumpMeta,
  storedDump,
} from './diag-export';
import { DiagStore, type SettingsLike } from './diag-store';

/**
 * 0.5.0 (review): a dump with a made-up serial under every key a serial
 * is known to stand under (battery, units, plug, meters, chargers, heaters,
 * inverter, logger, mDNS, the device's data id, the control settings), at
 * several depths and in lists, plus the wifi block (DeviceManagement 56/57).
 * None of it may reach what the page can fetch: the stored text, its meta,
 * the file name or the battery's name beside it.
 */

const AT = '2026-12-17T08:41:00.000Z';

// One serial per key, so a leak names the key it came through.
const SERIAL_KEYS = [
  'StorageSN',
  'PlugSN',
  'ChargerSN',
  'HotSN',
  'InterverSN',
  'MeterSN',
  'SN',
  'sn',
  's_sn',
  'datalogSn',
  'deviceSn',
  'storageSn',
  'device_serial',
  'serial',
  'id',
  'Id',
  'ID',
] as const;

const serialOf = (key: string, where: string): string =>
  `FAKESN${where}${key.replace(/[^A-Za-z]/g, '')}20261217`;

function withSerials(where: string): Record<string, unknown> {
  const out: Record<string, unknown> = { power: 57 };
  for (const key of SERIAL_KEYS) out[key] = serialOf(key, where);
  return out;
}

const WIFI = ['FAKESSIDHOME', 'FAKEWIFIPASS'];

function stuffedDump(): unknown {
  return {
    homey: { version: '13.5.4', ...withSerials('top') },
    data: {
      device: { ...withSerials('dev'), host: '192.168.1.77', port: 8080 },
      last_poll: {
        Response: 'EnergyParameter',
        SerialNumber: 4711,
        ...withSerials('frame'),
        Storage_list: [withSerials('unit1'), withSerials('unit2')],
        PlugInfoList: [withSerials('plug')],
        meterList: [withSerials('meter1'), withSerials('meter2')],
        ChargerInfoList: [withSerials('charger')],
        HotInfoList: [withSerials('hot')],
        nested: { deeper: [{ list: [withSerials('deep')] }] },
        DeviceManagement: { 56: WIFI[0], 57: WIFI[1] },
        DeviceManagementInfo: { 56: WIFI[0], 57: WIFI[1] },
        RegDeviceManagementAddr: [56, 57],
      },
      control_settings: {
        fields: { MeterSN: serialOf('MeterSN', 'ctl'), MeterSelector: '1' },
        reply: { ControlInfoField: withSerials('reply') },
      },
      mdns: { txt: withSerials('mdns') },
    },
  };
}

function everySerial(): string[] {
  const out: string[] = [];
  for (const where of [
    'top',
    'dev',
    'frame',
    'unit1',
    'unit2',
    'plug',
    'meter1',
    'meter2',
    'charger',
    'hot',
    'deep',
    'reply',
    'mdns',
  ]) {
    for (const key of SERIAL_KEYS) out.push(serialOf(key, where));
  }
  return [...out, serialOf('MeterSN', 'ctl'), ...WIFI, '192.168.1.77'];
}

const DATA_ID = serialOf('id', 'data');

function memorySettings(): SettingsLike & { values: Record<string, unknown> } {
  const values: Record<string, unknown> = {};
  return {
    values,
    get: (key: string) => values[key],
    set: (key: string, value: unknown) => {
      values[key] = structuredClone(value);
    },
  };
}

function expectNoSecret(text: string): void {
  for (const secret of [...everySerial(), DATA_ID]) {
    expect(text, secret).not.toContain(secret);
  }
  expect(text).not.toMatch(/FAKESN/);
  expect(text).not.toMatch(/"5[67]"\s*:/);
}

describe('a dump full of serials', () => {
  it('the kept text, its meta and its file name carry none', () => {
    const kept = storedDump(stuffedDump(), {
      at: AT,
      name: `Thuisaccu ${DATA_ID}`,
      ids: [DATA_ID],
    });
    expectNoSecret(kept.text);
    expectNoSecret(JSON.stringify(dumpMeta(kept)));
    expect(kept.file).toBe('thuisaccu');
    // What is not a serial stays.
    expect(kept.text).toContain('"power":57');
    expect(kept.text).toContain('"SerialNumber":4711');
    expect(kept.text).toContain('"MeterSelector":"1"');
  });

  it('nor does the log line of the real dump with them in its frame', () => {
    const line = formatDiagnosticsLine(
      buildDiagnostics({
        homeyVersion: '13.5.4',
        appVersion: '0.5.0',
        brand: 'sunpura',
        host: '192.168.1.77',
        port: 8080,
        snapshot: {
          brand: 'sunpura',
          telemetry: null,
          identity: { serial: DATA_ID, firmware: '1', model: 'X' },
          workMode: 'custom',
          commandedTargetPowerW: 0,
          minSoc: 10,
          maxSoc: 100,
          hasStorageList: true,
          available: true,
          consecutiveFailedPolls: 0,
          lastPollAtMs: Date.parse(AT),
          lastGoodPollAtMs: Date.parse(AT),
          frameGuard: {
            suspectStreak: 0,
            suspectFramesTotal: 0,
            lastReason: null,
            lastAt: null,
          },
        },
        state: {
          limits: { maxChargeW: 2400, maxDischargeW: 800 },
          pollIntervalMs: 5000,
          initial: null,
          lastRawFrame: (stuffedDump() as { data: { last_poll: never } }).data
            .last_poll,
          cleanerLastAccepted: {},
          cleanerLastAcceptedAtMs: {},
        },
        writeHistory: [],
        controlRegisters: {
          fetched_at: AT,
          registers: {},
          key_registers: {},
          range: [3000, 3130],
          error: null,
        },
      })
    );
    const kept = storedDump(JSON.parse(line.slice(line.indexOf(' ') + 1)), {
      at: AT,
      name: 'Thuisaccu',
      ids: [DATA_ID],
    });
    expectNoSecret(kept.text);
  });

  it('everything the store holds after a press, the name included', () => {
    const settings = memorySettings();
    const scheduler = {
      now: () => Date.parse(AT),
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
    } as unknown as Scheduler;
    const diag = new BatteryDiagnostics({
      store: new DiagStore(() => settings),
      key: 'bat-1',
      // As drivers/battery/device.ts hands it over.
      name: () => diagDisplayName(`Thuisaccu ${DATA_ID}`, [DATA_ID], 'Accu'),
      scheduler,
      session: () => null,
      loadBaseline: () => null,
      saveBaseline: async () => {},
      log: () => {},
      error: () => {},
    });
    diag.recordDump(stuffedDump(), [DATA_ID]);
    expectNoSecret(JSON.stringify(settings.values));
    expect(
      (settings.values.diagDevices as Record<string, { name: string }>)[
        'bat-1'
      ]!.name
    ).toBe('Thuisaccu');
  });
});

describe('the battery name beside the diagnostics', () => {
  it('without the serial it was named after, any case', () => {
    expect(
      diagDisplayName('Thuisaccu SN0042TEST', ['SN0042TEST'], 'Accu')
    ).toBe('Thuisaccu');
    expect(
      diagDisplayName('Home battery sn0042test', ['SN0042TEST'], 'Accu')
    ).toBe('Home battery');
    // Also when the id given is another one: it looks like a serial.
    expect(diagDisplayName('Thuisaccu AB2400C1D2E3F4', [null], 'Accu')).toBe(
      'Thuisaccu'
    );
  });

  it('a name someone typed stays as typed', () => {
    expect(diagDisplayName('Accu zolder (oost) 2', [DATA_ID], 'Accu')).toBe(
      'Accu zolder (oost) 2'
    );
    expect(diagDisplayName('Accu X2400 2026', [], 'Accu')).toBe(
      'Accu X2400 2026'
    );
    expect(diagDisplayName('Batterie à côté', [], 'Accu')).toBe(
      'Batterie à côté'
    );
  });

  it('the fallback when nothing is left', () => {
    expect(diagDisplayName(DATA_ID, [DATA_ID], 'Accu')).toBe('Accu');
    expect(diagDisplayName('', [], 'Battery')).toBe('Battery');
    expect(diagDisplayName(undefined, [], 'Accu')).toBe('Accu');
  });
});

describe('the file name', () => {
  it('without the address a battery paired since 0.5.0 is named after', () => {
    expect(diagFileStem('Thuisaccu 192.168.1.77', [])).toBe('thuisaccu');
    expect(diagFileStem('Home battery 10.0.0.5:8080', [])).toBe('home-battery');
    expect(diagFileStem('Accu 2 schuur', [])).toBe('accu-2-schuur');
  });
});
