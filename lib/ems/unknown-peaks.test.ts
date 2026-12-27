import sqlite from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../db/sqlite-storage';
import type { RawRow, SignalKind } from '../db/types';
import { META, Summarizer } from '../recorder/summarizer';
import type { PeakName } from './peak-names';
import {
  fillPeakDay,
  findPeaks,
  groupPeaks,
  PEAK_SOURCE,
  peakView,
  plugRuns,
  seenPeaks,
  UnknownPeaks,
  type Peak,
  type PeakMinutes,
} from './unknown-peaks';

const AMS = 'Europe/Amsterdam';

/**
 * Minutes around an event: grid, battery socket (+ = charging), solar and
 * one plug; the rest of the house draws 100 W.
 */
function minutes(
  x: {
    grid: number[];
    battery?: number[];
    pv?: number[];
    plug?: Array<number | null>;
  },
  startS = 0
): PeakMinutes {
  const f = (a: Array<number | null> | undefined): Float32Array[] =>
    a ? [Float32Array.from(a.map(v => v ?? NaN))] : [];
  return {
    startS,
    grid: f(x.grid)[0]!,
    battery: f(x.battery),
    pv: f(x.pv),
    plugs: f(x.plug),
  };
}
const times = (n: number, v: number): number[] => Array<number>(n).fill(v);
/** Small changes, as a real meter shows. */
const live = (xs: number[]): number[] => xs.map((v, i) => v + (i % 3));

describe('unknown peaks: what is one (0.4.29)', () => {
  it('finds 5 minutes of 1.9 kW that no plug shows', () => {
    const m = minutes(
      {
        grid: live([...times(10, 300), ...times(5, 2200), ...times(10, 300)]),
        plug: times(25, 200),
      },
      6000
    );
    expect(findPeaks(m)).toEqual([
      { t: 6000 + 600, minutes: 5, w: 2001, kwh: 0.167 },
    ]);
  });

  it('not one minute, not under 800 W', () => {
    const one = [...times(5, 300), 2300, ...times(5, 300)];
    expect(findPeaks(minutes({ grid: one }))).toEqual([]);
    const low = [...times(5, 300), ...times(6, 795), ...times(5, 300)];
    expect(findPeaks(minutes({ grid: live(low) }))).toEqual([]);
  });

  it('a measured plug that reports late is no unknown peak', () => {
    const house = [...times(6, 100), ...times(8, 2100), ...times(8, 100)];
    for (const late of [1, 2, 3]) {
      // Late at the start, and the last value stays as long after the end.
      const plug = house.map((_, i) => (house[i - late] ?? 100) - 100);
      expect(
        findPeaks(minutes({ grid: live(house), plug })),
        `${late}`
      ).toEqual([]);
      // Late at the start only.
      const start = plug.map((v, i) => (house[i] === 100 ? 0 : v));
      expect(findPeaks(minutes({ grid: live(house), plug: start }))).toEqual(
        []
      );
    }
  });

  it('5-12 18:40: the hob plug drops out while the hob goes on', () => {
    const plug = [
      2446, 2446, 2406, 2253, 2076, 1432, 14, 14, 1342, 629, 1021, 1633, 2247,
      727, 722,
    ];
    const grid = [
      2446, 2446, 2406, 2253, 2312, 2296, 2278, 2284, 2278, 2286, 2207, 2133,
      2019, 593, 600,
    ];
    expect(findPeaks(minutes({ grid, plug }))).toEqual([]);
  });

  it('10-12 17:53: a kettle before the hob is one; the hob is not', () => {
    const hob = [2376, 2373, 2365, 2370, 2360];
    const grid = [
      ...live(times(4, 100)),
      2148,
      2128,
      2147,
      2158,
      2107,
      108,
      ...hob.map(v => v + 110),
      105,
      103,
    ];
    const plug = [...times(10, 0), ...hob, 0, 0];
    expect(findPeaks(minutes({ grid, plug }))).toEqual([
      { t: 240, minutes: 5, w: 2138, kwh: 0.178 },
    ]);
  });

  it('a step of the battery is not a peak, a battery that helps is', () => {
    // Charging starts: the grid meter shows it two minutes earlier.
    const grid = live([...times(8, 300), ...times(10, 2700)]);
    const charge = [...times(10, 0), ...times(8, 2400)];
    expect(findPeaks(minutes({ grid, battery: charge }))).toEqual([]);
    // It stops: the socket shows it two minutes later.
    const stop = live([...times(8, 2700), ...times(10, 300)]);
    const ahead = [...times(6, 2400), ...times(12, 0)];
    expect(findPeaks(minutes({ grid: stop, battery: ahead }))).toEqual([]);
    // Two minutes of 2 kW, half of it from the battery, which goes back.
    const help = minutes({
      grid: live([...times(8, 0), 1300, 1300, ...times(8, 0)]),
      battery: [...times(8, -300), -1000, -1000, ...times(8, -300)],
    });
    expect(findPeaks(help)).toMatchObject([{ minutes: 2, w: 2301 }]);
  });

  it('11-12 11:00: solar that comes late and in steps makes no peak', () => {
    const pv = [...times(5, 496), ...times(7, 775), ...times(5, 39)];
    const grid = live([...times(5, -260), ...times(7, 388), ...times(5, 350)]);
    expect(findPeaks(minutes({ grid, pv }))).toEqual([]);
    // A kettle in that sun stays one, counted with the lowest of the steps.
    const kettle = grid.map((v, i) => (i >= 6 && i < 10 ? v + 2000 : v));
    expect(findPeaks(minutes({ grid: kettle, pv }))).toMatchObject([
      { minutes: 4 },
    ]);
  });

  it('a meter that hangs or a plug that was lost says nothing', () => {
    // The grid meter repeats its last value.
    const hang = [...live(times(4, 300)), ...times(30, 2300)];
    expect(findPeaks(minutes({ grid: hang }))).toEqual([]);
    // Unless it is 0 because the battery carries the house.
    const load = [...times(4, -300), ...times(4, -1500), ...times(4, -300)];
    expect(
      findPeaks(minutes({ grid: times(12, 0), battery: live(load) }))
    ).toMatchObject([{ minutes: 4 }]);
    // The washing machine heats and its plug gives nothing any more.
    const grid = live(times(20, 2300));
    const lost = [...times(5, 2200), ...Array<null>(15).fill(null)];
    expect(findPeaks(minutes({ grid, plug: lost }))).toEqual([]);
    // A plug that was off then does not hide a peak.
    const off = [0, 0, ...Array<null>(18).fill(null)];
    expect(findPeaks(minutes({ grid, plug: off }))).toHaveLength(1);
    // No grid value: a hole, and two minutes left of four.
    const hole = [300, 2300, NaN, NaN, 2301, 2302, 300];
    expect(findPeaks(minutes({ grid: hole }))).toMatchObject([
      { t: 240, minutes: 2 },
    ]);
  });
});

describe('unknown peaks: one day per run from the database', () => {
  // Mon 14-12-2026 00:00 local.
  const MON = Date.parse('2026-12-13T23:00:00Z') / 1000;
  const DAY = 86_400;
  const KEYS = {
    gridPower: 'p1/measure_power',
    pvAc: ['pv/measure_power'],
    batteryAc: ['sock/measure_power'],
  };

  /** Days as the recorder writes them; a kettle at `kettle` (local h:m). */
  function world(days: number, kettle: Record<number, [number, number]> = {}) {
    const s = new SqliteStorage(sqlite, null);
    const signal = (key: string, kind: SignalKind = 'gauge'): number =>
      s.ensureSignal(
        {
          key,
          deviceId: key.split('/')[0]!,
          capability: key.split('/')[1]!,
          deviceName: key,
          title: key,
          units: 'W',
          kind,
        },
        MON
      );
    const ids = {
      grid: signal('p1/measure_power'),
      pv: signal('pv/measure_power'),
      meter: signal('pv/meter_power', 'counter'),
      sock: signal('sock/measure_power'),
      plug: signal('plug/measure_power'),
    };
    const written = new Map<number, number>();
    for (let t = MON; t < MON + days * DAY; t += 60) {
      const k = kettle[Math.floor((t - MON) / DAY)];
      const from = k ? (k[0] * 60 + k[1]) * 60 : -1;
      const at = (t - MON) % DAY;
      const on = k !== undefined && at >= from && at < from + 300;
      const rows: RawRow[] = [];
      const put = (signalId: number, value: number): void => {
        if (t % 900 !== 0 && written.get(signalId) === value) return;
        written.set(signalId, value);
        rows.push({ signalId, ts: t, value });
      };
      put(ids.grid, 300 + ((t / 60) % 4) + (on ? 1900 : 0));
      // A solar reading that hangs all night and day, its meter still.
      put(ids.pv, 900);
      put(ids.meter, 5000.12);
      put(ids.sock, 30);
      put(ids.plug, 200);
      s.writeMinute({ ts: t, ok: 1, failed: 0 }, rows);
    }
    const sum = new Summarizer(s, () => AMS);
    while (sum.run(MON + days * DAY + 60).quarters > 0);
    return { s, ids };
  }
  const rowsOf = (s: SqliteStorage): string[] =>
    s
      .readContextFor([PEAK_SOURCE], MON - 60 * DAY, MON + 60 * DAY)
      .map(r => (JSON.parse(r.value!) as { date: string }).date);

  it('reads only the busy quarters; a hanging solar reading is 0', () => {
    const { s, ids } = world(1, { 0: [17, 48] });
    const raw = vi.spyOn(s, 'readRaw');
    const now = MON + DAY + 120;
    expect(fillPeakDay(s, KEYS, [ids.plug], now, AMS)).toBe('2026-12-14');
    // The solar reading keeps every quarter busy here; without it only the
    // quarter of the kettle and its neighbours are read.
    raw.mockClear();
    fillPeakDay(
      world(1, { 0: [17, 48] }).s,
      { ...KEYS, pvAc: [] },
      [ids.plug],
      now,
      AMS
    );
    expect(raw).not.toHaveBeenCalled();
    const quiet = world(1, { 0: [17, 48] });
    const reads = vi.spyOn(quiet.s, 'readRaw');
    fillPeakDay(quiet.s, { ...KEYS, pvAc: [] }, [ids.plug], now, AMS);
    expect(reads).toHaveBeenCalledTimes(3);

    const v = peakView(s, now, AMS)!;
    expect(v).toMatchObject({
      days: 1,
      from: '2026-12-14',
      to: '2026-12-14',
      n: 1,
      other: 0,
      groups: [{ w: 1950, minFrom: 5, minTo: 5, n: 1, hours: [18] }],
    });
    expect(v.last[0]!.t).toBe(MON + (17 * 60 + 48) * 60);
    expect(v.last[0]!.kwh).toBeCloseTo(0.164, 2);
  });

  it('one day per run, the newest first, and then nothing until tomorrow', () => {
    const { s, ids } = world(3, { 1: [13, 3] });
    const now = MON + 3 * DAY + 90;
    const p = new UnknownPeaks();
    expect(p.view(s, now, AMS)).toBeNull();
    p.step(s, KEYS, [ids.plug], now, AMS);
    expect(rowsOf(s)).toEqual(['2026-12-16']);
    expect(p.view(s, now, AMS)).toMatchObject({ days: 1, n: 0, groups: [] });
    p.step(s, KEYS, [ids.plug], now + 300, AMS);
    p.step(s, KEYS, [ids.plug], now + 600, AMS);
    expect(rowsOf(s)).toEqual(['2026-12-14', '2026-12-15', '2026-12-16']);
    expect(p.view(s, now, AMS)).toMatchObject({ days: 3, n: 1 });
    p.step(s, KEYS, [ids.plug], now + 900, AMS); // no older day: done
    const read = vi.spyOn(s, 'readContextFor');
    p.step(s, KEYS, [ids.plug], now + 1200, AMS);
    expect(read).not.toHaveBeenCalled();
    // After a restart the kept days stay as they are.
    new UnknownPeaks().step(s, KEYS, [ids.plug], now + 1500, AMS);
    expect(rowsOf(s)).toHaveLength(3);
  });

  it('waits for the last quarter of yesterday, and needs the meters', () => {
    const { s, ids } = world(1);
    const now = MON + DAY + 30;
    s.setMeta(META.quarterNext, String(MON + DAY - 900));
    const p = new UnknownPeaks();
    p.step(s, KEYS, [ids.plug], now, AMS);
    expect(rowsOf(s)).toEqual([]);
    s.setMeta(META.quarterNext, String(MON + DAY));
    p.step(s, { ...KEYS, batteryAc: ['x/measure_power'] }, [], now, AMS);
    new UnknownPeaks().step(s, { ...KEYS, gridPower: null }, [], now, AMS);
    expect(rowsOf(s)).toEqual([]);
  });

  it('a damaged row is looked at again', () => {
    const { s, ids } = world(1);
    s.writeContext([
      { ts: MON, source: PEAK_SOURCE, key: 'day', value: '{"v":1' },
    ]);
    expect(peakView(s, MON + DAY + 90, AMS)).toBeNull();
    expect(fillPeakDay(s, KEYS, [ids.plug], MON + DAY + 90, AMS)).toBe(
      '2026-12-14'
    );
  });
});

describe('unknown peaks: alike ones together', () => {
  const at = (date: string, hm: string): number =>
    Date.parse(`2026-12-${date}T${hm}:00+01:00`) / 1000;
  const peak = (t: number, m: number, w: number): Peak => ({
    t,
    minutes: m,
    w,
    kwh: Math.round((m * w) / 60) / 1000,
  });

  it('by power and length, with the usual hours', () => {
    const groups = groupPeaks(
      [
        peak(at('10', '17:53'), 5, 1950),
        peak(at('11', '13:03'), 5, 1908),
        peak(at('11', '13:09'), 6, 1827),
        peak(at('12', '18:32'), 5, 1905),
        peak(at('12', '08:11'), 15, 1000),
        peak(at('12', '09:54'), 2, 1508),
      ],
      AMS
    );
    expect(groups).toEqual([
      {
        w: 1900,
        minFrom: 5,
        minTo: 6,
        n: 4,
        kwh: 0.66,
        hours: [13, 18],
        ref: { w: 1950, minutes: 5 },
      },
      {
        w: 1000,
        minFrom: 15,
        minTo: 15,
        n: 1,
        kwh: 0.25,
        hours: [8],
        ref: { w: 1000, minutes: 15 },
      },
      {
        w: 1500,
        minFrom: 2,
        minTo: 2,
        n: 1,
        kwh: 0.05,
        hours: [10],
        ref: { w: 1508, minutes: 2 },
      },
    ]);
  });

  it('0.4.29: a name takes its whole group out of the unknown ones', () => {
    const kept = (date: string, p: Peak[]) => ({
      ts: at(date, '00:00'),
      source: PEAK_SOURCE,
      key: 'day',
      value: JSON.stringify({
        v: 1,
        date: `2026-12-${date}`,
        p: p.map(x => [x.t, x.minutes, x.w, x.kwh]),
      }),
    });
    const rows = [
      kept('11', [
        peak(at('11', '13:03'), 5, 1908),
        peak(at('11', '13:09'), 6, 1827),
      ]),
      kept('12', [
        peak(at('12', '08:11'), 15, 1000),
        peak(at('12', '18:32'), 3, 1990),
      ]),
    ];
    const s = { readContextFor: () => rows } as unknown as SqliteStorage;
    const now = at('13', '12:00');
    const before = peakView(s, now, AMS)!;
    expect(before.named).toEqual([]);
    expect(before.groups.map(g => g.n)).toEqual([3, 1]);
    const names = [
      { name: 'Strijkijzer', w: 2500, minutes: 20 },
      { name: 'Waterkoker', ...before.groups[0]!.ref },
    ];
    const v = new UnknownPeaks().view(s, now, AMS, names)!;
    expect(v.named).toEqual([
      { ...names[1], n: 3, kwh: 0.44, meanW: 1900 },
      { ...names[0], n: 0, kwh: 0, meanW: 2500 },
    ]);
    expect(v.groups.map(g => g.w)).toEqual([1000]);
    // The totals of the card are of all of them.
    expect(v).toMatchObject({ n: 4, kwh: before.kwh, other: 0 });
    expect(v.last.map(p => p.name)).toEqual([
      'Waterkoker',
      undefined,
      'Waterkoker',
      'Waterkoker',
    ]);
  });

  it('0.4.29: another name shows at once', () => {
    const rows = [
      {
        ts: at('11', '00:00'),
        source: PEAK_SOURCE,
        key: 'day',
        value: JSON.stringify({
          v: 1,
          date: '2026-12-11',
          p: [[at('11', '13:03'), 5, 1908, 0.159]],
        }),
      },
    ];
    const s = { readContextFor: () => rows } as unknown as SqliteStorage;
    const p = new UnknownPeaks();
    const named = (name: string | null) =>
      p
        .view(
          s,
          at('13', '12:00'),
          AMS,
          name === null ? [] : [{ name, w: 1908, minutes: 5 }]
        )!
        .named.map(n => n.name);
    expect(named(null)).toEqual([]);
    expect(named('Waterkoker')).toEqual(['Waterkoker']);
    expect(named('Koffie')).toEqual(['Koffie']);
  });

  it('no usual hour when it is spread over the day', () => {
    const spread = ['07:00', '09:00', '11:00', '13:00', '15:00'].map(hm =>
      peak(at('10', hm), 3, 2000)
    );
    expect(groupPeaks(spread, AMS)[0]!.hours).toEqual([]);
  });

  it('stays quick with a month full of peaks', () => {
    const many = Array.from({ length: 1120 }, (_, i) =>
      peak(at('01', '00:00') + i * 600, 2 + (i % 9), 800 + ((i * 37) % 3000))
    );
    const t = performance.now();
    expect(groupPeaks(many, AMS).length).toBeLessThanOrEqual(10);
    expect(performance.now() - t).toBeLessThan(5000);
  });
});

describe('0.6.4: a new plug on a device that was a peak', () => {
  // Mon 14-12-2026 00:00 local.
  const MON = Date.parse('2026-12-13T23:00:00Z') / 1000;
  const DAY = 86_400;
  const KEYS = {
    gridPower: 'p1/measure_power',
    pvAc: [],
    batteryAc: ['sock/measure_power'],
  };
  const KETTLE = { name: 'Waterkoker', w: 1900, minutes: 5 };

  /**
   * Five days as the recorder writes them, with a kettle at 07:55 and 18:10
   * every day. On Tuesday at noon a plug comes that measures it.
   */
  function world(on: (at: number) => number = () => 0) {
    const s = new SqliteStorage(sqlite, null);
    const signal = (key: string, ts: number): number =>
      s.ensureSignal(
        {
          key,
          deviceId: key.split('/')[0]!,
          capability: key.split('/')[1]!,
          deviceName: key.split('/')[0]!,
          title: key,
          units: 'W',
          kind: 'gauge',
        },
        ts
      );
    const p1 = signal('p1/measure_power', MON);
    const sock = signal('sock/measure_power', MON);
    const begin = MON + 1.5 * DAY;
    let plug = 0;
    const written = new Map<number, number>();
    for (let t = MON; t < MON + 5 * DAY; t += 60) {
      const m = ((t - MON) % DAY) / 60;
      const kettle =
        (m >= 475 && m < 480) || (m >= 1090 && m < 1095) ? 1900 : 0;
      const extra = on(t - begin);
      const rows: RawRow[] = [];
      const put = (signalId: number, value: number): void => {
        if (t % 900 !== 0 && written.get(signalId) === value) return;
        written.set(signalId, value);
        rows.push({ signalId, ts: t, value });
      };
      // Nothing else on: what no plug shows of the house counts in a peak.
      put(p1, 30 + ((t / 60) % 4) + kettle + extra);
      put(sock, 30);
      if (t >= begin) {
        plug = signal('plug/measure_power', t);
        put(plug, kettle + extra);
      }
      s.writeMinute({ ts: t, ok: 1, failed: 0 }, rows);
    }
    const sum = new Summarizer(s, () => AMS);
    while (sum.run(MON + 5 * DAY + 60).quarters > 0);
    // The nine days before: a kettle twice a day, looked at already.
    for (let d = 1; d <= 9; d++) {
      const startS = MON - d * DAY;
      const p = [475, 1090].map(m => [startS + m * 60, 5, 1900, 0.158]);
      const date = new Date((startS + DAY / 2) * 1000)
        .toISOString()
        .slice(0, 10);
      s.writeContext([
        {
          ts: startS,
          source: PEAK_SOURCE,
          key: 'day',
          value: JSON.stringify({ v: 1, date, p }),
        },
      ]);
    }
    const plugs = [
      { id: 'plug', name: 'Keuken', signalId: plug },
      { id: 'sock', name: 'Oud', signalId: sock },
    ];
    /** The runs of one night, as the plan run does them. */
    const night = (
      p: UnknownPeaks,
      now: number,
      names: readonly PeakName[]
    ): void => {
      for (let i = 0; i < 7; i++) {
        p.step(s, KEYS, [plug], now + i * 300, AMS);
        p.explain(s, names, plugs, now + i * 300, AMS);
      }
    };
    return { s, plug, plugs, begin, night };
  }

  it('the runs of a plug, from the quarters in which it drew that much', () => {
    // Also half an hour of 1.200 W, one minute, and one that is still on.
    const { s, plug, begin } = world(at => {
      const m = at / 60;
      if (m >= 120 && m < 150) return 1200;
      if (m === 200) return 1500;
      return m >= 3.5 * 1440 - 3 ? 2000 : 0;
    });
    const raw = vi.spyOn(s, 'readRaw');
    const to = MON + 5 * DAY;
    const kettle = { w: 1900, minutes: 5 };
    expect(plugRuns(s, plug, begin, to)).toEqual([
      { w: 1200, minutes: 30 },
      ...Array.from({ length: 7 }, () => kettle),
    ]);
    // 2 quarters of heating, 1 for the minute, 7 for the kettle, the last.
    expect(raw).toHaveBeenCalledTimes(11);
  });

  it('a plug that heats all day is not read to the end', () => {
    const { s, plug, begin } = world(at => (at >= 0 ? 2000 : 0));
    const raw = vi.spyOn(s, 'readRaw');
    plugRuns(s, plug, begin, MON + 5 * DAY);
    expect(raw).toHaveBeenCalledTimes(96);
  });

  it('asks once all days are looked at, and only what is not answered', () => {
    const { s, begin, night } = world();
    const now = MON + 5 * DAY + 120;
    const p = new UnknownPeaks();
    night(p, now, [KETTLE]);
    const ask = p.view(s, now, AMS, [KETTLE])!.ask;
    expect(ask).toEqual({
      name: 'Waterkoker',
      plug: 'plug',
      plugName: 'Keuken',
      since: begin,
      left: 0,
      w: 1900,
      minFrom: 5,
      minTo: 5,
    });
    // "Nee": gone at once, and also after a restart and on other days.
    const no = [{ ...KETTLE, no: ['plug'] }];
    expect(p.view(s, now, AMS, no)!.ask).toBeUndefined();
    const again = new UnknownPeaks();
    night(again, now + 3600, no);
    expect(again.view(s, now, AMS, no)!.ask).toBeUndefined();
    // "Ja": the days before keep the name, and the question is gone.
    const yes = [{ ...KETTLE, until: ask!.since, plug: ask!.plug }];
    const v = p.view(s, now, AMS, yes)!;
    expect(v.ask).toBeUndefined();
    expect(v.named).toMatchObject([
      { name: 'Waterkoker', n: 21, until: begin, plug: 'plug' },
    ]);
  });

  it('later peaks of that size get no name any more', () => {
    const { s, begin, night } = world();
    // Thursday a second kettle, somewhere without a plug.
    const now = MON + 5 * DAY + 120;
    night(new UnknownPeaks(), now, []);
    const late = MON + 3 * DAY + 600;
    s.writeContext([
      {
        ts: MON + 3 * DAY,
        source: PEAK_SOURCE,
        key: 'day',
        value: JSON.stringify({
          v: 1,
          date: '2026-12-17',
          p: [[late, 5, 1900, 0.158]],
        }),
      },
    ]);
    const v = peakView(s, now, AMS, [
      { ...KETTLE, until: begin, plug: 'plug' },
    ])!;
    expect(v.named).toMatchObject([{ n: 21 }]);
    expect(v.groups).toMatchObject([{ n: 1, w: 1900 }]);
    expect(v.last[0]).toMatchObject({ t: late });
    expect(v.last[0]!.name).toBeUndefined();
    expect(v.last[1]!.name).toBe('Waterkoker');
  });

  it('once a day; again when a plug got another id', () => {
    const { s, plugs, night } = world();
    const now = MON + 5 * DAY + 120;
    const p = new UnknownPeaks();
    night(p, now, [KETTLE]);
    const read = vi.spyOn(s, 'listSignals');
    p.explain(s, [KETTLE], plugs, now + 3600, AMS);
    expect(read).not.toHaveBeenCalled();
    p.askAgain();
    expect(p.view(s, now, AMS, [KETTLE])!.ask).toBeUndefined();
    const renamed = plugs.map(x => ({ ...x, id: `${x.id}-2` }));
    p.explain(s, [KETTLE], renamed, now + 3900, AMS);
    expect(p.view(s, now, AMS, [KETTLE])!.ask?.plug).toBe('plug-2');
  });
});

describe('0.7.2: a plug that stopped, and its device goes on', () => {
  // Mon 30-11-2026 00:00 local.
  const MON = Date.parse('2026-11-29T23:00:00Z') / 1000;
  const DAY = 86_400;
  const KEYS = {
    gridPower: 'p1/measure_power',
    pvAc: [],
    batteryAc: ['sock/measure_power'],
  };
  const DAYS = 12;
  /** The plug stops on Tuesday 8-12, at noon. */
  const STOP = MON + 8.5 * DAY;

  /**
   * Twelve days as the recorder writes them: a kettle at 07:55 and 18:10 for
   * five minutes, on a plug that reads 14 % more than the smart meter, and
   * a heater of 1.000 W with a plug of its own that runs along at 18:12.
   */
  function world(
    plugOn: (t: number) => number | null | undefined,
    /** Until when the kettle itself is there. */
    until = Infinity
  ) {
    const s = new SqliteStorage(sqlite, null);
    const signal = (key: string): number =>
      s.ensureSignal(
        {
          key,
          deviceId: key.split('/')[0]!,
          capability: key.split('/')[1]!,
          deviceName: key.split('/')[0]!,
          title: key,
          units: 'W',
          kind: 'gauge',
        },
        MON
      );
    const p1 = signal('p1/measure_power');
    const sock = signal('sock/measure_power');
    const plug = signal('plug/measure_power');
    const heat = signal('heat/measure_power');
    const written = new Map<number, number | null>();
    for (let t = MON; t < MON + DAYS * DAY; t += 60) {
      const m = ((t - MON) % DAY) / 60;
      const kettle =
        t < until && ((m >= 475 && m < 480) || (m >= 1090 && m < 1095))
          ? 2000
          : 0;
      const heater = m >= 1092 && m < 1100 ? 1000 : 0;
      const rows: RawRow[] = [];
      const put = (signalId: number, value: number | null): void => {
        if (t % 900 !== 0 && written.get(signalId) === value) return;
        written.set(signalId, value);
        rows.push({ signalId, ts: t, value });
      };
      put(p1, 30 + ((t / 60) % 4) + kettle + heater);
      put(sock, 0);
      put(heat, heater);
      const own = plugOn(t);
      if (own === undefined) put(plug, Math.round(kettle * 1.14));
      else put(plug, own);
      s.writeMinute({ ts: t, ok: 1, failed: 0 }, rows);
    }
    const sum = new Summarizer(s, () => AMS);
    while (sum.run(MON + DAYS * DAY + 60).quarters > 0);
    const plugs = [
      { id: 'plug', name: 'Waterkoker', signalId: plug },
      { id: 'heat', name: 'Kachel', signalId: heat },
    ];
    const ids = [plug, heat];
    /** The plan runs of one night; returns what is kept of the names. */
    const night = (
      p: UnknownPeaks,
      now: number,
      names: readonly PeakName[] = []
    ): PeakName[] | null => {
      let kept: PeakName[] | null = null;
      for (let i = 0; i < 24; i++) {
        const at = now + i * 300;
        p.step(s, KEYS, ids, at, AMS);
        p.explain(s, names, plugs, at, AMS);
        kept ??= p.missing(s, KEYS, names, plugs, ids, at, AMS);
      }
      return kept;
    };
    return { s, plug, plugs, ids, night };
  }
  const NIGHT = MON + DAYS * DAY + 120;
  /** Gone: no value any more. */
  const gone = world(t => (t >= STOP ? null : undefined));

  it('looks as the smart meter sees it, not as the plug reads', () => {
    const { s, plug, ids } = gone;
    const all = {
      grid: s.listSignals().find(x => x.deviceId === 'p1')!.id,
      battery: [s.listSignals().find(x => x.deviceId === 'sock')!.id],
      pv: [],
      pvMeter: [],
      plugs: ids,
    };
    const morning = MON + 7.75 * 3600;
    const evening = MON + 18 * 3600;
    const seen = seenPeaks(s, all, plug, [morning, evening], AMS);
    // The plug said 2.280 W. The heater beside it has its own plug.
    expect(seen).toEqual([
      expect.objectContaining({ t: MON + 475 * 60, minutes: 5, w: 2032 }),
      expect.objectContaining({ t: MON + 1090 * 60, minutes: 5, w: 2032 }),
    ]);
    expect(plugRuns(s, plug, MON, MON + DAY)[0]!.w).toBe(2280);
  });

  it('asks in the night after three days, in small steps', () => {
    const { s, night, plugs, ids } = gone;
    const p = new UnknownPeaks();
    night(p, NIGHT);
    const lost = p.view(s, NIGHT, AMS)!.lost;
    expect(lost).toMatchObject({
      plug: 'plug',
      plugName: 'Waterkoker',
      since: MON + 8 * DAY + 8 * 3600,
      looks: [{ w: 2050, minFrom: 5, minTo: 5 }],
      hours: [8, 18],
      days: 4,
      n: 7,
    });
    // Once a day; a plan run reads no more than some hours of minutes.
    const raw = vi.spyOn(s, 'readRaw');
    p.missing(s, KEYS, [], plugs, ids, NIGHT + 7300, AMS);
    expect(raw).not.toHaveBeenCalled();
    const again = new UnknownPeaks();
    let most = 0;
    for (let i = 0; i < 20; i++) {
      again.step(s, KEYS, ids, NIGHT + i * 300, AMS);
      raw.mockClear();
      again.missing(s, KEYS, [], plugs, ids, NIGHT + i * 300, AMS);
      most = Math.max(most, raw.mock.calls.length);
    }
    raw.mockRestore();
    // The kettle of whole days, 8 quarters or just over (the plug stopped in
    // the middle of one), each quarter with the one before and after.
    expect(most).toBe(27);
    expect(again.view(s, NIGHT, AMS)!.lost).toEqual(lost);
    // Answered: gone at once, and not asked again another day.
    const no = lost!.sizes.map(x => ({ name: '', ...x, not: 'plug' }));
    expect(p.view(s, NIGHT, AMS, no)!.lost).toBeUndefined();
    expect(p.view(s, NIGHT, AMS, no)!.named).toEqual([]);
    const yes = lost!.sizes.map(x => ({
      name: 'Waterkoker',
      ...x,
      lost: 'plug',
      from: lost!.since,
    }));
    const v = p.view(s, NIGHT, AMS, yes)!;
    expect(v.lost).toBeUndefined();
    expect(v.named).toMatchObject([
      { name: 'Waterkoker', n: 7, lost: 'plug', from: lost!.since },
    ]);
    expect(v.groups).toEqual([]);
    // After "Ja" its minutes are not read once more, on no day.
    const later = new UnknownPeaks();
    later.step(s, KEYS, ids, NIGHT, AMS);
    const reads = vi.spyOn(s, 'readRaw');
    for (let i = 0; i < 6; i++) {
      later.missing(s, KEYS, yes, plugs, ids, NIGHT + i * 300, AMS);
    }
    expect(reads).not.toHaveBeenCalled();
    reads.mockRestore();
  });

  it('nothing while the plug measures, or when its device left with it', () => {
    const fine = world(() => undefined);
    const p = new UnknownPeaks();
    fine.night(p, NIGHT);
    expect(p.view(fine.s, NIGHT, AMS)).toMatchObject({ n: 0 });
    expect(p.view(fine.s, NIGHT, AMS)!.lost).toBeUndefined();
    // Gone together: nothing is left over, so no minute of it is read.
    const both = world(t => (t >= STOP ? null : undefined), STOP);
    const q = new UnknownPeaks();
    q.step(both.s, KEYS, both.ids, NIGHT, AMS);
    for (let i = 1; i < 14; i++) q.step(both.s, KEYS, both.ids, NIGHT + i, AMS);
    const raw = vi.spyOn(both.s, 'readRaw');
    both.night(q, NIGHT);
    expect(raw).not.toHaveBeenCalled();
    expect(q.view(both.s, NIGHT, AMS)!.lost).toBeUndefined();
  });

  it('the plug measures again: the question is gone that same hour', () => {
    const back = MON + 11 * DAY;
    const w = world(t => (t >= STOP && t < back ? null : undefined));
    // No row of a day or a quarter before it is over.
    let clock = back + 120;
    const read = w.s.readAggregatesFor.bind(w.s);
    vi.spyOn(w.s, 'readAggregatesFor').mockImplementation(
      (level, ids, from, to) =>
        read(level, ids, from, to).filter(
          a => a.ts + (level === 'day' ? DAY : 900) <= clock
        )
    );
    const p = new UnknownPeaks();
    w.night(p, back + 120);
    const at = (hour: number) => {
      const now = back + hour * 3600;
      clock = now;
      expect(p.missing(w.s, KEYS, [], w.plugs, w.ids, now, AMS)).toBeNull();
      return p.view(w.s, now, AMS)!.lost?.plug;
    };
    // There, but nothing is on yet; the kettle goes on at 7:55.
    expect(at(7)).toBe('plug');
    expect(at(8.25)).toBeUndefined();
    expect(at(20)).toBeUndefined();
  });

  it('the plug is back: the name ends at its first run, for good', () => {
    const back = MON + 11 * DAY;
    const w = world(t => (t >= STOP && t < back ? null : undefined));
    const name = {
      name: 'Waterkoker',
      w: 2030,
      minutes: 5,
      lost: 'plug',
      from: MON + 8 * DAY + 8 * 3600,
    };
    const other = { name: 'Oven', w: 2600, minutes: 20 };
    // The night before it is back nothing happens.
    const early = new UnknownPeaks();
    expect(w.night(early, back + 120, [name, other])).toBeNull();
    const p = new UnknownPeaks();
    const kept = w.night(p, NIGHT, [name, other]);
    expect(kept).toEqual([
      other,
      { ...name, until: back + 475 * 60, plug: 'plug' },
    ]);
    // Nothing more to end, and nothing is asked: it measures again.
    const next = new UnknownPeaks();
    expect(w.night(next, NIGHT, kept!)).toBeNull();
    expect(next.view(w.s, NIGHT, AMS, kept!)!.lost).toBeUndefined();
  });
});
