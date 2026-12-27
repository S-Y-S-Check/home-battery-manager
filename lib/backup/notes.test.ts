import { describe, expect, it } from 'vitest';
import { NOTES_NOW, NOTES_SAID, NOTES_SETTINGS } from './lists';
import { mergedNotes, type NotesIn } from './notes';

type Notes = Record<string, unknown>;
const NOW_S = Date.parse('2026-12-29T14:00:00Z') / 1000;
const HOUR_MS = 3_600_000;
const nowMs = NOW_S * 1000;

const reader =
  (notes: Notes) =>
  (key: string): string | null => {
    const v = notes[key];
    if (v === undefined || v === null) return null;
    return typeof v === 'string' ? v : JSON.stringify(v);
  };
/** Signals 1 to 9 of now are 101 to 109 in the work file. */
function merged(
  then: Notes,
  now: Notes,
  more: Partial<NotesIn> = {}
): Map<string, string | null> {
  let top = 200;
  const given = new Map<number, number>();
  const signal = (id: number): number | null =>
    id < 10 ? id + 100 : (given.get(id) ?? null);
  return mergedNotes({
    then: reader(then),
    now: reader(now),
    choice: 'backup',
    nowS: NOW_S,
    last: false,
    firstDay: null,
    apart: true,
    emptyS: null,
    signal,
    signalOrNew: id => {
      const here = signal(id) ?? ++top;
      given.set(id, here);
      return here;
    },
    top: () => top,
    breaks: new Map(),
    next: { quarter: 9000, hour: 7200, day: 0 },
    ...more,
  });
}
/** One note afterwards, read; undefined: it was not touched. */
const note = (
  key: string,
  then: unknown,
  now: unknown,
  more?: Partial<NotesIn>
): unknown => {
  const all = merged({ [key]: then }, { [key]: now }, more);
  const v = all.get(key);
  if (v === undefined || v === null || v === '') return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};

describe('what the app learned: the back-up, filled up with now', () => {
  it.each(['cold_learned', 'profileCalm', 'profileTempOn', 'solar_backtest'])(
    '%s: of the back-up; of now when that has none',
    key => {
      expect(note(key, { a: 1 }, { b: 2 })).toBeUndefined();
      expect(note(key, null, { b: 2 })).toEqual({ b: 2 });
      expect(note(key, null, null)).toBeUndefined();
    }
  );
  // That of now knew two days and looked new: the plan went by it for a day.
  it('also when the settings of now stay: the look back at the sun is done again', () => {
    const now = { choice: 'now' as const };
    expect(note('solar_backtest', { a: 1 }, { b: 2 }, now)).toBeUndefined();
    expect(note('solar_backtest', null, { b: 2 }, now)).toEqual({ b: 2 });
    expect(note('cold_learned', { a: 1 }, { b: 2 }, now)).toBeUndefined();
  });
  it.each([
    'insights_backfill_done',
    'insights_backfill_nolog',
    'insights_backfill_replaced_done',
    'ownBatteries',
  ])('%s: of both, each once', key => {
    expect(note(key, ['a', 'b'], ['b', 'c'])).toEqual(['a', 'b', 'c']);
    expect(note(key, null, ['c'])).toEqual(['c']);
    expect(note(key, null, null)).toBeUndefined();
  });
  it('which device replaced which: of both, each once', () => {
    const [a, b] = [
      { from: 'x', to: 'y', atMs: 1 },
      { from: 'y', to: 'z', atMs: 2 },
    ];
    expect(note('device_merges', [a, 5, b], [{ ...b, atMs: 3 }])).toEqual([
      a,
      { ...b, atMs: 3 },
    ]);
    expect(note('device_merges', null, null)).toBeUndefined();
    expect(note('deviceAliases', { x: 'y' }, { y: 'z' })).toEqual({
      x: 'y',
      y: 'z',
    });
    expect(note('deviceAliases', null, null)).toBeUndefined();
  });
  it('the price formula: since when of the first, another one with its date', () => {
    const then = { text: 'p', since: '2026-12-01' };
    const now = { text: 'p', since: '2026-12-28' };
    expect(note('importFormula', then, now)).toEqual(then);
    expect(note('importFormula', then, { ...now, text: 'q' })).toEqual({
      text: 'q',
      since: '2026-12-28',
      prev: 'p',
    });
    const changed = { ...now, prev: 'o' };
    expect(note('importFormula', null, changed)).toEqual(changed);
    expect(note('importFormula', then, null)).toBeUndefined();
  });
  it('the temperatures of both, and the last time they were asked', () => {
    expect(
      note(
        'profileTemps',
        { v: 1, past: '2026-12-20', d: { a: 1, b: 2 } },
        { v: 1, past: '2026-12-28', d: { b: 3, c: 4 } }
      )
    ).toEqual({ v: 1, past: '2026-12-28', d: { a: 1, b: 3, c: 4 } });
    const odd = { v: 1, past: null, d: 'ab' };
    expect(note('profileTemps', odd, odd)).toEqual({ v: 1, past: null, d: {} });
    expect(note('profileTemps', null, null)).toBeUndefined();
  });
  it('a plug is there since the first time, and was good the last time', () => {
    expect(note('plugsSeen', { a: 5, b: 5 }, { a: 9, b: 2, c: 7 })).toEqual({
      a: 5,
      b: 2,
      c: 7,
    });
    const [old, new_] = ['2026-12-01', '2026-12-28'];
    expect(
      note('applianceGood', { a: old, b: new_ }, { a: new_, b: old })
    ).toEqual({ a: new_, b: new_ });
    expect(note('plugsSeen', null, null)).toBeUndefined();
  });
});

describe('sums per day (sunHold, peakShave)', () => {
  const then = {
    st: { phase: 'on' },
    rows: [{ on: 20 }, { on: 10 }],
    days: [
      { date: '2026-12-26', in: 100, n: 2 },
      { date: '2026-12-25', in: 50, n: 1 },
    ],
  };
  const now = {
    st: { phase: 'idle' },
    rows: [{ on: 40 }, { on: 20 }],
    days: [
      { date: '2026-12-27', in: 7, n: 1 },
      { date: '2026-12-26', in: 30.5, n: 1 },
    ],
  };
  type Sums = typeof then & { b?: object; months?: object[] };
  const sums = (a: unknown, b: unknown, more?: Partial<NotesIn>) =>
    note('sunHold', a, b, more) as Sums;

  it('of both; the day of the back-up adds up, for no minute is in both', () => {
    const r = sums(then, now);
    expect(r.days).toEqual([
      { date: '2026-12-27', in: 7, n: 1 },
      { date: '2026-12-26', in: 130.5, n: 3 },
      { date: '2026-12-25', in: 50, n: 1 },
    ]);
    expect(r.rows).toEqual([{ on: 40 }, { on: 20 }, { on: 10 }]);
  });
  it('and when they are in both it does not count twice', () => {
    expect(sums(then, now, { apart: false }).days[1]).toEqual({
      date: '2026-12-26',
      in: 100,
      n: 2,
    });
  });
  it('[S] what it is doing is of now, or nothing: empty, not absent', () => {
    expect(sums(then, now).st).toEqual({ phase: 'idle' });
    expect(sums(then, null).st).toEqual({});
    expect(sums(then, null).days).toEqual(then.days);
  });
  it('the last part begins at the back-up again, not at the first part', () => {
    const first = sums(then, now);
    const later = { ...now, rows: [{ on: 60 }, ...now.rows] };
    const last = sums(first, later, { last: true });
    expect(last.days).toEqual(first.days);
    expect(last.rows).toEqual([{ on: 60 }, { on: 40 }, { on: 20 }, { on: 10 }]);
    expect(sums(last, later, { last: true })).toEqual(last);
    // In a back-up made of it later the sums themselves are what counts.
    expect(sums(first, null).days).toEqual(first.days);
  });
  it('the highest quarter of a month stays the highest', () => {
    const r = note(
      'peakShave',
      { days: [], months: [{ month: '2026-12', w: 900 }] },
      { days: [], months: [{ month: '2026-12', w: 700 }] }
    ) as Sums;
    expect(r.months).toEqual([{ month: '2026-12', w: 900 }]);
  });
  it('what is damaged does not count, and takes nothing along', () => {
    // A number that is none would make the next signal take one that was used.
    expect(merged({ signal_id_top: 'x' }, {}).get('signal_id_top')).toBe('200');
    expect(merged({ signal_id_top: '340' }, {}).get('signal_id_top')).toBe(
      '340'
    );
    const odd = {
      st: {},
      rows: [5, null, { w: 1 }, { on: 'x' }, { on: 3 }],
      days: [5, null, { in: 9 }, { date: 7 }, { date: '2026-12-20', a: 1 }],
    };
    const r = sums({ ...odd, days: 5 }, odd);
    expect(r.days).toEqual([{ date: '2026-12-20', a: 1 }]);
    expect(r.rows.at(0)).toEqual({ on: 3 });
    // Of a day that both have, a field that only one of them knows stays.
    const day = (x: object) => ({ rows: [], days: [{ date: 'd', ...x }] });
    expect(sums(day({ a: 1, t: 'x' }), day({ b: 2, t: 5 })).days).toEqual([
      { date: 'd', a: 1, b: 2, t: 5 },
    ]);
    expect(sums(day({ t: 5 }), day({ t: 'x' })).days).toEqual([
      { date: 'd', t: 'x' },
    ]);
    // A list where a note has names.
    expect(note('plugsSeen', ['x'], { a: 1 })).toEqual({ a: 1 });
    expect(note('plugsSeen', '{"a":', { a: 1 })).toEqual({ a: 1 });
  });
  it('no longer than the app keeps them', () => {
    const many = {
      rows: Array.from({ length: 30 }, (_, i) => ({ on: i })),
      days: Array.from({ length: 30 }, (_, i) => ({
        date: `2026-11-${String(i + 1).padStart(2, '0')}`,
      })),
      months: Array.from({ length: 30 }, (_, i) => ({ month: `m${10 + i}` })),
    };
    const r = note('peakShave', many, null) as Sums;
    expect([r.rows.length, r.days.length, r.months!.length]).toEqual([
      20, 14, 13,
    ]);
    expect(r.rows[0]).toEqual({ on: 29 });
    expect(r.days[0]).toEqual({ date: '2026-11-30' });
  });
  it('nothing kept, nothing made; only kept now, all of that', () => {
    expect(note('sunHold', null, null)).toBeUndefined();
    for (const last of [false, true]) {
      expect(sums(null, now, { last }).days).toEqual(now.days);
    }
    expect(sums(then, now)).not.toHaveProperty('months');
    const month = [{ month: '2026-12', w: 5 }];
    expect((note('peakShave', {}, { months: month }) as Sums).months).toEqual(
      month
    );
    // What a later version adds to it stays as well.
    expect(sums({ x: 1, y: 1 }, { y: 2 })).toMatchObject({ x: 1, y: 2 });
  });
});

describe('[S] the battery', () => {
  const watch = (then: unknown, now: unknown, more?: Partial<NotesIn>) =>
    note('battery.watch', then, now, more);
  it('is looked at as the app of now does, not as the back-up did', () => {
    expect(watch({ at: 1, low: 2, drained: 3 }, { at: 9 })).toEqual({ at: 9 });
    expect(watch({ at: 1 }, null)).toBeNull();
  });
  it('is empty since it was measured so, also before now began', () => {
    const emptyS = NOW_S - 20 * 3600;
    expect(watch(null, null, { emptyS })).toEqual({ drained: emptyS * 1000 });
    expect(watch(null, { drained: nowMs - 1 }, { emptyS })).toEqual({
      drained: emptyS * 1000,
    });
    const long = nowMs - 90 * HOUR_MS;
    expect(watch(null, { drained: long }, { emptyS })).toEqual({
      drained: long,
    });
  });
  it('had its last small charge when either of them says, with what it brought', () => {
    const [then, now] = [nowMs - 9 * HOUR_MS, nowMs - 2 * HOUR_MS];
    expect(watch({ topped: then, brought: 400 }, null)).toEqual({
      topped: then,
      brought: 400,
    });
    expect(
      watch({ topped: then, brought: 400 }, { topped: now, brought: 90 })
    ).toEqual({ topped: now, brought: 90 });
    expect(watch({ topped: now }, { topped: then, brought: 90 })).toEqual({
      topped: now,
    });
    // The same one: what is known of it now.
    expect(watch({ topped: now }, { topped: now, brought: 90 })).toEqual({
      topped: now,
      brought: 90,
    });
    // This very moment, and a clock that was wrong.
    expect(watch({ topped: nowMs }, null)).toEqual({ topped: nowMs });
    expect(watch({ topped: nowMs + 1 }, { at: 1 })).toEqual({ at: 1 });
  });
  it('owes it nothing: empty, not absent, or the app looks at the tile', () => {
    const all = merged(
      { liveDue: 'homey/2400', groupRestore: '{"w":1}' },
      { liveDue: 'homey/1', groupRestore: '{"w":2}', houseSideSince: '5' }
    );
    for (const key of ['liveDue', 'groupRestore', 'houseSideSince']) {
      expect(all.get(key), key).toBe('');
    }
    for (const key of ['deviceReplace', 'last_open', 'restore']) {
      expect(all.get(key), key).toBeNull();
    }
  });
  it('a plug at it that has to prove itself goes on with that', () => {
    const [then, now] = [{ a: { battery: 'x' } }, { b: { battery: 'x' } }];
    expect(note('socketCheck', then, now)).toEqual(then);
    expect(note('socketCheck', then, now, { choice: 'now' })).toEqual({
      ...then,
      ...now,
    });
    expect(note('socketCheck', null, now)).toBe('');
  });
});

describe('what was told, and what goes on', () => {
  it.each(NOTES_SAID.filter(k => k !== 'notifySent'))(
    '%s: of now; of the back-up when now has none',
    key => {
      expect(note(key, 'then', 'now')).toBe('now');
      expect(note(key, 'then', null)).toBeUndefined();
    }
  );
  it('notifySent: per message the last time that either knows', () => {
    expect(note('notifySent', { a: 1, b: 1 }, { b: 2 })).toEqual({
      a: 1,
      b: 2,
    });
  });
  it.each(NOTES_NOW)('%s: of now, or none', key => {
    expect(note(key, null, '{"at":5}')).toEqual({ at: 5 });
    expect(note(key, '{"at":5}', null)).toBeNull();
  });
  it.each(NOTES_SETTINGS)('%s: only with the settings of now', key => {
    expect(note(key, 'then', 'now')).toBeNull();
    expect(note(key, 'then', 'now', { choice: 'now' })).toBe('now');
    expect(note(key, 'then', null, { choice: 'now' })).toBeNull();
  });
});

describe('the numbers of the signals', () => {
  const alias = (from: number, to: number) => ({
    from,
    to,
    until: '2026-12-28',
  });
  it('aliases of now in the numbers of the work file, each once', () => {
    expect(
      note('signalAliases', [alias(50, 51)], [alias(12, 3), alias(12, 3)])
    ).toEqual([alias(50, 51), alias(201, 103)]);
    expect(note('signalAliases', null, null)).toBeUndefined();
  });
  it('and a number that was given out is never given out again', () => {
    const all = merged(
      { signal_id_top: '150' },
      { signalAliases: [alias(12, 13)] }
    );
    expect(all.get('signal_id_top')).toBe('202');
    expect(merged({ signal_id_top: '300' }, {}).get('signal_id_top')).toBe(
      '300'
    );
  });
  it('where a counter begins anew: only what is not summarised yet', () => {
    const breaks = new Map([[7, 9000]]);
    expect(
      note(
        'signal_breaks',
        { 5: 9000, 6: 8100 },
        { 2: 9900, 3: 8100, 40: 9900 },
        {
          breaks,
        }
      )
    ).toEqual({ 5: 9000, 7: 9000, 102: 9900 });
    expect(note('signal_breaks', null, null)).toBeUndefined();
    expect(note('signal_breaks', null, { 2: 9900 })).toEqual({ 102: 9900 });
    expect(note('signal_breaks', { 6: 8100 }, null)).toEqual({});
  });
  it('from where on the app summarises', () => {
    const all = merged({}, {});
    expect(
      ['sum_quarter_next', 'sum_hour_next', 'sum_day_next'].map(k => all.get(k))
    ).toEqual(['9000', '7200', '0']);
  });
});

describe('the days that are worked out again', () => {
  const firstDay = '2026-12-26';
  const again = (key: string, then: unknown, now: unknown) =>
    note(key, then, now, { firstDay });
  it('the report: from the first day of now, till then the rows count', () => {
    expect(
      again(
        'reportDays',
        { v: 2, from: '2026-12-01', to: '2026-12-26' },
        { v: 2, from: '2026-12-27', to: '2026-12-28' }
      )
    ).toEqual({
      v: 2,
      from: '2026-12-01',
      to: '2026-12-25',
      old: { from: '2026-12-01', to: '2026-12-28', same: 1 },
    });
  });
  it('what was still being done goes on, and rows of before are done again', () => {
    expect(
      again(
        'reportDays',
        {
          v: 2,
          from: '2026-12-20',
          to: '2026-12-24',
          old: { from: '2026-12-03', to: '2026-12-24' },
        },
        null
      )
    ).toEqual({
      v: 2,
      from: '2026-12-20',
      to: '2026-12-24',
      old: { from: '2026-12-03', to: '2026-12-24', same: 1 },
    });
    expect(
      again('reportDays', { v: 1, from: '2026-12-01', to: '2026-12-24' }, null)
    ).toEqual({
      v: 2,
      old: { from: '2026-12-01', to: '2026-12-24', same: 1 },
    });
    // All of it came after that day.
    expect(
      again('reportDays', { v: 2, from: '2026-12-26', to: '2026-12-26' }, null)
    ).toEqual({ v: 2, old: { from: '2026-12-26', to: '2026-12-26', same: 1 } });
    expect(again('reportDays', null, null)).toBeUndefined();
    // A day that is none would stop every plan run after it.
    const odd = { v: 2, from: '0', to: '2026-12-20' };
    expect(again('reportDays', odd, null)).toBeUndefined();
    expect(again('energyDays', odd, null)).toEqual({ v: 2 });
    // The last day of it that counts, and marks that are damaged.
    expect(
      again('reportDays', { v: 2, from: '2026-12-25', to: '2026-12-26' }, null)
    ).toMatchObject({ from: '2026-12-25', to: '2026-12-25' });
    expect(
      again(
        'reportDays',
        { v: 2, from: '2026-12-25', old: 5 },
        { v: 2, from: 5, to: '2026-12-26', old: { from: 'a' } }
      )
    ).toBeUndefined();
  });
  it('the energy: the same, without rows that count till then', () => {
    expect(
      again('energyDays', { v: 2, from: '2026-12-01', to: '2026-12-26' }, null)
    ).toEqual({ v: 2, from: '2026-12-01', to: '2026-12-25' });
    expect(again('energyDays', { v: 1, from: 'a', to: 'b' }, null)).toEqual({
      v: 2,
    });
    expect(again('energyDays', null, { v: 2 })).toBeUndefined();
  });
  it('the comparison with the plan: from the first of the two', () => {
    expect(again('evalRedone', '9', '9')).toBe('from 2026-12-26');
    expect(again('evalRedone', 'from 2026-12-20', null)).toBe(
      'from 2026-12-20'
    );
    expect(again('evalRedone', 'from 2026-12-28', null)).toBe(
      'from 2026-12-26'
    );
  });
  it('nothing of it in the last part, or when nothing came in', () => {
    const then = { reportDays: { v: 2, from: 'a', to: 'b' }, evalRedone: '9' };
    const all = merged(then, then);
    expect(all.has('reportDays')).toBe(false);
    expect(all.has('energyDays')).toBe(false);
    expect(all.has('evalRedone')).toBe(false);
  });
});
