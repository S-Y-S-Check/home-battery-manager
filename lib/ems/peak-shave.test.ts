import { describe, expect, it } from 'vitest';
import {
  middleOf,
  readShave,
  readShaveKept,
  SHAVE_NOTHING,
  shaveLimit,
  shaveOver,
  shaveRoom,
  shaveRun,
  shaveStep,
  shaveText,
  type ShaveKept,
  type ShaveLook,
} from './peak-shave';

/** Peak shaving (M71): the rules by themselves, look by look. */
const MIN = 60_000;
const T0 = Date.parse('2026-12-10T10:00:20Z');

const LOOK: ShaveLook = {
  nowMs: T0,
  date: '2026-12-10',
  on: true,
  limitW: 3000,
  p1W: 330,
  p1AgeS: 2,
  socketW: 37,
  socketAgeS: 2,
  ownW: 37,
  wantW: 0,
  freeW: 0,
  spW: 0,
  paper: false,
  help: false,
  hold: true,
  soc: 60,
  dataAgeS: 5,
  floorPct: 20,
  giveW: 1100,
  capKwh: 7.2,
  etaD: 0.91,
  groupOk: true,
  sunSwitches: 0,
};

/** A house and a battery that does at once what it is told. */
function world(over: Partial<ShaveLook> = {}) {
  let kept: ShaveKept = SHAVE_NOTHING;
  let now = T0;
  let k = 0;
  const w = {
    get kept() {
      return kept;
    },
    get now() {
      return now;
    },
    set: (next: ShaveKept) => void (kept = next),
    /** One look at a house (W, its battery aside) and a wish to charge. */
    look(houseW: number, wantW = 0, more: Partial<ShaveLook> = {}) {
      const spW = Math.min(wantW, kept.st.cap?.w ?? Infinity);
      const socketW = 37 + spW + (k++ % 3);
      const r = shaveStep(kept, {
        ...LOOK,
        ...over,
        nowMs: now,
        p1W: houseW - 37 + socketW - (k % 2),
        socketW,
        wantW,
        freeW: wantW,
        spW,
        hold: wantW === 0,
        ...more,
      });
      kept = r.kept;
      now += MIN;
      return r;
    },
    many(n: number, houseW: number, wantW = 0, more = {}) {
      return Array.from({ length: n }, () => w.look(houseW, wantW, more).capW);
    },
    skip: (ms: number) => void (now += ms),
  };
  return w;
}

describe('the settings', () => {
  it('off, 3000 W and no help until chosen', () => {
    const of = (o: Record<string, unknown>) => readShave(k => o[k]);
    expect(of({})).toEqual({ on: false, limitW: 3000, help: false });
    expect(of({ emsShave: 1, emsShaveW: '2500', emsShaveHelp: 'yes' })).toEqual(
      { on: false, limitW: 3000, help: false }
    );
    expect(of({ emsShave: true, emsShaveW: 2500, emsShaveHelp: true })).toEqual(
      { on: true, limitW: 2500, help: true }
    );
  });

  it('the limit: whole steps down, within its range', () => {
    expect([2580, 1400, 1500, 99_000, NaN, null].map(shaveLimit)).toEqual([
      2500,
      1500,
      1500,
      17_000,
      null,
      null,
    ]);
  });

  it('room: 200 W free, steps of 50 W, under 300 W nothing', () => {
    expect(shaveRoom(3000, 2310)).toBe(450);
    expect(shaveRoom(3000, 2500)).toBe(300);
    expect(shaveRoom(3000, 2501)).toBe(0);
    expect(shaveRoom(3000, -500)).toBe(3300);
  });

  it('the middle value of a profile', () => {
    expect(middleOf([null, 500, 100, undefined, 300])).toBe(300);
    expect(middleOf([null])).toBeNull();
  });
});

describe('A: the ceiling', () => {
  it('a kettle beside a charge: down at once, up again after 10 minutes', () => {
    const w = world();
    expect(w.many(5, 330, 2400)).toEqual([null, null, null, null, null]);
    expect(w.look(2310, 2400).capW).toBe(450);
    w.many(2, 2310, 2400);
    // The kettle is off: kept for 10 minutes in all, then all of it.
    expect(w.many(7, 330, 2400)).toEqual(Array(7).fill(450));
    expect(w.look(330, 2400).capW).toBeNull();
    expect(w.kept.rows).toMatchObject([
      { k: 'less', top: 2310, why: 'room', off: w.now - MIN },
    ]);
  });

  it('two machines: no charging at all', () => {
    const w = world();
    w.many(3, 330, 2400);
    expect(w.look(2310, 2400).capW).toBe(450);
    expect(w.look(4300, 2400).capW).toBe(450); // the battery still follows
    expect(w.look(4300, 2400).capW).toBe(0);
  });

  it('up a part: at most every 10 minutes, from 300 W more', () => {
    const w = world();
    w.many(3, 330, 2400);
    expect(w.look(2310, 2400).capW).toBe(450);
    expect(w.many(9, 1500, 2400)).toEqual(Array(9).fill(450));
    expect(w.look(1500, 2400).capW).toBe(1300);
    expect(w.many(9, 1000, 2400)).toEqual(Array(9).fill(1300));
    expect(w.look(1000, 2400).capW).toBe(1800);
    // Less than 300 W more is not worth it.
    expect(w.many(12, 800, 2400)).toEqual(Array(12).fill(1800));
  });

  it('not for less than 100 W', () => {
    const w = world();
    expect(w.many(3, 440, 2400)).toEqual([null, null, null]);
    expect(w.look(520, 2400).capW).toBe(2250);
  });

  it('only while the plan charges, and only what it asks', () => {
    const w = world();
    expect(w.many(4, 4000, 0)).toEqual([null, null, null, null]);
    expect(w.many(4, 1500, 1200)).toEqual([null, null, null, null]);
    w.look(2310, 1200);
    expect(w.kept.st.cap?.w).toBe(450);
    expect(w.look(2310, 0).capW).toBeNull();
    expect(w.kept.rows[0]?.why).toBe('plan');
  });

  it('a plug that tells it later than the meter is no peak of the house', () => {
    const w = world();
    w.many(3, 330, 0);
    // Charging began: the meter shows it, the plug says 37 W for two looks.
    const late = { p1W: 330 + 2400, socketW: 38, spW: 2400 };
    expect(w.look(330, 2400, late).capW).toBeNull();
    expect(w.look(330, 2400, { ...late, socketW: 39 }).capW).toBeNull();
    expect(w.many(3, 330, 2400)).toEqual([null, null, null]);
    // And a kettle in those minutes is seen all the same.
    const v = world();
    v.many(3, 330, 0);
    const both = { p1W: 2310 + 2400, socketW: 38, spW: 2400 };
    expect(v.look(2310, 2400, both).capW).toBe(450);
  });

  it('a slow battery that charges less now is not lowered twice', () => {
    const w = world();
    w.many(3, 330, 2400);
    w.look(2310, 2400);
    // The meter shows 450 W already, the plug still 2400 W, or the reverse.
    const fast = { p1W: 2310 + 450, socketW: 2439, spW: 450 };
    const slow = { p1W: 2310 + 2400, socketW: 488, spW: 450 };
    expect(w.look(2310, 2400, fast).capW).toBe(450);
    expect(w.look(2310, 2400, slow).capW).toBe(450);
  });

  it('a plug that hangs: the power that was asked counts', () => {
    const w = world();
    w.many(3, 330, 0);
    const hung = { socketW: 37, spW: 2400, p1W: 0 };
    for (let i = 0; i < 12; i++) {
      const p1W = 330 + 2400 + (i % 4);
      expect(w.look(330, 2400, { ...hung, p1W }).capW).toBeNull();
    }
    expect(w.look(2310, 2400, { ...hung, p1W: 4710 }).capW).toBe(450);
    // And the ceiling ends as always, though the plug still says 37 W.
    const after = Array.from({ length: 16 }, (_, i) => {
      const p1W = 330 + 450 + (i % 4);
      return w.look(330, 2400, { ...hung, spW: 450, p1W }).capW;
    });
    expect(after[8]).toBe(450);
    expect(after.at(-1)).toBeNull();
  });

  it.each([
    ['gone', { p1W: null }],
    ['old', { p1AgeS: 300 }],
    ['stuck', { p1W: 4710 }],
  ])('a grid meter that is %s: no new ceiling, an old one ends', (_n, bad) => {
    const w = world();
    w.many(3, 330, 2400);
    w.look(2310, 2400);
    w.look(2310, 2400, { p1W: 4710 });
    const caps = w.many(16, 2310, 2400, bad);
    expect(caps[3]).toBeLessThanOrEqual(450);
    expect(caps.at(-1)).toBeNull();
    expect(w.kept.rows[0]?.why).toBe('data');
  });

  it('the battery that goes on charging is asked again, after 4 minutes', () => {
    const w = world();
    w.many(3, 330, 2400);
    w.look(2310, 2400);
    const deaf = (i: number) => ({ socketW: 2437 + i, p1W: 2310 + 2400 + i });
    const again = Array.from(
      { length: 9 },
      (_, i) => w.look(2310, 2400, deaf(i % 3)).again
    );
    expect(again).toEqual([
      false,
      false,
      false,
      true,
      false,
      false,
      false,
      true,
      false,
    ]);
  });

  it('a charge that begins beside an oven begins low', () => {
    const w = world();
    w.many(4, 2300, 0);
    const ask = {
      ...LOOK,
      nowMs: w.now,
      p1W: 2300,
      socketW: 37,
      wantW: 2400,
      spW: 0,
    };
    const r = shaveRun(w.kept, ask);
    expect(r.capW).toBe(500);
    expect(r.kept.rows[0]).toMatchObject({ k: 'less', off: null });
    expect(shaveRun(w.kept, { ...ask, wantW: 0 }).capW).toBeNull();
  });

  it('a long time without the app: begun afresh', () => {
    const w = world();
    w.many(3, 330, 2400);
    w.look(2310, 2400);
    w.skip(20 * MIN);
    expect(w.look(330, 2400).capW).toBeNull();
    expect(w.kept.rows[0]?.why).toBe('restart');
  });

  it('switched off: over at once', () => {
    const w = world();
    w.many(3, 330, 2400);
    w.look(2310, 2400);
    expect(w.look(2310, 2400, { on: false }).capW).toBeNull();
    expect(w.kept.rows[0]?.why).toBe('off');
  });
});

describe('the house over the limit, for the flow card', () => {
  it('when it comes over it, at most every 10 minutes', () => {
    const w = world();
    const over = (n: number, house: number): Array<number | null> =>
      Array.from({ length: n }, () => w.look(house).overW).map(
        x => x && Math.round(x / 10) * 10
      );
    expect(over(3, 330)).toEqual([null, null, null]);
    expect(over(3, 3400)).toEqual([3400, null, null]);
    expect(over(2, 330)).toEqual([null, null]);
    expect(over(2, 3500)).toEqual([null, null]); // too soon
    over(6, 330);
    expect(over(2, 3600)).toEqual([3600, null]);
    expect(w.kept.days[0]?.n).toBe(3);
  });

  it('someone else steers the battery: at the second look', () => {
    const w = world({ paper: true });
    const look = (): number | null => w.look(3400, 0, { spW: null }).overW;
    expect([look(), look(), look()]).toEqual([null, 3400, null]);
  });

  it('charging is not the house', () => {
    const w = world();
    expect(w.many(3, 900, 2400)).not.toContain(3000);
    expect(w.kept.days[0]?.n ?? 0).toBe(0);
  });
});

describe('B: helping while holding, on paper', () => {
  const help = { help: true };
  const on = (w: ReturnType<typeof world>): boolean =>
    w.kept.st.helpMs !== null;

  it('after two looks over the limit, until two looks 300 W under it', () => {
    const w = world(help);
    w.many(3, 330);
    w.look(4300);
    expect(on(w)).toBe(false);
    w.look(4300);
    expect(on(w)).toBe(true);
    w.many(5, 4300);
    w.many(3, 2800); // under the limit, not by 300 W
    expect(on(w)).toBe(true);
    w.look(2600);
    expect(on(w)).toBe(true);
    w.look(2600);
    expect(on(w)).toBe(false);
    const row = w.kept.rows[0]!;
    expect(row).toMatchObject({
      k: 'help',
      p: 1,
      top: 4300,
      lag: MIN,
      why: 'room',
    });
    // 9 of its 10 minutes at 1100 W; the first the battery is on its way.
    expect(Math.round(row.wh)).toBe(165);
    expect(row.o0).toBeGreaterThan(row.o1);
    expect(w.kept.days[0]).toMatchObject({ sw: 2, less: 0 });
  });

  it('never a ceiling, never anything to write', () => {
    const w = world(help);
    for (let i = 0; i < 20; i++) {
      const r = w.look(4300);
      expect([r.capW, r.again]).toEqual([null, false]);
    }
    expect(on(w)).toBe(true);
  });

  it.each([
    ['off', { help: false }],
    ['plan', { hold: false }],
    ['group', { groupOk: false }],
    ['data', { dataAgeS: 300 }],
    ['data', { p1W: null }],
    ['reserve', { soc: 21 }],
  ])('ends at once: %s', (why, more) => {
    const w = world(help);
    w.many(4, 4300);
    expect(on(w)).toBe(true);
    w.look(4300, 0, more);
    expect(on(w)).toBe(false);
    expect(w.kept.rows[0]?.why).toBe(why);
    // And does not begin like that either.
    const v = world(help);
    v.many(5, 4300, 0, more);
    expect(on(v)).toBe(false);
  });

  it('the power it gave on paper counts for the reserve', () => {
    const w = world(help);
    // 25 % and 1100 W: 4 % (0,29 kWh, less its loss) is some 14 minutes.
    let n = 0;
    for (; n < 40; n++) {
      w.look(4300, 0, { soc: 25 });
      if (n > 2 && !on(w)) break;
    }
    expect(w.kept.rows[0]?.why).toBe('reserve');
    expect(n).toBeGreaterThan(10);
    expect(n).toBeLessThan(18);
  });

  it('5 minutes of rest, and 6 switches an hour with those of the sun', () => {
    const w = world(help);
    const times = (sunSwitches: number): number => {
      const v = world({ ...help, sunSwitches });
      for (let i = 0; i < 6; i++) {
        v.many(3, 4300);
        v.many(5, 330);
      }
      return v.kept.rows.length;
    };
    w.many(3, 4300);
    w.many(2, 330);
    w.many(4, 4300);
    expect(w.kept.rows).toHaveLength(1);
    w.many(3, 4300);
    expect(w.kept.rows).toHaveLength(2);
    expect([times(0), times(2), times(5)]).toEqual([3, 2, 0]);
  });

  it('a charge of the plan ends it, and its own row begins', () => {
    const w = world(help);
    w.many(4, 4300);
    w.look(2310, 2400, { spW: 0, socketW: 38, p1W: 2310 });
    expect(w.kept.rows.map(r => [r.k, r.why])).toEqual([
      ['less', null],
      ['help', 'plan'],
    ]);
    expect(on(w)).toBe(false);
  });
});

describe('what is counted', () => {
  it('charging put off, and what that took off above the limit', () => {
    const w = world();
    w.many(3, 330, 2400);
    w.many(3, 2310, 2400);
    const row = w.kept.rows[0]!;
    // Two minutes of 1950 W less; without it 1710 W over the limit.
    expect(Math.round(row.wh)).toBe(65);
    expect(Math.round(row.o0)).toBe(57);
    expect(row.o1).toBe(0);
    expect(row.lag).toBe(MIN);
    expect(Math.round(w.kept.days[0]!.cut)).toBe(57);
  });

  it('what the plan put off beforehand too', () => {
    const w = world();
    w.many(4, 330, 2000, { freeW: 2400 });
    expect(Math.round(w.kept.days[0]!.less)).toBe(20);
    expect(w.kept.rows).toEqual([]);
  });

  it('the highest quarter of the month: on the meter, without it, with help', () => {
    const w = world({ help: true });
    w.many(20, 330, 2400);
    w.many(35, 2310, 2400);
    w.many(40, 4300);
    const [m] = w.kept.months;
    expect(m?.month).toBe('2026-12');
    expect(Math.abs(m!.w - 4300)).toBeLessThan(60);
    expect(Math.abs(m!.w0 - 4710)).toBeLessThan(60);
    expect(Math.abs(m!.wh - 3250)).toBeLessThan(120);
  });

  it('no month on paper, nor from a quarter with half its looks', () => {
    const w = world({ paper: true });
    w.many(40, 4300);
    expect(w.kept.months).toEqual([]);
    const v = world();
    v.many(5, 4300);
    v.skip(20 * MIN);
    v.many(3, 330);
    expect(v.kept.months).toEqual([]);
  });

  it('20 times, 14 days, 13 months', () => {
    let kept: ShaveKept = {
      ...SHAVE_NOTHING,
      rows: Array.from({ length: 30 }, (_, i) => ({
        k: 'less' as const,
        on: i,
        off: i,
        top: 1,
        lag: null,
        wh: 1,
        o0: 1,
        o1: 1,
        why: 'room' as const,
      })),
      days: Array.from({ length: 20 }, (_, i) => ({
        date: `2026-11-${10 + i}`,
        n: 1,
        less: 1,
        cut: 1,
        give: 1,
        cutHelp: 1,
        sw: 1,
      })),
      months: Array.from({ length: 20 }, (_, i) => ({
        month: `20${10 + i}-01`,
        w: 1,
        w0: 1,
        wh: 1,
      })),
    };
    kept = readShaveKept(shaveText(kept));
    expect([kept.rows.length, kept.days.length, kept.months.length]).toEqual([
      20, 14, 13,
    ]);
  });
});

describe('kept over a restart', () => {
  it('the same after writing and reading', () => {
    const w = world({ help: true });
    w.many(3, 330, 2400);
    w.many(3, 2310, 2400);
    w.many(20, 4300);
    const again = readShaveKept(shaveText(w.kept));
    expect(JSON.parse(shaveText(again))).toEqual(JSON.parse(shaveText(w.kept)));
    expect(again.st.helpMs).toBe(w.kept.st.helpMs);
    expect(again.rows).toHaveLength(2);
  });

  it.each([null, '', '{', '[]', '{"st":1}', '{"rows":[]}'])(
    'nothing from %s',
    raw => expect(readShaveKept(raw)).toBe(SHAVE_NOTHING)
  );

  it('the app stopped steering: the row closes, the switches stay', () => {
    const w = world({ help: true });
    w.many(4, 4300);
    const off = shaveOver(w.kept, 'live', w.now);
    expect(off.rows[0]).toMatchObject({ why: 'live', off: w.now });
    expect(off.st.at).toHaveLength(2);
    expect(off.st.freeMs).toBe(w.now + 5 * MIN);
  });
});
