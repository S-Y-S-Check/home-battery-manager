import { decodePeriod } from '../diag/control-periods';
import type { ControlPayload, VerifyEntry } from './control';
import {
  REG_AI_SMART_CHARGE,
  REG_AI_SMART_DISC,
  REG_CONTROL_TIME1,
  REG_CUSTOM_MODE,
  REG_EMS_ENABLE,
} from './registers';

/**
 * 0.6.7: what the battery holds against what the app wrote, when the battery
 * is asked by name (`Get: "EnergycontrolparametersList"`). The S2400 never
 * answers the read by register number and answers this one within a second
 * (measured 22-12-2026). Pure: no Homey, no clock, no I/O.
 */

/**
 * The name of a control register in that answer (measured on a S2400,
 * 22-12-2026). 3020 (schedule mode), 3023, 3024 (charge limits) and 3039
 * (power cap) have no name there, so they cannot be read back this way.
 */
export const REGISTER_NAMES: Readonly<Record<string, string>> = {
  [REG_EMS_ENABLE]: 'EnergyManagement',
  [REG_CONTROL_TIME1]: 'PowerControlPeriod1',
  [REG_AI_SMART_CHARGE]: 'AIEnabled',
  [REG_AI_SMART_DISC]: 'MeterEnabled',
  [REG_CUSTOM_MODE]: 'ScheduledModeEnabled',
};

/**
 * How long after a command a difference by name says something for sure. On a
 * real S2400 the answer was right 41 and 57 s after a command (22-12-2026);
 * how soon it is right is not known. Its power may follow a command only
 * after 3.5 minutes, so the answer by name gets that long too: a message that
 * is not true is worse than one that comes later. An earlier look is only
 * shown.
 */
export const SHOWN_BY_NAME_MS = 240_000;

/** The names to ask for a write, in its own order; none for charge limits. */
export function namesOf(payload: ControlPayload): string[] {
  return Object.keys(payload).flatMap(register => {
    const name = REGISTER_NAMES[register];
    return name === undefined ? [] : [name];
  });
}

/**
 * 0.7.1: everything of this write that has a name was read, and is as asked:
 * the write is in the battery, also when its confirmation got lost.
 */
export function allThere(entries: readonly VerifyEntry[] | null): boolean {
  const named = (entries ?? []).filter(e => e.register in REGISTER_NAMES);
  return named.length > 0 && named.every(entry => entry.match === true);
}

/**
 * 0.7.1: does the battery's answer by name read the same after both writes?
 * Then that answer cannot tell which of the two it holds.
 */
export function sameByName(a: ControlPayload, b: ControlPayload): boolean {
  return Object.keys(REGISTER_NAMES).every(register => {
    const [x, y] = [a[register], b[register]];
    if (x === undefined || y === undefined) return x === y;
    return matches(register, x, y) === true;
  });
}

/** What a time slot means: on, its power, when it runs and its limits. */
export interface SlotMeaning {
  on: boolean;
  // As everywhere in the app: + charges, - discharges. 0 when it is off.
  watts: number;
  // "00:00-23:59"; empty when it is off.
  times: string;
  // Charge up to and discharge down to (%); null when it is off.
  chargeTo: number | null;
  dischargeTo: number | null;
}

/**
 * A time slot as the app writes it (11 values) or as the battery gives it
 * back by name (8 values: without the two fixed zeros and the storage field
 * in the middle). Null when it does not read as one. A slot that is off can
 * still carry an old power: that says nothing, so it is left out.
 */
export function slotMeaning(raw: unknown): SlotMeaning | null {
  if (typeof raw !== 'string') return null;
  const v = raw.split(',');
  const eight = v.length === 11 ? [...v.slice(0, 6), v[9], v[10]] : v;
  const period = decodePeriod(eight.join(','));
  if (period === null) return null;
  if (!period.enabled) {
    return {
      on: false,
      watts: 0,
      times: '',
      chargeTo: null,
      dischargeTo: null,
    };
  }
  return {
    on: true,
    watts: -period.forcedW || 0,
    times: `${period.start}-${period.end}`,
    chargeTo: period.chargeMaxPct,
    dischargeTo: period.dischargeMinPct,
  };
}

const NUMBER = /^-?\d{1,9}(\.\d+)?$/;

// "1", 1 and true are the same switch; anything else is no value.
function numberOf(raw: unknown): number | null {
  if (typeof raw === 'boolean') return raw ? 1 : 0;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const text = typeof raw === 'string' ? raw.trim() : '';
  return NUMBER.test(text) ? Number(text) : null;
}

function matches(
  register: string,
  expected: string,
  raw: unknown
): boolean | null {
  if (register === REG_CONTROL_TIME1) {
    const want = slotMeaning(expected);
    const have = slotMeaning(raw);
    if (want === null || have === null) return null;
    return (
      want.on === have.on &&
      want.watts === have.watts &&
      want.times === have.times &&
      want.chargeTo === have.chargeTo &&
      want.dischargeTo === have.dischargeTo
    );
  }
  const want = numberOf(expected);
  const have = numberOf(raw);
  return want === null || have === null ? null : want === have;
}

function compare(
  expected: ControlPayload,
  valueOf: (register: string) => unknown
): VerifyEntry[] {
  return Object.entries(expected).map(([register, value]) => {
    const raw = valueOf(register);
    return {
      register,
      expected: value,
      actual:
        typeof raw === 'string' ||
        typeof raw === 'number' ||
        typeof raw === 'boolean'
          ? String(raw)
          : undefined,
      match: matches(register, value, raw),
    };
  });
}

/**
 * A write against an answer by name, per register. `match` null: the
 * register has no name, its name is not in the answer, or what is there
 * does not read as a value. The time slot is compared by what it means,
 * never by its text: the battery gives it back shorter.
 */
export function compareNamed(
  expected: ControlPayload,
  fields: Readonly<Record<string, unknown>>
): VerifyEntry[] {
  return compare(expected, register => {
    const name = REGISTER_NAMES[register];
    return name === undefined ? undefined : fields[name];
  });
}

/**
 * The same for an answer by register number, for what the app shows.
 * `compareVerify` (control.ts) stays what the write history keeps: it does
 * not judge the time slot, and here that is the power that was asked.
 */
export function compareRegisters(
  expected: ControlPayload,
  registers: Readonly<Record<string, unknown>>
): VerifyEntry[] {
  return compare(expected, register => registers[register]);
}

/**
 * False when a value differs, true when at least one was read and none
 * differs, null when nothing could be compared.
 */
export function verifiedOf(
  entries: readonly VerifyEntry[] | null
): boolean | null {
  if (entries === null) return null;
  if (entries.some(entry => entry.match === false)) return false;
  return entries.some(entry => entry.match === true) ? true : null;
}
