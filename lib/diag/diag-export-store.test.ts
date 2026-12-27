import { describe, expect, it, vi } from 'vitest';
import type { Scheduler } from '../session';
import { BatteryDiagnostics } from './battery-diagnostics';
import { storedDump, type StoredDump } from './diag-export';
import { DIAG_KEYS, DiagStore, type SettingsLike } from './diag-store';

/**
 * 0.5.0: where the dump for the export is kept (app settings, never
 * /userdata), how the device's diagnostics hand it over, and that an old
 * install without the new key still works.
 */

const AT = '2026-12-17T08:41:00.000Z';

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

const DUMP = {
  homey: { version: '13.5.4' },
  data: {
    device: { device_serial: 'SECRETSERIAL', host: '192.168.1.77' },
    last_poll: { meterList: [{ SN: 'SECRETMETER', id: 'SECRETID', power: 5 }] },
  },
};

describe('DiagStore: the kept dump', () => {
  it('text under its own key, time and size beside the other diagnostics', () => {
    const settings = memorySettings();
    const store = new DiagStore(() => settings);
    const kept = storedDump(DUMP, { at: AT, name: 'Thuisaccu', ids: [] });
    store.setDump('bat-1', 'Thuisaccu', kept, () => Date.parse(AT));
    expect(DIAG_KEYS.dumps).toBe('diagDumps');
    expect(DIAG_KEYS.dumps).not.toContain('.');
    expect(store.dumps()['bat-1'] as StoredDump).toEqual(kept);
    const entry = store.devices()['bat-1']!;
    expect(entry.dump).toEqual({
      at: AT,
      bytes: kept.bytes,
      fullBytes: kept.fullBytes,
      cut: [],
      file: 'thuisaccu',
    });
    expect(entry.updatedAt).toBe(AT);
    // The text is not in diagDevices, which the page reads on every refresh.
    expect(JSON.stringify(settings.values[DIAG_KEYS.devices])).not.toContain(
      'last_poll'
    );
  });

  it('keeps one dump per battery: a new press replaces the old one', () => {
    const settings = memorySettings();
    const store = new DiagStore(() => settings);
    const first = storedDump(DUMP, { at: AT, name: 'A', ids: [] });
    const later = storedDump(
      { ...DUMP, homey: { version: '13.5.5' } },
      { at: '2026-12-17T09:00:00.000Z', name: 'A', ids: [] }
    );
    store.setDump('bat-1', 'A', first);
    store.setDump('bat-2', 'B', first);
    store.setDump('bat-1', 'A', later);
    expect(Object.keys(store.dumps())).toEqual(['bat-1', 'bat-2']);
    expect((store.dumps()['bat-1'] as StoredDump)!.text).toContain('13.5.5');
    expect(store.devices()['bat-1']!.dump!.at).toBe('2026-12-17T09:00:00.000Z');
  });

  it('leaves the other diagnostics of the device alone', () => {
    const settings = memorySettings({
      [DIAG_KEYS.devices]: {
        'bat-1': {
          name: 'Thuisaccu',
          updatedAt: AT,
          inventory: null,
          registerWatch: null,
          controlSettings: { status: 'no_answer' },
        },
      },
    });
    const store = new DiagStore(() => settings);
    store.setDump(
      'bat-1',
      'Thuisaccu',
      storedDump(DUMP, { at: AT, name: 'Thuisaccu', ids: [] })
    );
    expect(store.devices()['bat-1']!.controlSettings).toEqual({
      status: 'no_answer',
    });
  });

  it('an install without the key (0.4.29), or with garbage, has none', () => {
    expect(new DiagStore(() => memorySettings()).dumps()).toEqual({});
    for (const garbage of ['x', 7, [], null]) {
      const settings = memorySettings({ [DIAG_KEYS.dumps]: garbage });
      const store = new DiagStore(() => settings);
      expect(store.dumps()).toEqual({});
      // And a new one can be kept over it.
      store.setDump(
        'bat-1',
        'A',
        storedDump(DUMP, { at: AT, name: 'A', ids: [] })
      );
      expect(Object.keys(store.dumps())).toEqual(['bat-1']);
    }
  });

  it('goes with the device when it is deleted', () => {
    const settings = memorySettings();
    const store = new DiagStore(() => settings);
    const kept = storedDump(DUMP, { at: AT, name: 'A', ids: [] });
    store.setDump('bat-1', 'A', kept);
    store.setDump('bat-2', 'B', kept);
    store.removeDevice('bat-1');
    expect(Object.keys(store.dumps())).toEqual(['bat-2']);
    expect(Object.keys(store.devices())).toEqual(['bat-2']);
    // A dump without a device entry goes too, without other writes.
    settings.values[DIAG_KEYS.dumps] = { 'bat-9': kept };
    settings.set.mockClear();
    store.removeDevice('bat-9');
    expect(store.dumps()).toEqual({});
    expect(settings.set).toHaveBeenCalledTimes(1);
    settings.set.mockClear();
    store.removeDevice('bat-x');
    expect(settings.set).not.toHaveBeenCalled();
  });
});

function setup() {
  const now = Date.parse(AT);
  const scheduler: Scheduler = {
    setTimeout: () => ({}),
    clearTimeout: () => undefined,
    now: () => now,
  };
  const settings = memorySettings();
  const store = new DiagStore(() => settings, true);
  const error = vi.fn();
  const diagnostics = new BatteryDiagnostics({
    store,
    key: 'bat-1',
    name: () => 'Thuisaccu SECRETSERIAL',
    scheduler,
    session: () => null,
    loadBaseline: () => null,
    saveBaseline: async () => undefined,
    log: vi.fn(),
    error,
  });
  return { diagnostics, store, settings, error };
}

describe('BatteryDiagnostics: the dump of the button', () => {
  it('is kept with its time, redacted, the serial out of the file name', () => {
    const { diagnostics, store, settings } = setup();
    diagnostics.recordDump(DUMP, ['SECRETSERIAL', null]);
    const kept = (store.dumps()['bat-1'] as StoredDump)!;
    expect(kept.at).toBe(AT);
    expect(kept.file).toBe('thuisaccu');
    expect(store.devices()['bat-1']!.dump!.at).toBe(AT);
    // Everything the page can fetch: both keys.
    const visible = JSON.stringify(settings.values);
    expect(visible).not.toMatch(/SECRETMETER|SECRETID|192\.168\.1\.77/);
    expect(kept.text).not.toContain('SECRETSERIAL');
    expect(JSON.stringify(store.devices()['bat-1']!.dump)).not.toContain(
      'SECRETSERIAL'
    );
  });

  it('not for a device that was deleted', () => {
    const { diagnostics, store } = setup();
    diagnostics.remove();
    diagnostics.recordDump(DUMP, []);
    expect(store.dumps()).toEqual({});
    expect(store.devices()).toEqual({});
  });

  it('never throws when the store fails', () => {
    const { diagnostics, store, error } = setup();
    vi.spyOn(store, 'setDump').mockImplementation(() => {
      throw new Error('disk full');
    });
    expect(() => diagnostics.recordDump(DUMP, [])).not.toThrow();
    expect(error).toHaveBeenCalledWith(
      'Could not keep the diagnostics for the export:',
      expect.stringContaining('disk full')
    );
  });
});
