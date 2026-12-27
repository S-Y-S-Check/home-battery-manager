import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * P20 (F1): the drawing of a day shows the use the plan counts with (dsUseAt:
 * the usual working day or weekend day per hour, the away level first) as a
 * dashed line in the lane of the sun, on one scale with the sun. Over the
 * whole day, as a reference. Without a profile no line, and the fold "Hoe lees
 * ik dit?" says why. 0.7.2: in the drawing of tab Vandaag, in both levels.
 */

const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');

/** A page whose clock stands at 11:30 today, the "now" of the example. */
function dayPage(): SettingsPage {
  const d = new Date();
  d.setHours(11, 30, 0, 0);
  return openSettings({ nowMs: d.getTime() });
}
const PROFILE = {
  // 300 W at night, 1500 W at 18–19 (above the example's sun of 700 W).
  werkdag: Array.from({ length: 24 }, (_, h) => (h === 18 ? 1500 : 300)),
  weekend: Array.from({ length: 24 }, (_, h) => (h === 18 ? 1500 : 300)),
};
/** The example day of the help, as tab Vandaag draws it. */
function drawn(profile?: unknown): FakeEl {
  const s = dayPage();
  const { r } = s.page.sampleDay();
  if (profile) r.status.profile = profile;
  const box = s.page.document.createElement('div') as FakeEl;
  s.page.tdShape(s.homey, r, box, 343);
  return box;
}
const of = (box: FakeEl, cls: string): FakeEl[] =>
  box.all().filter(x => x.getAttribute('class') === cls);
const points = (x: FakeEl): Array<[number, number]> =>
  x
    .getAttribute('d')!
    .replace(/Z$/, '')
    .split(/[ML]/)
    .filter(Boolean)
    .map(p => p.split(' ').map(Number) as [number, number]);

describe('the expected use in the drawing of the day', () => {
  it('with a profile: a dashed line over the whole day, in the lane', () => {
    const box = drawn(PROFILE);
    const [line, ...more] = of(box, 'td-use');
    expect(more).toHaveLength(0);
    const css = readFileSync('settings/index.html', 'utf8');
    expect(css).toMatch(/\.td-use \{[^}]*stroke-dasharray/);
    // A point per hour, from the first to the last: before "now" too.
    const pts = points(line!);
    expect(pts).toHaveLength(24);
    // One scale with the sun: the highest use (1500 W) is the top of the lane,
    // 300 W a fifth of it, the sun (700 W) stays below the half.
    const foot = Number(of(box, 'td-zero').at(-1)!.getAttribute('y1'));
    const high = Math.max(...pts.map(p => foot - p[1]));
    expect(Math.min(...pts.map(p => foot - p[1]))).toBeCloseTo(high / 5, 1);
    const sun = [...of(box, 'td-sol-was'), ...of(box, 'td-sol-will')];
    expect(sun).toHaveLength(2);
    for (const [, y] of sun.flatMap(points))
      expect(foot - y).toBeLessThanOrEqual(high * (701 / 1500));
  });

  it('it is in the legend, and explained in "Hoe lees ik dit?"', () => {
    const box = drawn(PROFILE);
    expect(read(box.querySelector('.td-legend')!.textContent)).toContain(
      nl('settings.day.lg_use').replace('{w}', '1,5 kW')
    );
    const fold = box.querySelector('details')!;
    expect(fold.open).toBe(false);
    expect(read(fold.textContent)).toContain(
      read(nl('settings.day.how_use_sun'))
    );
    expect(read(fold.textContent)).not.toContain(
      read(nl('settings.overview.chart_no_use'))
    );
  });

  it('a tap names the expected use of that quarter', () => {
    const box = drawn(PROFILE);
    const svg = box.querySelector('svg')!;
    const frame = of(box, 'td-frame')[0]!;
    (svg as unknown as Record<string, unknown>).getBoundingClientRect = () => ({
      left: 0,
      width: 343,
    });
    // 18:00 = quarter 72.
    const x =
      Number(frame.getAttribute('x')) +
      (72.5 * Number(frame.getAttribute('width'))) / 96;
    for (const f of svg.listeners.click ?? []) f({ clientX: x } as never);
    expect(read(box.querySelector('.td-say')!.textContent)).toContain(
      'Verwacht verbruik 1,5 kW.'
    );
  });

  it('without a profile: no line, and the fold says why', () => {
    const box = drawn();
    expect(of(box, 'td-use')).toHaveLength(0);
    expect(box.querySelector('.td-legend')!.textContent).not.toContain(
      'verbruik'
    );
    expect(read(box.querySelector('details')!.textContent)).toContain(
      read(nl('settings.overview.chart_no_use'))
    );
  });

  it('has its texts in both languages', () => {
    const en = JSON.parse(
      readFileSync(path.join(__dirname, '../../locales/en.json'), 'utf8')
    ).settings;
    for (const [part, k] of [
      ['day', 'how_use'],
      ['day', 'how_use_sun'],
      ['day', 'lg_use'],
      ['overview', 'chart_no_use'],
    ] as const) {
      expect(nl(`settings.${part}.${k}`)).not.toBe('');
      expect(typeof en[part][k]).toBe('string');
      expect(en[part][k]).not.toBe(nl(`settings.${part}.${k}`));
    }
  });
});
