import { describe, expect, it } from 'vitest';
import { EXAMPLE_AT, widgetExamples } from '../../lib/widgets/examples';
import type { CostWidget } from '../../lib/widgets/view';
import { FakeNode, pageHtml, runPage } from './page-runner';

/**
 * 0.6.9: a day with more fed in than used costs less than nothing per kWh.
 * Its bars had a height below 0, so the browser drew none.
 */
const all = (n: FakeNode): FakeNode[] =>
  n.children.flatMap(c => (c instanceof FakeNode ? [c, ...all(c)] : []));

async function bars(values: Array<[number, number]>) {
  const example = widgetExamples('nl').find(x => x.kind === 'cost')!
    .data as CostWidget;
  const data: CostWidget = {
    days: values.map(([measured, none]) => ({
      ...example.days[0]!,
      measured,
      none,
    })),
    week: null,
    bridge: null,
  };
  const run = await runPage(
    pageHtml('cost'),
    {
      __: (k: unknown) => (k as Record<string, string>).nl,
      api: () => Promise.resolve(data),
    },
    { nowMs: EXAMPLE_AT }
  );
  const nodes = all(run.root);
  return {
    big: nodes.find(n => n.className === 'big')!.textContent,
    lines: nodes.filter(n => n.tag === 'line').map(n => Number(n.attrs.y1)),
    rects: nodes
      .filter(n => n.tag === 'rect')
      .map(n => ({ y: Number(n.attrs.y), h: Number(n.attrs.height) })),
  };
}

describe('the widget "Wat kostte een kWh" with days below zero', () => {
  it('those bars hang from a zero line, on one scale with the others', async () => {
    const { rects, lines, big } = await bars([
      [0.1, 0.2],
      [-0.2, -0.1],
    ]);
    const zero = lines[0]!;
    expect(zero).toBeCloseTo(46, 6);
    expect(rects[0]!.y + rects[0]!.h).toBeCloseTo(zero, 6);
    expect(rects[2]!.y).toBeCloseTo(zero, 6);
    expect(rects[3]!.y).toBeCloseTo(zero, 6);
    expect(rects[2]!.h).toBeCloseTo(rects[1]!.h, 6);
    expect(rects[3]!.h).toBeCloseTo(rects[0]!.h, 6);
    for (const r of rects) {
      expect(r.h).toBeGreaterThan(0);
      expect(r.y + r.h).toBeLessThanOrEqual(92);
    }
    expect(big.replace(/\u00a0/g, ' ')).toBe('−€ 0,200');
  });

  it('without one: from the bottom, no zero line', async () => {
    const { rects, lines } = await bars([[0.1, 0.2]]);
    expect(lines).toEqual([]);
    expect(rects[1]!.h).toBeCloseTo(92 / 1.1, 6);
    expect(rects[0]!.y + rects[0]!.h).toBeCloseTo(92, 6);
  });
});
