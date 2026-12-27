import { describe, expect, it } from 'vitest';
import {
  describeInventoryChange,
  diffInventory,
  inventoryFields,
  inventorySignature,
  watchedSignature,
  WATCHED_FIELDS,
} from './field-inventory';
import sunpuraPvAndAc from '../../test/fixtures/sunpura-pv-and-ac.json';
import aegTwoUnit from '../../test/fixtures/aeg-two-unit.json';
import lunergyNoStorage from '../../test/fixtures/lunergy-no-storage.json';

// A real Sunpura S2400 frame (AECC fixture) plus, separately, a hand-made
// frame carrying the field names Sunpura's own HA panel labels. Whether an
// S2400 sends those, and where, is exactly what the inventory is for; the
// placement and values below are test data, not a claim about firmware.
const sunpuraFrame = sunpuraPvAndAc.last_poll as Record<string, unknown>;

function withWatchedFields(): Record<string, unknown> {
  const frame = structuredClone(sunpuraFrame) as {
    Storage_list: Record<string, unknown>[];
    SSumInfoList: Record<string, unknown>;
  };
  frame.SSumInfoList.HomeAllPower = 412;
  frame.SSumInfoList.TotalLoadPower = '398';
  const unit = frame.Storage_list[0]!;
  unit.BatteryTemperature = 231;
  unit.BatteryVoltage = 5216;
  unit.BatteryCurrent = -42;
  return frame;
}

describe('inventoryFields', () => {
  it('lists summary and unit field names of the real Sunpura frame', () => {
    const inventory = inventoryFields(sunpuraFrame);
    expect(inventory).not.toBeNull();
    expect(inventory!.unitCount).toBe(1);
    expect(inventory!.summaryKeys).toEqual(
      [
        'AverageBatteryAverageSOC',
        'ControlEnableStatus',
        'MeterTotalActivePower',
        'TotalACChargePower',
        'TotalBackUpPower',
        'TotalBatteryOutputPower',
        'TotalChargePower',
        'TotalGridOutputPower',
        'TotalPVChargePower',
        'TotalPVPower',
        'TotalSmartLoadElectricalPower',
      ].sort()
    );
    expect(inventory!.unitKeys).toContain('Pv4Power');
    expect(inventory!.unitKeys).toContain('StorageSN');
  });

  it('0.4.29: names the other lists, such as a coupled plug, without values', () => {
    expect(inventoryFields(sunpuraFrame)!.others).toBeUndefined();
    const inventory = inventoryFields({
      ...sunpuraFrame,
      Result: 'ok',
      PlugInfoList: [
        { PlugSN: 'SECRET-1', PlugStatus: 1 },
        { PlugSN: 'SECRET-2', PlugActvePower: 12 },
      ],
      MeterInfoList: [],
    })!;
    expect(inventory.others).toEqual({
      MeterInfoList: { count: 0, keys: [] },
      PlugInfoList: {
        count: 2,
        keys: ['PlugActvePower', 'PlugSN', 'PlugStatus'],
      },
    });
    expect(JSON.stringify(inventory)).not.toContain('SECRET');
    expect(inventorySignature(inventory)).not.toBe(
      inventorySignature(inventoryFields(sunpuraFrame)!)
    );
  });

  it('finds none of the watched fields in the real Sunpura frame', () => {
    expect(inventoryFields(sunpuraFrame)!.watched).toEqual({});
  });

  it('records watched fields raw, wherever they are, without scaling', () => {
    const inventory = inventoryFields(withWatchedFields())!;
    expect(Object.keys(inventory.watched).sort()).toEqual(
      [...WATCHED_FIELDS].sort()
    );
    expect(inventory.watched.BatteryTemperature).toEqual({
      summary: null,
      units: [231],
    });
    expect(inventory.watched.BatteryVoltage).toEqual({
      summary: null,
      units: [5216],
    });
    expect(inventory.watched.HomeAllPower).toEqual({ summary: 412, units: [] });
    expect(inventory.watched.TotalLoadPower).toEqual({
      summary: '398',
      units: [],
    });
  });

  it('marks a unit without the field as null when another unit has it', () => {
    const frame = structuredClone(aegTwoUnit.last_poll) as {
      Storage_list: Record<string, unknown>[];
    };
    frame.Storage_list[1]!.BatteryTemperature = 250;
    const inventory = inventoryFields(frame)!;
    expect(inventory.unitCount).toBe(2);
    expect(inventory.watched.BatteryTemperature).toEqual({
      summary: null,
      units: [null, 250],
    });
  });

  it('works from the summary alone (no Storage_list)', () => {
    const inventory = inventoryFields(lunergyNoStorage.last_poll)!;
    expect(inventory.unitCount).toBe(0);
    expect(inventory.unitKeys).toEqual([]);
    expect(inventory.summaryKeys.length).toBeGreaterThan(0);
  });

  it('never keeps a value outside the watched fields', () => {
    const inventory = inventoryFields(sunpuraFrame)!;
    expect(JSON.stringify(inventory)).not.toContain('SIMSN0000000001');
  });

  it('is null for a frame with neither block, or no frame', () => {
    expect(inventoryFields(null)).toBeNull();
    expect(inventoryFields({ Response: 'EnergyParameter' })).toBeNull();
    expect(inventoryFields([1, 2])).toBeNull();
  });
});

describe('signatures and changes', () => {
  it('keeps the field signature when only values change', () => {
    const a = inventoryFields(withWatchedFields())!;
    const changed = withWatchedFields() as {
      Storage_list: Record<string, unknown>[];
    };
    changed.Storage_list[0]!.BatteryTemperature = 240;
    const b = inventoryFields(changed)!;
    expect(inventorySignature(a)).toBe(inventorySignature(b));
    expect(watchedSignature(a)).not.toBe(watchedSignature(b));
  });

  it('describes added and removed fields', () => {
    const before = inventoryFields(sunpuraFrame)!;
    const after = inventoryFields(withWatchedFields())!;
    const change = diffInventory(before, after);
    expect(change.addedSummary).toEqual(['HomeAllPower', 'TotalLoadPower']);
    expect(change.addedUnit).toEqual([
      'BatteryCurrent',
      'BatteryTemperature',
      'BatteryVoltage',
    ]);
    expect(change.removedSummary).toEqual([]);
    expect(describeInventoryChange(change)).toBe(
      'telemetry fields: summary + [HomeAllPower, TotalLoadPower]; unit + [BatteryCurrent, BatteryTemperature, BatteryVoltage]'
    );
    const back = diffInventory(after, before);
    expect(back.removedUnit).toEqual([
      'BatteryCurrent',
      'BatteryTemperature',
      'BatteryVoltage',
    ]);
  });

  it('describes the first frame with its unit count', () => {
    const change = diffInventory(null, inventoryFields(sunpuraFrame)!);
    expect(describeInventoryChange(change)).toMatch(
      /^telemetry fields: first frame, 1 unit\(s\); summary \+ \[/
    );
  });
});
