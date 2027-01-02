import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStorage } from '../db/file-storage';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import { localDayStart } from '../db/time';
import type { Aggregate, SignalDef, SignalKind, Storage } from '../db/types';
import { parseAliases, SIGNAL_ALIASES_META } from '../report/alias';
import type { DeviceSnapshot } from '../webapi/devices';
import {
  bothMeasured,
  cutOf,
  lastRealS,
  measuresSinceS,
  mergeDevice,
  stopOf,
} from './merge-devices';
import { META, Summarizer } from './summarizer';

/**
 * 0.6.4: a plug replaced by another, with the real storage of both kinds and
 * the real summarizer. The two faults of the merge up to 0.6.3 first: a plug
 * that froze was averaged into the new one, and two plugs that both measured
 * counted twice.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const memory = (): Storage => new SqliteStorage(sqlite, null);

/**
 * The same rows in plain files. The minutes are made in memory: a file per
 * hour, written once a minute, would make these tests take a minute.
 */
function inFiles(from: Storage): Storage {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-cut-'));
  dirs.push(dir);
  const s = new FileStorage(path.join(dir, 'db'));
  for (const { id, firstSeen, lastSeen, ...d } of from.listSignals()) {
    expect(s.ensureSignal(d, firstSeen)).toBe(id);
    s.ensureSignal(d, lastSeen);
  }
  const end = 1e11;
  const minutes = from.readMinutes(0, end);
  if (minutes.length > 0) {
    s.writeMinute(minutes[minutes.length - 1]!, from.readRaw(0, end));
  }
  for (const level of ['quarter', 'hour', 'day'] as const) {
    s.writeAggregates(level, from.readAggregates(level, 0, end));
  }
  for (const key of Object.values(META)) {
    const v = from.getMeta(key);
    if (v !== null) s.setMeta(key, v);
  }
  return s;
}

const KINDS: Array<[string, (s: Storage) => Storage]> = [
  ['SQLite', s => s],
  ['files', inFiles],
];

const AMS = 'Europe/Amsterdam';
// Monday 14-12-2026, 00:00 in Amsterdam.
const DAY = Date.parse('2026-12-13T23:00:00Z') / 1000;
const H = 3600;

const NEW: DeviceSnapshot = {
  id: 'new',
  name: 'Nieuw',
  zoneId: null,
  className: 'socket',
  driverId: 'homey:app:other:plug',
  available: true,
  capabilities: Object.fromEntries(
    ['measure_power', 'meter_power'].map(id => [
      id,
      {
        id,
        type: 'number' as const,
        title: id,
        units: id === 'meter_power' ? 'kWh' : 'W',
        value: 1,
        getable: true,
        lastUpdated: null,
      },
    ])
  ),
};

function def(
  device: string,
  capability = 'measure_power',
  kind: SignalKind = 'gauge'
): SignalDef {
  return {
    key: `${device}/${capability}`,
    deviceId: device,
    capability,
    deviceName: device,
    title: capability,
    units: kind === 'counter' ? 'kWh' : 'W',
    kind,
  };
}

/** Records minutes as the recorder does, and summarises as the app does. */
class World {
  private sum: Summarizer;
  private readonly last = new Map<number, [number, number | null]>();
  constructor(
    public s: Storage,
    private readonly kind: (s: Storage) => Storage = x => x
  ) {
    this.sum = new Summarizer(s, () => AMS);
  }
  /** Goes on in the kind of storage of this test. */
  store(): Storage {
    this.s = this.kind(this.s);
    this.sum = new Summarizer(this.s, () => AMS);
    return this.s;
  }
  id(d: SignalDef, at: number): number {
    return this.s.ensureSignal(d, at);
  }
  /** Minutes from `a` up to `b`: per signal its value then. */
  run(
    a: number,
    b: number,
    of: Array<[SignalDef, (t: number) => number | null]>
  ): void {
    for (let t = a; t < b; t += 60) {
      const q = Math.floor(t / 900);
      const rows = [];
      for (const [d, f] of of) {
        const id = this.id(d, t);
        const v = f(t);
        const was = this.last.get(id);
        if (!was || was[0] !== q || was[1] !== v) {
          rows.push({ signalId: id, ts: t, value: v });
        }
        this.last.set(id, [q, v]);
      }
      this.s.writeMinute({ ts: t, ok: 1, failed: 0 }, rows);
      if (t % 900 === 0) this.sum.run(t);
    }
    this.sum.run(b);
  }
  merge(nowS: number, device: DeviceSnapshot | null = null): number {
    this.store();
    const cutS = cutOf(this.s, 'old', 'new', device, nowS);
    const stopS = stopOf(this.s, 'old', device, nowS);
    mergeDevice(this.s, 'old', NEW, [], { stopS, nowS, timeZone: AMS });
    this.last.clear();
    return cutS;
  }
  rows(level: 'quarter' | 'hour' | 'day', a: number, b: number): Aggregate[] {
    const id = this.s
      .listSignals()
      .find(x => x.key === 'new/measure_power')!.id;
    return this.s.readAggregatesFor(level, [id], a, b);
  }
}

const kwh = (rows: readonly Aggregate[]): number =>
  rows.reduce((t, r) => t + ((r.mean ?? 0) * r.n) / 60_000, 0);

/** The device as Homey shows it, last changed at `atS`. */
const paired = (atS: number, w = 800): DeviceSnapshot => ({
  ...NEW,
  id: 'old',
  name: 'Oud',
  capabilities: {
    measure_power: {
      ...NEW.capabilities.measure_power!,
      value: w,
      lastUpdated: new Date(atS * 1000).toISOString(),
    },
  },
});

describe.each(KINDS)('a replaced plug, %s', (_kind, kind) => {
  it('a plug frozen at 800 W next to the new one at 10 W gives 10 W, not 405', () => {
    const w = new World(memory(), kind);
    const froze = DAY + 9 * H + 60;
    // Until 09:01 it really measured 800 W, then Homey kept that value.
    w.run(DAY + 8 * H, DAY + 10 * H, [[def('old'), () => 800]]);
    w.run(DAY + 10 * H, DAY + 13 * H, [
      [def('old'), () => 800],
      [def('new'), () => 10],
    ]);
    const cutS = w.merge(DAY + 13 * H, paired(froze));
    expect(cutS).toBe(DAY + 9 * H + 900);

    const q = w.rows('quarter', DAY + 8 * H, DAY + 13 * H);
    expect(q.filter(r => r.ts < cutS).map(r => r.mean)).toEqual(
      Array(5).fill(800)
    );
    // From where it froze to where the new one began: nothing is known.
    expect(q.some(r => r.ts >= cutS && r.ts < DAY + 10 * H)).toBe(false);
    expect(q.filter(r => r.ts >= DAY + 10 * H).map(r => r.mean)).toEqual(
      Array(12).fill(10)
    );
    // The hour in which it froze: only its real quarter is left.
    const hours = w.rows('hour', DAY + 8 * H, DAY + 13 * H);
    expect(hours.map(r => [(r.ts - DAY) / H, r.mean, r.n])).toEqual([
      [8, 800, 60],
      [9, 800, 15],
      [10, 10, 60],
      [11, 10, 60],
      [12, 10, 60],
    ]);
  });

  it('two plugs that both measured do not count twice', () => {
    const w = new World(memory(), kind);
    w.run(DAY + 6 * H, DAY + 10 * H, [[def('old'), () => 500]]);
    // Side by side for two hours (one behind the other): the same 500 W.
    w.run(DAY + 10 * H, DAY + 12 * H, [
      [def('old'), () => 500],
      [def('new'), () => 500],
    ]);
    w.run(DAY + 12 * H, DAY + 14 * H, [
      [def('old'), () => null],
      [def('new'), () => 500],
    ]);
    const cutS = w.merge(DAY + 14 * H);
    expect(cutS).toBe(DAY + 10 * H);
    for (const level of ['quarter', 'hour'] as const) {
      expect(kwh(w.rows(level, DAY, DAY + 24 * H))).toBeCloseTo(4, 9);
    }
  });

  it('works out the hour and the day of the cut again', () => {
    const w = new World(memory(), kind);
    w.run(DAY + 20 * H, DAY + 24 * H, [[def('old'), () => 800]]);
    // The day after: real until 10:20, then frozen, to the evening.
    w.run(DAY + 24 * H, DAY + 34 * H + 1200, [[def('old'), () => 800]]);
    w.run(DAY + 34 * H + 1200, DAY + 44 * H, [
      [def('old'), () => 800],
      [def('new'), () => 100],
    ]);
    w.run(DAY + 44 * H, DAY + 50 * H, [[def('new'), () => 100]]);
    const cutS = w.merge(DAY + 50 * H);
    // The new one began at 10:20: from that quarter on it counts.
    expect(cutS).toBe(DAY + 34 * H + 900);
    const day = w.rows('day', DAY + 24 * H, DAY + 48 * H);
    expect(day).toHaveLength(1);
    const quarters = w.rows('quarter', DAY + 24 * H, DAY + 48 * H);
    expect(day[0]!.n).toBe(quarters.reduce((n, r) => n + r.n, 0));
    expect(kwh(day)).toBeCloseTo(kwh(quarters), 6);
    expect(kwh(day)).toBeCloseTo(10.25 * 0.8 + (24 - 10 - 1 / 3) * 0.1, 6);
    const hour = w.rows('hour', DAY + 34 * H, DAY + 35 * H)[0]!;
    expect([hour.n, hour.first, hour.last]).toEqual([55, 800, 100]);
  });

  it('a second time changes nothing', () => {
    const w = new World(memory(), kind);
    w.run(DAY + 6 * H, DAY + 9 * H, [[def('old'), () => 300]]);
    w.run(DAY + 9 * H, DAY + 12 * H, [
      [def('old'), () => 300],
      [def('new'), () => 10],
    ]);
    const cutS = w.merge(DAY + 12 * H, paired(DAY + 9 * H + 5));
    const all = (): unknown =>
      (['quarter', 'hour', 'day'] as const).map(l => w.rows(l, 0, DAY * 2));
    const once = all();
    const again = mergeDevice(w.s, 'old', NEW, [], {
      stopS: cutS,
      nowS: DAY + 12 * H,
      timeZone: AMS,
    });
    expect(again).toMatchObject({ signals: 0, raw: 0, quarter: 0 });
    expect(all()).toEqual(once);
  });

  it('keeps what the old plug measured while the new one lay in a drawer', () => {
    const w = new World(memory(), kind);
    w.run(DAY + 1 * H, DAY + 2 * H, [
      [def('old'), () => 200],
      [def('new'), () => 5], // tried out on a desk
    ]);
    // Two days in a drawer: unreachable, so no value.
    w.run(DAY + 2 * H, DAY + 50 * H, [
      [def('old'), t => 200 + (t % 7)],
      [def('new'), () => null],
    ]);
    w.run(DAY + 50 * H, DAY + 52 * H, [
      [def('old'), () => null],
      [def('new'), () => 90],
    ]);
    expect(w.merge(DAY + 52 * H)).toBe(DAY + 50 * H);
    const q = w.rows('quarter', DAY + 1 * H, DAY + 52 * H);
    // The hour on the desk: the new one, once. Then the old one, all of it.
    expect(q.slice(0, 4).map(r => [r.mean, r.n])).toEqual(
      Array(4).fill([5, 15])
    );
    const drawer = q.filter(r => r.ts >= DAY + 2 * H && r.ts < DAY + 50 * H);
    expect(drawer).toHaveLength(48 * 4);
    expect(drawer.every(r => r.n === 15 && r.mean! >= 200)).toBe(true);
    const hour = w.rows('hour', DAY + 1 * H, DAY + 2 * H)[0]!;
    expect([hour.mean, hour.n]).toEqual([5, 60]);
  });

  it('a counter starts anew: no energy from the jump between two plugs', () => {
    const w = new World(memory(), kind);
    const old = def('old', 'meter_power', 'counter');
    const next = def('new', 'meter_power', 'counter');
    // 1 kW all the time. The old plug stands at 5 kWh, the new one at 900.
    const count = (start: number, a: number) => (t: number) =>
      start + (t - a) / 3600;
    const a = DAY + 8 * H;
    const b = DAY + 9 * H;
    w.run(a, b, [
      [def('old'), () => 1000],
      [old, count(5, a)],
    ]);
    expect(w.merge(b, paired(b - 60, 1000))).toBe(b);
    w.run(b, b + H + 60, [
      [def('new'), () => 1000],
      [next, count(900, b)],
    ]);
    const id = w.s.listSignals().find(x => x.key === 'new/meter_power')!.id;
    const rows = w.s.readAggregatesFor('quarter', [id], a, b + H);
    expect(rows).toHaveLength(8);
    for (const r of rows) {
      expect(r.delta).toBeGreaterThan(0.2);
      expect(r.delta).toBeLessThan(0.26);
      expect(r.rise).toBeLessThan(0.26);
    }
  });

  it('never gives the id of a merged signal to another one', () => {
    const w = new World(memory(), kind);
    w.run(DAY, DAY + H, [[def('new'), () => 10]]);
    w.run(DAY + H, DAY + 2 * H, [
      [def('old'), () => 20],
      [def('new'), () => null],
    ]);
    const of = (key: string): number =>
      w.s.listSignals().find(x => x.key === key)!.id;
    const old = of('old/measure_power');
    const to = of('new/measure_power');
    expect(old).toBeGreaterThan(to);
    w.merge(DAY + 2 * H);
    const { s } = w;
    expect(s.ensureSignal(def('third'), DAY + 2 * H)).toBe(old + 1);
    // And the rows of the report that hold the old id find the new one.
    expect(parseAliases(s.getMeta(SIGNAL_ALIASES_META))).toEqual([
      { from: old, to, until: '2026-12-14' },
    ]);
  });

  it('cuts one signal and no other', () => {
    const w = new World(memory(), kind);
    w.run(DAY, DAY + 3 * H, [
      [def('old'), () => 20],
      [def('new'), () => 10],
    ]);
    const s = w.store();
    const [a, b] = [def('old').key, def('new').key].map(
      k => s.listSignals().find(x => x.key === k)!.id
    ) as [number, number];
    expect(s.cutSignal('nobody/measure_power', 0)).toBeNull();
    expect(s.cutSignal('old/measure_power', DAY + H, DAY + 2 * H)).toEqual({
      raw: 4,
      quarter: 4,
      hour: 1,
      day: 0,
      insights: 0,
    });
    const left = (id: number): number[] =>
      s
        .readAggregatesFor('quarter', [id], DAY, DAY + 3 * H)
        .map(r => (r.ts - DAY) / 900);
    expect(left(a)).toEqual([0, 1, 2, 3, 8, 9, 10, 11]);
    expect(left(b)).toHaveLength(12);
    // Without an end: to the last row.
    expect(s.cutSignal('old/measure_power', DAY + 2 * H)).toMatchObject({
      raw: 4,
      quarter: 4,
    });
    expect(left(a)).toEqual([0, 1, 2, 3]);
  });

  it('a replaced device keeps its own Insights blocks', () => {
    const s = kind(memory());
    const a = s.ensureSignal(def('old'), DAY);
    const b = s.ensureSignal(def('new'), DAY + 10 * H);
    const block = (signalId: number, ts: number, value: number) => ({
      signalId,
      ts,
      res: 3600,
      value,
    });
    s.writeInsights([
      block(a, DAY - 2 * H, 111),
      block(b, DAY - 2 * H, 7),
      block(b, DAY - 1 * H, 8),
    ]);
    const to = {
      key: 'new/measure_power',
      deviceId: 'new',
      capability: 'measure_power',
      deviceName: 'Nieuw',
    };
    s.mergeSignal('old/measure_power', to, [[DAY + 10 * H, DAY * 2]]);
    // Under the id of the one that was recorded first.
    expect(s.readInsights(0, DAY * 2).map(r => [r.signalId, r.value])).toEqual([
      [a, 111],
      [a, 8],
    ]);
    expect(s.listSignals().map(x => [x.id, x.key])).toEqual([
      [a, 'new/measure_power'],
    ]);
  });

  it('every value has a moment of its own: nothing goes that nothing replaces', () => {
    const w = new World(memory(), kind);
    const temp = (d: string): SignalDef => def(d, 'measure_temperature');
    const count = (d: string): SignalDef => def(d, 'meter_power', 'counter');
    // Thirty hours of three values. The new one records only its power, from
    // hour 20, and its counter from hour 26.
    w.run(DAY, DAY + 20 * H, [
      [def('old'), () => 100],
      [temp('old'), () => 20],
      [count('old'), t => (t - DAY) / H],
    ]);
    w.run(DAY + 20 * H, DAY + 26 * H, [
      [def('old'), () => 100],
      [temp('old'), () => 20],
      [count('old'), t => (t - DAY) / H],
      [def('new'), () => 50],
    ]);
    w.run(DAY + 26 * H, DAY + 30 * H, [
      [def('old'), () => 100],
      [temp('old'), () => 20],
      [count('old'), t => (t - DAY) / H],
      [def('new'), () => 50],
      [count('new'), t => 500 + (t - DAY) / H],
    ]);
    w.merge(DAY + 30 * H);
    const of = (capability: string): Aggregate[] => {
      const id = w.s.listSignals().find(x => x.key === `new/${capability}`)!.id;
      return w.s.readAggregatesFor('quarter', [id], DAY, DAY + 40 * H);
    };
    const power = of('measure_power');
    expect(power).toHaveLength(120);
    expect(power.filter(r => r.mean === 50)).toHaveLength(40);
    expect(of('measure_temperature').map(r => r.mean)).toEqual(
      Array(120).fill(20)
    );
    const kWh = of('meter_power');
    expect(kWh).toHaveLength(120);
    expect(kWh.filter(r => r.last! < 400)).toHaveLength(26 * 4);
    expect(w.s.listSignals().every(x => x.deviceId === 'new')).toBe(true);
  });

  it('writes only the rows of the one that was recorded later', () => {
    // Twenty days of the old plug, two hours of the new one: moving the old
    // rows took 20 s on a pc for a year of data, without any guard meanwhile.
    const s = memory();
    const a = s.ensureSignal(def('old'), DAY);
    const b = s.ensureSignal(def('new'), DAY + 478 * H);
    const row = (signalId: number, ts: number, mean: number): Aggregate => ({
      signalId,
      ts,
      n: 15,
      mean,
      min: mean,
      max: mean + 1,
      first: mean,
      last: mean,
      delta: null,
      rise: null,
    });
    const rows: Aggregate[] = [];
    for (let t = DAY; t < DAY + 480 * H; t += 900) {
      rows.push(row(a, t, 800));
      if (t >= DAY + 478 * H) rows.push(row(b, t, 10));
    }
    s.writeAggregates('quarter', rows);
    const all = kind(s);
    let written = 0;
    if (all instanceof FileStorage) {
      const files = all as unknown as { rewrite(f: string, l: unknown): void };
      const real = files.rewrite.bind(all);
      files.rewrite = (f, l) => {
        written++;
        real(f, l);
      };
    }
    const changes = (): number =>
      all instanceof SqliteStorage
        ? Number(
            (
              all as unknown as {
                db: { prepare(q: string): { get(): { n: number } } };
              }
            ).db
              .prepare('SELECT total_changes() AS n')
              .get().n
          )
        : written;
    const before = changes();
    const nowS = DAY + 480 * H;
    mergeDevice(all, 'old', NEW, [], {
      stopS: DAY + 470 * H,
      nowS,
      timeZone: AMS,
    });
    // Cut: 10 hours of 4 quarters; moved: 2 hours. Of 1 928 rows, 20 files.
    expect(changes() - before).toBeLessThan(all.kind === 'sqlite' ? 60 : 6);
    const [now] = all.listSignals();
    expect([now!.id, now!.key]).toEqual([a, 'new/measure_power']);
    const left = all.readAggregates('quarter', 0, nowS);
    expect(left).toHaveLength(470 * 4 + 8);
    expect(left.every(r => r.signalId === a)).toBe(true);
    // Its id goes to nobody else.
    expect(all.ensureSignal(def('third'), nowS)).toBe(b + 1);
  });

  it('nothing of an hour is left: its row goes as well', () => {
    const w = new World(memory(), kind);
    // Real until 08:30; the app was off from 07:55 to 08:46, in which the plug
    // stopped at 800 W. Of the hour from 8 there are only frozen minutes.
    w.run(DAY + 6 * H, DAY + 7 * H + 3300, [[def('old'), () => 300]]);
    w.run(DAY + 8 * H + 2760, DAY + 11 * H, [[def('old'), () => 800]]);
    const stopped = DAY + 8 * H + 1800;
    w.store();
    expect(stopOf(w.s, 'old', paired(stopped), DAY + 11 * H)).toBe(
      DAY + 8 * H + 2700
    );
    w.merge(DAY + 11 * H, paired(stopped));
    expect(w.rows('quarter', DAY + 8 * H, DAY + 11 * H)).toEqual([]);
    expect(
      w.rows('hour', DAY, DAY + 24 * H).map(r => [(r.ts - DAY) / H, r.mean])
    ).toEqual([
      [6, 300],
      [7, 300],
    ]);
  });

  it('nothing of a day is left: its row goes as well', () => {
    const w = new World(memory(), kind);
    w.run(DAY + 20 * H, DAY + 23 * H, [[def('old'), () => 300]]);
    // Off over midnight; on again at 02:46 with a plug that stopped at 02:40.
    w.run(DAY + 26 * H + 2760, DAY + 50 * H, [[def('old'), () => 800]]);
    w.merge(DAY + 50 * H, paired(DAY + 26 * H + 2400));
    expect(
      w.rows('day', DAY, DAY + 60 * H).map(r => [(r.ts - DAY) / H, r.mean])
    ).toEqual([[0, 300]]);
  });
});

describe('a move of files that stops halfway', () => {
  it('ends the same when it is done again', () => {
    const base = new World(memory());
    base.run(DAY + 18 * H, DAY + 26 * H, [[def('old'), () => 800]]);
    base.run(DAY + 26 * H, DAY + 28 * H, [
      [def('old'), () => 800],
      [def('new'), () => 10],
    ]);
    const all = (s: Storage): unknown => [
      s.readRaw(0, DAY * 2),
      ...(['quarter', 'hour', 'day'] as const).map(l =>
        s.readAggregates(l, 0, DAY * 2)
      ),
      s.listSignals(),
    ];
    const run = (s: Storage) => {
      const nowS = DAY + 28 * H;
      const stopS = stopOf(s, 'old', paired(DAY + 25 * H), nowS);
      mergeDevice(s, 'old', NEW, [], { stopS, nowS, timeZone: AMS });
    };
    const whole = inFiles(base.s);
    run(whole);
    let stops = 0;
    for (let at = 1; ; at++) {
      const s = inFiles(base.s);
      const files = s as unknown as { rewrite(f: string, l: unknown): void };
      const real = files.rewrite.bind(s);
      let n = 0;
      files.rewrite = (f, l) => {
        if (++n >= at) throw new Error('disk full');
        real(f, l);
      };
      try {
        run(s);
      } catch {
        // stopped
      }
      if (n < at) break;
      stops++;
      files.rewrite = real;
      run(s);
      expect(all(s), `stop ${at}`).toEqual(all(whole));
    }
    expect(stops).toBeGreaterThan(5);
  });
});

describe('the moment the new device takes over', () => {
  const s = (): World => new World(memory());
  const old = (w: World) => w.s.listSignals().filter(x => x.deviceId === 'old');

  it('gone from Homey: the last known value', () => {
    const w = s();
    w.run(DAY, DAY + 2 * H, [[def('old'), t => 100 + (t % 5)]]);
    w.run(DAY + 2 * H, DAY + 4 * H, [[def('old'), () => null]]);
    expect(lastRealS(w.s, old(w), null, DAY + 4 * H)).toBe(DAY + 2 * H - 1);
  });

  it('gone, after two days at exactly the same power: where that began', () => {
    const w = s();
    w.run(DAY, DAY + H, [[def('old'), t => 100 + (t % 5)]]);
    w.run(DAY + H, DAY + 50 * H, [[def('old'), () => 800]]);
    expect(lastRealS(w.s, old(w), null, DAY + 50 * H)).toBe(DAY + H);
    // Shorter, or at 0 W, it may well have been real.
    const short = s();
    short.run(DAY, DAY + 40 * H, [[def('old'), () => 800]]);
    expect(lastRealS(short.s, old(short), null, DAY + 40 * H)).toBe(
      DAY + 40 * H - 1
    );
    const zero = s();
    zero.run(DAY, DAY + 60 * H, [[def('old'), () => 0]]);
    expect(lastRealS(zero.s, old(zero), null, DAY + 60 * H)).toBe(
      DAY + 60 * H - 1
    );
  });

  it('still in Homey: its last change, and never later than now', () => {
    const w = s();
    w.run(DAY, DAY + H, [[def('old'), () => 800]]);
    expect(lastRealS(w.s, old(w), paired(DAY + 1234), DAY + H)).toBe(
      DAY + 1234
    );
    expect(lastRealS(w.s, old(w), paired(DAY + 9 * H), DAY + H)).toBe(DAY + H);
    // Nothing recorded, nothing in Homey.
    expect(lastRealS(w.s, [], null, DAY + H)).toBeNull();
  });

  it('0.7.8: out of reach: what was recorded, not what Homey still writes', () => {
    const w = s();
    w.run(DAY, DAY + H, [[def('old'), t => 100 + (t % 5)]]);
    w.run(DAY + H, DAY + 3 * H, [[def('old'), () => null]]);
    const at = (atS: number, available = false) =>
      lastRealS(w.s, old(w), { ...paired(atS), available }, DAY + 3 * H);
    expect(at(DAY + 3 * H)).toBe(DAY + H - 1);
    // Its last change was before the end of that quarter.
    expect(at(DAY + H - 400)).toBe(DAY + H - 400);
    expect(at(DAY + 3 * H, true)).toBe(DAY + 3 * H);
    // Its app goes on writing why it cannot reach it.
    const d = paired(DAY + H - 400);
    const c = d.capabilities.measure_power!;
    const lastUpdated = new Date((DAY + 3 * H) * 1000).toISOString();
    const capabilities = {
      ...d.capabilities,
      connection_error: {
        ...c,
        id: 'connection_error',
        value: 'x',
        lastUpdated,
      },
    };
    const last = (available: boolean) =>
      lastRealS(w.s, old(w), { ...d, available, capabilities }, DAY + 3 * H);
    expect(last(false)).toBe(DAY + H - 1);
    // In reach it is as it was: nothing says that it did not measure.
    expect(last(true)).toBe(DAY + 3 * H);
  });

  // Found in a review of 0.7.8: a plug at exactly the same stand-by power for
  // days did measure, and its counter went on.
  it('0.7.8: out of reach after days at the same power: nothing is cut off', () => {
    const w = s();
    const kwh = (t: number) => (t - DAY) / 36_000;
    const counter = def('old', 'meter_power', 'counter');
    w.run(DAY, DAY + 60 * H, [
      [def('old'), () => 3],
      [counter, kwh],
    ]);
    w.run(DAY + 60 * H, DAY + 61 * H, [
      [def('old'), () => null],
      [counter, () => null],
    ]);
    const d = { ...paired(DAY + H, 3), available: false };
    const c = d.capabilities.measure_power!;
    const lastUpdated = new Date((DAY + 60 * H - 300) * 1000).toISOString();
    const capabilities = {
      ...d.capabilities,
      meter_power: { ...c, id: 'meter_power', value: 6, lastUpdated },
    };
    const last = (x: DeviceSnapshot) => lastRealS(w.s, old(w), x, DAY + 61 * H);
    expect(last({ ...d, capabilities })).toBe(DAY + 60 * H - 1);
  });

  // Found in the second review of 0.7.8, on random plugs.
  describe('0.7.8: what was really measured after the last change in Homey', () => {
    const out = (atS: number, w0: number | null, more = {}): DeviceSnapshot => {
      const d = { ...paired(atS, w0 as number), available: false };
      return { ...d, ...more };
    };
    const world = (w0: (t: number) => number | null, until = 70): World => {
      const w = s();
      w.run(DAY, DAY + 5 * H, [[def('old'), t => 100 + (t % 7)]]);
      w.run(DAY + 5 * H, DAY + until * H, [[def('old'), w0]]);
      w.run(DAY + until * H, DAY + (until + 1) * H, [[def('old'), () => null]]);
      return w;
    };
    const stop = (w: World, d: DeviceSnapshot, h = 71): number =>
      (lastRealS(w.s, old(w), d, DAY + h * H)! + 1 - DAY) / H;

    it('days at 0 W, then out of the wall', () => {
      expect(
        stop(
          world(() => 0),
          out(DAY + 5 * H, 0)
        )
      ).toBe(70);
    });

    it('a power that was emptied when it went', () => {
      const w = world(t => 1 + ((t / 60) % 5) / 10);
      const d = out(DAY + 70 * H, null);
      const c = d.capabilities.measure_power!;
      const lastUpdated = new Date((DAY + 30 * H) * 1000).toISOString();
      const counter = { ...c, id: 'meter_power', value: 5, lastUpdated };
      const capabilities = { ...d.capabilities, meter_power: counter };
      expect(stop(w, { ...d, capabilities })).toBe(70);
    });

    it('a plug that froze: still from where it froze', () => {
      expect(
        stop(
          world(() => 800),
          out(DAY + 5 * H, 800)
        )
      ).toBeCloseTo(5, 2);
      expect(
        stop(
          world(() => 800, 15),
          out(DAY + 5 * H, 800),
          16
        )
      ).toBeCloseTo(5, 2);
    });

    it('at 0 W and in reach: by its last change, or both seem to measure', () => {
      // A plug out of the wall that Homey still calls reachable.
      const w = world(() => 0);
      const d = { ...paired(DAY + 5 * H, 0), available: true };
      expect(stop(w, d)).toBeCloseTo(5, 2);
      // Switched two hours before: it was there then.
      const c = d.capabilities.measure_power!;
      const lastUpdated = new Date((DAY + 68 * H) * 1000).toISOString();
      const onoff = { ...c, id: 'onoff', value: true, lastUpdated };
      const capabilities = { ...d.capabilities, onoff };
      expect(stop(w, { ...d, capabilities })).toBeCloseTo(68, 2);
    });

    it('no longer in Homey: a counter that went on proves that it measured', () => {
      const w = s();
      const counter = def('old', 'meter_power', 'counter');
      const kwh = (t: number) => (t - DAY) / 36_000;
      w.run(DAY, DAY + 60 * H, [
        [def('old'), () => 3],
        [counter, kwh],
      ]);
      expect(lastRealS(w.s, old(w), null, DAY + 61 * H)).toBe(DAY + 60 * H - 1);
      // The power unticked after an hour, the counter not.
      const v = s();
      v.run(DAY, DAY + H, [
        [def('old'), t => 50 + (t % 7)],
        [counter, kwh],
      ]);
      v.run(DAY + H, DAY + 10 * H, [[counter, kwh]]);
      expect(lastRealS(v.s, old(v), null, DAY + 11 * H)).toBe(DAY + 10 * H - 1);
    });
  });

  it('0.7.8: out of reach, with the power unticked before: by its counter', () => {
    const w = s();
    const counter = def('old', 'meter_power', 'counter');
    const kwh = (t: number) => (t - DAY) / 36_000;
    w.run(DAY, DAY + H, [
      [def('old'), t => 50 + (t % 7)],
      [counter, kwh],
    ]);
    w.run(DAY + H, DAY + 10 * H + 300, [[counter, kwh]]);
    const d = { ...paired(DAY + 11 * H), available: false };
    // With the minutes that are in no quarter yet.
    expect(lastRealS(w.s, old(w), d, DAY + 11 * H)).toBe(DAY + 10 * H + 240);
  });

  it('minutes that are in no quarter yet count too', () => {
    const w = s();
    w.run(DAY, DAY + H + 300, [[def('old'), t => t % 7]]);
    expect(Number(w.s.getMeta(META.quarterNext))).toBe(DAY + H);
    expect(lastRealS(w.s, old(w), null, DAY + H + 300)).toBe(DAY + H + 240);
  });

  it('the new one: from where it measures without a break of a day', () => {
    const w = s();
    const of = () => w.s.listSignals().find(x => x.deviceId === 'new')!;
    w.run(DAY, DAY + H, [[def('new'), () => 5]]);
    w.run(DAY + H, DAY + 30 * H, [[def('new'), () => null]]);
    w.run(DAY + 30 * H, DAY + 32 * H, [[def('new'), () => 5]]);
    expect(measuresSinceS(w.s, of(), DAY + 32 * H)).toBe(DAY + 30 * H);
    expect(measuresSinceS(w.s, null, DAY)).toBeNull();
    // Ticked five minutes ago.
    const just = s();
    just.id(def('new'), DAY + 1000);
    expect(measuresSinceS(just.s, just.s.listSignals()[0]!, DAY + 1300)).toBe(
      DAY + 900
    );
    // Ticked long ago and never a value.
    expect(
      measuresSinceS(just.s, just.s.listSignals()[0]!, DAY + 90 * H)
    ).toBeNull();
  });

  it('is never later than now, also when the old one just stopped', () => {
    const w = s();
    w.run(DAY, DAY + 700, [[def('old'), () => 10]]);
    expect(cutOf(w.s, 'old', 'new', paired(DAY + 60), DAY + 700)).toBe(DAY);
  });

  it('counts how long both measured, also over a clock change', () => {
    const w = s();
    // Two summer days around 25-10-2026 (03:00 becomes 02:00).
    const from = localDayStart(Date.parse('2026-10-24T12:00:00Z') / 1000, AMS);
    w.run(from, from + 50 * H, [
      [def('old'), t => 10 + (t % 7)],
      [def('new'), t => (t >= from + 10 * H ? 20 : null)],
    ]);
    const [a, b] = ['old', 'new'].map(d =>
      w.s.listSignals().find(x => x.deviceId === d)!
    );
    expect(bothMeasured(w.s, a!, b!, from + 50 * H)).toEqual([
      [from + 10 * H, from + 50 * H],
    ]);
    w.merge(from + 50 * H);
    const day = w.rows('day', from, from + 60 * H);
    const quarters = w.rows('quarter', from, from + 60 * H);
    expect(day.map(d => d.n)).toEqual([1440, 1500]);
    expect(kwh(day)).toBeCloseTo(kwh(quarters.slice(0, 196)), 6);
  });
});
