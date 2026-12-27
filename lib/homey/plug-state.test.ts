import { describe, expect, it } from 'vitest';
import type { PlugReading } from '../protocol/plugs';
import {
  FRAME_MAX_AGE_MS,
  PLUG_BAD_GRACE_MS,
  PLUG_DATA_MAX_AGE_MS,
  REPLACED_WARNING_MS,
  checkReplacement,
  judgePlug,
  plugUpdates,
  replacementWarningActive,
  type PlugJudgeInput,
} from './plug-state';

const NOW = 1_800_000_000_000;

function plug(over: Partial<PlugReading> = {}): PlugReading {
  return {
    devAddr: 101,
    snHash: 'abcdefabcdef',
    on: true,
    powerW: 35,
    stale: false,
    dataAgeMs: 1000,
    raw: {
      activePower: 35,
      voltage: 2301,
      current: 0.16,
      energy: 1.25,
      ratedPowerW: 3680,
      interconnect: 1,
      thirdParty: 0,
      fansDevType: 4,
    },
    ...over,
  };
}

function input(over: Partial<PlugJudgeInput> = {}): PlugJudgeInput {
  return {
    snapshot: {
      available: true,
      lastGoodPollAtMs: NOW - 2000,
      plugs: [plug()],
    },
    devAddr: 101,
    nowMs: NOW,
    pollIntervalMs: 5000,
    badSinceMs: null,
    ...over,
  };
}

describe('judgePlug', () => {
  it('is ok with the plug of this DevAddr in a fresh frame', () => {
    const verdict = judgePlug(input());
    expect(verdict).toEqual({ kind: 'ok', plug: plug(), badSinceMs: null });
  });

  it('picks the plug by DevAddr, not by position', () => {
    const verdict = judgePlug(
      input({
        devAddr: 120,
        snapshot: {
          available: true,
          lastGoodPollAtMs: NOW,
          plugs: [plug(), plug({ devAddr: 120, powerW: 7 })],
        },
      })
    );
    expect(verdict.kind).toBe('ok');
    expect(verdict.kind === 'ok' && verdict.plug.powerW).toBe(7);
  });

  it('is down at once without a session', () => {
    expect(judgePlug(input({ snapshot: null, badSinceMs: NOW - 5 }))).toEqual({
      kind: 'down',
      reason: 'battery',
      badSinceMs: null,
    });
  });

  it('is down at once when the battery session is unavailable', () => {
    const verdict = judgePlug(
      input({
        snapshot: {
          available: false,
          lastGoodPollAtMs: NOW,
          plugs: [plug()],
        },
      })
    );
    expect(verdict).toEqual({
      kind: 'down',
      reason: 'battery',
      badSinceMs: null,
    });
  });

  it('waits while the battery has sent no frame yet', () => {
    const verdict = judgePlug(
      input({
        snapshot: { available: true, lastGoodPollAtMs: null },
      })
    );
    expect(verdict).toEqual({ kind: 'wait', badSinceMs: null });
  });

  it('is down when the last frame of the battery is too old', () => {
    const old = input({
      snapshot: {
        available: true,
        lastGoodPollAtMs: NOW - FRAME_MAX_AGE_MS - 1,
        plugs: [plug()],
      },
    });
    expect(judgePlug(old)).toEqual({
      kind: 'down',
      reason: 'battery',
      badSinceMs: null,
    });
    // Exactly at the limit is still fresh.
    const edge = input({
      snapshot: {
        available: true,
        lastGoodPollAtMs: NOW - FRAME_MAX_AGE_MS,
        plugs: [plug()],
      },
    });
    expect(judgePlug(edge).kind).toBe('ok');
  });

  it('allows three poll intervals when the battery polls slowly', () => {
    const slow = (ageMs: number): PlugJudgeInput =>
      input({
        pollIntervalMs: 120_000,
        snapshot: {
          available: true,
          lastGoodPollAtMs: NOW - ageMs,
          plugs: [plug()],
        },
      });
    expect(judgePlug(slow(300_000)).kind).toBe('ok');
    expect(judgePlug(slow(360_001)).kind).toBe('down');
  });

  it.each([
    ['zero', 0],
    ['NaN', Number.NaN],
    ['negative', -5],
  ])(
    'falls back to the fixed frame limit for a poll interval that is %s',
    (_label, pollIntervalMs) => {
      const verdict = judgePlug(
        input({
          pollIntervalMs,
          snapshot: {
            available: true,
            lastGoodPollAtMs: NOW - FRAME_MAX_AGE_MS - 1,
            plugs: [plug()],
          },
        })
      );
      expect(verdict.kind).toBe('down');
    }
  );

  it('treats a clock that went back as a fresh frame', () => {
    const verdict = judgePlug(
      input({
        snapshot: {
          available: true,
          lastGoodPollAtMs: NOW + 60_000,
          plugs: [plug()],
        },
      })
    );
    expect(verdict.kind).toBe('ok');
  });

  describe('a missing plug', () => {
    const missing = (badSinceMs: number | null): PlugJudgeInput =>
      input({
        badSinceMs,
        snapshot: {
          available: true,
          lastGoodPollAtMs: NOW,
          plugs: [plug({ devAddr: 120 })],
        },
      });

    it('waits first and remembers since when', () => {
      expect(judgePlug(missing(null))).toEqual({
        kind: 'wait',
        badSinceMs: NOW,
      });
    });

    it('still waits inside the grace', () => {
      expect(judgePlug(missing(NOW - PLUG_BAD_GRACE_MS + 1))).toEqual({
        kind: 'wait',
        badSinceMs: NOW - PLUG_BAD_GRACE_MS + 1,
      });
    });

    it('is down once the grace has passed', () => {
      expect(judgePlug(missing(NOW - PLUG_BAD_GRACE_MS))).toEqual({
        kind: 'down',
        reason: 'missing',
        badSinceMs: NOW - PLUG_BAD_GRACE_MS,
      });
    });

    it('counts a frame without a plug list as missing', () => {
      const verdict = judgePlug(
        input({
          badSinceMs: NOW - PLUG_BAD_GRACE_MS,
          snapshot: { available: true, lastGoodPollAtMs: NOW },
        })
      );
      expect(verdict).toMatchObject({ kind: 'down', reason: 'missing' });
    });

    it('is ok again, and forgets the time, as soon as it is back', () => {
      expect(
        judgePlug(input({ badSinceMs: NOW - PLUG_BAD_GRACE_MS * 10 }))
      ).toEqual({ kind: 'ok', plug: plug(), badSinceMs: null });
    });
  });

  describe('old plug data', () => {
    const stale = (
      over: Partial<PlugReading>,
      badSinceMs: number | null
    ): PlugJudgeInput =>
      input({
        badSinceMs,
        snapshot: {
          available: true,
          lastGoodPollAtMs: NOW,
          plugs: [plug(over)],
        },
      });

    it('is down after the grace when the battery flags it stale', () => {
      expect(judgePlug(stale({ stale: true }, null))).toEqual({
        kind: 'wait',
        badSinceMs: NOW,
      });
      expect(
        judgePlug(stale({ stale: true }, NOW - PLUG_BAD_GRACE_MS))
      ).toMatchObject({ kind: 'down', reason: 'stale' });
    });

    it('is down after the grace when the data is older than the limit', () => {
      const old = { dataAgeMs: PLUG_DATA_MAX_AGE_MS + 1 };
      expect(judgePlug(stale(old, null)).kind).toBe('wait');
      expect(judgePlug(stale(old, NOW - PLUG_BAD_GRACE_MS))).toMatchObject({
        kind: 'down',
        reason: 'stale',
      });
    });

    it('is ok at exactly the age limit', () => {
      expect(
        judgePlug(stale({ dataAgeMs: PLUG_DATA_MAX_AGE_MS }, null)).kind
      ).toBe('ok');
    });

    it('is ok when the battery says nothing about the age', () => {
      expect(
        judgePlug(stale({ stale: null, dataAgeMs: null }, null)).kind
      ).toBe('ok');
    });
  });

  it('a battery outage resets the grace', () => {
    const verdict = judgePlug(
      input({
        badSinceMs: NOW - 5000,
        snapshot: { available: false, lastGoodPollAtMs: NOW, plugs: [] },
      })
    );
    expect(verdict).toEqual({
      kind: 'down',
      reason: 'battery',
      badSinceMs: null,
    });
  });
});

describe('plugUpdates', () => {
  it('gives power and on/off', () => {
    expect(plugUpdates(plug())).toEqual([
      { id: 'measure_power', value: 35 },
      { id: 'plug_on', value: true },
    ]);
  });

  it('passes unknown values on as null', () => {
    expect(plugUpdates(plug({ powerW: null, on: null }))).toEqual([
      { id: 'measure_power', value: null },
      { id: 'plug_on', value: null },
    ]);
  });

  it('never exposes the raw values with unverified units', () => {
    const ids = plugUpdates(plug()).map(u => u.id);
    expect(ids).not.toContain('measure_voltage');
    expect(ids).not.toContain('measure_current');
    expect(ids).not.toContain('meter_power');
  });
});

describe('checkReplacement', () => {
  it('stores the first hash it sees without a notice', () => {
    expect(checkReplacement(undefined, 'aaa')).toEqual({
      kind: 'first',
      hash: 'aaa',
    });
    expect(checkReplacement(null, 'aaa')).toEqual({
      kind: 'first',
      hash: 'aaa',
    });
    expect(checkReplacement('', 'aaa')).toEqual({ kind: 'first', hash: 'aaa' });
    expect(checkReplacement(42, 'aaa')).toEqual({ kind: 'first', hash: 'aaa' });
  });

  it('is the same plug when the hash matches', () => {
    expect(checkReplacement('aaa', 'aaa')).toEqual({ kind: 'same' });
  });

  it('changes nothing when the frame has no serial', () => {
    expect(checkReplacement('aaa', null)).toEqual({ kind: 'same' });
    expect(checkReplacement(null, null)).toEqual({ kind: 'same' });
  });

  it('notices another plug on the same DevAddr', () => {
    expect(checkReplacement('aaa', 'bbb')).toEqual({
      kind: 'replaced',
      hash: 'bbb',
    });
  });
});

describe('replacementWarningActive', () => {
  it('is active for a day after the replacement', () => {
    expect(replacementWarningActive(NOW, NOW)).toBe(true);
    expect(replacementWarningActive(NOW - REPLACED_WARNING_MS + 1, NOW)).toBe(
      true
    );
    expect(replacementWarningActive(NOW - REPLACED_WARNING_MS, NOW)).toBe(
      false
    );
  });

  it.each([
    ['nothing stored', undefined],
    ['null', null],
    ['text', 'yesterday'],
    ['NaN', Number.NaN],
  ])('is off with %s', (_label, stored) => {
    expect(replacementWarningActive(stored, NOW)).toBe(false);
  });
});
