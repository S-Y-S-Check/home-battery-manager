import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { meterSplit, type EnergyQuarter } from '../../lib/ems/day-energy';
import { batteryMix } from '../../lib/view/mix';
import { selfEmpty } from '../../lib/view/now-match';
import type { ActKind } from '../../lib/view/symbols';
import type { Flow } from '../../lib/widgets/view';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.5.5 on tab Overzicht (owner, 18-12, screenshots of 0.5.4).
 * "Nu" at 10 % with the plan on self-consumption said "App zou: leveren
 * aan het huis": the battery is empty, so the plan means standing still.
 * "Accu doet nu" names who steers when the user named the period.
 * "Vandaag tot nu": the bars add up to the tiles, and power out of the
 * battery that went to the grid gets a bar of its own.
 */

const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

// Friday 18-12-2026 22:10 in Amsterdam (the tests run in that zone).
const NOW = Date.parse('2026-12-18T21:10:00Z');
const BLOCKS =
  '18-12 22:00-00:00 SELF 10% · 19-12 00:00-05:30 SELF 10% · 19-12 05:30-07:00 G2400 40%';
const LAST = { a0: 'SELF', soc: 10, soc0: 10, res: 0, min: 10, blocks: BLOCKS };
/** The reading of the screenshot: 10 %, the battery still (25 W). */
const READING = {
  at: NOW,
  socPct: 10,
  socketW: 25,
  batteryW: 0,
  p1W: 549,
  pvAcW: 0,
  pvDcW: 0,
  houseW: 524,
};
const SUNPURA = {
  label: 'Sunpura AI',
  from: '2026-12-13 14:05',
  to: '2026-12-20 00:00',
  dates: [],
};

interface Opts {
  mode?: 'shadow' | 'live';
  now?: object;
  last?: object;
  periods?: object[];
  __?: (k: string) => string;
}

function card(o: Opts = {}): FakeEl {
  const s = openSettings({ nowMs: NOW });
  s.page.ovNow = o.now ?? READING;
  const mode = o.mode ?? 'shadow';
  const r = {
    status: {
      lastRunAt: NOW - 60_000,
      last: { ...LAST, ...o.last },
      reasons: ['de accu levert wat het huis vraagt'],
      steer: {
        mode,
        selfMode: 'device',
        ...(mode === 'live'
          ? { live: { active: true, interlock: { ok: true, reasons: [] } } }
          : {}),
      },
    },
    ...(o.periods ? { report: { periods: o.periods } } : {}),
  };
  return s.page.nowCard(o.__ ? { __: o.__ } : s.homey, r) as FakeEl;
}

const lines = (c: FakeEl): string[] =>
  c.querySelectorAll('.nw-line').map(x => read(x.textContent));
const sign = (c: FakeEl): FakeEl | null => c.querySelector('.nw-sign');
/** 0.5.6: the first, large line: what the battery does (measured). */
const head = (c: FakeEl): string =>
  read(c.querySelector('.ux1-now-head')!.textContent);

describe('"Nu" with an empty battery (0.5.5)', () => {
  it('18-12, 10 %: the plan stands still until it charges, =', () => {
    const c = card();
    expect(lines(c)).toEqual([
      'De accu zelf of een andere app stuurt',
      'App zou: stilstaan: leeg, minimum bereikt (10 %) tot morgen 05:30; daarna laden uit het net',
    ]);
    expect(sign(c)!.className).toBe('nw-sign nw-same');
    expect(head(c)).toBe('Je accu staat stil');
    // P20 (question A): the label of the plan is "Leeg", grey.
    const badge = c.querySelector('.act')!;
    expect(read(badge.textContent)).toBe('Leeg');
    expect(badge.className).toContain('act-empty');
    expect(read(c.textContent)).toContain('minimum bereikt (10 %)');
  });

  it('still delivering at the lower limit: not empty, = as in 0.5.4', () => {
    // Review: a battery that delivers is not empty (the % is rounded).
    const c = card({
      now: { ...READING, socketW: -300, batteryW: -300, p1W: 220 },
    });
    expect(lines(c)).toEqual([
      'De accu zelf of een andere app stuurt',
      'App zou: leveren aan het huis tot morgen 05:30, daarna laden uit het net',
    ]);
    expect(sign(c)!.className).toBe('nw-sign nw-same');
    // 0.7.0: the same is the why of what it does; nothing is different.
    expect(read(c.querySelector('details summary')!.textContent)).toBe(
      nl('settings.day.why_title')
    );
    expect(c.querySelectorAll('details')).toHaveLength(1);
    // To the grid at the limit: ≠ with the block’s own reason, as before.
    const grid = card({
      now: { ...READING, socketW: -300, batteryW: -300, p1W: -200 },
    });
    expect(sign(grid)!.className).toBe('nw-sign nw-diff hy-nostyle');
    const why = read(grid.querySelector('details')!.textContent);
    expect(why).toContain('de accu levert wat het huis vraagt');
    expect(why).not.toContain('ondergrens');
  });

  it('charging from the grid at the lower limit: ≠, and why that is', () => {
    const c = card({
      now: { ...READING, socketW: 800, batteryW: 800, p1W: 1330 },
    });
    expect(lines(c)[0]).toBe('De accu zelf of een andere app stuurt');
    expect(lines(c)[1]).toContain('stilstaan: leeg, minimum bereikt');
    // A button: with the class that keeps Homey's own style off (0.6.3).
    expect(sign(c)!.className).toBe('nw-sign nw-diff hy-nostyle');
    // Review: the reason speaks of the charging from the grid.
    const why = read(c.querySelector('details')!.textContent);
    expect(why).toContain(
      'De accu staat op zijn ondergrens van 10 % (of net erboven). Leger mag hij niet, dus laat het plan hem hier stilstaan. Dat hij nu uit het net laadt, staat niet in het plan van de app.'
    );
    expect(why).toContain(nl('settings.overview.why_shadow'));
    expect(why).not.toContain('de accu levert wat het huis vraagt');
  });

  it('1 % above the limit and still delivering: self-consumption, =', () => {
    const c = card({
      now: { ...READING, socPct: 11, socketW: -300, batteryW: -300 },
    });
    expect(lines(c)[1]).toBe(
      'App zou: leveren aan het huis tot morgen 05:30, daarna laden uit het net'
    );
    expect(sign(c)!.className).toBe('nw-sign nw-same');
  });

  it('charging with its own sun at the limit: self-consumption, =', () => {
    const c = card({
      now: { ...READING, socketW: 600, batteryW: 600, p1W: -20, pvAcW: 1100 },
    });
    expect(lines(c)[1]).toContain('App zou: leveren aan het huis');
    expect(sign(c)!.className).toBe('nw-sign nw-same');
  });

  it('a battery above the limit: as before', () => {
    const c = card({
      last: { soc: 40, soc0: 40 },
      now: { ...READING, socPct: 40 },
    });
    expect(lines(c)[1]).toContain('App zou: leveren aan het huis');
  });

  it('Live and the app steers: "staat stil, zoals gepland"', () => {
    const c = card({ mode: 'live' });
    expect(lines(c)).toEqual(['De app stuurt: zoals gepland tot morgen 05:30']);
    // Review: delivering at the limit is what the app commanded.
    const gives = card({
      mode: 'live',
      now: { ...READING, socketW: -300, batteryW: -300 },
    });
    expect(lines(gives)).toEqual([
      'De app stuurt: zoals gepland tot morgen 05:30',
    ]);
    expect(sign(gives)!.className).toBe('nw-sign nw-same');
    const diff = card({
      mode: 'live',
      now: { ...READING, socketW: 800, batteryW: 800, p1W: 1330 },
    });
    expect(lines(diff)).toEqual([
      'De app stuurt: gepland: stilstaan: leeg, minimum bereikt (10 %) tot morgen 05:30',
    ]);
    const why = read(diff.querySelector('details')!.textContent);
    expect(why).toContain('Dat hij nu uit het net laadt');
    expect(why).toContain(nl('settings.overview.why_live'));
  });
});

describe('"Accu doet nu": who steers (0.5.5)', () => {
  it('the period named bij Inzicht, Kosten: "Sunpura AI stuurt"', () => {
    const c = card({ periods: [SUNPURA] });
    expect(lines(c)[0]).toBe('Sunpura AI stuurt');
  });

  it('newest first, the one that covers now; an open end runs on', () => {
    const c = card({
      periods: [
        { label: 'handmatig', from: '2026-12-19 08:00', to: null },
        { ...SUNPURA, to: '2026-12-19 08:00' },
        { label: 'EMS-scripts', from: '2026-12-01 00:00', to: SUNPURA.from },
      ],
    });
    expect(lines(c)[0]).toContain('Sunpura AI stuurt');
    const open = card({ periods: [{ ...SUNPURA, to: null }] });
    expect(lines(open)[0]).toContain('Sunpura AI stuurt');
  });

  it('each preset in its own words; a typed label: "gestuurd door"', () => {
    // Review: "handmatig stuurt" is no sentence.
    const who = (label: string): string =>
      lines(card({ periods: [{ ...SUNPURA, label }] }))[0]!.split(' · ')[0]!;
    expect(who('zelfconsumptie van de accu')).toBe(
      'De accu stuurt zelf (zelfconsumptie)'
    );
    expect(who('andere app of flows')).toBe('Een andere app of flows sturen');
    expect(who('handmatig')).toBe('Je stuurt zelf (handmatig)');
    expect(who('EMS-scripts')).toBe('Gestuurd door: EMS-scripts');
    expect(who('  EMS-scripts ')).toBe('Gestuurd door: EMS-scripts');
  });

  it('no period over now, the app itself, or none at all: as before', () => {
    for (const periods of [
      [{ ...SUNPURA, to: '2026-12-18 22:10' }],
      [{ ...SUNPURA, from: '2026-12-18 22:11', to: null }],
      [{ ...SUNPURA, label: 'de app (Live)' }],
      [{ ...SUNPURA, label: '  ' }],
      [{ label: 'andere sturing', from: '', to: null }],
      [],
      undefined,
    ]) {
      expect(lines(card({ periods }))[0], JSON.stringify(periods)).toBe(
        'De accu zelf of een andere app stuurt'
      );
    }
  });
});

const q = (
  p1W: number,
  batteryW: number,
  pvAcW = 0,
  pvDcW = 0
): EnergyQuarter => ({ p1W, pvAcW, pvDcW, batteryW, cellsW: null });
const times = (
  n: number,
  quarter: EnergyQuarter,
  taken: number,
  back: number
): Array<[EnergyQuarter, number, number]> =>
  Array.from({ length: n }, () => [quarter, taken, back]);
/** The day of 18-12 (lib/ems/day-energy-meter.test.ts has the same). */
const DAY = [
  ...times(14, q(1400, 1000), 0.35, 0),
  ...times(4, q(0, -500, 360, 120), 0.03, 0.03),
  ...times(1, q(-200, -800), 0.01, 0.06),
  ...times(17, q(160, -1240), 0.025, 0.005),
  ...times(1, q(200, -1240), 0.05, 0.04),
  ...times(1, q(0, -1240), 0.025, 0.025),
];

describe('“Vandaag tot nu” by the counters (0.5.5, 18-12)', () => {
  const split = meterSplit(
    DAY.map(d => d[0]),
    DAY.map(d => d[1]),
    DAY.map(d => d[2])
  );
  const today = {
    quarters: DAY.length,
    sunKwh: 0.48,
    sunAcKwh: 0.36,
    sunDcKwh: 0.12,
    importKwh: 5.63,
    exportKwh: 0.05,
    houseKwh: 9.03,
    batteryInKwh: 3.5,
    batteryOutKwh: 6.59,
    salderingEur: null,
    meter: { importKwh: 5.53, exportKwh: 0.33, houseKwh: 8.65 },
    flowsByMeter: true,
    ...split,
  };
  const draw = (td: object): FakeEl => {
    const s = openSettings({ nowMs: NOW });
    return s.page.todayCard(s.homey, td) as FakeEl;
  };
  const items = (m: FakeEl): string[] =>
    m.querySelectorAll('.mix-item').map(x => read(x.textContent));
  const head = (m: FakeEl): string =>
    read(m.querySelector('.mix-head')!.textContent);

  it('the house bar is the tile Huis, the battery bar the tile Accu', () => {
    const c = draw(today);
    const mixes = c.querySelectorAll('.mix');
    expect(mixes).toHaveLength(3);
    expect(head(mixes[0]!)).toBe('Je huis vandaag76 % zelfvoorzienend');
    expect(items(mixes[0]!)).toEqual([
      'zon 4 % · 0,36 kWh',
      'accu 72 % · 6,26 kWh',
      'net 24 % · 2,03 kWh',
    ]);
    // 0,36 + 6,26 + 2,03 = 8,65: the tile Huis.
    expect(read(c.textContent)).toContain('Huis8,65 kWh');
    expect(head(mixes[1]!)).toBe('Je zon vandaag100 % zelf gebruikt');
    expect(items(mixes[1]!)).toEqual([
      'huis 75 % · 0,36 kWh',
      'accu 25 % · 0,12 kWh',
    ]);
    expect(head(mixes[2]!)).toBe('Je accu vandaag95 % naar het huis');
    expect(items(mixes[2]!)).toEqual([
      'huis 95 % · 6,26 kWh',
      'teruggeleverd 5 % · 0,33 kWh',
    ]);
    // To the house green (the battery), to the grid grey.
    expect(
      mixes[2]!
        .querySelector('.mix-bar')!
        .children.map(p => (p as FakeEl).className)
    ).toEqual(['mix-p mix-battery', 'mix-p mix-grid']);
    // The tiles: Net erin 5,53 · eruit 0,33, Accu eruit 6,59 · erin 3,50.
    const t = read(c.textContent);
    expect(t).toContain('5,53 kWh');
    expect(t).toContain('eruit 0,33 kWh');
    expect(t).toContain('6,59 kWh');
    expect(t).toContain(read(nl('settings.today.note_meter_bars')));
    expect(t).not.toContain(read(nl('settings.today.note_meter')));
  });

  it('a few Wh out of the battery to the grid: no bar of its own', () => {
    const flows: Flow[] = [
      ...split.flows.filter(f => !(f.from === 'battery' && f.to === 'grid')),
      { from: 'battery', to: 'grid', w: 9 },
    ];
    expect(draw({ ...today, flows }).querySelectorAll('.mix')).toHaveLength(2);
  });

  it('the bars on the means (an older status): the note as before', () => {
    const t = read(draw({ ...today, flowsByMeter: undefined }).textContent);
    expect(t).toContain(read(nl('settings.today.note_meter')));
  });
});

describe('the page and lib/view give the same answers (0.5.5)', () => {
  const page = openSettings().page;

  it('an empty battery', () => {
    const kinds: Array<ActKind | null> = ['self', 'hold', 'charge', null];
    for (const kind of kinds) {
      for (const w of [-800, -51, 0, 51, 600, null]) {
        for (const gridW of [-400, 0, 51, 400, null]) {
          for (const socPct of [9, 10, 11, 12, null]) {
            const i = { kind, w, gridW, socPct, minPct: 10 };
            expect(
              page.nowSelfEmpty(kind, w, gridW, socPct, 10),
              JSON.stringify(i)
            ).toBe(selfEmpty(i));
            // 0.6.3: with the cells (the stand-by at the lower limit).
            for (const cellsW of [0, 51]) {
              expect(
                page.nowSelfEmpty(kind, w, gridW, socPct, 10, cellsW),
                JSON.stringify({ ...i, cellsW })
              ).toBe(selfEmpty({ ...i, cellsW }));
            }
          }
        }
      }
    }
  });

  it('where the battery’s power went', () => {
    const flows: Flow[] = [
      { from: 'battery', to: 'house:Tv', w: 50 },
      { from: 'battery', to: 'house', w: 2000 },
      { from: 'battery', to: 'grid', w: 12 },
      { from: 'sun', to: 'grid', w: 40 },
      { from: 'grid', to: 'battery', w: 2400 },
    ];
    expect(plain(page.mixBatteryParts(flows))).toEqual(batteryMix(flows));
    expect(plain(page.mixBatteryParts([]))).toEqual(batteryMix([]));
  });
});

describe('the new texts of 0.5.5 in both languages', () => {
  const nlTexts = JSON.parse(readFileSync('locales/nl.json', 'utf8')) as {
    settings: Record<string, Record<string, string>>;
  };
  const enTexts = JSON.parse(readFileSync('locales/en.json', 'utf8')) as {
    settings: Record<string, Record<string, string>>;
  };
  const keys: Array<[string, string]> = [
    ['overview', 'who_named'],
    ['overview', 'who_ai'],
    ['overview', 'who_self'],
    ['overview', 'who_flows'],
    ['overview', 'who_manual'],
    ['overview', 'would_empty'],
    ['overview', 'why_empty'],
    ['today', 'battery_bar'],
    ['today', 'battery_big'],
    ['today', 'note_meter_bars'],
  ];

  it('each in Dutch and English, with the same placeholders', () => {
    for (const [sec, k] of keys) {
      const a = nlTexts.settings[sec]![k]!;
      const b = enTexts.settings[sec]![k]!;
      expect(a, k).toBeTruthy();
      expect(b, k).toBeTruthy();
      expect((b.match(/\{\w+\}/g) ?? []).sort(), k).toEqual(
        (a.match(/\{\w+\}/g) ?? []).sort()
      );
    }
  });

  it('the card in English reads English', () => {
    const __ = (key: string): string =>
      key
        .split('.')
        .reduce<unknown>(
          (o, k) => (o as Record<string, unknown>)?.[k],
          enTexts
        ) as string;
    const c = card({ __, periods: [SUNPURA] });
    expect(lines(c)).toEqual([
      'Sunpura AI steers',
      'App would: leave it idle: empty, minimum reached (10 %) until tomorrow 05:30; then charge from the grid',
    ]);
    // Review: the Dutch presets get English words.
    const who = (label: string): string =>
      lines(card({ __, periods: [{ ...SUNPURA, label }] }))[0]!.split(
        ' · '
      )[0]!;
    expect(who('zelfconsumptie van de accu')).toBe(
      'The battery steers itself (self-consumption)'
    );
    expect(who('andere app of flows')).toBe('Another app or flows steer');
    expect(who('handmatig')).toBe('You steer it yourself (by hand)');
    expect(who('EMS-scripts')).toBe('Steered by: EMS-scripts');
  });
});

describe('the band of the day follows "Leeg" (P20)', () => {
  // From 22:00 local: 30 quarters of self-consumption, then charging.
  const rows = Array.from({ length: 36 }, (_, k) => ({
    t: (Date.parse('2026-12-18T21:00:00Z') + k * 900_000) / 1000,
    a: k < 30 ? 'SELF' : 'G2400',
    soc: k < 30 ? 10 : 40,
    p: 0.3,
  }));
  /** What the band shows from now through tomorrow: [the class, its words]. */
  const drawn = (last: object): { band: string[]; words: string[] } => {
    const s = openSettings({ nowMs: NOW });
    const r = { status: { last, plan: { rows }, steer: { mode: 'shadow' } } };
    s.page.lastShadow = r;
    s.page.tdDay = 'both';
    const box = s.page.document.createElement('div') as FakeEl;
    s.page.tdShape(s.homey, r, box, 343);
    return {
      band: box
        .querySelectorAll('rect')
        .map(x => x.getAttribute('class') ?? '')
        .filter(x => /^td-f /.test(x)),
      words: box.querySelectorAll('text').map(x => x.textContent),
    };
  };

  it('self-consumption that starts and stays at the floor: grey, as its chip', () => {
    const x = drawn(LAST);
    expect(x.band).toEqual(['td-f td-keep td-not', 'td-f td-in td-not']);
    expect(x.words).toContain(nl('settings.day.name_empty'));
  });

  it('above the floor at its start: self-consumption, green as before', () => {
    const { band } = drawn({
      ...LAST,
      soc: 30,
      blocks:
        '18-12 22:00-00:00 SELF 12% · 19-12 00:00-05:30 SELF 10% · 19-12 05:30-07:00 G2400 40%',
    });
    expect(band[0]).toBe('td-f td-out td-not');
  });
});
