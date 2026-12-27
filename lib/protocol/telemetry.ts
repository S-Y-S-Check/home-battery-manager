import type { EnergyFrame, StorageUnit } from '../types';

export type TelemetryKey =
  | 'battery_soc'
  | 'ac_charging_power'
  | 'battery_discharging_power'
  | 'pv_power'
  | 'grid_power'
  | 'backup_power'
  | 'pv1_power'
  | 'pv2_power';

type AggMode = 'sum' | 'avg';

interface FieldSpec {
  summaryField: string | null;
  summaryScale: number;
  storageField: keyof StorageUnit;
  storageScale: number;
  agg: AggMode;
}

// Canonical key -> (summary field, summary scale, storage field, storage
// scale, aggregate). System values read the summary field when present,
// else aggregate Storage_list with the given scale. summaryField is null
// where no summary field is a straight sum of the units.
const FIELD_MAP: Record<TelemetryKey, FieldSpec> = {
  battery_soc: {
    summaryField: 'AverageBatteryAverageSOC',
    summaryScale: 1.0,
    storageField: 'BatterySoc',
    storageScale: 1.0,
    agg: 'avg',
  },
  ac_charging_power: {
    summaryField: 'TotalACChargePower',
    summaryScale: 1.0,
    storageField: 'AcChargingPower',
    storageScale: 0.1,
    agg: 'sum',
  },
  battery_discharging_power: {
    summaryField: 'TotalBatteryOutputPower',
    summaryScale: 1.0,
    storageField: 'BatteryDischargingPower',
    storageScale: 0.1,
    agg: 'sum',
  },
  pv_power: {
    summaryField: 'TotalPVPower',
    summaryScale: 1.0,
    storageField: 'PvChargingPower',
    storageScale: 0.1,
    agg: 'sum',
  },
  // MeterTotalActivePower is the site CT meter, not a sum of the units.
  grid_power: {
    summaryField: 'MeterTotalActivePower',
    summaryScale: 1.0,
    storageField: 'AcInActivePower',
    storageScale: 0.1,
    agg: 'sum',
  },
  // Breaks both unit conventions: summary is 10W units, storage is watts
  // (not deciwatts like every other storage field).
  backup_power: {
    summaryField: 'TotalBackUpPower',
    summaryScale: 10.0,
    storageField: 'OffGridLoadPower',
    storageScale: 1.0,
    agg: 'sum',
  },
  pv1_power: {
    summaryField: null,
    summaryScale: 1.0,
    storageField: 'Pv1Power',
    storageScale: 1.0,
    agg: 'sum',
  },
  pv2_power: {
    summaryField: null,
    summaryScale: 1.0,
    storageField: 'Pv2Power',
    storageScale: 1.0,
    agg: 'sum',
  },
};

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function toFiniteNumber(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? num : undefined;
}

function aggregateStorage(
  units: StorageUnit[],
  field: keyof StorageUnit,
  scale: number,
  mode: AggMode
): number | undefined {
  const values: number[] = [];
  for (const unit of units) {
    const num = toFiniteNumber(unit[field]);
    if (num === undefined) continue;
    values.push(num * scale);
  }
  if (values.length === 0) return undefined;
  const total = values.reduce((a, b) => a + b, 0);
  return round1(mode === 'avg' ? total / values.length : total);
}

// A frame with neither Storage_list nor SSumInfoList is invalid. Lunergy has
// no Storage_list at all, so every downstream path must work from
// SSumInfoList alone.
export function parseEnergyFrame(raw: unknown): EnergyFrame | null {
  if (!raw || typeof raw !== 'object') return null;
  const frame = raw as EnergyFrame;
  if (!unitListOk(frame.Storage_list)) return null;
  const hasStorage = frameUnits(frame).length > 0;
  const hasSummary =
    !!frame.SSumInfoList && Object.keys(frame.SSumInfoList).length > 0;
  if (!hasStorage && !hasSummary) return null;
  return frame;
}

// 0.6.9: absent (or empty) is a battery without units; anything else than a
// list of objects is no reading, so one failed poll. It got through until
// 0.6.8 and threw further on, and that ended the reading for good.
function unitListOk(list: unknown): boolean {
  if (list === undefined || list === null || list === '') return true;
  return (
    Array.isArray(list) &&
    list.every(unit => typeof unit === 'object' && unit !== null)
  );
}

export function frameUnits(frame: EnergyFrame): StorageUnit[] {
  return Array.isArray(frame.Storage_list) ? frame.Storage_list : [];
}

// Stable unit identity: StorageSN, falling back to DevAddr. Never the list
// position, so a missing unit reads as absent instead of a neighbour's data.
export function unitKey(unit: StorageUnit): string {
  const sn = unit.StorageSN;
  if (sn) return String(sn).trim();
  return `addr${unit.DevAddr}`;
}

export function systemValue(
  frame: EnergyFrame,
  key: TelemetryKey
): number | undefined {
  const spec = FIELD_MAP[key];
  const summary = frame.SSumInfoList;
  if (spec.summaryField !== null && summary) {
    const num = toFiniteNumber(summary[spec.summaryField]);
    if (num !== undefined) return round1(num * spec.summaryScale);
  }
  return aggregateStorage(
    frameUnits(frame),
    spec.storageField,
    spec.storageScale,
    spec.agg
  );
}

/**
 * Total PV generation, from the summary block only.
 *
 * Deliberately not systemValue('pv_power'): that one falls back to summing
 * the per-unit PvChargingPower, which is PV going into the battery and not
 * PV coming off the panels. On an AFERIY capture every unit reported
 * PvChargingPower 0 while the summary reported TotalPVPower 758, so the
 * fallback would report a generating array as producing nothing whenever
 * the panels feed the house instead of the battery.
 *
 * Absent means null, not zero: a model that does not report the field has
 * no PV reading, while a real 0 is a genuine reading taken at night.
 */
export function summaryPvPowerW(frame: EnergyFrame): number | null {
  const summary = frame.SSumInfoList;
  if (!summary) return null;
  const num = toFiniteNumber(summary.TotalPVPower);
  return num === undefined ? null : round1(num);
}

// Best-effort wall-side power magnitude used by the SOC cleaner. Signed:
// positive when charging, negative when discharging, null when neither
// source has data.
export function wallPowerSignalW(frame: EnergyFrame): number | null {
  const units = frameUnits(frame);
  for (const field of ['AcChargingPower', 'BatteryChargingPower'] as const) {
    const charge = aggregateStorage(units, field, 0.1, 'sum');
    if (charge !== undefined && charge > 0) return charge;
  }
  const discharge = aggregateStorage(
    units,
    'BatteryDischargingPower',
    0.1,
    'sum'
  );
  if (discharge !== undefined && discharge > 0) return -discharge;

  const summary = frame.SSumInfoList ?? {};
  const ac = summary.TotalACChargePower;
  const out = summary.TotalBatteryOutputPower;
  const acNum = toFiniteNumber(ac) ?? 0;
  const outNum = toFiniteNumber(out) ?? 0;
  if (acNum > 0) return acNum;
  if (outNum > 0) return -outNum;
  if (ac !== undefined || out !== undefined) return 0;
  return null;
}

// A stopped battery still draws standby power (10W measured on a JET), so an
// exact-zero test would never report idle. Only the tri-state label uses the
// deadband; measure_power itself stays truthful so the meters keep integrating.
export const IDLE_DEADBAND_W = 25;

// Absent readings stay null rather than collapsing to 0. The device surface
// varies per brand, so null means "this model does not report it" and drives
// which optional capabilities the device adds.
export interface DerivedTelemetry {
  measurePowerW: number | null;
  socPct: number | null;
  chargingState: 'charging' | 'discharging' | 'idle' | null;
  gridPowerW: number | null;
  gridExportW: number | null;
  pvPowerW: number | null;
  // Summary-only PV total, the one the solar device reports and integrates.
  // See summaryPvPowerW for why it is not pvPowerW.
  pvTotalPowerW: number | null;
  pv1PowerW: number | null;
  pv2PowerW: number | null;
  backupPowerW: number | null;
  // 0.4.27: what the battery itself says goes into its cells, after
  // losses (TotalChargePower), and comes out of them, before the inverter
  // (TotalBatteryOutputPower). Summary only; kept per minute by the
  // recorder, to see whether they show the efficiency per power.
  cellsChargeW: number | null;
  cellsDischargeW: number | null;
  unitCount: number;
  hasStorageList: boolean;
}

// Energy balance: PV in minus what leaves the socket and the backup socket,
// so Homey Energy's Home adds up when the PV device counts as solar. A backup
// load is fed through from the grid, not charged. TotalGridOutputPower is
// positive towards the house. Not TotalChargePower: that is cell side, after
// losses, and 0 while discharging.
function batteryPowerW(frame: EnergyFrame): number | null {
  const gridOutputW = toFiniteNumber(frame.SSumInfoList?.TotalGridOutputPower);
  if (gridOutputW === undefined) return null;
  const backupW = systemValue(frame, 'backup_power') ?? 0;
  return round1((summaryPvPowerW(frame) ?? 0) - gridOutputW - backupW);
}

/**
 * 0.7.2: what the battery itself does at the side of the house (W, + = takes
 * in): the balance above without its own panels, so what leaves its socket and
 * its backup socket, the other way round. Its own power has that sun in it, and
 * read as "what it takes from the house" that sun looks like charging. A model
 * that does not report its panels (null) has nothing of them in its own power
 * either.
 */
export function houseSideW(
  t: Pick<DerivedTelemetry, 'measurePowerW' | 'pvTotalPowerW'>
): number | null {
  return t.measurePowerW === null
    ? null
    : round1(t.measurePowerW - (t.pvTotalPowerW ?? 0));
}

function summaryW(
  frame: EnergyFrame,
  field: 'TotalChargePower' | 'TotalBatteryOutputPower'
): number | null {
  const w = toFiniteNumber(frame.SSumInfoList?.[field]);
  return w === undefined ? null : round1(w);
}

export function derive(
  frame: EnergyFrame,
  cleanedSoc: number | null
): DerivedTelemetry {
  const measurePowerW = batteryPowerW(frame);
  const chargingState =
    measurePowerW === null
      ? null
      : measurePowerW > IDLE_DEADBAND_W
        ? 'charging'
        : measurePowerW < -IDLE_DEADBAND_W
          ? 'discharging'
          : 'idle';

  const gridPowerW = systemValue(frame, 'grid_power') ?? null;
  const units = frameUnits(frame);

  return {
    measurePowerW,
    socPct: cleanedSoc,
    chargingState,
    gridPowerW,
    gridExportW: gridPowerW === null ? null : Math.max(0, -gridPowerW),
    pvPowerW: systemValue(frame, 'pv_power') ?? null,
    pvTotalPowerW: summaryPvPowerW(frame),
    pv1PowerW: systemValue(frame, 'pv1_power') ?? null,
    pv2PowerW: systemValue(frame, 'pv2_power') ?? null,
    backupPowerW: systemValue(frame, 'backup_power') ?? null,
    cellsChargeW: summaryW(frame, 'TotalChargePower'),
    cellsDischargeW: summaryW(frame, 'TotalBatteryOutputPower'),
    unitCount: units.length,
    hasStorageList: units.length > 0,
  };
}
