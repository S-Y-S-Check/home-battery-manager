import { describe, expect, it, vi } from 'vitest';
import type { CommandCheck, Scheduler } from '../session';
import { SHOWN_BY_NAME_MS } from '../protocol/named-check';
import { DiagStore, type SettingsLike } from './diag-store';
import {
  BatteryDiagnostics,
  MAX_CHANGE_LOG_LINES,
  OWN_STALE_WRITE_INTERVAL_MS,
  SERIAL_ECHO_WRITE_INTERVAL_MS,
  WATCHED_WRITE_INTERVAL_MS,
  type DiagSession,
} from './battery-diagnostics';
import type { RegisterWatchBaseline } from './register-watch';
import { readControlWatch } from './control-history';
import { controlSettingsFrom } from './control-settings';
import sunpuraPvAndAc from '../../test/fixtures/sunpura-pv-and-ac.json';

function memorySettings(): SettingsLike & { values: Record<string, unknown> } {
  const values: Record<string, unknown> = {};
  return {
    values,
    get: key => values[key],
    set: (key, value) => {
      values[key] = structuredClone(value);
    },
  };
}

function setup(session: DiagSession | null) {
  let now = Date.parse('2026-12-01T08:00:00Z');
  const scheduler: Scheduler = {
    setTimeout: () => ({}),
    clearTimeout: () => undefined,
    now: () => now,
  };
  const settings = memorySettings();
  const store = new DiagStore(() => settings, true);
  const log = vi.fn();
  const error = vi.fn();
  const saved: RegisterWatchBaseline[] = [];
  const diagnostics = new BatteryDiagnostics({
    store,
    key: 'bat-1',
    name: () => 'S2400',
    scheduler,
    session: () => session,
    loadBaseline: () => null,
    saveBaseline: async baseline => {
      saved.push(baseline);
    },
    log,
    error,
  });
  return {
    diagnostics,
    store,
    log,
    error,
    saved,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const frame = sunpuraPvAndAc.last_poll as Record<string, unknown>;

function frameWithTemperature(value: number): Record<string, unknown> {
  const copy = structuredClone(frame) as {
    Storage_list: Record<string, unknown>[];
  };
  copy.Storage_list[0]!.BatteryTemperature = value;
  return copy;
}

describe('BatteryDiagnostics field inventory', () => {
  it('stores and logs the inventory once, not on every poll', () => {
    const { diagnostics, store, log } = setup(null);
    diagnostics.observeFrame(frame);
    diagnostics.observeFrame(frame);
    diagnostics.observeFrame(frame);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toMatch(/^telemetry fields: first frame/);
    const stored = store.devices()['bat-1']!;
    expect(stored.name).toBe('S2400');
    expect(stored.inventory?.unitCount).toBe(1);
    expect(stored.inventory?.watched).toEqual({});
  });

  it('logs a new field straight away, raw', () => {
    const { diagnostics, log } = setup(null);
    diagnostics.observeFrame(frame);
    diagnostics.observeFrame(frameWithTemperature(231));
    const lines = log.mock.calls.map(call => String(call[0]));
    expect(lines[1]).toBe('telemetry fields: unit + [BatteryTemperature]');
    expect(lines[2]).toBe(
      'watched telemetry fields (raw, unit unknown): {"BatteryTemperature":{"summary":null,"units":[231]}}'
    );
  });

  it('writes moving watched values at most once a minute', () => {
    const { diagnostics, store, advance } = setup(null);
    diagnostics.observeFrame(frameWithTemperature(231));
    advance(5_000);
    diagnostics.observeFrame(frameWithTemperature(232));
    expect(
      store.devices()['bat-1']!.inventory?.watched.BatteryTemperature?.units
    ).toEqual([231]);
    advance(WATCHED_WRITE_INTERVAL_MS);
    diagnostics.observeFrame(frameWithTemperature(233));
    expect(
      store.devices()['bat-1']!.inventory?.watched.BatteryTemperature?.units
    ).toEqual([233]);
  });

  it('ignores a missing frame and never throws', () => {
    const { diagnostics, error } = setup(null);
    expect(() => diagnostics.observeFrame(null)).not.toThrow();
    expect(error).not.toHaveBeenCalled();
  });
});

describe('BatteryDiagnostics register watch', () => {
  it('reads through the session, stores the state and saves the baseline', async () => {
    const session: DiagSession = {
      readControlRegisters: vi.fn(async () => ({
        ...sunpuraPvAndAc.registers,
      })),
      readControlFields: vi.fn(async () => null),
    };
    const { diagnostics, store, saved } = setup(session);
    await diagnostics.readNow();
    expect(session.readControlRegisters).toHaveBeenCalled();
    expect(session.readControlFields).not.toHaveBeenCalled();
    expect(store.devices()['bat-1']!.registerWatch?.registers).toMatchObject({
      ok: true,
      count: 131,
    });
    expect(saved).toHaveLength(1);
  });

  it('does nothing against the battery between leases', async () => {
    const { diagnostics, store, saved } = setup(null);
    await diagnostics.readNow();
    expect(store.devices()['bat-1']!.registerWatch?.registers.ok).toBe(false);
    expect(saved).toHaveLength(0);
  });

  it('limits the change lines it logs per read', async () => {
    let call = 0;
    const session: DiagSession = {
      readControlRegisters: async () => {
        call += 1;
        const out: Record<string, string> = {};
        for (let r = 3000; r <= 3130; r += 1) out[String(r)] = String(call);
        return out;
      },
      readControlFields: async () => null,
    };
    const { diagnostics, log } = setup(session);
    await diagnostics.readNow();
    log.mockClear();
    await diagnostics.readNow();
    const changeLines = log.mock.calls
      .map(c => String(c[0]))
      .filter(line => line.startsWith('changed:'));
    expect(changeLines).toHaveLength(MAX_CHANGE_LOG_LINES + 1);
    expect(changeLines.at(-1)).toBe(
      `changed: ... and ${131 - MAX_CHANGE_LOG_LINES} more`
    );
  });

  it('drops itself from the Data page when removed', () => {
    const { diagnostics, store } = setup(null);
    diagnostics.observeFrame(frame);
    expect(store.devices()['bat-1']).toBeDefined();
    diagnostics.remove();
    expect(store.devices()['bat-1']).toBeUndefined();
  });

  it('does not write a device back that was removed mid-read', async () => {
    let release: (value: Record<string, unknown>) => void = () => undefined;
    const session: DiagSession = {
      readControlRegisters: () =>
        new Promise(resolve => {
          release = resolve;
        }),
      readControlFields: async () => null,
    };
    const { diagnostics, store, saved } = setup(session);
    const reading = diagnostics.readNow();
    diagnostics.remove();
    release({ ...sunpuraPvAndAc.registers });
    await reading;
    diagnostics.observeFrame(frame);
    expect(store.devices()['bat-1']).toBeUndefined();
    expect(saved).toHaveLength(0);
  });
});

describe('BatteryDiagnostics serial echo (0.5.6)', () => {
  const none = { seen: [], strays: 0, lapses: 0, echoing: true };

  it('stores the counters at once, and again only when they change', () => {
    const { diagnostics, store, advance } = setup(null);
    const set = vi.spyOn(store, 'updateDevice');
    diagnostics.observeSerialEcho(none);
    diagnostics.observeSerialEcho({ ...none });
    diagnostics.observeSerialEcho(null);
    expect(set).toHaveBeenCalledTimes(1);
    const first = store.devices()['bat-1']!.serialEcho!;
    expect(first).toEqual({
      ...none,
      since: '2026-12-01T08:00:00.000Z',
      at: '2026-12-01T08:00:00.000Z',
    });

    advance(SERIAL_ECHO_WRITE_INTERVAL_MS);
    diagnostics.observeSerialEcho({
      ...none,
      seen: ['GET EnergyParameter'],
    });
    expect(set).toHaveBeenCalledTimes(2);
    const next = store.devices()['bat-1']!.serialEcho!;
    expect(next.seen).toEqual(['GET EnergyParameter']);
    // The count goes on: "since" stays, "at" moves.
    expect(next.since).toBe(first.since);
    expect(next.at).toBe('2026-12-01T08:01:00.000Z');
  });

  it('writes moving counters at most once a minute', () => {
    const { diagnostics, store, advance } = setup(null);
    const set = vi.spyOn(store, 'updateDevice');
    diagnostics.observeSerialEcho(none);
    for (let strays = 1; strays <= 20; strays++) {
      advance(2_000);
      diagnostics.observeSerialEcho({ ...none, strays });
    }
    expect(set).toHaveBeenCalledTimes(1);
    advance(SERIAL_ECHO_WRITE_INTERVAL_MS);
    diagnostics.observeSerialEcho({ ...none, strays: 21 });
    expect(set).toHaveBeenCalledTimes(2);
    expect(store.devices()['bat-1']!.serialEcho!.strays).toBe(21);
  });

  it('a client that starts again (counters back to zero) starts a new since', () => {
    const { diagnostics, store, advance } = setup(null);
    diagnostics.observeSerialEcho({ ...none, strays: 3, lapses: 1 });
    advance(5 * 60_000);
    diagnostics.observeSerialEcho(none);
    const stored = store.devices()['bat-1']!.serialEcho!;
    expect(stored.strays).toBe(0);
    expect(stored.since).toBe('2026-12-01T08:05:00.000Z');
  });

  it('keeps the other diagnostics of the device and never throws', () => {
    const { diagnostics, store, error, advance } = setup(null);
    diagnostics.observeFrame(frame);
    diagnostics.observeSerialEcho(none);
    expect(store.devices()['bat-1']!.inventory?.unitCount).toBe(1);
    vi.spyOn(store, 'updateDevice').mockImplementation(() => {
      throw new Error('settings gone');
    });
    advance(SERIAL_ECHO_WRITE_INTERVAL_MS);
    expect(() =>
      diagnostics.observeSerialEcho({ ...none, strays: 1 })
    ).not.toThrow();
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('another client with as many kinds but other ones starts a new since', () => {
    const { diagnostics, store, advance } = setup(null);
    diagnostics.observeSerialEcho({
      ...none,
      seen: ['GET EnergyParameter', 'SET Energycontrolparameters'],
    });
    advance(5 * 60_000);
    diagnostics.observeSerialEcho({
      ...none,
      seen: ['GET DeviceManagement', 'GET EnergyParameter'],
    });
    expect(store.devices()['bat-1']!.serialEcho!.since).toBe(
      '2026-12-01T08:05:00.000Z'
    );
  });

  it('after removal nothing is written back', () => {
    const { diagnostics, store } = setup(null);
    diagnostics.remove();
    diagnostics.observeSerialEcho(none);
    expect(store.devices()['bat-1']).toBeUndefined();
  });
});

describe('BatteryDiagnostics: the button read into the schedule history (0.6.1)', () => {
  it('a read with an answer lands in the history, with its answer time', () => {
    let now = Date.parse('2026-12-01T08:00:00Z');
    const scheduler: Scheduler = {
      setTimeout: () => ({}),
      clearTimeout: () => undefined,
      now: () => now,
    };
    const settings = memorySettings();
    const store = new DiagStore(() => settings, true);
    const diagnostics = new BatteryDiagnostics({
      store,
      key: 'bat-1',
      name: () => 'S2400',
      scheduler,
      session: () => null,
      loadBaseline: () => null,
      saveBaseline: async () => undefined,
      log: vi.fn(),
      error: vi.fn(),
      controlWatch: {
        session: () => null,
        database: () => null,
        timeZone: () => 'Europe/Amsterdam',
        tile: () => 'self',
      },
    });
    diagnostics.start();
    const at = new Date(now).toISOString();
    now += 640;
    diagnostics.recordControlSettings(
      controlSettingsFrom(
        {
          response: 'EnergycontrolparametersList',
          fields: {
            PeriodValidTimestamp: '2026-12-02 00:00:00',
            PowerControlPeriod1: '1,17:0,21:0,0,4000,0,100,10',
          },
          responseKeys: [],
        },
        at
      )
    );
    const kept = readControlWatch(store.controlWatch('bat-1'));
    expect(kept.changes).toHaveLength(1);
    expect(kept.changes[0]).toMatchObject({ at, ms: 640 });
    expect(kept.lastSunpura?.at).toBe(at);
    // The button's own slot as before.
    expect(store.devices()['bat-1']!.controlSettings?.at).toBe(at);
    diagnostics.stop();
  });
});

describe('BatteryDiagnostics own stale answers (0.6.7)', () => {
  const none = {
    reported: true,
    streak: 0,
    total: 0,
    lastAtMs: null,
    lastReason: null,
    maxAgeMs: 0,
  };

  it('stores the count at once, then only what changed, at most once a minute', () => {
    const { diagnostics, store, advance } = setup(null);
    const set = vi.spyOn(store, 'updateDevice');
    diagnostics.observeOwnStale(none);
    diagnostics.observeOwnStale({ ...none });
    diagnostics.observeOwnStale(null);
    expect(set).toHaveBeenCalledTimes(1);
    expect(store.devices()['bat-1']!.ownStale).toEqual({
      reported: true,
      now: false,
      total: 0,
      lastAt: null,
      lastReason: null,
      maxAgeMs: 0,
      since: '2026-12-01T08:00:00.000Z',
    });

    for (let n = 1; n <= 20; n++) {
      advance(2_000);
      diagnostics.observeOwnStale({
        ...none,
        streak: n,
        total: n,
        lastAtMs: Date.parse('2026-12-01T08:00:00Z') + n * 2_000,
        lastReason: 'stale',
      });
    }
    expect(set).toHaveBeenCalledTimes(1);
    advance(OWN_STALE_WRITE_INTERVAL_MS);
    // Fresh again: the count stays, "now" goes back.
    diagnostics.observeOwnStale({
      ...none,
      total: 20,
      lastAtMs: Date.parse('2026-12-01T08:00:40Z'),
      lastReason: 'stale',
    });
    expect(set).toHaveBeenCalledTimes(2);
    expect(store.devices()['bat-1']!.ownStale).toMatchObject({
      now: false,
      total: 20,
      lastAt: '2026-12-01T08:00:40.000Z',
      lastReason: 'stale',
      since: '2026-12-01T08:00:00.000Z',
    });
  });

  it('a new session (count back to zero) starts a new since', () => {
    const { diagnostics, store, advance } = setup(null);
    diagnostics.observeOwnStale({ ...none, total: 3 });
    advance(5 * 60_000);
    diagnostics.observeOwnStale(none);
    expect(store.devices()['bat-1']!.ownStale).toMatchObject({
      total: 0,
      since: '2026-12-01T08:05:00.000Z',
    });
  });

  it('never throws, and writes nothing back after removal', () => {
    const { diagnostics, store, error } = setup(null);
    vi.spyOn(store, 'updateDevice').mockImplementation(() => {
      throw new Error('settings gone');
    });
    expect(() => diagnostics.observeOwnStale(none)).not.toThrow();
    expect(diagnostics.observeFirmware('1.0', 'identity')).toBeNull();
    expect(error).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
    diagnostics.remove();
    diagnostics.observeOwnStale(none);
    diagnostics.observeFirmware('1.0', 'identity');
    expect(store.devices()['bat-1']).toBeUndefined();
  });
});

describe('BatteryDiagnostics firmware (0.6.7)', () => {
  it('stores the first version, tells a change once, and not after a restart', () => {
    const one = setup(null);
    const set = vi.spyOn(one.store, 'updateDevice');
    expect(one.diagnostics.observeFirmware('1.0', 'identity')).toBeNull();
    expect(one.diagnostics.observeFirmware('1.0', 'identity')).toBeNull();
    expect(one.diagnostics.observeFirmware(undefined, 'identity')).toBeNull();
    expect(set).toHaveBeenCalledTimes(1);
    one.advance(60_000);
    expect(one.diagnostics.observeFirmware('1.1', 'identity')).toEqual({
      from: '1.0',
      to: '1.1',
    });
    expect(one.diagnostics.observeFirmware('1.1', 'identity')).toBeNull();
    expect(one.store.devices()['bat-1']!.firmware).toEqual({
      version: '1.1',
      since: '2026-12-01T08:01:00.000Z',
      before: '1.0',
      source: 'identity',
    });
    // The app starts again on the same store.
    const again = new BatteryDiagnostics({
      store: one.store,
      key: 'bat-1',
      name: () => 'S2400',
      scheduler: {
        setTimeout: () => ({}),
        clearTimeout: () => undefined,
        now: () => Date.parse('2026-12-02T08:00:00Z'),
      },
      session: () => null,
      loadBaseline: () => null,
      saveBaseline: async () => undefined,
      log: vi.fn(),
      error: vi.fn(),
    });
    // New firmware while the app was off: the stored version counts.
    expect(again.observeFirmware('1.2', 'identity')).toEqual({
      from: '1.1',
      to: '1.2',
    });
  });

  it('a battery removed and added again starts without a message', () => {
    const { diagnostics, store } = setup(null);
    diagnostics.observeFirmware('1.0', 'identity');
    diagnostics.remove();
    expect(store.devices()['bat-1']).toBeUndefined();
  });
});

describe('0.6.7: the last command', () => {
  const check: CommandCheck = {
    atMs: Date.parse('2026-12-01T08:00:00Z'),
    operation: 'battery_control(charge, 2000W)',
    answered: true,
    asked: true,
    readAtMs: Date.parse('2026-12-01T08:00:00Z') + SHOWN_BY_NAME_MS,
    by: 'name',
    entries: [{ register: '3021', expected: '0', actual: '1', match: false }],
    twice: true,
  };
  // The first look differed too: a message needs two of them.
  const first: CommandCheck = {
    ...check,
    readAtMs: check.atMs + 1000,
    twice: false,
  };

  it('is stored beside the rest, and told once', () => {
    const { diagnostics, store } = setup(null);
    diagnostics.observeFrame(frame);
    expect(diagnostics.observeCommand(first, true)).toBeNull();
    const told = diagnostics.observeCommand(check, true);
    expect(told?.differs).toEqual([
      { what: 'ai', register: '3021', asked: '0', found: '1' },
    ]);
    const stored = store.devices()['bat-1']!;
    expect(stored.command).toEqual(told);
    expect(stored.inventory?.unitCount).toBe(1);
    expect(diagnostics.observeCommand(check, true)).toBeNull();
  });

  it('a store that fails neither loses nor repeats the message; a removed device stores nothing', () => {
    const { diagnostics, store, error } = setup(null);
    const set = vi.spyOn(store, 'updateDevice').mockImplementation(() => {
      throw new Error('settings gone');
    });
    expect(diagnostics.observeCommand(first, true)).toBeNull();
    expect(diagnostics.observeCommand(check, true)).not.toBeNull();
    expect(diagnostics.observeCommand(check, true)).toBeNull();
    expect(error).toHaveBeenCalledTimes(2);
    set.mockRestore();
    diagnostics.remove();
    expect(diagnostics.observeCommand(check, true)).toBeNull();
    expect(store.devices()).toEqual({});
  });
});
