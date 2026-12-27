import { describe, expect, it } from 'vitest';
import { interlock } from '../ems/steer';
import { startingNow, steerNow, type SteerSeen } from './steer-now';

/** 0.6.9: does the app steer now, and if not, what does it wait for. */

const lock = (over: object) =>
  interlock({
    otherSwitch: false,
    noOtherEms: true,
    batteryReady: true,
    ...over,
  });
const seen = (live: object, lastRunAt: number | null = 1): SteerSeen => ({
  lastRunAt,
  steer: { live },
});
const nothing = { steers: false, waits: null, why: null, sinceMs: null };

describe('steerNow', () => {
  it('Uit and Schaduw: does not steer, waits for nothing', () => {
    // Also in the moment before the battery is handed back.
    const s = seen({ active: true });
    expect(steerNow('off', s)).toEqual({ mode: 'off', ...nothing });
    expect(steerNow('shadow', s)).toEqual({ mode: 'shadow', ...nothing });
  });

  it('Live that steers', () => {
    expect(
      steerNow('live', seen({ active: true, interlock: lock({}) }))
    ).toEqual({ mode: 'live', ...nothing, steers: true });
  });

  it('Live without a plan: the battery runs itself', () => {
    const open = { active: true, interlock: lock({}) };
    const plan = { mode: 'live', ...nothing, waits: 'plan' };
    expect(steerNow('live', { ...seen(open), lastError: 'x' })).toEqual(plan);
    expect(
      steerNow('live', { ...seen(open), last: { safe: 'horizon 4 < 8' } })
    ).toEqual(plan);
    // After a restart, and not one plan yet.
    expect(
      steerNow('live', {
        ...seen({ active: false, interlock: { ok: false, reasons: [] } }),
        lastError: 'x',
      })
    ).toEqual(plan);
    // Out of reach goes first: the battery keeps its last order then.
    expect(
      steerNow('live', {
        ...seen({ active: true, awaySince: 77 }),
        lastError: 'x',
      })
    ).toMatchObject({ waits: 'battery' });
  });

  it('just started: no plan run yet, or not even the part that plans', () => {
    const none = { ok: false, reasons: [] };
    for (const s of [
      null,
      undefined,
      {},
      { lastRunAt: null, steer: null },
      seen({ active: false, interlock: none }, null),
    ]) {
      expect(steerNow('live', s)).toEqual({
        mode: 'live',
        ...nothing,
        waits: 'start',
      });
    }
  });

  it('the battery away: since when, or not known since when', () => {
    expect(
      steerNow('live', seen({ active: true, awaySince: 77 }))
    ).toMatchObject({ steers: false, waits: 'battery', sinceMs: 77 });
    expect(
      steerNow(
        'live',
        seen({ active: false, interlock: lock({ batteryReady: false }) })
      )
    ).toMatchObject({ waits: 'battery', sinceMs: null, why: null });
  });

  it('the safety lock: with its reasons, or without one', () => {
    const l = lock({ otherSwitch: true, batteryReady: false });
    expect(
      steerNow('live', seen({ active: false, interlock: l }))
    ).toMatchObject({ waits: 'lock', why: l.reasons.join('; ') });
    // A status of before 0.6.0 has no codes: its words are said.
    expect(
      steerNow(
        'live',
        seen({ active: false, interlock: { ok: false, reasons: ['x'] } })
      )
    ).toMatchObject({ waits: 'lock', why: 'x' });
    // Open, and still not steering (the first runs failed).
    expect(
      steerNow('live', seen({ active: false, interlock: lock({}) }))
    ).toMatchObject({ waits: 'lock', why: null });
  });
});

describe('startingNow', () => {
  it('only in Live, only until the first run', () => {
    expect(startingNow('live', null)).toBe(true);
    expect(startingNow('live', { lastRunAt: null })).toBe(true);
    expect(startingNow('live', { lastRunAt: 5 })).toBe(false);
    expect(startingNow('shadow', null)).toBe(false);
    expect(startingNow('off', { lastRunAt: null })).toBe(false);
    expect(startingNow(null, null)).toBe(false);
  });
});
