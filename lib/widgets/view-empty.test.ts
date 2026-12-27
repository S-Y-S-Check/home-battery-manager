import { describe, expect, it } from 'vitest';
import { localTime, type PlanResult } from '../ems/planner';
import type { NowReading, ShadowStatus } from '../ems/shadow';
import { batteryMix } from '../view/mix';
import { planMatch, selfEmpty } from '../view/now-match';
import {
  batteryMatch,
  batteryWidget,
  energyMix,
  energyWidget,
  type WidgetInput,
} from './view';

/**
 * 0.5.5: self-consumption with an empty battery means
 * standing still (the widget "Thuisaccu nu" says = or ≠ by that), and
 * "Energie nu" gets where the battery's power went today.
 */

const NOW = Date.parse('2026-12-18T21:10:00Z');

function input(
  soc: number,
  now: Partial<NowReading>,
  lang: 'nl' | 'en' = 'nl'
): WidgetInput {
  return {
    lang,
    nowMs: NOW,
    timeZone: 'Europe/Amsterdam',
    status: {
      last: { a0: 'SELF', soc0: soc, soc, res: 0, min: 10 },
      plan: {
        rows: [],
        blocks: [
          {
            a: 'SELF',
            date: '2026-12-18',
            startHm: '22:00',
            endHm: '05:30',
            n: 30,
            avgPrice: 0.3,
            socEnd: 10,
          },
        ],
      } as unknown as PlanResult,
      steer: { mode: 'shadow' },
    } as unknown as ShadowStatus,
    now: {
      at: NOW,
      socPct: soc,
      batteryW: 0,
      socketW: 25,
      p1W: 549,
      pvAcW: 0,
      pvDcW: 0,
      houseW: 524,
      ...now,
    } as NowReading,
    measured: [],
    evaluation: [],
    solar: null,
    solarMeasuredKwh: null,
  };
}

describe('selfEmpty and planMatch', () => {
  const base = { kind: 'self' as const, gridW: 549, minPct: 10 };

  it('at the lower limit or 1 % above it, standing still: empty', () => {
    expect(selfEmpty({ ...base, w: 25, socPct: 10 })).toBe(true);
    expect(selfEmpty({ ...base, w: 25, socPct: 11 })).toBe(true);
    expect(selfEmpty({ ...base, w: 25, socPct: 12 })).toBe(false);
    // Without a reading the charge decides.
    expect(selfEmpty({ ...base, w: null, socPct: 10 })).toBe(true);
  });

  it('delivering: never empty (review); charging: only from the grid', () => {
    // A battery that delivers is not empty: the % is rounded.
    expect(selfEmpty({ ...base, w: -300, socPct: 10 })).toBe(false);
    expect(selfEmpty({ ...base, w: -300, socPct: 9 })).toBe(false);
    expect(selfEmpty({ ...base, w: -300, socPct: 11 })).toBe(false);
    expect(selfEmpty({ ...base, w: 800, socPct: 10 })).toBe(true);
    expect(selfEmpty({ ...base, w: 600, gridW: -20, socPct: 10 })).toBe(false);
    expect(selfEmpty({ ...base, w: 600, gridW: null, socPct: 10 })).toBe(false);
  });

  it('another kind, or no charge or limit: never', () => {
    expect(selfEmpty({ ...base, kind: 'hold', w: 0, socPct: 10 })).toBe(false);
    expect(selfEmpty({ ...base, kind: null, w: 0, socPct: 10 })).toBe(false);
    expect(selfEmpty({ ...base, w: 0, socPct: null })).toBe(false);
    expect(selfEmpty({ ...base, w: 0, socPct: 10, minPct: null })).toBe(false);
  });

  it('only standing still is the same', () => {
    expect(planMatch({ ...base, w: 25, socPct: 10 })).toEqual({
      does: 'idle',
      w: 25,
      same: true,
      empty: true,
    });
    // Delivering at the limit: self-consumption, = as in 0.5.4.
    expect(planMatch({ ...base, w: -300, socPct: 10 })).toEqual({
      does: 'gives',
      w: -300,
      same: true,
      empty: false,
    });
    // To the grid at the limit: ≠, as nowMatch.
    expect(planMatch({ ...base, w: -300, gridW: -200, socPct: 10 })?.same).toBe(
      false
    );
    expect(planMatch({ ...base, w: 800, socPct: 10 })).toEqual({
      does: 'takes',
      w: 800,
      same: false,
      empty: true,
    });
    // Not empty: as nowMatch (delivering while the house takes from the grid).
    expect(planMatch({ ...base, w: -300, socPct: 40 })).toEqual({
      does: 'gives',
      w: -300,
      same: true,
      empty: false,
    });
    expect(planMatch({ ...base, w: null, socPct: 10 })).toBeNull();
  });
});

describe('0.6.7: storing the sun while the plan holds', () => {
  const holds = (sun?: object, lang: 'nl' | 'en' = 'nl') => {
    const i = input(50, { socketW: 540, p1W: 3 }, lang);
    const st = i.status as unknown as {
      plan: { blocks: Array<{ a: string }> };
      steer: object;
    };
    st.plan.blocks[0]!.a = 'HOLD';
    st.steer = {
      mode: 'live',
      live: { active: true },
      ...(sun ? { sun } : {}),
    };
    return batteryMatch(i);
  };
  it('is what the plan wants, not a difference', () => {
    for (const sun of [
      undefined,
      { phase: 'back', paper: false },
      { phase: 'on', paper: true },
    ]) {
      expect(holds(sun)?.text).not.toContain('zon');
    }
    expect(holds({ phase: 'on', paper: false })).toEqual({
      same: true,
      text: 'gelijk: wacht, maar slaat zon op die over is',
    });
    expect(holds({ phase: 'on', paper: false }, 'en')?.text).toBe(
      'same: holds, but stores the sun that is left over'
    );
  });
});

describe('Peak shaving holds the charging back', () => {
  const charges = (
    shave: object | null,
    w: number,
    lang: 'nl' | 'en' = 'nl'
  ) => {
    const i = input(50, { socketW: w, batteryW: w, p1W: 2760 }, lang);
    const st = i.status as unknown as {
      plan: { blocks: Array<{ a: string }> };
      steer: object;
    };
    st.plan.blocks[0]!.a = 'G2400';
    st.steer = {
      mode: 'live',
      live: { active: true },
      ...(shave ? { shave } : {}),
    };
    return batteryMatch(i);
  };
  const cap = { on: true, paper: false, cap: { w: 0, sinceMs: 0, topW: 2737 } };
  it('is what the app asks, not a difference', () => {
    expect(charges(null, 20)?.same).toBe(false);
    expect(charges({ ...cap, paper: true }, 20)?.same).toBe(false);
    expect(charges({ ...cap, cap: null }, 20)?.same).toBe(false);
    for (const w of [20, 487]) {
      expect(charges(cap, w)).toEqual({
        same: true,
        text: 'gelijk: laadt minder door jouw grens',
      });
    }
    expect(charges(cap, 20, 'en')?.text).toBe(
      'same: charges less due to your limit'
    );
    expect(charges(cap, -400)?.same).toBe(false);
  });
});

describe('asked to charge and nearly full: it may pause (0.6.9)', () => {
  const at = (
    soc: number,
    now: Partial<NowReading>,
    mode = 'live',
    lang: 'nl' | 'en' = 'nl'
  ) => {
    const i = input(soc, { p1W: 600, ...now }, lang);
    const st = i.status as unknown as {
      plan: { blocks: Array<{ a: string }> };
      steer: object;
    };
    st.plan.blocks[0]!.a = 'G2400';
    st.steer = { mode, live: { active: mode === 'live' } };
    return batteryMatch(i);
  };
  it('is what the app asks, not a difference', () => {
    expect(at(92, { socketW: 36 })).toEqual({
      same: true,
      text: 'gelijk: bijna vol, wacht even',
    });
    expect(at(92, { socketW: 36 }, 'live', 'en')?.text).toBe(
      'same: nearly full, pauses'
    );
    expect(at(92, { socketW: -300, pvDcW: 310 })?.same).toBe(true);
    expect(at(92, { socketW: 590 })?.text).toBe(
      'gelijk: de accu doet dit nu ook'
    );
    for (const not of [
      at(89, { socketW: 36 }),
      at(92, { socketW: -300 }),
      at(92, { socketW: 36 }, 'shadow'),
    ]) {
      expect(not?.same).toBe(false);
    }
  });
});

describe('the widget Thuisaccu nu at 10 % (18-12)', () => {
  it('standing still: gelijk, the battery is empty', () => {
    expect(batteryMatch(input(10, {}))).toEqual({
      same: true,
      text: 'gelijk: de accu is leeg en staat stil',
    });
    expect(batteryMatch(input(10, {}, 'en'))?.text).toBe(
      'same: the battery is empty and idle'
    );
  });

  it('0.6.3: 52 W of stand-by at the limit: gelijk, own use', () => {
    for (const batteryW of [0, 30]) {
      const w = batteryWidget(input(10, { socketW: 52, batteryW }));
      expect(w.match).toEqual({
        same: true,
        text: 'gelijk: de accu is leeg en staat stil',
      });
      expect(w.batteryText).toBe('eigen verbruik');
    }
    const c = batteryWidget(input(10, { socketW: 140, batteryW: 90 }));
    expect(c.batteryText).toBe('laadt');
    expect(c.match).toEqual({
      same: false,
      text: 'anders: de accu laadt 140 W',
    });
    expect(
      batteryWidget(input(20, { socketW: 140, batteryW: 90 })).batteryText
    ).toBe('laadt');
  });

  it('delivering at the limit: gelijk, as in 0.5.4 (review)', () => {
    expect(batteryMatch(input(10, { socketW: -300, p1W: 220 }))).toEqual({
      same: true,
      text: 'gelijk: de accu doet dit nu ook',
    });
  });

  it('charging from the grid at the limit: anders', () => {
    expect(batteryMatch(input(10, { socketW: 800, p1W: 1330 }))).toEqual({
      same: false,
      text: 'anders: de accu laadt 800 W',
    });
  });

  it('above the limit: as before', () => {
    expect(batteryMatch(input(40, { socketW: -300 }))).toEqual({
      same: true,
      text: 'gelijk: de accu doet dit nu ook',
    });
  });
});

describe('Energie nu: where the battery’s power went today', () => {
  const flows = [
    { from: 'battery' as const, to: 'house', w: 6260 },
    { from: 'battery' as const, to: 'grid', w: 330 },
    { from: 'grid' as const, to: 'house', w: 2030 },
  ];

  it('a third set of parts, house and grid', () => {
    expect(energyMix(flows)?.battery).toEqual(batteryMix(flows));
    expect(batteryMix(flows).map(p => [p.key, p.pct])).toEqual([
      ['house', 95],
      ['grid', 5],
    ]);
    expect(batteryMix([{ from: 'sun', to: 'grid', w: 40 }])).toEqual([]);
  });

  it('today’s kWh by the meter when the flows follow it', () => {
    const i = input(10, {});
    const today = {
      quarters: 38,
      sunKwh: 0.48,
      sunAcKwh: 0.36,
      sunDcKwh: 0.12,
      importKwh: 5.63,
      exportKwh: 0.05,
      houseKwh: 9.03,
      batteryInKwh: 3.5,
      batteryOutKwh: 6.59,
      sunToBatteryKwh: 0,
      flows,
      selfPct: 77,
      sunUsedPct: 100,
      salderingEur: null,
      meter: { importKwh: 5.53, exportKwh: 0.33, houseKwh: 8.65 },
      flowsByMeter: true,
    };
    const w = energyWidget({ ...i, status: { ...i.status!, today } });
    expect(w.today).toMatchObject({
      houseKwh: 8.65,
      importKwh: 5.53,
      exportKwh: 0.33,
    });
    expect(w.todayMix?.battery?.map(p => p.v)).toEqual([6260, 330]);
  });
});

describe('P20: the widget says "leeg" and “leeg om” as the page', () => {
  it('at the limit with the cells still: leeg (minimum bereikt), grey', () => {
    const w = batteryWidget(input(10, {}));
    expect(w.action).toMatchObject({
      code: 'h',
      text: 'leeg (minimum bereikt)',
      until: '05:30',
    });
    expect(batteryWidget(input(10, {}, 'en')).action!.text).toBe(
      'empty (minimum reached)'
    );
  });

  // It said "leeg (minimum bereikt) tot 24:00" of a day on which the sun fills
  // it from 08:00 on.
  it('empty until the own sun fills it, not until the end of the block', () => {
    const i = input(10, {});
    const st = i.status as unknown as {
      plan: { blocks: Array<{ n: number }>; rows: unknown[] };
    };
    const n = st.plan.blocks[0]!.n;
    const rows = (from: number, up: number): unknown[] =>
      Array.from({ length: n }, (_, k) => ({
        t: i.nowMs + k * 900_000,
        a: 'SELF',
        soc: k < from ? 10 : Math.min(98, 10 + up * (k - from + 1)),
      }));
    const at = (k: number): string =>
      new Intl.DateTimeFormat('en-GB', {
        timeZone: i.timeZone,
        hour: '2-digit',
        minute: '2-digit',
      }).format(i.nowMs + k * 900_000);
    expect(n).toBeGreaterThan(14);
    st.plan.rows = rows(8, 4);
    expect(batteryWidget(i).action).toMatchObject({
      text: 'leeg (minimum bereikt)',
      until: at(8),
    });
    // A bit of sun that hardly fills it: empty all the time, as before.
    st.plan.rows = rows(n - 3, 0.5);
    expect(batteryWidget(i).action!.until).toBe('05:30');
  });

  it('still delivering at the limit: self-consumption as before', () => {
    const w = batteryWidget(
      input(10, { socketW: -300, batteryW: -320, p1W: 220 })
    );
    expect(w.action).toMatchObject({
      code: 's',
      text: 'zelfconsumptie',
      until: '05:30',
    });
  });

  it('empty within the block: the time from the counted charge', () => {
    const i = input(20, { socketW: -620, batteryW: -650, p1W: 20 });
    const st = i.status as unknown as {
      socEst: number;
      highSinceEmpty: boolean | null;
      plan: { rows: unknown[] };
    };
    st.socEst = 14.1;
    // From 22:10 local, 2,3 % per quarter from the shown 20 %.
    st.plan.rows = Array.from({ length: 12 }, (_, k) => ({
      t: (Date.parse('2026-12-18T21:00:00Z') + k * 900_000) / 1000,
      a: 'SELF',
      soc: Math.max(10, 20 - 2.3 * (k + 1)),
    }));
    expect(batteryWidget(i).action).toMatchObject({
      code: 's',
      text: 'zelfconsumptie tot ± 22:30, dan leeg',
      until: null,
    });
    expect(batteryWidget({ ...i, lang: 'en' }).action!.text).toBe(
      'self-consumption until about 22:30, then empty'
    );
    // Without a counted charge: from the shown charge, later.
    st.socEst = null as unknown as number;
    for (const high of [null, false]) {
      st.highSinceEmpty = high;
      expect(batteryWidget(i).action!.text).toBe(
        'zelfconsumptie tot ± 23:15, dan leeg'
      );
    }
    // 0.6.7: above 80 % since it was last empty: it goes on longer.
    st.highSinceEmpty = true;
    expect(batteryWidget(i).action).toMatchObject({
      code: 's',
      text: 'zelfconsumptie, niet eerder leeg dan ± 23:15',
      until: null,
    });
    expect(batteryWidget({ ...i, lang: 'en' }).action!.text).toBe(
      'self-consumption, not empty before about 23:15'
    );
  });

  it('the time of empty only while the app steers or the battery delivers (P20)', () => {
    // In Schaduw the battery stands still (Sunpura AI holds it): the plan
    // need not be followed, so no "dan leeg" time.
    const i = input(20, { socketW: 25, batteryW: 0, p1W: 549 });
    const st = i.status as unknown as {
      plan: { rows: unknown[] };
      steer: unknown;
    };
    st.plan.rows = Array.from({ length: 12 }, (_, k) => ({
      t: (Date.parse('2026-12-18T21:00:00Z') + k * 900_000) / 1000,
      a: 'SELF',
      soc: Math.max(10, 20 - 2.3 * (k + 1)),
    }));
    expect(batteryWidget(i).action).toMatchObject({
      code: 's',
      text: 'zelfconsumptie',
      until: '05:30',
    });
    // 0.6.7: only passing the own sun on does not empty it either.
    const sun = { ...i.now!, socketW: -204, batteryW: 4, pvDcW: 215 };
    expect(batteryWidget({ ...i, now: sun }).action!.text).toBe(
      'zelfconsumptie'
    );
    const gives = { ...sun, batteryW: -210 };
    expect(batteryWidget({ ...i, now: gives }).action!.text).toContain('23:15');
    // Live and the app steers: the time again.
    st.steer = { mode: 'live', live: { active: true } };
    expect(batteryWidget(i).action!.text).toBe(
      'zelfconsumptie tot ± 23:15, dan leeg'
    );
    // Live chosen but waiting (its lock closed): not steering, so none.
    st.steer = { mode: 'live', live: { active: false } };
    expect(batteryWidget(i).action!.text).toBe('zelfconsumptie');
  });
});

describe('0.7.2: what the battery drawn in the widget shows', () => {
  // The plan gives until the lower limit, from the charge of now.
  const gives = (soc: number): WidgetInput => {
    const i = input(soc, { socketW: -620, batteryW: -650, p1W: 20 });
    (i.status as unknown as { plan: { rows: unknown[] } }).plan.rows =
      Array.from({ length: 48 }, (_, k) => ({
        t: (Date.parse('2026-12-18T21:00:00Z') + k * 900_000) / 1000,
        a: 'SELF',
        soc: Math.max(10, soc - 2.3 * (k + 1)),
      }));
    return i;
  };

  it('grey is empty now, not "tot ± 07:15, dan leeg"', () => {
    for (const soc of [100, 60, 14]) {
      const w = batteryWidget(gives(soc));
      expect(w.action!.text, String(soc)).toMatch(/dan leeg$/);
      expect(w.empty, String(soc)).toBe(false);
    }
    expect(batteryWidget(input(10, {})).empty).toBe(true);
    // It still gives: the last % is rounded.
    expect(batteryWidget(gives(10)).empty).toBe(false);
  });

  it('at the lower limit it is grey whatever the plan says', () => {
    const i = input(10, {});
    i.status!.plan!.blocks[0]!.a = 'HOLD';
    expect(batteryWidget(i).empty).toBe(true);
    i.status!.plan = null;
    expect(batteryWidget(i).empty).toBe(true);
    expect(batteryWidget({ ...i, status: null }).empty).toBe(false);
  });

  it('the sign in its head is what it does, not what the plan says', () => {
    expect(batteryWidget(gives(60)).does).toBe('gives');
    const takes = input(60, { socketW: 2010, batteryW: 1950, p1W: 2600 });
    expect(batteryWidget(takes).does).toBe('takes');
    expect(batteryWidget(input(60, {})).does).toBe('idle');
    expect(batteryWidget({ ...input(60, {}), now: null }).does).toBeNull();
  });

  it('no contact: what it shows is of an earlier moment', () => {
    const i = input(60, {});
    expect(batteryWidget(i).away).toBe(false);
    const batteryAway = {
      old: false,
      sinceMs: NOW - 3_600_000,
      chargesW: null,
    };
    expect(batteryWidget({ ...i, now: { ...i.now!, batteryAway } }).away).toBe(
      true
    );
  });

  // It said "gelijk: de accu doet dit nu ook" of a battery nobody could reach.
  it('no contact: since when, and only what its own plug measures', () => {
    const i = gives(60);
    const seen = (away: object, more: Partial<WidgetInput> = {}) =>
      batteryWidget({
        ...i,
        now: {
          ...i.now!,
          houseW: 900,
          pvAcW: 40,
          pvDcW: 155,
          batteryAway: {
            old: false,
            sinceMs: NOW - 3_600_000,
            chargesW: null,
            ...away,
          },
        },
        ...more,
      });
    const w = seen({});
    const hm = (ms: number): string => localTime(ms, i.timeZone).hm;
    expect(w.match).toEqual({
      same: false,
      away: true,
      text: `geen contact sinds ${hm(NOW - 3_600_000)}`,
    });
    // Nor its power of then, what the house uses with it, or its own sun.
    expect([w.batteryW, w.batteryText, w.houseW, w.solarW]).toEqual([
      null,
      '',
      null,
      40,
    ]);
    expect(w.gridW).toBe(i.now!.p1W);
    const plug = seen({ plugW: -800 });
    expect([plug.batteryW, plug.batteryText, plug.houseW]).toEqual([
      -800,
      'levert',
      900,
    ]);
    // "Energie nu" draws no stream to or from it either.
    const energy = (plugW: number | null) =>
      energyWidget({
        ...i,
        now: {
          ...i.now!,
          houseW: 900,
          batteryAway: { old: false, sinceMs: null, chargesW: null, plugW },
        },
      });
    const none = energy(null);
    expect([none.batteryW, none.houseW]).toEqual([null, null]);
    expect(none.flows.some(f => f.from === 'battery')).toBe(false);
    expect(energy(-800).flows).toContainEqual({
      from: 'battery',
      to: 'house',
      w: 800,
    });
    // Since another day, since nobody knows, and in English.
    expect(seen({ sinceMs: NOW - 30 * 3_600_000 }).match!.text).toMatch(
      /^geen contact sinds \d\d-\d\d \d\d:\d\d$/
    );
    expect(seen({ sinceMs: null }).match!.text).toBe('geen contact');
    expect(seen({}, { lang: 'en' }).match!.text).toMatch(
      /^no contact since \d\d:\d\d$/
    );
  });

  it('which battery it is comes from the app, and whether there are more', () => {
    const i = input(60, {});
    expect(batteryWidget(i)).toMatchObject({ shape: null, more: false });
    const shape = { model: 'S2400', name: 'S2400', units: 3 };
    expect(batteryWidget({ ...i, shape }).shape).toEqual(shape);
    const batteries = [{}, {}] as unknown as NonNullable<
      NowReading['batteries']
    >;
    const two = { ...i, now: { ...i.now!, batteries } };
    expect(batteryWidget(two).more).toBe(true);
    batteries.pop();
    expect(batteryWidget(two).more).toBe(false);
  });
});
