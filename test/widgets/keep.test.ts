import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { EXAMPLE_AT, widgetExamples } from '../../lib/widgets/examples';
import { WIDGET_KINDS } from '../../lib/widgets/view';
import { FakeNode, pageHtml, pageScript, runPage } from './page-runner';

/** 0.4.29: no line of a widget ends with a loose "€" or unit. */

const source = (html: string): string =>
  /\n {6}function keep\(text\) \{[\s\S]*?\n {6}\}\n/.exec(html)?.[0] ?? '';
const keep = vm.runInNewContext(
  `var NBSP = String.fromCharCode(160);${source(pageHtml('cost'))}keep`
) as (text: unknown) => string;
const shown = (s: string): string => s.replace(/\u00a0/g, '_');

/** Text that the browser wraps (not the drawing, which never wraps). */
function wrapping(node: FakeNode): string[] {
  if (node.tag === 'svg') return [];
  return node.children.flatMap(c =>
    typeof c === 'string' ? [c] : wrapping(c)
  );
}

describe('units in the widgets', () => {
  it('the same rule in all nine pages', () => {
    const rule = source(pageHtml('cost'));
    expect(rule).toContain('NBSP');
    for (const kind of WIDGET_KINDS) {
      expect(source(pageHtml(kind))).toBe(rule);
      expect(pageScript(pageHtml(kind))).toContain(
        'n.textContent = keep(text)'
      );
    }
  });

  it('keeps a number with its unit, and nothing else', () => {
    const cases: Array<[string, string]> = [
      ['laden (2 400 W) tot 05:00', 'laden (2_400_W) tot 05:00'],
      ['per jaar ± € 1 448 erbij', 'per jaar ±_€_1_448 erbij'],
      ['€ 0,312 · 45 % · 0,42 kWh', '€_0,312 · 45_% · 0,42_kWh'],
      ['gem. 0.31 €/kWh', 'gem. 0.31_€/kWh'],
      ['plek 71 van 96 (1 = goedkoopst)', 'plek 71 van 96 (1 = goedkoopst)'],
      ['2 Watersensoren en 3 Apparaten', '2 Watersensoren en 3 Apparaten'],
      ['€ –', '€ –'],
    ];
    for (const [from, to] of cases) {
      expect(shown(keep(from))).toBe(to);
    }
    expect(keep(7)).toBe('7');
  });

  it('no loose € or unit in what the widgets draw', async () => {
    let units = 0;
    for (const lang of ['nl', 'en'] as const) {
      for (const x of widgetExamples(lang)) {
        const run = await runPage(
          pageHtml(x.kind),
          {
            __: key => (key as Record<string, string>)[lang],
            api: () => Promise.resolve(JSON.parse(JSON.stringify(x.data))),
            getSettings: () => x.settings,
          },
          { nowMs: EXAMPLE_AT }
        );
        for (const t of wrapping(run.root)) {
          expect(t).not.toMatch(/\d (?:%|k?Wh?|°C|A|min|uur|€)(?!\w)/);
          expect(t).not.toMatch(/[€±≈] [€\d]/);
          if (/\u00a0/.test(t)) units++;
        }
      }
    }
    expect(units).toBeGreaterThan(20);
  });
});
