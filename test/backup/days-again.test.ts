import { copyFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepare } from '../../lib/backup/file';
import { daysLeft, sumOf } from '../../lib/backup/lists';
import { merge } from '../../lib/backup/merge';
import type { SqliteStorage } from '../../lib/db/sqlite-storage';
import { localDate, quarterStart } from '../../lib/db/time';
import type { Aggregate } from '../../lib/db/types';
import { readApplianceSettings } from '../../lib/ems/appliances';
import { readLampSettings } from '../../lib/ems/lamps';
import {
  ENERGY_KEY,
  ENERGY_SOURCE,
  energyDays,
  fillEnergyDays,
  type YearEnergyKeys,
} from '../../lib/ems/year-energy';
import { REPORT_KEY, REPORT_SOURCE, reportDays } from '../../lib/report/day';
import { fillReportDay, type ReportFrom } from '../../lib/report/keeper';
import { AMS, DAY_S, DEC10 } from '../report-world';
import { chance, Shelf } from './house';

/**
 * What a user sees afterwards: the energy, the costs and the devices per day,
 * worked out by the app itself. Of a house that was cut in a back-up and a
 * clean installation, against the same house that was never away.
 */

const HOUR = 3600;
/** The back-up is made on 14-12 at 14:22; the clean app begins at 17:07. */
const MADE = DEC10 + 4 * DAY_S + 14 * HOUR + 22 * 60;
const BACK = DEC10 + 4 * DAY_S + 17 * HOUR + 7 * 60;
/** Put back on 17-12 at 09:40. */
const TAP = DEC10 + 7 * DAY_S + 9 * HOUR + 40 * 60;
const GAP: [number, number] = [quarterStart(MADE), quarterStart(BACK)];

type Units = Record<
  string,
  [string, 'gauge' | 'counter', (q: number) => number]
>;
const R = (what: string, q: number, every = 1): number =>
  chance(what, Math.floor(q / 900 / every));
const hour = (q: number): number => ((q - DEC10) / HOUR) % 24;
const roof = (q: number): number =>
  hour(q) > 9 && hour(q) < 16 ? Math.round(1500 * R('sun', q)) : 0;
const sock = (q: number): number =>
  hour(q) < 5 ? 1500 : hour(q) > 17 ? -400 : 0;
const use = (q: number): number => 250 + Math.round(900 * R('use', q));
const grid = (q: number): number => use(q) + sock(q) - roof(q);
/** The same meters under the number of the battery then and now. */
const units = (battery: string): Units => ({
  'p1/measure_power': ['p1', 'gauge', grid],
  'p1/meter_power.consumed': [
    'p1',
    'counter',
    q => Math.max(0, grid(q)) / 4000,
  ],
  'p1/meter_power.returned': [
    'p1',
    'counter',
    q => Math.max(0, -grid(q)) / 4000,
  ],
  'roof/measure_power': ['roof', 'gauge', roof],
  'sock/measure_power': ['sock', 'gauge', sock],
  [`${battery}/measure_power`]: ['Battery', 'gauge', q => sock(q) * 0.93],
  [`${battery}/measure_battery`]: [
    'Battery',
    'gauge',
    q => 40 + 20 * R('soc', q),
  ],
  'fridge/measure_power': [
    'Fridge',
    'gauge',
    q => 40 + Math.round(90 * R('f', q)),
  ],
  'oven/measure_power': ['Oven', 'gauge', q => (R('o', q, 4) < 0.1 ? 1900 : 0)],
  'app/heap_used_mb': ['app', 'gauge', q => 30 + 9 * R('heap', q)],
});

/** These quarters, as the app leaves them; its counters go on from 1000. */
function record(
  s: SqliteStorage,
  battery: string,
  from: number,
  to: number,
  order: (keys: string[]) => string[] = keys => keys
): void {
  const all = units(battery);
  const ids = new Map<string, number>();
  for (const key of order(Object.keys(all))) {
    const [deviceId, capability] = key.split('/') as [string, string];
    const [deviceName, kind] = all[key]!;
    const def = { key, deviceId, capability, deviceName, title: capability };
    ids.set(key, s.ensureSignal({ ...def, units: null, kind }, from));
  }
  const rows: Aggregate[] = [];
  const total = new Map<string, number>();
  for (let q = quarterStart(DEC10); q < to; q += 900) {
    const mine = q >= quarterStart(from) && !(q >= GAP[0] && q < GAP[1]);
    if (mine) s.writeMinute({ ts: q, ok: 1, failed: 0 }, []);
    for (const [key, [, kind, value]] of Object.entries(all)) {
      const v = value(q);
      const last = (total.get(key) ?? 1000) + v;
      if (kind === 'counter') total.set(key, last);
      if (!mine) continue;
      const c = kind === 'counter';
      rows.push({
        signalId: ids.get(key)!,
        ts: q,
        n: 15,
        mean: c ? last : v,
        min: c ? last - v : v,
        max: c ? last : v,
        first: c ? last - v : v,
        last: c ? last : v,
        delta: c ? v : null,
        rise: c ? v : null,
      });
    }
  }
  s.writeAggregates('quarter', rows);
  s.connection().exec(`UPDATE signal SET last_seen = ${to}`);
  s.setMeta('sum_quarter_next', String(quarterStart(to)));
  s.setMeta('sum_hour_next', String(to - (to % HOUR)));
  s.setMeta('sum_day_next', String(DEC10));
}

const keysOf = (battery: string): YearEnergyKeys => ({
  grid: 'p1/measure_power',
  consumed: 'p1/meter_power.consumed',
  returned: 'p1/meter_power.returned',
  pvAc: ['roof/measure_power'],
  pvDc: [],
  batteryAc: ['sock/measure_power'],
  cells: `${battery}/measure_power`,
});
/** One plan run, as far as the days go; false: there is nothing left to do. */
async function run(
  s: SqliteStorage,
  battery: string,
  nowS: number,
  prices = true
): Promise<boolean> {
  const { grid: gridPower, ...keys } = keysOf(battery);
  const from: ReportFrom = {
    learnKeys: { ...keys, gridPower } as unknown as ReportFrom['learnKeys'],
    dcKeys: [],
    batteryId: battery,
    batteryMeter: true,
    classes: new Map(),
    exclude: new Set(['p1', 'roof', 'sock', battery]),
    priceKey: null,
  };
  const energy = fillEnergyDays(s, keysOf(battery), nowS, AMS);
  const report = await fillReportDay(s, from, {
    nowS,
    timeZone: AMS,
    appliances: readApplianceSettings(undefined),
    lamps: readLampSettings(undefined),
    salderingEnd: '2027-01-01',
    worth: { at: () => 0.05 },
    prices: async () =>
      prices ? { at: t => 0.2 + 0.1 * R('price', t, 4) } : null,
  });
  return report === 1 || (energy ?? 0) > 0;
}
const finish = async (...args: Parameters<typeof run>): Promise<number> => {
  let n = 0;
  while (await run(...args)) n += 1;
  return n;
};
const energyOf = (s: SqliteStorage) =>
  energyDays(s.readContextFor([ENERGY_SOURCE], 0, 1e11, ENERGY_KEY));
/** With the name of a device in the place of its number, and one battery. */
const reportOf = (s: SqliteStorage) => {
  const keys = new Map(s.listSignals().map(x => [x.id, x.key]));
  return reportDays(s.readContextFor([REPORT_SOURCE], 0, 1e11, REPORT_KEY)).map(
    d => ({ ...d, u: d.u.map(([id, ...rest]) => [keys.get(id), ...rest]) })
  );
};

let shelf: Shelf;
beforeEach(() => {
  shelf = new Shelf();
});
afterEach(() => shelf.clear());

/** The clean app for `prices`: whether it knew them all the while. */
async function world(): Promise<{ merged: SqliteStorage; firstDay: string }> {
  const then = shelf.db('then');
  record(then, 'bat', DEC10, GAP[0]);
  await finish(then, 'bat', MADE);
  then.connection().exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const now = shelf.db('now');
  record(now, 'bat2', GAP[1], TAP, keys => [...keys].reverse());
  await finish(now, 'bat2', TAP);
  const work = shelf.at('work');
  copyFileSync(shelf.at('then'), work);
  await prepare(work, {
    ids: new Map([['bat', 'bat2']]),
    checks: {},
    breathe: async () => {},
  });
  const m = await merge(work, shelf.at('now'), {
    zone: AMS,
    nowS: TAP,
    sinceS: 0,
    repaired: ['bat2'],
    rawDays: 90,
    battery: 'bat2',
    settings: 'backup',
    safe: false,
    breathe: async () => {},
  });
  if (m.did !== 'merged') throw new Error(m.did);
  return { merged: shelf.db('work'), firstDay: m.firstDay! };
}

describe('the days after a back-up was put back', () => {
  it('are the same as of the house that was never away', async () => {
    const whole = shelf.db('whole');
    record(whole, 'bat', DEC10, TAP);
    await finish(whole, 'bat', TAP);
    const { merged, firstDay } = await world();
    expect(firstDay).toBe('2026-12-14');

    // At once: every day has a row, those of now with the numbers of now.
    const dates = Array.from({ length: 7 }, (_, i) =>
      localDate(DEC10 + (i + 0.5) * DAY_S, AMS)
    );
    expect(energyOf(merged).map(d => d.date)).toEqual(dates);
    expect(reportOf(merged).map(d => d.date)).toEqual(dates);
    expect(energyOf(merged).map(d => d.mg ?? 0)).toEqual([0, 0, 0, 0, 1, 1, 1]);
    const today = localDate(TAP, AMS);
    expect(daysLeft(merged, today)).toBe(3);
    // Whole days of before: not touched, so the count of the start is right.
    expect(sumOf(merged, '2026-12-14')).toEqual(sumOf(whole, '2026-12-14'));
    expect(sumOf(whole, '2026-12-14').days).toBe(4);

    // Only the days with something of now are worked out again.
    expect(await finish(merged, 'bat2', TAP)).toBe(3);
    // Then only the comparison with the plan is left, and that needs the plans.
    expect(daysLeft(merged, today)).toBe(3);
    merged.setMeta('evalRedone', '9');
    expect(daysLeft(merged, today)).toBe(0);
    expect(energyOf(merged)).toEqual(energyOf(whole));
    expect(reportOf(merged)).toEqual(reportOf(whole));
    expect(energyOf(whole)[4]!.quarters).toBe(96 - (GAP[1] - GAP[0]) / 900);
  });

  it('keep what they cost when nobody knows the prices any more', async () => {
    const { merged } = await world();
    const before = reportOf(merged);
    await finish(merged, 'bat2', TAP, false);
    const after = reportOf(merged);
    expect(after.map(d => d.eur)).toEqual(before.map(d => d.eur));
    expect(after.every(d => d.eur !== null)).toBe(true);
  });

  it('stay as they are for as long as another meter knows less of them', async () => {
    const { merged } = await world();
    const before = energyOf(merged);
    // The user has the settings of then: a meter that is not there any more.
    merged
      .connection()
      .exec(
        `DELETE FROM quarter WHERE signal_id IN (SELECT id FROM signal WHERE key LIKE 'p1/%') AND ts >= ${GAP[1]}`
      );
    await finish(merged, 'bat2', TAP);
    const after = energyOf(merged);
    expect(after.slice(5)).toEqual(before.slice(5));
    // Of the day of the back-up that meter knows more: until 14:22.
    expect(after[4]!.quarters).toBe(57);
    expect(
      reportOf(merged)
        .slice(5)
        .map(d => d.q)
    ).toEqual([96, 96]);
  });
});
