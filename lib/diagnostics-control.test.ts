import { describe, expect, it, vi } from 'vitest';
import {
  buildDiagnostics,
  readDiagnosticsControl,
  isSerialKey,
  registerFallback,
  REDACTED,
  REGISTER_RANGE,
  REGISTER_RANGE_FALLBACK,
  type DiagnosticsInput,
} from './diagnostics';
import { CONTROL_SETTING_FIELDS, MASK } from './diag/control-settings';
import type { ControlListReply } from './session';
import { ResponseShapeError } from './protocol/frames';

/** 0.5.0: the control reads behind the diagnostics button. */

const NOW = Date.UTC(2026, 11, 17, 9, 30, 0);
const now = () => NOW;

const answered: ControlListReply = {
  response: 'EnergycontrolparametersList',
  fields: {
    MeterSelector: '1',
    SystemMaxPowerLimit: '2400,2400,0,0',
    MeterSN: 'SECRET-SN',
  },
  responseKeys: ['ControlInfoField'],
};

function registersOf(addrs: number[]): Record<string, string> {
  return Object.fromEntries(addrs.map(a => [String(a), String(a % 7)]));
}

describe('readDiagnosticsControl', () => {
  it('asks the named read first and skips the registers when it answers', async () => {
    const readList = vi.fn(async () => answered);
    const readRegisters = vi.fn(async (addrs: number[]) => registersOf(addrs));
    const out = await readDiagnosticsControl({ readList, readRegisters }, now);
    expect(readList).toHaveBeenCalledTimes(1);
    expect(readList).toHaveBeenCalledWith(CONTROL_SETTING_FIELDS);
    expect(readRegisters).not.toHaveBeenCalled();
    expect(out.controlSettings).toMatchObject({
      at: '2026-12-17T09:30:00.000Z',
      status: 'ok',
      fields: {
        MeterSelector: '1',
        SystemMaxPowerLimit: '2400,2400,0,0',
        MeterSN: MASK,
      },
      registers: null,
    });
    expect(out.controlRegisters.registers).toEqual({});
    expect(out.controlRegisters.error).toMatch(
      /not read: the battery answered EnergycontrolparametersList/
    );
    expect(JSON.stringify(out)).not.toContain('SECRET');
  });

  it('falls back to the register reads of 0.4.29 only when it gets no answer', async () => {
    const order: string[] = [];
    const readList = vi.fn(async () => {
      order.push('list');
      return null;
    });
    const readRegisters = vi.fn(async (addrs: number[]) => {
      order.push(`registers ${addrs.length}`);
      return registersOf(addrs);
    });
    const out = await readDiagnosticsControl({ readList, readRegisters }, now);
    expect(order).toEqual(['list', `registers ${REGISTER_RANGE.length}`]);
    expect(out.controlSettings.status).toBe('no_answer');
    expect(out.controlSettings.registers).toMatchObject({
      ok: true,
      count: 131,
      range: [3000, 3130],
      error: null,
    });
    expect(out.controlSettings.registers?.values['3000']).toBe('4');
    expect(out.controlRegisters.range).toEqual([3000, 3130]);
    expect(Object.keys(out.controlRegisters.registers)).toHaveLength(131);
  });

  it('keeps the old wide-then-narrow fallback when the battery answers nothing', async () => {
    const readRegisters = vi.fn(async (_addrs: number[]) => null);
    const out = await readDiagnosticsControl(
      { readList: async () => null, readRegisters },
      now
    );
    expect(readRegisters.mock.calls.map(c => c[0])).toEqual([
      REGISTER_RANGE,
      REGISTER_RANGE_FALLBACK,
    ]);
    expect(out.controlSettings.status).toBe('no_answer');
    expect(out.controlSettings.registers).toEqual({
      ok: false,
      count: 0,
      range: null,
      values: {},
      error:
        'wide read returned no response; fallback also returned no response',
    });
  });

  it('takes a failing read for no answer, and still never throws', async () => {
    const out = await readDiagnosticsControl(
      {
        readList: async () => {
          throw new Error('socket hang up');
        },
        readRegisters: async () => {
          throw new ResponseShapeError(['Response']);
        },
      },
      now
    );
    expect(out.controlSettings.status).toBe('no_answer');
    expect(out.controlSettings.error).toBe('read failed: socket hang up');
    expect(out.controlSettings.registers?.ok).toBe(false);
    expect(out.controlRegisters.error).toMatch(/unexpected response shape/);
  });

  it('a reply to another question counts as no answer: registers are read', async () => {
    const readRegisters = vi.fn(async (addrs: number[]) => registersOf(addrs));
    const out = await readDiagnosticsControl(
      {
        readList: async () => ({
          response: 'EnergyParameter',
          fields: null,
          responseKeys: ['SSumInfoList'],
        }),
        readRegisters,
      },
      now
    );
    expect(readRegisters).toHaveBeenCalledTimes(1);
    expect(out.controlSettings).toMatchObject({
      status: 'no_answer',
      reply: 'EnergyParameter',
    });
  });

  it('an answer without settings is an answer: no register reads', async () => {
    const readRegisters = vi.fn(async (addrs: number[]) => registersOf(addrs));
    const out = await readDiagnosticsControl(
      {
        readList: async () => ({
          response: 'EnergycontrolparametersList',
          fields: null,
          responseKeys: ['Result'],
        }),
        readRegisters,
      },
      now
    );
    expect(readRegisters).not.toHaveBeenCalled();
    expect(out.controlSettings).toMatchObject({
      status: 'other_reply',
      responseKeys: ['Result'],
    });
  });
});

describe('registerFallback', () => {
  it('keeps strings, drops unset values and counts what is left', () => {
    expect(
      registerFallback({
        fetched_at: '',
        registers: { '3000': '1', '3001': null, '3002': 5 },
        key_registers: {},
        range: [3000, 3039],
        error: null,
      })
    ).toEqual({
      ok: true,
      count: 2,
      range: [3000, 3039],
      values: { '3000': '1', '3002': '5' },
      error: null,
    });
  });
});

describe('buildDiagnostics with the control settings', () => {
  function input(over: Partial<DiagnosticsInput> = {}): DiagnosticsInput {
    return {
      homeyVersion: '13.5.0',
      appVersion: '0.5.0',
      brand: 'sunpura',
      host: '192.168.1.77',
      port: 8080,
      snapshot: {
        brand: 'sunpura',
        telemetry: null,
        identity: null,
        workMode: null,
        commandedTargetPowerW: 0,
        minSoc: 10,
        maxSoc: 100,
        hasStorageList: true,
        available: true,
        consecutiveFailedPolls: 0,
        lastPollAtMs: null,
        lastGoodPollAtMs: null,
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
        lastRawFrame: null,
        cleanerLastAccepted: {},
        cleanerLastAcceptedAtMs: {},
      },
      writeHistory: [],
      controlRegisters: {
        fetched_at: '',
        registers: {},
        key_registers: {},
        range: [3000, 3130],
        error: null,
      },
      ...over,
    };
  }

  it('adds control_settings after the sections of HA, masked', async () => {
    const { controlSettings, controlRegisters } = await readDiagnosticsControl(
      { readList: async () => answered, readRegisters: async () => null },
      now
    );
    const dump = buildDiagnostics(
      input({ controlSettings, controlRegisters })
    ) as { data: Record<string, unknown> };
    const keys = Object.keys(dump.data);
    expect(keys.slice(-2)).toEqual(['write_history', 'control_settings']);
    expect(dump.data.control_settings).toEqual({
      read_at: '2026-12-17T09:30:00.000Z',
      status: 'ok',
      fields: {
        MeterSelector: '1',
        SystemMaxPowerLimit: '2400,2400,0,0',
        // In the dump the serial pass marks it as HA does.
        MeterSN: REDACTED,
      },
      response_keys: [],
      reply: null,
      error: null,
    });
    expect(JSON.stringify(dump)).not.toContain('SECRET');
  });

  it('without them the dump has exactly the sections it had', () => {
    const dump = buildDiagnostics(input()) as { data: Record<string, unknown> };
    expect(Object.keys(dump.data)).not.toContain('control_settings');
  });

  it('hides the serials and ids of coupled plugs and meters in last_poll', () => {
    const base = input();
    const dump = buildDiagnostics(
      input({
        state: {
          ...base.state,
          lastRawFrame: {
            Response: 'EnergyParameter',
            SerialNumber: 42,
            SSumInfoList: { TotalPVPower: 1 },
            PlugInfoList: [
              { DevAddr: 3, PlugSN: 'SECRET-PLUG', PlugActvePower: 57 },
            ],
            meterList: [
              { SN: 'SECRET-M', id: 'SECRET-ID', power: 412, type: 3 },
              { SN: '', id: null, power: 0 },
            ],
          },
        },
      })
    ) as { data: { last_poll: Record<string, unknown> } };
    const poll = dump.data.last_poll;
    expect(JSON.stringify(dump)).not.toContain('SECRET');
    // The request sequence number is no serial: it stays.
    expect(poll.SerialNumber).toBe(42);
    expect(poll.PlugInfoList).toEqual([
      { DevAddr: 3, PlugSN: REDACTED, PlugActvePower: 57 },
    ]);
    expect(poll.meterList).toEqual([
      { SN: REDACTED, id: REDACTED, power: 412, type: 3 },
      { SN: '', id: null, power: 0 },
    ]);
  });

  it('isSerialKey: a key ending in SN, or id', () => {
    for (const key of [
      'SN',
      'PlugSN',
      'ChargerSN',
      'HotSN',
      'deviceSn',
      'id',
    ]) {
      expect(isSerialKey(key), key).toBe(true);
    }
    for (const key of ['SerialNumber', 'DevAddr', 'power', 'Valid', 'ids']) {
      expect(isSerialKey(key), key).toBe(false);
    }
  });
});
