import {
  DAY_S,
  localDateStart,
  localTimestamp,
  nextLocalDayStart,
  safeTimeZone,
} from '../db/time';
import type { SignalRow, Storage } from '../db/types';

/**
 * CSV export of one table over a period of local days, for the secure app
 * endpoint (never via /userdata). Comma-separated with a point as decimal
 * sign (RFC 4180), times both as local text and as epoch seconds.
 */

export const EXPORT_TABLES = [
  'day',
  'hour',
  'quarter',
  'raw',
  'minute',
  'context',
  'event',
  'signal',
  'insights',
] as const;

export type ExportTable = (typeof EXPORT_TABLES)[number];

// The endpoint answers in JSON; these keep one answer a few MB at most.
export const MAX_EXPORT_ROWS = 100_000;
export const MAX_EXPORT_DAYS: Record<ExportTable, number> = {
  day: 3660,
  hour: 400,
  quarter: 62,
  raw: 2,
  minute: 31,
  context: 400,
  event: 400,
  signal: 3660,
  insights: 400,
};

/**
 * 0.4.3: an export in parts, one time slice per request, so
 * the app never holds the whole file. A RAW export of two days (12 MB) in
 * one answer pushed the app from 150 to 255 MB and Homey restarted it
 * (10-12 after 14:14 and 20:22). The page asks part 0, 1, … and joins
 * them; only part 0 has the header line.
 */
export const EXPORT_SLICE_S: Record<ExportTable, number> = {
  day: 30 * DAY_S,
  hour: 2 * DAY_S,
  quarter: DAY_S / 4,
  raw: DAY_S / 12,
  minute: DAY_S,
  context: DAY_S,
  event: 30 * DAY_S,
  signal: 0,
  insights: DAY_S / 4,
};

export interface ExportQuery {
  table: string;
  from: string;
  to: string;
  /** 0.4.3: which slice (0 = the first); without it the whole period. */
  part?: string;
}

export interface ExportResult {
  table: ExportTable;
  from: string;
  to: string;
  rows: number;
  truncated: boolean;
  fileName: string;
  csv: string;
  /** 0.4.3: this part and how many there are. */
  part: number;
  parts: number;
}

export class ExportError extends Error {}

export function csvField(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'number' ? String(value) : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvLine(values: unknown[]): string {
  return values.map(csvField).join(',');
}

export function isExportTable(value: unknown): value is ExportTable {
  return (EXPORT_TABLES as readonly unknown[]).includes(value);
}

export function exportCsv(
  storage: Storage,
  query: ExportQuery,
  timeZone: string
): ExportResult {
  if (!isExportTable(query.table)) {
    throw new ExportError(`unknown table: ${String(query.table)}`);
  }
  const table = query.table;
  const fromS = localDateStart(String(query.from ?? ''), timeZone);
  const toDayS = localDateStart(String(query.to ?? ''), timeZone);
  if (fromS === null || toDayS === null) {
    throw new ExportError('from and to must be dates (YYYY-MM-DD)');
  }
  if (toDayS < fromS) throw new ExportError('to is before from');
  // "to" is inclusive: up to the start of the day after it.
  const endS = nextLocalDayStart(toDayS, timeZone);
  const days = Math.round((endS - fromS) / DAY_S);
  if (days > MAX_EXPORT_DAYS[table]) {
    throw new ExportError(
      `at most ${MAX_EXPORT_DAYS[table]} days for table ${table}`
    );
  }

  let part = 0;
  let parts = 1;
  let fromPart = fromS;
  let toPart = endS;
  if (query.part !== undefined) {
    const slice = EXPORT_SLICE_S[table];
    parts = slice > 0 ? Math.max(1, Math.ceil((endS - fromS) / slice)) : 1;
    part = Number(query.part);
    if (!Number.isInteger(part) || part < 0 || part >= parts) {
      throw new ExportError(`part must be 0 to ${parts - 1}`);
    }
    if (slice > 0) {
      fromPart = fromS + part * slice;
      toPart = Math.min(endS, fromPart + slice);
    }
  }
  const header = part === 0;

  const signals = new Map<number, SignalRow>(
    storage.listSignals().map(s => [s.id, s])
  );
  const zone = safeTimeZone(timeZone);
  const time = (ts: number): string => localTimestamp(ts, zone);
  const lines: string[] = [];
  let rows = 0;
  let truncated = false;
  const add = (values: unknown[]): boolean => {
    if (rows >= MAX_EXPORT_ROWS) {
      truncated = true;
      return false;
    }
    lines.push(csvLine(values));
    rows += 1;
    return true;
  };

  const head = (line: string): void => {
    if (header) lines.push(line);
  };

  switch (table) {
    case 'day':
    case 'hour':
    case 'quarter': {
      head(
        csvLine([
          'time',
          'ts',
          'signal',
          'device',
          'capability',
          'title',
          'units',
          'kind',
          'n',
          'mean',
          'min',
          'max',
          'first',
          'last',
          'delta',
          'rise',
        ])
      );
      for (const a of storage.readAggregates(
        table,
        fromPart,
        toPart,
        MAX_EXPORT_ROWS + 1
      )) {
        const s = signals.get(a.signalId);
        if (
          !add([
            time(a.ts),
            a.ts,
            s?.key ?? a.signalId,
            s?.deviceName,
            s?.capability,
            s?.title,
            s?.units,
            s?.kind,
            a.n,
            a.mean,
            a.min,
            a.max,
            a.first,
            a.last,
            a.delta,
            a.rise,
          ])
        ) {
          break;
        }
      }
      break;
    }
    case 'raw': {
      head(
        csvLine(['time', 'ts', 'signal', 'device', 'title', 'units', 'value'])
      );
      for (const r of storage.readRaw(fromPart, toPart, MAX_EXPORT_ROWS + 1)) {
        const s = signals.get(r.signalId);
        if (
          !add([
            time(r.ts),
            r.ts,
            s?.key ?? r.signalId,
            s?.deviceName,
            s?.title,
            s?.units,
            r.value,
          ])
        ) {
          break;
        }
      }
      break;
    }
    case 'minute': {
      head(csvLine(['time', 'ts', 'ok', 'failed']));
      for (const m of storage.readMinutes(fromPart, toPart)) {
        if (!add([time(m.ts), m.ts, m.ok, m.failed])) break;
      }
      break;
    }
    case 'context': {
      head(csvLine(['time', 'ts', 'source', 'key', 'value']));
      for (const c of storage.readContext(fromPart, toPart)) {
        if (!add([time(c.ts), c.ts, c.source, c.key, c.value])) break;
      }
      break;
    }
    case 'event': {
      head(csvLine(['time', 'ts', 'kind', 'text', 'data']));
      for (const e of storage.readEvents(fromPart, toPart)) {
        if (!add([time(e.ts), e.ts, e.kind, e.text, e.data])) break;
      }
      break;
    }
    case 'insights': {
      // History from Homey Insights: Homey's average per block (res_s
      // seconds), only from before the app recorded the value itself.
      head(
        csvLine([
          'time',
          'ts',
          'signal',
          'device',
          'capability',
          'title',
          'units',
          'kind',
          'res_s',
          'value',
        ])
      );
      for (const r of storage.readInsights(
        fromPart,
        toPart,
        MAX_EXPORT_ROWS + 1
      )) {
        const s = signals.get(r.signalId);
        if (
          !add([
            time(r.ts),
            r.ts,
            s?.key ?? r.signalId,
            s?.deviceName,
            s?.capability,
            s?.title,
            s?.units,
            s?.kind,
            r.res,
            r.value,
          ])
        ) {
          break;
        }
      }
      break;
    }
    case 'signal': {
      head(
        csvLine([
          'id',
          'signal',
          'device_id',
          'capability',
          'device',
          'title',
          'units',
          'kind',
          'first_seen',
          'last_seen',
        ])
      );
      for (const s of signals.values()) {
        if (
          !add([
            s.id,
            s.key,
            s.deviceId,
            s.capability,
            s.deviceName,
            s.title,
            s.units,
            s.kind,
            time(s.firstSeen),
            time(s.lastSeen),
          ])
        ) {
          break;
        }
      }
      break;
    }
  }

  return {
    table,
    from: query.from,
    to: query.to,
    rows,
    truncated,
    fileName: `thuisaccu-${table}-${query.from}_${query.to}.csv`,
    // 0.4.3: an empty part (no header, no rows) adds nothing to the file.
    csv: lines.length > 0 ? `${lines.join('\n')}\n` : '',
    part,
    parts,
  };
}
