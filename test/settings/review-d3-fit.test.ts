import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { weatherKind } from '../../lib/view/symbols';
import { openSettings } from './page-runner';

/**
 * 0.5.0 (review, measured in the fake Homey at 430, 375 and 360 px,
 * nl and en, every weather code): the row "Vandaag" on Overzicht has three
 * cells; next to its symbol a word such as "gemiddeld" (375 px),
 * "overwegend helder" (430 px) or "thunderstorm" (en, the page then
 * scrolled sideways) ran out of its cell. Now such a word goes on below the
 * symbol, and a single word wider than the cell breaks as a last resort.
 * In the help card Symbolen the action labels ("Noodstroomreserve",
 * "Charge from the grid") ran out of their column at 360 px: they now stand
 * side by side as far as they fit. Layout cannot be measured here, so this
 * test holds the rules that the measurement needed.
 *
 * Two meanings the help card left out: on tab Accu and in the widget
 * Energie nu the action drawing shows what the battery measures, so the
 * flash (on tab Plan "Laden uit het net") is any charging, also from the
 * sun; and at night a partly cloudy hour gets the moon too, not only a
 * clear one.
 */

const html = readFileSync('settings/index.html', 'utf8');
const css = html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'));

/** Every declaration of a selector in the CSS of the page (all its rules). */
function rule(selector: string): string {
  const out: string[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    const sels = m[1]!
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(',')
      .map(s => s.trim());
    if (sels.includes(selector)) out.push(m[2]!);
  }
  return out.join(';').replace(/\s+/g, ' ');
}

describe('the row "Vandaag": a word never runs out of its cell', () => {
  it('the word may go below its symbol and break as a last resort', () => {
    expect(rule('.ds-main')).toMatch(/display: flex/);
    expect(rule('.ds-main')).toMatch(/flex-wrap: wrap/);
    expect(rule('.ds-main .ds-word')).toMatch(/min-width: 0/);
    expect(rule('.ds-main .ds-word')).toMatch(/overflow-wrap: anywhere/);
  });
});

describe('the help card Symbolen: the action labels fit at 360 px', () => {
  it('the labels flow side by side; the other symbols keep two columns', () => {
    const s = openSettings();
    s.api['GET /widgets/examples/light'] = () => ({ theme: 'light', list: [] });
    s.page.showTab(s.homey, 'help');
    const card = s.byId('help-symbols');
    const grids = card.querySelectorAll('.ds-help-grid');
    expect(grids).toHaveLength(4);
    const acts = card.querySelectorAll('.ds-help-acts');
    expect(acts).toHaveLength(1);
    expect(acts[0]).toBe(grids[3]);
    // 0.5.0: six labels, with the sale to the grid; P20: and "Leeg"; 0.6.9: "Vol".
    expect(acts[0]!.querySelectorAll('.act')).toHaveLength(8);
    expect(rule('.ds-help-grid.ds-help-acts')).toMatch(/display: flex/);
    expect(rule('.ds-help-grid.ds-help-acts')).toMatch(/flex-wrap: wrap/);
    // The two-column grid of the drawings stays as it was.
    expect(rule('.ds-help-grid')).toMatch(
      /grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/
    );
  });
});

describe('the help card Symbolen says what a drawing means everywhere', () => {
  const sym = (lang: string): Record<string, string> =>
    (
      JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
        settings: { symbols: Record<string, string> };
      }
    ).settings.symbols;

  it('the flash bij Inzicht, Accu and in Energie nu: charging from sun or grid', () => {
    expect(sym('nl').help_1).toContain(
      'Bij Inzicht, Accu en in de widget Energie nu'
    );
    expect(sym('nl').help_1).toContain('uit de zon of uit het net');
    expect(sym('en').help_1).toContain(
      'Under Insight, Battery and in the widget Energy now'
    );
    expect(sym('en').help_1).toContain('from the sun or the grid');
  });

  it('the moon: a clear or partly cloudy night, as the app chooses it', () => {
    expect(weatherKind(0, true)).toBe('night');
    expect(weatherKind(2, true)).toBe('night');
    expect(weatherKind(3, true)).toBe('cloudy');
    expect(sym('nl').help_3).toContain('helder of half bewolkt de maan');
    expect(sym('en').help_3).toContain('clear or partly cloudy shows the moon');
    expect(sym('nl').help_3).not.toContain('de maan is een heldere nacht');
  });
});
