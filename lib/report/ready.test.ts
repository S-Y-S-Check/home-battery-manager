import { describe, expect, it } from 'vitest';
import { addDays } from '../roles/battery-periods';
import { daysIn, periodAt, prevPeriod } from './period';
import {
  dueReports,
  readReportSent,
  readReportSettings,
  REPORT_KINDS,
  type ReadyAsk,
  type ReportSent,
  type ReportSettings,
} from './ready';

/** 0.6.2: when the signal "a report is ready" goes out. */

const ON: ReportSettings = {
  week: true,
  month: true,
  year: true,
  timeline: false,
};
const OFF: ReportSettings = {
  week: false,
  month: false,
  year: false,
  timeline: false,
};
/** A morning with everything there, unless said otherwise. */
const ask = (today: string, over: Partial<ReadyAsk> = {}): ReadyAsk => ({
  today,
  hour: 7,
  weekStart: 1,
  reportHour: 7,
  keptTo: addDays(today, -1),
  keptFrom: null,
  evalReady: () => true,
  ...over,
});
/** All that ended before a date was handled. */
const handled = (date: string): ReportSent => {
  const key = (kind: 'week' | 'month' | 'year') =>
    prevPeriod(periodAt(kind, date)).key;
  return { v: 1, week: key('week'), month: key('month'), year: key('year') };
};
const NONE = readReportSent(null);
const keys = (r: { fire: Array<{ key: string }> }): string[] =>
  r.fire.map(p => p.key);

// Monday 14-12-2026: week 50 (7 to 13 December) has ended.
const SUN = '2026-12-13';
const MON = '2026-12-14';

describe('the settings of the signal', () => {
  it('all off when absent or damaged; only a real true counts', () => {
    for (const raw of [null, undefined, '', 'x', 7, [], { week: 'true' }]) {
      expect(readReportSettings(raw)).toEqual(OFF);
    }
    expect(
      readReportSettings({ week: true, month: 1, timeline: true })
    ).toEqual({ week: true, month: false, year: false, timeline: true });
  });
});

describe('which reports are ready', () => {
  // M178 (0.7.7): a report of one day is made when asked for, never told.
  it('a day has no signal', () => {
    expect(REPORT_KINDS).toEqual(['week', 'month', 'year']);
    expect(readReportSettings({ day: true })).toEqual(
      readReportSettings(undefined)
    );
  });

  it('first install or update: marked, no signal', () => {
    const r = dueReports(NONE, ON, ask('2027-01-01'));
    expect(r.fire).toEqual([]);
    expect(r.state).toEqual({
      v: 1,
      week: '2026-W52',
      month: '2026-12',
      year: '2026',
    });
    expect(dueReports(r.state, ON, ask('2027-01-01')).fire).toEqual([]);
  });

  it('the week on Monday from the report hour, once', () => {
    const s = handled(SUN);
    expect(s.week).toBe('2026-W49');
    const early = dueReports(s, ON, ask(MON, { hour: 6 }));
    expect(early).toEqual({ fire: [], state: s });
    const r = dueReports(s, ON, ask(MON));
    expect(r.fire).toEqual([
      { kind: 'week', key: '2026-W50', from: '2026-12-07', to: SUN },
    ]);
    expect(r.state).toEqual({ ...s, week: '2026-W50' });
    expect(dueReports(r.state, ON, ask(MON, { hour: 8 })).fire).toEqual([]);
  });

  it('1 January: month and year together; the next day nothing more', () => {
    const r = dueReports(handled('2026-12-31'), ON, ask('2027-01-01'));
    expect(keys(r)).toEqual(['2026-12', '2026']);
    expect(dueReports(r.state, ON, ask('2027-01-02')).fire).toEqual([]);
  });

  it('switched off: marked, so switching on later sends nothing old', () => {
    const off = dueReports(handled(SUN), OFF, ask(MON, { hour: 0 }));
    expect(off.fire).toEqual([]);
    expect(off.state.week).toBe('2026-W50');
    expect(dueReports(off.state, ON, ask(MON, { hour: 9 })).fire).toEqual([]);
    expect(keys(dueReports(off.state, ON, ask('2026-12-21')))).toEqual([
      '2026-W51',
    ]);
  });

  it('waits until the last day and all days before it are worked out', () => {
    const s = handled(SUN);
    for (const over of [
      { keptTo: null },
      { keptTo: addDays(MON, -2) },
      // The history is still being filled backwards.
      { keptFrom: '2026-12-08' },
    ]) {
      expect(dueReports(s, ON, ask(MON, over))).toEqual({ fire: [], state: s });
    }
    expect(
      keys(dueReports(s, ON, ask(MON, { keptFrom: '2026-12-07' })))
    ).toEqual(['2026-W50']);
  });

  it('waits three hours for the evaluation of the last day', () => {
    const s = handled(SUN);
    const asked: string[] = [];
    const evalReady = (d: string): boolean => {
      asked.push(d);
      return false;
    };
    for (const hour of [7, 9]) {
      const r = dueReports(s, ON, ask(MON, { hour, evalReady }));
      expect(r).toEqual({ fire: [], state: s });
    }
    expect(asked).toEqual([SUN, SUN]);
    const late = dueReports(s, ON, ask(MON, { hour: 10, evalReady }));
    expect(keys(late)).toEqual(['2026-W50']);
  });

  it('a late report hour: the evaluation is not waited for a day later', () => {
    const s = handled(SUN);
    const over = { hour: 23, reportHour: 23, evalReady: () => false };
    expect(dueReports(s, ON, ask(MON, over)).fire).toEqual([]);
    const tue = '2026-12-15';
    expect(dueReports(s, ON, ask(tue, { ...over, hour: 0 })).fire).toEqual([]);
    expect(keys(dueReports(s, ON, ask(tue, over)))).toEqual(['2026-W50']);
  });

  it.each([
    ['week', '2026-W50', SUN, 3],
    ['month', '2026-11', '2026-11-30', 10],
    ['year', '2026', '2026-12-31', 10],
  ] as const)('a %s too long ago is only marked', (kind, key, to, days) => {
    const only = { ...OFF, [kind]: true };
    const s = handled(to);
    const lastDay = addDays(to, 1 + days);
    expect(keys(dueReports(s, only, ask(lastDay)))).toEqual([key]);
    // Also when nothing was worked out yet.
    const gone = dueReports(
      s,
      only,
      ask(addDays(lastDay, 1), { keptTo: null, hour: 0 })
    );
    expect(gone.fire).toEqual([]);
    expect(gone.state[kind]).toBe(key);
  });

  it('the app off for five weeks: at most the last week', () => {
    // Off from Sunday 08-11; back on Wednesday 16-12 and on Saturday 19-12.
    const s = handled('2026-11-08');
    const back = dueReports(s, ON, ask('2026-12-16', { hour: 12 }));
    expect(keys(back)).toEqual(['2026-W50']);
    expect(back.state.month).toBe('2026-11');
    expect(dueReports(s, ON, ask('2026-12-19')).fire).toEqual([]);
  });

  it('a clock that went back sends nothing again', () => {
    const s = handled('2027-01-04');
    const r = dueReports(s, ON, ask('2026-12-20'));
    expect(r).toEqual({ fire: [], state: s });
  });
});

describe('0.6.3: weeks from Sunday', () => {
  const sunday = (today: string, over: Partial<ReadyAsk> = {}): ReadyAsk =>
    ask(today, { weekStart: 0, ...over });

  it('goes out on Sunday, and is kept by its number', () => {
    const s = { ...handled('2026-12-06'), week: '2026-W49' };
    expect(dueReports(s, ON, sunday('2026-12-13', { hour: 6 })).fire).toEqual(
      []
    );
    const r = dueReports(s, ON, sunday('2026-12-13'));
    expect(r.fire).toEqual([
      {
        kind: 'week',
        key: '2026-S50',
        from: '2026-12-06',
        to: '2026-12-12',
      },
    ]);
    expect(r.state.week).toBe('2026-W50');
    expect(dueReports(r.state, ON, sunday('2026-12-14')).fire).toEqual([]);
    // A key with the letter, should one ever be stored: read as its number.
    expect(readReportSent('{"v":1,"week":"2026-S50"}').week).toBe('2026-W50');
  });

  it('after a switch to Sunday the next week is told, and back again', () => {
    // Week 51 was told on Monday the 21st. As text "S" stands before "W":
    // with the keys themselves nothing would go out until January.
    let s: ReportSent = {
      ...handled('2026-12-21'),
      month: '2026-12',
      year: '2026',
    };
    expect(s.week).toBe('2026-W51');
    for (const d of ['2026-12-21', '2026-12-22', '2026-12-26']) {
      expect(dueReports(s, ON, sunday(d))).toEqual({ fire: [], state: s });
    }
    const r = dueReports(s, ON, sunday('2026-12-27'));
    expect(keys(r)).toEqual(['2026-S52']);
    s = r.state;
    // Back to Monday the same day or later: week 52 is done.
    expect(dueReports(s, ON, ask('2026-12-28')).fire).toEqual([]);
    expect(keys(dueReports(s, ON, ask('2027-01-04')))).toEqual(['2026-W53']);
    expect(keys(dueReports(s, ON, sunday('2027-01-03')))).toEqual(['2026-S53']);
  });

  it('random changes: at most one day twice, or never', () => {
    let seed = 11;
    const rnd = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    let twice = 0;
    let never = 0;
    let told = 0;
    for (let run = 0; run < 100; run++) {
      let start: 0 | 1 = rnd() < 0.5 ? 0 : 1;
      let s = handled('2026-11-02');
      let last: string | null = null;
      const change = new Set(
        Array.from({ length: 3 }, () => Math.floor(rnd() * 84 * 24))
      );
      for (let h = 0; h < 84 * 24; h++) {
        if (change.has(h)) start = start === 1 ? 0 : 1;
        const today = addDays('2026-11-02', Math.floor(h / 24));
        const r = dueReports(
          s,
          { ...ON, month: false, year: false },
          ask(today, { hour: h % 24, weekStart: start })
        );
        s = r.state;
        for (const p of r.fire) {
          if (last !== null && p.from <= last) {
            twice = Math.max(twice, daysIn(p.from, last));
          } else if (last !== null) {
            never = Math.max(never, daysIn(last, p.from) - 2);
          }
          last = p.to;
          told++;
        }
      }
    }
    expect(told).toBeGreaterThan(100 * 10);
    expect({ twice, never }).toEqual({ twice: 1, never: 1 });
  });
});

describe('a damaged state', () => {
  it.each([
    [null],
    [''],
    ['{'],
    ['7'],
    ['[]'],
    ['{"v":2,"week":"2026-W49","month":"2026-11","year":"2025"}'],
    ['{"v":1,"week":7,"month":"2026-13","year":"now"}'],
  ])('%s: starts again without a signal', raw => {
    const s = readReportSent(raw);
    expect(s).toEqual(NONE);
    expect(dueReports(s, ON, ask(MON)).fire).toEqual([]);
  });

  it('one damaged kind leaves the others', () => {
    const s = readReportSent('{"v":1,"week":"2026-W60","month":"2026-11"}');
    expect(s).toEqual({ v: 1, week: null, month: '2026-11', year: null });
    expect(keys(dueReports(s, ON, ask('2027-01-01')))).toEqual(['2026-12']);
  });
});

describe('400 days', () => {
  /** A repeatable random number, 0 to 1. */
  const random = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  function play(seed: number, calm: boolean, weekStart: 0 | 1 = 1) {
    const rnd = random(seed);
    const settings = { ...ON };
    const since: Record<string, string> = {};
    const sent: string[] = [];
    const ended: string[] = [];
    let stored: string | null = null;
    let keptTo = '2026-10-31';
    let off = 0;
    for (let d = '2026-11-01', n = 0; n < 400; n++, d = addDays(d, 1)) {
      if (n > 0) {
        for (const kind of REPORT_KINDS) {
          const p = prevPeriod(periodAt(kind, d, weekStart));
          if (addDays(p.to, 1) === d) ended.push(p.key);
        }
      }
      if (!calm && rnd() < 0.03) off = Math.ceil(rnd() * 40);
      const evalHour = calm ? 1 : Math.floor(rnd() * 30);
      for (let step = 0; step < 48; step++) {
        if (off > 0) continue;
        const hour = Math.floor(step / 2);
        if (!calm && rnd() < 0.01) {
          const kind = REPORT_KINDS[Math.floor(rnd() * 3)]!;
          settings[kind] = !settings[kind];
          if (settings[kind]) since[kind] = d;
        }
        if (keptTo < addDays(d, -1)) keptTo = addDays(keptTo, 1);
        const r = dueReports(
          readReportSent(stored),
          settings,
          ask(d, {
            hour,
            weekStart,
            keptTo: !calm && rnd() < 0.2 ? null : keptTo,
            evalReady: () => hour >= evalHour,
          })
        );
        // A crash before the state is stored, or just after it.
        if (!calm && rnd() < 0.05) continue;
        stored = JSON.stringify(r.state);
        if (!calm && rnd() < 0.05) continue;
        for (const p of r.fire) {
          expect(settings[p.kind]).toBe(true);
          expect(p.to < d).toBe(true);
          expect(hour).toBeGreaterThanOrEqual(7);
          // Never one of long before the tick was set (it may have been
          // set in the first runs after its end).
          expect(addDays(p.to, 12) > (since[p.kind] ?? '')).toBe(true);
          sent.push(p.key);
        }
      }
      if (off > 0) off--;
    }
    return { sent, ended };
  }

  it('with restarts, days off and ticks changed: each at most once', () => {
    let total = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const { sent, ended } = play(seed, false, seed % 2 === 0 ? 0 : 1);
      expect(new Set(sent).size).toBe(sent.length);
      for (const key of sent) expect(ended).toContain(key);
      total += sent.length;
    }
    expect(total).toBeGreaterThan(400);
  });

  it('without any trouble: each exactly once', () => {
    const { sent, ended } = play(1, true);
    expect(sent.sort()).toEqual(ended.sort());
    expect(sent).toContain('2026-W53');
    expect(sent).toContain('2026');
    const sunday = play(1, true, 0);
    expect(sunday.sent.sort()).toEqual(sunday.ended.sort());
    expect(sunday.sent).toContain('2026-S53');
  });
});
