import { describe, expect, it } from 'vitest';
import { EXAMPLE_AT, widgetExamples } from '../../lib/widgets/examples';
import type { PricesWidget, WidgetLang } from '../../lib/widgets/view';
import { FakeNode, pageHtml, runPage, textsOf } from './page-runner';

/**
 * 0.5.4: the widget Stroomprijs draws every quarter in the colour of its
 * step within the day, the colours of the coin (CSS variables, lighter
 * with Homey's dark theme); a flat day stays grey. One line under the
 * chart says what the colours mean ("binnen de dag").
 */

const example = (lang: WidgetLang = 'nl') =>
  widgetExamples(lang).find(x => x.kind === 'prices')!;

async function draw(data: unknown, lang: WidgetLang = 'nl'): Promise<FakeNode> {
  const run = await runPage(
    pageHtml('prices'),
    {
      api: () => Promise.resolve(JSON.parse(JSON.stringify(data))),
      getSettings: () => ({ day: 'both' }),
    },
    { nowMs: EXAMPLE_AT, phoneLanguage: lang }
  );
  return run.root;
}
const rects = (n: FakeNode): FakeNode[] => {
  const out: FakeNode[] = [];
  const walk = (x: FakeNode): void => {
    if (x.tag === 'rect') out.push(x);
    for (const c of x.children) if (c instanceof FakeNode) walk(c);
  };
  walk(n);
  return out;
};

describe('Stroomprijs: the bars in the five colours of the coin', () => {
  const data = example().data as PricesWidget;

  it('the app sends the step of every quarter', () => {
    for (const d of data.days) {
      expect(d.steps).toHaveLength(d.q.length);
      expect(new Set(d.steps)).toEqual(new Set([1, 2, 3, 4, 5]));
    }
  });

  it('each bar the colour of its step, a line says what they mean', async () => {
    const w = await draw(data);
    const fills = rects(w).map(r => r.attrs.fill);
    const steps = data.days.flatMap(d => d.steps!);
    expect(fills).toEqual(steps.map(s => `var(--c-p${s})`));
    expect(textsOf(w)).toContain(' goedkoop → duur, binnen de dag');
    const en = await draw(example('en').data, 'en');
    // 0.6.0: English says "expensive", not "dear" (wording changed on purpose).
    expect(textsOf(en)).toContain(' cheap → expensive, within the day');
  });

  it('a flat day grey, and said so; an older app all grey without the line', async () => {
    const flat = {
      ...data,
      days: [data.days[0], { ...data.days[1]!, steps: null }],
    };
    const w = await draw(flat);
    const fills = rects(w).map(r => r.attrs.fill);
    const n0 = data.days[0]!.q.length;
    expect(new Set(fills.slice(n0))).toEqual(new Set(['var(--c-bar)']));
    expect(textsOf(w).join('')).toContain(
      'grijs: vlakke dag (< 3 ct verschil)'
    );
    const old = await draw({
      ...data,
      days: data.days.map(d => ({ ...d, steps: undefined })),
    });
    expect(new Set(rects(old).map(r => r.attrs.fill))).toEqual(
      new Set(['var(--c-bar)'])
    );
    expect(textsOf(old).join('')).not.toContain('binnen de dag');
  });

  it('the colours of the coin, lighter in the dark theme', () => {
    const html = pageHtml('prices');
    for (const c of ['#17663e', '#38a169', '#8c96a5', '#e07b00', '#c62828']) {
      expect(html).toContain(c);
    }
    const dark = html.slice(html.indexOf('      .homey-dark-mode {'));
    for (const c of ['#2f9e63', '#5cc98a', '#9aa4b2', '#f59e0b', '#ef5350']) {
      expect(dark.slice(0, dark.indexOf('}'))).toContain(c);
    }
  });
});
