import { describe, expect, it } from 'vitest';
import { fitOf, GRID_METER, ownGridOnly } from '../roles/roles';
import {
  START_SHADOW_DAYS,
  startHidden,
  startSteps,
  type StartInput,
  type StartPeriod,
} from './start-steps';

const ref = [{ deviceId: 'a', capability: 'measure_power' }];
const empty: StartInput = {
  batteries: 0,
  roles: null,
  planSaved: false,
  priceFormula: null,
  groupSaved: false,
  mode: 'shadow',
  periods: null,
};
const ready: StartInput = {
  batteries: 1,
  roles: {
    grid: ref,
    pv_ac: ref,
    pv_dc: ref,
    temp_battery: ref,
    'battery_meter:b1': ref,
  },
  planSaved: true,
  priceFormula: '(spot + 0.02) * 1.21',
  groupSaved: true,
  mode: 'shadow',
  periods: [],
};
const period = (n: number, x: Partial<StartPeriod> = {}): StartPeriod => ({
  to: null,
  dates: Array.from({ length: n }, (_, i) => `2026-12-${10 + i}`),
  app: 10,
  actual: 10.32,
  criteria: { c1: n >= 5, c2: true, c3: true, c4: true },
  ...x,
});
const done = (i: StartInput): string[] =>
  startSteps(i)
    .steps.filter(s => s.done)
    .map(s => s.id);

// 0.7.2 (owner, 26-12-2026): one question about the backup outlet belongs to it.
describe('the third step and the question about the backup outlet', () => {
  const step = (x: Partial<StartInput>) =>
    startSteps({ ...ready, ...x }).steps.find(s => s.id === 'numbers');
  it('waits for an answer once the numbers are saved; "Later" is one', () => {
    expect(step({ reserveAsk: 'open' })).toEqual({
      id: 'numbers',
      done: false,
      ask: true,
    });
    expect(startSteps({ ...ready, reserveAsk: 'open' }).all).toBe(false);
    expect(step({ reserveAsk: 'later' })).toEqual({
      id: 'numbers',
      done: true,
    });
    // The numbers first: then it says what is to do there, as before.
    for (const reserveAsk of ['open', 'later'] as const)
      expect(step({ planSaved: false, reserveAsk })).toEqual({
        id: 'numbers',
        done: false,
      });
  });

  it('who was never asked, or answered, sees nothing of it', () => {
    expect(step({})).toEqual({ id: 'numbers', done: true });
    expect(step({ planSaved: false })).toEqual({ id: 'numbers', done: false });
  });
});

// 0.7.2: nothing without a meter linked to the battery in the app of its maker.
describe('ownGridOnly', () => {
  const own = { deviceId: 'b1', capability: 'measure_power.grid' };
  it('only when no other meter is chosen beside it', () => {
    expect(ownGridOnly({ grid: [own] })).toBe(true);
    expect(ownGridOnly({ grid: [own, ...ref] })).toBe(false);
    expect(ownGridOnly({ grid: ref })).toBe(false);
    for (const grid of [[], null, undefined, [null]]) {
      expect(ownGridOnly({ grid })).toBe(false);
    }
    expect(startSteps({ ...ready, roles: { grid: [own] } }).sources.own).toBe(
      true
    );
    expect(startSteps(ready).sources).not.toHaveProperty('own');
  });

  it('a real meter that came later: still to choose, and that may wait', () => {
    const only = { grid: [own] };
    const fit = fitOf({ grid: [...ref, own], pv_ac: [] });
    expect(fit).toEqual(['grid', GRID_METER]);
    expect(fitOf(only)).toEqual(['grid']);
    expect(fitOf({ grid: [], pv_ac: ref })).toEqual(['pv_ac']);
    const at = (roles: Record<string, unknown>, rolesFit: string[]) => {
      const s = startSteps({ ...ready, roles, rolesFit });
      return [s.steps[1], s.sources.better];
    };
    expect(at(only, fit)).toEqual([
      { id: 'sources', done: false, optional: true },
      true,
    ]);
    // Only the battery to choose from, or the meter chosen beside it: done.
    expect(at(only, ['grid'])).toEqual([
      { id: 'sources', done: true },
      undefined,
    ]);
    expect(at({ grid: [...ref, own] }, fit)).toEqual([
      { id: 'sources', done: true },
      undefined,
    ]);
  });
});

describe('startSteps: the six steps of “Begin hier”', () => {
  it('a new household: six steps in a fixed order, none done', () => {
    const s = startSteps(empty);
    expect(s.steps.map(x => x.id)).toEqual([
      'battery',
      'sources',
      'numbers',
      'price',
      'group',
      'shadow',
    ]);
    expect(s.done).toBe(0);
    expect(s.all).toBe(false);
    expect(s.sources).toEqual({ filled: 0, needed: 5 });
    expect(s.shadow).toEqual({
      advice: 'wait',
      reason: null,
      days: 0,
      need: START_SHADOW_DAYS,
      diff: null,
    });
  });

  it('each step ticks from its own fact', () => {
    expect(done({ ...empty, batteries: 1 })).toEqual(['battery']);
    // 0.7.2: added, but Homey does not let the app see it: nothing can begin.
    const unseen = startSteps({ ...ready, batteryHidden: true });
    expect(unseen.steps[0]).toEqual({
      id: 'battery',
      done: false,
      hidden: true,
    });
    expect(unseen.all).toBe(false);
    expect(startSteps({ ...empty, batteryHidden: true }).steps[0]).toEqual({
      id: 'battery',
      done: false,
    });
    expect(done({ ...empty, roles: { grid: ref } })).toEqual(['sources']);
    expect(done({ ...empty, planSaved: true })).toEqual(['numbers']);
    expect(done({ ...empty, priceFormula: 'spot * 1.21' })).toEqual(['price']);
    expect(done({ ...empty, groupSaved: true })).toEqual(['group']);
  });

  it('sources: done with a grid meter; the count is that of "Wat kan de app nu?"', () => {
    const s = startSteps({
      ...empty,
      batteries: 2,
      roles: { grid: ref, pv_ac: [], 'battery_meter:b1': ref },
    });
    expect(s.steps[1]!.done).toBe(true);
    expect(s.sources).toEqual({ filled: 2, needed: 6 });
    // No grid meter: not done, whatever else is chosen.
    expect(
      done({ ...empty, roles: { pv_ac: ref, temp_battery: ref } })
    ).toEqual([]);
    expect(startSteps(ready).sources).toEqual({ filled: 5, needed: 5 });
  });

  // 0.7.0, round 2: the tick stood at "Kies je meters" with "1 van de 5",
  // while the sheet itself gave four warnings.
  it('sources: no tick while Homey has more of the important meters', () => {
    const fit = ['grid', 'pv_ac', 'battery_meter:b1', 'price', 'temp_outdoor'];
    const step = (roles: StartInput['roles'], rolesFit?: string[] | null) =>
      startSteps({ ...empty, batteries: 1, roles, rolesFit });
    const some = step({ grid: ref }, fit);
    // Not done, but it may wait: the grid meter is enough to begin with.
    expect(some.steps[1]).toEqual({
      id: 'sources',
      done: false,
      optional: true,
    });
    // The price and the temperature outside are not important ones.
    expect(some.sources).toEqual({
      filled: 1,
      needed: 5,
      open: ['pv_ac', 'battery_meter:b1'],
    });
    const all = step({ grid: ref, pv_ac: ref, 'battery_meter:b1': ref }, fit);
    expect(all.steps[1]).toEqual({ id: 'sources', done: true });
    expect(all.sources).toEqual({ filled: 3, needed: 5, open: [] });
    // Nothing else in Homey: nothing left to choose.
    expect(step({ grid: ref }, ['grid']).steps[1]!.done).toBe(true);
    // Without the grid meter it is a step that has to be done.
    expect(step({ pv_ac: ref }, fit).steps[1]).toEqual({
      id: 'sources',
      done: false,
    });
    // Not looked yet, or an app of before: as it was.
    for (const none of [null, undefined])
      expect(step({ grid: ref }, none).steps[1]!.done).toBe(true);
  });

  it('meters that may wait do not hold up the rest', () => {
    const s = startSteps({
      ...ready,
      roles: { grid: ref },
      rolesFit: ['pv_ac'],
      periods: [period(6)],
    });
    expect(s.all).toBe(true);
    expect(s.steps.filter(x => !x.done).map(x => x.id)).toEqual(['sources']);
  });

  it('an empty or blank formula is no formula', () => {
    expect(done({ ...empty, priceFormula: '  ' })).toEqual([]);
  });

  it('shadow: counts the days of the period that runs now', () => {
    const s = startSteps({ ...ready, periods: [period(1)] });
    expect(s.shadow).toMatchObject({ advice: 'wait', days: 1, need: 5 });
    expect(s.all).toBe(false);
    expect(s.done).toBe(5);
  });

  it('shadow: enough days and the criteria met: Live is possible', () => {
    const s = startSteps({ ...ready, periods: [period(6)] });
    expect(s.shadow).toEqual({
      advice: 'ready',
      reason: null,
      days: 6,
      need: 5,
      diff: -0.32,
    });
    expect(s.all).toBe(true);
  });

  it('0.7.2: shadow after months: about the last 14 full days', () => {
    // Over 120 days the app was € 4 dearer, over the last 14 € 1,20 cheaper.
    const long = (x: Partial<StartPeriod>) =>
      startSteps({
        ...ready,
        periods: [
          period(120, {
            app: 364,
            actual: 360,
            recent: { days: 14, app: 40.8, actual: 42 },
            ...x,
          }),
        ],
      }).shadow;
    expect(long({})).toEqual({
      advice: 'ready',
      reason: null,
      days: 14,
      need: 5,
      diff: -1.2,
    });
    const c3 = { c1: true, c2: true, c3: false, c4: true };
    expect(long({ criteria: c3 })).toMatchObject({
      advice: 'stay',
      reason: 'day',
      days: 14,
    });
  });

  it('shadow: the model could not be checked (no meter days): no go-ahead', () => {
    // On "Wie stuurde de accu?" the fourth point is grey then; the advice
    // may not be firmer than the points it comes from.
    const s = startSteps({
      ...ready,
      periods: [
        period(5, { criteria: { c1: true, c2: true, c3: true, c4: null } }),
      ],
    });
    expect(s.shadow).toMatchObject({ advice: 'stay', reason: 'unchecked' });
    expect(s.all).toBe(true);
  });

  it('shadow: enough days but the app was dearer: stay in Shadow', () => {
    const s = startSteps({
      ...ready,
      periods: [
        period(5, {
          criteria: { c1: true, c2: false, c3: false, c4: false },
          app: 11,
          actual: 10,
        }),
      ],
    });
    expect(s.shadow).toMatchObject({
      advice: 'stay',
      reason: 'dearer',
      diff: 1,
    });
    expect(s.all).toBe(true);
  });

  it('shadow: cheaper in total but another point fails: stay, with that reason', () => {
    // The app was € 2,00 cheaper: the reason may not say "dearer".
    const stay = (c3: boolean, c4: boolean | null) =>
      startSteps({
        ...ready,
        periods: [
          period(6, {
            criteria: { c1: true, c2: true, c3, c4 },
            app: 8,
            actual: 10,
          }),
        ],
      }).shadow;
    expect(stay(false, true)).toMatchObject({
      advice: 'stay',
      reason: 'day',
      diff: -2,
    });
    expect(stay(true, false)).toMatchObject({
      advice: 'stay',
      reason: 'model',
      diff: -2,
    });
    // One day much dearer comes before the model.
    expect(stay(false, false).reason).toBe('day');
    expect(stay(false, null).reason).toBe('day');
  });

  it('shadow: an ended, future or too old period does not count', () => {
    const s = startSteps({
      ...ready,
      periods: [
        period(9, { to: '2026-12-15 00:00' }),
        period(2),
        period(0, { empty: 'future' }),
      ],
    });
    expect(s.shadow).toMatchObject({ advice: 'wait', days: 2 });
    expect(
      startSteps({ ...ready, periods: [period(9, { to: '2026-12-15 00:00' })] })
        .shadow.days
    ).toBe(0);
  });

  it('0.5.7: a period entered for later does not end the one of now', () => {
    // As the app gives them, newest first: "de app (Live)" from tomorrow,
    // and the period that runs now with the 6 days the card counts.
    const s = startSteps({
      ...ready,
      periods: [
        period(0, { from: '2026-12-20 00:00', empty: 'future' }),
        period(6, { from: '2026-12-05 00:00', to: '2026-12-20 00:00' }),
        period(9, { from: '2026-11-20 00:00', to: '2026-12-05 00:00' }),
      ],
    });
    expect(s.shadow).toMatchObject({ advice: 'ready', days: 6 });
    // Oldest first gives the same.
    expect(
      startSteps({
        ...ready,
        periods: [
          period(9, { from: '2026-11-20 00:00', to: '2026-12-05 00:00' }),
          period(3, { from: '2026-12-05 00:00', to: '2026-12-20 00:00' }),
          period(0, { from: '2026-12-20 00:00', empty: 'future' }),
        ],
      }).shadow
    ).toMatchObject({ advice: 'wait', days: 3 });
    // A period that really ended (the next one runs, without days yet).
    expect(
      startSteps({
        ...ready,
        periods: [
          period(0, { from: '2026-12-18 00:00', empty: 'none' }),
          period(6, { from: '2026-12-05 00:00', to: '2026-12-18 00:00' }),
        ],
      }).shadow.days
    ).toBe(0);
  });

  it('Live: the last step is done; Off: it is not', () => {
    expect(startSteps({ ...ready, mode: 'live' }).shadow.advice).toBe('live');
    expect(startSteps({ ...ready, mode: 'live' }).all).toBe(true);
    const off = startSteps({ ...ready, mode: 'off', periods: [period(6)] });
    expect(off.shadow.advice).toBe('off');
    expect(off.all).toBe(false);
  });

  it('odd input does not break it', () => {
    const s = startSteps({
      batteries: Number.NaN,
      roles: { grid: 'x' } as Record<string, unknown>,
      planSaved: false,
      priceFormula: null,
      groupSaved: false,
      mode: undefined,
      periods: [null as unknown as StartPeriod, { dates: 'x' }],
    });
    expect(s.done).toBe(0);
    expect(s.shadow.advice).toBe('wait');
  });
});

describe('startSteps: roof planes, prices that arrive, the first plan (P20)', () => {
  it('without the new inputs: the six steps as before', () => {
    expect(startSteps(ready).steps.map(x => x.id)).toEqual([
      'battery',
      'sources',
      'numbers',
      'price',
      'group',
      'shadow',
    ]);
  });

  it('with them: roof planes after the price, the first plan before Schaduw', () => {
    const s = startSteps({
      ...ready,
      planesSet: 0,
      profileWait: true,
      pricesRead: true,
    });
    expect(s.steps.map(x => x.id)).toEqual([
      'battery',
      'sources',
      'numbers',
      'price',
      'planes',
      'group',
      'firstplan',
      'shadow',
    ]);
    expect(s.steps.find(x => x.id === 'planes')).toEqual({
      id: 'planes',
      done: false,
      optional: true,
    });
    expect(s.steps.find(x => x.id === 'firstplan')!.done).toBe(false);
  });

  it('roof planes are optional: not needed for "all"', () => {
    const base = {
      ...ready,
      periods: [period(6)],
      profileWait: false,
    };
    expect(startSteps({ ...base, planesSet: 0 }).all).toBe(true);
    expect(startSteps({ ...base, planesSet: 2 }).steps[4]).toEqual({
      id: 'planes',
      done: true,
      optional: true,
    });
  });

  it('the price step counts only when prices arrive (when known)', () => {
    expect(done({ ...ready, pricesRead: false })).not.toContain('price');
    expect(done({ ...ready, pricesRead: true })).toContain('price');
    expect(done({ ...ready, pricesRead: null })).toContain('price');
    expect(
      done({ ...ready, priceFormula: null, pricesRead: true })
    ).not.toContain('price');
  });

  it('the first plan is done once the app no longer waits for a full day', () => {
    expect(done({ ...ready, profileWait: true })).not.toContain('firstplan');
    expect(done({ ...ready, profileWait: false })).toContain('firstplan');
  });

  it('the first plan is not done while no plan was made (no prices, no run yet)', () => {
    expect(
      done({ ...ready, profileWait: false, firstPlan: false })
    ).not.toContain('firstplan');
    expect(
      startSteps({
        ...ready,
        periods: [period(6)],
        profileWait: false,
        firstPlan: false,
      }).all
    ).toBe(false);
    expect(done({ ...ready, profileWait: false, firstPlan: true })).toContain(
      'firstplan'
    );
    expect(
      done({ ...ready, profileWait: true, firstPlan: true })
    ).not.toContain('firstplan');
  });
});

describe('0.6.9: “Begin hier” stays away for a known user', () => {
  const known = {
    planSaved: true,
    roles: { grid: ref },
    days: 14,
  };
  const failed = { lastRunAt: 5, last: null, errorCode: null };

  it('while the app starts: no plan run yet, or no service yet', () => {
    expect(startHidden({ ...known, status: null })).toBe(true);
    const start = { lastRunAt: null, last: null };
    expect(startHidden({ ...known, status: start })).toBe(true);
    // Also without one worked-out day: the steps were done.
    expect(startHidden({ ...known, days: 0, status: start })).toBe(true);
  });

  it('runs that make no plan after a restart, or the app on Uit', () => {
    expect(startHidden({ ...known, status: failed })).toBe(true);
    expect(
      startHidden({ ...known, status: { ...failed, errorCode: 'no_prices' } })
    ).toBe(true);
    // Prices that fail to come later on, after a plan of this start: the
    // price formula was set long ago all the same.
    const late = { ...failed, last: {}, errorCode: 'no_prices' };
    expect(startHidden({ ...known, status: late })).toBe(true);
    expect(startHidden({ ...known, days: 0, status: late })).toBe(false);
    // A plan again: the card with its answer is back.
    expect(startHidden({ ...known, status: { ...failed, last: {} } })).toBe(
      false
    );
  });

  it('a new user keeps it', () => {
    for (const status of [null, { lastRunAt: null, last: null }, failed]) {
      expect(startHidden({ ...known, planSaved: false, status })).toBe(false);
      expect(startHidden({ ...known, roles: null, status })).toBe(false);
      expect(startHidden({ ...known, roles: { grid: [] }, status })).toBe(
        false
      );
    }
    expect(startHidden({ ...known, days: 0, status: failed })).toBe(false);
    expect(
      startHidden({
        ...known,
        status: { ...failed, errorCode: 'profile_wait' },
      })
    ).toBe(false);
  });
});
