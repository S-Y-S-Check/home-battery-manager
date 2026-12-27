import { describe, expect, it } from 'vitest';
import {
  appFaults,
  PLAN_LATE_MS,
  REC_LATE_MS,
  type FaultInput,
  type PlanSeen,
  type RecorderBrief,
} from './app-faults';

/** 0.6.9: what is wrong with the app itself, and above all what is not. */

const MIN = 60_000;
const NOW = Date.parse('2026-12-23T12:00:00Z');
const ago = (min: number): number => NOW - min * MIN;
const s = (ms: number): number => ms / 1000;

const REC: RecorderBrief = {
  startedAt: ago(600),
  storageError: null,
  enabled: true,
  offMs: null,
  lastTs: s(ago(1)),
  lastGoodTs: s(ago(1)),
};
const PLAN: PlanSeen = {
  lastRunAt: ago(3),
  lastOkAt: ago(3),
  lastError: null,
};
const faults = (
  rec: Partial<RecorderBrief> | null = {},
  plan: Partial<PlanSeen> | null = {},
  mode: FaultInput['mode'] = 'live'
) =>
  appFaults({
    nowMs: NOW,
    mode,
    recorder: rec && { ...REC, ...rec },
    plan: plan && { ...PLAN, ...plan },
  });
const codes = (...a: Parameters<typeof faults>): string[] =>
  faults(...a).map(f => f.code);

describe('no fault', () => {
  it('all well, in every mode', () => {
    for (const mode of ['off', 'shadow', 'live'] as const)
      expect(faults({}, {}, mode)).toEqual([]);
  });

  it('just started: no minute, no plan, whatever fails', () => {
    const rec = { startedAt: ago(9), lastTs: null, lastGoodTs: null };
    const plan = { lastRunAt: null, lastOkAt: null };
    expect(faults(rec, plan)).toEqual([]);
    expect(faults(rec, { ...plan, lastRunAt: ago(1), lastError: 'x' })).toEqual(
      []
    );
    expect(faults(rec, null)).toEqual([]);
    // The recorder is not there yet, or has not started.
    expect(faults(null, plan)).toEqual([]);
    expect(faults({ ...rec, startedAt: null }, plan)).toEqual([]);
  });

  it('a missed minute, a minute that failed, one failed plan run', () => {
    expect(faults({ lastTs: s(ago(14)), lastGoodTs: s(ago(14)) })).toEqual([]);
    expect(faults({ lastGoodTs: s(ago(14)) })).toEqual([]);
    expect(faults({}, { lastOkAt: ago(19), lastError: 'x' })).toEqual([]);
  });

  it('the wait for the first full day (a new user), for days', () => {
    expect(
      faults(
        {},
        { lastOkAt: null, lastError: 'nog geen', errorCode: 'profile_wait' }
      )
    ).toEqual([]);
  });

  it('switched on again after hours: from that moment on', () => {
    const old = { lastTs: s(ago(300)), lastGoodTs: s(ago(300)) };
    expect(codes(old)).toEqual(['rec_old']);
    expect(codes({ ...old, offMs: ago(2) })).toEqual([]);
    // The same for the plan after a time on Uit.
    const plan = { lastOkAt: ago(300), lastRunAt: ago(1) };
    expect(codes({}, plan)).toEqual(['plan']);
    expect(codes({}, { ...plan, lastOffAt: ago(6) })).toEqual([]);
    expect(codes({}, plan, 'off')).toEqual([]);
  });
});

describe('a fault', () => {
  it('recording stopped: from 15 minutes on, with the last minute', () => {
    const at = (ms: number) =>
      faults({ lastTs: s(NOW - ms), lastGoodTs: s(NOW - ms) });
    expect(at(REC_LATE_MS)).toEqual([]);
    expect(at(REC_LATE_MS + 1000)).toEqual([
      {
        code: 'rec_old',
        bad: true,
        sinceMs: NOW - REC_LATE_MS - 1000,
        text: null,
      },
    ]);
  });

  it('every device fails: from the last good minute', () => {
    expect(faults({ lastGoodTs: s(ago(40)) })).toEqual([
      { code: 'rec_failed', bad: true, sinceMs: ago(40), text: null },
    ]);
    // Never a good one since the start.
    expect(faults({ lastGoodTs: null })).toMatchObject([
      { code: 'rec_failed', sinceMs: null },
    ]);
  });

  it('not one minute since the start', () => {
    const rec = { lastTs: null, lastGoodTs: null };
    expect(codes({ ...rec, startedAt: ago(15) })).toEqual([]);
    expect(faults({ ...rec, startedAt: ago(16) })).toMatchObject([
      { code: 'rec_none', bad: true, sinceMs: null },
    ]);
  });

  it('recording switched off: said, but calm', () => {
    expect(faults({ enabled: false, lastTs: null, lastGoodTs: null })).toEqual([
      { code: 'rec_off', bad: false, sinceMs: null, text: null },
    ]);
  });

  it('the storage is broken: at once, and only that', () => {
    expect(
      faults(
        { storageError: 'open: disk full', lastTs: null, startedAt: ago(1) },
        { lastOkAt: null, lastError: 'database niet gestart' }
      )
    ).toEqual([
      { code: 'store', bad: true, sinceMs: null, text: 'open: disk full' },
    ]);
  });

  it('the plan fails after an earlier good one: from 20 minutes on', () => {
    const plan = {
      lastRunAt: ago(1),
      lastError: 'accu-apparaat niet gevonden',
    };
    const at = (ms: number) => faults({}, { ...plan, lastOkAt: NOW - ms });
    expect(at(PLAN_LATE_MS)).toEqual([]);
    expect(at(PLAN_LATE_MS + 1)).toEqual([
      {
        code: 'plan',
        bad: true,
        sinceMs: NOW - PLAN_LATE_MS - 1,
        text: 'accu-apparaat niet gevonden',
      },
    ]);
  });

  it('no prices: said, never as a fault, and without the raw error', () => {
    for (const plan of [
      { lastError: 'prijzen: GET /api/x: HTTP 500', errorCode: 'no_prices' },
      { lastError: null, pricesShort: true }, // an empty plan
    ] as const) {
      expect(faults({}, { ...plan, lastOkAt: ago(19) })).toEqual([]);
      expect(faults({}, { ...plan, lastOkAt: ago(600) })).toEqual([
        { code: 'prices', bad: false, sinceMs: ago(600), text: null },
      ]);
    }
  });

  it('Homey itself gives nothing: one line, not two', () => {
    const down = 'GET /api/manager/devices/device: HTTP 503';
    const rec = { lastGoodTs: s(ago(40)) };
    expect(faults(rec, { lastOkAt: ago(42), lastError: down })).toEqual([
      { code: 'homey', bad: true, sinceMs: ago(40), text: null },
    ]);
    // Two causes stay two lines.
    expect(codes(rec, { lastOkAt: ago(42), lastError: 'x' })).toEqual([
      'rec_failed',
      'plan',
    ]);
    expect(codes({}, { lastOkAt: ago(42), lastError: down })).toEqual(['plan']);
  });

  it('no run comes any more, without an error', () => {
    expect(faults({}, { lastRunAt: ago(60), lastOkAt: ago(60) })).toMatchObject(
      [{ code: 'plan', bad: true, sinceMs: ago(60), text: null }]
    );
  });

  it('never a plan since the start: a fault, or a step still to do', () => {
    const none = { lastRunAt: ago(1), lastOkAt: null };
    expect(faults({}, { ...none, lastError: 'x' })).toMatchObject([
      { code: 'plan', bad: true, sinceMs: null, text: 'x' },
    ]);
    expect(faults({}, null)).toMatchObject([{ code: 'plan', bad: true }]);
    // No sources chosen yet: "Begin hier" asks for it, so not red.
    expect(
      faults({}, { ...none, lastError: 'geen', errorCode: 'no_sources' })
    ).toMatchObject([{ code: 'plan', bad: false }]);
  });
});

describe('another storage layer than the history is in', () => {
  const moved = (from: 1 | 3, to: 1 | 3, error: string | null) => ({
    layerMoved: { from, to, sinceMs: ago(5), error },
  });

  it("files instead of the database: at once, red, with SQLite's words", () => {
    expect(faults(moved(1, 3, 'database is locked'))).toEqual([
      {
        code: 'store_files',
        bad: true,
        sinceMs: ago(5),
        text: 'database is locked',
      },
    ]);
    // The app works on: what else is wrong is told as well.
    expect(
      codes({ ...moved(1, 3, 'x'), enabled: false }, {}, 'shadow')
    ).toEqual(['store_files', 'rec_off']);
  });

  it('a database instead of files: calm', () => {
    expect(faults(moved(3, 1, null))).toEqual([
      { code: 'store_new', bad: false, sinceMs: ago(5), text: null },
    ]);
  });

  it('on its own layer: nothing', () => {
    expect(faults({ layerMoved: null })).toEqual([]);
  });
});

describe('Homey that does not give its address or token (0.6.9)', () => {
  it('is the one line about Homey', () => {
    expect(
      codes(
        { lastGoodTs: s(ago(60)) },
        {
          lastOkAt: ago(60),
          lastError: 'token of Homey: no answer within 10 s',
        }
      )
    ).toEqual(['homey']);
  });
});
