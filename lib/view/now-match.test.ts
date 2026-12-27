import { describe, expect, it } from 'vitest';
import {
  atFloor,
  emptyAt,
  batteryDoes,
  batteryDoesNow,
  DEAD_BAND_W,
  nowMatch,
  passesSunOn,
  STANDBY_W,
  type NowMatchInput,
} from './now-match';

// 0.6.0: "levert 204 W aan het huis" while the cells gave nothing: the
// battery only passed the power of its own panels on.
describe('passesSunOn: the socket gives, but it is the own sun', () => {
  it('cells still or charging and the panels cover it: the sun is passed on', () => {
    expect(passesSunOn({ socketW: -204, cellsW: 0, pvDcW: 215 })).toBe(true);
    // The rest of the sun charges the cells meanwhile.
    expect(passesSunOn({ socketW: -204, cellsW: 300, pvDcW: 530 })).toBe(true);
    // The cells within the dead band: standing still.
    expect(
      passesSunOn({ socketW: -204, cellsW: -DEAD_BAND_W, pvDcW: 215 })
    ).toBe(true);
    // The two readings are not of the same second.
    expect(passesSunOn({ socketW: -204, cellsW: 0, pvDcW: 154 })).toBe(true);
  });

  it('the cells discharge: it delivers', () => {
    expect(passesSunOn({ socketW: -404, cellsW: -404, pvDcW: 23 })).toBe(false);
    expect(
      passesSunOn({ socketW: -204, cellsW: -DEAD_BAND_W - 1, pvDcW: 215 })
    ).toBe(false);
  });

  it('the panels do not cover what goes out: it delivers', () => {
    expect(passesSunOn({ socketW: -204, cellsW: 0, pvDcW: 153 })).toBe(false);
    expect(passesSunOn({ socketW: -800, cellsW: -20, pvDcW: 100 })).toBe(false);
  });

  it('standing still or charging on the socket: nothing is passed on', () => {
    expect(passesSunOn({ socketW: -DEAD_BAND_W, cellsW: 0, pvDcW: 60 })).toBe(
      false
    );
    expect(passesSunOn({ socketW: 600, cellsW: 900, pvDcW: 400 })).toBe(false);
  });

  it('a reading is missing: not said', () => {
    expect(passesSunOn({ socketW: null, cellsW: 0, pvDcW: 215 })).toBe(false);
    expect(passesSunOn({ socketW: -204, cellsW: null, pvDcW: 215 })).toBe(
      false
    );
    expect(passesSunOn({ socketW: -204, cellsW: 0, pvDcW: null })).toBe(false);
    expect(passesSunOn({ socketW: -204, cellsW: Number.NaN, pvDcW: 215 })).toBe(
      false
    );
  });
});

const base: NowMatchInput = {
  kind: 'hold',
  w: 0,
  gridW: 0,
  socPct: 60,
  minPct: 10,
};
const same = (x: Partial<NowMatchInput>): boolean | undefined =>
  nowMatch({ ...base, ...x })?.same;

describe('batteryDoes: ± 50 W is standing still', () => {
  it('the stand-by (36 W in) is no charging, a few watts out no delivering', () => {
    expect(DEAD_BAND_W).toBe(50);
    expect(batteryDoes(36)).toBe('idle');
    expect(batteryDoes(-30)).toBe('idle');
    expect(batteryDoes(50)).toBe('idle');
    expect(batteryDoes(-50)).toBe('idle');
    expect(batteryDoes(51)).toBe('takes');
    expect(batteryDoes(-404)).toBe('gives');
  });

  it('no value: no answer', () => {
    for (const w of [null, undefined, Number.NaN, '12', Infinity]) {
      expect(batteryDoes(w)).toBeNull();
    }
  });
});

describe('nowMatch: = or ≠', () => {
  it('18-12 14:10: the plan holds, Sunpura AI delivers 404 W: ≠', () => {
    expect(nowMatch({ ...base, w: -404, gridW: 10 })).toEqual({
      does: 'gives',
      w: -404,
      same: false,
    });
  });

  it('hold: standing still is the same, also with the stand-by', () => {
    expect(same({ w: 0 })).toBe(true);
    expect(same({ w: 36 })).toBe(true);
    expect(same({ kind: 'res', w: -20 })).toBe(true);
  });

  it('hold: the own sun may charge it; the grid may not', () => {
    expect(same({ w: 400, gridW: -100 })).toBe(true);
    expect(same({ w: 400, gridW: 20 })).toBe(true);
    expect(same({ w: 400, gridW: 380 })).toBe(false);
    expect(same({ w: 400, gridW: null })).toBe(true);
  });

  it('0.6.7: hold and reserve: only passing the own sun on is the same', () => {
    const sun = { w: -204, cellsW: 4, pvDcW: 215, gridW: 10 };
    expect(same({ kind: 'hold', ...sun })).toBe(true);
    expect(same({ kind: 'res', ...sun })).toBe(true);
    // What it does stays what the socket gives.
    expect(nowMatch({ ...base, ...sun })?.does).toBe('gives');
    // The cells give, the panels do not cover it, or a reading is missing.
    expect(same({ ...sun, cellsW: -210 })).toBe(false);
    expect(same({ ...sun, pvDcW: 100 })).toBe(false);
    expect(same({ ...sun, pvDcW: null })).toBe(false);
    expect(same({ ...sun, cellsW: null })).toBe(false);
    // The other kinds of plan as before.
    expect(same({ kind: 'charge', ...sun })).toBe(false);
    expect(same({ kind: 'self', ...sun })).toBe(true);
    expect(same({ kind: 'self', ...sun, gridW: -120 })).toBe(false);
  });

  it('charging from the grid: only when it takes in', () => {
    expect(same({ kind: 'charge', w: 2400, gridW: 2700 })).toBe(true);
    expect(same({ kind: 'charge', w: 36 })).toBe(false);
    expect(same({ kind: 'charge', w: -404 })).toBe(false);
  });

  it('discharging and selling: only when it delivers', () => {
    expect(same({ kind: 'dis', w: -800, gridW: -300 })).toBe(true);
    expect(same({ kind: 'sell', w: -2000, gridW: -1600 })).toBe(true);
    expect(same({ kind: 'dis', w: 0 })).toBe(false);
    expect(same({ kind: 'sell', w: 1000 })).toBe(false);
  });

  it('self-consumption: delivering to the house is the same', () => {
    expect(same({ kind: 'self', w: -404, gridW: 10 })).toBe(true);
    // Delivering while power goes to the grid: not self-consumption.
    expect(same({ kind: 'self', w: -800, gridW: -400 })).toBe(false);
    // 0.7.4 (27-12-2026, 579 W with a bit to the grid): the kettle went off.
    expect(same({ kind: 'self', w: -579, gridW: -150 })).toBe(true);
    expect(same({ kind: 'self', w: -60, gridW: -55 })).toBe(false);
  });

  it('self-consumption: the sun charges it, or there is nothing to give', () => {
    expect(same({ kind: 'self', w: 600, gridW: -40 })).toBe(true);
    expect(same({ kind: 'self', w: 600, gridW: 650 })).toBe(false);
    expect(same({ kind: 'self', w: 0, gridW: 5 })).toBe(true);
    // The house takes from the grid while the battery stands still ...
    expect(same({ kind: 'self', w: 0, gridW: 400 })).toBe(false);
    // ... unless it is empty (at its lower limit).
    expect(same({ kind: 'self', w: 0, gridW: 400, socPct: 11 })).toBe(true);
    expect(
      same({ kind: 'self', w: 0, gridW: 400, socPct: 11, minPct: null })
    ).toBe(false);
  });

  it('no plan or no measured power: no sign at all', () => {
    expect(nowMatch({ ...base, kind: null })).toBeNull();
    expect(nowMatch({ ...base, w: null })).toBeNull();
    expect(nowMatch({ ...base, w: Number.NaN })).toBeNull();
  });
});

describe('0.6.3: the stand-by at the lower limit is standing still', () => {
  const at = { w: 52, gridW: 640, socPct: 10, minPct: 10, cellsW: 0 };

  it('up to STANDBY_W with the cells still, whatever the plan says', () => {
    expect(STANDBY_W).toBe(150);
    for (const w of [51, 52, STANDBY_W]) {
      expect(batteryDoesNow({ ...at, w })).toBe('idle');
    }
    expect(batteryDoesNow({ ...at, socPct: 11 })).toBe('idle');
    // Without the cells: only while it comes from the grid.
    expect(batteryDoesNow({ ...at, cellsW: null })).toBe('idle');
    expect(batteryDoesNow({ ...at, cellsW: null, gridW: -20 })).toBe('takes');
    expect(nowMatch({ ...at, kind: 'self' })).toEqual({
      does: 'idle',
      w: 52,
      same: true,
    });
    expect(nowMatch({ ...at, kind: 'hold' })?.same).toBe(true);
    expect(nowMatch({ ...at, kind: 'charge' })?.same).toBe(false);
  });

  it('real charging stays charging', () => {
    expect(batteryDoesNow({ ...at, w: STANDBY_W + 1 })).toBe('takes');
    expect(batteryDoesNow({ ...at, cellsW: 51 })).toBe('takes');
    expect(batteryDoesNow({ ...at, socPct: 12 })).toBe('takes');
    expect(batteryDoesNow({ ...at, socPct: null })).toBe('takes');
    expect(batteryDoesNow({ ...at, minPct: null })).toBe('takes');
    expect(nowMatch({ ...at, w: 800, cellsW: 780, kind: 'self' })?.same).toBe(
      false
    );
  });

  it('the rest as batteryDoes', () => {
    for (const w of [-300, -50, 0, 36, 50, null]) {
      expect(batteryDoesNow({ ...at, w })).toBe(batteryDoes(w));
    }
  });
});

describe('P20: atFloor, one rule for "the battery is empty"', () => {
  const base = { kind: 'self' as const, socPct: 10, floorPct: 10 };
  it('self-consumption at the limit with the cells still: empty', () => {
    expect(atFloor({ ...base, cellsW: 0, socketW: 25 })).toBe('empty');
    expect(atFloor({ ...base, socPct: 11, cellsW: 40 })).toBe('empty');
    // The cells still, the socket passes the own sun on: still empty.
    expect(atFloor({ ...base, cellsW: -10, socketW: -200 })).toBe('empty');
    // Without any reading: the charge decides (a plan block).
    expect(atFloor(base)).toBe('empty');
  });
  it('not empty while the cells deliver, above the limit, or not self', () => {
    expect(atFloor({ ...base, cellsW: -650, socketW: -620 })).toBeNull();
    expect(atFloor({ ...base, socPct: 11.5 })).toBeNull();
    expect(atFloor({ ...base, kind: 'hold' })).toBeNull();
    expect(atFloor({ ...base, floorPct: null })).toBeNull();
  });
  it('without the cells: the socket, and charging only from the grid', () => {
    expect(atFloor({ ...base, socketW: -300 })).toBeNull();
    expect(atFloor({ ...base, socketW: 25 })).toBe('empty');
    expect(atFloor({ ...base, socketW: 120, gridW: 650 })).toBe('empty');
    expect(atFloor({ ...base, socketW: 120, gridW: -20 })).toBeNull();
  });
  it('real charging from the grid at the limit is not empty', () => {
    // The night charge starts at the floor: 1000 W from the grid.
    expect(atFloor({ ...base, socketW: 1000, gridW: 1300 })).toBeNull();
    expect(atFloor({ ...base, socketW: 151, gridW: 700 })).toBeNull();
  });
});

describe('P20: emptyAt', () => {
  const rows = [0, 1, 2, 3].map(k => ({
    t: 1000 + k * 900,
    a: k < 3 ? 'SELF' : 'HOLD',
    soc: 16 - 2 * (k + 1),
  }));
  it('the end of the first quarter at the limit, moved by the meters', () => {
    const i = {
      rows,
      nowMs: 1_000_000,
      socPct: 16,
      minPct: 10,
      highSinceEmpty: null,
    };
    expect(emptyAt({ ...i, socEst: null })).toEqual({
      at: (1000 + 2 * 900) * 1000 + 900_000,
      shift: 0,
      notBefore: false,
    });
    expect(emptyAt({ ...i, socEst: 13 })).toEqual({
      at: (1000 + 900) * 1000 + 900_000,
      shift: 3,
      notBefore: false,
    });
  });
  it('0.6.7: "not before" only after a charge above 80 %', () => {
    const i = { rows, nowMs: 1_000_000, socPct: 16, minPct: 10 };
    const nb = (socEst: number | null, highSinceEmpty: boolean | null) =>
      emptyAt({ ...i, socEst, highSinceEmpty })!.notBefore;
    expect(nb(null, true)).toBe(true);
    // No counted charge after a restart or with a set: that alone is no
    // reason to say it, the time can be too late.
    expect(nb(null, false)).toBe(false);
    expect(nb(null, null)).toBe(false);
    expect(nb(13, true)).toBe(false);
  });
  it('null when the plan does something else first or stays above', () => {
    const i = {
      rows,
      nowMs: 1_000_000,
      socPct: 16,
      socEst: null,
      highSinceEmpty: null,
    };
    expect(emptyAt({ ...i, minPct: 5 })).toBeNull();
    expect(emptyAt({ ...i, minPct: 10, nowMs: 4_000_000 })).toBeNull();
  });
});

describe('0.6.9: charging a full battery', () => {
  // Measured: the socket takes 33 W (median) at 100 %, the cells still.
  const top = { w: 33, gridW: 480, socPct: 100, cellsW: 2 };
  it('standing still, or passing the own sun on, is the same', () => {
    for (const kind of ['charge', 'full'] as const) {
      expect(same({ ...top, kind })).toBe(true);
      expect(same({ ...top, kind, socPct: 99 })).toBe(true);
      expect(same({ ...top, kind, w: 250 })).toBe(true);
      expect(same({ ...top, kind, w: -204, cellsW: 4, pvDcW: 215 })).toBe(true);
      expect(same({ ...top, kind, w: -404, cellsW: -420 })).toBe(false);
    }
  });
  it('counts from the upper limit, 100 % when that is not known', () => {
    expect(same({ ...top, kind: 'charge', socPct: 80 })).toBe(false);
    expect(same({ ...top, kind: 'charge', socPct: 80, maxPct: 80 })).toBe(true);
    expect(same({ ...top, kind: 'charge', socPct: null })).toBe(false);
  });
  it('the plan says full while the shown charge is still lower', () => {
    expect(same({ ...top, kind: 'full', socPct: 97 })).toBe(true);
  });
});
