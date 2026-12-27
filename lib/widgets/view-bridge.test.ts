import { describe, expect, it } from 'vitest';
import type { DiffSplit } from '../ems/evaluate';
import { costBridge } from '../view/cost-bridge';
import { widgetExamples } from './examples';
import { costWidget, type CostWidget, type WidgetInput } from './view';

/**
 * 0.5.4 (idea 1, "Kostenbrug"): the widget "Wat kostte een kWh" gets the
 * bridge of the page over its own days (the complete ones of the last
 * seven): the splits of those days added up, against the measured
 * difference with "no battery" (€).
 */

function input(evaluation: unknown[]): WidgetInput {
  return {
    nowMs: Date.parse('2026-12-12T12:00:00Z'),
    timeZone: 'Europe/Amsterdam',
    status: null,
    now: null,
    measured: [],
    evaluation,
    solar: null,
    solarMeasuredKwh: null,
  };
}

const day = (
  date: string,
  measured: number | null,
  none: number,
  split?: DiffSplit | null
) => ({
  v: 6,
  date,
  quarters: 96,
  planned: 96,
  houseKwh: 10,
  meanPrice: 0.35,
  measured:
    measured === null ? null : { cost: measured, net: measured, socEnd: 40 },
  app: { cost: 3.6, net: 3.6, socEnd: 40 },
  self: { cost: 3.7, net: 3.7, socEnd: 40 },
  none: { cost: none },
  ...(split === undefined ? {} : { split }),
});

describe('costWidget: the bridge of the week', () => {
  it('the parts of the days added up, against the measured difference', () => {
    const w = costWidget(
      input([
        day('2026-12-11', 3.4, 3.5, {
          standby: 0.3,
          loss: 0.2,
          shift: 0.6,
          sun: 0,
        }),
        day('2026-12-10', 3.87, 3.39, {
          standby: 0.31,
          loss: 0.19,
          shift: 0.02,
          sun: 0,
        }),
        // Not complete: not in the days, not in the bridge.
        { ...day('2026-12-09', 9, 1), quarters: 40, planned: 40 },
      ])
    );
    expect(w.days).toHaveLength(2);
    expect(w.bridge).toEqual(
      costBridge({ standby: 0.61, loss: 0.39, shift: 0.62, sun: 0 }, 0.38)
    );
    expect(w.bridge!.total).toBe(0.38);
    expect(w.bridge!.steps.map(s => [s.part, s.eur])).toEqual([
      ['standby', 0.61],
      ['loss', 0.39],
      ['shift', -0.62],
    ]);
    expect(w.bridge!.main).toBe('standby');
  });

  it('none when a day lacks its split, or there is no day', () => {
    const s = { standby: 0.3, loss: 0.2, shift: 0.1, sun: 0 };
    expect(
      costWidget(
        input([day('2026-12-11', 3.4, 3.5, s), day('2026-12-10', 3.4, 3.5)])
      ).bridge
    ).toBeNull();
    expect(
      costWidget(
        input([
          day('2026-12-11', 3.4, 3.5, s),
          day('2026-12-10', 3.4, 3.5, null),
        ])
      ).bridge
    ).toBeNull();
    // 0.6.9: a day the meter missed does not count, as on the page: the
    // bridge is of the other day, not gone.
    const one = costWidget(
      input([day('2026-12-11', 3.4, 3.5, s), day('2026-12-10', null, 3.5, s)])
    );
    expect(one.week!.n).toBe(1);
    expect(one.bridge).toEqual(costBridge(s, -0.1));
    expect(
      costWidget(input([day('2026-12-10', null, 3.5, s)])).bridge
    ).toBeNull();
    expect(costWidget(input([])).bridge).toBeNull();
  });

  it('the example of the widget pictures has one: € 0,11 dearer over four days', () => {
    const c = widgetExamples('nl').find(x => x.kind === 'cost')!
      .data as CostWidget;
    expect(c.bridge).toMatchObject({
      total: 0.11,
      main: 'standby',
      even: { need: 2.53, got: 2.42, pct: 96 },
    });
    expect(c.bridge!.steps.map(s => s.eur)).toEqual([1.47, 1.06, -2.42]);
  });
});
