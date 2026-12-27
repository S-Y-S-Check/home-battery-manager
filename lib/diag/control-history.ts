import { createHash } from 'node:crypto';
import type { ContextRow } from '../db/types';
import type { ControlSettingsRead, ShownValue } from './control-settings';
import { sunpuraStyle } from './control-foreign';
import type { ControlWatchTiming } from './control-watch';

/**
 * 0.5.2: WHAT the app keeps of the battery's schedules (its own control
 * settings, read by control-watch-runner.ts). Pure: no Homey, no I/O.
 *
 * Two places, each for its own reader:
 *  - the database (context table, source `battery:<key>`, key HISTORY_KEY):
 *    one row per CHANGE, with every field as the battery gave it (masked by
 *    the privacy filter of control-settings.ts), its PeriodValidTimestamp
 *    and the answer time; at most MAX_DB_ROWS per battery. The context
 *    export on tab Systeem carries them.
 *  - the app settings (diag-store.ts, one small record per battery): when
 *    it was last read and how fast, the reads in a row without an answer,
 *    and the last PAGE_CHANGES changes in short form for tab Systeem (the
 *    page never reads the database for this). A read that changes nothing
 *    only updates the times there: no database row.
 *
 * The periods are kept raw, never converted: the page lists every period
 * whose first value is not 0 (off), and puts each in plain words by the
 * rules of control-periods.ts beside the raw value, or says it cannot read
 * it.
 */

export const HISTORY_KEY = 'controlList';
export const MAX_DB_ROWS = 400;
// Trimmed back to this once over MAX_DB_ROWS, so the trim (which reads the
// context files on the file layer) runs once per 20 changes, not each time.
export const TRIM_TO_ROWS = 380;
export const PAGE_CHANGES = 60;
const MAX_CHANGED_NAMES = 8;
const MAX_NAME = 40;
const MAX_VALUE = 120;
const MAX_ACTIVE = 16;
const SIG_LENGTH = 16;

const PERIOD = /^PowerControlPeriod(\d{1,2})$/;
const VALID_FIELD = 'PeriodValidTimestamp';

export type ControlWatchStatus = 'ok' | 'empty' | 'no_answer';

/** One change, as tab Systeem lists it (newest first). */
export interface ControlChange {
  // When it was read (ISO).
  at: string;
  sig: string;
  validUntil: string | null;
  // The PowerControlPeriodN not switched off (first value not 0), raw.
  active: Array<[string, string]>;
  // Field names that differ from the change before; empty for the first.
  changed: string[];
  // Changed names beyond those listed.
  more: number;
  first: boolean;
  ms: number | null;
}

/** Per battery, in the app settings (diag-store.ts). */
export interface ControlWatchRecord {
  v: 1;
  lastAttemptAt: string | null;
  lastStatus: ControlWatchStatus | null;
  // How long the last read took, answered or not (ms).
  lastWaitMs: number | null;
  // The last read with an answer, and its answer time.
  lastAnswerAt: string | null;
  lastAnswerMs: number | null;
  noAnswerStreak: number;
  // When the next read is planned (for the page while it waits 6 h).
  nextAt: string | null;
  // The settings of the newest change, masked: what the next read is
  // compared with, for the names that changed.
  lastFields: Record<string, ShownValue> | null;
  // The settings last written to the database (their signature), and how
  // many rows this battery has there; null = not counted yet.
  dbSig: string | null;
  dbRows: number | null;
  changes: ControlChange[];
  // 0.6.1: the newest change that looks like a Sunpura schedule
  // (sunpuraStyle), kept apart so the app's own commands and the limit of
  // PAGE_CHANGES never push it out; null when none was seen.
  lastSunpura: ControlChange | null;
}

export function emptyControlWatch(): ControlWatchRecord {
  return {
    v: 1,
    lastAttemptAt: null,
    lastStatus: null,
    lastWaitMs: null,
    lastAnswerAt: null,
    lastAnswerMs: null,
    noAnswerStreak: 0,
    nextAt: null,
    lastFields: null,
    dbSig: null,
    dbRows: null,
    changes: [],
    lastSunpura: null,
  };
}

export function historySource(key: string): string {
  return `battery:${key}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isoOrNull(value: unknown): string | null {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
    ? value
    : null;
}

function countOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

function text(value: unknown, max: number): string {
  const s = String(value);
  return s.length > max ? s.slice(0, max) : s;
}

function shownValues(value: unknown): Record<string, ShownValue> | null {
  if (!isRecord(value)) return null;
  const out: Record<string, ShownValue> = {};
  for (const [key, v] of Object.entries(value).slice(0, 60)) {
    if (
      v === null ||
      typeof v === 'string' ||
      typeof v === 'boolean' ||
      (typeof v === 'number' && Number.isFinite(v))
    ) {
      out[text(key, MAX_NAME)] = typeof v === 'string' ? text(v, MAX_VALUE) : v;
    }
  }
  return out;
}

function readChange(raw: unknown): ControlChange | null {
  if (!isRecord(raw)) return null;
  const at = isoOrNull(raw.at);
  if (at === null || typeof raw.sig !== 'string') return null;
  const active = Array.isArray(raw.active)
    ? raw.active
        .filter(
          (p): p is [unknown, unknown] => Array.isArray(p) && p.length === 2
        )
        .slice(0, MAX_ACTIVE)
        .map(([n, v]): [string, string] => [
          text(n, MAX_NAME),
          text(v, MAX_VALUE),
        ])
    : [];
  const changed = Array.isArray(raw.changed)
    ? raw.changed.slice(0, MAX_CHANGED_NAMES).map(n => text(n, MAX_NAME))
    : [];
  return {
    at,
    sig: text(raw.sig, SIG_LENGTH),
    validUntil:
      raw.validUntil === null || raw.validUntil === undefined
        ? null
        : text(raw.validUntil, MAX_VALUE),
    active,
    changed,
    more: countOrNull(raw.more) ?? 0,
    first: raw.first === true,
    ms: countOrNull(raw.ms),
  };
}

/**
 * The record as stored, or an empty one: an install from before 0.5.2 has
 * none, and a broken value must not stop the watch.
 */
export function readControlWatch(raw: unknown): ControlWatchRecord {
  const out = emptyControlWatch();
  if (!isRecord(raw)) return out;
  const status = raw.lastStatus;
  const changes = Array.isArray(raw.changes)
    ? raw.changes
        .map(readChange)
        .filter((c): c is ControlChange => c !== null)
        .slice(0, PAGE_CHANGES)
    : [];
  return {
    v: 1,
    lastAttemptAt: isoOrNull(raw.lastAttemptAt),
    lastStatus:
      status === 'ok' || status === 'empty' || status === 'no_answer'
        ? status
        : null,
    lastWaitMs: countOrNull(raw.lastWaitMs),
    lastAnswerAt: isoOrNull(raw.lastAnswerAt),
    lastAnswerMs: countOrNull(raw.lastAnswerMs),
    noAnswerStreak: countOrNull(raw.noAnswerStreak) ?? 0,
    nextAt: isoOrNull(raw.nextAt),
    lastFields: shownValues(raw.lastFields),
    dbSig: typeof raw.dbSig === 'string' ? text(raw.dbSig, SIG_LENGTH) : null,
    dbRows: countOrNull(raw.dbRows),
    changes,
    // A record from before 0.6.1 has none: the newest such change in its
    // list, if any.
    lastSunpura:
      readChange(raw.lastSunpura) ??
      changes.find(c => sunpuraStyle(c.active)) ??
      null,
  };
}

/** What the timing rules (control-watch.ts) need of the record. */
export function timingOf(record: ControlWatchRecord): ControlWatchTiming {
  const last =
    record.lastAttemptAt === null ? NaN : Date.parse(record.lastAttemptAt);
  return {
    lastAttemptMs: Number.isFinite(last) ? last : null,
    noAnswerStreak: record.noAnswerStreak,
  };
}

/**
 * A short fingerprint of a set of settings, the same whatever the order of
 * the fields: a battery that sends the same fields in another order has
 * not changed anything.
 */
export function controlSignature(fields: Record<string, ShownValue>): string {
  const sorted = Object.keys(fields)
    .sort()
    .map(key => [key, fields[key] ?? null]);
  return createHash('sha256')
    .update(JSON.stringify(sorted))
    .digest('hex')
    .slice(0, SIG_LENGTH);
}

/**
 * The periods not switched off, in period order, raw: every
 * PowerControlPeriodN except those whose first value (on/off in the maker's
 * document) is 0. A value that is no period (garbage, another first value,
 * empty or null) stays listed, so the page says it cannot read it instead
 * of "no periods". null is kept as "".
 */
export function activePeriods(
  fields: Record<string, ShownValue>
): Array<[string, string]> {
  const out: Array<[number, string, string]> = [];
  for (const [name, value] of Object.entries(fields)) {
    const m = PERIOD.exec(name);
    if (m === null) continue;
    const raw = value === null ? '' : String(value);
    if (
      (typeof value === 'string' || typeof value === 'number') &&
      raw.split(',')[0]?.trim() === '0'
    ) {
      continue;
    }
    out.push([Number(m[1]), name, text(raw, MAX_VALUE)]);
  }
  return out
    .sort((a, b) => a[0] - b[0])
    .slice(0, MAX_ACTIVE)
    .map(([, name, value]) => [name, value]);
}

/** Names whose value differs, in the order of `next`, then removed ones. */
export function changedNames(
  previous: Record<string, ShownValue>,
  next: Record<string, ShownValue>
): string[] {
  const names: string[] = [];
  for (const [name, value] of Object.entries(next)) {
    if (!(name in previous) || previous[name] !== value) names.push(name);
  }
  for (const name of Object.keys(previous)) {
    if (!(name in next)) names.push(name);
  }
  return names;
}

export interface ReadTiming {
  // When the read was sent, and how long it took until an answer or the
  // time-out (waiting behind a poll in flight included).
  startMs: number;
  waitMs: number;
}

export interface AppliedRead {
  record: ControlWatchRecord;
  // A new entry for the page; null when nothing changed or no answer.
  change: ControlChange | null;
  // The row the database still lacks; null when it has these settings.
  row: ContextRow | null;
  sig: string | null;
}

function statusOf(read: ControlSettingsRead): ControlWatchStatus {
  if (read.status === 'no_answer') return 'no_answer';
  return read.status === 'ok' && Object.keys(read.fields).length > 0
    ? 'ok'
    : 'empty';
}

/**
 * One read into the record: the times, the reads without an answer, and,
 * when the settings differ from the newest change, a new page entry. The
 * database row is returned apart: the caller writes it and then calls
 * afterRowStored. `read` comes from controlSettingsFrom, so it is masked.
 */
export function applyControlRead(
  previous: ControlWatchRecord,
  read: ControlSettingsRead,
  key: string,
  timing: ReadTiming
): AppliedRead {
  const at = new Date(timing.startMs).toISOString();
  const waitMs = Math.max(0, Math.round(timing.waitMs));
  const status = statusOf(read);
  const record: ControlWatchRecord = {
    ...previous,
    lastAttemptAt: at,
    lastStatus: status,
    lastWaitMs: waitMs,
    noAnswerStreak: status === 'no_answer' ? previous.noAnswerStreak + 1 : 0,
  };
  if (status === 'no_answer') {
    return { record, change: null, row: null, sig: null };
  }
  record.lastAnswerAt = at;
  record.lastAnswerMs = waitMs;
  if (status === 'empty') {
    return { record, change: null, row: null, sig: null };
  }

  const fields = read.fields;
  const sig = controlSignature(fields);
  const rawValid = fields[VALID_FIELD];
  const validUntil =
    rawValid === null || rawValid === undefined
      ? null
      : text(rawValid, MAX_VALUE);
  let change: ControlChange | null = null;
  if (previous.changes[0]?.sig !== sig) {
    const names =
      previous.lastFields === null
        ? []
        : changedNames(previous.lastFields, fields);
    change = {
      at,
      sig,
      validUntil,
      active: activePeriods(fields),
      changed: names.slice(0, MAX_CHANGED_NAMES),
      more: Math.max(0, names.length - MAX_CHANGED_NAMES),
      first: previous.lastFields === null,
      ms: waitMs,
    };
    record.changes = [change, ...previous.changes].slice(0, PAGE_CHANGES);
    record.lastFields = { ...fields };
    if (sunpuraStyle(change.active)) record.lastSunpura = change;
  }
  const row: ContextRow | null =
    previous.dbSig === sig
      ? null
      : {
          ts: Math.floor(timing.startMs / 1000),
          source: historySource(key),
          key: HISTORY_KEY,
          value: JSON.stringify({ validUntil, ms: waitMs, fields }),
        };
  return { record, change, row, sig };
}

/**
 * How far to trim this battery's rows after one more was written, or null
 * for no trim. Not counted yet (the first row of 0.5.2): a trim to
 * MAX_DB_ROWS, which removes nothing below it and gives the count.
 */
export function trimTarget(rows: number | null): number | null {
  if (rows === null) return MAX_DB_ROWS;
  return rows > MAX_DB_ROWS ? TRIM_TO_ROWS : null;
}

/** The record once the row of `sig` is in the database. */
export function afterRowStored(
  record: ControlWatchRecord,
  sig: string,
  rows: number | null
): ControlWatchRecord {
  return { ...record, dbSig: sig, dbRows: rows };
}
