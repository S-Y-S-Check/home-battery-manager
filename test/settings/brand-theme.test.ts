import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 0.5.7: the theme of the HBM logo (owner, 19-12-2026). Navy is the base,
 * orange the highlight, the green of the bolt's edge a thin trim. This test
 * computes the contrast (WCAG 2.1) of every text and fill of the theme in
 * the light and the dark theme, and guards that the colours with a meaning
 * (prices, what the battery does) were not swept along.
 */

const page = fs.readFileSync(
  path.join(process.cwd(), 'settings/index.html'),
  'utf8'
);
const css = page.slice(0, page.indexOf('</style>'));
const darkAt = css.indexOf('color-scheme: dark');

const pick = (text: string, name: string): string => {
  const m = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`).exec(text);
  if (!m) throw new Error(`${name} not found`);
  return m[1]!.toLowerCase();
};
const VARS = [
  '--accent',
  '--on-accent',
  '--brand-fill',
  '--brand-fill-edge',
  '--brand-hi',
  '--brand-trim',
] as const;
type Theme = Record<(typeof VARS)[number], string>;
const theme = (text: string): Theme =>
  Object.fromEntries(VARS.map(v => [v, pick(text, v)])) as Theme;
const light = theme(css.slice(0, darkAt));
const dark = theme(css.slice(darkAt));
const DARK_PAGE = /html,\s*body\s*\{\s*background:\s*(#[0-9a-f]{6})/.exec(
  css.slice(darkAt)
)![1]!;

const lum = (hex: string): number => {
  const [r, g, b] = [1, 3, 5]
    .map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string): number => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
/** Hue in degrees. */
const hue = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const max = Math.max(r!, g!, b!);
  const d = max - Math.min(r!, g!, b!);
  if (d === 0) return 0;
  const h =
    max === r
      ? ((g! - b!) / d) % 6
      : max === g
        ? (b! - r!) / d + 2
        : (r! - g!) / d + 4;
  return (h * 60 + 360) % 360;
};

describe('theme of the logo: navy, orange, a thin green', () => {
  it.each([
    ['light', light],
    ['dark', dark],
  ] as const)('%s: blue base, orange highlight, green trim', (_n, t) => {
    expect(hue(t['--accent'])).toBeGreaterThan(205);
    expect(hue(t['--accent'])).toBeLessThan(235);
    expect(hue(t['--brand-fill'])).toBeGreaterThan(205);
    expect(hue(t['--brand-fill'])).toBeLessThan(235);
    expect(hue(t['--brand-hi'])).toBeGreaterThan(20);
    expect(hue(t['--brand-hi'])).toBeLessThan(40);
    expect(hue(t['--brand-trim'])).toBeGreaterThan(90);
    expect(hue(t['--brand-trim'])).toBeLessThan(120);
  });

  it('light: text and filled buttons reach AA (4.5 : 1)', () => {
    // headings, links and outlined buttons on the white page
    expect(contrast(light['--accent'], '#ffffff')).toBeGreaterThanOrEqual(4.5);
    // Save buttons and a chosen chip: text on the accent
    expect(
      contrast(light['--on-accent'], light['--accent'])
    ).toBeGreaterThanOrEqual(4.5);
    // the tab that is open: white on the fill
    expect(contrast('#ffffff', light['--brand-fill'])).toBeGreaterThanOrEqual(
      4.5
    );
  });

  it('dark: text and filled buttons reach AA (4.5 : 1)', () => {
    expect(contrast(dark['--accent'], DARK_PAGE)).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(dark['--on-accent'], dark['--accent'])
    ).toBeGreaterThanOrEqual(4.5);
    expect(contrast('#ffffff', dark['--brand-fill'])).toBeGreaterThanOrEqual(
      4.5
    );
    // the page text on the navy-black page
    expect(contrast('#e6e8eb', DARK_PAGE)).toBeGreaterThanOrEqual(7);
    // the edge that sets the open tab apart from the page (3 : 1 for a part
    // of a control)
    expect(
      contrast(dark['--brand-fill-edge'], DARK_PAGE)
    ).toBeGreaterThanOrEqual(3);
  });

  it('no button or tab is still filled with the old green', () => {
    expect(css).not.toMatch(/background:\s*#1e6e50\s*!important/i);
    expect(css).not.toMatch(/--accent:\s*#(1e6e50|4cc38a)/i);
  });

  it('text on a fill of the accent uses --on-accent, in both themes', () => {
    const rule = /#locSave\s*\{([^}]*)\}/g;
    const bodies = [...css.matchAll(rule)].map(m => m[1]!);
    expect(bodies.length).toBe(2);
    for (const b of bodies) expect(b).toContain('var(--on-accent)');
    // 0.5.8: Opslaan in the save bar is in both lists (it was outlined only,
    // in light and in dark), before #locSave so the rule above still finds
    // the lists by their last id.
    expect([...css.matchAll(/#ux3BarSave,\s*#locSave\s*\{/g)].length).toBe(2);
    const darkAt = css.indexOf('@media (prefers-color-scheme: dark)');
    const first = css.indexOf('#ux3BarSave,');
    expect(first).toBeGreaterThan(-1);
    expect(first).toBeLessThan(darkAt);
    expect(css.lastIndexOf('#ux3BarSave,')).toBeGreaterThan(darkAt);
    expect(bodies[0]).toContain('background: var(--accent)');
  });

  it('the colours with a meaning stayed: prices, battery actions, good and bad', () => {
    // the five price colours of the ruler and the coin
    expect(page).toContain(
      "var PQ_FILL = ['#17663e', '#38a169', '#8c96a5', '#e07b00', '#c62828'];"
    );
    // self-consumption stays green; 0.7.0: what was measured is blue, as in
    // the report (insight-ways.test.ts)
    expect(css).toMatch(/\.act-self\s*\{[^}]*#2e9b5f/);
    expect(css).toMatch(/\.cost-me\s*\{[^}]*background:\s*#2370cd/);
  });

  it('the nine widgets keep their meaning colours and have no theme colour of their own', () => {
    const dir = path.join(process.cwd(), 'widgets');
    const ids = fs.readdirSync(dir);
    expect(ids.length).toBe(9);
    for (const id of ids) {
      const html = fs.readFileSync(
        path.join(dir, id, 'public/index.html'),
        'utf8'
      );
      expect(html, id).toMatch(/#2e9b5f/i);
      expect(html, id).not.toMatch(/--accent/);
    }
  });
});

describe('app icon: a house with HBM', () => {
  const svg = fs.readFileSync(
    path.join(process.cwd(), 'assets/icon.svg'),
    'utf8'
  );
  const drawing = svg.replace(/<!--[\s\S]*?-->/g, '');

  it('is one colour: no fill colour, stroke, gradient, picture, text or mask', () => {
    expect(drawing).toMatch(/viewBox="0 0 960 960"/);
    expect(drawing).not.toMatch(
      /fill="|stroke|Gradient|<image|<text|<mask|<clipPath|<filter|style=|opacity/
    );
  });

  // 0.5.9: the owner's own drawing (20-12): the outline of a house with the
  // letters HBM inside, a battery in the B and a bolt in the M; put in the
  // repo by tools/gen-app-icon.cjs of the private folder.
  it('is a house outline with three letters inside, centred on the canvas', () => {
    const paths = [...drawing.matchAll(/<path[\s\S]*?\/>/g)].map(m => m[0]);
    // the house, H, B and M
    expect(paths.length).toBe(4);
    const box = (p: string) => {
      const d = / d="([^"]+)"/.exec(p)![1]!;
      const nums = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
      return { min: Math.min(...nums), max: Math.max(...nums), d };
    };
    const house = box(paths[0]!);
    // an outline: an outer and an inner contour, even-odd
    expect(paths[0]).toContain('fill-rule="evenodd"');
    expect((house.d.match(/M/g) ?? []).length).toBe(2);
    // 0.5.10: Homey shows the icon small in a round tile, so the house
    // fills the canvas from side to side (owner, 20-12), and stays inside it.
    expect(house.min).toBeGreaterThanOrEqual(0);
    expect(house.min).toBeLessThanOrEqual(24);
    expect(house.max).toBeGreaterThanOrEqual(936);
    expect(house.max).toBeLessThanOrEqual(960);
    for (const letter of paths.slice(1)) {
      const b = box(letter);
      expect(b.min).toBeGreaterThan(house.min);
      expect(b.max).toBeLessThan(house.max);
    }
  });
});
