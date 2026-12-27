import { describe, expect, it } from 'vitest';
import type { PlanResult } from '../ems/planner';
import type { NowReading, ShadowStatus } from '../ems/shadow';
import {
  batteryMatch,
  batteryWidget,
  doesWords,
  energyMix,
  energyWidget,
  type Flow,
  type WidgetInput,
} from './view';

/**
 * 0.5.4 (ideas 2 and 6): the widget "Thuisaccu nu" says whether the
 * battery does what the plan says (= or ≠); "Energie nu" gets today as
 * bars of 100 % instead of a line with two percentages.
 */

const NOW = Date.parse('2026-12-18T13:10:00Z');

function plan(a: string, socEnd = 40): PlanResult {
  return {
    rows: [],
    blocks: [
      {
        a,
        date: '2026-12-18',
        startHm: '14:00',
        endHm: '15:45',
        n: 7,
        avgPrice: 0.33,
        socEnd,
      },
    ],
  } as unknown as PlanResult;
}

function input(
  a: string,
  now: Partial<NowReading> | null,
  over: Partial<ShadowStatus> = {},
  lang: 'nl' | 'en' = 'nl'
): WidgetInput {
  return {
    lang,
    nowMs: NOW,
    timeZone: 'Europe/Amsterdam',
    status: {
      last: { a0: a, soc0: 37, soc: 37, res: 20, min: 10 },
      plan: plan(a),
      steer: { mode: 'shadow' },
      ...over,
    } as unknown as ShadowStatus,
    now:
      now === null
        ? null
        : ({
            at: NOW,
            socPct: 37,
            batteryW: -404,
            socketW: -404,
            p1W: 10,
            pvAcW: 71,
            pvDcW: 23,
            houseW: 485,
            ...now,
          } as NowReading),
    measured: [],
    evaluation: [],
    solar: null,
    solarMeasuredKwh: null,
  };
}

describe('batteryMatch: = or ≠ in the widget Thuisaccu nu', () => {
  it('18-12 14:10: the plan holds, the battery delivers 404 W: anders', () => {
    expect(batteryMatch(input('HOLD', {}))).toEqual({
      same: false,
      text: 'anders: de accu levert 404 W',
    });
    expect(batteryMatch(input('HOLD', {}, {}, 'en'))).toEqual({
      same: false,
      text: 'different: the battery is delivering 404 W',
    });
  });

  it('self-consumption and delivering: gelijk', () => {
    expect(batteryMatch(input('SELF', {}))).toEqual({
      same: true,
      text: 'gelijk: de accu doet dit nu ook',
    });
    expect(batteryMatch(input('SELF', {}, {}, 'en'))?.text).toBe(
      'same: the battery is doing this now'
    );
    expect(batteryWidget(input('SELF', {})).match?.same).toBe(true);
  });

  it('the stand-by (36 W in) is standing still, not charging', () => {
    const m = batteryMatch(
      input('G2400', { socketW: 36, batteryW: 0, p1W: 400 })
    );
    expect(m).toEqual({ same: false, text: 'anders: de accu staat stil' });
    expect(
      batteryMatch(input('HOLD', { socketW: 36, batteryW: 0, p1W: 400 }))?.same
    ).toBe(true);
  });

  it('the socket first, the cells when there is no socket', () => {
    const m = batteryMatch(
      input('G2400', { socketW: null, batteryW: 2400, p1W: 2800 })
    );
    expect(m).toEqual({ same: true, text: 'gelijk: de accu doet dit nu ook' });
  });

  it('Uit, no plan or no reading: no line', () => {
    expect(
      batteryMatch(input('SELF', {}, { steer: { mode: 'off' } } as never))
    ).toBeNull();
    expect(batteryMatch(input('SELF', {}, { plan: null }))).toBeNull();
    expect(batteryMatch(input('SELF', null))).toBeNull();
    expect(
      batteryMatch(input('SELF', { socketW: null, batteryW: null }))
    ).toBeNull();
    expect(batteryMatch({ ...input('SELF', {}), status: null })).toBeNull();
  });

  it('the words of what the battery does', () => {
    expect(doesWords('gives', -404.4)).toBe('levert 404 W');
    expect(doesWords('takes', 1200, 'en')).toBe('is charging 1,200 W');
    expect(doesWords('idle', 36, 'en')).toBe('is idle');
  });
});

describe('energyMix: today as two bars of 100 %', () => {
  const flows: Flow[] = [
    { from: 'grid', to: 'house:Server', w: 3600 },
    { from: 'grid', to: 'house', w: 3800 },
    { from: 'sun', to: 'house', w: 1060 },
    { from: 'sun', to: 'grid', w: 40 },
    { from: 'sunDc', to: 'battery', w: 520 },
    { from: 'battery', to: 'house', w: 2050 },
    { from: 'grid', to: 'battery', w: 2400 },
  ];

  it('the house: sun, battery, grid; the sun: house, battery, grid', () => {
    const m = energyMix(flows)!;
    expect(m.house.map(p => [p.key, p.v, p.pct])).toEqual([
      ['sun', 1060, 10],
      ['battery', 2050, 20],
      ['grid', 7400, 70],
    ]);
    expect(m.sun.map(p => [p.key, p.pct])).toEqual([
      ['house', 65],
      ['battery', 32],
      ['grid', 3],
    ]);
  });

  it('in the widget data; null without today or without its flows', () => {
    const today = { flows, selfPct: 30, sunUsedPct: 98 };
    const w = energyWidget(input('SELF', {}, { today } as never));
    expect(w.todayMix?.house.map(p => p.pct)).toEqual([10, 20, 70]);
    expect(energyWidget(input('SELF', {})).todayMix).toBeNull();
    expect(energyMix([])).toBeNull();
    expect(energyMix(undefined)).toBeNull();
    expect(
      energyWidget(input('SELF', {}, { today: { flows: [] } } as never))
        .todayMix
    ).toBeNull();
  });
});

describe('0.6.7: the battery only passes the sun of its own panels on', () => {
  const SUN = { socketW: -204, batteryW: 4, pvDcW: 215 };

  it('the plan holds: the same; "geeft zon door", not "levert"', () => {
    const w = batteryWidget(input('HOLD', SUN));
    expect(w.match).toEqual({
      same: true,
      text: 'gelijk: de accu doet dit nu ook',
    });
    expect(w.batteryText).toBe('geeft zon door');
    expect(w.batteryW).toBe(-204);
    expect(batteryWidget(input('HOLD', SUN, {}, 'en')).batteryText).toBe(
      'passing solar on'
    );
    // The reserve kept is holding too.
    const res = input('HOLD', SUN, { plan: plan('HOLD', 20) });
    expect(batteryMatch(res)?.same).toBe(true);
  });

  it('another plan: ≠, and it says what the battery does', () => {
    expect(batteryMatch(input('G1200', SUN))).toEqual({
      same: false,
      text: 'anders: de accu geeft 204 W zon door',
    });
    expect(batteryMatch(input('G1200', SUN, {}, 'en'))?.text).toBe(
      'different: the battery is passing 204 W of solar on'
    );
  });

  it('the cells give, too little sun or a reading missing: "levert", ≠', () => {
    for (const o of [
      { batteryW: -210 },
      { pvDcW: 100 },
      { pvDcW: null },
      { batteryW: null },
    ]) {
      const w = batteryWidget(input('HOLD', { ...SUN, ...o }));
      expect(w.batteryText, JSON.stringify(o)).toBe('levert');
      expect(w.match?.text).toBe('anders: de accu levert 204 W');
      expect(energyWidget(input('HOLD', { ...SUN, ...o })).passes).toBe(
        undefined
      );
    }
  });

  it('"Energie nu" gets it too', () => {
    expect(energyWidget(input('HOLD', SUN)).passes).toBe(true);
    expect(energyWidget(input('HOLD', {}))).not.toHaveProperty('passes');
  });
});
