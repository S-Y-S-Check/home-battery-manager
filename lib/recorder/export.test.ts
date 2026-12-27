import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import { csvField, exportCsv, MAX_EXPORT_ROWS } from './export';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const DAY = Date.parse('2026-11-29T23:00:00Z') / 1000; // 2026-11-30 00:00 local

function seeded() {
  const s = new SqliteStorage(sqlite, null);
  const id = s.ensureSignal(
    {
      key: 'p1/measure_power',
      deviceId: 'p1',
      capability: 'measure_power',
      deviceName: 'HW, P1',
      title: 'Power "now"',
      units: 'W',
      kind: 'gauge',
    },
    DAY
  );
  s.writeMinute({ ts: DAY, ok: 1, failed: 0 }, [
    { signalId: id, ts: DAY, value: 480 },
  ]);
  s.writeMinute({ ts: DAY + 86400, ok: 1, failed: 0 }, [
    { signalId: id, ts: DAY + 86400, value: 1 },
  ]);
  s.writeAggregates('quarter', [
    {
      signalId: id,
      ts: DAY,
      n: 15,
      mean: 480.5,
      min: 1,
      max: 2,
      first: 1,
      last: 2,
      delta: null,
      rise: null,
    },
  ]);
  s.writeEvent({ ts: DAY + 10, kind: 'app_start', text: 'started' });
  return { s, id };
}

describe('csvField', () => {
  it('quotes commas, quotes and line breaks', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField(null)).toBe('');
    expect(csvField(1.5)).toBe('1.5');
  });
});

describe('exportCsv', () => {
  it('exports a day of raw values with local time and signal names', () => {
    const { s } = seeded();
    const r = exportCsv(
      s,
      { table: 'raw', from: '2026-11-30', to: '2026-11-30' },
      AMS
    );
    expect(r.rows).toBe(1);
    expect(r.truncated).toBe(false);
    expect(r.fileName).toBe('thuisaccu-raw-2026-11-30_2026-11-30.csv');
    expect(r.csv.split('\n')).toEqual([
      'time,ts,signal,device,title,units,value',
      `2026-11-30 00:00:00,${DAY},p1/measure_power,"HW, P1","Power ""now""",W,480`,
      '',
    ]);
  });

  it('takes "to" as inclusive', () => {
    const { s } = seeded();
    expect(
      exportCsv(s, { table: 'raw', from: '2026-11-30', to: '2026-12-01' }, AMS)
        .rows
    ).toBe(2);
    expect(
      exportCsv(
        s,
        { table: 'minute', from: '2026-12-01', to: '2026-12-01' },
        AMS
      ).rows
    ).toBe(1);
  });

  it('exports summaries, events and the signal list', () => {
    const { s } = seeded();
    const q = exportCsv(
      s,
      { table: 'quarter', from: '2026-11-30', to: '2026-11-30' },
      AMS
    );
    expect(q.csv).toContain(',480.5,');
    expect(
      exportCsv(
        s,
        { table: 'event', from: '2026-11-30', to: '2026-11-30' },
        AMS
      ).csv
    ).toContain('app_start');
    expect(
      exportCsv(
        s,
        { table: 'signal', from: '2026-11-30', to: '2026-11-30' },
        AMS
      ).rows
    ).toBe(1);
  });

  // 0.4.3: a RAW export of 12 MB in one answer made Homey
  // restart the app; now one time slice per request.
  it('exports in parts that join to the same file, header only in part 0', () => {
    const { s, id } = seeded();
    s.writeMinute({ ts: DAY + 3 * 3600, ok: 1, failed: 0 }, [
      { signalId: id, ts: DAY + 3 * 3600, value: 77 },
    ]);
    const q = { table: 'raw', from: '2026-11-30', to: '2026-11-30' };
    const p0 = exportCsv(s, { ...q, part: '0' }, AMS);
    expect([p0.part, p0.parts, p0.rows]).toEqual([0, 12, 1]);
    expect(p0.csv.split('\n')[0]).toBe(
      'time,ts,signal,device,title,units,value'
    );
    const p1 = exportCsv(s, { ...q, part: '1' }, AMS);
    expect(p1.rows).toBe(1);
    expect(p1.csv.startsWith('2026-11-30 03:00:00,')).toBe(true);
    expect(exportCsv(s, { ...q, part: '5' }, AMS).csv).toBe('');
    const joined = Array.from(
      { length: 12 },
      (_, k) => exportCsv(s, { ...q, part: String(k) }, AMS).csv
    ).join('');
    expect(joined).toBe(exportCsv(s, q, AMS).csv);
    expect(() => exportCsv(s, { ...q, part: '12' }, AMS)).toThrow(
      /part must be 0 to 11/
    );
    expect(() => exportCsv(s, { ...q, part: 'x' }, AMS)).toThrow(/part/);
    const sig = exportCsv(
      s,
      { table: 'signal', from: '2026-11-30', to: '2026-11-30', part: '0' },
      AMS
    );
    expect([sig.parts, sig.rows]).toEqual([1, 1]);
  });

  it('refuses unknown tables, bad dates and too long periods', () => {
    const { s } = seeded();
    expect(() =>
      exportCsv(
        s,
        { table: 'users', from: '2026-11-30', to: '2026-11-30' },
        AMS
      )
    ).toThrow(/unknown table/);
    expect(() =>
      exportCsv(s, { table: 'raw', from: 'yesterday', to: '2026-11-30' }, AMS)
    ).toThrow(/dates/);
    expect(() =>
      exportCsv(s, { table: 'raw', from: '2026-11-30', to: '2026-11-29' }, AMS)
    ).toThrow(/before/);
    expect(() =>
      exportCsv(s, { table: 'raw', from: '2026-11-01', to: '2026-11-30' }, AMS)
    ).toThrow(/at most 2 days/);
  });

  it('stops at the row limit and says so', () => {
    const s = new SqliteStorage(sqlite, null);
    // One transaction: row-by-row inserts would take seconds.
    s.writeContext(
      Array.from({ length: MAX_EXPORT_ROWS + 5 }, (_, i) => ({
        ts: DAY + (i % 80000),
        source: 'x',
        key: 'k',
        value: String(i),
      }))
    );
    const r = exportCsv(
      s,
      { table: 'context', from: '2026-11-30', to: '2026-11-30' },
      AMS
    );
    expect(r.rows).toBe(MAX_EXPORT_ROWS);
    expect(r.truncated).toBe(true);
    // 100 000 rows: slow next to the other tests when they all run.
  }, 30_000);
});

describe('exportCsv insights', () => {
  it('exports Insights blocks with block length and signal names', () => {
    const { s, id } = seeded();
    s.writeInsights([
      { signalId: id, ts: DAY - 6 * 3600, res: 21600, value: 455.25 },
      { signalId: id, ts: DAY + 3600, res: 3600, value: 470 },
    ]);
    const r = exportCsv(
      s,
      { table: 'insights', from: '2026-11-29', to: '2026-11-30' },
      AMS
    );
    expect(r.rows).toBe(2);
    expect(r.csv.split('\n')).toEqual([
      'time,ts,signal,device,capability,title,units,kind,res_s,value',
      `2026-11-29 18:00:00,${DAY - 6 * 3600},p1/measure_power,"HW, P1",measure_power,"Power ""now""",W,gauge,21600,455.25`,
      `2026-11-30 01:00:00,${DAY + 3600},p1/measure_power,"HW, P1",measure_power,"Power ""now""",W,gauge,3600,470`,
      '',
    ]);
  });
});
