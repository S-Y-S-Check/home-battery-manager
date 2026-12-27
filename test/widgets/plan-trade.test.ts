import { describe, expect, it } from 'vitest';
import { EXAMPLE_AT, widgetExamples } from '../../lib/widgets/examples';
import type { PlanWidget } from '../../lib/widgets/view';
import type { FakeNode } from './page-runner';
import { pageHtml, runPage } from './page-runner';

/**
 * 0.5.4: the widget Energieplan says under its title when the plan
 * charges, when the house uses it and what a kWh brings (planWidget
 * tradeText), the same as the note on the chart of tab Plan.
 */

const plan = widgetExamples('nl').find(x => x.kind === 'plan')!;

async function draw(data: unknown) {
  return runPage(
    pageHtml('plan'),
    {
      api: () => Promise.resolve(JSON.parse(JSON.stringify(data))),
      getSettings: () => plan.settings,
    },
    { nowMs: EXAMPLE_AT }
  );
}

const all = (n: FakeNode): FakeNode[] =>
  n.children.flatMap(c => (typeof c === 'string' ? [] : [c, ...all(c)]));

describe('Energieplan: the sentence about the charge', () => {
  it('under the title, before the chart', async () => {
    const text = 'Laadt za 06:00 (goedkoopst), levert 17:00: ± 4 ct per kWh.';
    const run = await draw({ ...(plan.data as object), tradeText: text });
    const nodes = all(run.root);
    const line = nodes.find(x => x.className === 'sub trade');
    expect(line).toBeDefined();
    expect(line!.textContent.replace(/\u00a0/g, ' ')).toBe(text);
    // Above the chart: it comes before the svg.
    const svg = nodes.findIndex(x => x.tag === 'svg' && !x.className);
    expect(nodes.indexOf(line!)).toBeLessThan(svg);
  });

  it('0.6.9: guessed prices are paler, with a line that says so', async () => {
    const from = EXAMPLE_AT + 3 * 3_600_000;
    const pale = (run: { root: FakeNode }) =>
      all(run.root).filter(x => String(x.attrs.opacity) === '0.38').length;
    // 0.7.0: each quarter says it itself (lib/widgets/view.ts).
    const data = plan.data as PlanWidget;
    const g = await draw({
      ...data,
      days: data.days.map(d => ({
        ...d,
        cells: d.cells.map((c, i) =>
          d.start + i * 900_000 >= from ? [...c.slice(0, 5), 1] : c
        ),
      })),
    });
    expect(pale(g)).toBeGreaterThan(20);
    expect(g.root.textContent).toContain('Fletse balken: geschatte prijzen');
    const real = await draw(plan.data);
    expect(pale(real)).toBe(0);
    expect(real.root.textContent).not.toContain('geschat');
  });

  it('nothing without it (an older app, or no charge in the plan)', async () => {
    for (const tradeText of [undefined, null, '']) {
      const run = await draw({ ...(plan.data as object), tradeText });
      expect(all(run.root).some(x => x.className === 'sub trade')).toBe(false);
    }
  });
});
