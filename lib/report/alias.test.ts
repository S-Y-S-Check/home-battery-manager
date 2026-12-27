import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import { localDateStart } from '../db/time';
import type { SignalDef, Storage } from '../db/types';
import {
  aliasLookup,
  parseAliases,
  replacedAliases,
  SIGNAL_ALIASES_META,
  withAliases,
  type SignalAlias,
} from './alias';
import { mergeDevice } from '../recorder/merge-devices';
import {
  REPORT_KEY,
  REPORT_META,
  REPORT_SOURCE,
  REPORT_VERSION,
  type ReportDay,
} from './day';
import { periodOf } from './period';
import { readReport } from './read';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const addAliases = (s: Storage, added: SignalAlias[]): void =>
  s.setMeta(
    SIGNAL_ALIASES_META,
    JSON.stringify(
      withAliases(parseAliases(s.getMeta(SIGNAL_ALIASES_META)), added)
    )
  );

describe('whose row it is', () => {
  it('up to the day of the merge the new one, later whoever has the id', () => {
    const of = aliasLookup([{ from: 12, to: 40, until: '2026-12-22' }]);
    expect(of(12, '2026-12-01')).toBe(40);
    expect(of(12, '2026-12-22')).toBe(40);
    // Before 0.6.4 a removed id could be given to a new device.
    expect(of(12, '2026-12-23')).toBe(12);
    expect(of(40, '2026-12-01')).toBe(40);
    expect(aliasLookup([])(5, '')).toBe(5);
  });

  it('a second replacement takes the first one along', () => {
    const one = withAliases([], [{ from: 1, to: 2, until: '2026-12-01' }]);
    const two = withAliases(one, [{ from: 2, to: 3, until: '2026-12-20' }]);
    expect(two).toEqual([
      { from: 1, to: 3, until: '2026-12-01' },
      { from: 2, to: 3, until: '2026-12-20' },
    ]);
    // The same one again changes nothing.
    expect(withAliases(two, [two[1]!])).toEqual(two);
  });

  it('leaves out what a plug showed after it stopped, on either side', () => {
    const base = {
      oldId: 1,
      newId: 3,
      cut: '2026-12-05',
      today: '2026-12-20',
      kept: '2026-12-19',
    };
    // The new one goes on under its own id, or under that of the old one.
    for (const keepId of [3, 1]) {
      const list = parseAliases(replacedAliases(null, { ...base, keepId }));
      const of = aliasLookup(list);
      expect(of(1, '2026-12-05'), `${keepId}`).toBe(keepId);
      expect(of(1, '2026-12-06')).toBeNull();
      expect(of(1, '2026-12-19')).toBeNull();
      expect(of(3, '2026-12-06')).toBe(keepId);
      // Worked out after the merge: the id then means the new one.
      expect(of(keepId, '2026-12-20')).toBe(keepId);
      expect(of(keepId, '2026-12-31')).toBe(keepId);
      // Rows of another version have been worked out again.
      const later = list.map(a =>
        a.gone ? { ...a, gone: { ...a.gone, v: REPORT_VERSION + 1 } } : a
      );
      expect(aliasLookup(later)(1, '2026-12-06')).toBe(keepId);
    }
    // Not recorded yet: the old id takes the new name; the days it was frozen
    // are out all the same.
    const alone = replacedAliases(null, { ...base, newId: null, keepId: 1 });
    expect(aliasLookup(parseAliases(alone))(1, '2026-12-06')).toBeNull();
    // It stopped today, or the report has no row yet: nothing to leave out.
    for (const kept of ['2026-12-05', null]) {
      expect(
        replacedAliases(null, { ...base, newId: null, keepId: 1, kept })
      ).toBe('[]');
    }
  });

  it('two replacements: each leaves out its own days', () => {
    const one = replacedAliases(null, {
      oldId: 1,
      newId: 3,
      keepId: 1,
      cut: '2026-12-05',
      today: '2026-12-08',
      kept: '2026-12-07',
    });
    const two = replacedAliases(one, {
      oldId: 1,
      newId: 4,
      keepId: 1,
      cut: '2026-12-12',
      today: '2026-12-15',
      kept: '2026-12-14',
    });
    const of = aliasLookup(parseAliases(two));
    const days = Array.from({ length: 16 }, (_, k) =>
      of(1, `2026-12-${String(k + 1).padStart(2, '0')}`)
    );
    expect(
      days.map((x, k) => (x === null ? k + 1 : 0)).filter(Boolean)
    ).toEqual([6, 7, 13, 14]);
    expect(of(3, '2026-12-01')).toBe(1);
    expect(of(4, '2026-12-13')).toBe(1);
    // The next one goes on under another id: everything points there.
    const three = replacedAliases(two, {
      oldId: 1,
      newId: 9,
      keepId: 9,
      cut: '2026-12-20',
      today: '2026-12-20',
      kept: '2026-12-19',
    });
    const last = aliasLookup(parseAliases(three));
    expect(last(3, '2026-12-01')).toBe(9);
    expect(last(1, '2026-12-08')).toBe(9);
    expect(last(1, '2026-12-13')).toBeNull();
  });

  it('keeps and reads only what is an alias', () => {
    const s = new SqliteStorage(sqlite, null);
    expect(parseAliases(s.getMeta(SIGNAL_ALIASES_META))).toEqual([]);
    addAliases(s, [{ from: 1, to: 2, until: '2026-12-01' }]);
    expect(parseAliases(s.getMeta(SIGNAL_ALIASES_META))).toHaveLength(1);
    expect(
      parseAliases(
        '[5,null,{"from":1},{"from":1,"to":1,"until":"x"},{"from":1,"to":2,"until":"x"}]'
      )
    ).toEqual([{ from: 1, to: 2, until: 'x' }]);
    expect(parseAliases('no')).toEqual([]);
    expect(parseAliases('{}')).toEqual([]);
  });
});

describe('the report over a replacement', () => {
  const def = (id: string, name: string): SignalDef => ({
    key: `${id}/measure_power`,
    deviceId: id,
    capability: 'measure_power',
    deviceName: name,
    title: 'x',
    units: 'W',
    kind: 'gauge',
  });
  const day = (date: string, u: ReportDay['u']): ReportDay => ({
    v: REPORT_VERSION,
    date,
    q: 96,
    of: 96,
    fl: [0, 0, 0, 0, 0, 10, 0],
    gi: 10,
    go: 0,
    h: Array<number>(24).fill(400),
    s: Array<number>(24).fill(0),
    base: 100,
    pk: [1000, '18:00'],
    p: null,
    eur: null,
    eq: 0,
    ek: 0,
    ex: null,
    t: null,
    b: null,
    bm: 0,
    nb: 1,
    u,
    uo: [0, 0],
  });

  it('does not count what the old plug showed while it was frozen', async () => {
    const s = new SqliteStorage(sqlite, null);
    const from = localDateStart('2026-12-14', AMS)!;
    const H = 3600;
    const old = s.ensureSignal(def('old', 'Vaatwasser oud'), from);
    // It froze at 800 W on Tuesday at noon; the new one measures since then.
    const froze = from + 36 * H;
    const fresh = s.ensureSignal(def('new', 'Vaatwasser'), froze);
    const quarters = [];
    for (let t = from; t < from + 5 * 24 * H; t += 900) {
      const row = (signalId: number, mean: number) => ({
        signalId,
        ts: t,
        n: 15,
        mean,
        min: mean,
        max: mean,
        first: mean,
        last: mean,
        delta: null,
        rise: null,
      });
      quarters.push(row(old, t < froze ? 100 : 800));
      if (t >= froze) quarters.push(row(fresh, 100));
    }
    s.writeAggregates('quarter', quarters);
    const newOne = (kwh: number): ReportDay['u'][number] => [
      fresh,
      'Vaatwasser',
      kwh,
      null,
    ];
    const dates = [14, 15, 16, 17, 18].map(d => `2026-12-${d}`);
    s.writeContext(
      dates.map((date, k) => ({
        ts: localDateStart(date, AMS)!,
        source: REPORT_SOURCE,
        key: REPORT_KEY,
        value: JSON.stringify(
          day(date, [
            [
              old,
              'Vaatwasser oud',
              k === 0 ? 2.4 : k === 1 ? 10.8 : 19.2,
              null,
            ],
            ...(k === 0 ? [] : [newOne(k === 1 ? 1.2 : 2.4)]),
          ])
        ),
      }))
    );
    s.setMeta(
      REPORT_META,
      JSON.stringify({ v: REPORT_VERSION, from: dates[0], to: dates[4] })
    );
    const nowS = from + 5 * 24 * H + 600;
    mergeDevice(
      s,
      'old',
      {
        id: 'new',
        name: 'Vaatwasser',
        zoneId: null,
        className: 'socket',
        driverId: null,
        available: true,
        capabilities: {},
      },
      [],
      { stopS: froze, nowS, timeZone: AMS }
    );
    const r = await readReport(s, periodOf('week', '2026-W51')!, {
      nowMs: nowS * 1000,
      timeZone: AMS,
      app: 'x',
      weekStart: 1,
      capKwh: 7,
    });
    // One line. The quarters say 12 kWh; the day in which it froze still
    // holds the frozen afternoon: that row is not taken apart.
    expect(r!.dev.map(d => d.name)).toEqual(['Vaatwasser']);
    expect(r!.dev[0]!.kwh).toBeCloseTo(2.4 + 10.8 + 1.2 + 3 * 2.4, 6);
    expect(
      s
        .readAggregates('quarter', 0, nowS)
        .reduce((k, q) => k + q.mean! / 4000, 0)
    ).toBeCloseTo(12, 6);
  });

  it('is one line for the appliance, also when its old id is used again', async () => {
    const s = new SqliteStorage(sqlite, null);
    const from = localDateStart('2026-12-14', AMS)!;
    const id = (d: SignalDef): number => s.ensureSignal(d, from);
    const old = id(def('old', 'Vaatwasser oud'));
    const fresh = id(def('new', 'Vaatwasser'));
    const row = (d: ReportDay) => ({
      ts: localDateStart(d.date, AMS)!,
      source: REPORT_SOURCE,
      key: REPORT_KEY,
      value: JSON.stringify(d),
    });
    s.writeContext([
      row(day('2026-12-14', [[old, 'Vaatwasser oud', 1, null]])),
      row(day('2026-12-15', [[old, 'Vaatwasser oud', 2, null]])),
      row(day('2026-12-16', [[fresh, 'Vaatwasser', 4, null]])),
      // An id that went to another device, as it could before 0.6.4.
      row(day('2026-12-17', [[old, 'Broodrooster', 0.5, null]])),
    ]);
    const lines = async () => {
      const r = await readReport(s, periodOf('week', '2026-W51')!, {
        nowMs: (from + 8 * 86_400) * 1000,
        timeZone: AMS,
        app: 'x',
        weekStart: 1,
        capKwh: 7,
      });
      return r!.dev.map(d => [d.name, d.kwh]);
    };
    // As it was: two lines, and the toaster under the dishwasher.
    expect(await lines()).toEqual([
      ['Vaatwasser', 4],
      ['Vaatwasser oud', 3.5],
    ]);
    addAliases(s, [{ from: old, to: fresh, until: '2026-12-16' }]);
    s.mergeSignal('old/measure_power', {
      key: 'new/measure_power',
      deviceId: 'new',
      capability: 'measure_power',
      deviceName: 'Vaatwasser',
    });
    expect(await lines()).toEqual([
      ['Vaatwasser', 7],
      ['Broodrooster', 0.5],
    ]);
  });
});
