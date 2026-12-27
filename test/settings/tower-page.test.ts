import { describe, expect, it } from 'vitest';
import en from '../../locales/en.json';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.2: the battery at the top of Vandaag (settings/tower.js, tested by
 * itself in tower.test.ts), and what stands beside it on a phone, a tablet
 * and a wide window. By the number of letters: whether it really fits is
 * measured in a browser (the pictures with the change).
 */

const NOW = Date.parse('2026-12-24T17:32:00Z'); // 18:32 at home
const MIN = 60_000;
const NBSP = String.fromCharCode(160);
const read = (x: FakeEl | null): string =>
  (x?.textContent ?? '').split(NBSP).join(' ');

const GIVES = {
  at: NOW,
  socPct: 81,
  socketW: -800,
  batteryW: -820,
  p1W: 13,
  houseW: 813,
};
const CHRIS = { model: 'S2400', name: 'S2400', units: 3 };
const price = (i: number) => (i > 68 && i < 84 ? 0.41 : 0.2 + (i % 40) / 400);
const midnight = Date.parse('2026-12-23T23:00:00Z');

function answer(last: object = {}, battery: object | null = CHRIS) {
  return {
    mode: 'live',
    battery,
    symbols: { price: { step: 5, flat: false, avg: 0.24, spread: 0.12 } },
    status: {
      lastRunAt: NOW - 2 * MIN,
      last: {
        a0: 'SELF',
        soc: 81,
        soc0: 81,
        res: 0,
        min: 10,
        max: 100,
        blocks: '24-12 17:30-00:00 SELF 14% · 25-12 00:00-06:00 HOLD 14%',
        ...last,
      },
      reasons: ['het huis vraagt ± 4,9 kWh'],
      plan: {
        rows: Array.from({ length: 50 }, (_, i) => ({
          t: Date.parse('2026-12-24T16:30:00Z') / 1000 + i * 900,
          a: i < 26 ? 'SELF' : 'HOLD',
          soc: 80 - Math.min(i, 26) * 1.9,
          p: 0.3,
          rw: 0,
          dw: 0,
        })),
      },
      prices: {
        intervalMin: 15,
        now: { price: 0.41, rank: 90, of: 96 },
        days: [
          {
            date: '2026-12-24',
            avg: 0.25,
            start: midnight / 1000,
            q: Array.from({ length: 96 }, (_, i) => price(i)),
          },
        ],
      },
      steer: { mode: 'live', live: { active: true } },
    },
  };
}
function open(
  width: number,
  r: unknown = answer(),
  now: object = GIVES,
  level = 'full'
): SettingsPage {
  const s = openSettings({
    nowMs: NOW,
    nested: true,
    first: run => {
      run.settings.pageLevel = level;
    },
  });
  s.page.innerWidth = width;
  s.page.activeTab = 'overview';
  s.page.ovNow = now;
  s.api['GET /ems/shadow'] = () => r;
  s.api['GET /ems/now'] = () => now;
  s.page.load(s.homey);
  s.page.sheetRun();
  return s;
}
const card = (s: SettingsPage): FakeEl => s.byId('ovNowCard');
const bat = (s: SettingsPage): FakeEl => card(s).querySelector('.bt')!;
const size = (x: FakeEl): number[] => [
  Number(x.attrs.width),
  Number(x.attrs.height),
];
/** What the drawing says, and the words of its lines. */
const words = (s: SettingsPage): FakeEl[] =>
  card(s).querySelectorAll('.bt-side > .bt-word:not(.sh-long)');
const beside = (s: SettingsPage, what: string): boolean =>
  card(s).querySelector(what)!.closest('.bt-side') !== null;
const EMPTY = { ...GIVES, socPct: 10, socketW: 25, batteryW: 0, p1W: 640 };
const PHONES = [320, 360, 375, 390, 412, 430];
const WIDTHS = [...PHONES, 480, 600, 1300];

describe('the battery of the user at the top of Vandaag', () => {
  it('its model, its modules and its charge, also for who does not see it', () => {
    const b = bat(open(375));
    expect(b.querySelectorAll('.bt-room')).toHaveLength(3);
    expect(b.className).toBe('bt bt-self');
    expect(b.attrs).toMatchObject({
      role: 'img',
      'aria-label': 'S2400 met 3 modules, 81 % vol',
    });
    const none = { model: null, name: null, units: null };
    for (const battery of [none, null]) {
      const plain = bat(open(375, answer({}, battery)));
      expect(plain.querySelectorAll('.bt-room')).toHaveLength(1);
      expect(plain.attrs['aria-label']).toBe('Je accu, 81 % vol');
    }
  });

  it('more batteries together: another one stands behind it', () => {
    const batteries = [
      { id: 'a', name: 'A', socPct: 80, batteryW: -400 },
      { id: 'b', name: 'B', socPct: 82, batteryW: -420 },
    ];
    expect(bat(open(375)).querySelector('.bt-back')).toBeNull();
    const two = bat(open(375, answer(), { ...GIVES, batteries }));
    expect(two.querySelector('.bt-back')).not.toBeNull();
    expect(size(two)[0]).toBe(72); // and the words do not move for it
  });

  it('as large on every window, whatever it does', () => {
    for (const w of WIDTHS)
      for (const now of [GIVES, EMPTY, { ...GIVES, socPct: 100 }])
        for (const level of ['full', 'simple']) {
          // On the smallest phone the line that it is empty takes two, and
          // "= zoals gepland" a third: a little higher with it.
          const more = w === 320 && now === EMPTY && level === 'full';
          expect(size(bat(open(w, answer(), now, level))), String(w)).toEqual([
            72,
            more ? 152 : 146,
          ]);
        }
  });

  it('as high as the words beside it when these need more', () => {
    // A heading of two lines, the charge, and both words of a reserve.
    const r = answer({ res: 30 });
    expect(size(bat(open(430, r)))[1]).toBe(155); // its width allows no more
    const still = { ...EMPTY, socPct: 29 };
    expect(size(bat(open(430, r, still)))[1]).toBe(146);
    // Eenvoudig has the reserve in one line: then it fits.
    expect(size(bat(open(430, r, GIVES, 'simple')))[1]).toBe(146);
  });

  it('the heading over both where the battery is low, whatever it does', () => {
    const heading = (s: SettingsPage): string[] =>
      (card(s).children as FakeEl[]).slice(0, 2).map(x => x.className);
    const over = [/ux1-now-head/, /^bt-row bt-low$/];
    const S = { ...CHRIS };
    for (const now of [GIVES, EMPTY])
      for (const w of [375, 430, 600]) {
        for (const battery of [
          { ...S, units: 1 },
          { ...S, units: 2 },
          { model: 'S4800', name: 'S4800', units: 1 },
          { model: 'U8000AC', name: 'U8000 AC', units: 1 },
        ]) {
          const got = heading(open(w, answer({}, battery), now));
          const what = `${w} ${battery.name} ${battery.units}`;
          over.forEach((re, i) => expect(got[i], what).toMatch(re));
        }
        for (const units of [3, 4]) {
          const s = open(w, answer({}, { ...S, units }), now);
          expect(heading(s)[0], `${w} ${units}`).toBe('bt-row');
        }
      }
    // A high reserve has its words high beside it: no room for the heading.
    for (const [res, low] of [
      [30, false],
      [60, true],
    ] as const)
      expect(heading(open(430, answer({ res })))[0] !== 'bt-row').toBe(low);
  });
});

describe('what stands beside it', () => {
  const price0 = 'Stroom is nu heel duur.';
  const PLAN = /^De accu levert aan het huis tot 24:00; daarna bewaart hij/;

  it('its charge says of what, and the price has a line of its own', () => {
    // "40 % Stroom is nu heel duur." read as one sentence (owner's reader).
    for (const w of WIDTHS)
      for (const level of ['full', 'simple']) {
        const s = open(w, answer(), GIVES, level);
        expect(read(card(s).querySelector('.bt-pct')), String(w)).toBe(
          '81 % vol'
        );
        const cell = card(s).querySelector('.bt-cell')!;
        expect(cell.querySelector('.bt-price')).toBeNull();
        const side = card(s).querySelector('.bt-side')!.children as FakeEl[];
        const own = card(s).querySelector('.bt-price')!;
        expect(side.indexOf(own), String(w)).toBe(side.indexOf(cell) + 1);
      }
    expect([nl('settings.tower.full'), en.settings.tower.full]).toEqual([
      'vol',
      'full',
    ]);
  });

  it('the price, and the plan under both, on every window', () => {
    for (const w of WIDTHS) {
      const s = open(w);
      expect(read(card(s).querySelector('.bt-price')), String(w)).toBe(price0);
      expect(read(card(s).querySelector('.td-sub')), String(w)).toMatch(PLAN);
      expect(beside(s, '.td-sub'), String(w)).toBe(false);
    }
  });

  it('the wide window has a larger heading: as large a battery', () => {
    const at = (w: number): boolean => {
      const s = open(w);
      const { documentElement } = s.page.document as {
        documentElement: FakeEl;
      };
      documentElement.classList.add('hbm-tab');
      (s.page.tdNow as (h: unknown, r: unknown) => void)(s.homey, answer());
      expect(size(bat(s)), String(w)).toEqual([72, 146]);
      return beside(s, '.td-sub');
    };
    expect([1000, 1179, 1180, 1300].map(at)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it('the plan stands at one place, also when it would fit beside it', () => {
    const blocks = '24-12 17:30-00:00 HOLD 46% · 25-12 00:00-06:00 SELF 14%';
    const holds = answer({ a0: 'HOLD', soc: 46, soc0: 46, blocks });
    const still = { ...GIVES, socPct: 46, socketW: 0, batteryW: 0, p1W: 813 };
    for (const w of [430, 480, 1300]) {
      const s = open(w, holds, still, 'simple');
      expect(read(card(s).querySelector('.ux1-now-head'))).toBe(
        'Je accu staat stil'
      );
      expect(read(card(s).querySelector('.td-sub .sh-short'))).toMatch(
        /^Bewaart zijn lading tot 24:00; dan levert hij aan het huis/
      );
      expect(beside(s, '.td-sub'), String(w)).toBe(false);
    }
  });

  /** The price as the first line under the battery, not in the sentence. */
  const under = (s: SettingsPage, what?: string): void => {
    const sub = card(s).querySelector('.td-sub')!;
    expect(beside(s, '.bt-price'), what).toBe(false);
    const first = sub.children[0] as FakeEl;
    expect([first.tag, first.className], what).toEqual(['div', 'bt-price']);
    expect(read(sub.children[1] as FakeEl), what).toMatch(PLAN);
  };
  it('with a reserve there is no room for the price: first under it', () => {
    for (const w of PHONES) under(open(w, answer({ res: 30 })), String(w));
    const calm = open(430, answer({ res: 30 }), GIVES, 'simple');
    expect(beside(calm, '.bt-price')).toBe(false);
    for (const w of [600, 1300])
      expect(beside(open(w, answer({ res: 30 })), '.bt-price')).toBe(true);
  });

  it('a price with its time takes two lines on a phone: first under it', () => {
    const r = answer();
    Object.assign(r.status, {
      errorCode: 'no_prices',
      lastOkAt: NOW - 5 * 60 * MIN,
    });
    for (const w of [320, 360, 430]) {
      const s = open(w, r);
      expect(read(card(s).querySelector('.bt-price')), String(w)).toMatch(
        /^Stroom is nu heel duur \(prijzen van .*\)\.$/
      );
      expect(beside(s, '.bt-price'), String(w)).toBe(false);
    }
  });

  it('two batteries on a narrow phone: the price first under them', () => {
    // Beside the lower drawing there is no room for a line of its own.
    const batteries = [
      { id: 'a', name: 'A', socPct: 80, batteryW: -400 },
      { id: 'b', name: 'B', socPct: 82, batteryW: -420 },
    ];
    under(open(375, answer(), { ...GIVES, batteries }));
    expect(beside(open(375), '.bt-price')).toBe(true);
  });

  // Empty until it charges again at 03:00.
  const IS_EMPTY = answer({
    soc: 10,
    soc0: 10,
    blocks: '24-12 17:30-03:00 SELF 10% · 25-12 03:00-06:00 G2400 100%',
  });
  const THREE = Date.parse('2026-12-25T02:00:00Z');
  IS_EMPTY.status.plan.rows = [NOW, THREE].map((t, i) => ({
    ...IS_EMPTY.status.plan.rows[0]!,
    t,
    a: i ? 'G2400' : 'SELF',
    soc: 10,
  }));
  const AT_LIMIT = 'Minimum bereikt (10 %): de accu levert niets meer';
  const SAME = nl('settings.day.same');

  it('empty: the lower limit is named once at the top', () => {
    for (const w of WIDTHS) {
      const s = open(w, IS_EMPTY, EMPTY);
      expect(bat(s).className).toBe('bt bt-empty bt-hold');
      // Not at its line too, nor by the sentence of the plan: that has the
      // same words as ever, and stands at the day then.
      expect(words(s)).toEqual([]);
      // That the plan has it stand still: there, not on a line of its own.
      expect(read(card(s).querySelector('.td-small'))).toBe(
        `${AT_LIMIT} ${SAME}`
      );
      expect(card(s).querySelector('.td-sub')).toBeNull();
      const said = s.byId('tdSentence');
      expect(said.hidden).toBe(false);
      expect(read(said)).toMatch(/^De accu is leeg: minimum bereikt \(10 %\)/);
    }
  });

  it('empty in Eenvoudig: first that, then when it charges again', () => {
    for (const w of WIDTHS) {
      const s = open(w, IS_EMPTY, EMPTY, 'simple');
      // The charge above it is that number already.
      const small = card(s).querySelector('.td-small')!;
      const says = (x: FakeEl): string[] =>
        (x.children as FakeEl[])
          .filter(y => y.tag && !y.hidden && !y.classList.contains('sh-long'))
          .map(read)
          .filter(Boolean);
      expect(says(small), String(w)).toEqual([
        'Minimum bereikt: de accu levert niets meer',
      ]);
      const next = card(s).querySelector('.td-sub')!;
      expect(says(next), String(w)).toEqual([
        'Laadt weer vanaf morgen 03:00.',
        SAME,
      ]);
      // How dear power is does nothing for an empty battery: one tap away.
      const dear = card(s).querySelector('.bt-price')!;
      expect(read(dear), String(w)).toBe(price0);
      expect(dear.closest('.sh-why'), String(w)).not.toBeNull();
      expect(s.byId('tdSentence').hidden).toBe(true);
      // Beside the battery when it fits: no words of its lines stand there.
      const at = beside(s, '.td-sub');
      expect(at, String(w)).toBe(w >= 430);
      if (at) {
        const side = card(s).querySelector('.bt-side')!.children;
        expect(side.indexOf(next)).toBeGreaterThan(side.indexOf(small));
      }
    }
    // Emptier than the limit: then its number is another one.
    const zero = open(430, IS_EMPTY, { ...EMPTY, socPct: 0 }, 'simple');
    expect(read(card(zero).querySelector('.td-small'))).toBe(AT_LIMIT);
  });

  it('the words of a line stand at its height, and never over each other', () => {
    for (const w of WIDTHS)
      for (const [min, res] of [
        [10, 0],
        [10, 30],
        [10, 15],
        [5, 100],
        [20, 60],
      ] as const) {
        const s = open(w, answer({ min, res }));
        const what = `${w} px, ${min} and ${res} %`;
        expect(words(s).map(read), what).toEqual([
          `ondergrens ${min} %`,
          ...(res
            ? [`reserve voor stroomuitval (noodstroomreserve) ${res} %`]
            : []),
        ]);
        const low = words(s).map(x => parseFloat(x.style.bottom!));
        for (const x of low) expect(x, what).toBeGreaterThanOrEqual(0);
        if (!res) continue;
        // On a phone the name for insiders takes a second line.
        const high = w < 480 ? 40 : 20;
        expect(low[1]! - low[0]!, what).toBeGreaterThanOrEqual(19);
        const side = card(s).querySelector('.bt-side')!;
        // What stands above them keeps clear of them.
        expect(parseFloat(side.style.paddingBottom!), what).toBe(
          low[1]! + high + 2
        );
      }
  });
});

describe('Eenvoudig and Uitgebreid', () => {
  const FULL = 'reserve voor stroomuitval (noodstroomreserve) 30 %';
  const BRIEF = 'reserve voor stroomuitval 30 %';
  const choose = (s: SettingsPage, level: string): void =>
    (s.page.levelChoose as (h: unknown, l: string) => void)(s.homey, level);
  const pad = (s: SettingsPage): number =>
    parseFloat(card(s).querySelector('.bt-side')!.style.paddingBottom!);

  it('the reserve in one line; its name for insiders is one tap away', () => {
    for (const w of PHONES) {
      const s = open(w, answer({ res: 30 }), GIVES, 'simple');
      expect(words(s).map(read), String(w)).toEqual(['ondergrens 10 %', BRIEF]);
      const fold = card(s).querySelector('.sh-why')!;
      expect(read(fold), String(w)).toContain(FULL);
      const high = parseFloat(words(s)[1]!.style.bottom!) + 22;
      expect(pad(s), String(w)).toBe(high + (w < 360 ? 20 : 0));
    }
  });

  it('the other level: at once with the room that its words need', () => {
    const s = open(430, answer({ res: 30 }), GIVES, 'simple');
    const at = [pad(s), size(bat(s))[1]];
    choose(s, 'full');
    expect(words(s).map(read)).toEqual(['ondergrens 10 %', FULL]);
    expect(pad(s)).toBeGreaterThan(at[0]!);
    choose(s, 'simple');
    expect(words(s).map(read)).toEqual(['ondergrens 10 %', BRIEF]);
    expect([pad(s), size(bat(s))[1]]).toEqual(at);
  });

  it('empty: the sentence of the plan stands at one place, on each level', () => {
    const r = answer({ soc: 10, soc0: 10 });
    const s = open(430, r, EMPTY, 'simple');
    const twice = (): boolean[] => [
      card(s).querySelector('.td-sub') !== null,
      !s.byId('tdSentence').hidden,
    ];
    choose(s, 'full');
    expect(twice()).toEqual([false, true]);
    choose(s, 'simple');
    expect(twice()).toEqual([true, false]);
  });
});

describe('while a slow Homey has not answered', () => {
  /** The page as it opens, with the first answer of the app held back. */
  function slow() {
    const held: Array<() => void> = [];
    const s = openSettings({
      nowMs: NOW,
      nested: true,
      first: page => {
        page.page.innerWidth = 375;
        page.api['GET /ems/now'] = () => GIVES;
        page.api['GET /ems/shadow'] = () => answer();
        const homey = page.homey as {
          api: (m: string, u: string, b: unknown, done: unknown) => void;
        };
        const api = homey.api.bind(homey);
        homey.api = (m, u, b, done) =>
          u === '/ems/shadow'
            ? void held.push(() => api(m, u, b, done))
            : api(m, u, b, done);
      },
    });
    return { s, go: () => held.splice(0).forEach(f => f()) };
  }

  it('"Even geduld …" beside a pale cabinet: "laden" reads as charging', () => {
    const { s, go } = slow();
    s.page.showTab(s.homey, 'overview');
    const row = s.byId('shWaitBat');
    const wait = row.querySelector('.bt')!;
    expect(wait.className).toBe('bt bt-wait');
    expect(read(row)).toBe('Even geduld …');
    expect(nl('settings.notice.wait')).not.toMatch(/laden/i);
    // The answer: at the same place and as wide, so no word jumps aside.
    go();
    expect(size(bat(s))).toEqual(size(wait));
    expect(row.className.split(' ')).toContain('bt-row');
    expect((card(s).children[0] as FakeEl).className).toBe('bt-row');
  });

  it('on another sheet only the words', () => {
    const { s } = slow();
    s.page.showTab(s.homey, 'overview');
    s.page.showTab(s.homey, 'setup');
    expect(s.byId('shWaitText').closest('.bt-row')).toBeNull();
    s.page.showTab(s.homey, 'overview');
    expect(s.byId('shWaitText').closest('.bt-row')).not.toBeNull();
  });
});
