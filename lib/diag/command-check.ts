import type { VerifyEntry } from '../protocol/control';
import {
  REGISTER_NAMES,
  SHOWN_BY_NAME_MS,
  slotMeaning,
} from '../protocol/named-check';
import {
  REG_AI_SMART_CHARGE,
  REG_AI_SMART_DISC,
  REG_CONTROL_TIME1,
  REG_CUSTOM_MODE,
  REG_EMS_ENABLE,
} from '../protocol/registers';
import type { CommandCheck } from '../session';

/**
 * 0.6.7: whether the last command of the app really is in the battery, as
 * tab Systeem shows it, and when that is worth a message. Shown and told
 * only: nothing here (or in session.ts) writes to the battery because of
 * it. Pure: no Homey, no clock, no I/O.
 */

/** What can differ: a switch of the battery, or the time slot it follows. */
export type CheckWhat =
  // The power of the slot; asked and found are W, + = charge, 0 = none.
  | 'power'
  // The slot is on or off, with the same power (0 W).
  | 'slot'
  // The slot runs at other hours ("00:00-23:59").
  | 'times'
  // The slot charges up to or discharges down to another level (%).
  | 'charge_to'
  | 'discharge_to'
  | 'ems'
  | 'ai'
  | 'meter'
  | 'schedule'
  // A register the app has no word for (3020, 3039), by its number.
  | 'register';

export interface CheckDiffers {
  what: CheckWhat;
  register: string;
  asked: string | number;
  found: string | number;
}

/** The last command, as stored per battery for tab Systeem. */
export interface CommandDiag {
  // When the battery confirmed it, or the last attempt ended (ISO).
  at: string;
  answered: boolean;
  // The battery was asked what it holds; without readAt it did not say.
  asked: boolean;
  readAt: string | null;
  differs: CheckDiffers[];
  // What has a name but was not in the answer.
  missing: CheckWhat[];
  // When the last message about a difference went out (ISO).
  toldAt: string | null;
  // 0.7.1: how often it went out once more because the battery did not take
  // it, and when last (ISO); absent: never.
  again?: { times: number; at: string };
  // 0.7.1: no order of this start of the app, but what its tile said then:
  // self-consumption. `at` is that start.
  kept?: true;
  // 0.7.1: on self-consumption: this difference was told, and is still there.
  still?: true;
}

/** One message about a command that is not in the battery, at most so often. */
export const TELL_EVERY_MS = 6 * 60 * 60_000;
/** A check that only confirms the one before is stored at most so often. */
export const SAME_CHECK_STORE_MS = 5 * 60_000;

const WHAT: Readonly<Record<string, CheckWhat>> = {
  [REG_EMS_ENABLE]: 'ems',
  [REG_CONTROL_TIME1]: 'power',
  [REG_AI_SMART_CHARGE]: 'ai',
  [REG_AI_SMART_DISC]: 'meter',
  [REG_CUSTOM_MODE]: 'schedule',
};

function slotDiffers(entry: VerifyEntry): CheckDiffers[] {
  const asked = slotMeaning(entry.expected);
  const found = slotMeaning(entry.actual);
  if (asked === null || found === null) return [];
  const { register } = entry;
  const out: CheckDiffers[] = [];
  if (asked.watts !== found.watts) {
    out.push({
      what: 'power',
      register,
      asked: asked.watts,
      found: found.watts,
    });
  } else if (asked.on !== found.on) {
    out.push({ what: 'slot', register, asked: +asked.on, found: +found.on });
  } else if (asked.times !== found.times) {
    out.push({
      what: 'times',
      register,
      asked: asked.times,
      found: found.times,
    });
  }
  for (const [what, a, f] of [
    ['charge_to', asked.chargeTo, found.chargeTo],
    ['discharge_to', asked.dischargeTo, found.dischargeTo],
  ] as const) {
    // Null: one of the two slots is off, and that is said above.
    if (a !== null && f !== null && a !== f) {
      out.push({ what, register, asked: a, found: f });
    }
  }
  return out;
}

// A limit alone is shown, not told: whether the battery takes every value as
// it was asked has not been measured, and the power is as it should be.
const ONLY_SHOWN: ReadonlySet<CheckWhat> = new Set([
  'charge_to',
  'discharge_to',
]);

/** What differs, in the order of the write; the power first. */
export function differsOf(
  entries: readonly VerifyEntry[] | null
): CheckDiffers[] {
  const out = (entries ?? [])
    .filter(entry => entry.match === false)
    .flatMap(entry =>
      entry.register === REG_CONTROL_TIME1
        ? slotDiffers(entry)
        : [
            {
              what: WHAT[entry.register] ?? ('register' as const),
              register: entry.register,
              asked: entry.expected,
              found: entry.actual ?? '',
            },
          ]
    );
  return [
    ...out.filter(d => d.register === REG_CONTROL_TIME1),
    ...out.filter(d => d.register !== REG_CONTROL_TIME1),
  ];
}

/** What the battery left out of its answer although it has a name. */
export function missingOf(entries: readonly VerifyEntry[] | null): CheckWhat[] {
  return (entries ?? [])
    .filter(entry => entry.match === null && entry.register in REGISTER_NAMES)
    .map(entry => WHAT[entry.register] ?? 'register');
}

const iso = (ms: number | null): string | null =>
  ms === null ? null : new Date(ms).toISOString();

function toldLately(toldAt: string | null, nowMs: number): boolean {
  if (toldAt === null) return false;
  const age = nowMs - Date.parse(toldAt);
  // A message "from the future" (the clock was set back) counts for nothing.
  return age >= 0 && age < TELL_EVERY_MS;
}

export interface CommandStep {
  diag: CommandDiag;
  /** Store it: something changed, or the last store is a while ago. */
  store: boolean;
  /**
   * Tell it: two looks in a row differed, the last one long enough after
   * the command (SHOWN_BY_NAME_MS).
   */
  tell: boolean;
}

/**
 * One check of the session into the record. `steers`: Live steers, so the
 * message ("the app keeps steering") is true.
 */
export function commandStep(
  before: CommandDiag | null,
  check: CommandCheck,
  steers: boolean,
  nowMs: number
): CommandStep {
  const toldAt = before?.toldAt ?? null;
  const differs = differsOf(check.entries);
  // 0.7.1: on self-consumption no other order follows for hours or days: what
  // somebody chose there is told once, not every six hours.
  const still =
    check.calm === true &&
    before?.still === true &&
    before.at === new Date(check.atMs).toISOString() &&
    JSON.stringify(before.differs) === JSON.stringify(differs);
  // The look before this one was at the same command and found a difference
  // that counts too: a limit the battery adjusts makes every look differ.
  const againDiffers =
    before !== null &&
    before.at === new Date(check.atMs).toISOString() &&
    before.differs.some(d => !ONLY_SHOWN.has(d.what));
  const tell =
    steers &&
    check.twice &&
    againDiffers &&
    check.answered &&
    check.readAtMs !== null &&
    check.readAtMs - check.atMs >= SHOWN_BY_NAME_MS &&
    check.readAtMs >= (check.again?.sureMs ?? 0) &&
    differs.some(d => !ONLY_SHOWN.has(d.what)) &&
    !still &&
    !toldLately(toldAt, nowMs);
  const diag: CommandDiag = {
    at: new Date(check.atMs).toISOString(),
    answered: check.answered,
    asked: check.asked,
    readAt: iso(check.readAtMs),
    differs,
    missing: missingOf(check.entries),
    toldAt: tell ? iso(nowMs) : toldAt,
    ...(check.again === undefined
      ? {}
      : {
          again: { times: check.again.times, at: iso(check.again.atMs)! },
        }),
    ...(check.kept === true ? { kept: true as const } : {}),
    ...(still || (tell && check.calm === true) ? { still: true as const } : {}),
  };
  if (before === null) return { diag, store: true, tell };
  const same =
    JSON.stringify({ ...before, readAt: null }) ===
      JSON.stringify({ ...diag, readAt: null }) &&
    (before.readAt === null) === (diag.readAt === null);
  const fresh =
    before.readAt !== null &&
    diag.readAt !== null &&
    Date.parse(diag.readAt) - Date.parse(before.readAt) < SAME_CHECK_STORE_MS;
  return { diag, store: !same || (diag.readAt !== null && !fresh), tell };
}

/** What is stored, or null for anything that is not such a record. */
export function readCommandDiag(raw: unknown): CommandDiag | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return null;
  const r = raw as Partial<CommandDiag>;
  const time = (v: unknown): v is string =>
    typeof v === 'string' && Number.isFinite(Date.parse(v));
  if (!time(r.at)) return null;
  const again = r.again as { times?: unknown; at?: unknown } | null | undefined;
  return {
    at: r.at,
    answered: r.answered === true,
    asked: r.asked === true,
    readAt: time(r.readAt) ? r.readAt : null,
    differs: Array.isArray(r.differs) ? r.differs : [],
    missing: Array.isArray(r.missing) ? r.missing : [],
    toldAt: time(r.toldAt) ? r.toldAt : null,
    ...(typeof again?.times === 'number' && time(again.at)
      ? { again: { times: again.times, at: again.at } }
      : {}),
    ...(r.kept === true ? { kept: true as const } : {}),
    ...(r.still === true ? { still: true as const } : {}),
  };
}

/**
 * The check as one line for the measuring moment, in English with the raw
 * values: that text is meant for the maker. `time` writes a moment.
 */
export function checkLine(
  check: CommandCheck,
  time: (ms: number) => string
): string {
  if (check.readAtMs === null || check.entries === null) {
    return check.asked ? 'Read back: no answer' : 'Read back: not yet';
  }
  const values = (match: boolean): string =>
    check
      .entries!.filter(entry => entry.match === match)
      .map(entry =>
        match
          ? `${entry.register}=${entry.actual}`
          : `${entry.register}=${entry.actual} (asked ${entry.expected})`
      )
      .join('  ');
  const parts = [values(false), values(true)];
  const unread = check.entries
    .filter(entry => entry.match === null)
    .map(entry => entry.register);
  return (
    `Read back ${time(check.readAtMs)} by ${check.by === 'name' ? 'name' : 'register number'}: ` +
    (parts[0] === '' ? 'as asked' : `differs: ${parts[0]}`) +
    (parts[1] === '' ? '' : `; the same: ${parts[1]}`) +
    (unread.length === 0 ? '' : `; not in the answer: ${unread.join(', ')}`)
  );
}
