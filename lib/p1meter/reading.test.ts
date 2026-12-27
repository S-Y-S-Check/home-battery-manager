import { describe, expect, it } from 'vitest';
import sample from '../../test/fixtures/p1meter-smeter.json';
import {
  baselineFromStored,
  capabilityValues,
  emptyCounters,
  initialJudgeState,
  judgeReading,
  P1_COUNTER_TOLERANCE_KWH,
  P1_COUNTERS,
  P1_MAX_POWER_W,
  P1_REBASE_AFTER_FRAMES,
  P1_REBASE_AFTER_MS,
  parseP1Frame,
  phaseCapabilitiesToAdd,
  type P1JudgeState,
  type P1Reading,
} from './reading';

// A deep copy of the recorded answer with some status fields replaced.
function frame(status: Record<string, unknown> = {}): unknown {
  const copy = JSON.parse(JSON.stringify(sample)) as {
    device: { status: Record<string, unknown> };
  };
  Object.assign(copy.device.status, status);
  return copy;
}

function reading(raw: unknown): P1Reading {
  const result = parseP1Frame(raw);
  if (!result.ok) throw new Error(`unexpected parse failure ${result.reason}`);
  return result.frame.reading;
}

const T0 = Date.UTC(2026, 11, 17, 12, 0, 0);
const S10 = 10_000;

describe('parseP1Frame', () => {
  it('reads the recorded answer of the meter', () => {
    const result = parseP1Frame(sample);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.frame.reading).toEqual({
      powerW: 3,
      phasesW: [3, 0, 0],
      counters: {
        consumed: 26867.448,
        returned: 4500.719,
        consumedT1: 13482.629,
        consumedT2: 13384.819,
        producedT1: 1211.021,
        producedT2: 3289.698,
      },
    });
    expect(result.frame.serial).toBe('TEST-SN-0001');
  });

  it('keeps export negative', () => {
    expect(reading(frame({ total_power: -1234 })).powerW).toBe(-1234);
  });

  it('needs device.status.total_power as a number', () => {
    for (const raw of [
      null,
      undefined,
      'text',
      42,
      [],
      {},
      { device: null },
      { device: { status: null } },
      { device: { status: [] } },
      { device: { status: {} } },
      frame({ total_power: '3' }),
      frame({ total_power: null }),
      frame({ total_power: undefined }),
    ]) {
      expect(parseP1Frame(raw)).toEqual({ ok: false, reason: 'not_a_meter' });
    }
  });

  it('rejects an impossible total power', () => {
    expect(parseP1Frame(frame({ total_power: P1_MAX_POWER_W + 1 }))).toEqual({
      ok: false,
      reason: 'bad_power',
    });
    expect(parseP1Frame(frame({ total_power: -P1_MAX_POWER_W - 1 }))).toEqual({
      ok: false,
      reason: 'bad_power',
    });
  });

  it('treats a missing or non-numeric phase as absent', () => {
    const raw = frame({ lb_power: 'NULL', lc_power: undefined });
    expect(reading(raw).phasesW).toEqual([3, null, null]);
  });

  it('rejects the whole frame on an impossible phase value', () => {
    expect(parseP1Frame(frame({ la_power: 1e9 }))).toEqual({
      ok: false,
      reason: 'bad_phase',
    });
  });

  it('treats a missing counter as absent', () => {
    const raw = frame({ Positive_total_electric: undefined });
    expect(reading(raw).counters.consumed).toBeNull();
    expect(reading(raw).counters.returned).toBe(4500.719);
  });

  it('rejects the whole frame on a negative or absurd counter', () => {
    for (const value of [-0.001, 1e12]) {
      expect(parseP1Frame(frame({ Reverse_total_electric: value }))).toEqual({
        ok: false,
        reason: 'bad_counter',
      });
    }
  });

  it('accepts a counter of exactly 0 (a new meter)', () => {
    expect(
      reading(frame({ Off_peak_Reverse_electric: 0 })).counters.producedT1
    ).toBe(0);
  });

  it('keeps no serial when the meter sends none, an empty one or "NULL"', () => {
    for (const sn of [undefined, '', '  ', 'NULL', 'null', 12]) {
      const raw = frame();
      (raw as { device: Record<string, unknown> }).device.sn = sn;
      const result = parseP1Frame(raw);
      expect(result.ok && result.frame.serial).toBeNull();
    }
  });
});

describe('judgeReading', () => {
  function accept(state: P1JudgeState, r: P1Reading, at: number) {
    const judged = judgeReading(state, r, at);
    expect(judged.verdict).toBe('accept');
    return judged.state;
  }

  it('accepts the first frame', () => {
    const judged = judgeReading(initialJudgeState(), reading(sample), T0);
    expect(judged.verdict).toBe('accept');
    expect(judged.problem).toBeNull();
    expect(judged.state.baseline.consumed).toEqual({
      kWh: 26867.448,
      atMs: T0,
    });
  });

  it('accepts counters that rise at a believable pace', () => {
    let state = accept(initialJudgeState(), reading(sample), T0);
    state = accept(
      state,
      reading(frame({ Positive_total_electric: 26867.5 })),
      T0 + S10
    );
    expect(state.baseline.consumed?.kWh).toBe(26867.5);
  });

  it('accepts a counter a little lower than before (rounding)', () => {
    const state = accept(initialJudgeState(), reading(sample), T0);
    const lower = 26867.448 - P1_COUNTER_TOLERANCE_KWH / 2;
    accept(state, reading(frame({ Positive_total_electric: lower })), T0 + S10);
  });

  it('rejects a counter that went down', () => {
    const state = accept(initialJudgeState(), reading(sample), T0);
    const judged = judgeReading(
      state,
      reading(frame({ Reverse_total_electric: 4500.6 })),
      T0 + S10
    );
    expect(judged.verdict).toBe('reject');
    expect(judged.problem).toBe('counter_dropped');
    // The last good values stay the reference.
    expect(judged.state.baseline).toEqual(state.baseline);
  });

  it('rejects a counter that rose faster than any home can use', () => {
    const state = accept(initialJudgeState(), reading(sample), T0);
    const judged = judgeReading(
      state,
      reading(frame({ Positive_total_electric: 26900 })),
      T0 + S10
    );
    expect(judged.verdict).toBe('reject');
    expect(judged.problem).toBe('counter_jumped');
  });

  it('allows a larger rise after a longer gap', () => {
    const state = accept(initialJudgeState(), reading(sample), T0);
    // 10 kWh in one hour is 10 kW on average: plausible.
    accept(
      state,
      reading(frame({ Positive_total_electric: 26877.448 })),
      T0 + 3_600_000
    );
  });

  it('keeps checking a counter that was missing in one frame', () => {
    let state = accept(initialJudgeState(), reading(sample), T0);
    state = accept(
      state,
      reading(frame({ Positive_total_electric: undefined })),
      T0 + S10
    );
    const judged = judgeReading(
      state,
      reading(frame({ Positive_total_electric: 100 })),
      T0 + 2 * S10
    );
    expect(judged.verdict).toBe('reject');
  });

  it('does not let one garbage frame poison the reference', () => {
    let state = accept(initialJudgeState(), reading(sample), T0);
    const garbage = judgeReading(
      state,
      reading(frame({ Positive_total_electric: 99_999 })),
      T0 + S10
    );
    expect(garbage.verdict).toBe('reject');
    state = accept(garbage.state, reading(sample), T0 + 2 * S10);
    expect(state.suspect).toBeNull();
    expect(state.suspectCount).toBe(0);
  });

  it('takes new values once they hold for long enough (meter replaced)', () => {
    let state = accept(initialJudgeState(), reading(sample), T0);
    let at = T0;
    let kWh = 12.5;
    for (let i = 1; i < P1_REBASE_AFTER_FRAMES; i++) {
      at += S10;
      kWh += 0.001;
      const judged = judgeReading(
        state,
        reading(frame({ Positive_total_electric: kWh })),
        at
      );
      expect(judged.verdict).toBe('reject');
      expect(judged.state.suspectCount).toBe(i);
      state = judged.state;
    }
    at += S10;
    kWh += 0.001;
    const judged = judgeReading(
      state,
      reading(frame({ Positive_total_electric: kWh })),
      at
    );
    expect(judged.verdict).toBe('rebase');
    expect(judged.problem).toBe('counter_dropped');
    expect(judged.state.baseline.consumed).toEqual({ kWh, atMs: at });
    expect(judged.state.suspect).toBeNull();
  });

  it('never takes over counters that all read 0 (reader without telegram)', () => {
    const zero = frame({
      Positive_total_electric: 0,
      Reverse_total_electric: 0,
      Off_peak_Positive_electric: 0,
      Flat_section_Positive_electric: 0,
      Off_peak_Reverse_electric: 0,
      Flat_section_Reverse_electric: 0,
    });
    let state = accept(initialJudgeState(), reading(sample), T0);
    let at = T0;
    // An hour of zeros: far past the 30 frames of a replaced meter.
    for (let i = 0; i < 360; i++) {
      at += S10;
      const judged = judgeReading(state, reading(zero), at);
      expect(judged.verdict).toBe('reject');
      state = judged.state;
    }
    expect(state.baseline.consumed?.kWh).toBe(26867.448);
    // The reader recovers: the real totals are accepted at once.
    expect(judgeReading(state, reading(sample), at + S10).verdict).toBe(
      'accept'
    );
  });

  it('0.6.9: nor as the very first frame, together with 0 W', () => {
    const zeros = {
      total_power: 0,
      la_power: 0,
      Positive_total_electric: 0,
      Reverse_total_electric: 0,
      Off_peak_Positive_electric: 0,
      Flat_section_Positive_electric: 0,
      Off_peak_Reverse_electric: 0,
      Flat_section_Reverse_electric: 0,
    };
    let state = initialJudgeState();
    for (let i = 0; i < 360; i++) {
      const judged = judgeReading(state, reading(frame(zeros)), T0 + i * S10);
      expect(judged).toMatchObject({ verdict: 'reject', problem: 'all_zero' });
      state = judged.state;
    }
    // The telegram comes: the real totals at once, not five minutes later.
    expect(judgeReading(state, reading(sample), T0 + 360 * S10).verdict).toBe(
      'accept'
    );
    // A new smart meter, or one without counters, that measures power.
    for (const other of [
      { ...zeros, total_power: 12 },
      { ...zeros, Positive_total_electric: 0.001 },
      Object.fromEntries(Object.keys(zeros).map(k => [k, 'NULL'])),
    ]) {
      const f = reading(
        frame({ ...other, total_power: other.total_power === 12 ? 12 : 0 })
      );
      expect(judgeReading(initialJudgeState(), f, T0).verdict).toBe('accept');
    }
    // Restored after a restart: as before.
    const restored = initialJudgeState({ consumed: { kWh: 0, atMs: null } });
    expect(judgeReading(restored, reading(frame(zeros)), T0).verdict).toBe(
      'accept'
    );
  });

  it('still takes over a new meter once it has counted its first Wh', () => {
    const counters = (consumed: number): unknown =>
      frame({
        Positive_total_electric: consumed,
        Reverse_total_electric: 0,
        Off_peak_Positive_electric: consumed,
        Flat_section_Positive_electric: 0,
        Off_peak_Reverse_electric: 0,
        Flat_section_Reverse_electric: 0,
      });
    let state = accept(initialJudgeState(), reading(sample), T0);
    let at = T0;
    for (let i = 0; i < P1_REBASE_AFTER_FRAMES + 5; i++) {
      at += S10;
      const judged = judgeReading(state, reading(counters(0)), at);
      expect(judged.verdict).toBe('reject');
      state = judged.state;
    }
    at += S10;
    const judged = judgeReading(state, reading(counters(0.001)), at);
    expect(judged.verdict).toBe('rebase');
    expect(judged.state.baseline.consumed).toEqual({ kWh: 0.001, atMs: at });
  });

  it('does not rebase on garbage that keeps changing', () => {
    let state = accept(initialJudgeState(), reading(sample), T0);
    let at = T0;
    for (let i = 0; i < P1_REBASE_AFTER_FRAMES * 2; i++) {
      at += S10;
      // Alternates far up and far down: never two alike in a row.
      const value = i % 2 === 0 ? 5 : 90_000_000;
      const judged = judgeReading(
        state,
        reading(frame({ Positive_total_electric: value })),
        at
      );
      expect(judged.verdict).toBe('reject');
      state = judged.state;
    }
  });
});

describe('baselineFromStored', () => {
  it('restores numeric counters without a time', () => {
    const stored: Record<string, unknown> = {
      'meter_power.consumed': 26867.448,
      'meter_power.returned': null,
      'meter_power.consumed.t1': 'x',
      'meter_power.consumed.t2': -1,
    };
    expect(baselineFromStored(id => stored[id])).toEqual({
      consumed: { kWh: 26867.448, atMs: null },
    });
  });

  it('notices a garbage first frame after a restart', () => {
    const state = initialJudgeState(
      baselineFromStored(id =>
        id === 'meter_power.consumed' ? 26867.448 : undefined
      )
    );
    const judged = judgeReading(
      state,
      reading(frame({ Positive_total_electric: 3 })),
      T0
    );
    expect(judged.verdict).toBe('reject');
  });

  it('applies no pace limit to a restored value (its time is unknown)', () => {
    const state = initialJudgeState(
      baselineFromStored(id =>
        id === 'meter_power.consumed' ? 26000 : undefined
      )
    );
    expect(judgeReading(state, reading(sample), T0).verdict).toBe('accept');
  });
});

describe('capabilityValues', () => {
  it('maps the recorded answer onto the HomeWizard-style capability ids', () => {
    expect(capabilityValues(reading(sample))).toEqual([
      { id: 'measure_power', value: 3 },
      { id: 'measure_power.l1', value: 3 },
      { id: 'measure_power.l2', value: 0 },
      { id: 'measure_power.l3', value: 0 },
      { id: 'meter_power.consumed', value: 26867.448 },
      { id: 'meter_power.returned', value: 4500.719 },
      { id: 'meter_power.consumed.t1', value: 13482.629 },
      { id: 'meter_power.consumed.t2', value: 13384.819 },
      { id: 'meter_power.produced.t1', value: 1211.021 },
      { id: 'meter_power.produced.t2', value: 3289.698 },
    ]);
  });

  it('leaves out what the meter did not send', () => {
    const r: P1Reading = {
      powerW: -50,
      phasesW: [null, null, null],
      counters: emptyCounters(),
    };
    expect(capabilityValues(r)).toEqual([{ id: 'measure_power', value: -50 }]);
  });

  it('lists every counter once', () => {
    const ids = P1_COUNTERS.map(c => c.capability);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('phaseCapabilitiesToAdd', () => {
  it('adds a phase only once it reports something other than 0', () => {
    expect(phaseCapabilitiesToAdd(reading(sample), () => false)).toEqual([
      'measure_power.l1',
    ]);
    expect(
      phaseCapabilitiesToAdd(
        reading(frame({ lb_power: -20, lc_power: 5 })),
        () => false
      )
    ).toEqual(['measure_power.l1', 'measure_power.l2', 'measure_power.l3']);
  });

  it('does not add what the device already has', () => {
    expect(
      phaseCapabilitiesToAdd(
        reading(frame({ lb_power: 7 })),
        id => id === 'measure_power.l1'
      )
    ).toEqual(['measure_power.l2']);
  });

  it('adds nothing for phases the meter does not send', () => {
    expect(
      phaseCapabilitiesToAdd(
        reading(frame({ la_power: 'NULL', lb_power: undefined })),
        () => false
      )
    ).toEqual([]);
  });
});

describe('parseP1Frame: details (0.5.1)', () => {
  it('reads the DSMR version, the currents and no voltage from the recorded answer', () => {
    const result = parseP1Frame(sample);
    if (!result.ok) throw new Error('fixture does not parse');
    expect(result.frame.details).toEqual({
      meterVersion: '4.2',
      currentsA: [1, 0, 0],
      // 0 V is what this meter sends when it does not know the voltage.
      voltagesV: [null, null, null],
    });
  });

  it('reads a voltage that is really there', () => {
    const result = parseP1Frame(frame({ la_voltage: 231.4, lb_voltage: 0 }));
    if (!result.ok) throw new Error('unexpected parse failure');
    expect(result.frame.details.voltagesV).toEqual([231.4, null, null]);
  });

  it('drops an unbelievable extra value without rejecting the frame', () => {
    const result = parseP1Frame(
      frame({
        la_current: 1e6,
        lb_current: 'NULL',
        lc_current: Number.NaN,
        la_voltage: 2301,
        lb_voltage: -230,
        Meter_version: 'NULL',
      })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.frame.details).toEqual({
      meterVersion: null,
      currentsA: [null, null, null],
      voltagesV: [null, null, null],
    });
    expect(result.frame.reading.powerW).toBe(3);
  });

  it('keeps a negative current (a meter that signs it)', () => {
    const result = parseP1Frame(frame({ la_current: -6 }));
    if (!result.ok) throw new Error('unexpected parse failure');
    expect(result.frame.details.currentsA[0]).toBe(-6);
  });

  it('takes a version sent as a number, and refuses a long or odd text', () => {
    const version = (v: unknown): string | null => {
      const result = parseP1Frame(frame({ Meter_version: v }));
      return result.ok ? result.frame.details.meterVersion : 'failed';
    };
    expect(version(5)).toBe('5');
    expect(version(' 5.0 ')).toBe('5.0');
    expect(version('50')).toBe('50');
    expect(version('5.0; drop table')).toBeNull();
    expect(version('123456789')).toBeNull();
    expect(version(undefined)).toBeNull();
  });
});

describe('judgeReading: a rebase takes time, not only frames (0.5.1)', () => {
  function accept(state: P1JudgeState, r: P1Reading, at: number) {
    const judged = judgeReading(state, r, at);
    expect(judged.verdict).toBe('accept');
    return judged.state;
  }

  // Frames every second (DSMR 5, or "Leesinterval" 1 s): 30 frames are half
  // a minute, too short to call a meter replaced.
  it('does not rebase on 30 frames within half a minute', () => {
    let state = accept(initialJudgeState(), reading(sample), T0);
    let at = T0;
    let kWh = 12.5;
    for (let i = 0; i < P1_REBASE_AFTER_FRAMES * 4; i++) {
      at += 1_000;
      kWh += 0.0001;
      const judged = judgeReading(
        state,
        reading(frame({ Positive_total_electric: kWh })),
        at
      );
      expect(judged.verdict).toBe('reject');
      state = judged.state;
    }
  });

  it('rebases once the new values held for P1_REBASE_AFTER_MS', () => {
    let state = accept(initialJudgeState(), reading(sample), T0);
    let at = T0;
    let verdict = 'reject';
    let frames = 0;
    while (verdict === 'reject' && frames < 1_000) {
      at += 1_000;
      frames += 1;
      const judged = judgeReading(
        state,
        reading(frame({ Positive_total_electric: 12.5 })),
        at
      );
      verdict = judged.verdict;
      state = judged.state;
    }
    expect(verdict).toBe('rebase');
    // The first suspect frame came at T0 + 1 s.
    expect(at - (T0 + 1_000)).toBe(P1_REBASE_AFTER_MS);
  });
});
