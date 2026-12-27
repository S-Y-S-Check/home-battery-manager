import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  combineAggregates,
  firstRowS,
  keepsOldId,
  nextSignalId,
  preferKnown,
  SIGNAL_TOP_META,
  type CutCounts,
  type MergeCounts,
  type MergeTarget,
  type Span,
} from './merge';
import { HOUR_S } from './time';
import type {
  Aggregate,
  AggregateLevel,
  ContextRow,
  EventRow,
  InsightsRow,
  MinuteRow,
  RawRow,
  SignalDef,
  SignalRow,
  Storage,
  StorageStats,
  TableStats,
} from './types';

/**
 * Layer 3: plain files, one JSON array per line ("JSON lines"), split per
 * hour, day, month or year. Works wherever a directory can be written,
 * which is why it is the last fallback. Slower to query than SQLite
 * and without row counts, but the recorder only ever reads small ranges.
 *
 * A line is appended, never rewritten; when the same row is written twice
 * (a summary recomputed) the last line wins on reading. A half-written
 * line after a crash is skipped.
 */

type Partition = 'hour' | 'day' | 'month' | 'year';

/**
 * 0.6.4 (meta): "<id that stays>><id that goes>" of the last replaced device
 * whose rows were cut. Plain files have no way back, so a move that stopped
 * halfway is done again; cutting a second time would take the rows of the new
 * device that had moved already.
 */
const CUT_DONE_META = 'merge_cut_done';

interface TableSpec {
  dir: string;
  partition: Partition;
}

const TABLES: Record<string, TableSpec> = {
  minute: { dir: 'minute', partition: 'day' },
  raw: { dir: 'raw', partition: 'hour' },
  quarter: { dir: 'quarter', partition: 'day' },
  hour: { dir: 'hour', partition: 'month' },
  day: { dir: 'day', partition: 'year' },
  context: { dir: 'context', partition: 'month' },
  event: { dir: 'event', partition: 'month' },
  insights: { dir: 'insights', partition: 'month' },
};

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function partitionName(epochS: number, partition: Partition): string {
  const d = new Date(epochS * 1000);
  const y = d.getUTCFullYear();
  const m = pad(d.getUTCMonth() + 1);
  const day = pad(d.getUTCDate());
  switch (partition) {
    case 'hour':
      return `${y}-${m}-${day}-${pad(d.getUTCHours())}`;
    case 'day':
      return `${y}-${m}-${day}`;
    case 'month':
      return `${y}-${m}`;
    case 'year':
      return String(y);
  }
}

/** Start and end (exclusive) of the partition a name stands for. */
function partitionRange(
  name: string,
  partition: Partition
): [number, number] | null {
  const parts = name.split('-').map(Number);
  if (parts.some(p => !Number.isFinite(p))) return null;
  const [y = 1970, m = 1, d = 1, h = 0] = parts;
  switch (partition) {
    case 'hour': {
      const start = Date.UTC(y, m - 1, d, h) / 1000;
      return [start, start + HOUR_S];
    }
    case 'day':
      return [Date.UTC(y, m - 1, d) / 1000, Date.UTC(y, m - 1, d + 1) / 1000];
    case 'month':
      return [Date.UTC(y, m - 1, 1) / 1000, Date.UTC(y, m, 1) / 1000];
    case 'year':
      return [Date.UTC(y, 0, 1) / 1000, Date.UTC(y + 1, 0, 1) / 1000];
  }
}

function asNum(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readLines(file: string): unknown[][] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out: unknown[][] = [];
  for (const line of text.split('\n')) {
    if (line.length === 0) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (Array.isArray(parsed)) out.push(parsed);
    } catch {
      // A line cut short by a crash or power loss.
    }
  }
  return out;
}

function capped<T>(rows: T[], limit: number): T[] {
  return limit >= 0 && rows.length > limit ? rows.slice(0, limit) : rows;
}

function sizeOf(target: string): number {
  let total = 0;
  let entries: string[];
  try {
    const stat = statSync(target);
    if (!stat.isDirectory()) return stat.size;
    entries = readdirSync(target);
  } catch {
    return 0;
  }
  for (const entry of entries) total += sizeOf(path.join(target, entry));
  return total;
}

export class FileStorage implements Storage {
  readonly layer = 3 as const;
  readonly kind = 'files' as const;
  readonly location: string;

  private readonly dir: string;
  private readonly signals = new Map<string, SignalRow>();
  private meta: Record<string, string> = {};

  constructor(dir: string) {
    this.dir = dir;
    this.location = path.basename(dir);
    mkdirSync(dir, { recursive: true });
    for (const spec of Object.values(TABLES)) {
      mkdirSync(path.join(dir, spec.dir), { recursive: true });
    }
    this.meta = this.readJson<Record<string, string>>('meta.json', {});
    for (const signal of this.readJson<SignalRow[]>('signals.json', [])) {
      if (signal && typeof signal.key === 'string') {
        this.signals.set(signal.key, signal);
      }
    }
    // Proves the directory takes a write before the recorder relies on it.
    this.setMeta('opened', new Date().toISOString());
  }

  private readJson<T>(name: string, fallback: T): T {
    try {
      return JSON.parse(readFileSync(path.join(this.dir, name), 'utf8')) as T;
    } catch {
      return fallback;
    }
  }

  // Write to a temporary file and rename it over the old one, so a crash
  // leaves either the old or the new version, never half of one.
  private writeJson(name: string, value: unknown): void {
    const target = path.join(this.dir, name);
    const temp = `${target}.tmp`;
    writeFileSync(temp, JSON.stringify(value), 'utf8');
    renameSync(temp, target);
  }

  private file(table: string, epochS: number): string {
    const spec = TABLES[table];
    if (!spec) throw new Error(`unknown table ${table}`);
    return path.join(
      this.dir,
      spec.dir,
      `${partitionName(epochS, spec.partition)}.jsonl`
    );
  }

  private append(table: string, rows: { ts: number; line: unknown[] }[]): void {
    const byFile = new Map<string, string[]>();
    for (const row of rows) {
      const file = this.file(table, row.ts);
      const list = byFile.get(file) ?? [];
      list.push(JSON.stringify(row.line));
      byFile.set(file, list);
    }
    for (const [file, lines] of byFile) {
      appendFileSync(file, `${lines.join('\n')}\n`, 'utf8');
    }
  }

  /** Partition files that overlap [fromS, toS), oldest first. */
  private files(table: string, fromS: number, toS: number): string[] {
    const spec = TABLES[table];
    if (!spec) return [];
    let names: string[];
    try {
      names = readdirSync(path.join(this.dir, spec.dir));
    } catch {
      return [];
    }
    return names
      .filter(name => name.endsWith('.jsonl'))
      .map(name => name.slice(0, -'.jsonl'.length))
      .filter(name => {
        const range = partitionRange(name, spec.partition);
        return range !== null && range[1] > fromS && range[0] < toS;
      })
      .sort()
      .map(name => path.join(this.dir, spec.dir, `${name}.jsonl`));
  }

  /**
   * Lines in [fromS, toS). With a limit, stops after the partition file in
   * which the limit was reached (files are in time order; a duplicate line
   * is always in the same file as the line it replaces).
   */
  private read(
    table: string,
    fromS: number,
    toS: number,
    limit = -1
  ): unknown[][] {
    const out: unknown[][] = [];
    for (const file of this.files(table, fromS, toS)) {
      for (const line of readLines(file)) {
        const ts = asNum(line[0]);
        if (ts !== null && ts >= fromS && ts < toS) out.push(line);
      }
      if (limit >= 0 && out.length >= limit) break;
    }
    return out;
  }

  ensureSignal(def: SignalDef, nowS: number): number {
    const known = this.signals.get(def.key);
    if (known) {
      const changed =
        known.deviceName !== def.deviceName ||
        known.title !== def.title ||
        known.units !== def.units ||
        known.kind !== def.kind;
      if (changed || nowS - known.lastSeen >= 3600) {
        this.signals.set(def.key, { ...known, ...def, lastSeen: nowS });
        this.writeJson('signals.json', [...this.signals.values()]);
      }
      return known.id;
    }
    // 0.6.4: never the id of a signal that was merged away.
    const id = nextSignalId(
      [...this.signals.values()].map(s => s.id),
      this.getMeta(SIGNAL_TOP_META)
    );
    this.signals.set(def.key, { ...def, id, firstSeen: nowS, lastSeen: nowS });
    this.writeJson('signals.json', [...this.signals.values()]);
    return id;
  }

  listSignals(): SignalRow[] {
    return [...this.signals.values()].sort((a, b) => a.id - b.id);
  }

  // Replaces a partition file as a whole, through a temporary file, so a
  // crash leaves either the old or the new version.
  private rewrite(file: string, lines: unknown[][]): void {
    const temp = `${file}.tmp`;
    writeFileSync(
      temp,
      lines.length === 0
        ? ''
        : `${lines.map(l => JSON.stringify(l)).join('\n')}\n`,
      'utf8'
    );
    renameSync(temp, file);
  }

  /**
   * Rows of one table per "<ts>:<signalId>", the last line winning as on
   * reading, so a rewrite keeps exactly what a read would have returned.
   */
  private static keyed(lines: unknown[][]): Map<string, unknown[]> {
    const rows = new Map<string, unknown[]>();
    for (const line of lines) {
      const ts = asNum(line[0]);
      const id = asNum(line[1]);
      if (ts === null || id === null) continue;
      rows.delete(`${ts}:${id}`);
      rows.set(`${ts}:${id}`, line);
    }
    return rows;
  }

  private static toAggregate(line: unknown[]): Aggregate {
    return {
      ts: asNum(line[0]) as number,
      signalId: asNum(line[1]) as number,
      n: asNum(line[2]) ?? 0,
      mean: asNum(line[3]),
      min: asNum(line[4]),
      max: asNum(line[5]),
      first: asNum(line[6]),
      last: asNum(line[7]),
      delta: asNum(line[8]),
      rise: asNum(line[9]),
    };
  }

  moveContext(
    fromDeviceId: string,
    toDeviceId: string,
    renames: ReadonlyArray<readonly [string, string]>
  ): number {
    const fromSource = `device:${fromDeviceId}`;
    const toSource = `device:${toDeviceId}`;
    const renamed = new Map(renames);
    let changed = 0;
    for (const file of this.files('context', 0, Number.MAX_SAFE_INTEGER)) {
      const lines = readLines(file);
      let touched = false;
      for (const line of lines) {
        if (line[1] !== fromSource) continue;
        const newKey = renamed.get(String(line[2] ?? ''));
        if (fromSource === toSource && newKey === undefined) continue;
        line[1] = toSource;
        if (newKey !== undefined) line[2] = newKey;
        touched = true;
        changed += 1;
      }
      if (touched) this.rewrite(file, lines);
    }
    return changed;
  }

  // Per table only the files in the span are read, and only those that hold
  // a row to drop are written again.
  cutSignal(
    key: string,
    fromS: number,
    toS: number = Number.MAX_SAFE_INTEGER,
    tables?: ReadonlyArray<keyof CutCounts>
  ): CutCounts | null {
    const signal = this.signals.get(key);
    if (!signal) return null;
    const drop = (table: keyof CutCounts): number => {
      if (tables !== undefined && !tables.includes(table)) return 0;
      let n = 0;
      for (const file of this.files(table, fromS, toS)) {
        const lines = readLines(file);
        const kept = lines.filter(line => {
          const ts = asNum(line[0]);
          return !(
            asNum(line[1]) === signal.id &&
            ts !== null &&
            ts >= fromS &&
            ts < toS
          );
        });
        if (kept.length === lines.length) continue;
        n += lines.length - kept.length;
        this.rewrite(file, kept);
      }
      return n;
    };
    return {
      raw: drop('raw'),
      quarter: drop('quarter'),
      hour: drop('hour'),
      day: drop('day'),
      insights: drop('insights'),
    };
  }

  mergeSignal(
    fromKey: string,
    to: MergeTarget,
    cuts: readonly Span[] = [],
    metas: Readonly<Record<string, string>> = {}
  ): MergeCounts | null {
    const from = this.signals.get(fromKey);
    if (!from || fromKey === to.key) return null;
    const target = this.signals.get(to.key) ?? null;
    // 0.6.4: a device that was replaced: the signal recorded first keeps its
    // id. Then only the files since the other one was first seen are read:
    // reading all of them for each value took a minute and a half (60 days).
    const replaced = cuts.length > 0;
    const keep =
      target === null || (replaced && keepsOldId(from, target)) ? from : target;
    const goes = target === null ? null : keep === from ? target : from;
    const counts: MergeCounts = {
      mode: target ? 'merged' : 'renamed',
      raw: replaced ? null : 0,
      quarter: replaced ? null : 0,
      hour: replaced ? null : 0,
      day: replaced ? null : 0,
      context: 0,
      insights: replaced ? null : 0,
      overlaps: 0,
    };
    const everything = Number.MAX_SAFE_INTEGER;
    // First, so that a stop right after the move does not lose them.
    for (const [key, value] of Object.entries(metas)) this.setMeta(key, value);

    const busy = `${keep.id}>${goes?.id ?? ''}`;
    if (this.getMeta(CUT_DONE_META) !== busy) {
      for (const [fromS, toS] of cuts) this.cutSignal(fromKey, fromS, toS);
      if (replaced && goes !== null) this.setMeta(CUT_DONE_META, busy);
    }

    if (!replaced) {
      const fromSource = `device:${from.deviceId}`;
      for (const file of this.files('context', 0, everything)) {
        const lines = readLines(file);
        let changed = false;
        for (const line of lines) {
          if (line[1] === fromSource && line[2] === from.capability) {
            line[1] = `device:${to.deviceId}`;
            line[2] = to.capability;
            changed = true;
            counts.context += 1;
          }
        }
        if (changed) this.rewrite(file, lines);
      }
    }
    // Without a target signal the rows keep their id: nothing to write.
    if (goes !== null && target !== null) {
      this.moveRows(from, target, keep, goes, counts);
    } else if (!replaced) {
      for (const table of [
        'raw',
        'quarter',
        'hour',
        'day',
        'insights',
      ] as const) {
        counts[table] = this.countRows(table, from.id);
      }
    }

    // 0.6.4: its id is never given to another signal. Before the list of
    // signals: a stop in between must not free the id.
    if (goes !== null && goes.id > Number(this.getMeta(SIGNAL_TOP_META) ?? 0)) {
      this.setMeta(SIGNAL_TOP_META, String(goes.id));
    }
    this.signals.delete(fromKey);
    this.signals.set(to.key, {
      ...(target ?? { ...from, deviceName: to.deviceName }),
      id: keep.id,
      key: to.key,
      deviceId: to.deviceId,
      capability: to.capability,
      firstSeen: Math.min(from.firstSeen, target?.firstSeen ?? from.firstSeen),
      lastSeen: Math.max(from.lastSeen, target?.lastSeen ?? from.lastSeen),
    });
    this.writeJson('signals.json', [...this.signals.values()]);
    return counts;
  }

  /** Rows of one signal, a row written twice counted once. */
  private countRows(table: keyof CutCounts, id: number): number {
    let n = 0;
    for (const file of this.files(table, 0, Number.MAX_SAFE_INTEGER)) {
      const lines = readLines(file);
      const rows =
        table === 'insights'
          ? FileStorage.keyedBlocks(lines)
          : FileStorage.keyed(lines);
      for (const line of rows.values()) if (asNum(line[1]) === id) n += 1;
    }
    return n;
  }

  /** As `keyed`, for Insights blocks: keyed per block length as well. */
  private static keyedBlocks(lines: unknown[][]): Map<string, unknown[]> {
    const rows = new Map<string, unknown[]>();
    for (const line of lines) {
      const key = `${asNum(line[0])}:${asNum(line[1])}:${asNum(line[2])}`;
      rows.delete(key);
      rows.set(key, line);
    }
    return rows;
  }

  /**
   * The rows of `goes` to `keep`; of a replaced device in the files since
   * `goes` was first seen. A file is written once and whole; one that was done before a stop has no rows of
   * `goes` any more and is left alone.
   */
  private moveRows(
    from: SignalRow,
    target: SignalRow,
    keep: SignalRow,
    goes: SignalRow,
    counts: MergeCounts
  ): void {
    const replaced = counts.raw === null;
    const everything = Number.MAX_SAFE_INTEGER;
    const fromIsOlder = from.firstSeen <= target.firstSeen;
    const moved = { raw: 0, quarter: 0, hour: 0, day: 0, insights: 0 };
    for (const table of ['raw', 'quarter', 'hour', 'day'] as const) {
      const sinceS = replaced ? firstRowS(goes, table) : 0;
      for (const file of this.files(table, sinceS, everything)) {
        const rows = FileStorage.keyed(readLines(file));
        let changed = false;
        for (const [key, line] of [...rows]) {
          if (asNum(line[1]) !== goes.id) continue;
          changed = true;
          rows.delete(key);
          const ts = asNum(line[0]) as number;
          const keepKey = `${ts}:${keep.id}`;
          const other = rows.get(keepKey);
          if (other === undefined) {
            rows.set(keepKey, [ts, keep.id, ...line.slice(2)]);
            moved[table] += 1;
            continue;
          }
          counts.overlaps += 1;
          const [old, next] = goes === from ? [line, other] : [other, line];
          if (table === 'raw') {
            other[2] = preferKnown(asNum(next[2]), asNum(old[2]));
            continue;
          }
          const oldAggregate = FileStorage.toAggregate(old);
          const nextAggregate = FileStorage.toAggregate(next);
          const a = fromIsOlder
            ? combineAggregates(oldAggregate, nextAggregate, keep.id)
            : combineAggregates(nextAggregate, oldAggregate, keep.id);
          rows.set(keepKey, [
            a.ts,
            a.signalId,
            a.n,
            a.mean,
            a.min,
            a.max,
            a.first,
            a.last,
            a.delta,
            a.rise,
          ]);
        }
        if (changed) this.rewrite(file, [...rows.values()]);
      }
    }

    // Insights blocks go back to long before a signal was recorded.
    for (const file of this.files('insights', 0, everything)) {
      const rows = FileStorage.keyedBlocks(readLines(file));
      let changed = false;
      for (const [key, line] of [...rows]) {
        if (asNum(line[1]) !== goes.id) continue;
        changed = true;
        rows.delete(key);
        const keepKey = `${asNum(line[0])}:${keep.id}:${asNum(line[2])}`;
        if (rows.has(keepKey)) {
          counts.overlaps += 1;
          // Both have it: the target's stays. 0.6.4: of a device that was
          // replaced the old one's.
          if ((replaced ? from : target) === keep) continue;
        }
        rows.set(keepKey, [line[0], keep.id, line[2], line[3]]);
        moved.insights += 1;
      }
      if (changed) this.rewrite(file, [...rows.values()]);
    }
    if (!replaced) Object.assign(counts, moved);
  }

  writeMinute(minute: MinuteRow, rows: RawRow[]): void {
    // Raw values first: a minute tick without its values would read as
    // "nothing changed" and carry the old values forward.
    this.append(
      'raw',
      rows.map(r => ({ ts: r.ts, line: [r.ts, r.signalId, r.value] }))
    );
    this.append('minute', [
      { ts: minute.ts, line: [minute.ts, minute.ok, minute.failed] },
    ]);
  }

  readMinutes(fromS: number, toS: number): MinuteRow[] {
    const byTs = new Map<number, MinuteRow>();
    for (const line of this.read('minute', fromS, toS)) {
      const ts = asNum(line[0]) as number;
      byTs.set(ts, {
        ts,
        ok: asNum(line[1]) ?? 0,
        failed: asNum(line[2]) ?? 0,
      });
    }
    return [...byTs.values()].sort((a, b) => a.ts - b.ts);
  }

  firstMinuteFrom(fromS: number): number | null {
    for (const file of this.files('minute', fromS, Number.MAX_SAFE_INTEGER)) {
      let first: number | null = null;
      for (const line of readLines(file)) {
        const ts = asNum(line[0]);
        if (ts !== null && ts >= fromS && (first === null || ts < first)) {
          first = ts;
        }
      }
      if (first !== null) return first;
    }
    return null;
  }

  readRaw(fromS: number, toS: number, limit = -1): RawRow[] {
    const byKey = new Map<string, RawRow>();
    for (const line of this.read('raw', fromS, toS, limit)) {
      const ts = asNum(line[0]) as number;
      const signalId = asNum(line[1]);
      if (signalId === null) continue;
      byKey.set(`${ts}:${signalId}`, { ts, signalId, value: asNum(line[2]) });
    }
    return capped(
      [...byKey.values()].sort(
        (a, b) => a.ts - b.ts || a.signalId - b.signalId
      ),
      limit
    );
  }

  writeAggregates(level: AggregateLevel, rows: Aggregate[]): void {
    this.append(
      level,
      rows.map(a => ({
        ts: a.ts,
        line: [
          a.ts,
          a.signalId,
          a.n,
          a.mean,
          a.min,
          a.max,
          a.first,
          a.last,
          a.delta,
          a.rise,
        ],
      }))
    );
  }

  readAggregates(
    level: AggregateLevel,
    fromS: number,
    toS: number,
    limit = -1
  ): Aggregate[] {
    const byKey = new Map<string, Aggregate>();
    for (const line of this.read(level, fromS, toS, limit)) {
      const ts = asNum(line[0]) as number;
      const signalId = asNum(line[1]);
      if (signalId === null) continue;
      byKey.set(`${ts}:${signalId}`, {
        ts,
        signalId,
        n: asNum(line[2]) ?? 0,
        mean: asNum(line[3]),
        min: asNum(line[4]),
        max: asNum(line[5]),
        first: asNum(line[6]),
        last: asNum(line[7]),
        delta: asNum(line[8]),
        rise: asNum(line[9]),
      });
    }
    return capped(
      [...byKey.values()].sort(
        (a, b) => a.ts - b.ts || a.signalId - b.signalId
      ),
      limit
    );
  }

  writeInsights(rows: InsightsRow[]): void {
    this.append(
      'insights',
      rows.map(r => ({ ts: r.ts, line: [r.ts, r.signalId, r.res, r.value] }))
    );
  }

  readInsights(fromS: number, toS: number, limit = -1): InsightsRow[] {
    const byKey = new Map<string, InsightsRow>();
    for (const line of this.read('insights', fromS, toS, limit)) {
      const ts = asNum(line[0]) as number;
      const signalId = asNum(line[1]);
      const res = asNum(line[2]);
      const value = asNum(line[3]);
      if (signalId === null || res === null || value === null) continue;
      byKey.set(`${ts}:${signalId}:${res}`, { ts, signalId, res, value });
    }
    return capped(
      [...byKey.values()].sort(
        (a, b) => a.ts - b.ts || a.signalId - b.signalId || a.res - b.res
      ),
      limit
    );
  }

  readInsightsFor(
    signalIds: readonly number[],
    fromS: number,
    toS: number
  ): InsightsRow[] {
    const ids = new Set(signalIds);
    return this.readInsights(fromS, toS).filter(r => ids.has(r.signalId));
  }

  readAggregatesFor(
    level: AggregateLevel,
    signalIds: readonly number[],
    fromS: number,
    toS: number
  ): Aggregate[] {
    const ids = new Set(signalIds);
    return this.readAggregates(level, fromS, toS).filter(a =>
      ids.has(a.signalId)
    );
  }

  insightsSignalIds(): number[] {
    const ids = new Set<number>();
    for (const file of this.files('insights', 0, Number.MAX_SAFE_INTEGER)) {
      for (const line of readLines(file)) {
        const id = asNum(line[1]);
        if (id !== null) ids.add(id);
      }
    }
    return [...ids];
  }

  writeContext(rows: ContextRow[]): void {
    this.append(
      'context',
      rows.map(r => ({ ts: r.ts, line: [r.ts, r.source, r.key, r.value] }))
    );
  }

  readContext(fromS: number, toS: number): ContextRow[] {
    return this.read('context', fromS, toS)
      .map(line => ({
        ts: asNum(line[0]) as number,
        source: String(line[1] ?? ''),
        key: String(line[2] ?? ''),
        value:
          line[3] === null || line[3] === undefined ? null : String(line[3]),
      }))
      .sort((a, b) => a.ts - b.ts);
  }

  readContextFor(
    sources: readonly string[],
    fromS: number,
    toS: number,
    key?: string
  ): ContextRow[] {
    const wanted = new Set(sources);
    return this.readContext(fromS, toS).filter(
      r => wanted.has(r.source) && (key === undefined || r.key === key)
    );
  }

  // Files are in time order and lines in the order written, so the oldest
  // rows of the source and key come first. Only files that hold a row to
  // drop are rewritten; a file is read once to count and once to rewrite.
  trimContext(source: string, key: string, keep: number): number {
    const limit = Math.max(0, Math.floor(keep));
    const matches = (line: unknown[]): boolean =>
      line[1] === source && line[2] === key;
    const files = this.files('context', 0, Number.MAX_SAFE_INTEGER);
    const counts = files.map(file => readLines(file).filter(matches).length);
    const total = counts.reduce((sum, n) => sum + n, 0);
    if (total <= limit) return total;
    let drop = total - limit;
    for (let i = 0; i < files.length && drop > 0; i++) {
      if (counts[i] === 0) continue;
      const kept = readLines(files[i]!).filter(line => {
        if (drop > 0 && matches(line)) {
          drop -= 1;
          return false;
        }
        return true;
      });
      this.rewrite(files[i]!, kept);
    }
    return limit;
  }

  writeEvent(event: EventRow): void {
    this.append('event', [
      {
        ts: event.ts,
        line: [event.ts, event.kind, event.text, event.data ?? null],
      },
    ]);
  }

  readEvents(fromS: number, toS: number): EventRow[] {
    return this.read('event', fromS, toS)
      .map(line => ({
        ts: asNum(line[0]) as number,
        kind: String(line[1] ?? ''),
        text: String(line[2] ?? ''),
        data:
          line[3] === null || line[3] === undefined ? null : String(line[3]),
      }))
      .sort((a, b) => a.ts - b.ts);
  }

  getMeta(key: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.meta, key)
      ? (this.meta[key] ?? null)
      : null;
  }

  setMeta(key: string, value: string): void {
    this.meta = { ...this.meta, [key]: value };
    this.writeJson('meta.json', this.meta);
  }

  /**
   * Whole partition files only: an hour of raw values, a day of minute
   * ticks. What straddles the boundary goes on the next prune.
   */
  pruneRaw(beforeS: number): { raw: number; minutes: number } {
    const drop = (table: string): number => {
      const spec = TABLES[table];
      if (!spec) return 0;
      let removed = 0;
      for (const file of this.files(table, 0, beforeS)) {
        const name = path.basename(file, '.jsonl');
        const range = partitionRange(name, spec.partition);
        if (range === null || range[1] > beforeS) continue;
        removed += readLines(file).length;
        try {
          unlinkSync(file);
        } catch {
          // Already gone.
        }
      }
      return removed;
    };
    return { raw: drop('raw'), minutes: drop('minute') };
  }

  stats(): StorageStats {
    const tables: Record<string, TableStats> = {
      signal: {
        rows: this.signals.size,
        oldest: this.signals.size
          ? Math.min(...[...this.signals.values()].map(s => s.firstSeen))
          : null,
        newest: this.signals.size
          ? Math.max(...[...this.signals.values()].map(s => s.lastSeen))
          : null,
      },
    };
    for (const [table, spec] of Object.entries(TABLES)) {
      const files = this.files(table, 0, Number.MAX_SAFE_INTEGER);
      const first = files[0];
      const last = files[files.length - 1];
      const firstRange =
        first === undefined
          ? null
          : partitionRange(path.basename(first, '.jsonl'), spec.partition);
      const lastRange =
        last === undefined
          ? null
          : partitionRange(path.basename(last, '.jsonl'), spec.partition);
      // Row counts would mean reading every file; the page shows the span.
      tables[table] = {
        rows: null,
        oldest: firstRange ? firstRange[0] : null,
        newest: lastRange ? lastRange[1] : null,
      };
    }
    return { bytes: sizeOf(this.dir), tables };
  }

  close(): void {
    // Nothing held open: every write is a complete append.
  }

  /** For tests and the storage choice: whether the directory exists. */
  static exists(dir: string): boolean {
    return existsSync(dir);
  }
}
