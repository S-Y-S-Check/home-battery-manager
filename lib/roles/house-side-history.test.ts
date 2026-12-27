import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStorage } from '../db/file-storage';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import { localDayStart } from '../db/time';
import type { Aggregate, SignalDef, Storage } from '../db/types';
import {
  LEARN_B_CONFIG,
  learnProfile,
  type LearnKeys,
  type LearnResult,
} from '../ems/learner';
import {
  houseSideKeys,
  withHouseHistory,
  type HouseSideKeys,
} from './house-side-history';
import { HOUSE_SIDE } from './roles';

/**
 * 0.7.2: the side of the house in a database that has it only from some day on,
 * or never.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const files = (): Storage => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-side-'));
  dirs.push(dir);
  return new FileStorage(dir);
};
const memory = (): Storage => new SqliteStorage(sqlite, null);

const AMS = 'Europe/Amsterdam';
// Monday 21 December 2026, 00:00 local.
const MON = localDayStart(Date.parse('2026-12-21T12:00:00Z') / 1000, AMS);
const DAY = 86_400;
const Q = 900;

const signal = (key: string): SignalDef => {
  const [deviceId = '', capability = ''] = key.split('/');
  return {
    key,
    deviceId,
    capability,
    deviceName: deviceId,
    title: capability,
    units: 'W',
    kind: 'gauge',
  };
};
const agg = (
  signalId: number,
  ts: number,
  mean: number | null,
  extra: Partial<Aggregate> = {}
): Aggregate => ({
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
  ...extra,
});

const OWN = 'bat/measure_power';
const SIDE = `bat/${HOUSE_SIDE}`;
const SUN = 'pv/measure_power';
const KEYS: HouseSideKeys[] = [{ side: SIDE, own: OWN, sun: [SUN] }];

/** W per quarter of the day: the house, the panels, what the battery takes. */
const house = (q: number): number => 300 + (q % 7) * 10 + (q >= 68 ? 400 : 0);
const sunAt = (q: number): number =>
  q >= 36 && q < 64 ? 40 + 10 * (q % 30) : 0;
const takes = (q: number): number =>
  q >= 8 && q < 14 ? 1500 : q >= 70 ? -500 : 0;

/** Days from Monday on; HOUSE_SIDE is there from quarter `from` on. */
function home(
  s: Storage,
  o: { days: number; from?: number; sun?: false; plug?: true }
): Record<string, number> {
  const ids: Record<string, number> = {};
  const id = (key: string, ts: number): number =>
    (ids[key] ??= s.ensureSignal(signal(key), ts));
  const rows: Aggregate[] = [];
  for (let k = 0; k < o.days * 96; k++) {
    const ts = MON + k * Q;
    const q = k % 96;
    const side = takes(q);
    rows.push(
      agg(id('p1/measure_power', ts), ts, house(q) + side),
      agg(id(OWN, ts), ts, side + sunAt(q))
    );
    if (o.sun !== false) rows.push(agg(id(SUN, ts), ts, sunAt(q)));
    if (o.plug) rows.push(agg(id('sock/measure_power', ts), ts, side));
    if (o.from !== undefined && k >= o.from) {
      rows.push(agg(id(SIDE, ts), ts, side));
    }
  }
  s.writeAggregates('quarter', rows);
  return ids;
}
const learn = (s: Storage, side: string, days: number): LearnResult => {
  const keys: LearnKeys = {
    gridPower: 'p1/measure_power',
    consumed: null,
    returned: null,
    pvAc: [],
    batteryAc: [side],
  };
  return learnProfile(s, keys, MON + days * DAY + 3600, {
    ...LEARN_B_CONFIG,
    timeZone: AMS,
  });
};
const truth = Array.from({ length: 96 }, (_, q) => house(q));
/** Every row of the asked signal by key, over all days. */
const rowsOf = (s: Storage, key: string, days: number): Aggregate[] =>
  s.readAggregatesFor(
    'quarter',
    [s.listSignals().find(x => x.key === key)!.id],
    MON,
    MON + days * DAY
  );

describe.each([
  ['database', memory],
  ['files', files],
])('withHouseHistory (%s)', (_, open) => {
  it('the use of the house is right over all days, whenever it was recorded', () => {
    // Never, from the middle of the third day on, and always.
    for (const from of [undefined, 2 * 96 + 50, 0]) {
      const s = open();
      home(s, { days: 5, plug: true, ...(from === undefined ? {} : { from }) });
      const at = withHouseHistory(s, KEYS);
      const got = learn(at, SIDE, 5);
      expect(got.days.map(d => d.load)).toEqual(Array(5).fill(truth));
      expect(got).toEqual(learn(s, 'sock/measure_power', 5));
      // Until 0.7.1: too little use in the sun.
      const before = learn(s, OWN, 5).days[0]!.load;
      expect(before[50]).toBe(truth[50]! - sunAt(50));
      s.close();
    }
  });

  it('a battery without panels: its own power, row for row, and nothing new', () => {
    const s = open();
    home(s, { days: 2, sun: false });
    const before = s.listSignals();
    for (const sun of [[], [SUN]]) {
      const at = withHouseHistory(s, [{ ...KEYS[0]!, sun }]);
      expect(rowsOf(at, SIDE, 2)).toEqual(rowsOf(s, OWN, 2));
    }
    expect(s.listSignals()).toEqual(before);
    s.close();
  });
});

describe('withHouseHistory: one quarter', () => {
  const T = MON + 40 * Q;
  /** The quarter as it was recorded, and what is asked of it. */
  const look = (
    side: Aggregate | null,
    own: Partial<Aggregate> | null,
    sun: Partial<Aggregate> | null,
    keys = KEYS
  ): Aggregate | undefined => {
    const s = memory();
    const id = (key: string): number => s.ensureSignal(signal(key), MON);
    const rows: Aggregate[] = [];
    if (own) rows.push(agg(id(OWN), T, 600, own));
    if (sun) rows.push(agg(id(SUN), T, 200, sun));
    if (side) rows.push({ ...side, signalId: id(SIDE) });
    s.writeAggregates('quarter', rows);
    const at = withHouseHistory(s, keys);
    const signals = at.listSignals().filter(x => x.key === SIDE);
    expect(signals.length).toBeLessThan(2);
    const got = at.readAggregatesFor(
      'quarter',
      signals.map(x => x.id),
      T,
      T + Q
    );
    expect(got.length).toBeLessThan(2);
    return got[0];
  };
  const kept = (mean: number, n: number) => agg(0, T, mean, { n });

  it('recorded all of it: as it is', () => {
    expect(look(kept(390, 15), {}, {})).toMatchObject({ mean: 390, n: 15 });
    // The battery was away for a while: both missed those minutes.
    expect(look(kept(390, 6), { n: 6 }, { n: 6 })).toMatchObject({
      mean: 390,
      n: 6,
    });
  });

  it('a part of it (it began, or a restart): worked out over all of it', () => {
    expect(look(kept(900, 4), {}, {})).toMatchObject({ mean: 400, n: 15 });
    // The panels are not in the database: the better of the two.
    expect(look(kept(390, 9), {}, null)).toMatchObject({ mean: 390, n: 9 });
    expect(look(kept(900, 4), {}, null)).toMatchObject({ mean: 600, n: 15 });
  });

  it('the panels silent for that quarter: its own power, as until 0.7.1', () => {
    expect(look(null, {}, { mean: null, n: 0 })?.mean).toBe(600);
  });

  it('no reading of the battery stays none', () => {
    expect(look(null, { mean: null, n: 0 }, {})).toMatchObject({
      mean: null,
      n: 0,
    });
    expect(look(null, null, {})).toBeUndefined();
  });

  it('how far apart its minutes can be: never less than they were', () => {
    // 600 W with 0 to 400 W of sun: from 200 W to 600 W.
    const a = look(
      null,
      { min: 600, max: 600 },
      { mean: 200, min: 0, max: 400, first: 0, last: 400 }
    )!;
    expect([a.min, a.max, a.first, a.last]).toEqual([200, 600, 600, 200]);
    // In the dark exactly its own: a steady night stays steady.
    const night = look(
      null,
      { mean: 30, min: 20, max: 45 },
      { mean: 0, min: 0, max: 0, first: 0, last: 0 }
    )!;
    expect([night.mean, night.min, night.max]).toEqual([30, 20, 45]);
  });
});

describe('withHouseHistory: around it', () => {
  it('with a meter at every battery it is the database itself', () => {
    const s = memory();
    expect(withHouseHistory(s, [])).toBe(s);
    // Nothing recorded of the battery yet: a new home.
    expect(withHouseHistory(s, KEYS)).toBe(s);
  });

  it('the same one as long as nothing changed: some readers remember it', () => {
    const s = memory();
    home(s, { days: 1 });
    const at = withHouseHistory(s, KEYS);
    expect(withHouseHistory(s, KEYS)).toBe(at);
    const seen = (x: Storage) =>
      x.listSignals().find(y => y.key === SIDE)!.lastSeen;
    s.ensureSignal(signal(OWN), MON + 2 * DAY);
    expect(seen(at)).toBe(MON + 2 * DAY);
    // Its first minute of its own: from here on that is what is read.
    const id = s.ensureSignal(signal(SIDE), MON + 2 * DAY);
    const next = withHouseHistory(s, KEYS);
    expect(next).not.toBe(at);
    expect(next.listSignals().find(x => x.key === SIDE)!.id).toBe(id);
    expect(next.listSignals()).toHaveLength(s.listSignals().length);
  });

  it('the raw minutes too, up to where it was recorded', () => {
    const s = memory();
    const id = (key: string) => s.ensureSignal(signal(key), MON);
    const [own, sun, p1] = [id(OWN), id(SUN), id('p1/measure_power')];
    const minute = (at: number, values: Array<[number, number | null]>) =>
      s.writeMinute(
        { ts: MON + at * 60, ok: 1, failed: 0 },
        values.map(([signalId, value]) => ({
          ...{ signalId, ts: MON + at * 60, value },
        }))
      );
    minute(0, [
      [own, 700],
      [sun, 300],
      [p1, 900],
    ]);
    minute(1, [[p1, 910]]);
    minute(2, [[sun, 100]]);
    minute(3, [[own, 500]]);
    minute(4, [[own, null]]);
    // Of the next quarter the panels are not known: its own power.
    minute(15, [[own, 640]]);
    // And of this one only the panels: nothing.
    minute(30, [[sun, 100]]);
    const raw = (keys: HouseSideKeys[]) => {
      const x = withHouseHistory(s, keys);
      const side = x.listSignals().find(y => y.key === SIDE)?.id;
      const rows = x.readRaw(MON, MON + 7200);
      expect(rows.filter(r => r.signalId !== side)).toEqual(
        s.readRaw(MON, MON + 7200).filter(r => r.signalId !== side)
      );
      return rows
        .filter(r => r.signalId === side)
        .map(r => [(r.ts - MON) / 60, r.value]);
    };
    const before = [
      ...[0, 2, 3].map((at, k) => [at, [400, 600, 400][k]]),
      [4, null],
      [15, 640],
    ];
    expect(raw(KEYS)).toEqual(before);
    // From its first own minute on that is what counts.
    const side = id(SIDE);
    minute(46, [
      [own, 700],
      [sun, 300],
    ]);
    minute(47, [
      [own, 800],
      [side, 511],
    ]);
    minute(48, [[own, 900]]);
    minute(60, [
      [own, 900],
      [sun, 300],
      [side, 611],
    ]);
    expect(raw(KEYS)).toEqual([...before, [46, 400], [47, 511], [60, 611]]);
  });

  it('the other signals and everything that is written go straight through', () => {
    const s = memory();
    const ids = home(s, { days: 1 });
    const at = withHouseHistory(s, KEYS);
    const both = [ids['p1/measure_power']!, ids[OWN]!];
    expect(at.readAggregatesFor('quarter', both, MON, MON + DAY)).toEqual(
      s.readAggregatesFor('quarter', both, MON, MON + DAY)
    );
    at.setMeta('x', 'y');
    at.writeContext([{ ts: MON, source: 'a', key: 'b', value: 'c' }]);
    expect(s.getMeta('x')).toBe('y');
    expect(at.readContextFor(['a'], MON, MON + 1)).toHaveLength(1);
    expect([at.kind, at.layer]).toEqual([s.kind, s.layer]);
    // Asked together: ordered by time, each signal once per quarter.
    const side = at.listSignals().find(x => x.key === SIDE)!;
    const rows = at.readAggregatesFor(
      'quarter',
      [...both, side.id],
      MON,
      MON + DAY
    );
    expect(rows).toHaveLength(3 * 96);
    expect(rows.map(r => r.ts)).toEqual(
      rows.map(r => r.ts).sort((a, b) => a - b)
    );
    expect(side).toMatchObject({ capability: HOUSE_SIDE, firstSeen: MON });
  });

  it('Homey’s own history from before the app: the panels off it as well', () => {
    const s = memory();
    const own = s.ensureSignal(signal(OWN), MON);
    const sun = s.ensureSignal(signal(SUN), MON);
    s.writeInsights([
      { signalId: own, ts: MON, res: 3600, value: 700 },
      { signalId: sun, ts: MON, res: 3600, value: 300 },
      { signalId: own, ts: MON + 3600, res: 3600, value: 500 },
    ]);
    const at = withHouseHistory(s, KEYS);
    const id = at.listSignals().find(x => x.key === SIDE)!.id;
    expect(
      at.readInsightsFor([id], MON, MON + DAY).map(r => [r.signalId, r.value])
    ).toEqual([
      [id, 400],
      [id, 500],
    ]);
    expect(at.readInsightsFor([own], MON, MON + DAY)).toHaveLength(2);
  });

  it('two batteries: nobody says whose the panels are', () => {
    const ref = (deviceId: string, capability: string) => ({
      deviceId,
      capability,
    });
    const sides = [ref('bat', HOUSE_SIDE), ref('sock2', 'measure_power')];
    const sun = [ref('pv', 'measure_power')];
    expect(houseSideKeys(sides, sun, 1)).toEqual(KEYS);
    expect(houseSideKeys(sides, sun, 2)).toEqual([{ ...KEYS[0]!, sun: [] }]);
    expect(houseSideKeys(sides.slice(1), sun, 1)).toEqual([]);
  });
});
