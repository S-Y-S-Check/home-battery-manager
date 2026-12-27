// One answer of a P1 meter that serves its readings as JSON on its own web
// page, such as the Sunpura/AECC P1 reader ("SMeter"):
//   GET http://<address>/  ->  {"device":{"sn","type","model","status":{...}}}
// `status.total_power` is in W and negative while exporting; the counters are
// in kWh, `Off_peak_*` being tariff 1 and `Flat_section_*` tariff 2.
//
// Pure: no Homey, no clock and no I/O, so all of it runs under Vitest. The
// serial number is parsed only so pairing can recognise the meter; it must
// never reach a log, a name or the settings page.

/** Above this the frame is garbage: 3 x 160 A at 230 V is about 110 kW. */
export const P1_MAX_POWER_W = 100_000;
/** Above this a counter is garbage, not a real meter reading. */
export const P1_MAX_COUNTER_KWH = 100_000_000;
/** A counter may read this much lower than before (rounding), not more. */
export const P1_COUNTER_TOLERANCE_KWH = 0.01;
/** Extra room on top of what P1_MAX_POWER_W could add in the elapsed time. */
export const P1_COUNTER_SLACK_KWH = 0.1;
/**
 * After this many frames in a row that agree with each other but not with
 * the last good one, the new values are taken as the truth (a replaced or
 * reset meter). At one frame per 10 s that is about 5 minutes; without it a
 * meter that really restarted lower would stay unavailable for ever.
 */
export const P1_REBASE_AFTER_FRAMES = 30;
/**
 * 0.5.1: and those frames must span at least this long, the time 30 frames
 * take at the meter's own 10 s (29 pauses). With a read every second, 30
 * frames are only half a minute: too short to call a meter replaced.
 */
export const P1_REBASE_AFTER_MS = (P1_REBASE_AFTER_FRAMES - 1) * 10_000;

export type P1CounterKey =
  | 'consumed'
  | 'returned'
  | 'consumedT1'
  | 'consumedT2'
  | 'producedT1'
  | 'producedT2';

export interface P1CounterSpec {
  key: P1CounterKey;
  /** Field name in the meter's `status` object. */
  field: string;
  /** Homey capability; the same ids as the HomeWizard P1 app uses. */
  capability: string;
}

export const P1_COUNTERS: readonly P1CounterSpec[] = [
  {
    key: 'consumed',
    field: 'Positive_total_electric',
    capability: 'meter_power.consumed',
  },
  {
    key: 'returned',
    field: 'Reverse_total_electric',
    capability: 'meter_power.returned',
  },
  {
    key: 'consumedT1',
    field: 'Off_peak_Positive_electric',
    capability: 'meter_power.consumed.t1',
  },
  {
    key: 'consumedT2',
    field: 'Flat_section_Positive_electric',
    capability: 'meter_power.consumed.t2',
  },
  {
    key: 'producedT1',
    field: 'Off_peak_Reverse_electric',
    capability: 'meter_power.produced.t1',
  },
  {
    key: 'producedT2',
    field: 'Flat_section_Reverse_electric',
    capability: 'meter_power.produced.t2',
  },
];

export const P1_POWER_CAPABILITY = 'measure_power';

/** Per phase, in the order L1, L2, L3. Added to a device only once used. */
export const P1_PHASES: readonly { field: string; capability: string }[] = [
  { field: 'la_power', capability: 'measure_power.l1' },
  { field: 'lb_power', capability: 'measure_power.l2' },
  { field: 'lc_power', capability: 'measure_power.l3' },
];

export type P1Counters = Record<P1CounterKey, number | null>;

export interface P1Reading {
  powerW: number;
  /** L1, L2, L3; null when the meter does not send that phase. */
  phasesW: readonly (number | null)[];
  counters: P1Counters;
}

/**
 * 0.5.1: what the meter sends besides power and counters. Best effort: a
 * value that is missing or not believable is null here and never makes the
 * frame garbage, so a meter type that fills these fields differently keeps
 * working as before.
 */
export interface P1Details {
  /** The DSMR version of the smart meter, as sent ("4.2"); null if absent. */
  meterVersion: string | null;
  /** L1, L2, L3 in A (this meter: whole numbers, no sign). */
  currentsA: readonly (number | null)[];
  /** L1, L2, L3 in V; null also for 0, which this meter sends when unknown. */
  voltagesV: readonly (number | null)[];
}

/** Above this a current is not believable (a 3 x 250 A connection is rare). */
export const P1_MAX_CURRENT_A = 1_000;
/** A phase voltage outside this range is not believable (V). */
export const P1_MIN_VOLTAGE_V = 50;
export const P1_MAX_VOLTAGE_V = 500;

/** Per phase, in the order L1, L2, L3. */
export const P1_CURRENT_FIELDS: readonly string[] = [
  'la_current',
  'lb_current',
  'lc_current',
];
export const P1_VOLTAGE_FIELDS: readonly string[] = [
  'la_voltage',
  'lb_voltage',
  'lc_voltage',
];

export interface P1Frame {
  reading: P1Reading;
  /** For pairing only. Never log it. */
  serial: string | null;
  details: P1Details;
}

export type P1ParseFailure =
  'not_a_meter' | 'bad_power' | 'bad_phase' | 'bad_counter';

export type P1ParseResult =
  { ok: true; frame: P1Frame } | { ok: false; reason: P1ParseFailure };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

// A field that is absent or not a number (this meter sends "NULL" for what
// it does not know) is simply not there. A number out of range is garbage.
type FieldResult = { ok: true; value: number | null } | { ok: false };

function optionalPower(value: unknown): FieldResult {
  if (typeof value !== 'number') return { ok: true, value: null };
  if (!Number.isFinite(value) || Math.abs(value) > P1_MAX_POWER_W) {
    return { ok: false };
  }
  return { ok: true, value };
}

function optionalCounter(value: unknown): FieldResult {
  if (typeof value !== 'number') return { ok: true, value: null };
  if (!Number.isFinite(value) || value < 0 || value > P1_MAX_COUNTER_KWH) {
    return { ok: false };
  }
  return { ok: true, value };
}

function believableCurrent(value: unknown): number | null {
  return isFiniteNumber(value) && Math.abs(value) <= P1_MAX_CURRENT_A
    ? value
    : null;
}

function believableVoltage(value: unknown): number | null {
  return isFiniteNumber(value) &&
    value >= P1_MIN_VOLTAGE_V &&
    value <= P1_MAX_VOLTAGE_V
    ? value
    : null;
}

// "4.2" as this meter sends it; a number is taken as text. Short and plain
// only: the value goes into a log line.
function meterVersionOf(status: Record<string, unknown>): string | null {
  const raw = status.Meter_version;
  const text =
    typeof raw === 'string'
      ? raw.trim()
      : isFiniteNumber(raw)
        ? String(raw)
        : '';
  return /^[0-9][0-9.]{0,7}$/.test(text) ? text : null;
}

/** The extra fields of a status object; see P1Details. */
export function parseP1Details(status: Record<string, unknown>): P1Details {
  return {
    meterVersion: meterVersionOf(status),
    currentsA: P1_CURRENT_FIELDS.map(field => believableCurrent(status[field])),
    voltagesV: P1_VOLTAGE_FIELDS.map(field => believableVoltage(status[field])),
  };
}

function serialOf(device: Record<string, unknown>): string | null {
  const raw = device.sn;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed === '' || trimmed.toUpperCase() === 'NULL' ? null : trimmed;
}

/**
 * Reads one answer of the meter. Only `device.status.total_power` is
 * required; every other field is optional, but a field that is present with
 * an impossible value makes the whole frame garbage, because the rest of it
 * cannot be trusted either.
 */
export function parseP1Frame(raw: unknown): P1ParseResult {
  const device = asRecord(asRecord(raw)?.device);
  const status = asRecord(device?.status);
  if (device === null || status === null) {
    return { ok: false, reason: 'not_a_meter' };
  }

  const total = status.total_power;
  if (!isFiniteNumber(total)) return { ok: false, reason: 'not_a_meter' };
  if (Math.abs(total) > P1_MAX_POWER_W) {
    return { ok: false, reason: 'bad_power' };
  }

  const phasesW: (number | null)[] = [];
  for (const phase of P1_PHASES) {
    const result = optionalPower(status[phase.field]);
    if (!result.ok) return { ok: false, reason: 'bad_phase' };
    phasesW.push(result.value);
  }

  const counters = emptyCounters();
  for (const spec of P1_COUNTERS) {
    const result = optionalCounter(status[spec.field]);
    if (!result.ok) return { ok: false, reason: 'bad_counter' };
    counters[spec.key] = result.value;
  }

  return {
    ok: true,
    frame: {
      reading: { powerW: total, phasesW, counters },
      serial: serialOf(device),
      details: parseP1Details(status),
    },
  };
}

export function emptyCounters(): P1Counters {
  return {
    consumed: null,
    returned: null,
    consumedT1: null,
    consumedT2: null,
    producedT1: null,
    producedT2: null,
  };
}

// ---------------------------------------------------------------------------
// Is a new frame believable next to the last good one?

/** A counter value and when it was read; `atMs` null when it was restored. */
export interface P1CounterPoint {
  kWh: number;
  atMs: number | null;
}

export type P1Baseline = Partial<Record<P1CounterKey, P1CounterPoint>>;

export interface P1JudgeState {
  /** The counters of the last accepted frame, per counter. */
  baseline: P1Baseline;
  /** Frames that disagreed with the baseline but agreed with each other. */
  suspect: P1Baseline | null;
  suspectCount: number;
  /** 0.5.1: when the first of those frames came; absent = not known. */
  suspectSinceMs?: number;
}

export type P1CounterProblem =
  'counter_dropped' | 'counter_jumped' | 'all_zero';

export interface P1Judgement {
  verdict: 'accept' | 'rebase' | 'reject';
  /** Set when the frame is not believed (also on a rebase). */
  problem: P1CounterProblem | null;
  state: P1JudgeState;
}

export function initialJudgeState(baseline: P1Baseline = {}): P1JudgeState {
  return { baseline, suspect: null, suspectCount: 0 };
}

/**
 * The counters remembered on the device, so a garbage first frame after a
 * restart is still noticed. Their read time is unknown, so only the "never
 * lower" rule applies to them, not the "not too fast" rule.
 */
export function baselineFromStored(
  read: (capabilityId: string) => unknown
): P1Baseline {
  const baseline: P1Baseline = {};
  for (const spec of P1_COUNTERS) {
    const result = optionalCounter(read(spec.capability));
    if (result.ok && result.value !== null) {
      baseline[spec.key] = { kWh: result.value, atMs: null };
    }
  }
  return baseline;
}

function counterProblem(
  before: P1Baseline,
  next: P1Counters,
  nowMs: number
): P1CounterProblem | null {
  for (const spec of P1_COUNTERS) {
    const point = before[spec.key];
    const after = next[spec.key];
    if (point === undefined || after === null) continue;
    if (after < point.kWh - P1_COUNTER_TOLERANCE_KWH) return 'counter_dropped';
    if (point.atMs !== null) {
      const hours = Math.max(0, nowMs - point.atMs) / 3_600_000;
      const maxRise = (P1_MAX_POWER_W / 1000) * hours + P1_COUNTER_SLACK_KWH;
      if (after - point.kWh > maxRise) return 'counter_jumped';
    }
  }
  return null;
}

// A counter missing from this frame keeps its last value and time, so one
// frame without a field does not switch the check off for that field.
function mergeBaseline(
  before: P1Baseline,
  next: P1Counters,
  nowMs: number
): P1Baseline {
  const merged: P1Baseline = { ...before };
  for (const spec of P1_COUNTERS) {
    const value = next[spec.key];
    if (value !== null) merged[spec.key] = { kWh: value, atMs: nowMs };
  }
  return merged;
}

// Every counter at exactly 0 is what a reader sends when it gets no
// telegram from the smart meter (cable loose, reader just started). Taking
// that over as a "replaced meter" would write 0 kWh over the real totals
// and book them again once the reader recovers. A real new meter counts its
// first Wh within minutes, and is then taken over as usual.
function allZero(baseline: P1Baseline): boolean {
  const points = Object.values(baseline);
  return points.length > 0 && points.every(point => point.kWh === 0);
}

/**
 * Accepts a frame whose counters fit the last good one: never lower by more
 * than P1_COUNTER_TOLERANCE_KWH, never higher than the largest possible use
 * in the time between. A frame that does not fit is rejected, unless it is
 * the P1_REBASE_AFTER_FRAMES-th in a row that fits the frames before it,
 * and those frames span P1_REBASE_AFTER_MS: then the meter really changed
 * and its new values become the baseline. Counters that all read 0 never
 * become the baseline that way.
 *
 * 0.6.9: nor as the very first frame, together with 0 W: a reader without a
 * telegram yet. Taken over, it showed 0 kWh and then refused the real totals
 * for five minutes. With power there is a telegram: a new smart meter, or a
 * reader that has no counters.
 */
export function judgeReading(
  state: P1JudgeState,
  next: P1Reading,
  nowMs: number
): P1Judgement {
  if (
    Object.keys(state.baseline).length === 0 &&
    next.powerW === 0 &&
    allZero(mergeBaseline({}, next.counters, nowMs))
  ) {
    return { verdict: 'reject', problem: 'all_zero', state };
  }
  const problem = counterProblem(state.baseline, next.counters, nowMs);
  if (problem === null) {
    return {
      verdict: 'accept',
      problem: null,
      state: initialJudgeState(
        mergeBaseline(state.baseline, next.counters, nowMs)
      ),
    };
  }

  const agrees =
    state.suspect !== null &&
    counterProblem(state.suspect, next.counters, nowMs) === null;
  const suspectCount = agrees ? state.suspectCount + 1 : 1;
  const suspectSinceMs = agrees ? (state.suspectSinceMs ?? nowMs) : nowMs;
  const suspect = mergeBaseline(
    agrees && state.suspect !== null ? state.suspect : {},
    next.counters,
    nowMs
  );

  if (
    suspectCount >= P1_REBASE_AFTER_FRAMES &&
    nowMs - suspectSinceMs >= P1_REBASE_AFTER_MS &&
    !allZero(suspect)
  ) {
    return { verdict: 'rebase', problem, state: initialJudgeState(suspect) };
  }
  return {
    verdict: 'reject',
    problem,
    state: { baseline: state.baseline, suspect, suspectCount, suspectSinceMs },
  };
}

// ---------------------------------------------------------------------------
// From a reading to Homey capability values.

export interface P1CapabilityValue {
  id: string;
  value: number;
}

/** Every value this reading has; the device skips ids it does not have. */
export function capabilityValues(reading: P1Reading): P1CapabilityValue[] {
  const values: P1CapabilityValue[] = [
    { id: P1_POWER_CAPABILITY, value: reading.powerW },
  ];
  P1_PHASES.forEach((phase, index) => {
    const watts = reading.phasesW[index];
    if (watts !== null && watts !== undefined) {
      values.push({ id: phase.capability, value: watts });
    }
  });
  for (const spec of P1_COUNTERS) {
    const kWh = reading.counters[spec.key];
    if (kWh !== null) values.push({ id: spec.capability, value: kWh });
  }
  return values;
}

/**
 * The phase capabilities to add now: a phase gets one the first time it
 * reports anything but 0, and keeps it. A single-phase home so never gets an
 * L2 and L3 that would always read 0.
 */
export function phaseCapabilitiesToAdd(
  reading: P1Reading,
  has: (capabilityId: string) => boolean
): string[] {
  const add: string[] = [];
  P1_PHASES.forEach((phase, index) => {
    const watts = reading.phasesW[index];
    if (
      watts !== null &&
      watts !== undefined &&
      watts !== 0 &&
      !has(phase.capability)
    ) {
      add.push(phase.capability);
    }
  });
  return add;
}
