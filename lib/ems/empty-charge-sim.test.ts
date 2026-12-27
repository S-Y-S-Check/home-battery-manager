import { describe, expect, it } from 'vitest';
import {
  batteryWatchStep,
  emptySince,
  type BatteryWatch,
} from './battery-watch';
import {
  chooseEmptyCharge,
  emptyChargeDue,
  emptyChargeStep,
  emptyQuarters,
  planInstead,
  planSoon,
  type EmptyBlock,
} from './empty-charge';
import type { PlanAction } from './planner';

/**
 * 0.7.1: weeks of an empty battery, every five minutes, as `shadow.ts` calls
 * it: a plan that changes its mind, sun that comes or not, hours without
 * room or without the battery, and one that keeps what it gets up to 33 %.
 * What must always hold: never empty for longer than a day while it can be
 * helped, never two small charges within 20 hours, never without the wait.
 *
 * 0.7.2: with a plan that charges within 6 hours, or says so every time and
 * puts it off: up to 30 hours, and no small charge right before one of the plan.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const Q = 15 * MIN;
const T0 = Date.parse('2026-12-07T00:00:00+01:00');
const WEEK = 7 * 24 * HOUR;
/**
 * More of them: EMPTY_WEEKS=300 (measured over 800 of each: 25.9 and 29.7
 * hours at most; 29.8 by its own count when it waits for the plan).
 */
const WEEKS = Number(process.env.EMPTY_WEEKS ?? 8);

/** Small and the same every time (mulberry32). */
function random(seed: number): () => number {
  let a = Math.imul(seed, 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Story {
  /** Per small charge: when it began, and what it brought (Wh). */
  charges: Array<{ at: number; wh: number }>;
  /** The most it used of its own cells since it was empty (hours at 15 W). */
  worst: number;
  /** 0.7.2: the longest it was empty, as the app itself counts it (hours). */
  longest: number;
  set: number;
  missed: number;
  /**
   * 0.7.2: how often it was told to wait, and small charges for nothing: the
   * plan already had a charge in mind within 6 hours after it (one that goes on
   * right where the small one ends is the same charge).
   */
  waits: number;
  double: number;
}

type Kind = 'plain' | 'trouble' | 'lazy';

function week(seed: number, kind: Kind): Story {
  const trouble = kind === 'trouble';
  const r = random(seed);
  const spans = (n: number, longest: number): Array<[number, number]> =>
    Array.from({ length: n }, () => {
      const a = T0 + r() * WEEK;
      return [a, a + r() * longest * HOUR];
    });
  const inside = (list: Array<[number, number]>, t: number): boolean =>
    list.some(([a, b]) => t >= a && t < b);
  const keeps = r() < 0.4 ? 33 : 0;
  const away = trouble ? spans(2, 7) : [];
  const noRoom = trouble ? spans(6, 5) : [];
  // The group is busier, or it is colder, than was foreseen.
  const little = trouble ? spans(12, 6) : [];
  // The plan: charges it has in mind, some of which it drops again.
  const plans = Array.from({ length: Math.floor(r() * 5) }, () => {
    const at = T0 + Math.floor((r() * WEEK) / Q) * Q;
    return { at, dropped: r() < 0.5 ? at - r() * 10 * HOUR : Infinity };
  });
  // 0.7.2: for days on end it charges in so many hours, and never does.
  const lazy = kind === 'lazy' ? spans(2, 90) : [];
  const later = Math.ceil((0.2 + r() * 6) / 0.25) * Q;
  const noon = (t: number): number =>
    Math.max(0, 1 - Math.abs(((t - T0) % (24 * HOUR)) / HOUR - 12.5) / 3);
  // Percent per hour at noon: what comes, and what the plan expects.
  const sun = Array.from({ length: 9 }, () => (r() < 0.5 ? r() * 2.5 : 0));
  const expects = sun.map(x => x * (0.3 + 1.6 * r()));
  const day = (t: number): number => Math.floor((t - T0) / (24 * HOUR));
  const price = (t: number): number =>
    0.25 + 0.1 * Math.sin((t / HOUR) * 0.7 + seed) + 0.02 * (seed % 3);
  const room = (t: number): number => (inside(noRoom, t) ? 0 : Infinity);

  let soc = 10;
  let locked = true;
  let watch: BatteryWatch = {};
  let block: EmptyBlock | null = null;
  let askedW: number | null = null;
  let last = '';
  let rows: Array<{ t: number; a: PlanAction; soc: number }> = [];
  let planned = -1;
  let gives = false;
  let promised = false; // at the last look, a charge of the plan soon after it
  // What it used itself since it was empty, less what came in (kWh).
  let used = 0;
  let helpless = 0; // the last moment it could not be helped (ms)
  const out: Story = {
    charges: [],
    worst: 0,
    longest: 0,
    set: 0,
    missed: 0,
    waits: 0,
    double: 0,
  };

  for (let now = T0 + MIN; now < T0 + WEEK; now += 5 * MIN) {
    const fresh = !inside(away, now);
    if (!fresh || room(now) === 0) helpless = now;
    const shown = Math.round(soc);
    const cellsW = askedW !== null && askedW > 0 ? askedW * 0.91 : 0;
    let charged: 'took' | 'nothing' | 'missed' | undefined;
    let wh: number | undefined;
    if (block !== null) {
      const step = emptyChargeStep(block, {
        nowMs: now,
        zone: 'Europe/Amsterdam',
        steers: true,
        tonight: false,
        soc: fresh ? shown : null,
        floorPct: 10,
        socketW: fresh ? cellsW / 0.91 + 30 : null,
        cellsW: fresh ? cellsW : null,
        askedW: fresh ? askedW : null,
        mine: true,
        etaC: 0.91,
      });
      block = step.end === null ? step.block : null;
      wh = step.block.wh;
      if (step.block.id === last) out.charges.at(-1)!.wh = wh ?? 0;
      if (step.end !== null && step.end !== 'dropped') charged = step.end;
      if (step.end === 'missed') out.missed++;
    }
    const start = now - (now % Q);
    const mine = plans.filter(p => now < p.dropped);
    if (inside(lazy, now)) mine.push({ at: start + later, dropped: Infinity });
    const begins = block === null ? 0 : fromOf(block);
    const isBlock = (t: number): boolean =>
      block !== null && t >= begins && t < begins + 2 * Q;
    if (
      rows[0]?.t !== start ||
      planned !== mine.length ||
      rows.some(x => isBlock(x.t) && x.a === 'SELF')
    ) {
      planned = mine.length;
      let expected = shown;
      rows = Array.from({ length: 27 * 4 }, (_, i) => {
        const t = start + i * Q;
        const g = mine.some(p => t >= p.at && t < p.at + HOUR);
        const small = !g && isBlock(t);
        expected +=
          (expects[day(t)] ?? 0) * noon(t) * 0.25 + (g ? 7 : small ? 3.8 : 0);
        return { t, a: g ? 'G2400' : small ? 'G1200' : 'SELF', soc: expected };
      });
    }
    const own = emptyQuarters(rows, i => isBlock(rows[i]!.t));
    watch = batteryWatchStep(watch, {
      nowMs: now,
      fresh,
      soc: fresh ? shown : null,
      socketW: 30,
      cellsW: gives ? -330 : cellsW,
      floorPct: 10,
      rows,
      ...(charged === undefined ? {} : { charged, chargedWh: wh }),
    }).state;
    const at = {
      watch,
      nowMs: now,
      soc: shown,
      floorPct: 10,
      capKwh: 7.2,
      rows,
    };
    const tell = (): void => {
      if (watch.waits === undefined) out.waits++;
      watch.waits ??= now;
    };
    if (block !== null && fresh) {
      if (planInstead(block, at, 'Europe/Amsterdam', own) !== null) {
        block = null;
        tell();
      }
    } else if (block === null && fresh) {
      const due = emptyChargeDue(at);
      const c =
        due === null
          ? null
          : chooseEmptyCharge({
              nowMs: now,
              zone: 'Europe/Amsterdam',
              prices: rows.map(x => ({ t: x.t, p: price(x.t) })),
              socPct: shown,
              etaC: 0.91,
              chargeW: 2400,
              capW: room,
              ...due!,
            });
      if (c !== null && planSoon(at, c.startMs)?.wait === true) tell();
      else if (c !== null) {
        out.set++;
        expect(c.startMs - now).toBeGreaterThan(6 * MIN);
        expect(c.endMs - c.startMs).toBe(30 * MIN);
        expect(room(c.startMs)).toBeGreaterThan(0);
        if (c.late !== true) expect(c.endMs).toBeLessThanOrEqual(due!.byMs);
        block = {
          id: `e${now}`,
          block: c.block,
          atMs: now,
          w: c.w,
          endSoc: null,
          soc0: shown,
          was: shown,
        };
      }
    }
    // The battery for five minutes: the plan, the small charge, the sun.
    const plan = fresh && mine.some(p => now >= p.at && now < p.at + HOUR);
    const small = block !== null && now >= fromOf(block);
    askedW = !fresh
      ? askedW
      : plan
        ? 2400
        : small
          ? Math.min(inside(little, now) ? 300 : 1200, room(now))
          : null;
    if (small && askedW !== null && askedW > 0 && block!.id !== last) {
      last = block!.id;
      out.charges.push({ at: now, wh: 0 });
      if (promised) out.double++;
    }
    const since = emptySince(watch, shown, 10, 7.2) ?? now;
    promised =
      block !== null &&
      watch.waits === undefined &&
      rows.some(
        ({ t, a }, i) =>
          a === 'G2400' &&
          rows[i - 1]?.a !== a &&
          t > begins + 2 * Q &&
          t - begins <= 6 * HOUR &&
          t - since < 29 * HOUR
      );
    const inKwh =
      ((askedW ?? 0) * 0.91) / 12_000 +
      (((sun[day(now)] ?? 0) * noon(now)) / 12) * 0.072;
    if (soc <= 10.4) locked = keeps > 0;
    if (soc >= keeps) locked = false;
    const give = askedW === null && !locked && soc > 10 ? 0.03 : 0;
    gives = give > 0;
    soc = Math.min(100, Math.max(10, soc + (inKwh - give) / 0.072));
    used += 0.015 / 12 - inKwh + give;
    // It gives no more than there is, and then shows that it is empty.
    if (give > 0 && (used >= 0 || soc <= 10)) {
      soc = 10;
      used = 0;
    }
    // Four hours to come back from what it could not help.
    if (now - helpless > 4 * HOUR) {
      out.worst = Math.max(out.worst, used / 0.015);
      out.longest = Math.max(out.longest, (now - since) / HOUR);
    }
  }
  return out;
}

const fromOf = (b: EmptyBlock): number =>
  Date.parse(`${b.block.date}T${b.block.from}:00+01:00`);

describe('weeks of an empty battery', () => {
  it('nothing in its way: never more than a day on its own', () => {
    let charges = 0;
    for (let seed = 1; seed <= WEEKS; seed++) {
      const s = week(seed, 'plain');
      // A day, and what is left of an hour when the plan drops its own charge
      // right before it. 0.7.2: 30 hours when it waited for the plan.
      expect(s.worst, `week ${seed}`).toBeLessThan(s.waits > 0 ? 31 : 26);
      expect(s.longest, `week ${seed}`).toBeLessThan(30);
      expect(s.double, `week ${seed}`).toBe(0);
      expect(s.missed, `week ${seed}`).toBe(0);
      charges += s.charges.length;
      s.charges.forEach((c, i) => {
        const gap = c.at - (s.charges[i - 1]?.at ?? -Infinity);
        expect(gap, `week ${seed}`).toBeGreaterThan(20 * HOUR);
      });
    }
    expect(charges).toBeGreaterThan(2 * WEEKS);
  }, 900_000);

  it('with hours without room or without the battery: soon after that', () => {
    let missed = 0;
    for (let seed = 1081; seed <= 1080 + WEEKS; seed++) {
      const s = week(seed, 'trouble');
      // One that brought little is followed after what it brought is used up,
      // within 4 hours; with 20 hours between them it was 35 in week 1088.
      expect(s.worst, `week ${seed}`).toBeLessThan(s.waits > 0 ? 34 : 30);
      expect(s.double, `week ${seed}`).toBe(0);
      missed += s.missed;
      s.charges.forEach((c, i) => {
        const last = s.charges[i - 1];
        if (last === undefined) return;
        // One that brought little is followed sooner, not at once.
        const least = last.wh < 100 ? 2 : Math.min(20, last.wh / 15);
        const gap = c.at - last.at;
        expect(gap, `week ${seed}`).toBeGreaterThan(least * HOUR);
      });
      expect(s.set, `week ${seed}`).toBeLessThan(16);
    }
    expect(missed).toBeGreaterThan(0);
  }, 900_000);

  it('0.7.2: a plan that puts its charge off every time: 30 hours', () => {
    let waits = 0;
    let most = 0;
    for (let seed = 1; seed <= WEEKS; seed++) {
      const s = week(seed, 'lazy');
      // It counts what it shows, and that is rounded: up to an hour at 17 %.
      expect(s.longest, `week ${seed}`).toBeLessThan(30);
      expect(s.worst, `week ${seed}`).toBeLessThan(32);
      expect(s.double, `week ${seed}`).toBe(0);
      waits += s.waits;
      most = Math.max(most, s.longest);
      s.charges.forEach((c, i) => {
        const gap = c.at - (s.charges[i - 1]?.at ?? -Infinity);
        expect(gap, `week ${seed}`).toBeGreaterThan(20 * HOUR);
      });
    }
    expect(waits).toBeGreaterThan(WEEKS / 2);
    expect(most).toBeGreaterThan(26);
  }, 900_000);
});
