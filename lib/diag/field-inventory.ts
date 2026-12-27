import { maskRecord, type ShownValue } from './control-settings';

/**
 * Which telemetry fields a battery actually sends, recorded from the raw
 * EnergyParameter frame on every poll.
 *
 * Read-only bookkeeping: nothing here sends a request. Only field names are
 * kept, never values, except for the WATCHED_FIELDS below and (0.5.0) the
 * values of the VALUE_LISTS, with every serial number and id masked. Unit
 * serials and the like therefore never leave the frame.
 */

/**
 * Telemetry fields the AECC app does not use but that Sunpura's own Home
 * Assistant panel labels (ha_ems v1.1.0, used as reference only). Whether an
 * S2400 sends them, in which block, and in which unit is unknown, so their
 * raw values are recorded as received: no scaling, no capability. Scaling
 * comes once real values from a real battery show the unit.
 */
export const WATCHED_FIELDS = [
  'BatteryTemperature',
  'BatteryVoltage',
  'BatteryCurrent',
  'TotalLoadPower',
  'HomeAllPower',
] as const;

export type WatchedField = (typeof WATCHED_FIELDS)[number];

export type RawValue = number | string | null;

export interface WatchedReading {
  // Raw value from SSumInfoList, or null when the summary lacks the field.
  summary: RawValue;
  // Raw value per Storage_list unit, in list order. Empty when no unit
  // carries the field; null for a unit that lacks it while another has it.
  units: RawValue[];
}

/**
 * 0.4.29: another list in the battery's answer, such as the smart plugs and
 * meters coupled to it: how many, and the names of their fields. Never a
 * value (they hold serial numbers).
 */
export interface OtherList {
  count: number;
  keys: string[];
}

/**
 * 0.5.0: the lists whose values tab Systeem shows next to their names:
 * the smart plugs and the meters coupled to the battery. Matched without
 * regard to case.
 */
export const VALUE_LISTS: readonly string[] = ['PlugInfoList', 'meterList'];
// A list is the battery's answer: bound what is kept of it.
const MAX_VALUE_ITEMS = 8;
const MAX_VALUE_KEYS = 40;

export interface FieldInventory {
  summaryKeys: string[];
  unitKeys: string[];
  unitCount: number;
  /** 0.4.29: absent without one, and in an inventory stored before. */
  others?: Record<string, OtherList>;
  /**
   * 0.5.0: per VALUE_LISTS list in the frame, the values of its first
   * items, private keys masked (control-settings.ts). Absent without such a
   * list, and in an inventory stored before.
   */
  listValues?: Record<string, Array<Record<string, ShownValue>>>;
  // Only the watched fields that are present somewhere in the frame.
  watched: Partial<Record<WatchedField, WatchedReading>>;
}

export interface InventoryChange {
  addedSummary: string[];
  removedSummary: string[];
  addedUnit: string[];
  removedUnit: string[];
  unitCountFrom: number | null;
  unitCountTo: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The other blocks of the frame; at most 20, with at most 40 names each. */
function otherLists(raw: Record<string, unknown>): Record<string, OtherList> {
  const out: Record<string, OtherList> = {};
  for (const name of Object.keys(raw).sort()) {
    if (name === 'SSumInfoList' || name === 'Storage_list') continue;
    const value = raw[name];
    if (!Array.isArray(value) && !isRecord(value)) continue;
    const items = Array.isArray(value) ? value.filter(isRecord) : [value];
    const keys = new Set(items.flatMap(item => Object.keys(item)));
    out[name] = {
      count: Array.isArray(value) ? value.length : 1,
      keys: [...keys].sort().slice(0, 40),
    };
    if (Object.keys(out).length >= 20) break;
  }
  return out;
}

const VALUE_LIST_NAMES = new Set(VALUE_LISTS.map(name => name.toLowerCase()));

/** The values of the VALUE_LISTS in the frame, masked and bounded. */
function listValues(
  raw: Record<string, unknown>
): Record<string, Array<Record<string, ShownValue>>> {
  const out: Record<string, Array<Record<string, ShownValue>>> = {};
  for (const name of Object.keys(raw).sort()) {
    if (!VALUE_LIST_NAMES.has(name.toLowerCase())) continue;
    const value = raw[name];
    const items = Array.isArray(value)
      ? value.filter(isRecord)
      : isRecord(value)
        ? [value]
        : [];
    if (items.length === 0) continue;
    out[name] = items
      .slice(0, MAX_VALUE_ITEMS)
      .map(item => maskRecord(item, MAX_VALUE_KEYS));
  }
  return out;
}

function rawValue(value: unknown): RawValue {
  if (typeof value === 'number' || typeof value === 'string') return value;
  return null;
}

/**
 * Builds the inventory from a raw EnergyParameter response. Null when the
 * frame carries neither a summary block nor a unit list, the same rule
 * parseEnergyFrame applies.
 */
export function inventoryFields(raw: unknown): FieldInventory | null {
  if (!isRecord(raw)) return null;
  const summary = isRecord(raw.SSumInfoList) ? raw.SSumInfoList : null;
  const units = Array.isArray(raw.Storage_list)
    ? raw.Storage_list.filter(isRecord)
    : [];
  if (summary === null && units.length === 0) return null;

  const unitKeySet = new Set<string>();
  for (const unit of units) {
    for (const key of Object.keys(unit)) unitKeySet.add(key);
  }

  const watched: Partial<Record<WatchedField, WatchedReading>> = {};
  for (const field of WATCHED_FIELDS) {
    const inSummary = summary !== null && field in summary;
    const inUnits = unitKeySet.has(field);
    if (!inSummary && !inUnits) continue;
    watched[field] = {
      summary: inSummary ? rawValue(summary[field]) : null,
      units: inUnits
        ? units.map(unit => (field in unit ? rawValue(unit[field]) : null))
        : [],
    };
  }

  const others = otherLists(raw);
  const values = listValues(raw);
  return {
    summaryKeys: summary === null ? [] : Object.keys(summary).sort(),
    unitKeys: [...unitKeySet].sort(),
    unitCount: units.length,
    ...(Object.keys(others).length > 0 ? { others } : {}),
    ...(Object.keys(values).length > 0 ? { listValues: values } : {}),
    watched,
  };
}

/** Same signature means the same field names and unit count. */
export function inventorySignature(inventory: FieldInventory): string {
  return JSON.stringify([
    inventory.summaryKeys,
    inventory.unitKeys,
    inventory.unitCount,
    ...(inventory.others ? [inventory.others] : []),
  ]);
}

function minus(a: string[], b: string[]): string[] {
  const other = new Set(b);
  return a.filter(key => !other.has(key));
}

export function diffInventory(
  previous: FieldInventory | null,
  next: FieldInventory
): InventoryChange {
  return {
    addedSummary: minus(next.summaryKeys, previous?.summaryKeys ?? []),
    removedSummary: previous
      ? minus(previous.summaryKeys, next.summaryKeys)
      : [],
    addedUnit: minus(next.unitKeys, previous?.unitKeys ?? []),
    removedUnit: previous ? minus(previous.unitKeys, next.unitKeys) : [],
    unitCountFrom: previous ? previous.unitCount : null,
    unitCountTo: next.unitCount,
  };
}

/** One log line, field names only. */
export function describeInventoryChange(change: InventoryChange): string {
  const parts: string[] = [];
  if (change.unitCountFrom === null) {
    parts.push(`first frame, ${change.unitCountTo} unit(s)`);
  } else if (change.unitCountFrom !== change.unitCountTo) {
    parts.push(`units ${change.unitCountFrom} -> ${change.unitCountTo}`);
  }
  const list = (label: string, keys: string[]): void => {
    if (keys.length > 0) parts.push(`${label} [${keys.join(', ')}]`);
  };
  list('summary +', change.addedSummary);
  list('summary -', change.removedSummary);
  list('unit +', change.addedUnit);
  list('unit -', change.removedUnit);
  return `telemetry fields: ${parts.join('; ')}`;
}

/** Comparable form of the watched values, to write them only on change. */
export function watchedSignature(inventory: FieldInventory): string {
  return JSON.stringify(inventory.watched);
}

/** 0.5.0: comparable form of the list values, to write them only on change. */
export function listValuesSignature(inventory: FieldInventory): string {
  return JSON.stringify(inventory.listValues ?? null);
}
