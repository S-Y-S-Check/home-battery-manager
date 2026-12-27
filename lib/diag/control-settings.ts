import type { ControlListReply } from '../session';

/**
 * 0.5.0: the battery's own control settings, read the way the maker
 * documents it: `Get: "EnergycontrolparametersList"` with the field names in
 * `RegControlField`, answered under `ControlInfoField`. Read-only: this module
 * never builds a request with `Set`, and the settings are only shown (tab
 * Systeem) and written to the diagnostics dump.
 *
 * Also the privacy filter for what tab Systeem shows of the battery's
 * answers: serial numbers, ids and anything like a credential are masked.
 */

export const CONTROL_LIST_COMMAND = 'EnergycontrolparametersList';

const POWER_CONTROL_PERIODS = Array.from(
  { length: 16 },
  (_, i) => `PowerControlPeriod${i + 1}`
);

/**
 * The read fields of the maker's protocol document (section 9), in the order
 * tab Systeem shows them. Nothing about wifi, passwords or device management:
 * a test keeps it that way.
 */
export const CONTROL_SETTING_FIELDS: readonly string[] = [
  'EnergyManagement',
  'ScheduledModeEnabled',
  'MeterSelector',
  'SystemMaxPowerLimit',
  'SystemAcChargePowerLimits',
  'DeviceGridInputPowerLimit',
  'PowerRegulationOperatingPoint',
  'BaseDischargePower',
  'PeakShavingConfig',
  'ValleyChargePowerStrategy',
  'PeriodValidTimestamp',
  'InstantControlPeriod',
  'VppDispatchPeriod',
  'PhaseRecognitionTrigger',
  'PhaseRecognitionPowerMultiplier',
  ...POWER_CONTROL_PERIODS,
];

/** What stands in place of a hidden value. */
export const MASK = '…';
/** Longer text is cut to this many characters (plus MASK). */
export const MAX_TEXT = 80;
// An answer is the battery's; bound what is kept of it.
const MAX_CONTROL_FIELDS = 60;
const MAX_RESPONSE_KEYS = 20;
const MAX_REPLY_NAME = 40;

export type ShownValue = string | number | boolean | null;

// A whole word of the key (camelCase, snake_case) that marks it private.
const PRIVATE_WORDS = new Set([
  'sn',
  'id',
  'mac',
  'pwd',
  'ip',
  'host',
  'email',
  'latitude',
  'longitude',
]);
// Part of the key, anywhere: these never mean anything harmless. "pass" and
// "key" too, so `passcode`, `WPAPassphrase` or `apikey` (one lowercase word)
// are hidden as well; no documented field contains either.
const PRIVATE_PARTS = [
  'serial',
  'ssid',
  'pass',
  'key',
  'token',
  'secret',
  'wifi',
];

function words(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * True for a key whose value tab Systeem must not show: `SN`, `PlugSN`, `id`,
 * any key ending in SN, and anything named like a serial, wifi name, password,
 * key, token, address or location. Whole words only for the short ones, so
 * `SystemAcChargePowerLimits` is not taken for a MAC address.
 */
export function isPrivateKey(key: string): boolean {
  if (/sn$/i.test(key)) return true;
  const lower = key.toLowerCase();
  if (PRIVATE_PARTS.some(part => lower.includes(part))) return true;
  return words(key).some(word => PRIVATE_WORDS.has(word));
}

function cut(text: string): string {
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + MASK : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function maskDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskDeep);
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    out[key] =
      isPrivateKey(key) && inner !== null && inner !== undefined && inner !== ''
        ? MASK
        : maskDeep(inner);
  }
  return out;
}

/**
 * One value as tab Systeem may show it. A private key's value becomes MASK
 * unless it is unset (null, absent or empty), which stays unset. Numbers and
 * booleans stay as they are, text is cut short, anything nested is written
 * as JSON with its own private keys masked.
 */
export function shownValue(key: string, value: unknown): ShownValue {
  if (value === null || value === undefined) return null;
  if (isPrivateKey(key)) return value === '' ? '' : MASK;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : String(value);
  }
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return cut(value);
  try {
    return cut(JSON.stringify(maskDeep(value)) ?? MASK);
  } catch {
    return MASK;
  }
}

/** The first `maxKeys` keys of a record, each through shownValue. */
export function maskRecord(
  record: Record<string, unknown>,
  maxKeys = 40
): Record<string, ShownValue> {
  const out: Record<string, ShownValue> = {};
  for (const [key, value] of Object.entries(record).slice(0, maxKeys)) {
    out[key] = shownValue(key, value);
  }
  return out;
}

export type ControlReadStatus = 'ok' | 'no_answer' | 'other_reply';

/**
 * What the old read per register gave, when the named read got no answer
 * (the fallback, as 0.4.29 always did). Register numbers, string values.
 */
export interface RegisterFallback {
  ok: boolean;
  count: number;
  range: [number, number] | null;
  values: Record<string, string>;
  error: string | null;
}

/** The last read of the control settings, as stored for tab Systeem. */
export interface ControlSettingsRead {
  at: string;
  status: ControlReadStatus;
  // Masked; empty unless status is ok.
  fields: Record<string, ShownValue>;
  // Top-level key names of a reply without settings, never its values.
  responseKeys: string[];
  // The name of a reply to another question; null otherwise.
  reply: string | null;
  error: string | null;
  registers: RegisterFallback | null;
}

function ordered(
  fields: Record<string, ShownValue>
): Record<string, ShownValue> {
  const known = CONTROL_SETTING_FIELDS.filter(name => name in fields);
  const knownSet = new Set(known);
  const rest = Object.keys(fields)
    .filter(name => !knownSet.has(name))
    .sort();
  const out: Record<string, ShownValue> = {};
  for (const name of [...known, ...rest]) out[name] = fields[name] ?? null;
  return out;
}

function keyNames(keys: readonly string[]): string[] {
  return [...keys]
    .map(key => String(key).slice(0, MAX_REPLY_NAME))
    .sort()
    .slice(0, MAX_RESPONSE_KEYS);
}

/**
 * The read as tab Systeem stores it. A reply only counts as the answer when
 * its `Response` names this read (any case) or is absent; a reply to another
 * question is no answer to this one. A matching reply without an object under
 * `ControlInfoField` is an answer without settings: only its key names are
 * kept.
 */
export function controlSettingsFrom(
  reply: ControlListReply | null,
  at: string,
  error: string | null = null
): ControlSettingsRead {
  const read: ControlSettingsRead = {
    at,
    status: 'no_answer',
    fields: {},
    responseKeys: [],
    reply: null,
    error,
    registers: null,
  };
  if (reply === null) return read;
  read.responseKeys = keyNames(reply.responseKeys);
  if (
    reply.response !== null &&
    reply.response.toLowerCase() !== CONTROL_LIST_COMMAND.toLowerCase()
  ) {
    read.reply = reply.response.slice(0, MAX_REPLY_NAME);
    return read;
  }
  if (reply.fields === null) {
    read.status = 'other_reply';
    return read;
  }
  read.status = 'ok';
  read.responseKeys = [];
  read.fields = ordered(maskRecord(reply.fields, MAX_CONTROL_FIELDS));
  return read;
}
