import { describe, expect, it } from 'vitest';
import { rng } from '../../test/sun-world';
import {
  readSun,
  readSunHold,
  SUN_DAYS,
  SUN_MAX_SWITCHES,
  SUN_NOTHING_KEPT,
  SUN_PAUSE_MS,
  SUN_ROWS,
  sunEnds,
  sunHoldNow,
  sunOver,
  sunPaperLook,
  sunPlugBlind,
  sunPlugOld,
  sunQuarters,
  sunStep,
  sunText,
  sunWrote,
  type SunKept,
  type SunLook,
} from './sun-hold';

/** 0.6.7 (M8): the decision by itself, one look a minute. */
const MIN = 60_000;
const Q = 900_000;
const T0 = Date.parse('2027-04-10T10:00:00Z');

/** Holding with 400 W of sun going to the grid. */
const LOOK: SunLook = {
  nowMs: T0,
  date: '2027-04-10',
  enabled: true,
  hold: 'yes',
  p1W: -400,
  p1AgeS: 1,
  socketW: 37,
  socketAgeS: 1,
  ownW: 37,
  soc: 50,
  dataAgeS: 5,
  maxSoc: 100,
  floorPct: 30,
  roomW: null,
  ready: true,
  holds: null,
};
/** The battery stores it: the meter near zero. */
const STORING: Partial<SunLook> = { p1W: 4, socketW: 437, holds: true };

class Run {
  kept: SunKept = SUN_NOTHING_KEPT;
  now = T0;
  acts: string[] = [];
  /** The socket keeps repeating its last value. */
  plugHangs = false;
  tells: string[] = [];
  /** One look a minute; the write goes well unless `ok` says no. */
  look(over: Partial<SunLook> = {}, ok = true, stepMs = MIN): string {
    this.now += stepMs;
    const l = { ...LOOK, nowMs: this.now, ...over };
    // A meter that works never shows the same value twice.
    if (over.p1W === undefined) l.p1W = -400 - (this.now % 7);
    // Nor does a plug, but for a battery that stands still.
    if (!this.plugHangs && l.socketW !== null && l.socketW !== l.ownW) {
      l.socketW += Math.sign(l.socketW) * ((this.now / MIN) % 2 ? 0.4 : 0.8);
    }
    const r = sunStep(this.kept, l);
    this.kept = r.kept;
    if (r.act !== 'none') {
      this.kept = sunWrote(this.kept, r.act, ok, this.now, this.now);
    }
    if (r.tell) this.tells.push(r.tell);
    this.acts.push(r.act);
    return r.act;
  }
  many(n: number, over: Partial<SunLook> = {}): string[] {
    return Array.from({ length: n }, () => this.look(over));
  }
  /** On, with the battery storing. */
  on(over: Partial<SunLook> = {}): this {
    this.many(3, over);
    expect(this.kept.st.phase).toBe('on');
    this.look({ ...STORING, ...over });
    return this;
  }
  phase(): string {
    return this.kept.st.phase;
  }
  end(): string | null | undefined {
    return this.kept.rows[0]?.why;
  }
}

describe('sun-hold: when it begins', () => {
  it('after 2 minutes in a row of 100 W or more to the grid', () => {
    const r = new Run();
    expect(r.many(3)).toEqual(['none', 'none', 'on']);
    expect(r.kept.st).toMatchObject({ phase: 'on', topSoc: 50 });
    expect(r.kept.rows[0]).toMatchObject({ on: r.now, off: null, soc: 50 });
  });

  it('99 W is not enough, and one look without it begins the count again', () => {
    const r = new Run();
    for (let i = 0; i < 6; i++) r.look({ p1W: -99 + (i % 2) * 0.5 });
    r.many(2);
    r.look({ p1W: -20 });
    expect(r.many(2)).toEqual(['none', 'none']);
    expect(r.acts).not.toContain('on');
    expect(r.look()).toBe('on');
  });

  it('a gap between two looks breaks "in a row"', () => {
    const r = new Run();
    r.look();
    expect(r.look({}, true, 4 * MIN)).toBe('none');
    expect(r.many(2)).toEqual(['none', 'on']);
  });

  const NOT: Array<[string, Partial<SunLook>]> = [
    ['the option is off', { enabled: false }],
    ['the plan does something else', { hold: 'no' }],
    ['the plan run of this quarter is still to come', { hold: 'next' }],
    ['the hold ends within 5 minutes', { hold: 'ending' }],
    ['the app did not give the last command', { ready: false }],
    ['the grid reading is old', { p1AgeS: 121 }],
    ['the socket gives no reading', { socketW: null }],
    ['the battery still delivers: it is not the sun', { socketW: -400 }],
    ['the battery still charges', { socketW: 600 }],
    ['the charge is not known', { soc: null }],
    ['the data of the battery are old', { dataAgeS: 121 }],
    ['the age of its data is not known', { dataAgeS: null }],
    ['the battery is full', { soc: 100 }],
    ['the group has no room for the surplus', { roomW: 300 }],
  ];
  it.each(NOT)('not when %s', (_name, over) => {
    const r = new Run();
    expect(r.many(10, over)).not.toContain('on');
  });

  it('not without a grid reading, and not on one that hangs', () => {
    const r = new Run();
    expect(r.many(10, { p1W: null })).not.toContain('on');
    expect(r.many(10, { p1W: -512 })).not.toContain('on');
    // The first other value proves that it moves.
    expect(r.look({ p1W: -514 })).toBe('on');
  });

  it('with room on the group for the whole surplus it does', () => {
    expect(new Run().many(3, { roomW: 450 })).toContain('on');
  });

  it('next to the reserve only from 400 W', () => {
    const r = new Run();
    for (let i = 0; i < 6; i++) r.look({ soc: 31, p1W: -390 + i });
    expect(r.acts).not.toContain('on');
    expect(new Run().many(3, { soc: 30 })).toContain('on');
    // One percent higher the usual 100 W counts.
    const q = new Run();
    for (let i = 0; i < 3; i++) q.look({ soc: 32, p1W: -190 + i });
    expect(q.acts).toContain('on');
  });

  it('never under the reserve, however much sun there is', () => {
    const r = new Run();
    for (let i = 0; i < 20; i++) r.look({ soc: 29, p1W: -2000 - i });
    expect(r.acts).not.toContain('on');
  });

  describe('when the last times cost charge', () => {
    /** `min` minutes at 400 W into the battery, then `out` at 1 100 W out. */
    const once = (r: Run, min: number, out: number): void => {
      r.on();
      r.many(min, STORING);
      for (let i = 0; r.phase() === 'on' && i < 5; i++) {
        r.look({ p1W: 80, socketW: 37 });
      }
      expect(r.end()).toBe('short');
      // A slow battery goes on for minutes; it counts to this time.
      r.many(out, { p1W: 80, socketW: -1100, holds: true });
      r.many(8, { p1W: 90, holds: true }); // well past the pause
    };
    const tries = (r: Run, w: number): string[] => {
      const from = r.acts.length;
      for (let i = 0; i < 10; i++) r.look({ p1W: w + i / 10, holds: true });
      return r.acts.slice(from);
    };
    const poor = (): Run => {
      const r = new Run();
      once(r, 1, 3);
      expect(r.kept.rows[0]!.out - r.kept.rows[0]!.in).toBeGreaterThan(30);
      return r;
    };

    it('it begins only from 400 W', () => {
      const r = poor();
      expect(tries(r, -300)).not.toContain('on');
      expect(tries(r, -450)).toContain('on');
    });

    it('a short time that cost nothing changes nothing', () => {
      const r = new Run();
      once(r, 1, 0);
      expect(tries(r, -300)).toContain('on');
    });

    it('by the last three together: a good time after it makes up for it', () => {
      const r = poor();
      once(r, 20, 0); // 130 Wh in
      expect(tries(r, -300)).toContain('on');
    });

    it('for 6 hours, and not when the plan ended it', () => {
      const r = poor();
      r.look({ p1W: 90, holds: true }, true, 6 * 60 * MIN);
      expect(tries(r, -300)).toContain('on');
      const p = poor();
      p.kept = {
        ...p.kept,
        rows: p.kept.rows.map(x => ({ ...x, why: 'plan' as const })),
      };
      expect(tries(p, -300)).toContain('on');
    });
  });
});

describe('sun-hold: when it goes back', () => {
  it('goes on as long as the battery stores', () => {
    const r = new Run().on();
    expect(new Set(r.many(120, STORING))).toEqual(new Set(['none']));
    expect(r.kept.st.phase).toBe('on');
  });

  it.each([
    ['the house takes 50 W from the grid', { p1W: 50, socketW: 37 }],
    ['the battery delivers 50 W', { p1W: 3, socketW: -50 }],
  ])('after 2 minutes in which %s', (_n, over) => {
    const r = new Run().on();
    expect(r.many(3, over)).toEqual(['none', 'none', 'back']);
    expect(r.end()).toBe('short');
    // A cloud of one minute is none.
    const c = new Run().on();
    c.many(2, over);
    c.look(STORING);
    expect(c.many(2, over)).toEqual(['none', 'none']);
    expect(c.kept.st.phase).toBe('on');
  });

  const ONCE: Array<[string, Partial<SunLook>]> = [
    ['off', { enabled: false }],
    ['plan', { hold: 'no' }],
    ['lost', { holds: false }],
    ['group', { roomW: 0 }],
    ['data', { p1W: null }],
    ['data', { p1W: 60, p1AgeS: 121 }],
    ['data', { p1W: 3, p1AgeS: 601 }],
    ['data', { socketW: null }],
    ['data', { soc: null }],
    ['data', { dataAgeS: 121 }],
    ['charge', { soc: 49 }],
    ['full', { soc: 100 }],
  ];
  it.each(ONCE)('at once: %s %j', (why, over) => {
    const r = new Run().on();
    expect(r.look({ ...STORING, ...over })).toBe('back');
    expect(r.end()).toBe(why);
    expect(r.kept.rows[0]?.off).toBe(r.now);
  });

  it('stays on over the start of a quarter until its plan run', () => {
    const r = new Run().on();
    expect(r.look({ ...STORING, hold: 'next' })).toBe('none');
    expect(r.look({ ...STORING, hold: 'ending' })).toBe('none');
  });

  it('a meter near zero may stand still; exactly 0 W is never old', () => {
    const r = new Run().on();
    expect(r.look({ ...STORING, p1AgeS: 300 })).toBe('none');
    expect(r.look({ ...STORING, p1W: 0, p1AgeS: 9000 })).toBe('none');
  });

  it('next to the reserve at the first look that the battery helps', () => {
    const near = { soc: 30 };
    const r = new Run().on(near);
    expect(r.look({ ...near, p1W: 2, socketW: -60 })).toBe('back');
    expect(r.end()).toBe('reserve');
  });

  it('the charge 1 % under the highest, not under where it began', () => {
    const r = new Run().on();
    for (const soc of [51, 55, 60, 62]) r.look({ ...STORING, soc });
    expect(r.phase()).toBe('on');
    expect(r.look({ ...STORING, soc: 61 })).toBe('back');
    expect(r.end()).toBe('charge');
  });

  describe('a plug that hangs is no reading', () => {
    it('the same value for 5 minutes ends it, also when it is told again', () => {
      const r = new Run().on();
      r.plugHangs = true;
      const acts = r.many(6, STORING); // each time with an age of 1 s
      expect(acts).toEqual(['none', 'none', 'none', 'none', 'none', 'back']);
      expect(r.end()).toBe('data');
      // From then on nothing is counted from it.
      expect(r.kept.rows[0]!.in).toBeLessThan(45);
    });

    it('a value Homey says is old ends it at once', () => {
      const r = new Run().on();
      expect(r.look({ ...STORING, socketW: 537, socketAgeS: 299 })).toBe(
        'none'
      );
      expect(r.look({ ...STORING, socketW: 538, socketAgeS: 301 })).toBe(
        'back'
      );
      expect(r.end()).toBe('data');
    });

    it('also at its rest value: 5 minutes from the start, however long it hung', () => {
      // It hung in the hold before, so the battery seemed to stand still.
      const r = new Run();
      r.many(30, { p1W: 90 });
      r.many(3);
      expect(r.phase()).toBe('on');
      const from = r.now;
      // The battery feeds the house: the meter near zero, and nobody sees it.
      for (let i = 0; r.phase() === 'on' && i < 30; i++) {
        r.look({ p1W: 3 + (i % 3), socketW: 37, holds: true });
      }
      expect(r.end()).toBe('data');
      expect(r.now - from).toBe(5 * MIN);
      // One that moves near its rest value does not hang.
      const q = new Run().on();
      for (let i = 0; i < 30; i++) {
        q.look({ p1W: 3, socketW: 60 + (i % 3), holds: true });
      }
      expect(q.phase()).toBe('on');
    });

    it('not while a surplus still goes to the grid', () => {
      // A big roof: the battery at its most, the rest to the grid.
      const q = new Run().on();
      q.plugHangs = true;
      for (let i = 0; i < 30; i++) {
        q.look({ p1W: -900 - (i % 3), socketW: 2437, holds: true });
      }
      expect(q.phase()).toBe('on');
    });

    it('a battery that cannot be read back then holds on its answer', () => {
      const r = new Run().on({ holds: null });
      r.plugHangs = true;
      r.many(6, { ...STORING, holds: null });
      expect(r.end()).toBe('data');
      const hung = { socketW: 437, holds: null };
      expect(r.look(hung)).toBe('back');
      expect(r.look(hung)).toBe('none');
      expect(r.phase()).toBe('idle');
      expect(r.many(30, hung)).not.toContain('on');
      expect(r.tells).toEqual([]);
    });

    it('one that jumps back to the charge of the end: no reading, also later', () => {
      const r = new Run().on();
      r.look({ ...STORING, soc: 49 });
      const w = r.kept.st.endW!;
      expect(w).toBeGreaterThan(400);
      const at = (socketW: number): boolean =>
        sunPlugOld(r.kept.st, { nowMs: r.now, p1W: 1, socketW, ownW: 37 });
      // The real value now and then, and back again: each time "new".
      for (let i = 0; i < 20; i++) {
        r.plugHangs = i % 4 !== 0;
        r.look({ p1W: 90, socketW: i % 4 ? w : 37, holds: true });
      }
      expect(r.kept.st.plugMs!).toBeGreaterThan(r.kept.st.endMs! + 4 * MIN);
      expect(at(w)).toBe(true);
      expect(at(w + 0.1)).toBe(false); // it moves: the guard must see it
      // Kept over a restart.
      r.kept = readSun(sunText(r.kept));
      expect(r.kept.st.endW).toBe(w);
      expect(at(w)).toBe(true);
      // Only a charge: near rest, and out of the battery, it is a reading.
      for (const end of [37, -400]) {
        const st = { ...r.kept.st, endW: end };
        const l = { nowMs: r.now, p1W: 1, socketW: end, ownW: 37 };
        expect(sunPlugOld(st, l)).toBe(false);
      }
      // And no longer once it stores again.
      r.plugHangs = false;
      r.many(3, { holds: true });
      expect(r.phase()).toBe('on');
      expect(r.kept.st).toMatchObject({ endW: null, endSoc: null });
    });

    it('for the guard only as long as the charge says that it holds', () => {
      const r = new Run().on();
      r.plugHangs = true;
      r.many(6, STORING);
      const hung = { socketW: 437, holds: true };
      // A slow battery takes 1 % more; that is no sign.
      r.look({ ...hung, soc: 50 });
      r.many(3, { ...hung, soc: 48 });
      r.many(60, { ...hung, soc: 47 });
      expect(r.kept.st.endSoc).toBe(48);
      const blind = (soc: number | null, socketW = 437): boolean =>
        sunPlugBlind(r.kept.st, { nowMs: r.now, socketW, ownW: 37, soc });
      expect(blind(48)).toBe(true);
      expect(blind(47)).toBe(true);
      expect(blind(49)).toBe(true);
      expect(blind(46)).toBe(false); // it feeds the house
      expect(blind(60)).toBe(true); // its own panels charge it
      expect(blind(null)).toBe(true);
      expect(blind(48, 37)).toBe(false); // a reading
      r.kept = readSun(sunText(r.kept));
      expect(blind(46)).toBe(false);
      expect(blind(47)).toBe(true);
      // From the highest: 10 % of its own sun may not be given away unseen.
      r.many(3, { ...hung, soc: 58 });
      expect(blind(57)).toBe(true);
      expect(blind(56)).toBe(false);
    });

    it('in the hold after it: only a value from before that hold', () => {
      const r = new Run().on();
      r.plugHangs = true;
      r.many(6, STORING);
      expect(r.phase()).not.toBe('on');
      const at = (w: number): boolean =>
        sunPlugOld(r.kept.st, { nowMs: r.now, p1W: 1, socketW: w, ownW: 37 });
      expect(at(437)).toBe(true);
      expect(at(37)).toBe(false);
      expect(at(438)).toBe(false); // it moves: the guard must see it
      // It moved long after the battery had to hold, and then hung there.
      r.many(8, { p1W: 90, socketW: 37, holds: true });
      r.many(9, { p1W: 90, socketW: 700, holds: true });
      expect(at(700)).toBe(false);
      // Never without a time of storing before it.
      expect(
        sunPlugOld(SUN_NOTHING_KEPT.st, {
          nowMs: r.now,
          p1W: 1,
          socketW: 437,
          ownW: 37,
        })
      ).toBe(false);
    });
  });

  it('a grid meter that hangs away from zero ends it after 5 minutes', () => {
    const r = new Run().on();
    const hang = { p1W: -300, socketW: 500, holds: true };
    const acts = r.many(6, hang);
    expect(acts).toEqual(['none', 'none', 'none', 'none', 'none', 'back']);
    expect(r.end()).toBe('meter');
  });

  it('a battery that takes nothing up: over after 10 minutes, then an hour of rest', () => {
    const r = new Run();
    r.many(3);
    const from = r.now;
    while (r.phase() === 'on') r.look({ holds: true });
    expect(r.end()).toBe('nothing');
    expect(r.now - from).toBe(10 * MIN);
    const back = r.now;
    while (r.phase() !== 'on') r.look({ holds: true });
    expect(r.now - back).toBeGreaterThanOrEqual(60 * MIN);
  });

  it('5 minutes of holding after coming back, and after full 3 % room', () => {
    const r = new Run().on();
    r.look({ ...STORING, soc: 100 });
    const back = r.now;
    expect(r.many(20, { soc: 98, holds: true })).not.toContain('on');
    while (r.phase() !== 'on') r.look({ soc: 97, holds: true });
    expect(r.now - back).toBeGreaterThanOrEqual(SUN_PAUSE_MS);

    const s = new Run().on();
    s.look({ ...STORING, soc: 49 });
    const t = s.now;
    while (s.phase() !== 'on') s.look({ holds: true });
    // Known to hold one look later; from there 5 minutes.
    expect(s.now - t).toBe(6 * MIN);
  });
});

describe('sun-hold: back to hold until the battery is known to do so', () => {
  it('again every minute while it is not confirmed, and said after 3 tries', () => {
    const r = new Run().on();
    r.look({ ...STORING, soc: 49 }, false);
    const busy = { p1W: 3, socketW: -400, holds: false };
    expect(r.look(busy, false)).toBe('back');
    expect(r.look(busy, false)).toBe('back');
    expect(r.tells).toEqual([]);
    expect(r.look(busy, false)).toBe('back');
    expect(r.tells).toEqual(['fail']);
    for (let i = 0; i < 30; i++) expect(r.look(busy, false)).toBe('back');
    expect(r.tells).toEqual(['fail']); // once
    expect(r.look({ p1W: 300, holds: true })).toBe('none');
    expect(r.tells).toEqual(['fail', 'ok']);
    expect(r.kept.st.phase).toBe('idle');
  });

  it('an answer alone is not enough when the read-back differs', () => {
    const r = new Run().on();
    r.look({ ...STORING, soc: 49 });
    expect(r.look({ holds: false })).toBe('back');
    expect(r.look({ holds: true })).toBe('none');
  });

  it('it says it holds but still delivers: asked once more after 4 minutes', () => {
    const r = new Run().on();
    const helps = { p1W: 80, socketW: -400, holds: true };
    while (r.look(helps) !== 'back');
    expect(r.many(3, helps)).toEqual(['none', 'none', 'none']);
    expect(r.phase()).toBe('back');
    expect(r.look(helps)).toBe('back');
    r.look({ p1W: 80, holds: true });
    expect(r.phase()).toBe('idle');
    expect(r.tells).toEqual([]);
  });

  it('full, and its own panels feed the house: that is holding too', () => {
    const r = new Run().on();
    const full = { p1W: -300, socketW: -250, soc: 100, holds: null };
    r.many(8, full);
    expect(r.phase()).toBe('idle');
    expect(r.acts.filter(a => a === 'back')).toHaveLength(2);
    expect(r.tells).toEqual([]);
  });

  it('a battery that cannot be read back: answered, and standing still', () => {
    const r = new Run().on({ holds: null });
    r.look({ ...STORING, soc: 49, holds: null });
    // Slow: it still delivers for 3 minutes. Asked again, not told.
    for (let i = 0; i < 3; i++) {
      expect(r.look({ p1W: 1 + i, socketW: -300, holds: null })).toBe('back');
    }
    expect(r.look({ p1W: 300, socketW: 37, holds: null })).toBe('none');
    expect(r.tells).toEqual([]);
  });

  it.each([
    ['gives 60 W, near standing still', { p1W: 2, socketW: -60 }],
    ['has not begun yet', { p1W: 300, socketW: 37 }],
    ['has no reading of its socket', { socketW: null }],
  ])('and one answer is not enough when it %s', (_n, over) => {
    const r = new Run().on({ holds: null });
    r.look({ ...STORING, soc: 49, holds: null });
    expect(r.look({ ...over, holds: null })).toBe('back');
    expect(r.phase()).toBe('back');
    expect(r.look({ ...over, holds: null })).toBe('none');
    expect(r.phase()).toBe('idle');
    expect(r.tells).toEqual([]);
  });

  it('a try without an answer does not count as one', () => {
    const r = new Run().on({ holds: null });
    const still = { p1W: 300, socketW: 37, holds: null };
    r.look({ ...STORING, soc: 49, holds: null }, false);
    expect(r.look(still)).toBe('back');
    expect(r.look(still)).toBe('back');
    r.kept = readSun(sunText(r.kept)); // also over a restart
    expect(r.look(still)).toBe('none');
  });

  it('switching on without an answer: it must hold', () => {
    const r = new Run();
    r.many(2);
    expect(r.look({}, false)).toBe('on');
    expect(r.kept.st.phase).toBe('back');
    expect(r.end()).toBe('lost');
    expect(r.look({ holds: null })).toBe('back');
  });

  it('stopped in the middle of switching on: after the start it must hold', () => {
    const r = new Run();
    r.many(2);
    r.now += MIN;
    const step = sunStep(r.kept, { ...LOOK, nowMs: r.now, p1W: -433 });
    expect(step.act).toBe('on');
    r.kept = readSun(sunText(step.kept)); // no word on the write
    expect(r.look({ holds: null })).toBe('back');
    expect(r.look({ holds: true })).toBe('none');
    expect(r.kept.rows[0]).toMatchObject({ why: 'restart' });
  });

  it('a write that ends after the plan took over changes nothing', () => {
    const r = new Run();
    r.many(2);
    r.now += MIN;
    const step = sunStep(r.kept, { ...LOOK, nowMs: r.now, p1W: -433 });
    const over = sunOver(step.kept, 'plan', r.now);
    expect(sunWrote(over, 'on', true, r.now, r.now)).toBe(over);
    expect(sunWrote(over, 'back', true, r.now, r.now)).toBe(over);
    expect(over.rows[0]?.why).toBe('plan');
    expect(sunOver(over, 'live', r.now)).toBe(over);
  });
});

describe('sun-hold: at most 6 switches an hour', () => {
  it('a time that the plan or the end of Live stops counts as two', () => {
    for (const why of ['plan', 'live', 'other'] as const) {
      const r = new Run().on();
      const begun = r.kept.st.at;
      expect(begun).toHaveLength(1);
      r.kept = sunOver(r.kept, why, r.now);
      expect(r.kept.st.at).toEqual([...begun, r.now]);
      // Not once more when it is over already.
      expect(sunOver(r.kept, why, r.now).st.at).toHaveLength(2);
    }
    // Stopped while the first command is still being written.
    const w = new Run();
    w.many(2);
    w.now += MIN;
    const step = sunStep(w.kept, { ...LOOK, nowMs: w.now, p1W: -433 });
    expect(step.act).toBe('on');
    expect(sunOver(step.kept, 'plan', w.now).st.at).toHaveLength(2);
    // On its way back it was counted already.
    const b = new Run().on();
    b.look({ ...STORING, soc: 49 });
    expect(b.kept.st.at).toHaveLength(2);
    expect(sunOver(b.kept, 'plan', b.now).st.at).toHaveLength(2);
  });

  it('three times that the plan stops: not a fourth in that hour', () => {
    const r = new Run();
    let begun = 0;
    const from = r.now;
    while (r.now - from < 58 * MIN) {
      if (r.look({ holds: true }) !== 'on') continue;
      begun++;
      r.look(STORING);
      r.kept = sunOver(r.kept, 'plan', r.now);
    }
    expect(begun).toBe(3);
  });

  it('a plan run that began before the switch does not lose it', () => {
    const r = new Run();
    r.many(3);
    const on = r.now;
    const over = sunEnds(r.kept, 'plan', on - 8_000);
    expect(over.st.at).toEqual([on, on - 8_000]);
    // A clock put back an hour: those of "later" say nothing.
    expect(sunEnds(r.kept, 'plan', on - 60 * MIN).st.at).toHaveLength(1);
  });
});

describe('sun-hold: the limits hold in every order of events', () => {
  it('30 000 looks at random', () => {
    const rand = rng(7);
    const pickOf = <T>(xs: readonly T[]): T =>
      xs[Math.floor(rand() * xs.length)]!;
    let kept = SUN_NOTHING_KEPT;
    let now = T0;
    const switches: number[] = [];
    let backAt = -Infinity;
    let begun = 0;
    for (let i = 0; i < 30_000; i++) {
      now += rand() < 0.02 ? 5 * MIN : MIN;
      const good = rand() < 0.9;
      const l: SunLook = {
        ...LOOK,
        nowMs: now,
        enabled: good || rand() < 0.5,
        hold: good ? 'yes' : pickOf(['no', 'next', 'ending', 'yes'] as const),
        p1W: good ? -500 * rand() : pickOf([null, 80, 0, -30]),
        socketW: good ? 37 : pickOf([null, -200, 300, 37]),
        soc: pickOf([29, 30, 31, 50, 50, 51, 99, 100]),
        roomW: good ? null : pickOf([0, 5000]),
        dataAgeS: good ? 5 : pickOf([null, 5, 300]),
        holds: pickOf([true, true, false, null]),
      };
      const was = kept.st.phase;
      const r = sunStep(kept, l);
      kept = r.kept;
      if (r.act === 'on') {
        begun++;
        expect(was).toBe('idle');
        expect(l).toMatchObject({ enabled: true, hold: 'yes', socketW: 37 });
        expect(l.p1W).toBeLessThanOrEqual(l.soc! <= 31 ? -400 : -100);
        expect(l.soc).toBeGreaterThanOrEqual(30);
        expect(l.soc).toBeLessThan(100);
        expect(now - backAt).toBeGreaterThanOrEqual(SUN_PAUSE_MS);
        switches.push(now);
      }
      if (r.act === 'back' && was === 'on') switches.push(now);
      if (r.act !== 'none') {
        const ok = rand() < 0.8;
        kept = sunWrote(kept, r.act, ok, now, now);
        if (r.act === 'back') backAt = now;
        if (r.act === 'on' && !ok) switches.push(now);
      }
      const hour = switches.filter(t => now - t < 60 * MIN);
      expect(hour.length).toBeLessThanOrEqual(SUN_MAX_SWITCHES);
      if (kept.st.phase === 'on') {
        expect(l.enabled && l.hold !== 'no').toBe(true);
      }
      expect(kept.rows.length).toBeLessThanOrEqual(SUN_ROWS);
      expect(kept.days.length).toBeLessThanOrEqual(SUN_DAYS);
    }
    expect(begun).toBeGreaterThan(200);
  });
});

describe('sun-hold: the counts', () => {
  it('into the battery, out of it and to the grid, per time and per day', () => {
    const r = new Run();
    r.many(63, { hold: 'yes', soc: 100, p1W: -600 });
    // The first look counts nothing: how long before it is not known.
    expect(r.kept.days[0]?.exp).toBeCloseTo(620, 0);
    expect(r.kept.days[0]?.held).toBe(62);
    const s = new Run().on({ holds: true });
    for (let i = 0; i < 59; i++) {
      s.look({ ...STORING, p1W: i % 2 ? -59 : -61, socketW: 637 });
    }
    s.many(3, { ...STORING, p1W: 1, socketW: -600 });
    const row = s.kept.rows[0]!;
    expect(row.in).toBeCloseTo(400 / 60 + 590.6, 0); // the plug moves by 0,6 W;
    expect(row.out).toBeCloseTo(30, 0);
    expect(row.exp).toBeCloseTo(59, 0);
    expect(s.kept.days[0]).toMatchObject({ date: '2027-04-10', n: 1 });
    // A slow battery goes on after it was told to hold: still counted.
    s.look({ p1W: 1, socketW: -600, holds: true });
    s.look({ p1W: 1, socketW: -600, holds: true });
    expect(s.kept.rows[0]!.out).toBeCloseTo(50, 0);
  });

  it('counts nothing outside a hold', () => {
    const r = new Run();
    r.many(5, { hold: 'no' });
    expect(r.kept.days).toEqual([]);
  });
});

describe('sun-hold: the quarters of the plan', () => {
  const rows = ['HOLD', 'G1200', 'HOLD', 'SELF', 'HOLD', 'HOLD', 'HOLD'].map(
    (a, i) => ({ t: T0 + i * Q, a })
  );
  const at = (qs: number[]): number[] => qs.map(t => (t - T0) / Q);

  it('only where the plan holds by its own choice, and somebody is home', () => {
    expect(at(sunQuarters(rows))).toEqual([0, 2, 4, 5, 6]);
    expect(
      at(
        sunQuarters(rows, [
          { kind: 'strategy', strategy: 'hold' },
          { kind: 'charge' },
          { kind: 'strategy', strategy: 'no_discharge' },
          null,
          { kind: 'strategy', strategy: 'trade' },
          { kind: 'discharge' },
          null,
        ])
      )
    ).toEqual([4, 6]);
    const away = [null, null, 80, null, null, 80, null];
    expect(at(sunQuarters(rows, undefined, away))).toEqual([0, 4, 6]);
    expect(sunQuarters([{ t: T0, a: 'HOLD', tr: 1 }])).toEqual([]);
  });

  it('what they say about this moment', () => {
    const qs = [T0, T0 + Q];
    expect(sunHoldNow(T0 + MIN, T0, qs)).toBe('yes');
    expect(sunHoldNow(T0 + Q + 9 * MIN, T0 + Q, qs)).toBe('yes');
    expect(sunHoldNow(T0 + Q + 11 * MIN, T0 + Q + 6 * MIN, qs)).toBe('ending');
    expect(sunHoldNow(T0 + 2 * Q, T0 + 2 * Q - MIN, qs)).toBe('next');
    expect(sunHoldNow(T0 + 2 * Q + MIN, T0 + 2 * Q, qs)).toBe('no');
    expect(sunHoldNow(T0 + 12 * MIN, T0, qs)).toBe('no'); // an old plan
    expect(sunHoldNow(T0, null, qs)).toBe('no');
  });
});

describe('sun-hold: on paper, kept and read', () => {
  it('turns the real meters into what they would show', () => {
    // Really the battery helps with 300 W; the roof has 500 W over then.
    const l = { ...LOOK, p1W: -837, socketW: -300 };
    expect(sunPaperLook(l, 'idle', 2400, 800)).toMatchObject({
      p1W: -500,
      socketW: 37,
      holds: null,
    });
    expect(sunPaperLook(l, 'on', 2400, 800)).toMatchObject({
      p1W: 0,
      socketW: 537,
    });
    expect(sunPaperLook(l, 'on', 300, 800)).toMatchObject({
      p1W: -200,
      socketW: 337,
    });
    // A shortage: it would help the house.
    const short = { ...LOOK, p1W: 1000, socketW: 37 };
    expect(sunPaperLook(short, 'on', 2400, 800)).toMatchObject({
      p1W: 200,
      socketW: -763,
    });
    expect(sunPaperLook({ ...l, p1W: null }, 'on', 1, 1).p1W).toBeNull();
  });

  it('goes on after it was kept, and takes nothing from a broken text', () => {
    const r = new Run().on();
    expect(readSun(sunText(r.kept)).st).toEqual(r.kept.st);
    const again = readSun(sunText(r.kept));
    expect(readSun(sunText(again))).toEqual(again);
    for (const raw of [null, undefined, '', 'x', '[]', '{}', '{"st":3}']) {
      expect(readSun(raw)).toEqual(SUN_NOTHING_KEPT);
    }
    expect(
      readSun('{"st":{"phase":"zz","at":["a",4]},"rows":[{"w":1}],"days":[5]}')
    ).toEqual({ st: { ...SUN_NOTHING_KEPT.st, at: [4] }, rows: [], days: [] });
  });

  it('is off for anything but true', () => {
    for (const v of [undefined, null, false, 'true', 1, {}]) {
      expect(readSunHold(v)).toBe(false);
    }
    expect(readSunHold(true)).toBe(true);
  });
});
