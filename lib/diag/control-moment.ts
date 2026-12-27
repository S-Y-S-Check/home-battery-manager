import { APP_NAME } from '../app-name';
import { localTimestamp } from '../db/time';
import { describeError } from '../logger';
import type {
  CommandCheck,
  ControlListReply,
  WriteHistoryEntry,
} from '../session';
import { checkLine } from './command-check';
import {
  controlSettingsFrom,
  isPrivateKey,
  shownValue,
  type ControlReadStatus,
  type ControlSettingsRead,
  type ShownValue,
} from './control-settings';

/**
 * 0.6.6: the battery's own switches, read by name, and a small log of what
 * the battery had set at a moment, in the words of the maker's integration
 * document (22-12-2026, page 4), to compare two runs next to each other.
 *
 * Read only: the diagnostics button asks these names in a question of its
 * own, after the settings it always read. A firmware that does not know
 * them can leave that second question unanswered; the first is then in.
 *
 * Pure except for the reader that is passed in; never throws.
 */

/** The switches as the maker's document asks them, in one question. */
export const SWITCH_FIELDS: readonly string[] = [
  'FirmwareVersion',
  'EnergyManagement',
  'ScheduledModeEnabled',
  'AIEnabled',
  'MeterEnabled',
  'ZeroFeedEnabled',
  'MeterSelector',
  'PowerRegulationOperatingPoint',
];

/** Asked once more when all of them together got no answer. */
export const SWITCH_FIELDS_SHORT: readonly string[] = [
  'AIEnabled',
  'MeterEnabled',
  'ZeroFeedEnabled',
];

/**
 * 0.6.9: the battery's own clock, in a question of its own: not every firmware
 * knows it, and an unknown name can leave a whole question unanswered.
 */
export const CLOCK_FIELDS: readonly string[] = ['SystemTime'];

/** The last read of the switches, as stored for tab Systeem. */
export interface SwitchRead {
  at: string;
  status: ControlReadStatus;
  // As the battery sends them; empty unless status is ok.
  fields: Record<string, ShownValue>;
  // Names that were asked and are not in the answer.
  missing: string[];
}

export type ReadList = (
  names: readonly string[]
) => Promise<ControlListReply | null>;

async function ask(
  readList: ReadList,
  names: readonly string[],
  at: string
): Promise<SwitchRead> {
  let read: ControlSettingsRead;
  try {
    read = controlSettingsFrom(await readList(names), at);
  } catch (err) {
    read = controlSettingsFrom(null, at, describeError(err));
  }
  const fields: Record<string, ShownValue> = {};
  // Only what was asked: some firmware answers with more than that.
  for (const name of names) {
    const value = read.fields[name];
    if (value !== undefined && value !== null) fields[name] = value;
  }
  return {
    at,
    status: read.status,
    fields,
    missing:
      read.status === 'ok' ? names.filter(name => !(name in fields)) : [],
  };
}

/** At most two questions, the second only when the first got no answer. */
export async function readSwitches(
  readList: ReadList,
  now: () => number
): Promise<SwitchRead> {
  const first = await ask(
    readList,
    SWITCH_FIELDS,
    new Date(now()).toISOString()
  );
  if (first.status !== 'no_answer') return first;
  return ask(readList, SWITCH_FIELDS_SHORT, new Date(now()).toISOString());
}

/** 0.6.9: one question for the clock of the battery. */
export function readClock(
  readList: ReadList,
  now: () => number
): Promise<SwitchRead> {
  return ask(readList, CLOCK_FIELDS, new Date(now()).toISOString());
}

/**
 * Whether an InstantControlPeriod or VppDispatchPeriod is running: its third
 * value is 1 while it is active (the maker, page 4), 2 when it is over for
 * today (0.6.9; the maker, 21-12-2026). Such a window goes before the time
 * slot this app steers with. Null when it does not read as a window.
 */
export function windowActive(raw: unknown): boolean | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.split(',').map(part => part.trim());
  if (parts.length < 5) return null;
  if (parts[2] === '1') return true;
  return parts[2] === '0' || parts[2] === '2' ? false : null;
}

/** One moment of the log: when, and its lines as text. */
export interface ControlMoment {
  at: string;
  text: string;
}

export const MAX_MOMENTS = 30;
// A moment is about 1 kB; longer than this is cut.
const MAX_MOMENT_TEXT = 4000;

export interface MomentInput {
  atMs: number;
  timeZone: string;
  appVersion: string | null;
  // The battery tile (target_power_mode) and its power.
  mode: string | null;
  targetW: number | null;
  settings: ControlSettingsRead;
  switches: SwitchRead | null;
  // 0.6.9: its clock (`readClock`); null or absent: not asked.
  clock?: SwitchRead | null;
  // The battery's last poll answer, and when it came.
  frame: Record<string, unknown> | null;
  frameAtMs: number | null;
  lastWrite: WriteHistoryEntry | null;
  // 0.6.7: the last command for mode or power, as the app looked it up in
  // the battery; null before the first one.
  lastCheck?: CommandCheck | null;
}

const MODE_WORDS: Readonly<Record<string, string>> = {
  self: 'self-consumption without AI',
  device: 'self-consumption with AI (Sunpura AI)',
  homey: 'Homey controls the power',
};

const PERIOD = /^PowerControlPeriod\d{1,2}$/;
const FRESH = ['DataStale', 'DataUnavailable', 'DataAgeMs'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pairs(record: Record<string, ShownValue>): string {
  return Object.entries(record)
    .map(([key, value]) => `${key}=${value === null ? 'unset' : value}`)
    .join('  ');
}

/**
 * The numbers and on/off values of one record of the poll. No other text:
 * a firmware may put a name or an address under a key nobody knows yet.
 */
function plainValues(record: unknown): Record<string, ShownValue> {
  const out: Record<string, ShownValue> = {};
  if (!isRecord(record)) return out;
  for (const [key, value] of Object.entries(record)) {
    const plain =
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      (typeof value === 'string' && /^-?\d{1,9}(\.\d+)?$/.test(value));
    if (isPrivateKey(key) || !plain) continue;
    out[key] = shownValue(key, value);
  }
  return out;
}

// 0.6.9: the solar inputs of each unit, and the meters the battery knows: how
// each stands with it (`status`: 0 away, 1 connecting, 2 connected).
const PV_KEYS = ['Pv1Power', 'Pv2Power', 'Pv3Power', 'Pv4Power'];
const METER_KEYS = ['status', 'power', 'defaultMeter', 'type'];
const LIST_MAX = 6;

function listLine(name: string, list: unknown, keys: string[]): string | null {
  if (!Array.isArray(list)) return null;
  const parts: string[] = [];
  list.slice(0, LIST_MAX).forEach((entry: unknown, i) => {
    const all = plainValues(entry);
    const some = keys.filter(key => all[key] !== undefined);
    if (some.length > 0) {
      const picked = some.map(key => [key, all[key]!] as const);
      parts.push(`${i + 1}: ${pairs(Object.fromEntries(picked))}`);
    }
  });
  return parts.length === 0 ? null : `${name} ${parts.join('; ')}`;
}

function yesNo(value: boolean | null): string {
  return value === null ? 'unknown' : value ? 'yes' : 'no';
}

/**
 * The moment as text, in English: it is meant for the maker. Values are
 * exactly as the battery sends them. No serial number, address or id.
 */
export function momentText(input: MomentInput): string {
  const { settings, switches, frame, lastWrite, timeZone } = input;
  const time = (ms: number): string =>
    localTimestamp(Math.floor(ms / 1000), timeZone);
  const lines = [
    `${time(input.atMs)} (${timeZone})  ${APP_NAME.en} ${input.appVersion ?? '?'}`,
    `Mode in the app: ${
      input.mode === null ? 'unknown' : (MODE_WORDS[input.mode] ?? input.mode)
    }` +
      (input.mode === 'homey' && input.targetW !== null
        ? `, ${input.targetW} W (+ = charge, - = discharge, 0 = hold)`
        : ''),
  ];
  lines.push(
    switches === null
      ? 'Switches: not asked (no answer to the settings)'
      : switches.status !== 'ok'
        ? `Switches: no answer to AIEnabled, MeterEnabled, ZeroFeedEnabled (asked ${time(Date.parse(switches.at))})`
        : `Switches: ${pairs(switches.fields)}` +
          (switches.missing.length > 0
            ? `  (not in the answer: ${switches.missing.join(', ')})`
            : '')
  );
  if (input.clock?.status === 'ok') {
    const at = input.clock.fields.SystemTime;
    lines.push(`Clock of the battery: ${at ?? 'not in the answer'}`);
  }
  if (settings.status === 'ok') {
    const rest: Record<string, ShownValue> = {};
    const on: string[] = [];
    let slots = 0;
    for (const [key, value] of Object.entries(settings.fields)) {
      if (!PERIOD.test(key)) {
        rest[key] = value;
        continue;
      }
      slots++;
      if (
        String(value ?? '')
          .split(',')[0]
          ?.trim() !== '0'
      ) {
        on.push(`${key}=${value ?? 'unset'}`);
      }
    }
    lines.push(`Settings: ${pairs(rest)}`);
    lines.push(
      `Instant window active: ${yesNo(windowActive(settings.fields.InstantControlPeriod))}  ` +
        `VPP window active: ${yesNo(windowActive(settings.fields.VppDispatchPeriod))}`
    );
    lines.push(
      `Time slots in use: ${on.length === 0 ? 'none' : on.join('  ')} (${slots} read)`
    );
  } else {
    lines.push('Settings: no answer');
  }
  if (frame !== null) {
    const top: Record<string, ShownValue> = {};
    for (const key of FRESH) {
      if (frame[key] !== undefined) top[key] = shownValue(key, frame[key]);
    }
    lines.push(
      `Power${input.frameAtMs === null ? '' : ` at ${time(input.frameAtMs)}`}: ` +
        pairs({ ...top, ...plainValues(frame.SSumInfoList) })
    );
    for (const line of [
      listLine('Solar per unit', frame.Storage_list, PV_KEYS),
      listLine('Meters', frame.meterList, METER_KEYS),
    ]) {
      if (line !== null) lines.push(line);
    }
  }
  lines.push(
    lastWrite === null
      ? 'Last command of the app: none since it started'
      : `Last command of the app: ${time(lastWrite.timestampMs)} ` +
          `${JSON.stringify(lastWrite.payload)} (${lastWrite.attempts} attempt(s), ` +
          `${lastWrite.ok ? 'answered' : 'no answer'})`
  );
  const check = input.lastCheck ?? null;
  if (check !== null) {
    // A charge limit can be the last write; this line is about the command.
    const other = lastWrite !== null && lastWrite.timestampMs !== check.atMs;
    lines.push(
      checkLine(check, time) +
        (other ? ` (the command of ${time(check.atMs)})` : '')
    );
  }
  return lines.join('\n').slice(0, MAX_MOMENT_TEXT);
}

export function momentFrom(input: MomentInput): ControlMoment {
  return { at: new Date(input.atMs).toISOString(), text: momentText(input) };
}

/** What is stored, or an empty list for anything that is not a log. */
export function readMoments(raw: unknown): ControlMoment[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (m): m is ControlMoment =>
      isRecord(m) && typeof m.at === 'string' && typeof m.text === 'string'
  );
}

/** The log with this moment in front, the newest MAX_MOMENTS kept. */
export function addMoment(
  raw: unknown,
  moment: ControlMoment
): ControlMoment[] {
  return [moment, ...readMoments(raw)].slice(0, MAX_MOMENTS);
}
