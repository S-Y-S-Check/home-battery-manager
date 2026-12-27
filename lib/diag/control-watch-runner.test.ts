import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { ControlListReply, Scheduler } from '../session';
import {
  HISTORY_KEY,
  MAX_DB_ROWS,
  readControlWatch,
  type ControlWatchRecord,
} from './control-history';
import {
  CONTROL_SETTING_FIELDS,
  controlSettingsFrom,
} from './control-settings';
import {
  ControlWatch,
  RETRY_MS,
  type ControlHistoryDb,
  type WatchSession,
} from './control-watch-runner';
import { NO_ANSWER_PAUSE_MS } from './control-watch';
import { exportCsv } from '../recorder/export';

/**
 * 0.5.2: the schedule watch on a fake clock: when it reads, what it keeps,
 * and that it only ever asks the session its one read.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const MIN = 60_000;
const HOUR = 60 * MIN;
const KEY = 'bat-1a2b3c4d';
// Fri 18-12-2026 14:00 Amsterdam.
const T0 = Date.parse('2026-12-18T13:00:00Z');

class FakeClock implements Scheduler {
  nowMs = T0;
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private nextId = 1;
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.timers.push({ at: this.nowMs + ms, fn, id });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter(t => t.id !== handle);
  }
  now(): number {
    return this.nowMs;
  }
  get pending(): number {
    return this.timers.length;
  }
  /** Moves the clock, running each timer at its own time. */
  async advance(ms: number): Promise<void> {
    const end = this.nowMs + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at);
      const next = this.timers[0];
      if (!next || next.at > end) break;
      this.timers.shift();
      this.nowMs = Math.max(this.nowMs, next.at);
      next.fn();
      // Let the read's promise chain settle at this moment.
      for (let i = 0; i < 20; i++) await Promise.resolve();
    }
    this.nowMs = Math.max(this.nowMs, end);
  }
}

type Mode = 'answer' | 'silent' | 'throw';

class FakeSession implements WatchSession {
  snapshot: WatchSession['snapshot'] = {
    available: true,
    lastGoodPollAtMs: T0,
  };
  mode: Mode = 'answer';
  fields: Record<string, string> = settings();
  answerMs = 412;
  calls: { at: number; names: readonly string[] }[] = [];
  constructor(private readonly clock: FakeClock) {}
  async readControlList(
    names: readonly string[]
  ): Promise<ControlListReply | null> {
    this.calls.push({ at: this.clock.nowMs, names });
    if (this.mode === 'throw') throw new Error('socket gone');
    if (this.mode === 'silent') {
      this.clock.nowMs += 10_000;
      return null;
    }
    this.clock.nowMs += this.answerMs;
    return {
      response: 'EnergycontrolparametersList',
      fields: { ...this.fields },
      responseKeys: ['ControlInfoField'],
    };
  }
}

function settings(
  overrides: Record<string, string> = {}
): Record<string, string> {
  const out: Record<string, string> = {
    EnergyManagement: '1',
    PeriodValidTimestamp: '2026-12-19 00:00:00',
    PowerControlPeriod1: '1, 0:0, 23:59, 0, 4000, 1, 100, 10',
    PowerControlPeriod2: '0, 0:0, 0:0, 900, 400, 0, 100, 10',
  };
  return { ...out, ...overrides };
}

class MemoryStore {
  values = new Map<string, unknown>();
  writes = 0;
  controlWatch(key: string): unknown {
    return this.values.get(key);
  }
  setControlWatch(key: string, record: ControlWatchRecord): void {
    this.writes += 1;
    this.values.set(key, JSON.parse(JSON.stringify(record)));
  }
}

function setup(
  opts: {
    store?: MemoryStore;
    db?: ControlHistoryDb | null;
    clock?: FakeClock;
    zone?: string;
    tile?: () => string | null;
    liveSteers?: () => boolean;
  } = {}
) {
  const clock = opts.clock ?? new FakeClock();
  const session = new FakeSession(clock);
  const store = opts.store ?? new MemoryStore();
  const db = opts.db === undefined ? new SqliteStorage(sqlite, null) : opts.db;
  let current: WatchSession | null = session;
  const lines: string[] = [];
  const errors: string[] = [];
  const watch = new ControlWatch({
    key: KEY,
    scheduler: clock,
    store,
    session: () => current,
    database: () => db,
    timeZone: () => opts.zone ?? 'Europe/Amsterdam',
    ...(opts.tile ? { tile: opts.tile } : {}),
    ...(opts.liveSteers ? { liveSteers: opts.liveSteers } : {}),
    log: (...a) => lines.push(a.map(String).join(' ')),
    error: (...a) => errors.push(a.map(String).join(' ')),
  });
  return {
    clock,
    session,
    store,
    db,
    watch,
    lines,
    errors,
    setSession: (s: WatchSession | null) => (current = s),
    record: () => readControlWatch(store.values.get(KEY)),
  };
}

function dbRows(db: ControlHistoryDb | null): number {
  return (db as SqliteStorage)
    .readContext(0, Number.MAX_SAFE_INTEGER)
    .filter(r => r.key === HISTORY_KEY).length;
}

describe('ControlWatch: when it reads', () => {
  it('nothing before the session is up; then first read after two minutes', async () => {
    const s = setup();
    s.session.snapshot = { available: true, lastGoodPollAtMs: null };
    s.watch.start();
    await s.clock.advance(10 * MIN);
    expect(s.session.calls).toHaveLength(0);
    s.session.snapshot = { available: true, lastGoodPollAtMs: s.clock.nowMs };
    const up = s.clock.nowMs;
    s.watch.observe();
    s.watch.observe(); // every snapshot: still one plan
    expect(s.clock.pending).toBe(1);
    await s.clock.advance(2 * MIN - 1);
    expect(s.session.calls).toHaveLength(0);
    await s.clock.advance(1);
    expect(s.session.calls.map(c => c.at)).toEqual([up + 2 * MIN]);
  });

  it('then hourly, plus 00:10 after midnight', async () => {
    const s = setup();
    s.watch.start();
    // 14:00 up -> 14:02, 15:02 ... 00:02, 00:17 (gap after 00:02), 01:17
    await s.clock.advance(12 * HOUR);
    const local = s.session.calls.map(c =>
      new Date(c.at + HOUR).toISOString().slice(11, 16)
    );
    expect(local).toEqual([
      '14:02',
      '15:02',
      '16:02',
      '17:02',
      '18:02',
      '19:02',
      '20:02',
      '21:02',
      '22:02',
      '23:02',
      '00:02',
      '00:17',
      '01:17',
    ]);
    // Never two reads within 15 minutes.
    const at = s.session.calls.map(c => c.at);
    for (let i = 1; i < at.length; i++) {
      expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(15 * MIN);
    }
  });

  it('only the one read, by name, never anything else', async () => {
    const s = setup();
    s.watch.start();
    await s.clock.advance(3 * HOUR);
    expect(s.session.calls.length).toBeGreaterThan(2);
    for (const call of s.session.calls) {
      expect(call.names).toEqual(CONTROL_SETTING_FIELDS);
    }
    // The session object offers nothing else to call.
    expect(Object.keys(Object.getPrototypeOf(s.session))).toEqual([]);
  });

  it('after two reads without an answer: six hours, then again', async () => {
    const s = setup();
    s.session.mode = 'silent';
    s.watch.start();
    await s.clock.advance(2 * MIN + HOUR + 1_000);
    expect(s.session.calls).toHaveLength(2);
    expect(s.record()).toMatchObject({
      noAnswerStreak: 2,
      lastStatus: 'no_answer',
    });
    const second = s.session.calls[1]!.at;
    expect(Date.parse(s.record().nextAt!)).toBe(second + NO_ANSWER_PAUSE_MS);
    await s.clock.advance(NO_ANSWER_PAUSE_MS - 20_000);
    expect(s.session.calls).toHaveLength(2);
    s.session.mode = 'answer';
    await s.clock.advance(30_000);
    expect(s.session.calls).toHaveLength(3);
    expect(s.session.calls[2]!.at).toBe(second + NO_ANSWER_PAUSE_MS);
    expect(s.record()).toMatchObject({ noAnswerStreak: 0, lastStatus: 'ok' });
    // Answering again: hourly.
    await s.clock.advance(HOUR);
    expect(s.session.calls).toHaveLength(4);
  });

  it('a restart keeps the gap and the history', async () => {
    const store = new MemoryStore();
    const db = new SqliteStorage(sqlite, null);
    const clock = new FakeClock();
    const a = setup({ store, db, clock });
    a.watch.start();
    await clock.advance(2 * MIN);
    expect(a.session.calls).toHaveLength(1);
    const read = a.session.calls[0]!.at;
    a.watch.stop();
    // The app starts again five minutes later.
    await clock.advance(5 * MIN);
    const b = setup({ store, db, clock });
    b.session.snapshot = { available: true, lastGoodPollAtMs: clock.nowMs };
    b.watch.start();
    await clock.advance(2 * MIN);
    expect(b.session.calls).toHaveLength(0);
    await clock.advance(8 * MIN);
    expect(b.session.calls.map(c => c.at)).toEqual([read + 15 * MIN]);
    // Same settings as before the restart: no second row, one page entry.
    expect(dbRows(db)).toBe(1);
    expect(b.record().changes).toHaveLength(1);
  });

  it('stops while the session is down, and starts over when it is back', async () => {
    const s = setup();
    s.watch.start();
    await s.clock.advance(2 * MIN);
    expect(s.session.calls).toHaveLength(1);
    s.session.snapshot = { available: false, lastGoodPollAtMs: T0 };
    s.watch.observe();
    expect(s.clock.pending).toBe(0);
    await s.clock.advance(3 * HOUR);
    expect(s.session.calls).toHaveLength(1);
    s.session.snapshot = { available: true, lastGoodPollAtMs: s.clock.nowMs };
    const back = s.clock.nowMs;
    s.watch.observe();
    await s.clock.advance(2 * MIN);
    expect(s.session.calls.map(c => c.at)).toEqual([
      T0 + 2 * MIN,
      back + 2 * MIN,
    ]);
  });

  it('no session (between leases): no read, and a new session is a new start', async () => {
    const s = setup();
    s.watch.start();
    s.setSession(null);
    await s.clock.advance(5 * MIN);
    expect(s.session.calls).toHaveLength(0);
    const next = new FakeSession(s.clock);
    next.snapshot = { available: true, lastGoodPollAtMs: s.clock.nowMs };
    s.setSession(next);
    s.watch.observe();
    await s.clock.advance(2 * MIN);
    expect(next.calls).toHaveLength(1);
    expect(s.session.calls).toHaveLength(0);
  });

  it('stop (device deleted, app stopping) in the middle of a read: nothing written', async () => {
    const s = setup();
    let release: (() => void) | null = null;
    s.session.readControlList = names => {
      s.session.calls.push({ at: s.clock.nowMs, names });
      return new Promise(resolve => {
        release = () =>
          resolve({
            response: 'EnergycontrolparametersList',
            fields: settings(),
            responseKeys: [],
          });
      });
    };
    s.watch.start();
    await s.clock.advance(2 * MIN);
    expect(s.session.calls).toHaveLength(1);
    s.watch.stop();
    release!();
    await s.clock.advance(HOUR);
    expect(s.store.writes).toBe(0);
    expect(dbRows(s.db)).toBe(0);
    expect(s.clock.pending).toBe(0);
  });

  it('a read that throws counts as no answer and never stops the watch', async () => {
    const s = setup();
    s.session.mode = 'throw';
    s.watch.start();
    await s.clock.advance(2 * MIN);
    expect(s.record()).toMatchObject({
      lastStatus: 'no_answer',
      noAnswerStreak: 1,
    });
    s.session.mode = 'answer';
    await s.clock.advance(HOUR);
    expect(s.record().lastStatus).toBe('ok');
  });

  it('the last poll failed (the link may be reconnecting): the read waits for a good poll', async () => {
    const s = setup();
    s.watch.start();
    // The read is due at T0 + 2 min; just before, two polls fail. The
    // session still counts as available (that takes five failed polls).
    await s.clock.advance(2 * MIN - 1_000);
    s.session.snapshot = {
      available: true,
      lastGoodPollAtMs: T0,
      consecutiveFailedPolls: 2,
    };
    s.watch.observe();
    await s.clock.advance(1_000 + 5 * RETRY_MS);
    expect(s.session.calls).toHaveLength(0);
    // Still planned, never dropped.
    expect(s.clock.pending).toBe(1);
    expect(s.record().lastAttemptAt).toBeNull();
    // A good poll: the read goes out at the next try, once.
    s.session.snapshot = {
      available: true,
      lastGoodPollAtMs: s.clock.nowMs,
      consecutiveFailedPolls: 0,
    };
    s.watch.observe();
    await s.clock.advance(RETRY_MS);
    expect(s.session.calls).toHaveLength(1);
    const read = s.session.calls[0]!.at;
    await s.clock.advance(HOUR);
    expect(s.session.calls.map(c => c.at)).toEqual([read, read + HOUR]);
  });

  it('a planned read that cannot go out is tried again a minute later, not at once', async () => {
    const s = setup();
    s.watch.start();
    let calls = 0;
    // A read the test started holds the watch busy.
    s.session.readControlList = () => {
      calls += 1;
      return new Promise(() => undefined);
    };
    void s.watch.readNow();
    await s.clock.advance(2 * MIN);
    expect(calls).toBe(1);
    expect(s.clock.pending).toBe(1);
    await s.clock.advance(RETRY_MS - 1);
    expect(s.clock.pending).toBe(1);
  });
});

describe('ControlWatch: what it keeps', () => {
  it('measures the answer time and keeps "last seen" on every read', async () => {
    const s = setup();
    s.session.answerMs = 412;
    s.watch.start();
    await s.clock.advance(2 * MIN);
    expect(s.record()).toMatchObject({
      lastStatus: 'ok',
      lastAnswerMs: 412,
      lastAnswerAt: new Date(T0 + 2 * MIN).toISOString(),
    });
    s.session.answerMs = 8_000;
    await s.clock.advance(HOUR);
    expect(s.record()).toMatchObject({
      lastAnswerMs: 8_000,
      lastAnswerAt: new Date(T0 + 2 * MIN + HOUR).toISOString(),
    });
    // Unchanged: one row, one page entry; a store write per read.
    expect(dbRows(s.db)).toBe(1);
    expect(s.record().changes).toHaveLength(1);
    expect(s.store.writes).toBe(2);
    expect(s.lines).toEqual(['battery schedule: first read, answer in 412 ms']);
  });

  it('a change: a row and a page entry; same settings in another order: none', async () => {
    const s = setup();
    s.watch.start();
    await s.clock.advance(2 * MIN);
    s.session.fields = Object.fromEntries(Object.entries(settings()).reverse());
    await s.clock.advance(HOUR);
    expect(dbRows(s.db)).toBe(1);
    s.session.fields = settings({
      PowerControlPeriod1: '1, 0:0, 23:59, 0, 2500, 1, 100, 10',
    });
    await s.clock.advance(HOUR);
    expect(dbRows(s.db)).toBe(2);
    expect(s.record().changes[0]!.changed).toEqual(['PowerControlPeriod1']);
    expect(s.lines[1]).toBe(
      'battery schedule changed (1 field(s)), answer in 412 ms'
    );
  });

  it('no database yet: the page has the change, the database gets it later', async () => {
    let db: SqliteStorage | null = null;
    const s = setup({ db: null });
    // Swap in a database after the first read.
    (
      s.watch as unknown as { deps: { database: () => unknown } }
    ).deps.database = () => db;
    s.watch.start();
    await s.clock.advance(2 * MIN);
    expect(s.record().changes).toHaveLength(1);
    expect(s.record().dbSig).toBeNull();
    db = new SqliteStorage(sqlite, null);
    await s.clock.advance(HOUR);
    expect(dbRows(db)).toBe(1);
    expect(s.record().dbSig).not.toBeNull();
  });

  it('a database that fails: logged, the watch goes on', async () => {
    const s = setup({
      db: {
        writeContext: () => {
          throw new Error('disk full');
        },
        trimContext: () => 0,
      },
    });
    s.watch.start();
    await s.clock.advance(2 * MIN);
    expect(s.errors.join('\n')).toContain('disk full');
    expect(s.record().dbSig).toBeNull();
    expect(s.record().lastStatus).toBe('ok');
  });

  it('never more than 400 rows per battery in the database', async () => {
    const s = setup();
    s.watch.start();
    let max = 0;
    for (let i = 0; i < 450; i++) {
      s.session.fields = settings({ PeriodValidTimestamp: `day ${i}` });
      await s.clock.advance(HOUR);
      max = Math.max(max, dbRows(s.db));
    }
    expect(max).toBe(MAX_DB_ROWS);
    const left = dbRows(s.db);
    expect(left).toBeGreaterThanOrEqual(380);
    expect(left).toBeLessThanOrEqual(MAX_DB_ROWS);
    expect(s.record().dbRows).toBe(left);
    // The newest are kept.
    const values = (s.db as SqliteStorage)
      .readContext(0, Number.MAX_SAFE_INTEGER)
      .map(r => (JSON.parse(r.value!) as { validUntil: string }).validUntil);
    expect(values[values.length - 1]).toBe('day 449');
  });

  it('a stored record from an older or broken version: starts cleanly', async () => {
    const store = new MemoryStore();
    store.values.set(KEY, { garbage: true, changes: 'x' });
    const s = setup({ store });
    s.watch.start();
    await s.clock.advance(2 * MIN);
    expect(s.record().changes).toHaveLength(1);
    expect(s.record().changes[0]!.first).toBe(true);
  });

  it('the rows are in the context export of Hulp, Systeem, masked', async () => {
    const s = setup();
    s.session.fields = settings({ MeterSN: 'SECRET-SN' });
    s.watch.start();
    await s.clock.advance(2 * MIN);
    const out = exportCsv(
      s.db as SqliteStorage,
      { table: 'context', from: '2026-12-18', to: '2026-12-18' },
      'Europe/Amsterdam'
    );
    const lines = out.csv.trim().split('\n');
    expect(lines[0]).toBe('time,ts,source,key,value');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(`battery:${KEY},${HISTORY_KEY},"{`);
    expect(lines[1]).toContain('2026-12-19 00:00:00');
    expect(out.csv).not.toContain('SECRET');
  });
});

// Local Amsterdam clock (UTC+1 in December) of each read.
const localTimes = (calls: { at: number }[]): string[] =>
  calls.map(c => new Date(c.at + HOUR).toISOString().slice(11, 16));

describe('ControlWatch 0.6.1: how often, by the battery tile', () => {
  it('not on Sunpura AI: the first read, then six hours and 00:10', async () => {
    const s = setup({ tile: () => 'self' });
    s.watch.start();
    await s.clock.advance(17 * HOUR);
    expect(localTimes(s.session.calls)).toEqual([
      '14:02',
      '20:02',
      '00:10',
      '06:10',
    ]);
  });

  it('the tile switches to Sunpura AI: a read three minutes later, then hourly', async () => {
    let tile = 'self';
    const s = setup({ tile: () => tile });
    s.watch.start();
    await s.clock.advance(30 * MIN);
    expect(localTimes(s.session.calls)).toEqual(['14:02']);
    tile = 'device';
    s.watch.observe(); // the next snapshot
    s.watch.observe(); // and the one after: still one plan
    expect(s.clock.pending).toBe(1);
    await s.clock.advance(2 * HOUR);
    expect(localTimes(s.session.calls)).toEqual(['14:02', '14:33', '15:33']);
    // And back: six hours again.
    tile = 'homey';
    s.watch.observe();
    await s.clock.advance(5 * HOUR);
    expect(localTimes(s.session.calls)).toEqual(['14:02', '14:33', '15:33']);
    await s.clock.advance(HOUR);
    expect(localTimes(s.session.calls)).toEqual([
      '14:02',
      '14:33',
      '15:33',
      '21:33',
    ]);
  });

  it('Live steers with the tile on "homey": still hourly', async () => {
    const s = setup({ tile: () => 'homey', liveSteers: () => true });
    s.watch.start();
    await s.clock.advance(3 * HOUR);
    expect(localTimes(s.session.calls)).toEqual(['14:02', '15:02', '16:02']);
  });

  it('Live sets the tile to Sunpura AI itself: no extra read for it', async () => {
    let tile = 'homey';
    const s = setup({ tile: () => tile, liveSteers: () => true });
    s.watch.start();
    await s.clock.advance(30 * MIN);
    tile = 'device'; // a SELF period under Live
    s.watch.observe();
    tile = 'homey';
    s.watch.observe();
    await s.clock.advance(2 * HOUR);
    expect(localTimes(s.session.calls)).toEqual(['14:02', '15:02', '16:02']);
  });

  it('Live switched on later: from six hours back to hourly', async () => {
    let live = false;
    const s = setup({ tile: () => 'self', liveSteers: () => live });
    s.watch.start();
    await s.clock.advance(30 * MIN);
    live = true;
    s.watch.observe();
    await s.clock.advance(2 * HOUR);
    expect(localTimes(s.session.calls)).toEqual(['14:02', '15:02', '16:02']);
  });

  it('a tile that throws reads as unknown: hourly', async () => {
    const s = setup({
      tile: () => {
        throw new Error('gone');
      },
    });
    s.watch.start();
    await s.clock.advance(3 * HOUR);
    expect(localTimes(s.session.calls)).toEqual(['14:02', '15:02', '16:02']);
    expect(s.errors).toEqual([]);
  });

  it('only ever the one read, also on a switch', async () => {
    let tile = 'self';
    const s = setup({ tile: () => tile });
    s.watch.start();
    await s.clock.advance(HOUR);
    tile = 'device';
    s.watch.observe();
    await s.clock.advance(HOUR);
    for (const call of s.session.calls) {
      expect(call.names).toEqual(CONTROL_SETTING_FIELDS);
    }
  });
});

describe('ControlWatch 0.6.1: the read of the diagnostics button', () => {
  const button = (atMs: number, fields: Record<string, string> | null) =>
    controlSettingsFrom(
      fields === null
        ? null
        : {
            response: 'EnergycontrolparametersList',
            fields,
            responseKeys: [],
          },
      new Date(atMs).toISOString()
    );
  const ai = settings({
    PeriodValidTimestamp: '2026-12-19 00:00:00',
    PowerControlPeriod2: '1, 17:0, 21:0, 0, 4000, 0, 100, 10',
  });

  it('goes into the history and the database, and moves the next read', async () => {
    const s = setup();
    s.watch.start();
    await s.clock.advance(2 * MIN);
    expect(s.session.calls).toHaveLength(1);
    await s.clock.advance(20 * MIN);
    const pressed = s.clock.nowMs;
    s.watch.ingest(button(pressed, ai), 350);
    const r = s.record();
    expect(r.changes).toHaveLength(2);
    expect(r.changes[0]!.at).toBe(new Date(pressed).toISOString());
    expect(r.changes[0]!.ms).toBe(350);
    expect(r.lastAttemptAt).toBe(new Date(pressed).toISOString());
    expect(r.lastSunpura?.at).toBe(new Date(pressed).toISOString());
    expect(dbRows(s.db)).toBe(2);
    expect(Date.parse(r.nextAt!)).toBe(pressed + HOUR);
    // No request of its own: the button already read.
    expect(s.session.calls).toHaveLength(1);
    await s.clock.advance(HOUR);
    expect(s.session.calls.map(c => c.at)).toEqual([
      T0 + 2 * MIN,
      pressed + HOUR,
    ]);
    expect(s.lines.some(l => l.includes('diagnostics button'))).toBe(true);
  });

  it('a press without an answer changes nothing', async () => {
    const s = setup();
    s.watch.start();
    await s.clock.advance(2 * MIN);
    const before = s.record();
    s.watch.ingest(button(s.clock.nowMs, null), 10_000);
    expect(s.record()).toEqual(before);
  });

  it('during a read of the watch: waits for it, then is kept on top', async () => {
    const s = setup();
    s.watch.start();
    await s.clock.advance(2 * MIN);
    await s.clock.advance(30 * MIN);
    const started = s.clock.nowMs;
    const reading = s.watch.readNow();
    // The fake answered at once (412 ms); the button came after that.
    const pressed = s.clock.nowMs;
    expect(pressed).toBeGreaterThan(started);
    s.watch.ingest(button(pressed, ai), 200);
    await reading;
    const r = s.record();
    expect(r.lastAttemptAt).toBe(new Date(pressed).toISOString());
    expect(r.changes[0]!.at).toBe(new Date(pressed).toISOString());
    expect(r.changes[0]!.ms).toBe(200);
  });

  it('older than the last read kept: dropped', async () => {
    const s = setup();
    s.watch.start();
    await s.clock.advance(2 * MIN);
    const before = s.record();
    s.watch.ingest(button(T0, ai), 300);
    expect(s.record()).toEqual(before);
    expect(s.record().changes).toHaveLength(1);
  });

  it('after stop: nothing', async () => {
    const s = setup();
    s.watch.start();
    await s.clock.advance(2 * MIN);
    s.watch.stop();
    const writes = s.store.writes;
    s.watch.ingest(button(s.clock.nowMs, ai), 300);
    expect(s.store.writes).toBe(writes);
  });
});
