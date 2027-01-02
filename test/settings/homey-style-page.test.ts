import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openSettings, type FakeEl } from './page-runner';

/**
 * 0.6.3 (seen on a real Homey, 22-12): Homey puts its own stylesheet in the
 * settings page, after ours. Its rules for a bare button, label, checkbox
 * and text field win from a class of ours: grey blocks, labels of 10 px. It
 * leaves alone what has the class `hy-nostyle`: here every one has it, in
 * the page itself and as the script makes them (`el`).
 */
const html = readFileSync('settings/index.html', 'utf8');
const TAGS = [
  'button',
  'input',
  'select',
  'textarea',
  'label',
  'fieldset',
  'hr',
];
const script = html.slice(html.indexOf('<script', html.indexOf('<body')));

describe('no button, label or field gets the style of Homey', () => {
  it('in the page itself', () => {
    const body = html
      .slice(html.indexOf('<body'), html.indexOf('<script', 5000))
      .replace(/<!--[\s\S]*?-->/g, '');
    const tags = [
      ...body.matchAll(new RegExp(`<(${TAGS.join('|')})\\b[^>]*>`, 'g')),
    ].map(m => m[0]);
    expect(tags.length).toBeGreaterThan(70);
    expect(
      tags.filter(t => !/class="[^"]*\bhy-nostyle\b[^"]*"/.test(t))
    ).toEqual([]);
  });

  it('nor one the script makes', () => {
    const el = openSettings().page.el as (...a: unknown[]) => FakeEl;
    for (const tag of TAGS) {
      expect(el(tag).className).toBe('hy-nostyle');
      expect(el(tag, 'x', 'btn small').className).toBe('btn small hy-nostyle');
    }
    for (const tag of ['div', 'p', 'a', 'summary', 'td']) {
      expect(el(tag).className).toBe('');
      expect(el(tag, 'x', 'muted').className).toBe('muted');
    }
  });

  it('el is the only way the page makes one', () => {
    const made = [...script.matchAll(/createElement\(\s*([^)]*?)\s*\)/g)].map(
      m => m[1]!
    );
    // `tag` is el itself, `node[0]` the report (its own list of tags); the
    // canvas is never on the page: it only measures words (tdWide).
    expect([...new Set(made)].sort()).toEqual([
      "'canvas'",
      "'div'",
      "'span'",
      "'style'",
      'node[0]',
      'tag',
    ]);
    expect(script).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write/);
    const report = readFileSync('settings/report.js', 'utf8');
    expect(report).not.toMatch(/\['(button|input|select|textarea|label)'/);
  });

  it('and nothing takes the class away again', () => {
    const lines = script.split('\n');
    const lost: string[] = [];
    const make = new RegExp(`\\b(\\w+) = el\\(\\s*'(${TAGS.join('|')})'`);
    lines.forEach((line, n) => {
      const v = make.exec(line)?.[1];
      if (!v) return;
      const set = new RegExp(`\\b${v}\\.className\\s*=[^=]`);
      const made = new RegExp(`\\b${v} = el\\(`);
      for (let k = n + 1; k < Math.min(lines.length, n + 60); k++) {
        if (made.test(lines[k]!)) break;
        if (set.test(lines[k]!)) lost.push(lines[k]!.trim());
      }
    });
    expect(lost).toEqual([]);
    expect(script).not.toMatch(/removeAttribute\(\s*'class'\s*\)/);
  });

  // Review 0.6.3: with the class alone a button without a look of ours is the
  // grey block of the browser: the four jumps on tab Apparaten were.
  it('every button has a border, a background and a height of our own', () => {
    const s = openSettings({ nested: true });
    const body = (s.page.document as { body: FakeEl }).body;
    for (const tab of ['settings', 'schedule', 'appliances', 'notify'])
      s.page.showTab(s.homey, tab);
    const buttons = body.querySelectorAll('button');
    expect(buttons.length).toBeGreaterThan(40);
    const css = html
      .slice(html.indexOf('<style>') + 7, html.indexOf('</style>'))
      .replace(/\/\*[\s\S]*?\*\//g, '');
    // The rules outside @media (those hold in light and dark, on any width).
    let depth = 0;
    let head = '';
    let start = 0;
    const border = new Set<FakeEl>();
    const back = new Set<FakeEl>();
    const heights: string[] = [];
    for (let i = 0; i < css.length; i++) {
      if (css[i] === '{' && depth++ === 0) {
        head = css.slice(start, i).trim();
        start = i + 1;
      }
      if (css[i] !== '}' || --depth > 0) continue;
      const rule = css.slice(start, i);
      start = i + 1;
      if (head.startsWith('@')) continue;
      for (const selector of head.split(',')) {
        if (/[>:+~*]/.test(selector)) continue;
        const hit = body
          .querySelectorAll(selector.trim())
          .filter(x => x.tag === 'button');
        if (hit.length === 0) continue;
        if (/(^|[\s;])border:/.test(rule)) hit.forEach(b => border.add(b));
        if (/(^|[\s;])background(-color)?:/.test(rule))
          hit.forEach(b => back.add(b));
        const h = /(?:^|[\s;])(?:min-|max-)?height:\s*([^;]+);/.exec(rule);
        if (h) heights.push(`${selector.trim()} ${h[1]}`);
      }
    }
    const name = (b: FakeEl): string =>
      `#${b.id} .${b.className} in .${b.parent?.className}`;
    expect(buttons.filter(b => !border.has(b)).map(name)).toEqual([]);
    expect(buttons.filter(b => !back.has(b)).map(name)).toEqual([]);
    // A thumb needs 24 px at the least (WCAG 2.5.8); nothing makes one lower.
    // 0.7.0: on the sheets every button is 44 px (one-style-page.test.ts).
    expect(heights).toEqual([
      'button 32px',
      // 0.6.10: the choice of the tone, higher than the rest.
      // 0.7.0: the five tabs and what goes with them, all for a thumb.
      '.tabs button 48px',
      '.sh-top button 44px',
      '.sh-pick 44px',
      '.sh-back 44px',
      '.sh-line 58px',
      '#setSteps button 44px', // to "Begin hier", for a new user
      '#lvPick button 44px',
      '#themePick button 44px',
      '#weekDays button 44px',
      '#helpSystem 44px',
      '.sh-more .btn 44px',
      // The way back to the results of the search on Hulp.
      '.fi-back 46px',
      '#ntTone button 44px !important',
      // The jumps on a sheet and the refresh: links as high as a thumb.
      'button.in-link 44px',
      '.ux3-back 44px',
    ]);
  });

  it('the text of the page wins from the bare rules of Homey too', () => {
    const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
    // One tag more than Homey's own rule (p, h3, p strong).
    expect(css).toMatch(
      /body p,\s+body ul,\s+body ol \{\s+margin: 1em 0;\s+font-size: inherit;/
    );
    expect(css).toMatch(/body h3 \{\s+font-size: 1em;\s+font-weight: 700;/);
    expect(css).toMatch(/body p strong \{\s+font-weight: 700;/);
  });
});
