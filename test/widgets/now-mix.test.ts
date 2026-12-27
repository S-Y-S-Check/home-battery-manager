import { describe, expect, it } from 'vitest';
import { EXAMPLE_AT, widgetExamples } from '../../lib/widgets/examples';
import type {
  BatteryWidget,
  EnergyWidget,
  WidgetKind,
  WidgetLang,
} from '../../lib/widgets/view';
import { FakeNode, pageHtml, runPage, textsOf } from './page-runner';

/**
 * 0.5.4 (ideas 2 and 6): "Thuisaccu nu" draws = or ≠ before one line
 * (green: the battery does what the plan says; amber: something else);
 * "Energie nu" draws today as a bar of 100 % instead of the line with two
 * percentages, and keeps that line for an app that sends no shares.
 */

function example<T>(kind: WidgetKind, lang: WidgetLang): T {
  return widgetExamples(lang).find(x => x.kind === kind)!.data as T;
}

async function draw(kind: WidgetKind, lang: WidgetLang, data: unknown) {
  return runPage(
    pageHtml(kind),
    {
      __: k => (k as Record<string, string>)[lang],
      api: () => Promise.resolve(JSON.parse(JSON.stringify(data))),
      getSettings: () =>
        widgetExamples(lang).find(x => x.kind === kind)!.settings,
    },
    { nowMs: EXAMPLE_AT }
  );
}

const byClass = (root: FakeNode, cls: string): FakeNode[] => {
  const out: FakeNode[] = [];
  const walk = (x: FakeNode): void => {
    // An SVG part has its class as an attribute.
    const own = x.className || x.attrs.class || '';
    if (own.split(' ').includes(cls)) out.push(x);
    for (const c of x.children) if (c instanceof FakeNode) walk(c);
  };
  walk(root);
  return out;
};
const read = (x: FakeNode): string => x.textContent.replace(/\u00a0/g, ' ');

describe('Thuisaccu nu: = or ≠ in one line', () => {
  it('the example: the plan and the battery agree (green =)', async () => {
    const run = await draw(
      'battery',
      'nl',
      example<BatteryWidget>('battery', 'nl')
    );
    const [line] = byClass(run.root, 'match');
    expect(read(line!)).toBe('gelijk: de accu doet dit nu ook');
    expect(byClass(line!, 'same')).toHaveLength(1);
    // The = is one path (two strokes), without the slash of ≠.
    expect(byClass(line!, 'same')[0]!.children).toHaveLength(1);
  });

  it('something else: amber ≠ with what the battery does', async () => {
    const data = {
      ...example<BatteryWidget>('battery', 'en'),
      match: { same: false, text: 'different: the battery is idle' },
    };
    const run = await draw('battery', 'en', data);
    const [line] = byClass(run.root, 'match');
    expect(read(line!)).toBe('different: the battery is idle');
    const sign = byClass(line!, 'diff');
    expect(sign).toHaveLength(1);
    expect(sign[0]!.children).toHaveLength(2);
  });

  it('no contact: since when, without = or ≠', async () => {
    const data = {
      ...example<BatteryWidget>('battery', 'nl'),
      match: { same: false, away: true, text: 'geen contact sinds 19:51' },
    };
    const [line] = byClass((await draw('battery', 'nl', data)).root, 'match');
    expect(read(line!)).toBe('geen contact sinds 19:51');
    expect(byClass(line!, 'diff')).toEqual([]);
    expect(byClass(line!, 'same')).toEqual([]);
  });

  it('Uit, or no line from the app: nothing', async () => {
    const base = example<BatteryWidget>('battery', 'nl');
    for (const data of [
      { ...base, mode: 'off' },
      { ...base, match: null },
      { ...base, match: undefined },
    ]) {
      const run = await draw('battery', 'nl', data);
      expect(byClass(run.root, 'match'), JSON.stringify(data.mode)).toEqual([]);
    }
  });
});

describe('Energie nu: today as a bar of 100 %', () => {
  it('the parts in their colour and width, the shares under it', async () => {
    const run = await draw(
      'energy',
      'nl',
      example<EnergyWidget>('energy', 'nl')
    );
    const [bar] = byClass(run.root, 'mix-bar');
    const parts = bar!.children as FakeNode[];
    expect(parts.map(p => p.style.background)).toEqual([
      'var(--c-sun)',
      'var(--c-self)',
      'var(--c-hold)',
    ]);
    const widths = parts.map(p => parseFloat(p.style.width ?? ''));
    expect(widths.reduce((s, x) => s + x, 0)).toBeCloseTo(100, 1);
    expect(bar!.attrs.role).toBe('img');
    const [legend] = byClass(run.root, 'mix-legend');
    expect(read(legend!)).toBe(
      'zon 10 %accu 20 %net 70 %eigen zon gebruikt 97 %'
    );
    // The old line with the two percentages is gone.
    expect(textsOf(run.root).join('|')).not.toContain(
      'Vandaag: zelfvoorzienend'
    );
  });

  it('a tiny share reads "< 1 %"; no sun: no "eigen zon gebruikt"', async () => {
    const data = {
      ...example<EnergyWidget>('energy', 'nl'),
      todayMix: {
        house: [
          { key: 'battery', v: 6000, pct: 100, tiny: false },
          { key: 'grid', v: 20, pct: 0, tiny: true },
        ],
        sun: [],
      },
    };
    const run = await draw('energy', 'nl', data);
    const [legend] = byClass(run.root, 'mix-legend');
    expect(read(legend!)).toBe('accu 100 %net < 1 %');
    expect(textsOf(run.root).map(t => t.replace(/\u00a0/g, ' '))).toContain(
      'Vandaag · zelfvoorzienend 100 %'
    );
  });

  it('an app without the shares: the line as before', async () => {
    for (const todayMix of [null, undefined, { house: [], sun: [] }]) {
      const data = { ...example<EnergyWidget>('energy', 'en'), todayMix };
      const run = await draw('energy', 'en', data);
      expect(byClass(run.root, 'mix-bar')).toEqual([]);
      expect(textsOf(run.root).map(t => t.replace(/\u00a0/g, ' '))).toContain(
        'Today: self-sufficient 34 % · own solar used 98 %'
      );
    }
  });
});
