import { describe, expect, it } from 'vitest';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import {
  AeccSession,
  systemScheduler,
  type Scheduler,
  type SessionSnapshot,
} from '../../lib/session';
import { SqliteStorage, type SqliteModule } from '../../lib/db/sqlite-storage';
import {
  HISTORY_KEY,
  readControlWatch,
  type ControlWatchRecord,
} from '../../lib/diag/control-history';
import { ControlWatch } from '../../lib/diag/control-watch-runner';
import { DIAG_KEYS, DiagStore } from '../../lib/diag/diag-store';
import { startDevice } from '../battery-device';
import sunpuraPvAndAc from '../fixtures/sunpura-pv-and-ac.json';
import { FAST_OPTS, waitFor } from './helpers';

/**
 * 0.5.2: the hourly schedule read against the simulated battery while the
 * normal polls run. Time is scaled: the read time-out is FAST_OPTS' 400 ms
 * (10 s in the app), so "answers in 8 s" is 320 ms; polls every 2 s (the
 * shortest the session allows). Checked each time: the polls keep their
 * rhythm (at most one poll waits for one read), no poll fails, one
 * connection, and nothing is ever written to the battery.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const scenario = sunpuraPvAndAc as unknown as Scenario;
const POLL_MS = 2000;
const TIMEOUT_MS = FAST_OPTS.readTimeoutMs;

// Made-up values in the shape the battery answers.
const CONTROL_LIST: Record<string, string> = {
  EnergyManagement: '1',
  ScheduledModeEnabled: '0',
  PeriodValidTimestamp: '2026-12-19 00:00:00',
  PowerControlPeriod1: '1,0:0,5:59,0,4000,1,100,10',
  PowerControlPeriod2: '1,6:0,23:59,0,4000,1,100,10',
  PowerControlPeriod3: '0,0:0,0:0,900,400,0,100,10',
  MeterSN: 'SECRET-METER',
};

interface Req {
  Get?: string;
  Set?: string;
}

// The watch's own timer never fires here: the test says when it reads.
const manual: Scheduler = {
  setTimeout: () => 0,
  clearTimeout: () => undefined,
  now: () => Date.now(),
};

const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));

async function run(opts: {
  controlList?: Record<string, string>;
  controlListDelayMs?: number;
  controlListWithNext?: boolean;
  responseDelayMs?: number;
  // The read time-out (FAST_OPTS: 400 ms); larger where a test needs a
  // margin that a busy test machine cannot eat.
  readTimeoutMs?: number;
  // How long after a poll request the read is started.
  readAfterPollMs: number;
}) {
  const readTimeoutMs = opts.readTimeoutMs ?? TIMEOUT_MS;
  const sim = await AeccSimulator.start({
    scenario,
    port: 0,
    refuseSecondConnection: true,
    ...(opts.controlList ? { controlList: opts.controlList } : {}),
    ...(opts.controlListDelayMs !== undefined
      ? { controlListDelayMs: opts.controlListDelayMs }
      : {}),
    ...(opts.controlListWithNext ? { controlListWithNext: true } : {}),
    ...(opts.responseDelayMs !== undefined
      ? { responseDelayMs: opts.responseDelayMs }
      : {}),
  });
  const session = new AeccSession({
    host: '127.0.0.1',
    port: sim.port,
    brand: 'sunpura',
    limits: { maxChargeW: 2400, maxDischargeW: 800 },
    scheduler: systemScheduler,
    pollIntervalMs: POLL_MS,
    verifyIntervalMs: 0,
    ...FAST_OPTS,
    readTimeoutMs,
  });
  const snapshots: SessionSnapshot[] = [];
  session.subscribe(e => {
    if (e.type === 'snapshot') snapshots.push(e.snapshot);
  });
  const db = new SqliteStorage(sqlite, null);
  const kept = new Map<string, unknown>();
  const watch = new ControlWatch({
    key: 'bat-sim',
    scheduler: manual,
    store: {
      controlWatch: key => kept.get(key),
      setControlWatch: (key, record) => kept.set(key, record),
    },
    session: () => session,
    database: () => db,
    timeZone: () => 'Europe/Amsterdam',
    log: () => undefined,
    error: () => undefined,
  });
  try {
    await session.start();
    watch.start();
    const polls = (): number[] =>
      sim.requests
        .filter(r => (r.parsed as Req).Get === 'EnergyParameter')
        .map(r => r.at);
    // Two polls in rhythm, then the read at a chosen moment after a poll.
    const seen = polls().length;
    await waitFor(() => polls().length >= seen + 2, 10_000, 5);
    const pollAt = polls()[polls().length - 1]!;
    const before = sim.requests.length;
    const failedBefore = snapshots.filter(
      s => s.consecutiveFailedPolls > 0
    ).length;
    await sleep(pollAt + opts.readAfterPollMs - Date.now());
    const readStart = Date.now();
    const record = (await watch.readNow()) as ControlWatchRecord;
    const readMs = Date.now() - readStart;
    // Two more polls after the read: the one that waited, and the next.
    const after = polls().length;
    await waitFor(() => polls().length >= after + 2, 15_000, 5);
    const gaps = polls()
      .slice(seen)
      .map((at, i, all) => (i === 0 ? null : at - all[i - 1]!))
      .filter((g): g is number => g !== null);
    const sent = sim.requests.slice(before).map(r => r.parsed as Req);
    return {
      record,
      readMs,
      readTimeoutMs,
      gaps,
      sent,
      sim,
      rows: db
        .readContext(0, Number.MAX_SAFE_INTEGER)
        .filter(r => r.key === HISTORY_KEY),
      failedPolls:
        snapshots.filter(s => s.consecutiveFailedPolls > 0).length -
        failedBefore,
    };
  } finally {
    watch.stop();
    await session.stop();
    await sim.stop();
  }
}

type Outcome = Awaited<ReturnType<typeof run>>;

function expectRhythm(out: Outcome, pollMs: number): void {
  // One poll may wait for the read; every other gap is the normal one. The
  // slack is for a busy machine: at 300 ms a gap of 3603 ms against 3600
  // stopped an installation (0.6.6). A poll that was really skipped or held
  // for a second time-out is still far above it.
  const slack = 700;
  const late = out.gaps.filter(g => g > pollMs + slack);
  expect(late.length).toBeLessThanOrEqual(1);
  for (const g of out.gaps) {
    expect(g).toBeLessThanOrEqual(pollMs + out.readTimeoutMs + slack);
  }
  expect(out.failedPolls).toBe(0);
}

function expectReadOnly(out: Outcome): void {
  expect(out.sim.connections).toBe(1);
  expect(out.sim.requests.some(r => (r.parsed as Req).Set)).toBe(false);
  expect(Object.fromEntries(out.sim.registers)).toEqual(scenario.registers);
  // During the watch only polls and the one read went out.
  expect(
    out.sent.filter(
      r =>
        r.Get !== 'EnergyParameter' && r.Get !== 'EnergycontrolparametersList'
    )
  ).toEqual([]);
  expect(
    out.sent.filter(r => r.Get === 'EnergycontrolparametersList')
  ).toHaveLength(1);
}

describe.concurrent('the schedule read while polls run (simulator)', () => {
  it('a battery that answers slowly ("8 s"): answered, polls keep their rhythm', async () => {
    // A 1 s time-out here (FAST_OPTS has 400 ms): 0.8 of 400 ms left
    // only 80 ms, which a busy test machine can eat.
    const timeoutMs = 1000;
    const out = await run({
      controlList: CONTROL_LIST,
      controlListDelayMs: Math.round(timeoutMs * 0.8),
      readTimeoutMs: timeoutMs,
      readAfterPollMs: 1700,
    });
    expect(out.record.lastStatus).toBe('ok');
    expect(out.record.lastAnswerMs).toBeGreaterThanOrEqual(
      Math.round(timeoutMs * 0.8) - 20
    );
    expect(out.record.lastAnswerMs).toBeLessThan(timeoutMs + 300);
    expect(out.rows).toHaveLength(1);
    expect(JSON.stringify(out.rows)).not.toContain('SECRET');
    expect(JSON.stringify(out.record)).not.toContain('SECRET');
    expect(out.record.changes[0]!.active.map(([n]) => n)).toEqual([
      'PowerControlPeriod1',
      'PowerControlPeriod2',
    ]);
    expectRhythm(out, POLL_MS);
    expectReadOnly(out);
  }, 30_000);

  it('a battery that never answers: no answer noted, polls keep their rhythm', async () => {
    const out = await run({ readAfterPollMs: 1700 });
    expect(out.record.lastStatus).toBe('no_answer');
    expect(out.record.noAnswerStreak).toBe(1);
    expect(out.record.lastWaitMs).toBeGreaterThanOrEqual(TIMEOUT_MS - 20);
    expect(out.rows).toHaveLength(0);
    expectRhythm(out, POLL_MS);
    expectReadOnly(out);
  }, 30_000);

  it('a late answer between two polls: dropped, polls keep their rhythm', async () => {
    const out = await run({
      controlList: CONTROL_LIST,
      controlListDelayMs: TIMEOUT_MS + 300,
      readAfterPollMs: 400,
    });
    expect(out.record.lastStatus).toBe('no_answer');
    expect(out.rows).toHaveLength(0);
    expectRhythm(out, POLL_MS);
    expectReadOnly(out);
  }, 30_000);

  it('a late answer that lands while a poll waits: the poll still gets its own', async () => {
    // Every answer takes 300 ms. The read starts just before the next poll
    // is due, so that poll waits for the read's time-out (1 s here); the
    // late answer (300 + 850 ms) then lands in the middle of that poll's
    // wait: 150 ms after the poll went out, 150 ms before its own answer.
    // (With FAST_OPTS' 400 ms a poll answered in 300 ms had only 100 ms to
    // spare and failed now and then on a busy test machine.)
    const out = await run({
      controlList: CONTROL_LIST,
      responseDelayMs: 300,
      controlListDelayMs: 850,
      readTimeoutMs: 1000,
      readAfterPollMs: 2100,
    });
    expect(out.record.lastStatus).toBe('no_answer');
    expectRhythm(out, POLL_MS + 300);
    expectReadOnly(out);
  }, 30_000);

  it('a late answer that comes in one piece with the poll answer: the poll still gets its own', async () => {
    // The battery holds the answer to the read until the poll queued
    // behind it, then sends both in one write.
    const out = await run({
      controlList: CONTROL_LIST,
      controlListWithNext: true,
      readAfterPollMs: 1700,
    });
    expect(out.record.lastStatus).toBe('no_answer');
    expect(out.rows).toHaveLength(0);
    expectRhythm(out, POLL_MS);
    expectReadOnly(out);
  }, 30_000);

  it('a battery that drops off the network: no read while the polls fail, one read after a good poll', async () => {
    const sim = await AeccSimulator.start({
      scenario,
      port: 0,
      refuseSecondConnection: true,
      controlList: CONTROL_LIST,
    });
    const session = new AeccSession({
      host: '127.0.0.1',
      port: sim.port,
      brand: 'sunpura',
      limits: { maxChargeW: 2400, maxDischargeW: 800 },
      scheduler: systemScheduler,
      pollIntervalMs: POLL_MS,
      verifyIntervalMs: 0,
      ...FAST_OPTS,
    });
    // The watch on its own timer, a thousand times faster: its 2 minutes
    // are 120 ms, a retry 60 ms, an hour 3.6 s.
    const SPEED = 1000;
    const base = Date.now();
    const fast: Scheduler = {
      setTimeout: (fn, ms) => setTimeout(fn, ms / SPEED),
      clearTimeout: handle => clearTimeout(handle as NodeJS.Timeout),
      now: () => base + (Date.now() - base) * SPEED,
    };
    // A zone where it is about noon now, so the fast clock (± 3 hours in
    // this test) never reaches the read after midnight.
    const offset = 12 - new Date(base).getUTCHours();
    const zone = `Etc/GMT${offset >= 0 ? '-' : '+'}${Math.abs(offset)}`;
    // Each read with the poll state the session had when it went out.
    const reads: { failedPolls: number; available: boolean }[] = [];
    const watched = {
      get snapshot() {
        return session.snapshot;
      },
      readControlList: (names: readonly string[]) => {
        const s = session.snapshot;
        reads.push({
          failedPolls: s.consecutiveFailedPolls,
          available: s.available,
        });
        return session.readControlList(names);
      },
    };
    const kept = new Map<string, unknown>();
    const watch = new ControlWatch({
      key: 'bat-sim',
      scheduler: fast,
      store: {
        controlWatch: key => kept.get(key),
        setControlWatch: (key, record) => kept.set(key, record),
      },
      session: () => watched,
      database: () => null,
      timeZone: () => zone,
      log: () => undefined,
      error: () => undefined,
    });
    const unsubscribe = session.subscribe(e => {
      if (e.type === 'snapshot') watch.observe();
    });
    try {
      await session.start();
      expect(session.snapshot.lastGoodPollAtMs).not.toBeNull();
      // The battery drops off; a poll fails, the session is still
      // "available" (five failed polls make it unavailable).
      sim.setOffline(true);
      await waitFor(() => session.snapshot.consecutiveFailedPolls >= 1, 8_000);
      expect(session.snapshot.available).toBe(true);
      watch.start();
      // The read is due 120 ms later; the battery stays away two more polls.
      await waitFor(() => session.snapshot.consecutiveFailedPolls >= 2, 8_000);
      await sleep(500);
      expect(reads).toEqual([]);
      const listBefore = sim.requests.filter(
        r => (r.parsed as Req).Get === 'EnergycontrolparametersList'
      ).length;
      expect(listBefore).toBe(0);
      // Back: the first good poll lets the read go out, once.
      sim.setOffline(false);
      await waitFor(() => reads.length >= 1, 10_000, 5);
      await waitFor(
        () =>
          (kept.get('bat-sim') as ControlWatchRecord | undefined) !== undefined,
        3_000,
        5
      );
      for (const r of reads) {
        expect(r.failedPolls).toBe(0);
        expect(r.available).toBe(true);
      }
      expect(readControlWatch(kept.get('bat-sim')).lastStatus).toBe('ok');
      // The polls go on after the read without failing.
      const polls = (): number =>
        sim.requests.filter(r => (r.parsed as Req).Get === 'EnergyParameter')
          .length;
      const after = polls();
      await waitFor(() => polls() >= after + 1, 5_000, 5);
      expect(session.snapshot.consecutiveFailedPolls).toBe(0);
      // Read only, and never two connections at once.
      expect(reads).toHaveLength(1);
      expect(sim.refusedConnections).toBe(0);
      expect(sim.requests.some(r => (r.parsed as Req).Set)).toBe(false);
      expect(Object.fromEntries(sim.registers)).toEqual(scenario.registers);
    } finally {
      unsubscribe();
      watch.stop();
      await session.stop();
      await sim.stop();
    }
  }, 30_000);

  it('the battery device runs it by itself: first read after the start delay, kept for Hulp, Systeem, nothing written', async () => {
    const sim = await AeccSimulator.start({
      scenario,
      port: 0,
      refuseSecondConnection: true,
      controlList: CONTROL_LIST,
    });
    const values: Record<string, unknown> = {};
    const store = new DiagStore(() => ({
      get: key => values[key],
      set: (key, value) => {
        values[key] = structuredClone(value);
      },
    }));
    // Waits in the device are 50 times shorter: 2 minutes is 2.4 s.
    const device = await startDevice(sim.port, { diag: store });
    try {
      const listReads = (): number =>
        sim.requests.filter(
          r => (r.parsed as Req).Get === 'EnergycontrolparametersList'
        ).length;
      await sleep(1500);
      expect(listReads()).toBe(0);
      await waitFor(() => listReads() === 1, 8_000, 20);
      await waitFor(
        () =>
          (
            values[DIAG_KEYS.controlWatch] as
              Record<string, unknown> | undefined
          )?.[Object.keys(store.devices())[0] ?? ''] !== undefined,
        3_000,
        20
      );
      const key = Object.keys(store.devices())[0]!;
      const record = readControlWatch(store.controlWatch(key));
      expect(record.lastStatus).toBe('ok');
      expect(record.changes).toHaveLength(1);
      expect(JSON.stringify(values)).not.toContain('SECRET');
      expect(sim.connections).toBe(1);
      expect(sim.requests.some(r => (r.parsed as Req).Set)).toBe(false);
      // Deleting the device stops it and removes its record.
      await (device as unknown as { onDeleted(): Promise<void> }).onDeleted();
      expect(store.controlWatch(key)).toBeUndefined();
    } finally {
      await device.onUninit();
      await sim.stop();
    }
  }, 30_000);
});
