import { describe, expect, it, vi } from 'vitest';
import {
  DIAG_KEYS,
  DiagStore,
  deviceDiagKey,
  diagHost,
  readDiagConfig,
  type SettingsLike,
  REGISTER_WATCH_ENABLED,
} from './diag-store';
import { emptyControlWatch } from './control-history';

function memorySettings(initial: Record<string, unknown> = {}): SettingsLike & {
  values: Record<string, unknown>;
  set: ReturnType<typeof vi.fn>;
} {
  const values: Record<string, unknown> = { ...initial };
  return {
    values,
    get: (key: string) => values[key],
    set: vi.fn((key: string, value: unknown) => {
      values[key] = structuredClone(value);
    }),
  };
}

describe('readDiagConfig', () => {
  it('defaults to every 5 minutes with named fields off', () => {
    expect(readDiagConfig(memorySettings())).toEqual({
      intervalMs: 300_000,
      readFieldNames: false,
    });
  });

  it('reads minutes, 0 switches off, nonsense falls back, large is capped', () => {
    const at = (value: unknown) =>
      readDiagConfig(memorySettings({ [DIAG_KEYS.intervalMin]: value }))
        .intervalMs;
    expect(at(15)).toBe(900_000);
    expect(at('2')).toBe(120_000);
    expect(at(0)).toBe(0);
    expect(at(-3)).toBe(0);
    expect(at('abc')).toBe(300_000);
    expect(at('')).toBe(300_000);
    expect(at(99999)).toBe(1440 * 60_000);
  });

  it('switches named fields on only for an explicit true', () => {
    const on = (value: unknown) =>
      readDiagConfig(memorySettings({ [DIAG_KEYS.readFieldNames]: value }))
        .readFieldNames;
    expect(on(true)).toBe(true);
    expect(on('true')).toBe(false);
    expect(on(1)).toBe(false);
  });
});

describe('deviceDiagKey', () => {
  it('hides the serial behind a short stable hash', () => {
    const key = deviceDiagKey('SN0123456789');
    expect(key).toMatch(/^bat-[0-9a-f]{8}$/);
    expect(key).not.toContain('0123456789');
    expect(deviceDiagKey('SN0123456789')).toBe(key);
  });
});

describe('DiagStore', () => {
  it('0.3.2: the register watch is off in this build, whatever is set', () => {
    const settings = memorySettings({
      [DIAG_KEYS.intervalMin]: 6,
      [DIAG_KEYS.readFieldNames]: true,
    });
    expect(REGISTER_WATCH_ENABLED).toBe(false);
    expect(new DiagStore(() => settings).config()).toEqual({
      intervalMs: 0,
      readFieldNames: false,
    });
    expect(new DiagStore(() => settings, true).config()).toEqual({
      intervalMs: 360_000,
      readFieldNames: true,
    });
  });

  it('merges device updates and keeps other devices', () => {
    const settings = memorySettings();
    const store = new DiagStore(() => settings);
    const now = () => Date.parse('2026-12-01T08:00:00Z');
    store.updateDevice('bat-1', 'S2400', { inventory: null }, now);
    store.updateDevice('bat-2', 'Second', { registerWatch: null }, now);
    store.updateDevice('bat-1', 'S2400 renamed', { registerWatch: null }, now);
    expect(store.devices()).toEqual({
      'bat-1': {
        name: 'S2400 renamed',
        updatedAt: '2026-12-01T08:00:00.000Z',
        inventory: null,
        registerWatch: null,
      },
      'bat-2': {
        name: 'Second',
        updatedAt: '2026-12-01T08:00:00.000Z',
        inventory: null,
        registerWatch: null,
      },
    });
    store.removeDevice('bat-2');
    expect(Object.keys(store.devices())).toEqual(['bat-1']);
  });

  it('does not write when removing an unknown device', () => {
    const settings = memorySettings();
    new DiagStore(() => settings).removeDevice('bat-x');
    expect(settings.set).not.toHaveBeenCalled();
  });

  it('tells listeners about config keys only', () => {
    const store = new DiagStore(() => memorySettings());
    const listener = vi.fn();
    const unsubscribe = store.onConfigChange(listener);
    store.handleSettingSet(DIAG_KEYS.devices);
    store.handleSettingSet(DIAG_KEYS.selfTest);
    expect(listener).not.toHaveBeenCalled();
    store.handleSettingSet(DIAG_KEYS.intervalMin);
    store.handleSettingSet(DIAG_KEYS.readFieldNames);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    store.handleSettingSet(DIAG_KEYS.intervalMin);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('only touches settings when used', () => {
    const getter = vi.fn(() => memorySettings());
    const store = new DiagStore(getter, true);
    expect(getter).not.toHaveBeenCalled();
    store.config();
    expect(getter).toHaveBeenCalledTimes(1);
  });

  it('0.5.2: keeps a schedule-watch record per battery, and drops it with the device', () => {
    // An install from before 0.5.2: no key, or garbage under it.
    expect(new DiagStore(() => memorySettings()).controlWatch('bat-1')).toBe(
      undefined
    );
    expect(
      new DiagStore(() =>
        memorySettings({ [DIAG_KEYS.controlWatch]: 'garbage' })
      ).controlWatches()
    ).toEqual({});
    const settings = memorySettings();
    const store = new DiagStore(() => settings);
    const record = emptyControlWatch();
    store.setControlWatch('bat-1', record);
    store.setControlWatch('bat-2', { ...record, noAnswerStreak: 2 });
    expect(store.controlWatch('bat-1')).toEqual(record);
    expect(
      Object.keys(settings.values[DIAG_KEYS.controlWatch] as object)
    ).toEqual(['bat-1', 'bat-2']);
    store.removeDevice('bat-2');
    expect(store.controlWatch('bat-2')).toBeUndefined();
    expect(store.controlWatch('bat-1')).toEqual(record);
  });
});

describe('diagHost', () => {
  it('finds the store on the app, or returns null', () => {
    const diag = new DiagStore(() => memorySettings());
    expect(diagHost({ diag })?.diag).toBe(diag);
    expect(diagHost({ sessions: {} })).toBeNull();
    expect(diagHost({ diag: {} })).toBeNull();
    expect(diagHost(null)).toBeNull();
  });
});
