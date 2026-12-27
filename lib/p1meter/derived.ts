// 0.5.1: what the P1 meter device shows besides power and counters, as the
// HomeWizard P1 does, but only what this meter really supplies: current and
// voltage per phase, the tariff of the moment, import and export of today,
// and the load per phase against the fuse ("Fase capaciteit").
//
// Pure: no Homey, no clock, no I/O. The device passes the reading, the local
// date and its stored state, and writes what comes back.

import {
  P1_PHASES,
  type P1CapabilityValue,
  type P1Counters,
  type P1Details,
  type P1Reading,
} from './reading';

/** Per phase, in the order L1, L2, L3 (system capabilities, unit A and V). */
export const P1_CURRENT_CAPABILITIES: readonly string[] = [
  'measure_current.l1',
  'measure_current.l2',
  'measure_current.l3',
];
export const P1_VOLTAGE_CAPABILITIES: readonly string[] = [
  'measure_voltage.l1',
  'measure_voltage.l2',
  'measure_voltage.l3',
];
/** This app's own capability: current against the phase capacity, in %. */
export const P1_LOAD_CAPABILITIES: readonly string[] = [
  'p1_phase_load.l1',
  'p1_phase_load.l2',
  'p1_phase_load.l3',
];
/** This app's own capability: 1 (off-peak) or 2 (normal). */
export const P1_TARIFF_CAPABILITY = 'p1_tariff';
/** This app's own capability, kWh since local midnight. */
export const P1_TODAY_IMPORT_CAPABILITY = 'p1_energy_today.import';
export const P1_TODAY_EXPORT_CAPABILITY = 'p1_energy_today.export';

/** Every capability this module may add, in the order they are added. */
export const P1_EXTRA_CAPABILITIES: readonly string[] = [
  ...P1_CURRENT_CAPABILITIES,
  ...P1_VOLTAGE_CAPABILITIES,
  ...P1_LOAD_CAPABILITIES,
  P1_TARIFF_CAPABILITY,
  P1_TODAY_IMPORT_CAPABILITY,
  P1_TODAY_EXPORT_CAPABILITY,
];

/** The device setting "Fase capaciteit (A)" and its default. */
export const P1_PHASE_CAPACITY_SETTING = 'phase_capacity';
export const P1_DEFAULT_PHASE_CAPACITY_A = 25;
export const P1_MIN_PHASE_CAPACITY_A = 1;
export const P1_MAX_PHASE_CAPACITY_A = 250;

/** The device store key of today's start counters. */
export const P1_TODAY_STORE_KEY = 'p1Today';

/** A counter rise below this is rounding, not energy (kWh; half a Wh). */
export const P1_RISE_EPSILON_KWH = 0.0005;

// ---------------------------------------------------------------------------
// Phase capacity and load

/** The setting as a number of amperes; the default when missing or wrong. */
export function parsePhaseCapacity(value: unknown): number {
  const n = typeof value === 'string' ? Number(value.trim()) : value;
  return typeof n === 'number' &&
    Number.isFinite(n) &&
    n >= P1_MIN_PHASE_CAPACITY_A &&
    n <= P1_MAX_PHASE_CAPACITY_A
    ? n
    : P1_DEFAULT_PHASE_CAPACITY_A;
}

/**
 * The current of a phase against its capacity, in whole percents, as the
 * HomeWizard's "net load". This meter rounds the current to whole amperes,
 * so at 25 A each step is 4 %.
 */
export function phaseLoadPct(
  currentA: number | null,
  capacityA: number
): number | null {
  if (currentA === null || !(capacityA > 0)) return null;
  return Math.round((Math.abs(currentA) / capacityA) * 100);
}

// ---------------------------------------------------------------------------
// The tariff of the moment

export type P1Tariff = 1 | 2;

export interface P1TariffState {
  /** The tariff counters (import + export per tariff) of the last frame. */
  last: { t1: number; t2: number } | null;
  tariff: P1Tariff | null;
}

/** The tariff the device showed before a restart, if it is 1 or 2. */
export function initialTariffState(stored: unknown): P1TariffState {
  return {
    last: null,
    tariff: stored === 1 || stored === 2 ? stored : null,
  };
}

function tariffSums(counters: P1Counters): { t1: number; t2: number } | null {
  const { consumedT1, consumedT2, producedT1, producedT2 } = counters;
  if (consumedT1 === null || consumedT2 === null) return null;
  return {
    t1: consumedT1 + (producedT1 ?? 0),
    t2: consumedT2 + (producedT2 ?? 0),
  };
}

/**
 * The tariff of the moment, from which tariff counter rises: the meter
 * books import and export on the counter of the tariff that runs. With no
 * energy flowing nothing rises and the last tariff stays. When both rise
 * between two frames (the switch itself) the last tariff stays as well; the
 * next frame tells. A counter that went down (a replaced meter) only resets
 * the comparison.
 */
export function nextTariff(
  state: P1TariffState,
  counters: P1Counters
): P1TariffState {
  const now = tariffSums(counters);
  if (now === null) return state;
  const last = state.last;
  if (last === null) return { last: now, tariff: state.tariff };
  const d1 = now.t1 - last.t1;
  const d2 = now.t2 - last.t2;
  if (d1 < -P1_RISE_EPSILON_KWH || d2 < -P1_RISE_EPSILON_KWH) {
    return { last: now, tariff: state.tariff };
  }
  const up1 = d1 > P1_RISE_EPSILON_KWH;
  const up2 = d2 > P1_RISE_EPSILON_KWH;
  let tariff = state.tariff;
  if (up1 && !up2) tariff = 1;
  else if (up2 && !up1) tariff = 2;
  else if (up1 && up2 && tariff === null) tariff = d1 >= d2 ? 1 : 2;
  // Only a rise moves the reference: tiny steps below the epsilon add up.
  return { last: up1 || up2 ? now : last, tariff };
}

// ---------------------------------------------------------------------------
// Import and export of today

/** The counters at the start of a local day, kept in the device store. */
export interface P1TodayStart {
  /** Local date, YYYY-MM-DD. */
  day: string;
  consumed: number | null;
  returned: number | null;
}

/** The stored start, or null when it is missing or not of this shape. */
export function parseTodayStart(raw: unknown): P1TodayStart | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const counter = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
  if (typeof r.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.day)) {
    return null;
  }
  return {
    day: r.day,
    consumed: counter(r.consumed),
    returned: counter(r.returned),
  };
}

export interface P1TodayResult {
  start: P1TodayStart;
  /** The start changed: store it (once a day, or when a counter appears). */
  changed: boolean;
  importKWh: number | null;
  exportKWh: number | null;
}

/**
 * Import and export since local midnight. The first frame of a day sets the
 * start; a device added in the middle of a day counts from then on. A
 * counter that went down (a replaced or reset meter) starts afresh.
 */
export function nextToday(
  start: P1TodayStart | null,
  counters: P1Counters,
  day: string
): P1TodayResult {
  const fresh = start === null || start.day !== day;
  let next: P1TodayStart = fresh
    ? { day, consumed: counters.consumed, returned: counters.returned }
    : start;
  let changed = fresh;

  const since = (
    key: 'consumed' | 'returned'
  ): { value: number | null; reset: boolean } => {
    const now = counters[key];
    const from = next[key];
    if (now === null) return { value: null, reset: false };
    if (from === null || now < from - P1_RISE_EPSILON_KWH) {
      return { value: 0, reset: true };
    }
    return { value: Math.max(0, roundKWh(now - from)), reset: false };
  };

  const imp = since('consumed');
  const exp = since('returned');
  if (imp.reset || exp.reset) {
    next = {
      day,
      consumed: imp.reset ? counters.consumed : next.consumed,
      returned: exp.reset ? counters.returned : next.returned,
    };
    changed = true;
  }
  return { start: next, changed, importKWh: imp.value, exportKWh: exp.value };
}

// Counters have three decimals; a difference of two such numbers is rounded
// back to them, so 0.30000000000000004 does not reach the user.
function roundKWh(value: number): number {
  return Math.round(value * 1000) / 1000;
}

// ---------------------------------------------------------------------------
// What to add and what to write

export interface P1ExtraInput {
  reading: P1Reading;
  details: P1Details;
  tariff: P1Tariff | null;
  today: { importKWh: number | null; exportKWh: number | null };
  capacityA: number;
}

/**
 * A phase is in use once it reports power or current other than 0. A
 * single-phase home so never gets L2 and L3 values that always read 0;
 * the number of phases follows from the data, there is no setting for it.
 */
export function phaseInUse(
  reading: P1Reading,
  details: P1Details,
  index: number,
  hasPowerCapability: boolean
): boolean {
  const power = reading.phasesW[index];
  const current = details.currentsA[index];
  return (
    hasPowerCapability ||
    (power !== null && power !== undefined && power !== 0) ||
    (current !== null && current !== undefined && current !== 0)
  );
}

/** Every extra value this reading has; the device skips ids it lacks. */
export function extraCapabilityValues(
  input: P1ExtraInput
): P1CapabilityValue[] {
  const values: P1CapabilityValue[] = [];
  for (let i = 0; i < 3; i += 1) {
    const current = input.details.currentsA[i] ?? null;
    if (current !== null) {
      values.push({ id: P1_CURRENT_CAPABILITIES[i] as string, value: current });
    }
  }
  for (let i = 0; i < 3; i += 1) {
    const voltage = input.details.voltagesV[i] ?? null;
    if (voltage !== null) {
      values.push({ id: P1_VOLTAGE_CAPABILITIES[i] as string, value: voltage });
    }
  }
  for (let i = 0; i < 3; i += 1) {
    const load = phaseLoadPct(
      input.details.currentsA[i] ?? null,
      input.capacityA
    );
    if (load !== null) {
      values.push({ id: P1_LOAD_CAPABILITIES[i] as string, value: load });
    }
  }
  if (input.tariff !== null) {
    values.push({ id: P1_TARIFF_CAPABILITY, value: input.tariff });
  }
  if (input.today.importKWh !== null) {
    values.push({
      id: P1_TODAY_IMPORT_CAPABILITY,
      value: input.today.importKWh,
    });
  }
  if (input.today.exportKWh !== null) {
    values.push({
      id: P1_TODAY_EXPORT_CAPABILITY,
      value: input.today.exportKWh,
    });
  }
  return values;
}

/**
 * The extra capabilities to add now, only for what the meter really
 * supplies: current and load for a phase in use that sends a current,
 * voltage once it is not 0, the tariff once it is known, today's import
 * and export once the counters are there. Once added, a capability stays.
 */
export function extraCapabilitiesToAdd(
  input: P1ExtraInput,
  has: (capabilityId: string) => boolean
): string[] {
  const wanted = new Set<string>();
  for (let i = 0; i < 3; i += 1) {
    const inUse = phaseInUse(
      input.reading,
      input.details,
      i,
      has(P1_PHASES[i]?.capability as string)
    );
    if (inUse && (input.details.currentsA[i] ?? null) !== null) {
      wanted.add(P1_CURRENT_CAPABILITIES[i] as string);
      wanted.add(P1_LOAD_CAPABILITIES[i] as string);
    }
    if ((input.details.voltagesV[i] ?? null) !== null) {
      wanted.add(P1_VOLTAGE_CAPABILITIES[i] as string);
    }
  }
  if (input.tariff !== null) wanted.add(P1_TARIFF_CAPABILITY);
  if (input.today.importKWh !== null) wanted.add(P1_TODAY_IMPORT_CAPABILITY);
  if (input.today.exportKWh !== null) wanted.add(P1_TODAY_EXPORT_CAPABILITY);
  return P1_EXTRA_CAPABILITIES.filter(id => wanted.has(id) && !has(id));
}

// ---------------------------------------------------------------------------
// Fewer writes at a fast read interval

/**
 * A value is written again after this long even when it did not change:
 * the pace of the reads before 0.5.1, so what other parts of Homey see
 * (a value refreshed at least every 10 s) stays the same.
 */
export const P1_REWRITE_AFTER_MS = 9_000;

/**
 * At a read every second most values do not change between two reads (a
 * counter moves once per Wh). Writing only what changed, plus every value
 * at least every 10 s, keeps Homey's work as before.
 */
export class P1WriteFilter {
  private readonly last = new Map<string, { value: number; atMs: number }>();

  /** Whether to write this value now; remembers it when the answer is yes. */
  shouldWrite(id: string, value: number, nowMs: number): boolean {
    const before = this.last.get(id);
    if (
      before !== undefined &&
      before.value === value &&
      nowMs - before.atMs < P1_REWRITE_AFTER_MS
    ) {
      return false;
    }
    this.last.set(id, { value, atMs: nowMs });
    return true;
  }

  /** Forget a value, so it is written at the next reading (a failed write). */
  forget(id: string): void {
    this.last.delete(id);
  }

  /** Forget everything (another meter address). */
  clear(): void {
    this.last.clear();
  }
}
