import { describe, expect, it } from 'vitest';
import {
  batteryWatchStep,
  emptyText,
  mayRest,
  readBatteryWatch,
  type BatteryWatch,
} from './battery-watch';
import {
  chooseEmptyCharge,
  emptyChargeDue,
  emptyChargeStep,
  emptyChargeText,
  emptyNothingText,
  emptyQuarters,
  emptyWaitText,
  planInstead,
  planSoon,
  readEmptyBlock,
  readEmptyCharge,
  tonightHelps,
  type EmptyBlock,
  type EmptyChoice,
  type EmptyChoiceInput,
  type EmptyDue,
  type EmptyLook,
} from './empty-charge';
import { guardCheck, type GuardInput, type GuardState } from './guard';
import { localTime } from './planner';
import { constraintsFor, EMPTY_SCHEDULE } from './schedule';
import { tonightSpan, withTonight } from './tonight';

/**
 * An empty battery gets a little (0.6.9), since 0.7.1 within a day (owner,
 * 25-12-2026).
 */

const AMS = 'Europe/Amsterdam';
const MIN = 60_000;
const HOUR = 60 * MIN;
const Q = 15 * MIN;
const NOW = Date.parse('2026-12-23T21:01:00+01:00');
const row = (t: number, a = 'SELF', soc = 10) => ({ t, a: a as never, soc });
const ahead = (hours: number, over: (t: number) => object = () => ({})) =>
  Array.from({ length: hours * 4 }, (_, i) => {
    const t = NOW - (NOW % Q) + i * Q;
    return { ...row(t), ...over(t) };
  });

describe('when: empty for 12 hours, and nothing to come within 24', () => {
  const due = (
    hours: number,
    rows = ahead(27),
    watch: Partial<BatteryWatch> = {},
    soc = 10,
    floorPct = 10
  ) =>
    emptyChargeDue({
      watch: { at: NOW, drained: NOW - hours * HOUR, ...watch },
      nowMs: NOW,
      soc,
      floorPct,
      capKwh: 7.2,
      rows,
    });
  const from = (h: number, row0: object) =>
    ahead(27, t => (t >= NOW + h * HOUR ? row0 : {}));

  it('from 12 hours on, and over before the 24 hours are', () => {
    expect(due(11.99)).toBeNull();
    expect(due(12)).toEqual({ byMs: NOW + 12 * HOUR, sunMs: null });
    expect(due(20)).toEqual({ byMs: NOW + 4 * HOUR, sunMs: null });
    expect(due(20, ahead(27), { drained: undefined })).toBeNull();
  });

  it('waits for a charge that begins in time, not for a later one', () => {
    const at = (h: number) => from(h, { a: 'G2400', soc: 40 });
    expect(due(14, at(1))).toBeNull();
    expect(due(14, at(9.7))).toBeNull();
    // 0.7.0 waited for this one too: it begins 24.5 hours after it was empty.
    expect(due(14, at(10.5))).toEqual({ byMs: NOW + 10 * HOUR, sunMs: null });
    // A quarter at 600 W is no charge.
    const little = ahead(27, t =>
      t >= NOW + HOUR
        ? { a: t < NOW + 1.3 * HOUR ? 'G600' : 'SELF', soc: 12 }
        : {}
    );
    expect(due(14, little)).not.toBeNull();
  });

  it('too late already: only a charge within the hour is waited for', () => {
    const at = (h: number) => from(h, { a: 'G2400', soc: 40 });
    expect(due(29, at(0.7))).toBeNull();
    expect(due(29, at(1.5))).toEqual({ byMs: NOW - 5 * HOUR, sunMs: null });
  });

  it('0.7.2: 30 hours after it was empty nothing is waited for any more', () => {
    // A plan that every time charges in a moment, and never does. Decided 45
    // minutes sooner, so that it is charging by then.
    const soon = from(0.7, { a: 'G2400', soc: 40 });
    const now_ = from(0, { a: 'G2400', soc: 40 });
    const over = { byMs: NOW - 5.3 * HOUR, sunMs: null };
    expect(due(29.2, soon)).toBeNull();
    expect(due(29.3, soon)).toEqual(over);
    expect(due(29.3, now_)).toEqual(over);
    // What it does counts: it charges now, or was only just told to.
    const watch = { at: NOW, drained: NOW - 29.3 * HOUR };
    const i = { watch, nowMs: NOW, soc: 10, floorPct: 10, capKwh: 7.2 };
    expect(emptyChargeDue({ ...i, rows: now_, busy: true })).toBeNull();
    // Without a plan there is nobody to ask it, as before.
    expect(due(40, [])).toBeNull();
    // Live came later: 6 hours for the plan, from then on.
    const off = (h: number) => ({ off: NOW - h * HOUR });
    expect(due(40, soon, off(5.9))).toBeNull();
    expect(due(40, soon, off(6.1))).not.toBeNull();
  });

  it('says when the plan expects the sun, as long as that is in time', () => {
    const sun = (h: number) => from(h, { soc: 14 });
    const t = NOW - (NOW % Q) + 9 * HOUR + Q;
    expect(due(14, sun(9))).toEqual({ byMs: NOW + 10 * HOUR, sunMs: t });
    expect(due(14, sun(10.5))!.sunMs).toBeNull();
    expect(due(30, sun(0.5))!.sunMs).toBeNull();
    // Two percent is no charge; nor what is in it already.
    expect(due(14, from(1, { soc: 12 }))!.sunMs).toBeNull();
    expect(due(14, from(0, { soc: 12 }), {}, 12)!.sunMs).toBeNull();
  });

  it('a plan that knows nothing says nothing', () => {
    expect(due(90, [])).toBeNull();
  });

  it('what it shows above empty lasts for as long as it needs itself', () => {
    // 17 %: 0.5 kWh above its limit, 33.6 hours at 15 W.
    expect(due(45.5, ahead(27), {}, 17)).toBeNull();
    const { byMs } = due(45.7, ahead(27), {}, 17)!;
    expect((byMs - NOW) / HOUR).toBeCloseTo(24 - 45.7 + 33.6, 6);
    // One or two percent may be a bit of sun: that counts for nothing.
    expect(due(12, ahead(27), {}, 12)).not.toBeNull();
    expect(due(26.3, ahead(27), {}, 13)).toBeNull();
    expect(due(26.5, ahead(27), {}, 13)).not.toBeNull();
  });

  it('after a battery that took nothing: a day of rest, then the cheapest', () => {
    const tried = (h: number) => due(40, ahead(27), { tried: NOW - h * HOUR });
    expect(tried(23.9)).toBeNull();
    expect(tried(24)).toEqual({ byMs: NOW + 12 * HOUR, sunMs: null });
  });

  it('the app could not ask it: again after two hours', () => {
    const missed = (h: number) =>
      due(20, ahead(27), { missed: NOW - h * HOUR });
    expect(missed(1.9)).toBeNull();
    expect(missed(2)).toEqual({ byMs: NOW + 4 * HOUR, sunMs: null });
  });

  it('never two within 20 hours, and the second within a day all the same', () => {
    const last = (h: number, empty: number) =>
      due(empty, ahead(27), { topped: NOW - h * HOUR });
    // The house used it in an hour and a half.
    expect(last(19.9, 18.4)).toBeNull();
    expect(last(20, 18.5)).toEqual({ byMs: NOW + 5.5 * HOUR, sunMs: null });
    // It never showed on the battery: the count did not start again.
    expect(last(20, 40)).toEqual({ byMs: NOW + 4 * HOUR, sunMs: null });
  });

  it('one that brought little: the next as soon as that is used up', () => {
    // 150 Wh (the cold, a busy group) is 10 hours at 15 W.
    const last = (h: number, brought?: number) =>
      due(40, ahead(27), { topped: NOW - h * HOUR, brought });
    expect(last(9.9, 150)).toBeNull();
    expect(last(10, 150)).toEqual({ byMs: NOW + 4 * HOUR, sunMs: null });
    expect(last(19.9, 500)).toBeNull();
    expect(last(19.9)).toBeNull(); // not measured: like a whole one
  });

  it('was not empty when it still gave the house something', () => {
    const gave = (h: number) =>
      due(80, ahead(27), { up: 1, gave: NOW - h * HOUR }, 17);
    expect(gave(0)).toBeNull();
    expect(gave(11.9)).toBeNull();
    expect(gave(12)).toEqual({ byMs: NOW + 12 * HOUR, sunMs: null });
    expect(gave(40)!.byMs).toBe(NOW - 16 * HOUR);
  });

  it('counts from 12 % at most, whatever the lower limit is', () => {
    expect(due(14, ahead(27), {}, 12, 20)).not.toBeNull();
    // The plan never goes below the limit: that is no sun.
    const rows = ahead(27, () => ({ soc: 20 }));
    expect(due(14, rows, {}, 12, 20)!.sunMs).toBeNull();
    // At its limit of 20 % it lasts for days.
    expect(due(48, rows, {}, 20, 20)).toBeNull();
  });
});

describe('0.7.2: the plan itself charges soon after it', () => {
  const S = NOW - (NOW % Q) + Q; // the small charge could begin at 21:15
  /** The plan charges from `h` hours after S on, `kwh` in all. */
  const plan = (h: number, kwh = 5, a = 'G2400', per = 0.55) => {
    let soc = 10;
    let left = kwh;
    return ahead(27, t => {
      const g = t >= S + h * HOUR && left > 1e-9;
      const x = g ? Math.min(per, left) : 0;
      left -= x;
      soc += (x / 7.2) * 100;
      return { a: g ? a : 'SELF', soc: Math.round(soc * 10) / 10 };
    });
  };
  const soon = (
    rows: EmptyDue['rows'],
    o: Partial<EmptyDue> & { hours?: number; mine?: number[] } = {},
    watch: Partial<BatteryWatch> = {}
  ) => {
    const { hours = 22, mine, ...rest } = o;
    const i = { nowMs: NOW, soc: 10, floorPct: 10, capKwh: 7.2, rows, ...rest };
    const drained = NOW - hours * HOUR;
    return planSoon({ ...i, watch: { at: NOW, drained, ...watch } }, S, mine);
  };
  const at = (h: number, wait = true) => ({ startMs: S + h * HOUR, wait });

  it('within 6 hours after it: it stays away', () => {
    expect(soon(plan(4))).toEqual(at(4));
    expect(soon(plan(6))).toEqual(at(6));
    expect(soon(plan(6.25))).toBeNull();
    expect(soon(plan(99))).toBeNull();
    expect(soon([])).toBeNull();
    // Not of a battery that is not empty.
    expect(soon(plan(4), {}, { drained: undefined })).toBeNull();
  });

  it('only for a real block, that brings as much as the small one', () => {
    expect(soon(plan(4, 0.4))).toBeNull();
    // 0.25 now and 0.25 an hour later is no block either.
    const twice = plan(3, 0.25).map((r, k) => {
      const later = plan(4, 0.25)[k]!;
      return later.a === 'SELF' ? r : { ...later, soc: later.soc + 3.5 };
    });
    expect(twice.filter(r => r.a !== 'SELF')).toHaveLength(2);
    expect(soon(twice)).toBeNull();
    // Slowly counts too, once it is enough: a busy group, the cold.
    expect(soon(plan(4, 1, 'G600', 0.14))).toEqual(at(4));
    // The sun is no charge from the grid.
    expect(soon(plan(4, 5, 'SELF'))).toBeNull();
    // In a big battery it has to be 3 % as well: less is no charge to the
    // count, and it would be charged once more right after it.
    expect(soon(plan(4, 0.5), { capKwh: 30 })).not.toBeNull();
    const big = plan(4, 0.5).map(r => ({ ...r, soc: 10 + (r.soc - 10) / 4 }));
    expect(soon(big, { capKwh: 28.8 })).toBeNull();
  });

  it('the quarters of the small charge itself do not count', () => {
    const rows = plan(0, 0.55, 'G1200', 0.275);
    const mine = emptyQuarters(rows, k => rows[k]!.t === S);
    expect(mine).toEqual([S, S + Q]);
    expect(soon(rows)).toEqual(at(0));
    expect(soon(rows, { mine })).toBeNull();
    // Another block after it does.
    const both = plan(3).map((r, k) => {
      const more = rows[k]!.soc - 10;
      return r.t < S + HOUR ? rows[k]! : { ...r, soc: r.soc + more };
    });
    expect(soon(both, { mine })).toEqual(at(3));
  });

  it('one that is set stays, unless the plan charges after it', () => {
    const small = plan(0, 0.55, 'G1200', 0.275);
    const mine = [S, S + Q];
    const with_ = (h: number) =>
      plan(h).map((r, k) => (mine.includes(r.t) ? small[k]! : r));
    const block: EmptyBlock = {
      id: 'e1',
      block: {
        days: [],
        date: '2026-12-23',
        from: '21:15',
        to: '21:45',
        action: { kind: 'charge', w: 1200 },
      },
      atMs: NOW - HOUR,
      w: 1200,
      endSoc: null,
      soc0: 10,
    };
    const goes = (
      h: number,
      over: Partial<EmptyBlock> = {},
      watch: Partial<BatteryWatch> = {},
      nowMs = NOW
    ) =>
      planInstead(
        { ...block, ...over },
        {
          watch: { at: NOW, drained: NOW - 22 * HOUR, ...watch },
          nowMs,
          soc: 10,
          floorPct: 10,
          capKwh: 7.2,
          rows: with_(h),
        },
        AMS,
        mine
      );
    expect(goes(3)).toBe(S + 3 * HOUR);
    expect(goes(7)).toBeNull();
    // Told before: a plan that goes to and fro does not take it away again.
    expect(goes(3, {}, { waits: NOW - HOUR })).toBeNull();
    // Not while it charges, nor from its time on.
    expect(goes(3, { begun: 1 })).toBeNull();
    expect(goes(3, {}, {}, S)).toBeNull();
    // The plan before it: it goes by itself once that charged the battery.
    const later = { ...block.block, from: '23:15', to: '23:45' };
    expect(goes(1, { block: later })).toBeNull();
  });

  it('one that began must charge it: a full group may not let it', () => {
    const now_ = plan(-0.25);
    expect(soon(now_)).toBeNull();
    expect(soon(now_, { busy: true })).toEqual(at(-0.25));
  });

  it('never so late that it is empty for longer than 30 hours', () => {
    // At 25 hours: a block 4 hours later is in time, one 5 hours later not.
    const h = (NOW - S) / HOUR + 25; // S is 25 hours after it was empty
    const from = (n: number) => soon(plan(n), { hours: h });
    expect(from(4.25)).toEqual(at(4.25));
    expect(from(4.5)).toEqual(at(4.5, false));
    // Later it does not wait at all; the plan says that it will, though.
    expect(soon(plan(1), { hours: 29.5 })).toEqual(at(1, false));
    expect(soon(plan(7), { hours: 29.5 })).toBeNull();
    // Live that came later has 6 hours for the plan, whatever went before.
    const late = (n: number, off: number) =>
      soon(plan(n), { hours: 60 }, { off: NOW - off * HOUR });
    expect(late(4, 0.1)).toEqual(at(4));
    expect(late(5.5, 0.1)).toEqual(at(5.5));
    expect(late(4, 3)).toEqual(at(4, false));
    expect(late(4, 7)).toEqual(at(4, false));
  });

  it('“Laad vannacht” within the hour: not past the 30 hours either', () => {
    const helps = (hours: number, from: string, to: string) => {
      const date = '2026-12-23';
      const action = { kind: 'charge' as const, w: 2400 };
      const block = { days: [], date, from, to, action };
      const t = { id: 't', block, atMs: NOW - HOUR, w: 2400, endSoc: null };
      const watch = { at: NOW, drained: NOW - hours * HOUR };
      const i = { watch, nowMs: NOW, soc: 10, floorPct: 10, capKwh: 7.2 };
      return tonightHelps(t, i, AMS);
    };
    // It is 21:01.
    expect(helps(26, '21:45', '23:00')).toBe(true);
    expect(helps(26, '22:15', '23:00')).toBe(false);
    expect(helps(29.4, '21:30', '23:00')).toBe(true);
    expect(helps(29.4, '21:45', '23:00')).toBe(false);
  });

  it('a battery that sinks already does not wait', () => {
    expect(soon(plan(2), { soc: 8 })).toEqual(at(2));
    expect(soon(plan(2), { soc: 7 })).toEqual(at(2, false));
  });
});

describe('the count over the days, as it is kept', () => {
  const look = (nowMs: number, over: object = {}) => ({
    nowMs,
    fresh: true,
    soc: 10,
    socketW: 25,
    cellsW: 0,
    floorPct: 10,
    rows: [],
    ...over,
  });
  const go = (hours: number, over: (h: number) => object = () => ({})) => {
    let s: BatteryWatch = {};
    for (let m = 0; m <= hours * 60; m += 5) {
      s = readBatteryWatch(
        JSON.stringify(
          batteryWatchStep(s, look(NOW + m * MIN, over(m / 60))).state
        )
      );
    }
    return s;
  };

  it('goes on below 8 %, and through a bit of sun', () => {
    expect(go(50).drained).toBe(NOW);
    expect(go(50, h => ({ soc: h > 20 ? 3 : 10 })).drained).toBe(NOW);
    expect(go(50, h => ({ soc: h % 3 > 2 ? 11 : 10 })).drained).toBe(NOW);
    // 0.7.0 began again after half an hour at 12 %: 40 hours without a charge.
    const sun = (soc: number, hours: number) => (h: number) => ({
      soc: h >= 16 && h <= 16 + hours ? soc : 10,
    });
    expect(go(50, sun(12, 5)).drained).toBe(NOW);
    expect(go(50, sun(12, 5)).empty).toBeGreaterThan(NOW + 20 * HOUR);
    // One look or two that are higher may be wrong; half an hour is not.
    expect(go(50, sun(13, 0.3)).drained).toBe(NOW);
    expect(go(50, sun(13, 0.6)).drained).toBeGreaterThan(NOW + 16 * HOUR);
  });

  it('goes on while it keeps a bit, and ends once it is really charged', () => {
    const to = (soc: number) => (h: number) => ({ soc: h < 16 ? 10 : soc });
    // Nothing is written while nothing changes.
    const kept = { drained: NOW, more: NOW + 16 * HOUR, up: 1 };
    expect(go(17, to(34))).toEqual(kept);
    expect(go(90, to(34))).toEqual(kept);
    expect(go(16.4, to(35)).drained).toBe(NOW);
    expect(go(16.5, to(35))).toEqual({});
  });

  it('0.7.2: knows since when the app is to charge it', () => {
    const t = (h: number) => NOW + h * HOUR;
    // Shadow for 20 hours, then Live.
    const paper = (h: number) => (h < 20 ? { offMs: t(h) } : {});
    expect(go(19, paper).off).toBeCloseTo(t(19), -3);
    const s = go(30, paper);
    expect(s.off).toBeGreaterThan(t(19.8));
    expect(s.off).toBeLessThan(t(20));
    expect(s.drained).toBe(NOW);
    // Live all the time: nothing is kept, also not of an older version.
    expect(go(30).off).toBeUndefined();
    // Off before it was empty has nothing to do with it.
    expect(go(30, () => ({ offMs: t(-1) })).off).toBeUndefined();
    // Really charged: gone. A clock that was wrong: gone too.
    const charged = (h: number) => ({ ...paper(h), soc: h < 25 ? 10 : 60 });
    expect(go(30, charged)).toEqual({});
    const wrong = { drained: NOW, off: t(5) };
    expect(batteryWatchStep(wrong, look(t(1))).state.off).toBeUndefined();
  });

  it('0.7.2: remembers that it told to wait, until it is charged', () => {
    const told: BatteryWatch = { drained: NOW, waits: NOW + 25 * HOUR };
    const after = (l: object) =>
      readBatteryWatch(
        JSON.stringify(batteryWatchStep(told, look(NOW + 28 * HOUR, l)).state)
      ).waits;
    expect(after({})).toBe(told.waits);
    expect(after({ fresh: false })).toBe(told.waits);
    expect(after({ charged: 'took' })).toBeUndefined();
    // Shadow in between: Live that is switched on again says it again.
    expect(after({ offMs: NOW + 27 * HOUR })).toBeUndefined();
    expect(after({ offMs: NOW - HOUR })).toBe(told.waits);
    // The plan charged it and the house used that: another time empty.
    let s = told;
    for (let m = 0; m <= 90; m += 5) {
      const soc = m < 45 ? 40 : 10;
      s = batteryWatchStep(s, look(NOW + 28 * HOUR + m * MIN, { soc })).state;
    }
    expect(s.drained).toBeGreaterThan(NOW + 28 * HOUR);
    expect(s.waits).toBeUndefined();
  });

  it('goes on when nobody saw the battery for hours', () => {
    const away = go(30, h => ({ fresh: h < 9 || h > 14 }));
    expect(away.drained).toBe(NOW);
    // The message does not say "since" of a time nobody looked.
    expect(away.empty).toBeGreaterThan(NOW + 14 * HOUR);
  });

  it('is not held up by a clock that was wrong for a while', () => {
    const at = NOW + 10 * HOUR;
    const step = (kept: BatteryWatch, ms: number) =>
      batteryWatchStep(kept, look(ms)).state;
    // Homey starts in 1970, or days or months ahead, and is put right.
    for (const odd of [HOUR, at + 2 * 24 * HOUR, at + 90 * 24 * HOUR]) {
      const s = step(step({ ...go(9), topped: NOW - 30 * HOUR }, odd), at);
      expect(s.drained).toBeGreaterThanOrEqual(NOW);
      expect(s.drained).toBeLessThanOrEqual(at);
      expect(s.topped ?? 0).toBeLessThanOrEqual(at);
    }
    const ahead = at + 90 * 24 * HOUR;
    const kept = { drained: ahead, topped: ahead, tried: ahead, gave: ahead };
    expect(step({ ...kept, missed: ahead, more: ahead }, at)).toEqual({
      at,
      empty: at,
      drained: at,
    });
  });

  it('goes on with what an older version kept', () => {
    const old = { at: NOW - 5 * MIN, empty: NOW - 9 * HOUR };
    for (const soc of [10, 11]) {
      const s = batteryWatchStep(old, look(NOW, { soc })).state;
      expect(s.drained).toBe(NOW - 9 * HOUR);
    }
  });

  it('is only of a battery with 12 % or less in it', () => {
    const at20 = { floorPct: 20 };
    expect(go(30, () => ({ ...at20, soc: 20 })).drained).toBeUndefined();
    expect(go(30, () => ({ ...at20, soc: 13 })).drained).toBeUndefined();
    expect(go(30, () => ({ ...at20, soc: 12 })).drained).toBe(NOW);
    expect(go(30, () => ({ floorPct: 5, soc: 10 })).drained).toBeUndefined();
  });

  it('keeps what the last one brought, over a restart, and only that', () => {
    const at = NOW + 13 * HOUR;
    const kept = { at: at - 5 * MIN, empty: NOW, drained: NOW };
    const step = (s: BatteryWatch, over: object) =>
      readBatteryWatch(
        JSON.stringify(batteryWatchStep(s, look(at, over)).state)
      );
    const s = step(kept, { charged: 'took', chargedWh: 149.6 });
    expect(s).toMatchObject({ topped: at, brought: 150 });
    expect(step(s, { charged: 'took' }).brought).toBeUndefined();
    const old = { topped: at - 30 * HOUR, brought: 150 };
    expect(step(old, { soc: 60 })).toEqual({});
  });

  it('starts again after the small charge, also far below the limit', () => {
    const at = NOW + 20 * HOUR;
    const s = { at: at - 5 * MIN, empty: NOW, drained: NOW, emptyTold: NOW };
    const low = { soc: 6, charged: 'took' as const };
    expect(batteryWatchStep(s, look(at, low)).state).toEqual({
      at,
      empty: at,
      drained: NOW,
      topped: at, // and at least 20 hours to the next
      low: at,
      lowSoc: 6,
    });
  });

  it('after it: the house uses it, the battery keeps it, or more comes in', () => {
    const at = NOW + 20 * HOUR;
    const s = { at: at - 5 * MIN, empty: NOW, drained: NOW };
    const took = batteryWatchStep(
      s,
      look(at, { soc: 17, charged: 'took' })
    ).state;
    expect(took).toEqual({ drained: NOW, topped: at, more: at });
    const on = (min: number, soc: (m: number) => number) => {
      let kept: BatteryWatch = took;
      for (let m = 5; m <= min; m += 5) {
        const l = look(at + m * MIN, { soc: soc(m) });
        kept = readBatteryWatch(
          JSON.stringify(batteryWatchStep(kept, l).state)
        );
      }
      return kept;
    };
    expect(on(600, () => 17)).toEqual({ ...took, up: 1 });
    // Used: empty again from then on; when that is within the half hour the
    // 20 hours between two of them hold (`APART_MS`).
    const used = on(120, m => (m < 95 ? 17 : 10));
    expect(used.drained).toBe(at + 95 * MIN);
    expect(used.empty).toBe(used.drained);
    expect(used.topped).toBe(at);
    expect(on(120, m => (m < 25 ? 17 : 10))).toMatchObject({
      drained: NOW,
      topped: at,
    });
    // The plan charges it: over, but no second one soon after this.
    expect(on(125, m => (m < 80 ? 17 : 60))).toEqual({ topped: at });
    expect(on(24 * 60, m => (m < 80 ? 17 : 60))).toEqual({});
  });

  it('a day of sun up to 34 % that the house uses: from then on', () => {
    // 0.7.1, simulated: 24 hours after it was empty the day before, with 12 %
    // in it and still giving, it was charged at once, at the dearest hour.
    const day = (h: number) => ({
      soc: h < 14 ? 10 : h < 24 ? 34 : h < 25 ? 12 : 10,
    });
    const s = go(27, day);
    expect(s.drained).toBe(NOW + 24 * HOUR);
    expect(s.empty).toBe(NOW + 25 * HOUR);
    expect(
      emptyChargeDue({
        watch: go(24.5, day),
        nowMs: NOW + 24.5 * HOUR,
        soc: 12,
        floorPct: 10,
        capKwh: 7.2,
        rows: ahead(60),
      })
    ).toBeNull();
  });

  it('may rest after it was empty, until it gives or is really charged', () => {
    const at = (h: number, over: (h: number) => object = () => ({})) =>
      mayRest(go(h, over));
    const up =
      (soc: number, more: object = {}) =>
      (h: number) =>
        h < 14 ? {} : { soc, ...(h < 20 ? {} : more) };
    expect(mayRest({})).toBe(false);
    expect(at(30)).toBe(true);
    expect(at(30, up(17))).toBe(true);
    expect(at(30, up(17, { cellsW: -330 }))).toBe(false);
    expect(at(30, up(36))).toBe(false);
    // Empty again: from the start.
    const again = (h: number) =>
      h < 14 ? {} : h < 24 ? { soc: 17, cellsW: -330 } : {};
    expect(at(30, again)).toBe(true);
  });

  it('sees from its cells that it gives, not from the sun it passes on', () => {
    const w = (over: object) => (h: number) =>
      h < 14 ? {} : { soc: 20, ...(h < 20 ? {} : over) };
    const gave = (over: object) => go(30, w(over)).gave;
    expect(gave({ socketW: -300, cellsW: -330 })).toBe(NOW + 30 * HOUR);
    expect(gave({ socketW: -300, cellsW: null })).toBe(NOW + 30 * HOUR);
    expect(gave({ socketW: -200, cellsW: 0 })).toBeUndefined();
    expect(gave({})).toBeUndefined();
    // At its limit it is empty, whatever it passes on.
    const limit = go(30, () => ({ socketW: -100, cellsW: -100 }));
    expect(limit).toMatchObject({ drained: NOW });
    expect(limit.gave).toBeUndefined();
  });

  it('remembers that it took nothing, also with old data, until it is charged', () => {
    const at = NOW + 20 * HOUR;
    const s = { at: at - 5 * MIN, empty: NOW, drained: NOW };
    const none = { charged: 'nothing' as const };
    for (const over of [none, { ...none, fresh: false }]) {
      const { state } = batteryWatchStep(s, look(at, over));
      expect(readBatteryWatch(JSON.stringify(state))).toMatchObject({
        drained: NOW,
        tried: at,
      });
    }
    const tried = { at, empty: NOW, drained: NOW, tried: at };
    for (const soc of [13, 40]) {
      let up = batteryWatchStep(tried, look(at + 5 * MIN, { soc })).state;
      expect(up.tried).toBeDefined();
      for (let m = 10; m <= 35; m += 5) {
        up = batteryWatchStep(up, look(at + m * MIN, { soc })).state;
      }
      expect(up.tried).toBeUndefined();
      expect(up.drained).toBe(soc === 13 ? NOW : undefined);
    }
  });

  it('remembers that the app could not ask it, until it charged', () => {
    const at = NOW + 20 * HOUR;
    const s = { at: at - 5 * MIN, empty: NOW, drained: NOW };
    const no = batteryWatchStep(s, look(at, { charged: 'missed' })).state;
    expect(no).toMatchObject({ drained: NOW, missed: at });
    const yes = batteryWatchStep(
      no,
      look(at + HOUR, { charged: 'took', soc: 17 })
    ).state;
    expect(yes.missed).toBeUndefined();
  });

  it('keeps for a week that the whole message was given', () => {
    const s = { told: NOW };
    const l = (d: number) => look(NOW + d * 24 * HOUR, { soc: 60 });
    expect(batteryWatchStep(s, l(6.9)).state).toEqual(s);
    expect(batteryWatchStep(s, l(7)).state).toEqual({});
  });
});

describe('the hours', () => {
  const price = (t: number): number => {
    const h = Number(localTime(t, AMS).hm.slice(0, 2));
    return h === 3 ? 0.18 : h < 6 ? 0.21 : h >= 17 ? 0.38 : 0.3;
  };
  const prices = (from: string, quarters: number) =>
    Array.from({ length: quarters }, (_, i) => {
      const t = Date.parse(from) + i * Q;
      return { t, p: price(t) };
    });
  const choose = (x: Partial<EmptyChoiceInput> = {}) =>
    chooseEmptyCharge({
      nowMs: NOW,
      zone: AMS,
      prices: prices('2026-12-23T00:00:00+01:00', 192),
      socPct: 10,
      etaC: 0.91,
      chargeW: 2400,
      byMs: (x.nowMs ?? NOW) + 12 * HOUR,
      ...x,
    });

  it('two quarters at 1200 W in the cheapest of the coming 12 hours', () => {
    expect(choose()).toEqual({
      block: {
        days: [],
        date: '2026-12-24',
        from: '03:00',
        to: '03:30',
        action: { kind: 'charge', w: 1200 },
      },
      startMs: Date.parse('2026-12-24T03:00:00+01:00'),
      endMs: Date.parse('2026-12-24T03:30:00+01:00'),
      w: 1200,
      kwh: 0.5,
      prices: 'known',
    });
  });

  it('without the prices of tomorrow by the guess of the plan', () => {
    const tonight = prices('2026-12-23T00:00:00+01:00', 96);
    const guess = (t: number): number | null =>
      localTime(t, AMS).hm >= '05:15' && localTime(t, AMS).hm < '05:45'
        ? 0.01
        : 0.6;
    expect(choose({ prices: tonight })!.block.from).toBe('03:00');
    expect(choose({ prices: tonight, guess })).toMatchObject({
      block: { from: '05:15', to: '05:45' },
      prices: 'guessed',
    });
    // Only the guess: that is not "no prices".
    expect(choose({ prices: [], guess })).toMatchObject({
      block: { from: '05:15' },
      prices: 'guessed',
    });
    expect(choose({ prices: [], guess: () => null })!.prices).toBe('none');
  });

  it('more quarters for a device that charges slower, never more than 1200 W', () => {
    const n = (w: number) => {
      const c = choose({ chargeW: w })!;
      return [c.w, (c.endMs - c.startMs) / Q];
    };
    expect(n(800)).toEqual([800, 3]);
    expect(n(600)).toEqual([600, 4]);
    expect(n(1200)).toEqual([1200, 2]);
    expect(n(20_000)).toEqual([1200, 2]);
    expect(choose({ chargeW: 90 })).toBeNull();
  });

  it('counts the room the group, the cold and the own limit leave', () => {
    const c = choose({ capW: () => 500 })!;
    expect([c.w, (c.endMs - c.startMs) / Q]).toEqual([1200, 4]);
    // No room in the cheapest hour: the next best.
    const t3 = Date.parse('2026-12-24T03:00:00+01:00');
    const busy = choose({
      capW: t => (t >= t3 && t < t3 + HOUR ? 0 : Infinity),
    })!;
    expect(busy.block.from).toBe('00:00');
    expect(choose({ capW: () => 0 })).toBeNull();
  });

  it('ends within 12 hours, and the next run comes before it begins', () => {
    for (let m = 0; m < 24 * 60; m += 7) {
      const nowMs = NOW + m * MIN;
      const c = choose({
        nowMs,
        prices: prices('2026-12-23T00:00:00+01:00', 288),
      })!;
      expect(c.startMs - nowMs).toBeGreaterThan(6 * MIN);
      expect(c.endMs - nowMs).toBeLessThanOrEqual(12 * HOUR);
      expect(tonightSpan(c, AMS)).toMatchObject({
        startMs: c.startMs,
        endMs: c.endMs,
      });
    }
  });

  it('without the prices of tonight: by today at that hour, and it says so', () => {
    const c = choose({ prices: prices('2026-12-23T00:00:00+01:00', 96) })!;
    expect(c).toMatchObject({ prices: 'guessed', block: { from: '03:00' } });
  });

  it('without one price: at night, or by day when it has to be then', () => {
    expect(choose({ prices: [] })).toMatchObject({
      prices: 'none',
      block: { from: '00:00', to: '00:30' },
    });
    const noon = Date.parse('2026-12-23T10:00:00+01:00');
    expect(choose({ prices: [], nowMs: noon })).toMatchObject({
      prices: 'none',
      block: { from: '10:15', to: '10:45' },
    });
  });

  it('is over in time: a cheaper hour after that does not count', () => {
    const by = (hm: string) =>
      choose({ byMs: Date.parse(`2026-12-24T${hm}:00+01:00`) })!.block.from;
    expect(by('03:14')).toBe('00:00');
    expect(by('03:30')).toBe('03:00');
    expect(choose({ byMs: NOW + HOUR })!.late).toBeUndefined();
  });

  it('too late already: the next that can be, and not before that', () => {
    const late = { byMs: NOW + 20 * MIN };
    expect(choose(late)).toMatchObject({
      block: { from: '21:15', to: '21:45' },
      late: true,
    });
    // Its group has no room before 23:00.
    const t23 = Date.parse('2026-12-23T23:00:00+01:00');
    const capW = (t: number) => (t < t23 ? 0 : Infinity);
    expect(choose({ ...late, capW })).toBeNull();
    expect(choose({ ...late, capW, nowMs: t23 - 10 * MIN })!.block.from).toBe(
      '23:00'
    );
  });

  it('the sun first, as long as there is time after it', () => {
    const t = (hm: string) => Date.parse(`2026-12-24T${hm}:00+01:00`);
    const at = (hm: string, x: object) =>
      choose({ nowMs: t(hm), byMs: t('09:00'), ...x })?.block.from ?? null;
    // The cheapest is at 03:00; with sun from 04:00 on it is 04:00.
    expect(at('00:01', {})).toBe('03:00');
    const sun = { sunMs: t('04:00') };
    expect(['00:01', '02:51', '03:38'].map(hm => at(hm, sun))).toEqual([
      null,
      null,
      null,
    ]);
    expect(at('03:41', sun)).toBe('04:00');
    expect(at('03:53', sun)).toBe('04:00');
    // Too late after it: the cheapest before it, once that is near.
    const end = { sunMs: t('08:45') };
    expect(at('00:01', end)).toBeNull();
    expect(at('02:51', end)).toBe('03:00');
  });

  it('is what the schedule makes of it, in the nights the clock changes', () => {
    for (const day of ['2026-10-24', '2027-03-27']) {
      for (let m = 0; m < 14 * 60; m += 5) {
        const nowMs = Date.parse(`${day}T17:01:00+01:00`) + m * MIN;
        // Cheapest in the very hour that comes twice or not at all.
        const c = choose({
          nowMs,
          prices: Array.from({ length: 80 }, (_, i) => {
            const t = nowMs - (nowMs % Q) + i * Q;
            const h = localTime(t, AMS).hm.slice(0, 2);
            return { t, p: h === '02' ? 0.01 : 0.2 };
          }),
        });
        if (c === null) continue;
        const first = nowMs - (nowMs % Q);
        const held = constraintsFor(
          withTonight(EMPTY_SCHEDULE, c, true),
          first,
          96,
          AMS
        ).flatMap((x, i) => (x === null ? [] : [first + i * Q]));
        expect(held[0]).toBe(c.startMs);
        expect(held.at(-1)! + Q).toBe(c.endMs);
        expect(held).toHaveLength((c.endMs - c.startMs) / Q);
      }
    }
  });
});

const START = Date.parse('2026-12-24T03:00:00+01:00');
const SET: EmptyBlock = {
  id: 'e1',
  block: {
    days: [],
    date: '2026-12-24',
    from: '03:00',
    to: '03:30',
    action: { kind: 'charge', w: 1200 },
  },
  atMs: NOW,
  w: 1200,
  endSoc: null,
  soc0: 10,
  was: 10,
};
const LOOK: Omit<EmptyLook, 'nowMs'> = {
  zone: AMS,
  steers: true,
  tonight: false,
  soc: 10,
  floorPct: 10,
  socketW: 25,
  cellsW: 0,
  askedW: null,
  mine: false,
  etaC: 0.91,
};

describe('while it is set', () => {
  /** A run every 5 minutes, one minute after the quarter; how it ended. */
  const play = (over: (m: number) => Partial<EmptyLook>, first = SET) => {
    let kept: EmptyBlock | null = first;
    for (let m = -14; m < 60; m += 5) {
      const nowMs = START + m * MIN;
      const asked = m > 1 ? 1200 : null;
      const step = emptyChargeStep(kept, {
        ...LOOK,
        nowMs,
        askedW: asked,
        ...over(m),
      });
      if (step.end !== null) return [step.end, m];
      // As it is kept: through the settings.
      kept = readEmptyBlock(JSON.parse(JSON.stringify(step.block)))!;
      expect(kept).toEqual(step.block);
    }
    throw new Error('never over');
  };

  it('it charges: done when the block is over', () => {
    expect(play(m => (m > 1 ? { socketW: 1230 } : {}))).toEqual(['took', 31]);
    // By the cells alone, or by the shown charge alone.
    const cells = (m: number) => ({ socketW: null, cellsW: m > 1 ? 1100 : 0 });
    expect(play(cells)).toEqual(['took', 31]);
    const shown = (m: number) => ({
      socketW: null,
      cellsW: null,
      soc: m > 12 ? 13 : 10,
    });
    expect(play(shown)).toEqual(['took', 31]);
  });

  it('counts from the last look on: 264 W is no 100 Wh in 20 minutes', () => {
    // 24-12-2026, attack 2: 364 Wh counted, 191 real.
    let kept: EmptyBlock = SET;
    for (let m = 1; m <= 26; m += 5) {
      const l = { ...LOOK, askedW: m > 1 ? 1200 : null, socketW: 264 };
      kept = emptyChargeStep(kept, { ...l, nowMs: START + m * MIN }).block;
    }
    expect(kept.wh!).toBeCloseTo((264 * 0.91 * 25) / 60, 6);
  });

  it('a slow start is a charge too', () => {
    const w = (m: number) => Math.min(1200, 40 + Math.max(0, m) * 25);
    expect(play(m => ({ socketW: w(m) }))).toEqual(['took', 31]);
  });

  it('it takes nothing: over at the usual time of the guard', () => {
    expect(play(() => ({}))).toEqual(['nothing', 16]);
    expect(play(m => (m < 8 ? {} : { socketW: 900 }))).toEqual(['took', 31]);
  });

  it('what the sun brought before it is no sign that it took this charge', () => {
    // From 2 % when it was set to 9 % when it begins; the battery is dead.
    const sun = (m: number) => ({ soc: m < -8 ? 2 : 9 });
    expect(play(sun, { ...SET, soc0: 2 })).toEqual(['nothing', 16]);
  });

  it('hardly anything all the time: it took nothing', () => {
    expect(play(() => ({ socketW: 80 }))).toEqual(['nothing', 31]);
  });

  it('the app could not ask it: no word about the battery', () => {
    expect(play(() => ({ askedW: null }))).toEqual(['missed', 31]);
    expect(play(m => ({ askedW: m > 25 ? 1200 : null }))).toEqual([
      'missed',
      31,
    ]);
    // Told to charge less by the group.
    expect(play(m => ({ askedW: m > 1 ? 100 : null, socketW: 90 }))).toEqual([
      'missed',
      31,
    ]);
    // Nothing is known of its power.
    const none = { socketW: null, cellsW: null };
    expect(play(() => none)).toEqual(['missed', 31]);
  });

  it('the plan charges a quarter before it: that counts too', () => {
    // Asked from 14 minutes before the block: seen at -9, over at +1.
    const early = (m: number) => ({
      askedW: m > -14 ? 1200 : null,
      mine: true,
    });
    expect(play(early)).toEqual(['nothing', 1]);
    expect(play(m => ({ ...early(m), socketW: 1230 }))).toEqual(['took', 31]);
    // Another charge before it is none of this.
    expect(play(m => ({ ...early(m), mine: false }))).toEqual(['nothing', 11]);
    const r = (a: string, i: number) => ({ t: i, a });
    const rows = ['G1200', 'SELF', 'G1200', 'G1200', 'G1200', 'HOLD', 'G600'];
    expect(emptyQuarters(rows.map(r), i => i === 3)).toEqual([2, 3, 4]);
    expect(emptyQuarters(rows.map(r), () => false)).toEqual([]);
  });

  it('is dropped when it is not needed, or the app does not steer', () => {
    // 0.6.9: a higher charge must last half an hour.
    const higher = { ...SET, higher: START - 34 * MIN };
    expect(play(() => ({ soc: 14 }), higher)).toEqual(['dropped', -4]);
    // 0.7.1: a bit of sun is no reason; nor what was in it when it was set.
    expect(play(() => ({ soc: 12 }), higher)).toEqual(['nothing', 16]);
    const more = { ...higher, was: 17 };
    expect(play(() => ({ soc: 19 }), more)).toEqual(['nothing', 16]);
    expect(play(() => ({ soc: 20 }), more)).toEqual(['dropped', -4]);
    // Set by an older version: from its lower limit.
    const { was: _was, ...old } = higher;
    expect(play(() => ({ soc: 14 }), old)).toEqual(['dropped', -4]);
    expect(play(m => ({ soc: m > -8 && m < 2 ? 14 : 10 }))).toEqual([
      'nothing',
      16,
    ]);
    expect(play(() => ({ tonight: true }))).toEqual(['dropped', -14]);
    const far = { ...SET, atMs: START - 13 * HOUR };
    const look = { ...LOOK, nowMs: START - HOUR };
    expect(emptyChargeStep(far, look).end).toBe('dropped');
    expect(emptyChargeStep(SET, look).end).toBeNull();
    expect(play(m => ({ steers: m < 10 }))).toEqual(['dropped', 11]);
    // Begun: more in the battery is what it is for.
    const up = (m: number) => (m > 1 ? { socketW: 1230, soc: 10 + m / 3 } : {});
    expect(play(up)).toEqual(['took', 31]);
  });
});

describe('what is stored, and the choice', () => {
  it('is on unless it is switched off', () => {
    for (const raw of [undefined, null, true, 'x', 1]) {
      expect(readEmptyCharge(raw)).toBe(true);
    }
    expect(readEmptyCharge(false)).toBe(false);
  });

  it('ignores anything that is no block', () => {
    for (const raw of [null, 1, {}, { ...SET, id: '' }, { ...SET, block: 1 }]) {
      expect(readEmptyBlock(raw)).toBeNull();
    }
    expect(readEmptyBlock({ ...SET, wh: 'x', idle: null })).toEqual(SET);
  });
});

describe('guard: the small charge for an empty battery', () => {
  const run = (n: number, over: (k: number) => Partial<GuardInput>) => {
    let state: GuardState | null = null;
    const trips: number[] = [];
    for (let k = 0; k < n; k++) {
      const nowMs = NOW + k * 5 * MIN;
      const x = over(k);
      const r = guardCheck(
        {
          nowMs,
          exec: {
            src: 'B',
            t: new Date(nowMs - 5 * MIN).toISOString(),
            q: nowMs - (nowMs % Q),
            mode: 'homey',
            sp: 1200,
            a: 'G1200',
            live: true,
            ...x.exec,
          },
          plan: { createdMs: nowMs, safe: false, reason: null },
          battery: { mode: 'homey', soc: 5, dataAgeS: 5, ...x.battery },
          emsOn: true,
          p1W: 2900,
          socketW: x.socketW ?? 30,
          protect: true,
          nearFull: true,
          anyCharge: x.anyCharge ?? true,
        },
        state
      );
      state = r.state;
      expect(r.warnings).toEqual([]);
      if (r.trip) trips.push(k);
    }
    return trips;
  };

  it('takes nothing, little or more than asked: Live stays on', () => {
    for (const w of [0, 30, 90, 700, 1240, 2480]) {
      expect(run(20, () => ({ socketW: w }))).toEqual([]);
    }
    expect(run(5, () => ({ anyCharge: false })).length).toBeGreaterThan(0);
  });

  it('delivers: that is a deviation', () => {
    expect(run(5, () => ({ socketW: -400 }))[0]).toBe(2);
  });

  it('its own protection that began meanwhile may go on after it', () => {
    // 23-12-2026: 2480 W by itself, to some 20 %, while the plan holds.
    const after = (k: number): Partial<GuardInput> =>
      k < 5
        ? { socketW: 2480 }
        : {
            socketW: 2480,
            anyCharge: false,
            exec: { sp: 0, a: 'HOLD' } as never,
            battery: { mode: 'homey', soc: 16, dataAgeS: 5 },
          };
    expect(run(12, after)).toEqual([]);
    // At 25 % it is something else.
    const on = (k: number): Partial<GuardInput> =>
      k < 5
        ? after(k)
        : { ...after(k), battery: { mode: 'homey', soc: 26, dataAgeS: 5 } };
    expect(run(12, on)[0]).toBe(7);
  });
});

describe('the words', () => {
  const c = {
    block: SET.block,
    startMs: START,
    endMs: START + 30 * MIN,
    w: 1200,
    kwh: 0.5,
  };
  const BY = Date.parse('2026-12-24T07:41:00+01:00');
  const day = (ago: number) => NOW - ago * HOUR;
  const say = (
    over: Partial<EmptyChoice>,
    watch: BatteryWatch,
    lang: 'nl' | 'en' = 'nl',
    short = false
  ) =>
    emptyChargeText(
      '21:01',
      { ...c, prices: 'known', ...over },
      watch,
      BY,
      AMS,
      lang,
      short
    );
  const still = { drained: day(14), empty: day(14) };

  it('say when, how much, why, and where to switch it off', () => {
    const nl = say({}, still);
    expect(nl).toContain('al leeg sinds woensdag 23-12 om 07:01 en het plan');
    expect(nl).toContain('± 0,5 kWh, donderdag 24-12 van 03:00 tot 03:30');
    expect(nl).toContain('het goedkoopste moment tot 07:30');
    expect(nl).toContain('Uitzetten kan op tab Sturing');
    expect(say({ prices: 'guessed' }, still)).toContain('nog niet bekend');
    expect(say({ prices: 'none' }, still)).toContain('die is nu niet bekend');
    expect(say({ late: true }, still)).toContain('zodra het kan');
    const en = say({}, still, 'en');
    expect(en).toContain('Thursday 24-12 from 03:00 to 03:30');
    expect(en).toContain('Steering tab');
    expect(emptyNothingText('03:16', 'nl')).toContain('app van de fabrikant');
    expect(emptyNothingText('03:16', 'en')).toContain('manufacturer’s app');
  });

  it('do not say more than is known of the time before it', () => {
    const sun = { drained: day(20), empty: day(3) };
    expect(say({}, sun)).toContain(
      'De accu raakte woensdag 23-12 om 01:01 leeg en is daarna niet echt geladen, en het plan'
    );
    expect(say({}, { drained: day(20) })).toContain('raakte');
    const again = { drained: day(60), topped: day(48), more: day(48), up: 1 };
    expect(say({}, again)).toContain(
      'De accu kreeg maandag 21-12 om 21:01 een beetje lading en is daarna niet echt geladen, en het plan'
    );
    // The house used that: empty since then, in half an hour from 12 to 10 %.
    const used = { drained: day(14.5), empty: day(14), topped: day(16) };
    expect(say({}, used)).toBe(say({}, still));
  });

  it('are shorter when it was all told a few days ago', () => {
    const short = say({}, still, 'nl', true);
    expect(short).toBe(
      '21:01 – De accu is al leeg sinds woensdag 23-12 om 07:01 en het plan laadt de komende uren niet. Daarom laadt de app hem weer een beetje bij: ± 0,5 kWh, donderdag 24-12 van 03:00 tot 03:30, het goedkoopste moment tot 07:30.'
    );
    expect(say({}, still, 'en', true)).not.toContain('switch this off');
  });

  it('0.7.2: say when the plan charges, that it waits for', () => {
    const at = Date.parse('2026-12-24T03:15:00+01:00');
    const wait = (w: BatteryWatch, lang: 'nl' | 'en', setMs?: number) =>
      emptyWaitText('21:01', at, w, AMS, lang, setMs);
    expect(wait(still, 'nl')).toBe(
      '21:01 – De accu is al leeg sinds woensdag 23-12 om 07:01. Het plan laadt hem donderdag 24-12 rond 03:15 uit het net. Daarom laadt de app hem nu niet apart bij. Gaat het laden niet door, dan doet de app dat alsnog.'
    );
    expect(wait(still, 'en')).toBe(
      '21:01 – The battery has been empty since Wednesday 23-12 at 07:01. The plan charges it from the grid on Thursday 24-12 around 03:15. So the app does not top it up separately now. If that charge does not happen, the app will do it after all.'
    );
    const set = Date.parse('2026-12-24T00:30:00+01:00');
    expect(wait(still, 'nl', set)).toContain(
      'Daarom gaat het beetje bijladen van donderdag 24-12 om 00:30 niet door.'
    );
    expect(wait(still, 'en', set)).toContain(
      'So the little top-up of Thursday 24-12 at 00:30 is off.'
    );
  });

  it('0.7.2: and why it does not wait (any longer)', () => {
    const plan = (does: 'none' | 'gone' | 'late', lang: 'nl' | 'en' = 'nl') =>
      emptyChargeText(
        '21:01',
        { ...c, prices: 'known' },
        still,
        BY,
        AMS,
        lang,
        false,
        does
      );
    expect(plan('none')).toBe(say({}, still));
    expect(plan('gone')).toContain('het plan laadt de komende uren toch niet.');
    expect(plan('late')).toContain(
      'en het laden uit het plan laat te lang op zich wachten. Daarom laadt'
    );
    expect(plan('gone', 'en')).toContain('in the coming hours after all.');
    expect(plan('late', 'en')).toContain(
      'the plan’s charge is too long in coming.'
    );
  });

  it('the warning of 24 hours says that the app helps, when it does', () => {
    const e = {
      sinceMs: NOW - 24 * HOUR,
      floorPct: 10,
      untilMs: NOW + 27 * HOUR,
      planned: false,
    };
    expect(emptyText(e, NOW, AMS, 'nl', true)).toContain(
      'De app laadt hem een beetje bij zodra dat kan.'
    );
    expect(emptyText(e, NOW, AMS, 'nl')).not.toContain('een beetje bij');
    expect(emptyText(e, NOW, AMS, 'en', true)).toContain('as soon as it can');
  });
});
