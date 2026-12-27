import { describe, expect, it } from 'vitest';
import { batteryBase } from '../../lib/ems/usage';
import { baseWidget, type BaseWidget } from '../../lib/widgets/view';
import { FakeNode, pageHtml, runPage, textsOf } from './page-runner';

/**
 * 0.5.4: the widget Sluipverbruik with the battery itself as a
 * row: at its place by W among the plugs, before "de rest", with a drawn
 * battery; the number at the top stays the house.
 */

const data = (over: Partial<BaseWidget> = {}): BaseWidget => ({
  ...baseWidget({
    days: 1,
    baseW: 150,
    baseKwhYear: 1314,
    baseEurYear: 428,
    priceAvg: 0.326,
    baseDate: '2026-12-08',
    basePlugs: [
      { name: 'Server', w: 66 },
      { name: 'Modem', w: 22 },
    ],
    baseRestW: 62,
    perDay: [],
    yesterday: null,
    week: null,
    battery: batteryBase(35.6, 36, 0.326, true),
  }),
  ...over,
});

async function draw(d: BaseWidget, lang: 'nl' | 'en' = 'nl') {
  const run = await runPage(pageHtml('base'), {
    __: (k: unknown) => (k as Record<string, string>)[lang],
    api: () => Promise.resolve(JSON.parse(JSON.stringify(d))),
  });
  const texts = textsOf(run.root).map(t => t.replace(/\u00a0/g, ' '));
  return { run, texts };
}

const find = (n: FakeNode, cls: string): FakeNode[] =>
  n.children.flatMap(c =>
    typeof c === 'string'
      ? []
      : [...(c.className === cls ? [c] : []), ...find(c, cls)]
  );

describe('widget Sluipverbruik: the battery itself (0.5.4)', () => {
  it('between the plugs by W, with its year, apart from the house', async () => {
    const { run, texts } = await draw(data());
    expect(texts).toEqual([
      'Sluipverbruik',
      'altijd aan',
      '150 W',
      '± 1.314 kWh · ± € 428 per jaar',
      'Server',
      '66 W',
      'Thuisaccu zelf',
      '36 W',
      '± 312 kWh · ± € 102 per jaar · apart, niet in het huis',
      'Modem',
      '22 W',
      'de rest',
      '62 W',
    ]);
    const box = find(run.root, 'batt')[0]!;
    const icons = (n: FakeNode): FakeNode[] =>
      n.children.flatMap(c =>
        typeof c === 'string'
          ? []
          : [...(c.attrs.class === 'bicon' ? [c] : []), ...icons(c)]
      );
    const [icon] = icons(box);
    expect(icon!.tag).toBe('svg');
    expect(icon!.attrs['aria-hidden']).toBe('true');
  });

  it('the setting marked ◐; in the house without a meter; in English', async () => {
    const d = data({ battery: batteryBase(null, 36, null, false) });
    expect((await draw(d)).texts.slice(6, 9)).toEqual([
      'Thuisaccu zelf',
      '36 W',
      '◐ niet gemeten · ± 315 kWh per jaar · zit in het getal hierboven',
    ]);
    expect((await draw(d, 'en')).texts.slice(6, 9)).toEqual([
      'Home battery itself',
      '36 W',
      '◐ not measured · ± 315 kWh a year · part of the number above',
    ]);
  });

  it('the biggest goes first; without plugs alone; without it nothing', async () => {
    const big = data({ battery: batteryBase(80, 36, 0.326, true) });
    expect((await draw(big)).texts[4]).toBe('Thuisaccu zelf');
    const alone = data({ parts: [] });
    expect((await draw(alone)).texts.slice(4)).toEqual([
      'Thuisaccu zelf',
      '36 W',
      '± 312 kWh · ± € 102 per jaar · apart, niet in het huis',
    ]);
    const none = await draw(data({ battery: null }));
    expect(none.texts).not.toContain('Thuisaccu zelf');
    expect(find(none.run.root, 'batt')).toEqual([]);
  });
});
