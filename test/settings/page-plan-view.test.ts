import { readFileSync } from 'node:fs';
import { runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { actionKind } from '../../lib/view/symbols';
import { nl, openSettings, today, type FakeEl } from './page-runner';

/**
 * 0.5.0: the design preview of 17-12 built in. Tab Plan as
 * one sentence, a chart and one line per block; the row "Vandaag" on top of
 * Overzicht and its plan in one line per block; a symbol next to every
 * action label; the help card with every symbol. The steps (sun, price,
 * weather) come from the app (`symbols`, lib/view/symbols.ts), the drawings
 * from settings/symbols.js. Times in the local zone of the machine, as the
 * page does, so the tests hold in any zone.
 */

const NBSP = String.fromCharCode(160);
const NBH = String.fromCharCode(8209);
const WJ = String.fromCharCode(8288);
/** The text as it reads: plain spaces and hyphens. */
const read = (s: string): string =>
  s.split(NBSP).join(' ').split(NBH).join('-').split(WJ).join('');
/** The drawings inside, by a class (an SVG has its class as an attribute). */
const svgs = (box: FakeEl, cls: string): FakeEl[] =>
  [box, ...box.all()].filter(
    x =>
      x.tag === 'svg' &&
      (x.getAttribute('class') ?? '').split(' ').includes(cls)
  );
const Q = 900_000;
/** Tue 15-12-2026 at a local time. */
const at = (h: number, m = 0, day = 15): number =>
  new Date(2026, 11, day, h, m).getTime();
const NOW = at(19, 5);
const midnight = at(0);

const status = {
  lastRunAt: NOW - 60_000,
  last: {
    a0: 'SELF',
    soc0: 27,
    soc: 27,
    n: 8,
    res: 0,
    min: 10,
    cellT: 9.6,
    prof: 'w11 e4',
    net: 4.06,
    refNet: 4.06,
    cost: 4.06,
    refCost: 4.06,
    blocks: '15-12 19:00-00:00 SELF 10% · 16-12 00:00-00:00 SELF 10%',
  },
  reasons: ['het huis vraagt ± 3,0 kWh; de accu levert daarvan ± 1,0 kWh'],
  plan: {
    rows: [0, 1, 2, 3, 4].map(k => ({
      t: at(19) + k * Q,
      a: 'SELF',
      soc: 14 - k,
      p: 0.3,
      rw: 0,
      dw: 0,
    })),
  },
  prices: {
    intervalMin: 15,
    now: { price: 0.349, rank: 76, of: 96 },
    days: [
      {
        date: '2026-12-15',
        avg: 0.324,
        min: 0.279,
        max: 0.371,
        start: midnight,
        q: Array<number>(96).fill(0.33),
      },
      {
        date: '2026-12-16',
        avg: 0.3,
        min: 0.25,
        max: 0.36,
        start: at(0, 0, 16),
        q: Array<number>(96).fill(0.3),
      },
    ],
  },
  steer: { mode: 'shadow' },
};
const solar = {
  planes: [
    { todayKwh: 0.19, tomorrowKwh: 0.31 },
    { todayKwh: 0.11, tomorrowKwh: 0.15 },
  ],
  weather: {
    days: [
      { date: '2026-12-15', code: 3, tMin: 3.8, tMax: 7.9 },
      { date: '2026-12-16', code: 61, tMin: 3.5, tMax: 7.6 },
    ],
  },
};
/** As GET /ems/shadow sends them (lib/view/symbols.ts). */
const symbols = {
  days: [
    {
      date: '2026-12-15',
      sunKwh: 0.3,
      sun: { step: 1, good: 2.1, pct: 14 },
      code: 3,
      weather: 'cloudy',
    },
    {
      date: '2026-12-16',
      sunKwh: 0.46,
      sun: { step: 1, good: 2.1, pct: 22 },
      code: 61,
      weather: 'rain',
    },
  ],
  price: { step: 4, flat: false, avg: 0.324, spread: 0.092 },
  weatherNow: 'night',
};
const shadow = { status, solar, symbols };

describe('the page and the widgets call an action the same', () => {
  it('actKind of the page is actionKind of the app', () => {
    const s = openSettings();
    for (const a of ['SELF', 'HOLD', 'G2400', 'D800', 'G', 'x', '']) {
      for (const soc of [null, 10, 30, 33, 33.5, 80]) {
        for (const res of [null, 0, 30]) {
          expect(s.page.actKind(a, soc, res), `${a} ${soc} ${res}`).toBe(
            actionKind(a, soc, res)
          );
        }
      }
    }
  });
});

describe('the expected use from the profile of the plan', () => {
  const page = openSettings().page;
  const flat = (w: number) => Array<number | null>(24).fill(w);
  const profile = { werkdag: flat(300), weekend: flat(500) };
  const use = (p: unknown, t: number, holidays?: unknown) =>
    page.dsUseAt(p, t, holidays) as number | null;

  it('a working day, a weekend day and a public holiday', () => {
    expect(use(profile, at(19))).toBe(300); // Tuesday
    expect(use(profile, at(19, 0, 19))).toBe(500); // Saturday
    expect(
      use(profile, at(10, 0, 25), [{ date: '2026-12-25', inPlan: true }])
    ).toBe(500);
  });

  it('borrows the other line when one is missing, else nothing', () => {
    expect(use({ werkdag: flat(300), weekend: null }, at(10, 0, 19))).toBe(300);
    expect(use({ werkdag: null, weekend: flat(500) }, at(10))).toBe(500);
    expect(use({ werkdag: [null, ...flat(1).slice(1)] }, at(0, 30))).toBeNull();
    expect(use(null, at(10))).toBeNull();
    expect(use({ werkdag: 'x' }, at(10))).toBeNull();
  });
});

describe('until when the plan goes', () => {
  const page = openSettings().page;
  const end = (rows: unknown): number | null =>
    page.dsPlanEnd({ plan: { rows } }) as number | null;

  it('the end of its last quarter, in ms or in seconds', () => {
    const rows = [0, 1, 2].map(k => ({ t: at(19) + k * Q }));
    expect(end(rows)).toBe(at(19, 45));
    expect(end(rows.map(r => ({ t: r.t / 1000 })))).toBe(at(19, 45));
    expect(end([null, { t: 'x' }, ...rows].reverse())).toBe(at(19, 45));
  });

  it('nothing without a plan', () => {
    expect(end([])).toBeNull();
    expect(page.dsPlanEnd({})).toBeNull();
    expect(page.dsPlanEnd({ plan: null })).toBeNull();
  });
});

describe('tab Plan in one sentence', () => {
  const s = openSettings();
  const sentence = (
    last: object,
    rows: object[] = [],
    noCharge?: object
  ): string =>
    read(
      s.page.dsSentence(
        s.homey,
        {
          last: { min: 10, res: 0, soc: 27, ...last },
          plan: { rows },
          noCharge,
        },
        NOW
      ) ?? ''
    );
  const falling = [0, 1, 2, 3, 4].map(k => ({
    t: at(19) + k * Q,
    a: 'SELF',
    soc: 14 - k,
  }));

  it('until the battery is empty, and why it does not charge', () => {
    expect(
      sentence(
        { blocks: '15-12 19:00-00:00 SELF 10% · 16-12 00:00-00:00 SELF 10%' },
        falling,
        { until: '2026-12-16' }
      )
    ).toBe(
      'De accu levert aan het huis tot ± 20:15; dan is hij leeg (10 %); laden uit het net loont tot en met wo 16-12 niet.'
    );
  });

  // 0.7.2: two viewers of a sunny day read "De accu levert aan het huis tot
  // morgen 01:15" while the sun charged it.
  it('first what it does now, when it does not supply the house', () => {
    const blocks = '15-12 19:00-23:00 SELF 40% · 15-12 23:00-00:00 HOLD 40%';
    const now = { at: NOW, socPct: 27, houseW: 300 };
    const says = (live: object | null, rows: object[] = []): string => {
      s.page.ovNow = live && { ...now, ...live };
      const said = sentence({ blocks }, rows);
      s.page.ovNow = null;
      return said;
    };
    const THEN = '; daarna bewaart hij zijn lading tot 24:00.';
    // Quarters of the plan from 19:00: the sun fills it, it is full, it gives.
    const plan = (...socs: Array<[number, number]>): object[] =>
      socs.map(([soc, rw], k) => ({
        t: at(19) + k * Q,
        a: 'SELF',
        soc,
        rw,
        dw: 0,
      }));
    const day = plan([60, 1500], [100, 1500], [100, 900], [97, 0], [90, 0]);
    const SUN = { socketW: 900, batteryW: 850, p1W: -20 };
    const STILL = { socketW: 10, batteryW: 0, p1W: -400 };
    expect(says(SUN, day)).toBe(
      'De accu laadt nu met eigen zon, is rond 19:30 vol en levert van 19:45 tot 23:00' +
        THEN
    );
    expect(says(STILL, day.slice(2))).toBe(
      'De accu staat nu stil en levert van 19:45 tot 23:00' + THEN
    );
    // Not full before it supplies the house.
    expect(says(SUN, plan([60, 1500], [70, 1500], [65, 0], [61, 0]))).toBe(
      'De accu laadt nu met eigen zon en levert van 19:30 tot 23:00' + THEN
    );
    // The plan has it supply the house already: a cloud less than expected.
    expect(says(SUN, plan([25, 0], [23, 0]))).toBe(
      'De accu laadt nu met eigen zon en levert later aan het huis, tot 23:00' +
        THEN
    );
    // It does nothing else in this stretch.
    expect(says(SUN, plan([60, 1500], [70, 1500]))).toBe(
      'De accu laadt nu met eigen zon tot 23:00' + THEN
    );
    // It does supply the house, or does what the plan does not say.
    const plain = 'De accu levert aan het huis tot 23:00' + THEN;
    expect(says({ socketW: -400, batteryW: -440, p1W: 5 })).toBe(plain);
    expect(says({ socketW: 900, batteryW: 850, p1W: 1200 })).toBe(plain);
    expect(says({ socketW: 10, batteryW: 0, p1W: 600 })).toBe(plain);
    expect(says(null)).toBe(plain);
    // With the time it is empty; then there is nothing left to hold.
    expect(says(SUN, plan([40, 1500], [25, 0], [10, 0]))).toBe(
      'De accu laadt nu met eigen zon en levert van 19:15 tot ± 19:45; dan is hij leeg (10 %).'
    );
    // Without a reading: as the plan has it, like "Nu" under the drawing.
    const sunny = [0, 1, 2].map(k => ({
      t: at(19) + k * Q,
      a: 'SELF',
      soc: 32 + k * 5,
      rw: 1500,
      dw: 0,
    }));
    expect(says(null, sunny)).toMatch(/^De accu laadt nu met eigen zon tot/);
  });

  // On the owner's own day of 26-12-2026 it read "daarna levert hij aan het huis
  // tot morgen 02:45": the battery is empty at 17:45.
  it('what comes next until the battery is empty, not until the end of it', () => {
    const rows = [40, 40, 30, 20, 10, 10, 10].map((soc, k) => ({
      t: at(19) + k * Q,
      a: k < 2 ? 'HOLD' : 'SELF',
      soc,
      rw: 0,
      dw: 0,
    }));
    const blocks = '15-12 19:00-19:30 HOLD 40% · 15-12 19:30-23:00 SELF 10%';
    expect(sentence({ blocks }, rows)).toBe(
      'De accu bewaart zijn lading tot 19:30; daarna levert hij aan het huis tot ± 20:15; dan is hij leeg (10 %).'
    );
    // It lasts, or it was empty from the start: as before.
    const until =
      'De accu bewaart zijn lading tot 19:30; daarna levert hij aan het huis tot 23:00.';
    expect(
      sentence(
        { blocks },
        rows.map(x => ({ ...x, soc: 40 }))
      )
    ).toBe(until);
    expect(
      sentence(
        { blocks },
        rows.map(x => ({ ...x, soc: 10 }))
      )
    ).toBe(until);
    expect(
      read(
        s.page.dsWould(
          s.homey,
          { last: { min: 10, res: 0, soc: 40, blocks }, plan: { rows } },
          NOW
        ) ?? ''
      )
    ).toBe(
      'Volgens het plan zou hij bewaren tot 19:30, daarna leveren aan het huis tot ± 20:15, dan is hij leeg (10 %).'
    );
  });

  it('the same of a plan that is not carried out', () => {
    const would = (rows: object[]): string =>
      read(
        s.page.dsWould(
          s.homey,
          {
            last: {
              min: 10,
              res: 0,
              soc: 27,
              blocks: '15-12 19:00-23:00 SELF 40%',
            },
            plan: { rows },
          },
          NOW
        ) ?? ''
      );
    const row = (soc: number, rw: number): object[] => [
      { t: at(19), a: 'SELF', soc, rw, dw: 0 },
    ];
    expect(would(row(32, 1500))).toBe(
      'Volgens het plan zou hij laden met eigen zon tot 23:00.'
    );
    expect(would(row(25, 0))).toBe(
      'Volgens het plan zou hij leveren aan het huis tot 23:00.'
    );
    // With the time it supplies the house, as the drawing has it.
    expect(
      would([
        ...row(32, 1500),
        ...[60, 90, 90, 80, 60, 40].map((soc, k) => ({
          t: at(19) + (k + 1) * Q,
          a: 'SELF',
          soc,
          rw: soc > 80 ? 1500 : 0,
          dw: 0,
        })),
      ])
    ).toBe(
      'Volgens het plan zou hij laden met eigen zon en vanaf 20:00 leveren aan het huis tot 23:00.'
    );
  });

  // 0.7.2, checked against the drawing on the recorded days: the sentence named
  // other times than the band under it.
  describe('it names the times of the drawing', () => {
    /** A day from now on: [from, to (h), charge at the end, sun (W), action]. */
    type Part = [number, number, number, number, string?];
    const day = (start: number, parts: Part[]): object[] => {
      let soc = start;
      return parts.flatMap(([a, b, end, rw, act = 'SELF']) => {
        const n = Math.round((b - a) * 4);
        const from = soc;
        soc = end;
        return Array.from({ length: n }, (_, i) => ({
          t: at(0) + (a * 4 + i) * Q,
          a: act,
          soc: from + ((end - from) * (i + 1)) / n,
          rw,
          dw: 0,
        }));
      });
    };
    const says = (
      hm: number,
      soc: number,
      blocks: string,
      parts: Part[],
      live: object | null = null,
      would = false
    ): string => {
      const page = openSettings({ nowMs: at(hm, 5) });
      page.page.ovNow = live && { at: at(hm, 5), socPct: soc, ...live };
      const make = would ? page.page.dsWould : page.page.dsSentence;
      return read(
        make(
          page.homey,
          {
            last: { min: 10, max: 100, res: 0, soc, blocks },
            plan: { rows: day(soc, parts) },
          },
          at(hm, 5)
        ) ?? ''
      );
    };
    const SUN = { socketW: 1100, batteryW: 1050, p1W: -20 };
    const IDLE = { socketW: 10, batteryW: 0, p1W: 300 };

    it('an hour of cooking at noon is not yet the evening', () => {
      const parts: Part[] = [
        [13, 13.75, 98, 1700],
        [13.75, 14.25, 97, 1700],
        [14.25, 15, 100, 1700],
        [15, 17, 100, 600],
        [17, 24, 33, 0],
        [24, 25.5, 25, 0],
        [25.5, 28.5, 25, 0, 'HOLD'],
      ];
      const blocks =
        '15-12 13:00-00:00 SELF 33% · 16-12 00:00-01:30 SELF 25% · 16-12 01:30-04:30 HOLD 25%';
      // It read "en levert van 13:45 tot morgen 01:30".
      expect(says(13, 92, blocks, parts, SUN)).toBe(
        'De accu laadt nu met eigen zon, is rond 15:00 vol en levert van 17:00 tot morgen 01:30; daarna bewaart hij zijn lading tot morgen 04:30.'
      );
      expect(says(13, 92, blocks, parts, null, true)).toBe(
        'Volgens het plan zou hij laden met eigen zon en vanaf 17:00 leveren aan het huis tot morgen 01:30, daarna bewaren tot morgen 04:30.'
      );
    });

    it('after charging from the grid the sun goes on with it', () => {
      const parts: Part[] = [
        [12.5, 13, 72, 800, 'G1800'],
        [13, 15, 89, 1600],
        [15, 20.5, 31, 0],
        [20.5, 24, 31, 0, 'HOLD'],
      ];
      const blocks =
        '15-12 12:30-13:00 G1800 72% · 15-12 13:00-20:30 SELF 31% · 15-12 20:30-00:00 HOLD 31%';
      // It read "daarna levert hij aan het huis tot 20:30".
      expect(says(12, 62, blocks, parts)).toBe(
        'De accu laadt uit het net tot 13:00; daarna laadt hij met eigen zon en levert van 15:00 tot 20:30.'
      );
      // Tomorrow by name, once.
      const next = blocks
        .replace('15-12 12:30-13:00', '15-12 12:30-13:00')
        .replaceAll('15-12 13', '16-12 13')
        .replace('15-12 20', '16-12 20')
        .replace('15-12 12:30-13:00 G1800 72%', '15-12 12:30-13:00 HOLD 72%');
      expect(next).toContain('16-12 13:00-20:30');
      expect(
        says(
          12,
          62,
          next,
          parts.map(([a, b, ...x], i) =>
            i ? [a + 24, b + 24, ...x] : [a, b, 62, 0, 'HOLD']
          ) as Part[]
        )
      ).toBe(
        'De accu bewaart zijn lading tot 13:00; daarna laadt hij met eigen zon en levert van morgen 15:00 tot 20:30.'
      );
    });

    it('an empty battery: from when it is charged again, by the grid or the sun', () => {
      const grid: Part[] = [
        [0, 2.75, 10, 0],
        [2.75, 6.75, 100, 0, 'G2000'],
        [6.75, 24, 40, 0],
      ];
      const blocks =
        '15-12 00:00-02:45 SELF 10% · 15-12 02:45-06:45 G2000 100% · 15-12 06:45-00:00 SELF 40%';
      expect(says(0, 10, blocks, grid, IDLE)).toBe(
        'De accu is leeg: minimum bereikt (10 %); van 02:45 tot 06:45 laadt hij uit het net.'
      );
      expect(says(0, 10, blocks, grid, null, true)).toBe(
        'Volgens het plan zou hij stilstaan, want hij is leeg (10 %), tot 02:45, daarna laden uit het net tot 06:45.'
      );
      // A holding in between is nothing to tell of an empty battery.
      expect(
        says(
          0,
          10,
          blocks.replace(
            '00:00-02:45 SELF 10%',
            '00:00-01:00 SELF 10% · 15-12 01:00-02:45 HOLD 10%'
          ),
          grid,
          IDLE
        )
      ).toBe(
        'De accu is leeg: minimum bereikt (10 %); van 02:45 tot 06:45 laadt hij uit het net.'
      );
      const sun: Part[] = [
        [6, 8, 10, 0],
        [8, 15, 98, 1800],
        [15, 24, 10, 0],
      ];
      const one = '15-12 06:00-00:00 SELF 10%';
      expect(says(6, 10, one, sun, IDLE)).toBe(
        'De accu is leeg: minimum bereikt (10 %); vanaf 08:00 laadt hij met eigen zon.'
      );
      // It read "stilstaan, want hij is leeg (10 %), tot 24:00".
      expect(says(6, 10, one, sun, null, true)).toBe(
        'Volgens het plan zou hij stilstaan, want hij is leeg (10 %), tot 08:00, daarna laden met eigen zon tot 15:00.'
      );
    });

    it('it supplies the house until the sun charges it', () => {
      const parts: Part[] = [
        [2, 7.25, 14, 0],
        [7.25, 11.75, 100, 1500],
        [11.75, 17, 100, 700],
        [17, 24, 20, 0],
      ];
      const blocks = '15-12 02:00-00:00 SELF 20%';
      const gives = { socketW: -300, batteryW: -320, p1W: 5 };
      expect(says(2, 75, blocks, parts, gives)).toBe(
        'De accu levert aan het huis tot 07:15; daarna laadt hij met eigen zon tot 11:45.'
      );
      expect(says(2, 75, blocks, parts, null, true)).toBe(
        'Volgens het plan zou hij leveren aan het huis tot 07:15, daarna laden met eigen zon tot 11:45.'
      );
    });

    it('a block of the week schedule asks power of an empty battery', () => {
      const parts: Part[] = [
        [18, 20, 10, 0, 'D600'],
        [20, 21, 10, 0],
        [21, 24, 98, 0, 'G2400'],
      ];
      const blocks =
        '15-12 18:00-20:00 D600 10% · 15-12 20:00-21:00 SELF 10% · 15-12 21:00-00:00 G2400 98%';
      // It read "De accu levert 600 W tot 20:00".
      expect(says(18, 10, blocks, parts, IDLE)).toBe(
        'Het plan vraagt 600 W tot 20:00, maar de accu is leeg (10 %); van 21:00 tot 24:00 laadt hij uit het net.'
      );
      expect(says(18, 10, blocks, parts, null, true)).toBe(
        'Volgens het plan zou hij stilstaan, want hij is leeg (10 %), tot 21:00, daarna laden uit het net tot 24:00.'
      );
    });
  });

  it('what comes next, tomorrow by name', () => {
    expect(
      sentence({
        blocks:
          '15-12 19:00-23:00 SELF 40% · 15-12 23:00-00:00 HOLD 40% · 16-12 00:00-07:00 HOLD 40% · 16-12 07:00-09:00 SELF 30%',
      })
    ).toBe(
      'De accu levert aan het huis tot 23:00; daarna bewaart hij zijn lading tot morgen 07:00.'
    );
    expect(
      sentence({
        blocks: '15-12 19:00-03:00 G1200 80% · 16-12 03:00-00:00 SELF 20%',
      })
    ).toContain(
      'De accu laadt uit het net tot morgen 03:00; daarna levert hij'
    );
    expect(sentence({ blocks: '15-12 19:00-00:00 D800 40%' })).toBe(
      'De accu levert 800 W tot 24:00.'
    );
    // At the reserve: the reserve, not "holds its charge".
    expect(sentence({ res: 30, blocks: '15-12 19:00-00:00 HOLD 31%' })).toBe(
      'De accu bewaart de reserve voor stroomuitval (noodstroomreserve) tot 24:00.'
    );
  });

  it('a sale to the grid (strategy trade) says so', () => {
    const sale = [0, 1, 2, 3].map(k => ({
      t: at(19) + k * Q,
      a: 'D800',
      soc: 60 - k,
      tr: 1,
    }));
    expect(
      sentence(
        { blocks: '15-12 19:00-20:00 D800 56% · 15-12 20:00-00:00 SELF 40%' },
        sale
      )
    ).toBe(
      'De accu verkoopt 800 W aan het net tot 20:00; daarna levert hij aan het huis tot 24:00.'
    );
    // A discharge of the weekly schedule (no `tr`) stays a discharge.
    expect(
      sentence(
        { blocks: '15-12 19:00-20:00 D800 56%' },
        sale.map(r => ({ ...r, tr: undefined }))
      )
    ).toBe('De accu levert 800 W tot 20:00.');
  });

  it('an empty battery is said as such', () => {
    expect(
      sentence({ soc: 10, blocks: '15-12 19:00-00:00 SELF 10%' }, falling)
    ).toBe('De accu is leeg: minimum bereikt (10 %).');
  });

  it('nothing without blocks', () => {
    expect(sentence({ blocks: '' })).toBe('');
    expect(sentence({ blocks: 'garbage · 12 x' })).toBe('');
    expect(s.page.dsSentence(s.homey, null, NOW)).toBeNull();
    expect(s.page.dsSentence(s.homey, { last: null }, NOW)).toBeNull();
  });
});

describe('tab Plan', () => {
  // 0.6.11 had it on Overzicht: "plan € 5,00, € 0,78 goedkoper dan …".
  it('what the plan costs stands in sight under "Wat de accu gaat doen"', () => {
    const say = (over: object): FakeEl | undefined => {
      const s = openSettings({ nowMs: NOW });
      s.page.renderShadow(s.homey, {
        ...shadow,
        status: { ...status, last: { ...status.last, ...over } },
      });
      return s
        .byId('shadow')
        .querySelectorAll('.ds-net')
        .find(x => !x.closest('details'));
    };
    const cheaper = say({ net: 5, refNet: 5.78 })!;
    expect(read(cheaper.textContent)).toBe(
      'Dit plan kost € 5,00 tot 20:15, € 0,78 goedkoper dan met alleen zelfconsumptie.'
    );
    // In colour, with its coin.
    expect(read(cheaper.querySelector('.ok')!.textContent)).toBe(
      '€ 0,78 goedkoper dan'
    );
    expect(say({ net: 5.78, refNet: 5 })!.querySelector('.bad')).toBeTruthy();
    expect(say({ net: 4.06, refNet: 4.06 })!.textContent).toContain(
      'even duur'
    );
    expect(say({ net: undefined })).toBeUndefined();
  });

  it('a sentence, the days, the drawing and the blocks folded with their why', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, shadow);
    s.page.renderOverview(s.homey, shadow);
    // 0.7.0: one sheet: the day as one shape and the blocks here, the days at
    // the sun and the weather, the chart per quarter and the paper at the end.
    const box = s.byId('shadow');
    const more = s.byId('planMore');
    const text = read(box.textContent + more.textContent);
    // This is Schaduw: what it would do, not in bold (it told it as a fact).
    expect(box.querySelector('.ds-sentence')).toBeNull();
    expect(read(box.querySelector('.td-would')!.textContent)).toBe(
      'Volgens het plan zou hij leveren aan het huis tot ± 20:15, dan is hij leeg (10 %).'
    );
    expect(svgs(box, 'td-svg')).toHaveLength(1);
    // 0.7.2: one drawing; the two of 0.6.11 are not in a fold any more.
    expect(svgs(more, 'td-svg')).toHaveLength(0);
    expect(
      more
        .querySelectorAll('svg')
        .filter(x => /ds-chart|ct-svg/.test(x.getAttribute('class') ?? ''))
    ).toEqual([]);
    // The days: weather and sun from the steps of the app.
    const two = s.byId('overviewMore').querySelector('.ds-days')!;
    const days = two.querySelectorAll('.ds-cell').map(c => read(c.textContent));
    expect(days).toEqual([
      'vandaag di 15-12bewolkt4–8 °Czon: weinig0,30 kWh',
      'morgen wo 16-12lichte regen4–8 °Czon: weinig0,46 kWh',
    ]);
    expect(svgs(two, 'ds-sym')).toHaveLength(4);
    // "cel 9,6 °C" became "accu 10 °C" (in the fold "Hoe de app rekent").
    expect(text).toContain('accu 10 °C');
    expect(text).not.toContain('cel ');
    // A heading per day, each block in one line, its why inside a fold.
    const heads = box
      .querySelectorAll('.ds-dayhead')
      .map(x => read(x.textContent));
    expect(heads).toEqual(['vandaag di 15-12', 'morgen wo 16-12']);
    const fold = box.querySelector('details.ds-block')!;
    expect(read(fold.querySelector('summary')!.textContent)).toBe(
      // 0.7.0: and when it runs empty, the time of the sentence above it.
      'Levert aan het huis zelfconsumptie19:00–24:00 · naar 10 %, leeg rond 20:15'
    );
    expect(svgs(fold, 'ds-act')).toHaveLength(1);
    expect(read(fold.textContent)).toContain(
      'Tot de accu leeg is (ondergrens 10 %)'
    );
    expect(read(fold.textContent)).toContain('Het huis vraagt ± 3,0 kWh');
    // The calculation, the paper are folded away.
    expect(text).toContain(nl('settings.planview.fold_calc'));
    expect(text).toContain(nl('settings.planview.fold_paper'));
  });

  it('without the steps of the app: the words without a drawing', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderOverview(s.homey, { status, solar });
    const days = s.byId('overviewMore').querySelector('.ds-days')!;
    expect(read(days.textContent)).toContain('Zon0,30 kWh');
    expect(read(days.textContent)).toContain('bewolkt');
    expect(svgs(days, 'ds-sym')).toHaveLength(0);
  });

  it('a plan on the safe side says why, outside the folds', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, {
      status: {
        lastRunAt: NOW,
        last: {
          safe: 'geen prijzen',
          a0: 'HOLD',
          soc0: 40,
          soc: 40,
          n: 0,
          cellT: null,
          prof: 'w1 e0',
          blocks: '',
        },
      },
    });
    const box = s.byId('shadow');
    const outside = box.children
      .filter((c): c is FakeEl => typeof c !== 'string' && c.tag === 'p')
      .map(c => c.textContent);
    expect(outside.some(x => x.includes('(geen prijzen)'))).toBe(true);
    expect(box.querySelector('.ds-blocks')).toBeNull();
  });

  it('without a plan run it says so, and still offers the paper', () => {
    const s = openSettings();
    s.page.renderShadow(s.homey, { status: null });
    const text = read(today(s).textContent);
    expect(text).toContain(nl('settings.shadow.none'));
    expect(text).toContain(nl('settings.planview.fold_paper'));
    expect(text).not.toContain(nl('settings.planview.fold_calc'));
  });
});

describe('Overzicht', () => {
  it('sun, price and weather after the day, with a word at every symbol', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, shadow);
    s.page.renderOverview(s.homey, shadow);
    const box = today(s);
    const card = box.querySelector('.ds-today')!;
    const row = card.querySelector('.ds-row')!;
    // "Nu" first, then its day as one shape, then this.
    const all = box.all();
    const at = (id: string) => all.findIndex(x => x.id === id);
    expect(at('ovNowCard')).toBeLessThan(at('tdShape'));
    expect(at('tdShape')).toBeLessThan(all.indexOf(card));
    const text = read(card.textContent);
    expect(text).toContain(nl('settings.day.sun_title'));
    expect(text).toContain('di 15-12');
    expect(text).toContain(nl('settings.symbols.sun_1'));
    expect(text).toContain('0,30 kWh');
    expect(text).toContain(nl('settings.symbols.price_4'));
    expect(text).toContain('€ 0,349');
    expect(text).toContain(nl('settings.weather.wmo_3'));
    expect(text).toContain('4–8 °C');
    expect(text).toContain('morgen lichte regen');
    expect(svgs(row, 'ds-sym')).toHaveLength(3);
    expect(svgs(row, 'ds-sun')).toHaveLength(1);
    expect(svgs(row, 'ds-price')).toHaveLength(1);
    expect(svgs(row, 'ds-wx')).toHaveLength(1);
    // The sun says it is a forecast; how to read it is folded.
    expect(text).toContain(nl('settings.overview.sun_expected'));
    expect(text).toContain('14 % van een goede dag in deze maand (2,10 kWh)');
    // The three old tiles are gone: their contents stand in the row.
    expect(
      box
        .all()
        .filter(
          x =>
            x.className === 'ov-tile' &&
            x.textContent.startsWith(nl('settings.overview.price_now'))
        )
    ).toHaveLength(0);
  });

  it('a flat day: every quarter is average, with the spread', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderOverview(s.homey, {
      ...shadow,
      symbols: {
        ...symbols,
        price: { step: 3, flat: true, avg: 0.33, spread: 0.02 },
      },
    });
    const text = read(today(s).querySelector('.ds-today')!.textContent);
    expect(text).toContain(nl('settings.symbols.price_3'));
    expect(text).toContain('scheelt de prijs hooguit € 0,020 per kWh');
  });

  it('nothing to show: no row at all, and the old tiles do not come back', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderOverview(s.homey, {
      status: { ...status, prices: { intervalMin: 15, days: [] } },
      solar: { planes: [], weather: null },
      symbols: { days: [], price: null, weatherNow: null },
    });
    const box = today(s);
    // P20 (P5): a plan without prices says why the price is missing, in
    // the row: one cell "—" with the reason; nothing else.
    const row = box.querySelector('.ds-today')!;
    expect(row.textContent).toContain('—');
    expect(row.textContent).toContain(nl('settings.firstuse.price_cell'));
    expect(row.textContent).not.toContain(nl('settings.overview.sun_expected'));
    const titles = ['sun_expected', 'price_now', 'weather'].map(k =>
      nl(`settings.overview.${k}`)
    );
    expect(
      box
        .querySelectorAll('.ov-tile')
        .filter(x => titles.some(t => x.textContent.startsWith(t)))
    ).toHaveLength(0);
  });

  it('what the plan will do: one line per block with its symbol, the why behind a tap', () => {
    const s = openSettings({ nowMs: NOW });
    const four = {
      ...status,
      last: {
        ...status.last,
        blocks:
          '15-12 19:00-20:00 SELF 20% · 15-12 20:00-22:00 HOLD 20% · 15-12 22:00-00:00 SELF 10% · 16-12 00:00-00:00 SELF 10%',
      },
    };
    s.page.renderShadow(s.homey, { ...shadow, status: four });
    s.page.renderOverview(s.homey, { ...shadow, status: four });
    // 0.7.0: one list on the tab, with all of its blocks.
    const lists = today(s).querySelectorAll('.ds-blocks');
    expect(lists).toHaveLength(1);
    const lines = lists[0]!
      .querySelectorAll('summary')
      .concat(lists[0]!.querySelectorAll('.ds-plain'))
      .map(x => read(x.textContent));
    expect(lines).toHaveLength(4);
    expect(lines).toContain(
      'Levert aan het huis zelfconsumptie19:00–20:00 · naar 20 %'
    );
    expect(svgs(lists[0]!, 'ds-act')).toHaveLength(4);
    // The why of the first block, in its fold; the word for it at the line.
    const first = lists[0]!.querySelector('details')!;
    expect(read(first.textContent)).toContain('Het huis vraagt');
    expect(first.querySelector('.td-to')!.attrs['data-why']).toBe('waarom?');
  });

  it('a block that was opened stays open over the next answer', () => {
    const s = openSettings({ nowMs: NOW });
    const first = (): FakeEl =>
      s.byId('shadow').querySelector('details.ds-block')!;
    s.page.renderShadow(s.homey, shadow);
    expect(first().open).toBe(false);
    first().open = true;
    first().fire('toggle');
    s.page.renderShadow(s.homey, shadow);
    expect(first().open).toBe(true);
  });
});

describe('the smaller pieces', () => {
  it('a moment in words: today, midnight, tomorrow, later', () => {
    const s = openSettings();
    const words = (ms: number) => read(s.page.dsAt(s.homey, ms, NOW));
    expect(words(at(23, 15))).toBe('23:15');
    expect(words(at(0, 0, 16))).toBe('24:00');
    expect(words(at(7, 0, 16))).toBe('morgen 07:00');
    expect(words(at(0, 0, 17))).toBe('morgen 24:00');
    expect(words(at(7, 0, 17))).toBe('do 17-12 07:00');
  });

  it('a cell per day of the plan; tomorrow only when the chart reaches it', () => {
    const s = openSettings();
    const r = { solar, symbols };
    const cells = (end: number | null) =>
      s.page.dsDays(s.homey, r, NOW, end) as FakeEl | null;
    expect(cells(at(0, 0, 17))!.querySelectorAll('.ds-cell')).toHaveLength(2);
    expect(cells(at(0, 0, 16))!.querySelectorAll('.ds-cell')).toHaveLength(1);
    expect(cells(null)!.querySelectorAll('.ds-cell')).toHaveLength(1);
    // Nothing known: nothing shown.
    expect(s.page.dsDays(s.homey, {}, NOW, at(0, 0, 17))).toBeNull();
    expect(
      s.page.dsDays(
        s.homey,
        { solar: { planes: [{}], weather: null } },
        NOW,
        null
      )
    ).toBeNull();
  });

  it('a block in one line; what else holds and the why in its fold', () => {
    const s = openSettings();
    const fold = s.page.dsBlockFold(
      s.homey,
      '16-12 02:00-07:00 G2400 100% c1100x2',
      30,
      10,
      31,
      'goedkoop laden (gem. € 0,23)'
    ) as FakeEl;
    expect(fold.tag).toBe('details');
    const line = read(fold.querySelector('summary')!.textContent);
    expect(line).toBe('Laden uit het net02:00–07:00 · naar 100 %');
    const body = fold.querySelectorAll('.reason').map(x => read(x.textContent));
    expect(body[0]).toMatch(
      /^2\.400 W, 30 min lang minder: op zijn laagst 1\.100 W/
    );
    expect(body[1]).toBe('Goedkoop laden (gem. € 0,23)');
    // A block with nothing more to say cannot be opened.
    const bare = s.page.dsBlockFold(
      s.homey,
      '16-12 07:00-11:00 SELF 75%',
      30,
      10,
      100,
      null
    ) as FakeEl;
    expect(bare.tag).toBe('div');
    expect(read(bare.textContent)).toBe(
      'Levert aan het huis07:00–11:00 · naar 75 %'
    );
    // A block whose date the page cannot read keeps it in the line.
    const odd = s.page.dsBlockFold(s.homey, 'x 07:00-11:00 SELF', 30, 10, 50);
    expect(read(odd.textContent)).toBe('Levert aan het huisx 07:00–11:00');
  });

  it('a fold remembers that it was opened, across a new drawing', () => {
    const s = openSettings();
    const first = s.page.dsFold('test', 'Titel') as FakeEl;
    expect(first.open).toBe(false);
    first.open = true;
    first.fire('toggle');
    expect((s.page.dsFold('test', 'Titel') as FakeEl).open).toBe(true);
    expect((s.page.dsFold('other', 'Titel') as FakeEl).open).toBe(false);
  });

  it('every action label carries its drawing; the text stays the word', () => {
    const s = openSettings();
    for (const [code, cls] of [
      ['SELF', 'act-self'],
      ['G1200', 'act-charge'],
      ['HOLD', 'act-hold'],
      ['D800', 'act-dis'],
    ]) {
      const b = s.page.actBadge(s.homey, code, 50, 0, 10).badge as FakeEl;
      expect(b.className).toBe(`act ${cls}`);
      expect(svgs(b, 'ds-act')).toHaveLength(1);
    }
    const res = s.page.actBadge(s.homey, 'HOLD', 30, 30, 10).badge as FakeEl;
    expect(res.textContent).toBe(nl('settings.shadow.act_res'));
    expect(svgs(res, 'ds-act')).toHaveLength(1);
  });

  it('without the set of drawings the page still works, words only', () => {
    const s = openSettings({ nowMs: NOW });
    // Cleared inside the page's own context. A `delete` from outside does
    // not reach a global the page script set itself on every Node version
    // (green on Node 26, red on the NUC).
    runInContext('EmsSymbols = undefined;', s.page);
    const b = s.page.actBadge(s.homey, 'SELF', 50, 0, 10).badge as FakeEl;
    expect(b.textContent).toBe(nl('settings.shadow.act_self'));
    expect(svgs(b, 'ds-act')).toHaveLength(0);
    s.page.renderOverview(s.homey, shadow);
    const row = today(s).querySelector('.ds-today')!;
    expect(read(row.textContent)).toContain(nl('settings.symbols.sun_1'));
    expect(svgs(row, 'ds-sym')).toHaveLength(0);
  });
});

describe('Uitleg en hulp: the symbols', () => {
  it('a card after the colours with every symbol and its word', () => {
    const s = openSettings();
    s.api['GET /widgets/examples/light'] = () => ({ theme: 'light', list: [] });
    s.page.showTab(s.homey, 'help');
    const card = s.byId('help-symbols');
    const text = read(card.textContent);
    expect(text).toContain(nl('settings.symbols.help_title'));
    expect(text).toContain(read(nl('settings.symbols.help_2')));
    expect(text).toContain(read(nl('settings.symbols.help_3')));
    for (const k of ['wx_clear', 'wx_night', 'sun_4', 'price_1', 'price_5']) {
      expect(text).toContain(nl(`settings.symbols.${k}`));
    }
    // 8 weather, 4 sun, 5 price and 8 action labels (0.5.0: with
    // the sale to the grid, in its word; P20: "Leeg"; 0.6.9: "Vol").
    expect(card.querySelectorAll('.ds-help-item')).toHaveLength(25);
    expect(svgs(card, 'ds-sym')).toHaveLength(25);
    expect(svgs(card, 'ds-act')).toHaveLength(8);
    expect(text).toContain(nl('settings.shadow.act_empty'));
    expect(text).toContain(nl('settings.shadow.act_sell'));
    // In the contents, right after the colours.
    const order = s
      .byId('helpBody')
      .all()
      .filter(x => x.id.startsWith('help-'))
      .map(x => x.id);
    expect(order.indexOf('help-symbols')).toBe(
      order.indexOf('help-colors') + 1
    );
  });

  it('has a word for every symbol in both languages', () => {
    const kinds = {
      wx: [
        'clear',
        'partly',
        'cloudy',
        'fog',
        'rain',
        'snow',
        'storm',
        'night',
      ],
      sun: [1, 2, 3, 4],
      price: [1, 2, 3, 4, 5],
    };
    for (const lang of ['nl', 'en']) {
      const t = JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8'))
        .settings.symbols as Record<string, string>;
      for (const [kind, values] of Object.entries(kinds)) {
        for (const v of values) {
          expect(t[`${kind}_${v}`], `${lang} ${kind}_${v}`).toMatch(/\w/);
        }
      }
    }
  });
});
