import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FakeEl, nl, openSettings } from './page-runner';

/**
 * 0.7.0, round 2 of the review: the ways a day is compared (measured, the
 * app, self-consumption alone, no battery). In the dark theme measured and
 * self-consumption were almost the same light green (contrast 1.2). Each has
 * one look now, in every chart, bar and picture, that also holds for who
 * sees no difference between red and green.
 */

const html = readFileSync(
  path.join(__dirname, '../../settings/index.html'),
  'utf8'
);
/** The colour of a way: [light, dark], from the styles of the page. */
const colours = (way: string): string[] => {
  const list = [
    ...html.matchAll(
      new RegExp(`\\.way-${way},\\s*\\.cost-${way}\\s*\\{([^}]*)\\}`, 'g')
    ),
  ].map(m => {
    const fill = /fill:\s*(#[0-9a-f]{6})/.exec(m[1]!)![1]!;
    // The same in a chart (fill) and in a bar of the page (background).
    expect(m[1]).toContain(`background: ${fill}`);
    return fill;
  });
  // Without a rule of its own the dark theme has the same.
  return list.length === 1 ? [list[0]!, list[0]!] : list;
};

type Rgb = [number, number, number];
const linear = (hex: string): Rgb =>
  [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
const lab = ([r, g, b]: Rgb): Rgb => {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};
/** Machado, Oliveira & Fernandes (2009): without red, without green cones. */
const BLIND: Record<string, Rgb[]> = {
  protan: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deutan: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
};
/** How far two colours are apart (OKLab x 100), as seen by `eye`. */
function apart(a: string, b: string, eye?: string): number {
  const see = (hex: string): Rgb => {
    const c = linear(hex);
    if (!eye) return lab(c);
    return lab(
      BLIND[eye]!.map(row =>
        Math.min(
          1,
          Math.max(
            0,
            row.reduce((s, x, i) => s + x * c[i]!, 0)
          )
        )
      ) as Rgb
    );
  };
  const [x, y] = [see(a), see(b)];
  return 100 * Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

describe('every way has a look of its own, light and dark', () => {
  const WAYS = ['me', 'app', 'none', 'avg'];

  it('the colours are far apart, also without red or green', () => {
    // What it was: measured and self-consumption in the dark theme.
    expect(apart('#9fe3c1', '#8fd0ac')).toBeLessThan(6);
    for (const theme of [0, 1]) {
      WAYS.forEach((a, i) =>
        WAYS.slice(i + 1).forEach(b => {
          const [x, y] = [colours(a)[theme]!, colours(b)[theme]!];
          expect(apart(x, y), `${a} ${b} ${theme}`).toBeGreaterThan(15);
          for (const eye of ['protan', 'deutan'])
            expect(apart(x, y, eye), `${a} ${b} ${eye}`).toBeGreaterThan(8);
        })
      );
    }
  });

  it('self-consumption alone has stripes: no colour is needed for it', () => {
    const rules = [
      ...html.matchAll(/\.ov-sw\.way-self,\s*\.cost-self\s*\{([^}]*)\}/g),
    ];
    expect(rules).toHaveLength(2); // light and dark
    for (const r of rules) expect(r[1]).toContain('repeating-linear-gradient');
  });
});

describe('the same look for the same thing', () => {
  const day = (date: string) => ({
    date,
    quarters: 96,
    planned: 96,
    prices: 'x',
    houseKwh: 10,
    meanPrice: 0.3,
    measured: { net: 3.4 },
    actual: { net: 3.4 },
    app: { net: 3.1 },
    self: { net: 3.3 },
    none: { cost: 3 },
  });
  const chart = (view: 'eur' | 'kwh') => {
    const s = openSettings();
    s.page.costView = view;
    s.page.renderCosts(s.homey, {
      report: { evaluation: [day('2026-12-14')], steerOf: {}, periods: [] },
    });
    const box = s.byId('costs').querySelector('.chart')!;
    const ways = (list: FakeEl[]): string[] =>
      list.map(
        x => /way-(\w+)/.exec(x.getAttribute('class') ?? x.className)![1]!
      );
    return {
      bars: ways(
        box
          .querySelectorAll('rect')
          .filter(r => /^way-\w+$/.test(r.getAttribute('class') ?? ''))
          .filter(r => !/way-(stripe|between)/.test(r.getAttribute('class')!))
      ),
      legend: ways(box.querySelectorAll('.ov-sw')),
      stripes: box.querySelectorAll('pattern').map(p => p.getAttribute('id')),
      selfFill: box
        .querySelectorAll('rect')
        .find(r => r.getAttribute('class') === 'way-self')
        ?.getAttribute('fill'),
    };
  };

  it('the charts: bars and legend, in euros and per kWh', () => {
    const eur = chart('eur');
    expect(eur.bars).toEqual(['me', 'app', 'self', 'none']);
    expect(eur.legend).toEqual(eur.bars);
    expect(eur.stripes).toHaveLength(1);
    expect(eur.selfFill).toBe(`url(#${eur.stripes[0]})`);
    const kwh = chart('kwh');
    expect(kwh.bars).toEqual(['avg', 'none', 'app', 'me']);
    expect(kwh.legend.slice(0, 4)).toEqual(kwh.bars);
  });

  it('the bars of tab Vandaag and the picture in Hulp', () => {
    const s = openSettings();
    const box = s.page.costBars(
      s.homey,
      { avg: 0.3, none: 0.3, self: 0.3, app: 0.3, measured: 0.3 },
      nl('settings.eval.measured')
    ) as FakeEl;
    const order = ['avg', 'none', 'self', 'app', 'me'];
    expect(
      box.querySelectorAll('.cost-fill').map(x => x.className.split(' ')[1])
    ).toEqual(order.map(w => `cost-${w}`));
    const svg = s.page.HELP_PICTURES.cost(s.homey) as FakeEl;
    expect(
      svg
        .querySelectorAll('rect')
        .map(r => r.getAttribute('class')!)
        .filter(c => !/stripe|between/.test(c))
    ).toEqual(order.map(w => `way-${w}`));
  });
});
