import { describe, expect, it } from 'vitest';
import type { ExecState } from './exec';
import { guardCheck, type GuardInput, type GuardState } from './guard';
import { plainGuard, plainGuardIn } from './live-text';

/**
 * 0.5.5 (the maker, 18-12): below 8 % the battery charges from the grid by
 * itself, also when the app asks 0 W. With `protect` (Live) the guard sees
 * no battery that does not follow: no deviation, no fall back. Without it
 * the guard is the script's (the equality test in guard.test.ts).
 */

const now0 = Date.parse('2026-12-19T05:00:00Z');
const MIN = 60_000;

function exec(at: number, sp: number): ExecState {
  return {
    src: 'B',
    t: new Date(at - MIN).toISOString(),
    q: at - (at % 900_000),
    mode: 'homey',
    sp,
    a: sp > 0 ? `G${sp}` : 'HOLD',
    live: true,
  };
}

function input(at: number, over: Partial<GuardInput> = {}): GuardInput {
  return {
    nowMs: at,
    exec: exec(at, 0),
    plan: { createdMs: at - MIN, safe: false, reason: null },
    battery: { mode: 'homey', soc: 7, dataAgeS: 5 },
    emsOn: true,
    p1W: 1800,
    socketW: 1450,
    protect: true,
    ...over,
  };
}

/** Checks every 5 minutes for `n` checks; the last result. */
function run(
  n: number,
  over: (at: number, k: number) => Partial<GuardInput>
): ReturnType<typeof guardCheck> {
  let state: GuardState | null = null;
  let r: ReturnType<typeof guardCheck> | null = null;
  for (let k = 0; k < n; k++) {
    const at = now0 + k * 5 * MIN;
    r = guardCheck(input(at, over(at, k)), state);
    state = r.state;
  }
  return r!;
}

/** Like run: per check whether the protection runs, and the first trip. */
function firstTrip(
  n: number,
  over: (at: number, k: number) => Partial<GuardInput>
): {
  during: boolean[];
  minute: number | null;
  last: ReturnType<typeof guardCheck>;
} {
  let state: GuardState | null = null;
  let r: ReturnType<typeof guardCheck> | null = null;
  let minute: number | null = null;
  const during: boolean[] = [];
  for (let k = 0; k < n; k++) {
    const at = now0 + k * 5 * MIN;
    r = guardCheck(input(at, over(at, k)), state);
    state = r.state;
    during.push(r.protect === true);
    if (r.trip && minute === null) minute = k * 5;
  }
  return { during, minute, last: r! };
}

describe('guard: the battery protection charge below 8 %', () => {
  it('a charge from the grid at 7 % while the app holds: no deviation', () => {
    const r = run(4, () => ({}));
    expect(r.trip).toBe(false);
    expect(r.problems).toEqual([]);
    expect(r.protect).toBe(true);
    expect(r.state.prot).toEqual({ since: now0, soc: 7 });
  });

  // Seen in a simulation of a battery at 0 %: Live stopped after 8 minutes
  // of charging with 200 W, and the charge of the night was lost.
  it('nearly empty and slow to start charging: no fall back', () => {
    const slow = (soc: number, socketW: number, more = {}) =>
      run(6, at => ({
        exec: exec(at, 2400),
        battery: { mode: 'homey', soc, dataAgeS: 5 },
        p1W: 600,
        socketW,
        ...more,
      }));
    const r = slow(0, 238);
    expect(r.trip).toBe(false);
    expect(r.problems).toEqual([]);
    expect(r.state.capDay).toBeDefined(); // said once: it charges slower
    expect(slow(10, 238).trip).toBe(false);
    // Unknown just after a start of the app: it may be as empty.
    expect(slow(NaN, 290).trip).toBe(false);
    // Not one that has charge, nor one that takes nothing.
    expect(slow(30, 238).trip).toBe(true);
    expect(slow(0, 38).trip).toBe(true);
    expect(slow(0, -200).trip).toBe(true);
    // The script's own guard stays as it was.
    expect(slow(0, 238, { protect: undefined }).trip).toBe(true);
  });

  // 23-12-2026: a battery at 0 % with a fault that its answers do not show.
  describe('a nearly empty battery that hardly charges', () => {
    const slow =
      (w: (k: number) => number | null, soc: number | null = 0) =>
      (at: number, k: number): Partial<GuardInput> => ({
        exec: exec(at, 2400),
        battery: { mode: 'homey', soc, dataAgeS: 5 },
        p1W: 600,
        socketW: w(k),
      });

    it('gets an hour, then Live falls back and says where to look', () => {
      const r = firstTrip(
        20,
        slow(() => 238)
      );
      expect(r.minute).toBe(60);
      expect(r.last.problems).toHaveLength(1);
      expect(plainGuard(r.last.problems[0]!)).toMatch(
        /^de accu laadt al langer dan een uur bijna niet: 238 W in plaats van 2\.400 W \(sinds 06:00\)\. Kijk in de app van de fabrikant of de accu een storing heeft$/
      );
      expect(plainGuardIn(r.last.problems[0]!, 'en')).toMatch(
        /^the battery has hardly charged for more than an hour: 238 W .*manufacturer’s app/
      );
    });

    it('a moment of nothing, or without a value, does not start it again', () => {
      const bumpy = firstTrip(
        20,
        slow(k => (k % 5 === 4 ? 40 : k % 5 === 3 ? null : 200))
      );
      expect(bumpy.minute).toBe(60);
    });

    it('a battery that charges after a slow start goes on', () => {
      const r = firstTrip(
        30,
        slow(k => (k < 10 ? 238 : 2430))
      );
      expect(r.minute).toBeNull();
      expect(r.last.state.since?.slow).toBeUndefined();
      // Slow again later: a new hour.
      const again = firstTrip(
        30,
        slow(k => (k === 10 ? 2430 : 238))
      );
      expect(again.minute).toBe(115);
    });

    it('a new charge gets its own hour', () => {
      const r = firstTrip(24, (at, k) => ({
        ...slow(() => (k % 10 === 9 ? 38 : 238))(at, k),
        exec: exec(at, k % 10 === 9 ? 0 : 2400),
      }));
      expect(r.minute).toBeNull();
    });

    it('the hour goes on from what was kept', () => {
      const since = now0 - 58 * MIN;
      const r = guardCheck(input(now0 + 5 * MIN, slow(() => 238)(now0, 0)), {
        since: { slow: since },
      });
      expect(r.trip).toBe(true);
    });
  });

  it('the script without `protect` falls back (as before)', () => {
    const r = run(4, () => ({ protect: undefined }));
    expect(r.trip).toBe(true);
    expect(r.problems.map(plainGuard).join()).toMatch(
      /doet de accu iets anders dan gevraagd/
    );
    expect(r.protect).toBeUndefined();
    expect(r.state.prot).toBeUndefined();
  });

  it('also while the app asks to discharge (a lower limit under 8 %)', () => {
    const r = run(4, at => ({ exec: exec(at, -600) }));
    expect(r.trip).toBe(false);
    expect(r.problems).toEqual([]);
  });

  it('lasts until the charge ends, also once the charge is past 8 % (below 15 %)', () => {
    const r = run(5, (_at, k) => ({
      battery: { mode: 'homey', soc: 7 + k, dataAgeS: 5 },
    }));
    expect(r.trip).toBe(false);
    expect(r.state.prot).toEqual({ since: now0, soc: 7 });
  });

  it('after the charge ended, charging at 20 % while holding is a deviation again', () => {
    const r = run(8, (_at, k) =>
      k < 2
        ? {}
        : k === 2
          ? { socketW: 36, battery: { mode: 'homey', soc: 20, dataAgeS: 5 } }
          : { battery: { mode: 'homey', soc: 20, dataAgeS: 5 } }
    );
    expect(r.protect).toBe(false);
    expect(r.state.prot).toBeUndefined();
    expect(r.trip).toBe(true);
  });

  it('the app charges itself: the protection ends, a later hold fault trips (review)', () => {
    // Minutes 0-25: 7 %, the app holds, the battery charges 1 200 W (the
    // protection). Minutes 30-55: the app asks 2 000 W itself. From minute
    // 60: the app holds, the battery keeps charging 2 000 W, below 15 %.
    const at = (k: number): Partial<GuardInput> =>
      k < 6
        ? { socketW: 1200 }
        : k < 12
          ? {
              exec: exec(now0 + k * 5 * MIN, 2000),
              socketW: 2038,
              battery: { mode: 'homey', soc: 8 + (k - 6) * 0.5, dataAgeS: 5 },
            }
          : {
              socketW: 2000,
              battery: { mode: 'homey', soc: 12 + (k - 12) * 0.5, dataAgeS: 5 },
            };
    const t = firstTrip(16, (_at, k) => at(k));
    expect(t.during[5]).toBe(true);
    // Ended by the app's own charge (minute 30), not started again.
    expect(t.during.slice(6)).toEqual(Array(10).fill(false));
    // The hold fault from minute 60 trips after HOLD_MIN (8 min).
    expect(t.minute).toBe(70);
    expect(t.last.problems.map(plainGuard).join()).toMatch(
      /doet de accu iets anders dan gevraagd/
    );
  });

  it('a charge that goes on past 21 % without a pause is a deviation again (review)', () => {
    // The protection at 7 %, then the charge goes on seamlessly (as an
    // off-peak charge of Sunpura AI could) while the app holds.
    const t = firstTrip(12, (_at, k) => ({
      socketW: 2400,
      battery: { mode: 'homey', soc: 7 + 4 * k, dataAgeS: 5 },
    }));
    // 7, 11, 15, 19 %: the protection; 23 % (minute 20): over.
    expect(t.during.slice(0, 5)).toEqual([true, true, true, true, false]);
    expect(t.minute).toBe(30);
    expect(t.last.state.prot).toBeUndefined();
  });

  it('a battery that charges less than asked is still the cold warning', () => {
    // Asked 1 200 W, gives 600 W: not more than asked, so no protection
    // question; the guard warns as before (once a day).
    const r = run(3, at => ({
      exec: exec(at, 1200),
      socketW: 600,
      battery: { mode: 'homey', soc: 30, dataAgeS: 5 },
    }));
    expect(r.trip).toBe(false);
    expect(r.warnings.join()).toMatch(/laadgrens van de accu bij kou/);
  });
});
