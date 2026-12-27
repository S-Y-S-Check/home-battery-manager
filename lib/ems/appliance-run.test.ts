import { describe, expect, it } from 'vitest';
import type { Aggregate, Storage } from '../db/types';
import { shownRunQ, type ApplianceDevice } from './appliances';
import { applianceViews, learnAppliances, rowDevices } from './appliance-run';

const AMS = 'Europe/Amsterdam';
// Saturday 12-12-2026 12:00 local.
const NOW_S = Date.parse('2026-12-12T11:00:00Z') / 1000;
const SUN_1315 = Date.parse('2026-12-06T12:15:00Z') / 1000;

function agg(signalId: number, ts: number, mean: number | null): Aggregate {
  return {
    signalId,
    ts,
    n: mean === null ? 0 : 15,
    mean,
    min: mean,
    max: mean,
    first: mean,
    last: mean,
    delta: null,
    rise: null,
  };
}

/** Only what the learner reads: the quarter summaries of a few signals. */
function storage(
  rows: Aggregate[],
  insights: Array<{
    signalId: number;
    ts: number;
    res: number;
    value: number;
  }> = []
): { s: Storage; asked: number[][] } {
  const asked: number[][] = [];
  const s = {
    readAggregatesFor: (
      _level: string,
      ids: readonly number[],
      from: number,
      to: number
    ) => {
      asked.push([...ids]);
      return rows.filter(
        r => ids.includes(r.signalId) && r.ts >= from && r.ts < to
      );
    },
    readInsightsFor: (ids: readonly number[], from: number, to: number) =>
      insights.filter(
        r => ids.includes(r.signalId) && r.ts >= from && r.ts < to
      ),
  } as unknown as Storage;
  return { s, asked };
}

const DEV = (
  id: string,
  name: string,
  signalId: number,
  role: ApplianceDevice['role'],
  parent: string | null = null
): ApplianceDevice => ({ id, name, className: null, signalId, role, parent });

describe('the plugs in the shadow run (0.4.7)', () => {
  const dw = DEV('dw', 'Vaatwasser', 1, 'shift');
  const tv = DEV('tv', 'TV', 2, 'fixed');
  const lamp = DEV('lamp', 'Lamp 1', 3, 'fixed', 'srv');
  const off = DEV('off', 'Lamp 2', 4, 'off');
  const rows: Aggregate[] = [
    agg(1, SUN_1315 - 900, 0),
    ...[2200, 400, 200, 2400, 2000, 600].map((w, k) =>
      agg(1, SUN_1315 + k * 900, w)
    ),
    agg(1, SUN_1315 + 6 * 900, 0),
    agg(1, SUN_1315 + 7 * 900, 0),
    agg(1, SUN_1315 + 8 * 900, 0),
    // TV on Friday 11-12 19:00–20:00 at 160 W; the lamp at 20 W.
    ...[0, 1, 2, 3].map(k =>
      agg(2, Date.parse('2026-12-11T18:00:00Z') / 1000 + k * 900, 160)
    ),
    ...[0, 1, 2, 3].map(k =>
      agg(3, Date.parse('2026-12-11T18:00:00Z') / 1000 + k * 900, 20)
    ),
  ];

  it('learns from the summaries of the plugs only, one plug at a time', () => {
    const { s, asked } = storage(rows);
    const m = learnAppliances(s, [dw, tv, lamp, off], NOW_S, AMS);
    expect(asked).toEqual([[1], [2], [3]]);
    expect(m.get('dw')!.learn).toMatchObject({ n: 1, kwh: 1.95, quarters: 6 });
    expect(m.get('dw')!.hours).toBeNull();
    // 0.5.6: the runs themselves, only for a device that can wait.
    expect(m.get('dw')!.runs).toMatchObject([
      { start: SUN_1315, quarters: 6, kwh: 1.95 },
    ]);
    expect(m.get('tv')!.runs).toBeUndefined();
    expect(m.get('tv')!.hours!.werkdag[19]).toBe(0.16);
    expect(m.has('off')).toBe(false);
    expect(learnAppliances(s, [off], NOW_S, AMS).size).toBe(0);
  });

  it('advises the devices that can wait, with start and end time', () => {
    const { s } = storage(rows);
    const m = learnAppliances(s, [dw, tv], NOW_S, AMS);
    const quarterMs = NOW_S * 1000;
    const prices = Array.from({ length: 48 }, (_, i) =>
      i >= 4 && i < 16 ? 0.2 : 0.4
    );
    const v = applianceViews([dw, tv], m, { prices, quarterMs });
    expect(v[0]!.advice).toMatchObject({
      startQ: 4,
      cost: 0.39,
      nowCost: 0.65,
    });
    expect(v[0]!.advice!.startMs).toBe(quarterMs + 4 * 900_000);
    // 0.6.9: 6 quarters are touched, so it takes about 5.
    expect(v[0]!.advice!.endMs).toBe(quarterMs + 9 * 900_000);
    expect(v[1]!.advice).toBeNull();
    // Without prices: what was learned, no advice.
    expect(applianceViews([dw], m, null)[0]!.advice).toBeNull();
    expect(applianceViews([dw], new Map(), null)[0]!.learn).toBeNull();
  });

  // 0.6.9: found by the check of the night: per week was divided by 28 days
  // whatever there was, and a run was shown a quarter too long.
  it('runs per week over the days with data, and how long a run takes', () => {
    /** A run of 60 minutes every other day from 10:07, `days` days. */
    const plug = (days: number): Aggregate[] => {
      const out: Aggregate[] = [];
      const start = NOW_S - (NOW_S % 86400) - days * 86400;
      for (let ts = start; ts < start + days * 86400; ts += 900) {
        const day = Math.floor((ts - start) / 86400);
        const min = ((ts - start) % 86400) / 60 - 607; // from 10:07
        const on = Math.max(0, Math.min(15, min + 15, 60 - min));
        out.push(agg(1, ts, day % 2 === 0 ? (on / 15) * 1200 : 1));
      }
      return out;
    };
    const of = (days: number) =>
      learnAppliances(storage(plug(days)).s, [dw], NOW_S, AMS).get('dw')!
        .learn!;
    expect(of(14)).toMatchObject({ n: 7, days: 14, perWeek: 3.5 });
    expect(of(6)).toMatchObject({ n: 3, days: 6, perWeek: 3.5 });
    expect(of(26)).toMatchObject({ n: 13, days: 26, perWeek: 3.5 });
    // 10:07–11:07 touches 5 quarters; the plan keeps those 5.
    expect(of(14)).toMatchObject({ quarters: 5, runQ: 4 });
    expect(of(14).shape).toHaveLength(5);
  });

  it('with hour means only, a run is shown an hour shorter', () => {
    expect(shownRunQ({ quarters: 8, hourly: true })).toBe(4);
    expect(shownRunQ({ quarters: 4, hourly: true })).toBe(2);
    expect(shownRunQ({ quarters: 7 })).toBe(6);
    expect(shownRunQ({ quarters: 1 })).toBe(1);
  });

  it('per plan row the plugs that explain the use, never one behind another', () => {
    const { s } = storage(rows);
    const views = applianceViews(
      [dw, tv, lamp],
      learnAppliances(s, [dw, tv, lamp], NOW_S, AMS),
      null
    );
    const fri1915 = Date.parse('2026-12-11T18:15:00Z');
    const sat1915 = fri1915 + 86400_000;
    expect(
      rowDevices(views, [fri1915, sat1915, fri1915 + 3 * 3600_000], AMS)
    ).toEqual([[{ name: 'TV', kwh: 0.04 }], [], []]);
    expect(rowDevices([], [fri1915], AMS)).toEqual([[]]);
  });

  it('0.4.9: earlier runs from the Insights hours count too; the shape from the quarters', () => {
    // Two Sundays before the app recorded: 13:00 and 14:00 local, 1,2 and
    // 0,8 kWh (hour means 1 200 and 800 W).
    const sun = (daysBack: number) =>
      Date.parse('2026-12-06T12:00:00Z') / 1000 - daysBack * 86400;
    const ins = [7, 14].flatMap(b => [
      { signalId: 1, ts: sun(b) - 3600, res: 3600, value: 0 },
      { signalId: 1, ts: sun(b), res: 3600, value: 1200 },
      { signalId: 1, ts: sun(b) + 3600, res: 3600, value: 800 },
      { signalId: 1, ts: sun(b) + 7200, res: 3600, value: 0 },
      { signalId: 1, ts: sun(b) + 10800, res: 3600, value: 0 },
    ]);
    const { s } = storage(rows, ins);
    const l = learnAppliances(s, [dw], NOW_S, AMS).get('dw')!.learn!;
    expect(l.n).toBe(3);
    // Median of 2,0 (hours), 2,0 (hours) and 1,95 kWh (quarters).
    expect(l.kwh).toBe(2);
    // The shape stays the one of the app's own quarters (6 quarters).
    expect(l.quarters).toBe(6);
    expect(l.startHours[13]).toBe(3);
    // 0.4.28: so does the busiest quarter; the middle of all three
    // was an hour mean (1 200 W).
    expect(l.peakW).toBe(2400);
    expect(l.hourly).toBeUndefined();
    // Before the first run of its own only hour means: said so.
    const early = learnAppliances(storage([], ins).s, [dw], NOW_S, AMS);
    expect(early.get('dw')!.learn).toMatchObject({ n: 2, hourly: true });
  });
});
