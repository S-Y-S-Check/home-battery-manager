import { describe, expect, it } from 'vitest';
import { EXAMPLE_AT, widgetExamples } from '../../lib/widgets/examples';
import type { CostWidget, WidgetLang } from '../../lib/widgets/view';
import { FakeNode, pageHtml, runPage, type PageRun } from './page-runner';

/**
 * 0.5.4 (idea 1, "Kostenbrug"): the widget "Wat kostte een kWh" shows the
 * bridge of the page small: a thin bar per step from the dashed line at 0,
 * each starting where the one before ended, and "samen" from 0. 0.5.5:
 * each bar with its word and amount in front (red costs, green earns), so
 * it reads without a line of words; above it only why.
 */

const translate =
  (lang: string) =>
  (key: unknown): unknown =>
    (key as Record<string, string>)[lang];

function data(lang: WidgetLang = 'nl'): CostWidget {
  return widgetExamples(lang).find(x => x.kind === 'cost')!.data as CostWidget;
}

function draw(lang: WidgetLang, d: unknown): Promise<PageRun> {
  return runPage(
    pageHtml('cost'),
    {
      __: translate(lang),
      api: () => Promise.resolve(JSON.parse(JSON.stringify(d))),
    },
    { nowMs: EXAMPLE_AT }
  );
}

const all = (n: FakeNode): FakeNode[] =>
  n.children.flatMap(c => (c instanceof FakeNode ? [c, ...all(c)] : []));
const bridgeOf = (run: PageRun): FakeNode | null =>
  all(run.root).find(n => n.className === 'bridge') ?? null;
const plain = (s: string): string => s.replace(/\u00a0/g, ' ');

describe('the widget "Wat kostte een kWh": the bridge, small', () => {
  it('the words and amounts of the four example days, at their bars', async () => {
    const b = bridgeOf(await draw('nl', data('nl')))!;
    // 0.7.0: red, with the coin of the page before it.
    const line = all(b).find(n => /^line/.test(n.className))!;
    expect(line.className).toBe('line br-cost');
    expect(line.children[0]).toMatchObject({ tag: 'svg' });
    expect(plain(line.textContent)).toBe('Waarom duurder dan zonder accu');
    const svg = all(b).find(n => n.tag === 'svg' && n.attrs.role)!;
    const texts = all(svg).filter(n => n.tag === 'text');
    expect(texts.map(n => plain(n.textContent))).toEqual([
      'stand-by',
      '+€ 1,47',
      'verlies',
      '+€ 1,06',
      'verschuiven',
      '−€ 2,42',
      'samen',
      '+€ 0,11',
    ]);
    // The amounts in red (costs) or green (earns); "samen" in bold.
    expect(texts.filter((_, i) => i % 2 === 1).map(n => n.attrs.class)).toEqual(
      ['br-cost', 'br-cost', 'br-gain', 'br-cost']
    );
    expect(texts.map(n => n.attrs['font-weight'])).toEqual([
      ...Array<string>(6).fill('400'),
      '700',
      '700',
    ]);
    // Word and amount left of the bars, each on the line of its bar.
    const rects = all(svg).filter(n => n.tag === 'rect');
    for (const t of texts) expect(Number(t.attrs.x)).toBeLessThan(128);
    rects.forEach((r, i) => {
      const y = Number(r.attrs.y);
      expect(Number(texts[2 * i]!.attrs.y)).toBeGreaterThan(y);
      expect(Number(texts[2 * i]!.attrs.y)).toBeLessThan(y + 9);
    });
    // All of it in the label, for a screen reader.
    expect(plain(svg.attrs['aria-label']!)).toBe(
      'van zonder accu naar wat de meter zei, in stappen: stand-by +€ 1,47, verlies +€ 1,06, verschuiven −€ 2,42, samen +€ 0,11'
    );
    const en = bridgeOf(await draw('en', data('en')))!;
    // 0.6.0: English says "expensive", not "dear" (wording changed on purpose).
    expect(plain(en.textContent)).toBe(
      'Why more expensive than without a battery' +
        'stand-by+€ 1.47loss+€ 1.06shifting−€ 2.42together+€ 0.11'
    );
  });

  it('the amounts take the colours of the page, light and dark', () => {
    const html = pageHtml('cost');
    expect(html).toMatch(/svg text\.br-cost \{\s*fill: var\(--c-bad\);/);
    expect(html).toMatch(/svg text\.br-gain \{\s*fill: var\(--c-self\);/);
    // --c-bad is lighter in the dark theme.
    expect(html).toMatch(/\.homey-dark-mode \{\s*--c-bad: #ff8a80;/);
  });

  it('draws each step from where the one before ended, and "samen" from 0', async () => {
    const d = data();
    const b = bridgeOf(await draw('nl', d))!;
    const svg = all(b).find(n => n.tag === 'svg' && n.attrs.role)!;
    const rects = all(svg).filter(n => n.tag === 'rect');
    const lines = all(svg).filter(n => n.tag === 'line');
    const br = d.bridge!;
    // 0.5.5: the bars from x 128 to 316, the words in front.
    const x = (v: number): number =>
      128 + ((v - br.lo) / (br.hi - br.lo)) * 188;
    expect(rects.map(r => r.attrs.fill)).toEqual([
      'var(--c-bad)',
      'var(--c-bad)',
      'var(--c-self)',
      'var(--c-bad)',
    ]);
    br.steps.forEach((s, i) => {
      expect(Number(rects[i]!.attrs.x)).toBeCloseTo(
        Math.min(x(s.from), x(s.to)),
        6
      );
      expect(Number(rects[i]!.attrs.width)).toBeCloseTo(
        Math.abs(x(s.to) - x(s.from)),
        6
      );
    });
    // "samen": from 0 to the total.
    expect(Number(rects[3]!.attrs.x)).toBeCloseTo(x(0), 6);
    expect(Number(rects[3]!.attrs.width)).toBeCloseTo(x(br.total) - x(0), 6);
    // The dashed line at 0, then a thin line from each step to the next.
    expect(lines[0]!.attrs['stroke-dasharray']).toBe('2 2');
    expect(lines.slice(1).map(l => Number(l.attrs.x1))).toEqual(
      [br.steps[0]!.to, br.steps[1]!.to, br.steps[2]!.to].map(v =>
        expect.closeTo(x(v), 6)
      )
    );
  });

  it('0.6.9: two days are no verdict: "Nog te vroeg", "samen" without a colour', async () => {
    const d = data();
    const two = { ...d, week: { ...d.week!, n: 2 } };
    const b = bridgeOf(await draw('nl', two))!;
    expect(all(b).find(n => n.className === 'line')!.textContent).toBe(
      'Nog te vroeg: 2 van de 3 volle dagen geteld'
    );
    const texts = all(b).filter(n => n.tag === 'text');
    expect(plain(texts.at(-1)!.textContent)).toBe('+€ 0,11');
    expect(texts.at(-1)!.attrs.class).toBe('');
    expect(texts[1]!.attrs.class).toBe('br-cost');
    const rects = all(b).filter(n => n.tag === 'rect');
    expect(rects.map(r => r.attrs.fill)).toEqual([
      'var(--c-bad)',
      'var(--c-bad)',
      'var(--c-self)',
      'var(--c-bar)',
    ]);
    const en = bridgeOf(await draw('en', two))!;
    expect(en.textContent).toContain(
      'Too early to say: 2 of the 3 full days counted'
    );
  });

  it('a week that earned: "Waarom goedkoper", green; no bridge without one', async () => {
    const earned = {
      steps: [
        { part: 'shift', eur: -0.6, from: 0, to: -0.6 },
        { part: 'sun', eur: -0.2, from: -0.6, to: -0.8 },
      ],
      total: -0.8,
      main: 'shift',
      even: null,
      lo: -0.8,
      hi: 0,
    };
    const b = bridgeOf(await draw('nl', { ...data(), bridge: earned }))!;
    expect(plain(b.textContent)).toBe(
      'Waarom goedkoper dan zonder accu' +
        'verschuiven−€ 0,60zon−€ 0,20samen−€ 0,80'
    );
    expect(
      all(b)
        .filter(n => n.tag === 'rect')
        .map(n => n.attrs.fill)
    ).toEqual(['var(--c-self)', 'var(--c-self)', 'var(--c-self)']);
    // Nothing to explain: no colour, "Waar het verschil zit".
    const even = {
      ...earned,
      steps: [
        { part: 'shift', eur: -0.6, from: 0, to: -0.6 },
        { part: 'loss', eur: 0.6, from: -0.6, to: 0 },
      ],
      total: 0,
    };
    const e = bridgeOf(await draw('nl', { ...data(), bridge: even }))!;
    const words = all(e).filter(n => n.tag === 'text');
    expect(plain(words[5]!.textContent)).toBe('€ 0,00');
    expect(words[5]!.attrs.class).toBe('');
    expect(plain(all(e).find(n => n.className === 'line')!.textContent)).toBe(
      'Waar het verschil zit'
    );
    for (const bridge of [null, undefined, { ...earned, steps: [] }]) {
      expect(bridgeOf(await draw('nl', { ...data(), bridge }))).toBeNull();
    }
  });
});
