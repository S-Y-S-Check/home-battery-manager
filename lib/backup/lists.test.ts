import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import { LATE_MS } from '../ems/planned-runs';
import { namesInCode } from '../../test/backup/names';
import type { Kept, SettingsIn, SettingsOut } from './inside';
import * as L from './lists';

const HOUR = 3_600_000;
const zone = 'Europe/Amsterdam';

/** Every name in a box, and the box it is in. */
const BOXES: Record<string, readonly string[]> = {
  KEEP: L.KEEP,
  ASK: L.ASK,
  GOING: L.GOING,
  HERE: L.HERE,
  NOTES_KEEP: L.NOTES_KEEP,
  NOTES_SAID: L.NOTES_SAID,
  NOTES_NOW: L.NOTES_NOW,
  NOTES_SETTINGS: L.NOTES_SETTINGS,
  NOTES_EMPTY: L.NOTES_EMPTY,
  NOTES_NEVER: L.NOTES_NEVER,
  'only in the file': [L.INSIDE_NOTE],
};

/**
 * Constants with KEY or META in their name that are no setting and no note:
 * keys of the rows of the database, and what a device of the app keeps itself.
 */
const NO_KEY = new Set([
  // rows
  'actual',
  'app/heap_used_mb',
  'app/max_rss_mb',
  'battery_state',
  'day',
  'forecast',
  'live',
  'run',
  'solar',
  'tune',
  // of a device
  'controlChosenOff',
  'controlList',
  'directAddress',
  'orderBase',
  'ordersAgain',
  'other_meter',
  'p1Today',
  'plugFrozen',
  'plugReplacedAtMs',
  'plugSnHash',
  'plugSnHashes',
  'plugStill',
  'pvEnergyMeter',
  'socLimits',
  'support',
  'switchNumber',
  // only of the plain files (no SQLite: no back-up)
  'merge_cut_done',
  'opened',
]);

/**
 * Where the name of a setting or a note is handed over, not written down. A new
 * place: see that every name it can get is in a box, and add the file here.
 */
const HANDED_OVER = new Set([
  'api.ts',
  'app.ts',
  'lib/backup/file.ts',
  'lib/backup/lists.ts',
  'lib/backup/merge.ts',
  'lib/backup/service.ts',
  'lib/db/file-storage.ts',
  'lib/db/sqlite-storage.ts',
  'lib/ems/house-side-again.ts',
  'lib/ems/quick.ts',
  'lib/ems/shadow.ts',
  'lib/homey/support-desk.ts',
  'lib/recorder/backfill.ts',
  'lib/recorder/merge-devices.ts',
  'lib/recorder/replace.ts',
  'lib/recorder/service.ts',
  'lib/recorder/summarizer.ts',
  'lib/view/page-change.ts',
  'lib/view/page-settings.ts',
]);

describe('every setting and every note of the app is in one box', () => {
  const { seen, open } = namesInCode();
  const boxOf = new Map<string, string[]>();
  for (const [box, names] of Object.entries(BOXES)) {
    for (const n of names) boxOf.set(n, [...(boxOf.get(n) ?? []), box]);
  }

  it('finds them in the code', () => {
    // Were it to find nothing, everything below would be right.
    expect(seen.size).toBeGreaterThan(120);
    for (const name of ['planSettings', 'liveDue', 'evalRedone', 'dbName']) {
      expect(seen.has(name), name).toBe(true);
    }
  });

  it('says of each name in the code what a back-up does with it', () => {
    const missing = [...seen]
      .filter(([name]) => !boxOf.has(name) && !NO_KEY.has(name))
      .map(([name, where]) => `${name} (${where})`);
    expect(missing, 'in no box of lib/backup/lists.ts').toEqual([]);
  });

  it('never says two things of one name', () => {
    expect([...boxOf].filter(([, boxes]) => boxes.length > 1)).toEqual([]);
    expect([...NO_KEY].filter(name => boxOf.has(name))).toEqual([]);
  });

  it('knows every place where the name comes from somewhere else', () => {
    const files = open.map(x => x.slice(0, x.indexOf(':')));
    expect(
      files.filter(f => !HANDED_OVER.has(f) && !f.startsWith('lib/backup/'))
    ).toEqual([]);
  });

  it('[S] keeps what steers out of the file, and off after it', () => {
    for (const name of [...L.ASK, ...L.GOING]) {
      expect(L.KEEP).not.toContain(name);
    }
    for (const name of ['liveDue', 'groupRestore', 'livePin', 'restore']) {
      expect(L.IN_FILE.has(name), name).toBe(false);
    }
    // What the way back brings back beside the choices of the user.
    expect([...L.RUN].sort()).toEqual([...L.GOING, 'emsNoOther'].sort());
  });
});

const nowMs = Date.parse('2026-12-29T14:00:00Z');
const madeMs = Date.parse('2026-12-26T20:14:00Z');
const joinMs = madeMs + 13 * HOUR;
const after = (
  choice: SettingsIn['choice'],
  back: Kept,
  now: Kept
): SettingsOut =>
  L.settingsAfter({ choice, back, now, madeMs, joinMs, nowMs, zone });
const away = (...spans: Array<[number, number | null]>): Kept => ({
  emsAway: {
    periods: spans.map(([fromMs, untilMs]) => ({
      fromMs,
      untilMs,
      src: 'page',
    })),
    keepOn: [],
    manualW: null,
    home: [],
  },
});
const periods = (r: SettingsOut): Array<[number, number | null]> =>
  (
    (r.set.emsAway ?? { periods: [] }) as {
      periods: Array<{ fromMs: number; untilMs: number | null }>;
    }
  ).periods.map(p => [p.fromMs, p.untilMs]);
const ticked = (...ids: string[]): Kept => ({
  recSelection: {
    devices: Object.fromEntries(
      ids.map(id => [id, { name: id, caps: ['measure_power'] }])
    ),
  },
});
const tonight = (date: string): Kept => ({
  emsTonight: {
    id: 't',
    atMs: Date.parse(`${date}T18:00:00Z`),
    block: {
      date,
      from: '23:00',
      to: '05:00',
      action: { kind: 'charge', w: 2000 },
    },
  },
});

describe('[S] the settings of the back-up', () => {
  const r = after(
    'backup',
    {
      emsMode: 'live',
      emsNoOther: true,
      emsGroup: { shared: true, plugs: ['a'], intervene: true },
      ...tonight('2026-12-26'),
      dbName: 'ems-x',
    },
    {
      emsMode: 'shadow',
      emsNoOther: true,
      emsPlanned: [{ id: 'wash', startMs: nowMs + HOUR, setAtMs: 1 }],
      ...tonight('2026-12-29'),
    }
  );

  it('always begin in Schaduw', () => {
    expect(r.set.emsMode).toBe('shadow');
  });
  it('hold Live back until the user himself puts it on', () => {
    expect(r.set.liveByPage).toBe(true);
  });
  it('ask again whether nothing else steers, and leave out what went on', () => {
    for (const key of L.RUN) {
      expect(r.unset, key).toContain(key);
      expect(r.set, key).not.toHaveProperty(key);
    }
  });
  it('keep the group but do not intervene', () => {
    expect(r.set.emsGroup).toEqual({
      shared: true,
      plugs: ['a'],
      intervene: false,
    });
  });
  it('bring nothing that is not of the user', () => {
    expect(r.set).not.toHaveProperty('dbName');
    expect(r.unset).not.toContain('dbName');
  });
  it('tell what was set ready and has to be set ready again', () => {
    expect(r.planned).toEqual({ ids: ['wash'], night: true, away: false });
  });
  it('tell it as well when it is only one of the two', () => {
    const wash = { emsPlanned: [{ id: 'w', startMs: nowMs, setAtMs: 1 }] };
    expect(after('backup', {}, wash).planned).toEqual({
      ids: ['w'],
      night: false,
      away: false,
    });
    expect(after('backup', {}, tonight('2026-12-29')).planned).toEqual({
      ids: [],
      night: true,
      away: false,
    });
  });
  it('do not tell what is over, or was taken back', () => {
    const over = after(
      'backup',
      {},
      {
        ...tonight('2026-12-27'),
        emsPlanned: [
          { id: 'late', startMs: nowMs - 2 * HOUR, setAtMs: 1 },
          // To the moment: so late it is not started any more.
          { id: 'just', startMs: nowMs - LATE_MS, setAtMs: 1 },
          { id: 'off', startMs: nowMs + HOUR, setAtMs: 1, off: true },
        ],
        // The small charge of an empty battery: the app does that by itself.
        emsEmptyBlock: tonight('2026-12-29').emsTonight,
      }
    );
    expect(over.planned).toBeNull();
  });
  it('have nothing that is not there', () => {
    const { set } = after('backup', { weekStart: undefined }, {});
    expect(Object.keys(set).sort()).toEqual(['emsMode', 'liveByPage']);
  });
  it('take away a choice the back-up does not know: the default again', () => {
    const { set, unset } = after(
      'backup',
      { emsTone: 'fun', weekStart: null },
      { emsTone: 'plain', weekStart: 'sun' }
    );
    expect(set.emsTone).toBe('fun');
    expect(unset).toContain('weekStart');
    expect(unset).not.toContain('emsTone');
  });
  it('bring what the parts K and L added', () => {
    const back = {
      emsMains: '1x35',
      peakNames: [
        { name: '', w: 1950, minutes: 3, not: 'p9' },
        { name: 'Ketel', w: 1900, minutes: 3, lost: 'p1', from: 5 },
      ],
      emsReserve: { prev: null, set: 0, atMs: 1, ask: 1 },
      pageLater: { lost: { p1: 1 } },
    };
    expect(after('backup', back, { emsMains: '1x40' }).set).toMatchObject(back);
  });

  it('keep the more careful of two answers about the fuse box (`care.ts`)', () => {
    const group = (plugs: string[]): unknown => ({
      shared: true,
      amps: 16,
      plugs,
      intervene: true,
    });
    const back = { emsGroup: group(['a']), emsMains: '1x35' };
    const { set, unset } = after('backup', back, {
      emsGroup: group(['b']),
      emsMains: '3x25',
    });
    expect(set).toMatchObject({
      emsGroup: { shared: true, plugs: ['a', 'b'], intervene: false },
      emsMains: '3x25',
    });
    expect(unset).not.toContain('emsGroup');
    // The other way round it is that of the back-up, as it was.
    const own = { emsGroup: { shared: false }, emsMains: '1x40' };
    expect(after('backup', back, own).set).toMatchObject({
      emsGroup: { shared: true, plugs: ['a'], intervene: false },
      emsMains: '1x35',
    });
    // And of now nothing at all changes with the settings of now.
    expect(after('now', back, own).set).toEqual({ liveByPage: true });
  });
  it('name what was ticked meanwhile and is not recorded any more', () => {
    expect(
      after('backup', ticked('a', 'b'), ticked('a', 'c')).unrecorded
    ).toEqual(['c']);
    // Without a value ticked it was not recorded.
    const none = { recSelection: { devices: { c: { name: 'c', caps: [] } } } };
    expect(after('backup', ticked('a'), none).unrecorded).toEqual([]);
  });
});

describe('[S] the settings of now', () => {
  it('stay as they are, but for Live by hand', () => {
    const now = {
      emsMode: 'shadow',
      emsNoOther: true,
      emsTone: 'plain',
      emsGroup: { shared: true, intervene: true },
      emsPlanned: [{ id: 'wash', startMs: nowMs + HOUR, setAtMs: 1 }],
      emsSteering: [{ from: '2026-12-28 09:00', label: 'z' }],
      ...away([nowMs - 2 * HOUR, null]),
      ...ticked('c'),
    };
    const back = { emsMode: 'live', emsGroup: {}, emsTone: 'fun' };
    expect(after('now', back, now)).toEqual({
      set: { liveByPage: true },
      unset: [],
      unrecorded: [],
      planned: null,
    });
  });
});

describe('[S] Niet thuis', () => {
  const from = madeMs - 50 * HOUR;
  it('that was on in the back-up ends when that was made', () => {
    expect(periods(after('backup', away([from, null]), {}))).toEqual([
      [from, madeMs],
    ]);
  });
  it('also with the settings of now: those days the house was empty', () => {
    const now: [number, null] = [nowMs - 2 * HOUR, null];
    expect(periods(after('now', away([from, null]), away(now)))).toEqual([
      [from, madeMs],
      now,
    ]);
  });
  it('that still had to come does not come along, and is told', () => {
    const r = after(
      'backup',
      away([madeMs + 200 * HOUR, madeMs + 300 * HOUR]),
      {}
    );
    expect(periods(r)).toEqual([]);
    expect(r.planned).toEqual({ ids: [], night: false, away: true });
  });
  it('without an end is told, and one that is long over is not', () => {
    expect(after('backup', away([from, null]), {}).planned).toEqual({
      ids: [],
      night: false,
      away: true,
    });
    expect(after('backup', away([from, madeMs + HOUR]), {}).planned).toBeNull();
  });
  it('of both what is over; what is planned now is told', () => {
    const then: [number, number] = [madeMs - 90 * HOUR, madeMs - 80 * HOUR];
    const now: [number, number] = [joinMs, joinMs + 5 * HOUR];
    const r = after(
      'backup',
      away(then),
      away(now, [nowMs + 24 * HOUR, nowMs + 90 * HOUR])
    );
    expect(periods(r)).toEqual([then, now]);
    expect(r.planned).toEqual({ ids: [], night: false, away: true });
  });
  it('that goes on now ends now, and is told', () => {
    const r = after('backup', {}, away([nowMs - HOUR, null]));
    expect(periods(r)).toEqual([[nowMs - HOUR, nowMs]]);
    expect(r.planned?.away).toBe(true);
  });
  it('to the moment: what begins there has not been, what ends now is over', () => {
    expect(periods(after('backup', away([madeMs, null]), {}))).toEqual([]);
    const over = after('backup', {}, away([nowMs - HOUR, nowMs]));
    expect(periods(over)).toEqual([[nowMs - HOUR, nowMs]]);
    expect(over.planned).toBeNull();
    expect(after('backup', {}, away([from, nowMs + 1])).planned?.away).toBe(
      true
    );
  });
  it('that both know is there once, and so are the days at home', () => {
    const both = away([from, from + HOUR]);
    (both.emsAway as Kept).home = ['2026-12-20', '2026-12-21'];
    const r = after('backup', both, structuredClone(both));
    expect(periods(r)).toEqual([[from, from + HOUR]]);
    expect((r.set.emsAway as Kept).home).toEqual(['2026-12-20', '2026-12-21']);
    // With the settings of now nothing changes then.
    expect(after('now', both, structuredClone(both)).set).toEqual({
      liveByPage: true,
    });
  });
  it('only days at home, said in the clean days: those come along', () => {
    const now = {
      emsAway: { periods: [], keepOn: ['p'], home: ['2026-12-28'] },
    };
    expect(after('backup', {}, now).set.emsAway).toEqual({
      periods: [],
      keepOn: [],
      manualW: null,
      home: ['2026-12-28'],
    });
  });
  it('that is damaged does not count', () => {
    const good = { fromMs: nowMs - HOUR, untilMs: null };
    const mine = { emsAway: { periods: [{ fromMs: 'x' }, good], home: [] } };
    expect(periods(after('now', away([from, null]), mine))).toEqual([
      [from, madeMs],
      [nowMs - HOUR, null],
    ]);
    const odd = { fromMs: 'x', untilMs: null };
    const back = { emsAway: { periods: [null, 5, odd], home: 'x' } };
    expect(after('backup', back, { emsAway: [7] }).set.emsAway).toEqual({
      periods: [],
      keepOn: [],
      manualW: null,
      home: [],
    });
    const now = away([nowMs - HOUR, nowMs]);
    expect(after('backup', { emsAway: [7] }, now).set.emsAway).toEqual({
      ...(now.emsAway as Kept),
      periods: [{ fromMs: nowMs - HOUR, untilMs: nowMs, src: 'page' }],
    });
    expect(after('backup', { emsAway: 5 }, {}).set).not.toHaveProperty(
      'emsAway'
    );
  });
  it('was never on, but its plugs were chosen: those stay', () => {
    const back = { emsAway: { periods: [], keepOn: ['p1'], home: [] } };
    expect(after('backup', back, {}).set.emsAway).toEqual({
      periods: [],
      keepOn: ['p1'],
      manualW: null,
      home: [],
    });
  });
  it('keeps the plugs that stay on of the back-up', () => {
    const back = { emsAway: { periods: [], keepOn: ['p1'], home: ['a'] } };
    expect(after('backup', back, away()).set.emsAway).toEqual({
      periods: [],
      keepOn: ['p1'],
      manualW: null,
      home: ['a'],
    });
  });
});

describe('the days the minutes are kept', () => {
  const kept = (choice: 'backup' | 'now', back?: number, now?: number) =>
    after(
      choice,
      back === undefined ? {} : { recRawRetentionDays: back },
      now === undefined ? {} : { recRawRetentionDays: now }
    ).set.recRawRetentionDays;
  it('are the most of the two, also with the settings of now', () => {
    expect(kept('now', undefined, 3)).toBe(90);
    expect(kept('backup', 14, 60)).toBe(60);
    expect(kept('backup', 60, 14)).toBe(60);
  });
  it('are not written down when they are what they were', () => {
    expect(kept('now', 90)).toBeUndefined();
    expect(kept('now', 30, 90)).toBeUndefined();
  });
});

describe('who steered when', () => {
  const steered = (back: unknown, now: unknown, choice = 'backup' as const) =>
    after(choice, { emsSteering: back }, { emsSteering: now }).set.emsSteering;
  const then = [
    { from: '2026-12-13 14:05', label: 'AI' },
    { from: '2026-12-28 08:00', label: 'x' },
  ];
  it('of the back-up until now begins, from there of now', () => {
    expect(steered(then, [{ from: '2026-12-28 09:00', label: 'z' }])).toEqual([
      then[0],
      { from: '2026-12-28 09:00', label: 'z' },
    ]);
  });
  it('named from before the first measurement: from that one on', () => {
    const y = { from: '2026-12-01 00:00', label: 'y' };
    expect(steered(then, [y])).toEqual([
      then[0],
      { from: '2026-12-27 10:14', label: 'y' },
    ]);
    expect(steered(then, [{ ...y, label: 'AI' }])).toEqual([then[0]]);
  });
  it('to the minute in which now begins: from there it is the one of now', () => {
    // 27 December, 10:14.
    const at = '2026-12-27 10:14';
    const y = { from: at, label: 'y' };
    expect(steered([then[0], { from: at, label: 'x' }], [])).toEqual([then[0]]);
    expect(steered(then, [y])).toEqual([then[0], y]);
    expect(steered([then[0]], [{ ...y, from: '2026-12-27 10:15' }])).toEqual([
      then[0],
      { ...y, from: '2026-12-27 10:15' },
    ]);
  });
  it('named nowhere, or damaged: the setting goes away', () => {
    for (const none of [[], 'x', [{ from: 5 }]]) {
      const r = after('backup', { emsSteering: none }, {});
      expect(r.set).not.toHaveProperty('emsSteering');
      expect(r.unset).toContain('emsSteering');
    }
  });
  it('only named now: all of it', () => {
    const y = [{ from: '2026-12-01 00:00', label: 'y' }];
    expect(steered(undefined, y)).toEqual(y);
    expect(after('now', {}, { emsSteering: y }).set).toEqual({
      liveByPage: true,
    });
  });
});

it('nonsense in the file breaks nothing', () => {
  for (const x of [null, 5, 'x', [], [1], { periods: 3 }, { devices: 7 }]) {
    for (const key of L.KEEP) {
      for (const choice of ['backup', 'now'] as const) {
        expect(() => after(choice, { [key]: x }, { [key]: x })).not.toThrow();
      }
    }
  }
});

const sqlite = process.getBuiltinModule(
  'node:sqlite'
) as unknown as SqliteModule;

describe('the days, counted', () => {
  const D0 = Date.parse('2026-12-01T00:00:00+01:00') / 1000;
  const world = (): SqliteStorage => {
    const s = new SqliteStorage(sqlite, null);
    const row = (source: string, n: number, value: object): void =>
      s.writeContext([
        {
          ts: D0 + n * 86_400,
          source,
          key: 'day',
          value: JSON.stringify({ v: 2, date: `2026-12-0${n + 1}`, ...value }),
        },
      ]);
    for (let n = 0; n < 4; n++) {
      row('energy:day', n, { quarters: 96, houseKwh: 10.04 + n });
      row('report:day', n, { q: 96, eur: [3.333 + n, 1] });
    }
    // Nothing was measured; without a price; worked out again: the last counts.
    row('energy:day', 4, { quarters: 0, houseKwh: 0 });
    row('report:day', 4, { q: 0, eur: null });
    row('energy:day', 5, { quarters: 96 });
    row('report:day', 5, { q: 96, eur: [null, 1] });
    row('energy:day', 1, { quarters: 96, houseKwh: 20 });
    row('report:day', 1, { q: 96, eur: [1, 0] });
    s.writeContext([
      { ts: D0, source: 'energy:day', key: 'day', value: '{"date":' },
    ]);
    return s;
  };

  it('are whole days from before one day: kWh to a tenth, euro to a cent', () => {
    const s = world();
    expect(L.sumOf(s, '2026-12-04')).toEqual({
      days: 3,
      kwh: 42.1,
      eur: 7.67,
    });
    expect(L.sumOf(s, '2026-12-02')).toEqual({ days: 1, kwh: 10, eur: 2.33 });
    // Every day that is whole: the damaged ones are none.
    expect(L.sumOf(s, '2027-01-01')).toEqual({ days: 4, kwh: 55.1, eur: 13 });
  });
  it('have no amount when no day has a price', () => {
    const s = world();
    expect(L.sumOf(s, '2026-12-01')).toEqual({ days: 0, kwh: 0, eur: null });
  });
});

describe('the days that are still to be worked out again', () => {
  const left = (notes: Record<string, unknown>, today = '2026-12-29'): number =>
    L.daysLeft(
      {
        getMeta: key => {
          const v = notes[key];
          return v === undefined
            ? null
            : typeof v === 'string'
              ? v
              : JSON.stringify(v);
        },
      },
      today
    );
  const all = { from: '2026-12-01', to: '2026-12-28' };
  const done = {
    reportDays: { v: 2, ...all },
    energyDays: { v: 2, ...all },
    evalRedone: '9',
  };
  it('none when all of it was done', () => {
    expect(left(done)).toBe(0);
    expect(left({})).toBe(0);
  });
  it('a note that is damaged tells of no day', () => {
    const days = (from: unknown, to: unknown) => ({ v: 2, from, to });
    for (const odd of [
      '{',
      '5',
      days('x', 'y'),
      days('0', '2026-12-28'),
      days(['2026-12-01'], '2026-12-28'),
      days('2026-12-01', '2026-19-39'),
      { v: 2 },
    ]) {
      expect(left({ reportDays: odd })).toBe(0);
    }
    expect(left({ ...done, evalRedone: 'from x' })).toBe(0);
    // Half of one says nothing of what was done: all of it, from the first.
    for (const odd of [{ from: '2026-12-01' }, { to: '2026-12-28' }]) {
      const reportDays = { v: 2, ...odd, old: all };
      expect(left({ ...done, reportDays })).toBe(28);
      expect(left({ ...done, energyDays: { v: 2, ...odd } })).toBe(28);
    }
  });
  it('the one with the most counts', () => {
    expect(
      left({
        ...done,
        reportDays: { v: 2, from: '2026-12-01', to: '2026-12-26', old: all },
        energyDays: { v: 2, from: '2026-12-01', to: '2026-12-25' },
      })
    ).toBe(3);
    expect(left({ ...done, evalRedone: 'from 2026-12-24' })).toBe(5);
  });
  it('also those from before what was done, and all when none was', () => {
    expect(
      left({
        ...done,
        reportDays: { v: 2, from: '2026-12-20', to: '2026-12-28', old: all },
      })
    ).toBe(19);
    expect(left({ ...done, reportDays: { v: 2, old: all } })).toBe(28);
    // Done by an earlier version of the app: not done.
    expect(left({ ...done, reportDays: { v: 1, ...all } })).toBe(28);
    expect(left({ ...done, energyDays: { v: 1, ...all } })).toBe(28);
    expect(left({ ...done, energyDays: { v: 2 } })).toBe(28);
    // Rows of an older version are done again as well.
    expect(left({ ...done, reportDays: { v: 1, ...all } })).toBe(28);
  });
  it('no further back than each of them goes', () => {
    const long = { from: '2026-03-01', to: '2027-03-01' };
    const notes = {
      reportDays: { v: 2, ...long },
      energyDays: { v: 2, ...long },
    };
    expect(
      left({ ...notes, evalRedone: 'from 2026-03-01' }, '2027-03-02')
    ).toBe(60);
    expect(left({ ...notes, energyDays: '' }, '2027-03-02')).toBe(60);
  });
});
