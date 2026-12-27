import { describe, expect, it } from 'vitest';
import type { OrderBase } from './brands';
import {
  DAY_MS,
  FOLLOW_AFTER_MS,
  follows,
  FOLLOWS_FOR_MS,
  kindOf,
  LEAK_FOR_MS,
  NOT_FOR_MS,
  OrderBaseWatch,
  readBaseKept,
  type BaseLook,
  type BaseSaid,
} from './order-base';

const T0 = 1_766_000_000_000;
const MIN = 60_000;
const look = (over: Partial<BaseLook> = {}): BaseLook => ({
  nowMs: T0 + 10 * MIN,
  sinceMs: T0,
  kindMs: over.sinceMs ?? T0,
  watts: 1500,
  base: '3',
  acW: 1497,
  totalW: over.acW === undefined ? 1497 : over.acW,
  soc: 50,
  minSoc: 10,
  maxSoc: 100,
  ...over,
});

describe('follows', () => {
  it.each<[string, Partial<BaseLook>, boolean | null]>([
    ['charge', {}, true],
    ['charge in the sun', { acW: 1500, totalW: 1900 }, true],
    ['wait', { watts: 0, acW: -8 }, true],
    ['discharge', { watts: -800, acW: -790 }, true],
    ['charge, stands still', { acW: 0 }, false],
    ['charge, helps the house', { acW: -550 }, false],
    ['charge, takes much more', { acW: 2400 }, false],
    ['wait, helps the house', { watts: 0, acW: -550 }, false],
    ['wait, charges', { watts: 0, acW: 1500 }, false],
    ['discharge, stands still', { watts: -800, acW: 0 }, false],
    ['discharge, charges', { watts: -800, acW: 900 }, false],
    // What says nothing about 3020.
    ['a slow one, in the first minutes', { nowMs: T0 + 4 * MIN, acW: 0 }, null],
    ['no reading', { acW: null }, null],
    ['no charge known', { acW: 0, soc: null }, null],
    ['nearly full it takes less', { acW: 0, soc: 90 }, null],
    ['its own upper limit', { acW: 0, soc: 71, maxSoc: 80 }, null],
    ['a cold one takes less', { watts: 2400, acW: 1450 }, null],
    ['a very cold one takes little', { watts: 2400, acW: 120 }, null],
    ['nearly empty it stops', { watts: -800, acW: 0, soc: 34 }, null],
    ['its own lower limit', { watts: -800, acW: 0, soc: 55, minSoc: 50 }, null],
    ['its output set lower', { watts: -1100, acW: -790 }, null],
    [
      'full, its own sun goes through to the house',
      { watts: 0, acW: -400, totalW: 0, soc: 100 },
      null,
    ],
    [
      'the same just before it is full',
      { watts: 0, acW: -400, totalW: 0, soc: 88 },
      null,
    ],
    [
      'nearly full, it keeps a part of its own sun',
      { watts: 0, acW: -400, totalW: 300, soc: 97 },
      null,
    ],
    [
      'full, and it helps the house out of its cells',
      { watts: 0, acW: -550, soc: 100 },
      false,
    ],
    ['the same, asked to charge', { watts: 600, acW: -550, soc: 95 }, false],
    [
      'asked to charge, and its own sun goes through to the house',
      { watts: 600, acW: -550, totalW: 0, soc: 100 },
      null,
    ],
    [
      'after a power cut it charges itself to 20 %',
      { watts: 0, acW: 2480, soc: 12 },
      null,
    ],
    [
      'the same, asked to charge less',
      { watts: 600, acW: 2480, soc: 20 },
      null,
    ],
    ['an order too small to tell', { watts: 100, acW: 0 }, null],
    ['a little off', { watts: 0, acW: -110 }, null],
  ])('%s', (_, over, is) => {
    expect(follows(look(over))).toBe(is);
  });
});

interface Phase {
  watts: number;
  /** What the battery does with 3 and with 6 (W). */
  w3: number;
  w6: number;
  min: number;
  soc?: number;
}
/** A battery and the app: an order per phase, a look every 5 s. */
function play(
  watch: OrderBaseWatch,
  phases: readonly Phase[],
  fromMs = T0
): Array<[string, number]> {
  const said: Array<[string, number]> = [];
  let now = fromMs;
  for (const p of phases) {
    const kind = kindOf(p.watts);
    let base: OrderBase = watch.baseAt(now, kind);
    let since = now;
    said.push([`${kind} ${base}`, 0]);
    for (const end = now + p.min * MIN; now < end; now += 5_000) {
      const acW = base === '3' ? p.w3 : p.w6;
      const got: BaseSaid | null = watch.look(
        look({
          nowMs: now,
          sinceMs: since,
          watts: p.watts,
          base,
          acW,
          soc: p.soc ?? 50,
        })
      );
      if (got === null) continue;
      said.push([got, (now - since) / 1000]);
      if (got === 'again') {
        watch.began(now, kind);
        base = watch.baseAt(now, kind);
        since = now;
      }
    }
  }
  return said;
}
const AGAIN_S = (FOLLOW_AFTER_MS + NOT_FOR_MS) / 1000;
const FOUND_S = (FOLLOW_AFTER_MS + FOLLOWS_FOR_MS) / 1000;
/** With 3 it does nothing. */
const deaf3 = (watts: number, min = 60): Phase => ({
  watts,
  w3: 0,
  w6: watts,
  min,
});

describe('3 is chosen', () => {
  it('and followed: nothing happens', () => {
    const w = new OrderBaseWatch('3');
    const all = [1500, 0, -800].map(watts => ({
      watts,
      w3: watts,
      w6: 0,
      min: 60,
    }));
    expect(play(w, all)).toEqual([
      ['charge 3', 0],
      ['hold 3', 0],
      ['discharge 3', 0],
    ]);
  });

  it('and not followed: once with 6, and 6 for the rest of that day', () => {
    const w = new OrderBaseWatch('3');
    expect(play(w, [deaf3(1500), deaf3(0), deaf3(-800)])).toEqual([
      ['charge 3', 0],
      ['again', AGAIN_S],
      ['day', FOUND_S],
      ['hold 6', 0],
      ['discharge 6', 0],
    ]);
    expect(w.why(T0 + 2 * MIN * 60, 'hold')).toBe('day');
    // The next day 3 again: one time can have another reason.
    expect(w.baseAt(T0 + DAY_MS + 60 * MIN, 'charge')).toBe('3');
  });

  it('a second day the same: 6 stays', () => {
    const w = new OrderBaseWatch('3');
    play(w, [deaf3(1500)]);
    const later = T0 + 3 * DAY_MS;
    expect(play(w, [deaf3(1500)], later)).toEqual([
      ['charge 3', 0],
      ['again', AGAIN_S],
      ['stays', FOUND_S],
    ]);
    expect(w.why(later + 300 * DAY_MS, 'hold')).toBe('stays');
    expect(play(w, [deaf3(1500)], later + 300 * DAY_MS)).toEqual([
      ['charge 6', 0],
    ]);
  });

  it('a month later: the first time no longer counts', () => {
    const w = new OrderBaseWatch('3');
    play(w, [deaf3(1500)]);
    expect(play(w, [deaf3(1500)], T0 + 30 * DAY_MS).at(-1)![0]).toBe('day');
  });

  it('nor with 6: it was not 3020, and no second try that day', () => {
    const w = new OrderBaseWatch('3');
    const dead = { watts: 1500, w3: 0, w6: 0, min: 60 };
    expect(play(w, [dead, dead, dead])).toEqual([
      ['charge 3', 0],
      ['again', AGAIN_S],
      ['nothing', AGAIN_S],
      ['charge 6', 0],
      ['charge 6', 0],
    ]);
    expect(w.state).toMatchObject({ found: [], trying: null });
    // The day after 3 again, and then there may be a try once more.
    const next = play(w, [dead], T0 + DAY_MS + 60 * MIN);
    expect(next.slice(0, 2).map(([what]) => what)).toEqual([
      'charge 3',
      'again',
    ]);
  });

  // The battery confirmed the one message with 6 and missed it: nobody can see
  // that, as 3020 has no name. Locked on 3 for a day, nothing would be done.
  it('that one message was missed: the rest of the day 6 for what 3 never did', () => {
    const w = new OrderBaseWatch('3');
    const missed = { watts: 1500, w3: 0, w6: 0, min: 60 };
    const said = play(w, [missed, deaf3(-800), deaf3(1500)]);
    expect(said.map(([what]) => what)).toEqual([
      'charge 3',
      'again',
      'nothing',
      'discharge 6',
      'charge 6',
    ]);
  });

  it('it did that kind with 3 before: then 3 again, as new firmware may not know 6', () => {
    const w = new OrderBaseWatch('3');
    const does3 = (watts: number, min = 60): Phase => ({
      watts,
      w3: watts,
      w6: 0,
      min,
    });
    // A fault of an hour, and 6 is not known there.
    const fault = { watts: 1500, w3: 0, w6: 0, min: 60 };
    const said = play(w, [does3(1500), fault, does3(1500), does3(-800)]);
    expect(said.map(([what]) => what)).toEqual([
      'charge 3',
      'charge 3',
      'again',
      'nothing',
      'charge 3',
      'discharge 6',
    ]);
    // Kept over a restart; not for other firmware or another choice.
    const kept = readBaseKept(JSON.parse(JSON.stringify(w.state)));
    const at = T0 + 4 * 60 * MIN;
    expect(new OrderBaseWatch('3', kept).baseAt(at, 'charge')).toBe('3');
    expect(w.state.did).toEqual(['charge']);
    w.firmware('1.4.9.10.1');
    expect(w.firmware('1.4.9.10.2')).toBe(true);
    expect(w.state.did).toBeUndefined();
  });

  it('6 is chosen, and nor with 3: 6 again', () => {
    const w = new OrderBaseWatch('6');
    const dead = { watts: 1500, w3: 0, w6: 0, min: 60 };
    expect(play(w, [dead, dead]).map(([what]) => what)).toEqual([
      'charge 6',
      'again',
      'nothing',
      'charge 6',
    ]);
  });

  it('another order before it was known: 6 goes on, and the same kind decides', () => {
    const w = new OrderBaseWatch('3');
    // Waiting is done with 6: that says nothing of charging.
    expect(play(w, [deaf3(1500, 7), deaf3(0), deaf3(2000)])).toEqual([
      ['charge 3', 0],
      ['again', AGAIN_S],
      ['hold 6', 0],
      ['charge 6', 0],
      ['day', FOUND_S],
    ]);
  });

  it('a battery that charges itself for ten minutes and then listens: nothing kept', () => {
    const w = new OrderBaseWatch('3');
    const own = { watts: 0, w3: 2480, w6: 2480, min: 9, soc: 15 };
    const after = { watts: 0, w3: 0, w6: 0, min: 60, soc: 20 };
    expect(play(w, [own, after])).toEqual([
      ['hold 3', 0],
      ['hold 3', 0],
    ]);
  });

  it('one wrong reading, long nothing, and one more: that is no "for 45 s"', () => {
    const at = (w: OrderBaseWatch, s: number, over: Partial<BaseLook>) =>
      w.look(look({ nowMs: T0 + s * 1000, ...over }));
    const w = new OrderBaseWatch('3');
    expect(at(w, 300, { acW: 0 })).toBeNull();
    // Nearly full, or no fresh reading, for an hour.
    for (let s = 305; s < 3900; s += 5) at(w, s, { acW: 0, soc: 95 });
    expect(at(w, 3900, { acW: 0 })).toBeNull();
    expect(at(w, 3945, { acW: 0 })).toBe('again');
    // The same for a value that seems to work.
    const v = new OrderBaseWatch('3');
    v.began(T0, 'charge');
    expect(at(v, 300, { base: '6' })).toBeNull();
    expect(at(v, 3900, { base: '6' })).toBeNull();
    expect(at(v, 3960, { base: '6' })).toBe('day');
  });

  // The slot ends at 23:59 and begins at 00:00. With 6 our S2400 went on in
  // that minute; what it does with 3 nobody knows.
  it('followed for hours, then nothing for two minutes at midnight: no verdict', () => {
    const w = new OrderBaseWatch('3');
    const said: string[] = [];
    for (let s = 270; s < 3 * 3600; s += 5) {
      const stopped = s >= 7140 && s < 7260;
      const r = w.look(look({ nowMs: T0 + s * 1000, acW: stopped ? 0 : 1500 }));
      if (r !== null) said.push(`${s} ${r}`);
    }
    expect(said).toEqual([]);
  });

  it('followed for hours and then stopped for good: again after 5 minutes', () => {
    const w = new OrderBaseWatch('3');
    let at: number | null = null;
    for (let s = 270; at === null && s < 3 * 3600; s += 5) {
      const r = w.look(
        look({ nowMs: T0 + s * 1000, acW: s >= 7140 ? 0 : 1500 })
      );
      if (r === 'again') at = s;
    }
    expect(at).toBe(7140 + 300);
    // The next order counts by itself: never followed, so 45 s is enough.
    const next = { sinceMs: T0 + 8000_000, acW: 0 };
    expect(w.look(look({ nowMs: T0 + 8270_000, ...next }))).toBeNull();
    expect(w.look(look({ nowMs: T0 + 8315_000, ...next }))).toBe('again');
  });

  it('a battery that follows the house passes 0 W by chance: not followed', () => {
    const w = new OrderBaseWatch('3');
    const at = (s: number, acW: number) =>
      w.look(look({ nowMs: T0 + s * 1000, watts: 0, acW, totalW: acW }));
    // Told to wait, and the house takes nothing for half a minute.
    for (let s = 270; s < 300; s += 5) expect(at(s, -20)).toBeNull();
    for (let s = 300; s < 345; s += 5) expect(at(s, -600)).toBeNull();
    expect(at(345, -600)).toBe('again');
  });

  // At rest our S2400 never said less than -32 W (9 860 minutes, exports of 4
  // to 23-12-2026), and its house takes 130 to 220 W at night.
  it('told to wait, and it gives a little: not followed after 5 minutes', () => {
    const at = (w: OrderBaseWatch, s: number, acW: number, sunW = 0) =>
      w.look(look({ nowMs: T0 + s * 1000, watts: 0, acW, totalW: acW + sunW }));
    const run = (acW: (s: number) => number, sunW = 0): number | null => {
      const w = new OrderBaseWatch('3');
      for (let s = 0; s < 3 * 3600; s += 5) {
        if (at(w, s, acW(s), sunW) === 'again') return s;
      }
      return null;
    };
    const FROM_S = FOLLOW_AFTER_MS / 1000;
    expect(run(() => -110)).toBe(FROM_S + LEAK_FOR_MS / 1000);
    // Around the limit it is still five minutes, not 45 s here and there.
    expect(run(s => (s % 60 < 30 ? -140 : -100))).toBe(
      FROM_S + LEAK_FOR_MS / 1000
    );
    expect(run(() => -45)).toBeNull();
    // It stands still in between, or it is its own sun.
    expect(run(s => (s % 300 < 60 ? -5 : -110))).toBeNull();
    expect(run(() => -110, 110)).toBeNull();
    // Nearly full and asked to charge it is the same; at rest it may be.
    const full = (acW: number) => {
      const w = new OrderBaseWatch('3');
      for (let s = 0; s < 7200; s += 5) {
        const l = { nowMs: T0 + s * 1000, watts: 600, acW, totalW: acW };
        if (w.look(look({ ...l, soc: 95 })) === 'again') return s;
      }
      return null;
    };
    expect(full(-110)).toBe(FROM_S + LEAK_FOR_MS / 1000);
    expect(full(0)).toBeNull();
    // A charge or a discharge that is a little off says nothing, as before.
    const w = new OrderBaseWatch('3');
    for (let s = 0; s < 7200; s += 5) {
      expect(w.look(look({ nowMs: T0 + s * 1000, acW: 1390 }))).toBeNull();
    }
  });

  // Near the end of a charge the plan asks another power at every run.
  describe('another power every 5 minutes', () => {
    /** When it is not followed (s); `acW`: what it does, by the power asked. */
    const run = (
      acW: (asked: number, s: number) => number,
      asks: readonly number[],
      over: Partial<BaseLook> = {}
    ): number | null => {
      const w = new OrderBaseWatch('3');
      for (let s = 0; s < asks.length * 300; s += 5) {
        const watts = asks[Math.floor(s / 300)]!;
        const ac = acW(watts, s);
        const l = look({
          nowMs: T0 + s * 1000,
          sinceMs: T0 + Math.floor(s / 300) * 300_000,
          kindMs: T0,
          watts,
          acW: ac,
          totalW: ac,
          ...over,
        });
        if (w.look(l) === 'again') return s;
      }
      return null;
    };
    const CHARGE = [1100, 1640, 2270, 1770, 1910, 2400];
    const GIVE = [-800, -600, -790, -650, -800, -700];

    it('nothing of it is done: not followed, as with one order', () => {
      expect(run(() => 0, CHARGE)).toBe(AGAIN_S);
      expect(run(() => -330, CHARGE)).toBe(AGAIN_S);
      expect(run(() => 30, GIVE)).toBe(AGAIN_S);
      // Nearly full it may take nothing, but not give.
      expect(run(() => 0, CHARGE, { soc: 95 })).toBeNull();
      expect(run(() => -330, CHARGE, { soc: 95 })).toBe(AGAIN_S);
      expect(run(() => 0, GIVE, { soc: 30 })).toBeNull();
    });

    it('it does so, only late, less or more: nothing', () => {
      const late = (_: number, s: number) =>
        s < 225 ? -500 : CHARGE[Math.floor((s - 225) / 300)]!;
      expect(run(late, CHARGE)).toBeNull();
      expect(run(() => 450, CHARGE)).toBeNull();
      expect(run(asked => asked, GIVE)).toBeNull();
      expect(run(() => 0, [200, 150, 240, 100])).toBeNull();
    });

    it('it did, and then stopped: after 5 minutes', () => {
      const stops = (asked: number, s: number) => (s < 700 ? asked : 0);
      expect(run(stops, CHARGE)).toBe(700 + 300);
      const pauses = (asked: number, s: number) =>
        s >= 700 && s < 940 ? 0 : asked;
      expect(run(pauses, CHARGE)).toBeNull();
    });
  });

  it('a gap of half a minute (midnight): nothing', () => {
    const w = new OrderBaseWatch('3');
    const at = (s: number, acW: number) =>
      w.look(look({ nowMs: T0 + s * 1000, acW }));
    for (let s = 300; s < 900; s += 5) expect(at(s, 1500)).toBeNull();
    for (let s = 900; s < 930; s += 5) expect(at(s, 0)).toBeNull();
    for (let s = 930; s < 1200; s += 5) expect(at(s, 1500)).toBeNull();
  });
});

describe('6 is chosen', () => {
  it('and new firmware does not follow it: once with 3', () => {
    const w = new OrderBaseWatch('6');
    const deaf6 = { watts: 1500, w3: 1500, w6: 0, min: 60 };
    expect(play(w, [deaf6])).toEqual([
      ['charge 6', 0],
      ['again', AGAIN_S],
      ['day', FOUND_S],
    ]);
    expect(w.baseAt(T0 + 70 * MIN, 'hold')).toBe('3');
  });

  it('3 is only for the order that needs it, until it is known to work', () => {
    const w = new OrderBaseWatch('6');
    w.began(T0, 'charge');
    expect(w.baseAt(T0 + MIN, 'charge')).toBe('3');
    expect(w.baseAt(T0 + MIN, 'hold')).toBe('6');
  });
});

describe('what is kept', () => {
  const found = (): OrderBaseWatch => {
    const w = new OrderBaseWatch('3');
    w.firmware('1.4.9.9.9.3.8');
    play(w, [deaf3(1500)]);
    play(w, [deaf3(1500)], T0 + 2 * DAY_MS);
    return w;
  };
  const now = T0 + 10 * DAY_MS;

  it('goes over a restart, also halfway a try', () => {
    const w = found();
    const kept = readBaseKept(JSON.parse(JSON.stringify(w.state)));
    expect(new OrderBaseWatch('3', kept).baseAt(now, 'hold')).toBe('6');
    const half = new OrderBaseWatch('3');
    half.began(T0, 'charge');
    const next = new OrderBaseWatch('3', readBaseKept(half.state));
    expect(next.baseAt(T0 + MIN, 'charge')).toBe('6');
    expect(next.mayTry(T0 + MIN)).toBe(false);
  });

  it('other firmware: the chosen value again', () => {
    const w = found();
    expect(w.firmware('1.4.9.9.9.3.8')).toBe(false);
    expect(w.firmware(undefined)).toBe(false);
    expect(w.baseAt(now, 'charge')).toBe('6');
    expect(w.firmware('1.4.9.10.1')).toBe(true);
    expect(w.baseAt(now, 'charge')).toBe('3');
    expect(w.state).toEqual({
      choice: '3',
      firmware: '1.4.9.10.1',
      found: [],
      triedMs: null,
      trying: null,
    });
  });

  it('found before the battery told its firmware: it is about that one', () => {
    const w = new OrderBaseWatch('3');
    w.began(T0, 'hold');
    expect(w.firmware('1.4.9.9.9.3.8')).toBe(false);
    expect(w.state).toMatchObject({
      firmware: '1.4.9.9.9.3.8',
      trying: 'hold',
    });
  });

  it('another choice of the user starts anew', () => {
    const w = found();
    expect(w.choose('3')).toBe(false);
    expect(w.choose('6')).toBe(true);
    expect(w.choose('3')).toBe(true);
    expect(w.baseAt(now, 'charge')).toBe('3');
    // Changed while the app was not running: what is stored is of the other.
    const kept = found().state;
    expect(new OrderBaseWatch('6', kept).state.found).toEqual([]);
  });

  it('nothing for what is no such record', () => {
    for (const raw of [null, 'x', 3, {}, { choice: 5 }, []]) {
      expect(readBaseKept(raw)).toBeNull();
    }
    expect(
      readBaseKept({ choice: '3', found: [1, 'x', NaN, 2, 3], trying: 'x' })
    ).toEqual({
      choice: '3',
      firmware: null,
      found: [1, 2],
      triedMs: null,
      trying: null,
    });
  });
});
