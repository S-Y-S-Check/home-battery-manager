import { describe, expect, it } from 'vitest';
import {
  buildDiagnostics,
  DIAGNOSTICS_MARKER,
  formatDiagnosticsLine,
  REDACTED,
  type DiagnosticsInput,
} from '../diagnostics';
import type { SessionDiagnosticsState, WriteHistoryEntry } from '../session';
import {
  CONTROL_SETTING_FIELDS,
  controlSettingsFrom,
} from './control-settings';
import {
  boundedText,
  cutMark,
  DIAG_EXPORT_MAX_BYTES,
  diagFileStem,
  dumpMeta,
  exportSafe,
  storedDump,
} from './diag-export';

/**
 * 0.5.0: the dump of the diagnostics button, kept for the export on tab
 * Systeem: exactly the redacted text of the log, its size bounded, and a file
 * name without serial number.
 */

const AT = '2026-12-17T08:41:00.000Z';

// Test serials: none of these may ever reach the stored text.
const SECRETS = [
  'SECRETUNIT1',
  'SECRETUNIT2',
  'SECRETIDENT',
  'SECRETPLUG',
  'SECRETMETER1',
  'SECRETMETER2',
  'SECRETID1',
  'SECRETID2',
  'SECRETLOGGER',
  'SECRETCTL',
  'SECRETWIFI',
  '192.168.1.77',
];

// A battery unit as a full frame carries it: 40 fields, numbers as the
// battery sends them (made up), its serial under StorageSN.
function unit(devAddr: number, serial: string): Record<string, unknown> {
  const out: Record<string, unknown> = { DevAddr: devAddr, StorageSN: serial };
  for (let i = 0; i < 38; i++) out[`UnitField${i}`] = 1000 + i * 7;
  return out;
}

function frame(units = 1): Record<string, unknown> {
  const summary: Record<string, unknown> = {};
  for (let i = 0; i < 20; i++) summary[`SumField${i}`] = 2000 + i * 3;
  return {
    Response: 'EnergyParameter',
    SerialNumber: 4711,
    Target: 'Homey',
    datalogSn: 'SECRETLOGGER',
    Storage_list: Array.from({ length: units }, (_, i) =>
      unit(i + 1, i === 0 ? 'SECRETUNIT1' : 'SECRETUNIT2')
    ),
    SSumInfoList: summary,
    PlugInfoList: [
      {
        DataAgeMs: 1180,
        DataStale: 0,
        DevAddr: 3,
        FansDevType: 0,
        PlugActvePower: 57,
        PlugCurrent: 1,
        PlugElectricity: 12.34,
        PlugRatePower: 3680,
        PlugSN: 'SECRETPLUG',
        PlugStatus: 1,
        PlugVol: 2301,
        IsInterconnect: 1,
        IsThirdParty: 0,
      },
    ],
    meterList: [
      {
        DataAgeMs: 800,
        DataStale: 0,
        SN: 'SECRETMETER1',
        defaultMeter: 1,
        id: 'SECRETID1',
        isThirdParty: 1,
        power: 412,
        status: 1,
        type: 3,
      },
      {
        DataAgeMs: 9000,
        DataStale: 1,
        SN: 'SECRETMETER2',
        defaultMeter: 0,
        id: 'SECRETID2',
        isThirdParty: 0,
        power: 0,
        status: 0,
        type: 1,
      },
    ],
    ChargerInfoList: [],
    HotInfoList: [],
  };
}

function writeEntry(n: number): WriteHistoryEntry {
  return {
    timestampMs: Date.parse(AT) - n * 60_000,
    operation: `discharge(${600 + n}W)`,
    payload: { '3000': '1', '3030': '1', '3003': `00:00-23:59,${600 + n}` },
    attempts: 1,
    ok: true,
    waitMs: 0,
    writeMs: 40,
    verify: [{ register: '3030', expected: '1', actual: '1', match: true }],
  };
}

function input(units = 1): DiagnosticsInput {
  const registers: Record<string, unknown> = {};
  for (let a = 3000; a <= 3130; a++) registers[String(a)] = String(a % 97);
  const fields: Record<string, string> = {};
  for (const name of CONTROL_SETTING_FIELDS) {
    fields[name] = '1,20261218,0,07:00,08:00,600,0,6,90,15';
  }
  fields.MeterSN = 'SECRETCTL';
  const state: SessionDiagnosticsState = {
    limits: { maxChargeW: 2400, maxDischargeW: 800 },
    pollIntervalMs: 5000,
    initial: {
      minSoc: 10,
      maxSoc: 100,
      workMode: 'self_consumption',
      targetPowerW: 0,
    },
    lastRawFrame: frame(units),
    cleanerLastAccepted: { battery_soc: 44, grid_power: -120, pv_power: 651 },
    cleanerLastAcceptedAtMs: {
      battery_soc: Date.parse(AT),
      grid_power: Date.parse(AT),
      pv_power: Date.parse(AT),
    },
  };
  return {
    homeyVersion: '13.5.4',
    appVersion: '0.5.0',
    brand: 'sunpura',
    host: '192.168.1.77',
    port: 8080,
    snapshot: {
      brand: 'sunpura',
      telemetry: null,
      identity: { serial: 'SECRETIDENT', firmware: '1.4.9', model: 'X' },
      workMode: 'custom',
      commandedTargetPowerW: -600,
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
    state,
    writeHistory: [1, 2, 3, 4, 5, 6].map(writeEntry),
    controlRegisters: {
      fetched_at: AT,
      registers,
      key_registers: { 'EMS enable (3000)': '1' },
      range: [3000, 3130],
      error: null,
    },
    controlSettings: controlSettingsFrom(
      {
        response: 'EnergycontrolparametersList',
        fields,
        responseKeys: ['ControlInfoField'],
      },
      AT
    ),
  };
}

const opts = { at: AT, name: 'Thuisaccu', ids: ['SECRETIDENT'] };

describe('the kept dump is the redacted text of the log', () => {
  it('a realistic dump: whole, and character for character the log line', () => {
    const dump = buildDiagnostics(input());
    const kept = storedDump(dump, opts);
    expect(formatDiagnosticsLine(dump)).toBe(
      `${DIAGNOSTICS_MARKER} ${kept.text}`
    );
    expect(kept.cut).toEqual([]);
    expect(kept.bytes).toBe(kept.fullBytes);
    expect(kept.bytes).toBe(Buffer.byteLength(kept.text, 'utf8'));
    // Measured: one unit with a plug and two meters, 131 registers, five
    // writes and 31 settings; four units. Far under the limit.
    expect(kept.bytes).toBeGreaterThan(6_000);
    expect(kept.bytes).toBeLessThan(12_000);
    const four = storedDump(buildDiagnostics(input(4)), opts);
    expect(four.bytes).toBeLessThan(16_000);
    expect(four.cut).toEqual([]);
    expect(DIAG_EXPORT_MAX_BYTES).toBeGreaterThanOrEqual(5 * four.bytes);
    expect(kept.at).toBe(AT);
    expect(kept.file).toBe('thuisaccu');
  });

  it('never carries a serial number, id, address or the wifi block', () => {
    const kept = storedDump(buildDiagnostics(input(2)), opts);
    for (const secret of SECRETS) expect(kept.text).not.toContain(secret);
    expect(kept.text).not.toMatch(/DeviceManagement/i);
    const parsed = JSON.parse(kept.text) as {
      data: {
        device: Record<string, unknown>;
        last_poll: { meterList: Array<Record<string, unknown>> };
      };
    };
    expect(parsed.data.device.device_serial).toBe(REDACTED);
    expect(parsed.data.device.host).toBe(REDACTED);
    expect(parsed.data.last_poll.meterList[0]).toMatchObject({
      SN: REDACTED,
      id: REDACTED,
      power: 412,
    });
  });

  it('redacts again whatever it is handed, and keeps out the wifi block', () => {
    // Not through buildDiagnostics: the net under the export itself.
    const raw = {
      homey: { version: '13.5.4' },
      data: {
        host: '192.168.1.77',
        last_poll: {
          ...frame(2),
          DeviceManagement: { 56: 'SECRETWIFI', 57: 'SECRETWIFI' },
          WifiConfig: { name: 'SECRETWIFI' },
          Ssid2: 'SECRETWIFI',
        },
      },
    };
    const text = JSON.stringify(exportSafe(raw));
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    expect(text).toContain('"DeviceManagement":"**REDACTED**"');
    // Nothing else is touched.
    expect(text).toContain('"PlugActvePower":57');
    expect(text).toContain('"Response":"EnergyParameter"');
    // Unset stays unset, as the log's own redaction leaves it.
    expect(exportSafe({ ssid: '', WifiName: null, Token: 'x' })).toEqual({
      ssid: '',
      WifiName: null,
      Token: REDACTED,
    });
    // On a dump that is redacted already it changes nothing.
    const dump = buildDiagnostics(input(2));
    expect(JSON.stringify(exportSafe(dump))).toBe(JSON.stringify(dump));
    expect(exportSafe(null)).toBeNull();
    expect(exportSafe('text')).toBe('text');
  });
});

describe('the size limit', () => {
  it('leaves out the largest sections first and says so; still JSON', () => {
    const dump = buildDiagnostics(input()) as { data: Record<string, unknown> };
    const big = {
      ...dump,
      data: {
        ...dump.data,
        last_poll: { Storage_list: Array(5000).fill(unit(1, 'x')) },
      },
    };
    const out = boundedText(big, DIAG_EXPORT_MAX_BYTES);
    expect(out.bytes).toBeLessThanOrEqual(DIAG_EXPORT_MAX_BYTES);
    expect(out.fullBytes).toBeGreaterThan(DIAG_EXPORT_MAX_BYTES);
    expect(out.cut).toEqual(['data.last_poll']);
    const parsed = JSON.parse(out.text) as { data: Record<string, unknown> };
    expect(parsed.data.last_poll).toMatch(/^\*\*CUT: \d+ bytes\*\*$/);
    expect(parsed.data.control_registers).toEqual(dump.data.control_registers);
    expect(parsed.data.integration).toEqual(dump.data.integration);
  });

  it('several sections, in order of size, until it fits', () => {
    const dump = {
      homey: { version: '1' },
      data: { a: 'x'.repeat(600), b: 'y'.repeat(400), c: 'z'.repeat(50) },
    };
    const out = boundedText(dump, 300);
    expect(out.cut).toEqual(['data.a', 'data.b']);
    expect(JSON.parse(out.text)).toEqual({
      homey: { version: '1' },
      data: { a: cutMark(602), b: cutMark(402), c: 'z'.repeat(50) },
    });
  });

  it('only a note when even that does not fit, or there is no data', () => {
    const tooBig = boundedText({ homey: 'h'.repeat(500), data: { a: 1 } }, 100);
    expect(tooBig.cut).toEqual(['all']);
    expect(JSON.parse(tooBig.text)).toEqual({ cut: cutMark(tooBig.fullBytes) });
    expect(boundedText('w'.repeat(200), 100).cut).toEqual(['all']);
    expect(boundedText([1, 2, 3], 5).cut).toEqual(['all']);
    // Nothing to keep is kept as nothing.
    expect(boundedText(undefined).text).toBe('null');
  });

  it('counts bytes, not characters', () => {
    const out = boundedText({ data: { a: 'é'.repeat(60) } }, 100);
    expect(out.fullBytes).toBe(
      Buffer.byteLength(JSON.stringify({ data: { a: 'é'.repeat(60) } }))
    );
    expect(out.cut).toEqual(['data.a']);
  });

  it('a stored dump that was cut says so in its meta', () => {
    const kept = storedDump(
      { homey: {}, data: { last_poll: 'p'.repeat(2000), device: {} } },
      { ...opts, maxBytes: 500 }
    );
    expect(kept.cut).toEqual(['data.last_poll']);
    expect(dumpMeta(kept)).toEqual({
      at: AT,
      bytes: kept.bytes,
      fullBytes: kept.fullBytes,
      cut: ['data.last_poll'],
      file: 'thuisaccu',
    });
    expect('text' in dumpMeta(kept)).toBe(false);
  });
});

describe('the battery name for the file', () => {
  it('without its serial number, any case, and plain characters', () => {
    expect(diagFileStem('Thuisaccu SECRETIDENT', ['SECRETIDENT'])).toBe(
      'thuisaccu'
    );
    expect(diagFileStem('Home battery secretident', ['SECRETIDENT'])).toBe(
      'home-battery'
    );
    expect(diagFileStem('Accu schuur', ['P1SERIAL99', null, undefined])).toBe(
      'accu-schuur'
    );
    expect(diagFileStem('Accu Zolder (oost) #2', [])).toBe(
      'accu-zolder-oost-2'
    );
    expect(diagFileStem('Batterie à côté', [])).toBe('batterie-a-cote');
  });

  it('leaves out anything that looks like a serial number', () => {
    expect(diagFileStem('Thuisaccu AB2400C1D2E3F4', [])).toBe('thuisaccu');
    // A model name or a year stays.
    expect(diagFileStem('Accu X2400 2026', [])).toBe('accu-x2400-2026');
  });

  it('"accu" when nothing is left, and never longer than 40', () => {
    expect(diagFileStem('SECRETIDENT', ['SECRETIDENT'])).toBe('accu');
    expect(diagFileStem('', [])).toBe('accu');
    expect(diagFileStem(null, [])).toBe('accu');
    expect(diagFileStem('★★★', [])).toBe('accu');
    const long = diagFileStem(
      'Een heel lange naam voor de accu in de garage achter',
      []
    );
    expect(long.length).toBeLessThanOrEqual(40);
    expect(long).not.toMatch(/-$/);
    expect(long.startsWith('een-heel-lange-naam')).toBe(true);
  });
});
