import { describe, expect, it, vi } from 'vitest';
import type { Scheduler } from '../session';
import { DiagStore, type SettingsLike } from './diag-store';
import {
  BatteryDiagnostics,
  LIST_VALUES_WRITE_INTERVAL_MS,
  WATCHED_WRITE_INTERVAL_MS,
} from './battery-diagnostics';
import {
  inventoryFields,
  inventorySignature,
  listValuesSignature,
} from './field-inventory';
import { controlSettingsFrom, MASK } from './control-settings';
import sunpuraPvAndAc from '../../test/fixtures/sunpura-pv-and-ac.json';

/**
 * 0.5.0: the values of the coupled plugs and meters for tab Systeem,
 * serial numbers and ids masked, and the stored read of the control settings.
 */

const base = sunpuraPvAndAc.last_poll as Record<string, unknown>;

// Field names as this battery sends them (tab Systeem, 0.4.29); the values
// and serials are made up.
function frameWith(plugPowerW: number): Record<string, unknown> {
  return {
    ...base,
    PlugInfoList: [
      {
        DataAgeMs: 1200,
        DataStale: 0,
        DevAddr: 3,
        FansDevType: 0,
        PlugActvePower: plugPowerW,
        PlugCurrent: 1,
        PlugElectricity: 12.34,
        PlugRatePower: 3680,
        PlugSN: 'SECRET-PLUG',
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
        SN: 'SECRET-METER-1',
        defaultMeter: 1,
        id: 'SECRET-ID-1',
        isThirdParty: 1,
        power: 412,
        status: 1,
        type: 3,
      },
      {
        DataAgeMs: 9000,
        DataStale: 1,
        SN: 'SECRET-METER-2',
        defaultMeter: 0,
        id: 'SECRET-ID-2',
        isThirdParty: 0,
        power: 0,
        status: 0,
        type: 1,
      },
    ],
  };
}

describe('inventoryFields: list values', () => {
  it('keeps the values of the plug and meter lists, serials and ids masked', () => {
    const inventory = inventoryFields(frameWith(57))!;
    expect(Object.keys(inventory.listValues!)).toEqual([
      'PlugInfoList',
      'meterList',
    ]);
    const plug = inventory.listValues!.PlugInfoList![0]!;
    expect(plug.PlugActvePower).toBe(57);
    expect(plug.PlugVol).toBe(2301);
    expect(plug.PlugSN).toBe(MASK);
    expect(plug.DevAddr).toBe(3);
    const meters = inventory.listValues!.meterList!;
    expect(meters).toHaveLength(2);
    expect(meters[0]).toMatchObject({ SN: MASK, id: MASK, power: 412 });
    expect(JSON.stringify(inventory)).not.toContain('SECRET');
    // The names stay where they were.
    expect(inventory.others!.meterList).toEqual({
      count: 2,
      keys: [
        'DataAgeMs',
        'DataStale',
        'SN',
        'defaultMeter',
        'id',
        'isThirdParty',
        'power',
        'status',
        'type',
      ],
    });
  });

  it('only for those lists, in any case, and none without them', () => {
    expect(inventoryFields(base)!.listValues).toBeUndefined();
    const inventory = inventoryFields({
      ...base,
      METERLIST: { power: 5, SN: 'SECRET' },
      ChargerInfoList: [{ ChargerSN: 'SECRET', Connector1Power: 7 }],
      PlugInfoList: [],
    })!;
    expect(inventory.listValues).toEqual({
      METERLIST: [{ power: 5, SN: MASK }],
    });
    expect(JSON.stringify(inventory)).not.toContain('SECRET');
  });

  it('bounds what it keeps of a list and survives garbage items', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ power: i }));
    const inventory = inventoryFields({
      ...base,
      PlugInfoList: [null, 'x', 7, ...many],
    })!;
    expect(inventory.listValues!.PlugInfoList).toHaveLength(8);
    expect(inventory.listValues!.PlugInfoList![0]).toEqual({ power: 0 });
  });

  it('leaves the field signature alone: a new value is no new field', () => {
    const a = inventoryFields(frameWith(57))!;
    const b = inventoryFields(frameWith(58))!;
    expect(inventorySignature(a)).toBe(inventorySignature(b));
    expect(listValuesSignature(a)).not.toBe(listValuesSignature(b));
    expect(listValuesSignature(inventoryFields(base)!)).toBe('null');
  });
});

function memorySettings(): SettingsLike & { writes: number } {
  const values: Record<string, unknown> = {};
  const settings = {
    writes: 0,
    get: (key: string) => values[key],
    set: (key: string, value: unknown) => {
      settings.writes += 1;
      values[key] = structuredClone(value);
    },
  };
  return settings;
}

function setup() {
  let now = Date.parse('2026-12-17T08:00:00Z');
  const scheduler: Scheduler = {
    setTimeout: () => ({}),
    clearTimeout: () => undefined,
    now: () => now,
  };
  const settings = memorySettings();
  const store = new DiagStore(() => settings, true);
  const log = vi.fn();
  const error = vi.fn();
  const diagnostics = new BatteryDiagnostics({
    store,
    key: 'bat-1',
    name: () => 'Thuisaccu',
    scheduler,
    session: () => null,
    loadBaseline: () => null,
    saveBaseline: async () => undefined,
    log,
    error,
  });
  return {
    diagnostics,
    store,
    settings,
    log,
    error,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('BatteryDiagnostics: list values', () => {
  it('stores them with the first frame and their time', () => {
    const { diagnostics, store } = setup();
    diagnostics.observeFrame(frameWith(57));
    const inv = store.devices()['bat-1']!.inventory!;
    expect(inv.listValues!.PlugInfoList![0]!.PlugActvePower).toBe(57);
    expect(inv.valuesAt).toBe('2026-12-17T08:00:00.000Z');
  });

  it('writes moving values at most every 5 minutes, never logs them', () => {
    const { diagnostics, store, settings, log, advance } = setup();
    diagnostics.observeFrame(frameWith(57));
    const writes = settings.writes;
    advance(WATCHED_WRITE_INTERVAL_MS);
    diagnostics.observeFrame(frameWith(58));
    expect(settings.writes).toBe(writes);
    advance(LIST_VALUES_WRITE_INTERVAL_MS - WATCHED_WRITE_INTERVAL_MS);
    diagnostics.observeFrame(frameWith(59));
    expect(settings.writes).toBe(writes + 1);
    const inv = store.devices()['bat-1']!.inventory!;
    expect(inv.listValues!.PlugInfoList![0]!.PlugActvePower).toBe(59);
    expect(inv.valuesAt).toBe('2026-12-17T08:05:00.000Z');
    // Unchanged values: no write, however long it takes.
    advance(LIST_VALUES_WRITE_INTERVAL_MS * 3);
    diagnostics.observeFrame(frameWith(59));
    expect(settings.writes).toBe(writes + 1);
    for (const call of log.mock.calls) {
      expect(String(call[0])).not.toMatch(/SECRET|PlugActvePower/);
    }
  });
});

describe('BatteryDiagnostics: the control settings', () => {
  const read = controlSettingsFrom(
    {
      response: 'EnergycontrolparametersList',
      fields: { MeterSelector: '1' },
      responseKeys: ['ControlInfoField'],
    },
    '2026-12-17T08:10:00.000Z'
  );

  it('stores the last read beside the inventory, and keeps it there', () => {
    const { diagnostics, store, advance } = setup();
    diagnostics.observeFrame(frameWith(57));
    diagnostics.recordControlSettings(read);
    expect(store.devices()['bat-1']!.controlSettings).toEqual(read);
    // A later inventory write leaves it alone.
    advance(LIST_VALUES_WRITE_INTERVAL_MS);
    diagnostics.observeFrame(frameWith(60));
    const entry = store.devices()['bat-1']!;
    expect(entry.controlSettings).toEqual(read);
    expect(entry.inventory!.listValues!.PlugInfoList![0]!.PlugActvePower).toBe(
      60
    );
  });

  it('stores it on a fresh entry, and not for a device that was removed', () => {
    const { diagnostics, store } = setup();
    diagnostics.recordControlSettings(read);
    expect(store.devices()['bat-1']).toMatchObject({
      name: 'Thuisaccu',
      inventory: null,
      controlSettings: read,
    });
    diagnostics.remove();
    diagnostics.recordControlSettings(read);
    expect(store.devices()['bat-1']).toBeUndefined();
  });

  it('never throws when the store fails', () => {
    const { diagnostics, store, error } = setup();
    vi.spyOn(store, 'updateDevice').mockImplementation(() => {
      throw new Error('disk full');
    });
    expect(() => diagnostics.recordControlSettings(read)).not.toThrow();
    expect(error).toHaveBeenCalledWith(
      'Could not store the control settings:',
      expect.stringContaining('disk full')
    );
  });
});
