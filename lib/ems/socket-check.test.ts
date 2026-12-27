import { describe, expect, it } from 'vitest';
import {
  AGREE_MS,
  DIFFER_MS,
  keptSocketChecks,
  missingSocketW,
  overloadSocketW,
  readSocketChecks,
  socketCheckStep,
  socketDiffersText,
  type SocketCheck,
} from './socket-check';

const T = Date.parse('2026-12-22T01:00:00Z');
const NEW: SocketCheck = { key: 'p/measure_power', battery: 'b' };
const OTHER: SocketCheck = { key: 'q/measure_power', battery: 'c' };

/** Minute by minute: [plug, battery itself]; what the guard gets. */
function walk(
  minutes: Array<[number | null, number | null]>,
  o: { from?: SocketCheck; sure?: boolean } = {}
) {
  let check: SocketCheck | null = o.from ?? NEW;
  const w: Array<number | null> = [];
  let told = 0;
  let provedAt: number | null = null;
  minutes.forEach(([plugW, ownW], i) => {
    if (check === null) {
      w.push(plugW); // as the group guard does without a check
      return;
    }
    const s = socketCheckStep(check, {
      nowMs: T + i * 60_000,
      plugW,
      ownW,
      sure: o.sure ?? true,
    });
    w.push(s.w);
    if (s.tell) told++;
    check = s.check;
    if (check === null) provedAt = i;
  });
  return { w, told, provedAt, check };
}
const times = <T>(n: number, x: T): T[] => Array<T>(n).fill(x);

describe('a new plug of the battery', () => {
  it('is believed after three minutes in which both say the same', () => {
    const r = walk(times(6, [2438, 2400]));
    expect(r.provedAt).toBe(AGREE_MS / 60_000);
    expect(r.w).toEqual(times(6, 2438));
    expect(r.told).toBe(0);
  });

  it('until then the higher of the two counts', () => {
    expect(walk([[5, 2400]]).w).toEqual([2400]);
    expect(walk([[2400, 5]]).w).toEqual([2400]);
    expect(walk([[-700, -738]]).w).toEqual([-700]);
    // No reading of the plug while the battery charges: that is no outage.
    expect(walk([[null, 2400]]).w).toEqual([2400]);
    // Else it is what it was before 0.6.4: no reading.
    expect(walk([[null, 0]]).w).toEqual([null]);
    expect(walk([[null, null]]).w).toEqual([null]);
    // The battery cannot be read: the plug.
    expect(walk([[900, null]]).w).toEqual([900]);
  });

  it('standing still proves nothing, however long', () => {
    expect(walk(times(60, [38, 0]))).toMatchObject({ provedAt: null, told: 0 });
    // Both must show it: 0 W is within the margin of 149 W.
    expect(walk(times(60, [0, 150]))).toMatchObject({
      provedAt: null,
      told: 1,
    });
    expect(walk(times(60, [150, 150])).provedAt).toBe(3);
  });

  it('the three minutes are in a row', () => {
    const r = walk([
      ...times<[number, number]>(3, [1000, 1000]),
      [100, 1000],
      ...times<[number, number]>(3, [1000, 1000]),
    ]);
    expect(r.provedAt).toBeNull();
    // So does a minute in which the battery stood still.
    const pause = walk([
      ...times<[number, number]>(3, [1000, 1000]),
      [38, 0],
      ...times<[number, number]>(4, [1000, 1000]),
    ]);
    expect(pause.provedAt).toBe(7);
  });

  it('the other way round is no agreement', () => {
    expect(walk(times(10, [160, -160]))).toMatchObject({
      provedAt: null,
      told: 1,
    });
  });

  it('says once that they differ, after five minutes', () => {
    const five = DIFFER_MS / 60_000;
    expect(walk(times(five, [5, 2400])).told).toBe(0);
    expect(walk(times(five + 1, [5, 2400])).told).toBe(1);
    const r = walk(times(120, [5, 2400]));
    expect(r.told).toBe(1);
    expect(r.w).toEqual(times(120, 2400));
    // Also not again after a restart.
    const kept = readSocketChecks(keptSocketChecks({ [NEW.key]: r.check! }))[
      NEW.key
    ]!;
    expect(kept.told).toBe(true);
    expect(walk(times(20, [5, 2400]), { from: kept }).told).toBe(0);
  });

  it('is not judged by a reading that holds unknown sun', () => {
    expect(walk(times(20, [5, 900]), { sure: false })).toMatchObject({
      told: 0,
      provedAt: null,
      w: times(20, 900),
    });
  });

  it('the main connection gets the lower of the two', () => {
    // On a dryer of 3 000 W while the battery takes 2 400 W: "grid − plug +
    // charge" would hide 600 W.
    expect(overloadSocketW(3000, 2400)).toBe(2400);
    expect(overloadSocketW(2438, 2400)).toBe(2400);
    expect(overloadSocketW(7, 2400)).toBe(7);
    expect(overloadSocketW(3000, null)).toBe(3000);
    // Without the plug there is no such check, as before.
    expect(overloadSocketW(null, 2400)).toBeNull();
  });

  it('0.7.1: no reading of the plug at all: what the battery itself says', () => {
    const own = { w: 3300, low: 2400, sure: true };
    // Asked to charge: the least it can be, or an overload hides behind it.
    expect(missingSocketW(own, 2400, 37)).toBe(2400);
    // Told to charge less a moment ago: it still takes what it did.
    expect(missingSocketW(own, 1300, 37)).toBe(2400);
    // Its own sun is not known: never more than what was asked.
    const sunny = { w: 3300, low: 3300, sure: false };
    expect(missingSocketW(sunny, 2400, 37)).toBe(2437);
    expect(missingSocketW({ ...sunny, low: 900 }, 2400, 37)).toBe(900);
    // It says nothing either: as if it did what was asked.
    const none = { w: null, low: null, sure: true };
    expect(missingSocketW(none, 2400, 37)).toBe(2437);
    expect(missingSocketW(null, 2400, 37)).toBe(2437);
    // Not asked to charge: its own reading, or none.
    expect(missingSocketW(own, 0, 37)).toBe(3300);
    const sells = { w: -790, low: -790, sure: true };
    expect(missingSocketW(sells, -800, 37)).toBe(-790);
    expect(missingSocketW(own, null, 37)).toBe(3300);
    expect(missingSocketW(null, null, 37)).toBeNull();
    expect(missingSocketW(null, -800, 37)).toBeNull();
  });

  it('a clock that is set back does not shorten the wait', () => {
    const s = socketCheckStep(
      { ...NEW, agreeMs: T + 3_600_000 },
      { nowMs: T, plugW: 1000, ownW: 1000, sure: true }
    );
    expect(s.check).toMatchObject({ agreeMs: T });
  });

  it('is kept without its times, and only read when it is one', () => {
    expect(keptSocketChecks({})).toBe('');
    // One per plug: two batteries can each have a new one.
    const both = {
      [NEW.key]: { ...NEW, agreeMs: 5 },
      [OTHER.key]: { ...OTHER, told: true as const, differMs: 5 },
    };
    expect(readSocketChecks(keptSocketChecks(both))).toEqual({
      [NEW.key]: NEW,
      [OTHER.key]: { ...OTHER, told: true },
    });
    for (const raw of [null, '', 'x', '5', '{}', '[]', '{"p/x":5,"q":null}']) {
      expect(readSocketChecks(raw)).toEqual({});
    }
  });

  it('says what is wrong in Dutch and in English', () => {
    const p = { name: 'Stekker', plugW: 5.4, ownW: 2400.2 };
    expect(socketDiffersText('02:05', p)).toContain(
      '02:05 – De nieuwe stekker van de accu (Stekker) meet 5 W, maar de accu zelf geeft 2.400 W aan.'
    );
    expect(socketDiffersText('02:05', { ...p, plugW: null }, 'en')).toContain(
      'The battery’s new plug (Stekker) gives no reading, but the battery itself says 2,400 W.'
    );
  });
});
