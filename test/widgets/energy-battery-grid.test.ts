import { describe, expect, it } from 'vitest';
import { EXAMPLE_AT, widgetExamples } from '../../lib/widgets/examples';
import type { EnergyWidget, WidgetLang } from '../../lib/widgets/view';
import { FakeNode, pageHtml, runPage } from './page-runner';

/**
 * 0.5.5: "Energie nu" says how much of the battery's power
 * went to the grid today (from 10 Wh), as the bar "Je accu vandaag" on tab
 * Overzicht.
 */

function data(lang: WidgetLang, gridWh: number): EnergyWidget {
  const d = widgetExamples(lang).find(x => x.kind === 'energy')!
    .data as EnergyWidget;
  return {
    ...d,
    todayMix: {
      house: [
        { key: 'sun', v: 360, pct: 4, tiny: false },
        { key: 'battery', v: 6260, pct: 72, tiny: false },
        { key: 'grid', v: 2030, pct: 24, tiny: false },
      ],
      sun: [{ key: 'house', v: 360, pct: 100, tiny: false }],
      battery: [
        { key: 'house', v: 6260, pct: 95, tiny: false },
        { key: 'grid', v: gridWh, pct: 5, tiny: false },
      ],
    },
  };
}

async function legend(lang: WidgetLang, gridWh: number): Promise<string> {
  const run = await runPage(
    pageHtml('energy'),
    {
      __: k => (k as Record<string, string>)[lang],
      api: () =>
        Promise.resolve(JSON.parse(JSON.stringify(data(lang, gridWh)))),
      getSettings: () =>
        widgetExamples(lang).find(x => x.kind === 'energy')!.settings,
    },
    { nowMs: EXAMPLE_AT }
  );
  const out: string[] = [];
  const walk = (x: FakeNode): void => {
    if ((x.className || '').split(' ').includes('mix-legend')) {
      out.push(x.textContent.replace(/\u00a0/g, ' '));
    }
    for (const c of x.children) if (c instanceof FakeNode) walk(c);
  };
  walk(run.root);
  return out.join('|');
}

describe('Energie nu: the battery to the grid today', () => {
  it('0,33 kWh: "accu naar het net 5 %"', async () => {
    expect(await legend('nl', 330)).toBe(
      'zon 4 %accu 72 %net 24 %eigen zon gebruikt 100 %accu naar het net 5 %'
    );
    expect(await legend('en', 330)).toContain('battery to the grid 5 %');
  });

  it('under 10 Wh: nothing', async () => {
    expect(await legend('nl', 9)).not.toContain('naar het net');
  });
});
