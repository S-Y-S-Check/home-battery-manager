/**
 * The database contract, independent of how it is stored. Two layers
 * implement it: SQLite through `node:sqlite` (layer 1) and plain
 * JSON-lines files (layer 3, always works). Layer 2, SQLite compiled to
 * WebAssembly, is left for later.
 *
 * Tables:
 *  - signal:  what is recorded (device + capability), with name and unit
 *  - minute:  one row per minute in which the recorder ran
 *  - raw:     per minute the value of each signal, written only when it
 *             changed and at least once per quarter (see recorder)
 *  - quarter, hour, day: summaries, kept forever
 *  - context: text values on change (modes, register changes, ...)
 *  - event:   app start, errors, fallbacks, settings changes
 *
 * Every timestamp is in epoch seconds. Nothing secret goes in: the
 * database may live in /userdata, which Homey serves over HTTP.
 */

import type { CutCounts, MergeCounts, MergeTarget, Span } from './merge';

export type SignalKind = 'gauge' | 'counter' | 'bool';

export interface SignalDef {
  // "<deviceId>/<capabilityId>", or "app/<name>" for the app's own values.
  key: string;
  deviceId: string;
  capability: string;
  deviceName: string;
  title: string;
  units: string | null;
  kind: SignalKind;
}

export interface SignalRow extends SignalDef {
  id: number;
  firstSeen: number;
  lastSeen: number;
}

export interface RawRow {
  signalId: number;
  ts: number;
  // Null: the value was unknown that minute (device unavailable, read
  // failed, signal deselected).
  value: number | null;
}

export interface MinuteRow {
  ts: number;
  ok: number;
  failed: number;
}

export type AggregateLevel = 'quarter' | 'hour' | 'day';

export interface Aggregate {
  signalId: number;
  // Start of the period: a quarter, an hour, or local midnight.
  ts: number;
  // Minutes with a known value.
  n: number;
  mean: number | null;
  min: number | null;
  max: number | null;
  first: number | null;
  last: number | null;
  // Counters only (kWh, m³): last value minus the value at the start of
  // the period, signed (a net meter can run backwards).
  delta: number | null;
  // Counters only: sum of the increases, minute by minute. Ignores a
  // counter that resets (daily counters) and, on a net meter, comes close
  // to the energy taken from the grid.
  rise: number | null;
}

/**
 * One block of Homey Insights history (0.2.4), kept apart from what
 * the app measured itself: Homey gives an average per block, also for
 * counters, so it is never mixed into raw or the summaries.
 */
export interface InsightsRow {
  signalId: number;
  // Start of the block, epoch seconds (Insights' own timestamp).
  ts: number;
  // Block length in seconds: 3600 (per hour) or 21600 (per 6 hours).
  res: number;
  value: number;
}

export interface ContextRow {
  ts: number;
  source: string;
  key: string;
  value: string | null;
}

export interface EventRow {
  ts: number;
  kind: string;
  text: string;
  data?: string | null;
}

export interface TableStats {
  rows: number | null;
  oldest: number | null;
  newest: number | null;
}

export interface StorageStats {
  bytes: number;
  // SQLite only: the part of `bytes` in the write-ahead log (-wal, -shm),
  // which SQLite folds back into the main file from time to time.
  walBytes?: number;
  tables: Record<string, TableStats>;
}

export type StorageKind = 'sqlite' | 'files';

export interface Storage {
  readonly layer: 1 | 2 | 3;
  readonly kind: StorageKind;
  // Where the data lives, for the Data page (file or directory name only).
  readonly location: string;

  /** Id of a signal, created on first use; name and unit kept current. */
  ensureSignal(def: SignalDef, nowS: number): number;
  listSignals(): SignalRow[];

  /**
   * Moves every row of signal `fromKey` to the signal `to.key`, for good,
   * and removes `fromKey` (see merge.ts for the rules). Without a target
   * signal the old one simply takes the new key. Null: `fromKey` unknown,
   * or it is already the target.
   *
   * 0.6.4: `cuts` are for a device that was replaced: those spans first leave
   * `fromKey` (`cutSignal`), and the signal recorded first keeps its id
   * (`keepsOldId`). Its text values are left to `moveContext`, which moves
   * those of the whole device at once. `metas` are written along. All of it
   * in one transaction where the layer has them.
   */
  mergeSignal(
    fromKey: string,
    to: MergeTarget,
    cuts?: readonly Span[],
    metas?: Readonly<Record<string, string>>
  ): MergeCounts | null;

  /**
   * 0.6.4: removes the rows of a signal from `fromS` up to `toS` (absent:
   * to the end): what a plug "measured" after it froze, or while the plug
   * that replaced it measured too. An hour or day that starts before `fromS`
   * stays as it was: the caller works it out again. `tables`: only of these.
   * Null: unknown signal.
   */
  cutSignal(
    key: string,
    fromS: number,
    toS?: number,
    tables?: ReadonlyArray<keyof CutCounts>
  ): CutCounts | null;

  /**
   * Text values of a device (context rows with source "device:<id>") to
   * another device, with capability renames applied. Equal ids only apply
   * the renames. Returns the number of rows changed.
   */
  moveContext(
    fromDeviceId: string,
    toDeviceId: string,
    renames: ReadonlyArray<readonly [string, string]>
  ): number;

  /** One recorder minute: the tick and the changed values, together. */
  writeMinute(minute: MinuteRow, rows: RawRow[]): void;
  readMinutes(fromS: number, toS: number): MinuteRow[];
  /** First recorded minute at or after `fromS`, or null. */
  firstMinuteFrom(fromS: number): number | null;
  /** Ordered by time, then signal; `limit` caps the rows read. */
  readRaw(fromS: number, toS: number, limit?: number): RawRow[];

  writeAggregates(level: AggregateLevel, rows: Aggregate[]): void;
  readAggregates(
    level: AggregateLevel,
    fromS: number,
    toS: number,
    limit?: number
  ): Aggregate[];

  /** Insights blocks; a block written twice keeps the last value. */
  writeInsights(rows: InsightsRow[]): void;
  /** Ordered by time, then signal and block length. */
  readInsights(fromS: number, toS: number, limit?: number): InsightsRow[];
  /**
   * Insights blocks of a few signals only (0.3.5): the learner and the
   * solar look back read these, never the whole table (memory).
   */
  readInsightsFor(
    signalIds: readonly number[],
    fromS: number,
    toS: number
  ): InsightsRow[];
  /** Signals that have at least one Insights block. */
  insightsSignalIds(): number[];

  /** Summaries of a few signals only, ordered by time then signal. */
  readAggregatesFor(
    level: AggregateLevel,
    signalIds: readonly number[],
    fromS: number,
    toS: number
  ): Aggregate[];

  writeContext(rows: ContextRow[]): void;
  readContext(fromS: number, toS: number): ContextRow[];
  /**
   * Context rows of the given sources (and key) only (0.3.5): the shadow
   * and the Data page read these, not every text value of every device.
   */
  readContextFor(
    sources: readonly string[],
    fromS: number,
    toS: number,
    key?: string
  ): ContextRow[];
  /**
   * 0.5.2: keeps only the newest `keep` rows of one source and key (by time,
   * then the order written) and removes the older ones, so a history kept
   * in the context table cannot grow without bound. Returns how many rows
   * of that source and key are left. Other rows are never touched.
   */
  trimContext(source: string, key: string, keep: number): number;
  writeEvent(event: EventRow): void;
  readEvents(fromS: number, toS: number): EventRow[];

  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;

  /** Drops raw values and minute ticks before `beforeS`. */
  pruneRaw(beforeS: number): { raw: number; minutes: number };

  stats(): StorageStats;
  close(): void;
}
