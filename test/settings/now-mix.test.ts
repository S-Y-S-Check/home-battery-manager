import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { energyTotals } from '../../lib/ems/day-energy';
import { houseMix, mixShares, sunMix } from '../../lib/view/mix';
import { nowMatch, passesSunOn, type PlanKind } from '../../lib/view/now-match';
import { energyFlows, type Flow } from '../../lib/widgets/view';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.5.4 (ideas 2 and 6) on tab Overzicht. "Nu": what the battery does
 * (measured, ± 50 W standing still) and what the app would do (plan), with
 * = or ≠ and the why behind a tap, and what the house runs on now as one
 * bar of 100 %. "Vandaag tot nu": the house and the sun of today as bars.
 * The page has its own copy of the rules of lib/view (mix.ts,
 * now-match.ts); here both give the same answers.
 */

/** The text with plain spaces and hyphens, as it reads. */
const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

// Friday 18-12-2026 14:10 in Amsterdam (the tests run in that zone).
const NOW = Date.parse('2026-12-18T13:10:00Z');
const BLOCKS =
  '18-12 14:00-15:45 HOLD 37% · 18-12 15:45-18:00 SELF 12% · 18-12 18:00-23:00 G2400 80%';
const WHY =
  'De accu bewaart zijn lading voor 16:15–16:30. Dan kost stroom gemiddeld € 0,36 per kWh, in deze uren € 0,33.';
const LAST = {
  a0: 'HOLD',
  soc: 37,
  soc0: 37,
  res: 20,
  min: 10,
  blocks: BLOCKS,
};
/** The reading of 18-12 14:10: Sunpura AI delivers 404 W. */
const READING = {
  at: NOW,
  socPct: 37,
  socketW: -404,
  batteryW: -404,
  p1W: 10,
  pvAcW: 71,
  pvDcW: 23,
  houseW: 485,
};
const STEERS = { active: true, interlock: { ok: true, reasons: [] } };

interface Opts {
  mode?: 'off' | 'shadow' | 'live';
  live?: object;
  now?: object | null;
  last?: object;
  report?: object;
  __?: (k: string) => string;
  meters?: object;
}

function open(o: Opts = {}) {
  const s = openSettings({ nowMs: NOW });
  if (o.now !== null) s.page.ovNow = o.now ?? READING;
  const mode = o.mode ?? 'shadow';
  const r = {
    status: {
      lastRunAt: NOW - 60_000,
      last: { ...LAST, ...o.last },
      reasons: [WHY, 'de accu levert wat het huis vraagt'],
      ...(o.meters ? { meters: o.meters } : {}),
      steer: {
        mode,
        selfMode: 'device',
        ...(o.live
          ? { live: o.live }
          : mode === 'live'
            ? { live: STEERS }
            : {}),
      },
    },
    ...(o.report ? { report: o.report } : {}),
  };
  return { s, r, homey: o.__ ? { __: o.__ } : s.homey };
}

function card(o: Opts = {}): FakeEl {
  const { s, r, homey } = open(o);
  return s.page.nowCard(homey, r) as FakeEl;
}

/** 0.7.0: what the house runs on, at "Vandaag tot nu". */
function runs(o: Opts = {}): FakeEl {
  const { s, r, homey } = open(o);
  return s.page.nowRuns(homey, r) as FakeEl;
}
/** 0.7.0: the four tiles, at the end of the tab. */
function tiles(o: Opts = {}): FakeEl[] {
  const { s, r, homey } = open(o);
  return (s.page.nowAll(homey, r) as FakeEl).querySelectorAll('.ov-tile');
}

const lines = (c: FakeEl): string[] =>
  c.querySelectorAll('.nw-line').map(x => read(x.textContent));
const sign = (c: FakeEl): FakeEl | null => c.querySelector('.nw-sign');
/** 0.5.6: the first, large line: what the battery does (measured). */
const head = (c: FakeEl): string =>
  read(c.querySelector('.ux1-now-head')!.textContent);

describe('"Nu": what the battery does and what the app would do', () => {
  it('Schaduw, 18-12 14:10: the plan holds, Sunpura AI delivers 404 W: ≠', () => {
    const c = card();
    expect(lines(c)).toEqual([
      'De accu zelf of een andere app stuurt',
      'App zou: bewaren tot 15:45, daarna leveren aan het huis',
    ]);
    // 0.5.6: what happens stands first and large; 0.7.2: its sign is in the
    // head of the battery beside it.
    expect(head(c)).toContain('levert 404 W aan het huis');
    expect(c.querySelectorAll('.ux1-now-head svg')).toHaveLength(0);
    expect(c.querySelector('.bt')!.className).toBe('bt bt-self');
    // The plan line is grey and has its drawn symbol.
    expect(c.querySelectorAll('.nw-plan')).toHaveLength(1);
    expect(c.querySelectorAll('.nw-line svg')).toHaveLength(1);
    const sg = sign(c)!;
    expect(sg.tag).toBe('button');
    expect(sg.className).toBe('nw-sign nw-diff hy-nostyle');
    expect(read(sg.textContent)).toBe('anders');
    expect(sg.getAttribute('aria-label')).toBe(
      nl('settings.overview.sign_diff_help')
    );
    // The ≠: two lines and the stroke through them.
    expect(sg.querySelectorAll('path')).toHaveLength(2);
    // 0.5.3 stays: the label of the plan above the bar.
    expect(read(c.textContent)).toContain('Plan van de app: Bewaren');
  });

  it('a tap on ≠ opens “Waarom anders?”: the reason of this block', () => {
    const c = card();
    const why = c.querySelector('details')!;
    expect(read(why.querySelector('summary')!.textContent)).toBe(
      'Waarom anders?'
    );
    expect(why.open).toBe(false);
    expect(read(why.textContent)).toContain(
      'De app zou bewaren. De accu bewaart zijn lading voor 16:15–16:30. Dan kost stroom gemiddeld € 0,36 per kWh, in deze uren € 0,33.'
    );
    expect(read(why.textContent)).toContain(nl('settings.overview.why_shadow'));
    c.press('anders');
    expect(why.open).toBe(true);
  });

  it('the fold stays open over the refresh every 10 s', () => {
    const { s, r, homey } = open();
    const c1 = s.page.nowCard(homey, r) as FakeEl;
    c1.press('anders');
    const c2 = s.page.nowCard(homey, r) as FakeEl;
    expect(c2.querySelector('details')!.open).toBe(true);
  });

  it('the same: a green = without a fold', () => {
    const c = card({ last: { a0: 'SELF' } });
    expect(lines(c)[1]).toBe('App zou: leveren aan het huis');
    const sg = sign(c)!;
    expect(sg.tag).toBe('div');
    expect(sg.className).toBe('nw-sign nw-same');
    expect(read(sg.textContent)).toBe('gelijk');
    expect(sg.querySelectorAll('path')).toHaveLength(1);
    expect(c.querySelectorAll('details').map(d => d.textContent)).not.toContain(
      'Waarom anders?'
    );
  });

  it('the stand-by (36 W in) is standing still, not charging', () => {
    const c = card({ now: { ...READING, socketW: 36, batteryW: 0, p1W: 449 } });
    expect(lines(c)[0]).toBe('De accu zelf of een andere app stuurt');
    // Holding: standing still is what the plan says.
    expect(sign(c)!.className).toContain('nw-same');
  });

  it('charging: from the grid, or with the own sun', () => {
    const grid = card({ now: { ...READING, socketW: 1800, p1W: 2200 } });
    expect(head(grid)).toContain('laadt 1.800 W uit het net');
    expect(sign(grid)!.className).toContain('nw-diff');
    const sun = card({
      now: { ...READING, socketW: 600, p1W: -20, pvAcW: 1100 },
    });
    expect(head(sun)).toContain('laadt 600 W met eigen zon');
    expect(sign(sun)!.className).toContain('nw-same');
  });

  it('Live and the app steers: one line, "zoals gepland tot …"', () => {
    const same = card({
      mode: 'live',
      last: { a0: 'HOLD' },
      now: { ...READING, socketW: 0, batteryW: 0, p1W: 414 },
    });
    expect(lines(same)).toEqual(['De app stuurt: zoals gepland tot 15:45']);
    expect(sign(same)!.className).toContain('nw-same');
    const diff = card({ mode: 'live' });
    expect(lines(diff)).toEqual(['De app stuurt: gepland: bewaren tot 15:45']);
    expect(read(diff.querySelector('details')!.textContent)).toContain(
      nl('settings.overview.why_live')
    );
  });

  it('Live that waits: the plan line says so', () => {
    const c = card({
      mode: 'live',
      live: { active: false, interlock: { ok: false, reasons: ['x'] } },
    });
    expect(lines(c)[1]).toBe(
      'App zou: bewaren tot 15:45, daarna leveren aan het huis'
    );
    expect(read(c.querySelector('details')!.textContent)).toContain(
      nl('settings.overview.why_live_wait')
    );
  });

  it('Uit: only what the battery does, no plan and no sign', () => {
    const c = card({ mode: 'off' });
    expect(head(c)).toContain('levert 404 W aan het huis');
    expect(lines(c)).toEqual(['De accu zelf of een andere app stuurt']);
    expect(sign(c)).toBeNull();
  });

  it('no reading at all: the plan line alone; in Live nothing', () => {
    const c = card({ now: null });
    expect(lines(c)).toEqual([
      'App zou: bewaren tot 15:45, daarna leveren aan het huis',
    ]);
    expect(sign(c)).toBeNull();
    expect(lines(card({ now: null, mode: 'live' }))).toEqual([]);
    // The meters of the last plan run count when /ems/now is not there yet.
    const m = card({ now: null, meters: { at: NOW, p1W: 10, socketW: -404 } });
    expect(head(m)).toContain('levert 404 W');
  });

  it('an older plan run: no "tot" or "daarna" from a block it is not in', () => {
    const c = card({ last: { a0: 'G2400' } });
    expect(lines(c)[1]).toBe('App zou: laden uit het net');
    // No reason of another block in the fold either.
    expect(read(c.querySelector('details')!.textContent)).not.toContain(
      'bewaren voor'
    );
  });

  it('blocks that do the same count as one: "tot" is where it changes', () => {
    const c = card({
      last: {
        a0: 'SELF',
        blocks:
          '18-12 14:00-00:00 SELF 12% · 19-12 00:00-03:00 SELF 10% · 19-12 03:00-06:00 G2400 80%',
      },
    });
    expect(lines(c)[1]).toBe(
      'App zou: leveren aan het huis tot morgen 03:00, daarna laden uit het net'
    );
    // The last blocks of the plan do the same: no "daarna".
    const end = card({
      last: {
        a0: 'SELF',
        blocks: '18-12 14:00-00:00 SELF 12% · 19-12 00:00-00:00 SELF 10%',
      },
    });
    expect(lines(end)[1]).toBe(
      'App zou: leveren aan het huis tot morgen 24:00'
    );
  });

  it('the plan on the safe side: self-consumption, without a block', () => {
    const c = card({ last: { safe: 'geen prijzen' } });
    expect(lines(c)[1]).toBe('App zou: leveren aan het huis');
  });
});

describe('"Is stroom uit de accu gratis?"', () => {
  const report = (store: object | null) => ({
    evaluation: [{ date: '2026-12-17', store }],
  });

  it('no: what a kWh out of the battery cost, and the grid then', () => {
    const c = card({
      report: report({ outKwh: 2.1, costPerKwh: 0.2314, valuePerKwh: 0.3021 }),
    });
    const det = c
      .querySelectorAll('details')
      .find(d => read(d.textContent).startsWith('Is stroom'))!;
    expect(read(det.textContent)).toBe(
      'Is stroom uit de accu gratis?' +
        'Nee. Een kWh uit de accu kostte op do 17-12 € 0,231, met laden, verlies en stand-by meegerekend.' +
        ' Uit het net kostte een kWh op die momenten € 0,302.'
    );
  });

  it('without the value of the grid: the cost alone; without a cost: no fold', () => {
    const c = card({
      report: report({ outKwh: 2.1, costPerKwh: 0.2314, valuePerKwh: null }),
    });
    expect(read(c.textContent)).toContain('meegerekend.');
    expect(read(c.textContent)).not.toContain('Uit het net kostte');
    for (const r of [
      report({ outKwh: 0.1, costPerKwh: null, valuePerKwh: null }),
      report(null),
      { evaluation: [] },
      undefined,
    ]) {
      expect(read(card({ report: r }).textContent)).not.toContain(
        'Is stroom uit de accu gratis?'
      );
    }
  });
});

describe('"Het huis draait nu op:" one bar of 100 %', () => {
  it('the reading of 18-12: zon 15 % · accu 83 % · net 2 %', () => {
    const c = runs();
    const bar = c.querySelector('.mix-bar')!;
    expect(read(c.querySelector('.mix-title')!.textContent)).toBe(
      'Het huis draait nu op:'
    );
    expect(
      c.querySelectorAll('.mix-item').map(x => read(x.textContent))
    ).toEqual(['zon 15 % · 71 W', 'accu 83 % · 404 W', 'net 2 % · 10 W']);
    // The value only inside a part that is wide enough.
    expect(bar.children.map(p => read((p as FakeEl).textContent))).toEqual([
      '',
      '404 W',
      '',
    ]);
    expect(bar.children.map(p => (p as FakeEl).className)).toEqual([
      'mix-p mix-sun',
      'mix-p mix-battery',
      'mix-p mix-grid',
    ]);
    expect(bar.getAttribute('role')).toBe('img');
    expect(bar.getAttribute('aria-label')).toBe(
      'Het huis draait nu op: zon 15 % · 71 W, accu 83 % · 404 W, net 2 % · 10 W'
    );
  });

  it('a few watts from the grid: "< 1 %"; nothing used: no bar', () => {
    const tiny = runs({
      now: { ...READING, pvAcW: 0, socketW: -1500, p1W: 6, houseW: 1506 },
    });
    expect(
      tiny.querySelectorAll('.mix-item').map(x => read(x.textContent))
    ).toEqual(['accu 100 % · 1.500 W', 'net < 1 % · 6 W']);
    const none = runs({
      now: { ...READING, pvAcW: 0, socketW: 0, p1W: 0, houseW: 0 },
    });
    expect(none.querySelector('.mix-bar')).toBeNull();
    // Only from a fresh reading: the plan run knows no sun.
    expect(
      runs({
        now: null,
        meters: { at: NOW, p1W: 10, socketW: -404 },
      }).querySelector('.mix-bar')
    ).toBeNull();
  });
});

describe('“Vandaag tot nu”: the house and the sun of today as bars', () => {
  const FLOWS: Flow[] = [
    { from: 'grid', to: 'house:Server', w: 3600 },
    { from: 'grid', to: 'house', w: 3800 },
    { from: 'sun', to: 'house', w: 1060 },
    { from: 'sun', to: 'grid', w: 40 },
    { from: 'sunDc', to: 'battery', w: 520 },
    { from: 'battery', to: 'house', w: 2050 },
    { from: 'grid', to: 'battery', w: 2400 },
    { from: 'grid', to: 'own', w: 700 },
  ];
  const today = (over: object = {}) => ({
    quarters: 56,
    sunKwh: 1.62,
    sunAcKwh: 1.1,
    sunDcKwh: 0.52,
    importKwh: 8.95,
    exportKwh: 0.04,
    houseKwh: 11.21,
    batteryInKwh: 3.1,
    batteryOutKwh: 2.05,
    flows: FLOWS,
    selfPct: 30,
    sunUsedPct: 98,
    ...over,
  });
  const draw = (td: object): FakeEl => {
    const s = openSettings({ nowMs: NOW });
    return s.page.todayCard(s.homey, td) as FakeEl;
  };

  it('Je huis vandaag [zon | accu | net] and Je zon vandaag [huis | accu | terug]', () => {
    const c = draw(today());
    const mixes = c.querySelectorAll('.mix');
    expect(mixes).toHaveLength(2);
    const head = (m: FakeEl): string =>
      read(m.querySelector('.mix-head')!.textContent);
    const items = (m: FakeEl): string[] =>
      m.querySelectorAll('.mix-item').map(x => read(x.textContent));
    expect(head(mixes[0]!)).toBe('Je huis vandaag30 % zelfvoorzienend');
    expect(items(mixes[0]!)).toEqual([
      'zon 10 % · 1,06 kWh',
      'accu 20 % · 2,05 kWh',
      'net 70 % · 7,40 kWh',
    ]);
    // The kWh inside the parts that are wide enough.
    expect(
      mixes[0]!
        .querySelector('.mix-bar')!
        .children.map(p => read((p as FakeEl).textContent))
    ).toEqual(['', '', '7,40 kWh']);
    expect(head(mixes[1]!)).toBe('Je zon vandaag97 % zelf gebruikt');
    expect(items(mixes[1]!)).toEqual([
      'huis 65 % · 1,06 kWh',
      'accu 32 % · 0,52 kWh',
      'teruggeleverd 3 % · 0,04 kWh',
    ]);
    // The sun straight into the house is yellow in both bars.
    expect(
      mixes[1]!
        .querySelector('.mix-bar')!
        .children.map(p => (p as FakeEl).className)
    ).toEqual(['mix-p mix-sun', 'mix-p mix-battery', 'mix-p mix-grid']);
    // The two tiles with the percentages make way; the kWh and the note stay.
    const t = read(c.textContent);
    expect(t).not.toContain(nl('settings.today.self_sub'));
    expect(t).toContain(nl('settings.today.note'));
    expect(t).toContain(nl('settings.today.battery_sub').split(' {')[0]!);
  });

  it('no sun today: only the bar of the house', () => {
    const c = draw(
      today({
        flows: FLOWS.filter(f => f.from !== 'sun' && f.from !== 'sunDc'),
      })
    );
    expect(c.querySelectorAll('.mix')).toHaveLength(1);
    expect(read(c.querySelector('.mix-head')!.textContent)).toBe(
      'Je huis vandaag22 % zelfvoorzienend'
    );
  });

  it('without the flows (an older app): the two tiles, as before', () => {
    for (const flows of [
      undefined,
      [],
      [{ from: 'grid', to: 'battery', w: 9 }],
    ]) {
      const c = draw(today({ flows }));
      expect(c.querySelector('.mix')).toBeNull();
      expect(read(c.textContent)).toContain(nl('settings.today.self') + '30 %');
    }
  });
});

describe('the page and lib/view give the same answers', () => {
  const page = openSettings().page;

  it('mixShares', () => {
    for (const v of [
      [71, 404, 10],
      [1, 1, 1],
      [600, 2],
      [0, -5, Number.NaN, 50],
      [],
      [0.5, 0.5, 99],
      [10, 10, 10, 10, 10, 10, 1],
    ]) {
      const parts = v.map((x, k) => ({ key: 'k' + k, v: x }));
      expect(plain(page.mixShares(parts)), v.join()).toEqual(mixShares(parts));
    }
  });

  it('what the house runs on now (energyFlows)', () => {
    for (const r of [
      { pvAcW: 71, p1W: 10, batteryW: -404, houseW: 485 },
      { pvAcW: 1200, p1W: -300, batteryW: 600, houseW: 300 },
      { pvAcW: 0, p1W: 2200, batteryW: 1800, houseW: 400 },
      { pvAcW: null, p1W: 300, batteryW: -3, houseW: 303 },
      { pvAcW: 50, p1W: 200, batteryW: -100, houseW: null },
      { pvAcW: 0, p1W: 0, batteryW: 0, houseW: 0 },
    ]) {
      const ts = houseMix(energyFlows({ ...r, pvDcW: 20 }));
      const pg = page.mixShares(
        page.mixNowParts(r.pvAcW, r.batteryW, r.p1W, r.houseW)
      );
      expect(plain(pg), JSON.stringify(r)).toEqual(ts);
    }
  });

  it('today: the house and the sun', () => {
    const flows: Flow[] = [
      { from: 'grid', to: 'house:Tv', w: 300 },
      { from: 'grid', to: 'house', w: 7100 },
      { from: 'sun', to: 'house', w: 1060 },
      { from: 'sun', to: 'grid', w: 40 },
      { from: 'sun', to: 'own', w: 30 },
      { from: 'sunDc', to: 'battery', w: 520 },
      { from: 'battery', to: 'house:Tv', w: 50 },
      { from: 'battery', to: 'house', w: 2000 },
      { from: 'battery', to: 'grid', w: 12 },
      { from: 'grid', to: 'battery', w: 2400 },
    ];
    expect(plain(page.mixFlowParts(flows, 'house'))).toEqual(houseMix(flows));
    expect(plain(page.mixFlowParts(flows, 'sun'))).toEqual(sunMix(flows));
    expect(plain(page.mixFlowParts([], 'sun'))).toEqual(sunMix([]));
  });

  it('= or ≠', () => {
    const kinds: Array<PlanKind | null> = [
      'self',
      'charge',
      'full',
      'hold',
      'res',
      'dis',
      'sell',
      null,
    ];
    for (const kind of kinds) {
      for (const w of [-800, -60, -50, 0, 36, 50, 51, 150, 151, 600, null]) {
        for (const gridW of [-400, -51, 0, 51, 400, null]) {
          for (const [socPct, maxPct] of [
            [11, 100],
            [60, null],
            [79, 80],
            [99, null],
          ] as const) {
            for (const cellsW of [undefined, null, -51, 0, 50, 51]) {
              for (const pvDcW of [undefined, null, 9, 10, 900]) {
                const i = {
                  kind,
                  w,
                  gridW,
                  socPct,
                  minPct: 10,
                  maxPct,
                  cellsW,
                  pvDcW,
                };
                const pg = page.nowMatch(
                  kind,
                  w,
                  gridW,
                  socPct,
                  10,
                  cellsW,
                  pvDcW,
                  maxPct
                );
                expect(
                  pg === null ? null : plain(pg),
                  JSON.stringify(i)
                ).toEqual(nowMatch(i));
              }
            }
          }
        }
      }
    }
  });
});

describe('0.6.0: the battery only passes the sun of its own panels on', () => {
  const SUN = { ...READING, socketW: -204, batteryW: 4, pvDcW: 215, p1W: 10 };

  it('the page and lib/view have the same rule', () => {
    const page = openSettings().page;
    for (const socketW of [-800, -204, -51, -50, 0, 300, null]) {
      for (const cellsW of [-404, -51, -50, 0, 300, null]) {
        for (const pvDcW of [0, 23, 153, 154, 215, 900, null]) {
          expect(
            page.nowPassesSun(socketW, cellsW, pvDcW),
            JSON.stringify({ socketW, cellsW, pvDcW })
          ).toBe(passesSunOn({ socketW, cellsW, pvDcW }));
        }
      }
    }
  });

  it('"Nu": "geeft 204 W zon door aan het huis", not "levert"', () => {
    const c = card({ now: SUN });
    expect(head(c)).toBe('Je accu geeft 204 W zon door aan het huis');
    expect(read(c.querySelector('.td-cell strong')!.textContent)).toBe('37 %');
    // While power goes to the grid too.
    expect(head(card({ now: { ...SUN, p1W: -120 } }))).toBe(
      'Je accu geeft 204 W zon door, deels aan het net'
    );
  });

  it('0.6.7: the plan holds (or keeps the reserve): gelijk, not anders', () => {
    for (const soc of [37, 20]) {
      const c = card({
        last: { soc, soc0: soc },
        now: { ...SUN, socPct: soc },
      });
      expect(read(sign(c)!.textContent), String(soc)).toBe('gelijk');
      expect(read(c.textContent)).not.toContain('Waarom anders?');
    }
    const live = card({ mode: 'live', now: SUN });
    expect(lines(live)).toEqual(['De app stuurt: zoals gepland tot 15:45']);
    // The cells discharge: the battery does something else.
    const gives = card({ now: { ...SUN, batteryW: -210 } });
    expect(read(sign(gives)!.textContent)).toBe('anders');
    // Charging was planned: something else too.
    expect(
      read(sign(card({ last: { a0: 'G2400' }, now: SUN }))!.textContent)
    ).toBe('anders');
  });

  it('0.6.7: the tile Accu says "geeft zon door", not "levert"', () => {
    const tile = (now: object): string =>
      read(tiles({ now }).at(-1)!.textContent);
    expect(tile(SUN)).toBe('Accu204 Wgeeft zon door');
    expect(tile({ ...SUN, batteryW: -210 })).toBe('Accu204 Wlevert');
    expect(tile({ ...SUN, pvDcW: null })).toBe('Accu204 Wlevert');
  });

  it('0.6.7: the live bar and the day call that power the same: battery', () => {
    // 600 W from its own panels, 580 W on to the house, the cells still.
    const q = { pvAcW: 0, pvDcW: 600, p1W: 100, batteryW: -580, cellsW: 5 };
    const day = energyTotals([q, q, q, q]); // an hour of it
    const pct = (parts: ReadonlyArray<{ key: string; pct: number }>) =>
      parts.map(p => [p.key, p.pct]);
    const live = houseMix(energyFlows({ ...q, houseW: null }));
    expect(pct(live)).toEqual([
      ['battery', 85],
      ['grid', 15],
    ]);
    expect(pct(houseMix(day.flows))).toEqual(pct(live));
    const s = openSettings({ nowMs: NOW });
    expect(
      pct(s.page.mixShares(s.page.mixNowParts(0, q.batteryW, q.p1W, null)))
    ).toEqual(pct(live));
    // The sun itself is counted once, on its way into the battery.
    expect(day.flows).toContainEqual({ from: 'sunDc', to: 'battery', w: 600 });
    expect(day).toMatchObject({ sunDcKwh: 0.6, batteryOutKwh: 0.58 });
  });

  it('"levert" stays when the cells discharge or a reading is missing', () => {
    expect(head(card({ now: { ...SUN, batteryW: -210 } }))).toContain(
      'levert 204 W aan het huis'
    );
    expect(head(card({ now: { ...SUN, pvDcW: 30 } }))).toContain(
      'levert 204 W aan het huis'
    );
    const { pvDcW: _none, ...noPanels } = SUN;
    expect(head(card({ now: noPanels }))).toContain(
      'levert 204 W aan het huis'
    );
    // Without a socket reading the power is the cells': nothing to compare.
    expect(
      head(card({ now: { ...SUN, socketW: null, batteryW: -204 } }))
    ).toContain('levert 204 W aan het huis');
  });

  it('Inzicht, Accu has the same line', () => {
    const s = openSettings({ nowMs: NOW });
    const accu = s.page.batteryNowCard(s.homey, SUN) as FakeEl;
    expect(head(accu)).toBe(
      'Accu 37 % vol · geeft 204 W zon door aan het huis'
    );
    const cells = s.page.batteryNowCard(s.homey, {
      ...SUN,
      batteryW: -210,
    }) as FakeEl;
    expect(head(cells)).toBe('Accu 37 % vol · levert 204 W aan het huis');
  });

  it('English', () => {
    const en = JSON.parse(readFileSync('locales/en.json', 'utf8')) as {
      settings: { overview: Record<string, string> };
    };
    expect(en.settings.overview.does_passes).toBe(
      'passes {w} W of solar on to the house'
    );
    expect(en.settings.overview.does_passes_grid).toBe(
      'passes {w} W of solar on, partly to the grid'
    );
  });
});

describe('the new texts in both languages', () => {
  const nlTexts = JSON.parse(readFileSync('locales/nl.json', 'utf8')) as {
    settings: Record<string, Record<string, string>>;
  };
  const enTexts = JSON.parse(readFileSync('locales/en.json', 'utf8')) as {
    settings: Record<string, Record<string, string>>;
  };
  const keys: Array<[string, string]> = [
    ...[
      'does_label',
      'does_live_label',
      'does_gives',
      'does_gives_grid',
      'does_takes',
      'does_takes_grid',
      'does_takes_sun',
      'does_idle',
      'who_other',
      'would_label',
      'would_self',
      'would_charge',
      'would_hold',
      'would_res',
      'would_dis',
      'would_sell',
      'would_until',
      'would_then',
      'as_planned',
      'planned',
      'sign_same',
      'sign_diff',
      'sign_same_help',
      'sign_diff_help',
      'why_title',
      'why_line',
      'why_shadow',
      'why_live_wait',
      'why_live',
      'free_title',
      'free_cost',
      'free_value',
      'mix_now',
      'mix_sun',
      'mix_battery',
      'mix_grid',
    ].map(k => ['overview', k] as [string, string]),
    ...[
      'house_bar',
      'house_big',
      'sun_bar',
      'sun_big',
      'to_house',
      'to_battery',
      'to_grid',
    ].map(k => ['today', k] as [string, string]),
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
    const c = card({ __ });
    expect(lines(c)).toEqual([
      'The battery itself or another app steers',
      'App would: hold until 15:45, then supply the house',
    ]);
    expect(read(sign(c)!.textContent)).toBe('different');
    expect(head(c)).toBe('Your battery delivers 404 W to the house');
    const m = runs({ __ });
    expect(read(m.querySelector('.mix-title')!.textContent)).toBe(
      'The house runs on:'
    );
    expect(
      m.querySelectorAll('.mix-item').map(x => read(x.textContent))
    ).toEqual(['sun 15 % · 71 W', 'battery 83 % · 404 W', 'grid 2 % · 10 W']);
  });
});
