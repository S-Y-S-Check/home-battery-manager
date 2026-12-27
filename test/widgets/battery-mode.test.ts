import { describe, expect, it } from 'vitest';
import { EXAMPLE_AT, widgetExamples } from '../../lib/widgets/examples';
import type { BatteryWidget, WidgetLang } from '../../lib/widgets/view';
import { FakeNode, pageHtml, runPage } from './page-runner';

/**
 * 0.5.3: widget Thuisaccu nu. In Schaduw another steering (Sunpura
 * AI) has the battery, so the action is the app's plan: "Plan:", not
 * "Nu:". In Live the app steers: "Nu:" as before. Uit plans nothing: no
 * old plan as if it were now. Review: "Nu:" only while the app really
 * steers (`BatteryWidget.steering`); Live that waits shows "Plan:".
 */

function example(lang: WidgetLang): BatteryWidget {
  return widgetExamples(lang).find(x => x.kind === 'battery')!
    .data as BatteryWidget;
}

async function lines(
  lang: WidgetLang,
  mode: string,
  modeText: string,
  steering = mode === 'live'
): Promise<string[]> {
  const data = { ...example(lang), mode, modeText, steering };
  const run = await runPage(
    pageHtml('battery'),
    {
      __: k => (k as Record<string, string>)[lang],
      api: () => Promise.resolve(JSON.parse(JSON.stringify(data))),
      getSettings: () =>
        widgetExamples(lang).find(x => x.kind === 'battery')!.settings,
    },
    { nowMs: EXAMPLE_AT }
  );
  const out: string[] = [];
  const walk = (x: FakeNode): void => {
    if (x.className.split(' ').includes('line')) {
      out.push(x.textContent.replace(/\u00a0/g, ' '));
    }
    for (const c of x.children) if (c instanceof FakeNode) walk(c);
  };
  walk(run.root);
  return out;
}

describe('Thuisaccu nu: the action per steering mode', () => {
  it('Schaduw: the plan of the app', async () => {
    expect(
      await lines('nl', 'shadow', 'Schaduw · de app rekent mee, stuurt niet')
    ).toEqual([
      'Plan: zelfconsumptie tot 19:30',
      'Daarna: bewaren vanaf 19:30',
    ]);
    expect(
      await lines('en', 'shadow', 'Shadow · the app plans, does not steer')
    ).toEqual(['Plan: self-consumption until 19:30', 'Then: hold from 19:30']);
  });

  it('Live: what the app does now, as before', async () => {
    expect(await lines('nl', 'live', 'Live · de app stuurt')).toEqual([
      'Nu: zelfconsumptie tot 19:30',
      'Daarna: bewaren vanaf 19:30',
    ]);
    expect(await lines('en', 'live', 'Live · the app steers')).toEqual([
      'Now: self-consumption until 19:30',
      'Then: hold from 19:30',
    ]);
  });

  it('0.5.3 (review): Live chosen but waiting: the plan, not "Nu:"', async () => {
    expect(
      await lines('nl', 'live', 'Live · wacht, stuurt nu niet', false)
    ).toEqual([
      'Plan: zelfconsumptie tot 19:30',
      'Daarna: bewaren vanaf 19:30',
    ]);
    expect(
      await lines('en', 'live', 'Live · waiting, not steering now', false)
    ).toEqual(['Plan: self-consumption until 19:30', 'Then: hold from 19:30']);
  });

  it('Uit: no plan lines at all', async () => {
    expect(await lines('nl', 'off', 'Uit')).toEqual([]);
    expect(await lines('en', 'off', 'Off')).toEqual([]);
  });
});
