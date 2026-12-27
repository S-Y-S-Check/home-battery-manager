import { describe, expect, it } from 'vitest';
import {
  addPeriod,
  awayAt,
  awayDo,
  awayLoad,
  awayLoadFor,
  awayNext,
  awayUntil,
  awaySlots,
  backHomeStep,
  EMPTY_AWAY,
  emptyDay,
  emptyDays,
  emptyHint,
  localToMs,
  markDay,
  measuredAway,
  pastKey,
  plugExtra,
  readAway,
  removePeriod,
  switchOff,
  switchOn,
  type AwaySettings,
  type BackState,
} from './away';
import type { DayLoad } from './learner';

const AMS = 'Europe/Amsterdam';
const Q = 900_000;
const H = 3_600_000;
const DAY = 86_400_000;
/** Friday 18-12-2026 18:07 local. */
const NOW = Date.parse('2026-12-18T17:07:00Z');
const at = (iso: string): number => Date.parse(iso);
const flat = (w: number | null): Array<number | null> =>
  Array<number | null>(96).fill(w);
const day = (date: string, load: (slot: number) => number | null): DayLoad => ({
  date,
  wd: 'Mon',
  load: Array.from({ length: 96 }, (_, s) => load(s)),
  fallbackQuarters: 0,
  badQuarters: 0,
  source: 'quarters',
});
const with1 = (fromMs: number, untilMs: number | null): AwaySettings => ({
  ...EMPTY_AWAY,
  periods: [{ fromMs, untilMs, src: 'page' }],
});

describe('readAway', () => {
  it('nonsense is the empty setting', () => {
    for (const raw of [undefined, null, 5, 'x', [], { periods: 'x' }]) {
      expect(readAway(raw, NOW)).toEqual(EMPTY_AWAY);
    }
    expect(
      readAway(
        {
          periods: [
            null,
            { fromMs: 'x' },
            { fromMs: NOW, untilMs: NOW - H },
            { fromMs: NaN, untilMs: null },
            { fromMs: NOW, untilMs: 'later' },
          ],
          keepOn: ['a', 'a', 5, ''],
          manualW: 9001,
          home: ['2026-12-01', 'gisteren', '2026-12-01'],
        },
        NOW
      )
    ).toEqual({
      periods: [],
      keepOn: ['a'],
      manualW: null,
      home: ['2026-12-01'],
    });
  });

  it('periods start on a quarter and are sorted; one that reaches further stays its own; an unknown source is the page', () => {
    const s = readAway(
      {
        periods: [
          { fromMs: NOW + 3 * DAY, untilMs: NOW + 4 * DAY, src: 'flow' },
          { fromMs: NOW, untilMs: NOW + DAY, src: 'x' },
          { fromMs: NOW + DAY - H, untilMs: NOW + 2 * DAY },
        ],
        manualW: 250.4,
      },
      NOW
    );
    expect(s.periods).toEqual([
      { fromMs: NOW - (NOW % Q), untilMs: NOW + DAY, src: 'page' },
      {
        fromMs: NOW + DAY - H - (NOW % Q),
        untilMs: NOW + 2 * DAY,
        src: 'page',
      },
      {
        fromMs: NOW + 3 * DAY - (NOW % Q),
        untilMs: NOW + 4 * DAY,
        src: 'flow',
      },
    ]);
    expect(s.manualW).toBe(250);
  });

  it('a planned period stays its own entry behind one without an end', () => {
    const s = readAway(
      {
        periods: [
          { fromMs: NOW, untilMs: null },
          { fromMs: NOW + 5 * DAY, untilMs: NOW + 6 * DAY },
          // Without an end too: nothing of its own to keep.
          { fromMs: NOW + 7 * DAY, untilMs: null },
        ],
      },
      NOW
    );
    expect(s.periods).toEqual([
      { fromMs: NOW - (NOW % Q), untilMs: null, src: 'page' },
      {
        fromMs: NOW + 5 * DAY - (NOW % Q),
        untilMs: NOW + 6 * DAY,
        src: 'page',
      },
    ]);
  });

  it('only a period wholly inside another, or with the same start, is taken in', () => {
    const p = (fromH: number, untilH: number) => ({
      fromMs: NOW - (NOW % Q) + fromH * H,
      untilMs: NOW - (NOW % Q) + untilH * H,
      src: 'page' as const,
    });
    expect(
      readAway(
        { periods: [p(0, 48), p(2, 10), p(47, 48), p(0, 50), p(50, 60)] },
        NOW
      ).periods
    ).toEqual([p(0, 50), p(50, 60)]);
    // Inside the first, not inside the one right before it.
    expect(
      readAway({ periods: [p(0, 48), p(2, 10), p(12, 20)] }, NOW).periods
    ).toEqual([p(0, 48)]);
  });

  it('awayUntil: the end of away time that runs on over periods', () => {
    const t0 = NOW - (NOW % Q);
    const s = readAway(
      {
        periods: [
          { fromMs: t0, untilMs: t0 + 10 * H },
          { fromMs: t0 + 8 * H, untilMs: t0 + 20 * H },
          { fromMs: t0 + 20 * H, untilMs: t0 + 30 * H },
          { fromMs: t0 + 40 * H, untilMs: t0 + 50 * H },
        ],
      },
      NOW
    );
    expect(awayUntil(s, NOW)).toBe(t0 + 30 * H);
    expect(awayUntil(s, t0 + 35 * H)).toBeUndefined();
    expect(awayUntil(s, t0 + 45 * H)).toBe(t0 + 50 * H);
    expect(awayUntil(s, t0 - H)).toBeUndefined();
    expect(
      awayUntil(
        readAway(
          {
            periods: [
              { fromMs: t0, untilMs: t0 + 10 * H },
              { fromMs: t0 + 5 * H, untilMs: null },
            ],
          },
          NOW
        ),
        NOW
      )
    ).toBeNull();
  });

  it('drops what ended more than 45 days ago and keeps at most 120 periods', () => {
    const old = { fromMs: NOW - 50 * DAY, untilMs: NOW - 46 * DAY };
    const kept = { fromMs: NOW - 46 * DAY, untilMs: NOW - 44 * DAY };
    expect(readAway({ periods: [old, kept] }, NOW).periods).toHaveLength(1);
    const many = Array.from({ length: 200 }, (_, i) => ({
      fromMs: NOW + i * 2 * H,
      untilMs: NOW + i * 2 * H + H,
    }));
    const s = readAway({ periods: many }, NOW);
    expect(s.periods).toHaveLength(120);
    expect(s.periods[119]!.untilMs).toBe(NOW + 199 * 2 * H + H);
    // Caps of the lists.
    expect(
      readAway({ keepOn: Array.from({ length: 80 }, (_, i) => `p${i}`) }, NOW)
        .keepOn
    ).toHaveLength(50);
    expect(
      readAway(
        {
          home: Array.from(
            { length: 40 },
            (_, i) => `2026-10-${String(1 + (i % 31)).padStart(2, '0')}`
          ).concat(
            Array.from(
              { length: 30 },
              (_, i) => `2026-11-${String(1 + i).padStart(2, '0')}`
            )
          ),
        },
        NOW
      ).home
    ).toHaveLength(30);
  });
});

describe('switching', () => {
  it('on from the running quarter, with an end or without', () => {
    const open = switchOn(EMPTY_AWAY, NOW, null, 'page');
    expect(open.periods).toEqual([
      { fromMs: NOW - (NOW % Q), untilMs: null, src: 'page' },
    ]);
    expect(awayAt(open, NOW)).not.toBeNull();
    expect(awayAt(open, NOW - Q)).toBeNull();
    const until = at('2026-12-20T19:00:00Z');
    const s = switchOn(EMPTY_AWAY, NOW, until, 'flow');
    expect(s.periods).toEqual([
      { fromMs: NOW - (NOW % Q), untilMs: until, src: 'flow' },
    ]);
    expect(awayAt(s, until - 1)).not.toBeNull();
    expect(awayAt(s, until)).toBeNull();
    // An end that has passed changes nothing.
    expect(switchOn(EMPTY_AWAY, NOW, NOW - 1, 'page')).toBe(EMPTY_AWAY);
  });

  it('on while it is on changes the end only, also to an earlier one', () => {
    const s = switchOn(EMPTY_AWAY, NOW, NOW + 3 * DAY, 'page');
    const shorter = switchOn(s, NOW + H, NOW + DAY, 'flow');
    expect(shorter.periods).toEqual([
      { fromMs: NOW - (NOW % Q), untilMs: NOW + DAY, src: 'page' },
    ]);
    expect(switchOn(s, NOW + H, null, 'page').periods[0]!.untilMs).toBeNull();
  });

  it('off ends the running period at this quarter; what is planned stays', () => {
    let s = switchOn(EMPTY_AWAY, NOW, null, 'page');
    s = addPeriod(
      { ...s, periods: [{ ...s.periods[0]!, untilMs: NOW + DAY }] },
      NOW + 7 * DAY,
      NOW + 9 * DAY,
      NOW
    ).settings;
    const later = NOW + 5 * H;
    const off = switchOff(s, later);
    expect(off.periods).toEqual([
      {
        fromMs: NOW - (NOW % Q),
        untilMs: later - (later % Q),
        src: 'page',
      },
      {
        fromMs: NOW + 7 * DAY - (NOW % Q),
        untilMs: NOW + 9 * DAY,
        src: 'page',
      },
    ]);
    expect(awayAt(off, later)).toBeNull();
    expect(awayNext(off, later)?.untilMs).toBe(NOW + 9 * DAY);
    // Off while off, and on and off within one quarter.
    expect(switchOff(off, later)).toBe(off);
    expect(
      switchOff(switchOn(EMPTY_AWAY, NOW, null, 'page'), NOW + 60_000).periods
    ).toEqual([]);
  });

  it('on without an end and off again: a planned period is still there', () => {
    // Sat 19-12 11:07; Christmas is planned.
    const now = at('2026-12-19T10:07:00Z');
    const xmas = {
      fromMs: at('2026-12-24T09:00:00Z'),
      untilMs: at('2026-12-27T19:00:00Z'),
      src: 'page' as const,
    };
    const planned = addPeriod(EMPTY_AWAY, xmas.fromMs, xmas.untilMs, now);
    const on = switchOn(planned.settings, now, null, 'flow');
    expect(on.periods).toEqual([
      { fromMs: now - (now % Q), untilMs: null, src: 'flow' },
      xmas,
    ]);
    const off = switchOff(on, now + 20 * H);
    expect(off.periods).toEqual([
      {
        fromMs: now - (now % Q),
        untilMs: now + 20 * H - (now % Q),
        src: 'flow',
      },
      xmas,
    ]);
    expect(awayAt(off, now + 21 * H)).toBeNull();
    expect(awayAt(off, at('2026-12-25T11:00:00Z'))).toEqual(xmas);
    expect(awayNext(off, now + 21 * H)).toEqual(xmas);
  });

  it('on until inside a planned period and off again: the planned one stays', () => {
    const now = at('2026-12-19T10:07:00Z');
    const xmas = {
      fromMs: at('2026-12-24T09:00:00Z'),
      untilMs: at('2026-12-27T19:00:00Z'),
      src: 'page' as const,
    };
    let s = addPeriod(EMPTY_AWAY, xmas.fromMs, xmas.untilMs, now).settings;
    s = switchOn(s, now, at('2026-12-24T11:00:00Z'), 'page');
    expect(s.periods).toHaveLength(2);
    // One away time, to the end of Christmas.
    expect(awayUntil(s, now)).toBe(xmas.untilMs);
    const off = switchOff(s, now + 2 * H);
    expect(off.periods).toEqual([
      {
        fromMs: now - (now % Q),
        untilMs: now + 2 * H - (now % Q),
        src: 'page',
      },
      xmas,
    ]);
  });

  it('off and on while two periods hold now: both end, both get the new end', () => {
    const t0 = NOW - (NOW % Q);
    const two: AwaySettings = {
      ...EMPTY_AWAY,
      periods: [
        { fromMs: t0, untilMs: null, src: 'page' },
        { fromMs: t0 + DAY, untilMs: t0 + 4 * DAY, src: 'page' },
        { fromMs: t0 + 9 * DAY, untilMs: t0 + 10 * DAY, src: 'page' },
      ],
    };
    const later = t0 + 2 * DAY;
    const off = switchOff(two, later + 60_000);
    // The second ended inside the first: one entry is left of the two.
    expect(off.periods).toEqual([
      { fromMs: t0, untilMs: later, src: 'page' },
      two.periods[2],
    ]);
    expect(awayAt(off, later + 60_000)).toBeNull();
    const until = switchOn(two, later, later + H, 'page');
    expect(until.periods).toEqual([
      { fromMs: t0, untilMs: later + H, src: 'page' },
      two.periods[2],
    ]);
    expect(awayAt(until, later + 2 * H)).toBeNull();
  });

  it('a planned period: the errors, and one that has begun already', () => {
    const from = NOW + DAY;
    expect(addPeriod(EMPTY_AWAY, from, from, NOW).error).toBe('order');
    expect(addPeriod(EMPTY_AWAY, from, from - H, NOW).error).toBe('order');
    expect(addPeriod(EMPTY_AWAY, NaN, from, NOW).error).toBe('order');
    expect(addPeriod(EMPTY_AWAY, NOW - DAY, NOW - H, NOW).error).toBe('past');
    expect(addPeriod(EMPTY_AWAY, from, from + 367 * DAY, NOW).error).toBe(
      'long'
    );
    const ok = addPeriod(EMPTY_AWAY, NOW - DAY, NOW + DAY, NOW);
    expect(ok.error).toBeNull();
    expect(awayAt(ok.settings, NOW)).not.toBeNull();
    expect(removePeriod(ok.settings, ok.settings.periods[0]!.fromMs)).toEqual(
      EMPTY_AWAY
    );
  });

  it('a past day: "was away" is a period of that local day, "was home" an answer', () => {
    const away = markDay(
      { ...EMPTY_AWAY, home: ['2026-12-12'] },
      '2026-12-12',
      true,
      AMS
    );
    expect(away.home).toEqual([]);
    expect(away.periods).toEqual([
      {
        fromMs: at('2026-12-11T23:00:00Z'),
        untilMs: at('2026-12-12T23:00:00Z'),
        src: 'day',
      },
    ]);
    const home = markDay(away, '2026-12-12', false, AMS);
    expect(home).toEqual({ ...EMPTY_AWAY, home: ['2026-12-12'] });
    // The day the clock goes forward has 23 hours.
    // Two days next to each other stay two; "was home" undoes one of them.
    const d16 = at('2026-12-15T23:00:00Z');
    const two = markDay(
      markDay(EMPTY_AWAY, '2026-12-16', true, AMS),
      '2026-12-17',
      true,
      AMS
    );
    expect(two.periods).toEqual([
      { fromMs: d16, untilMs: d16 + DAY, src: 'day' },
      { fromMs: d16 + DAY, untilMs: d16 + 2 * DAY, src: 'day' },
    ]);
    const undone = markDay(two, '2026-12-17', false, AMS);
    expect(undone.periods).toEqual([
      { fromMs: d16, untilMs: d16 + DAY, src: 'day' },
    ]);
    expect(undone.home).toEqual(['2026-12-17']);
    expect(awayAt(undone, d16 + DAY + 12 * H)).toBeNull();
    // "Was home" cuts the day out of a longer period too, whatever made it.
    const long = with1(d16 - 6 * H, d16 + 3 * DAY);
    expect(markDay(long, '2026-12-17', false, AMS).periods).toEqual([
      { fromMs: d16 - 6 * H, untilMs: d16 + DAY, src: 'page' },
      { fromMs: d16 + 2 * DAY, untilMs: d16 + 3 * DAY, src: 'page' },
    ]);
    expect(
      markDay(with1(d16 - 6 * H, null), '2026-12-17', false, AMS).periods
    ).toEqual([
      { fromMs: d16 - 6 * H, untilMs: d16 + DAY, src: 'page' },
      { fromMs: d16 + 2 * DAY, untilMs: null, src: 'page' },
    ]);
    // A period that only touches the day is left alone.
    const touch = with1(d16, d16 + DAY);
    expect(markDay(touch, '2026-12-17', false, AMS).periods).toEqual(
      touch.periods
    );
    const spring = markDay(EMPTY_AWAY, '2026-03-29', true, AMS).periods[0]!;
    expect(spring.untilMs! - spring.fromMs).toBe(23 * H);
    expect(markDay(EMPTY_AWAY, 'morgen', true, AMS)).toBe(EMPTY_AWAY);
    expect(markDay(EMPTY_AWAY, '2026-02-31', true, AMS)).toBe(EMPTY_AWAY);
  });
});

describe('localToMs: the time of the Homey, whatever the phone', () => {
  it('reads a date and a time in the given time zone', () => {
    expect(localToMs('2026-12-20', '20:00', AMS)).toBe(
      at('2026-12-20T19:00:00Z')
    );
    expect(localToMs('2026-07-20', '8:05', AMS)).toBe(
      at('2026-07-20T06:05:00Z')
    );
    // The same text on a Homey in New York is another moment.
    expect(localToMs('2026-12-20', '20:00', 'America/New_York')).toBe(
      at('2026-12-21T01:00:00Z')
    );
    for (const [d, t] of [
      ['20-12-2026', '20:00'],
      ['2026-12-20', '24:00'],
      ['2026-12-20', '20:60'],
      ['2026-12-20', ''],
    ] as const) {
      expect(localToMs(d, t, AMS)).toBeNaN();
    }
  });
});

describe('awaySlots: which quarters of which local day', () => {
  it('none in the window is undefined', () => {
    expect(awaySlots(EMPTY_AWAY, NOW - 30 * DAY, NOW, AMS)).toBeUndefined();
    expect(
      awaySlots(with1(NOW + DAY, NOW + 2 * DAY), NOW - 30 * DAY, NOW, AMS)
    ).toBeUndefined();
  });

  it('across midnight', () => {
    // Fri 18-12 18:00 until Sun 20-12 20:00 local.
    const s = with1(at('2026-12-18T17:00:00Z'), at('2026-12-20T19:00:00Z'));
    const is = awaySlots(s, NOW - 30 * DAY, NOW + 30 * DAY, AMS)!;
    expect(is('2026-12-18', 71)).toBe(false);
    expect(is('2026-12-18', 72)).toBe(true);
    expect(is('2026-12-18', 95)).toBe(true);
    expect(is('2026-12-19', 0)).toBe(true);
    expect(is('2026-12-19', 95)).toBe(true);
    expect(is('2026-12-20', 79)).toBe(true);
    expect(is('2026-12-20', 80)).toBe(false);
    expect(is('2026-12-21', 10)).toBe(false);
  });

  it('on both days the clock changes in Europe/Amsterdam', () => {
    // Sun 29-03-2026: 02:00 becomes 03:00. Away 01:00 until 04:00 local.
    const spring = awaySlots(
      with1(at('2026-03-29T00:00:00Z'), at('2026-03-29T02:00:00Z')),
      at('2026-03-01T00:00:00Z'),
      at('2026-04-01T00:00:00Z'),
      AMS
    )!;
    expect(spring('2026-03-29', 3)).toBe(false);
    expect(spring('2026-03-29', 4)).toBe(true); // 01:00
    expect(spring('2026-03-29', 8)).toBe(false); // 02:00 does not exist
    expect(spring('2026-03-29', 12)).toBe(true); // 03:00
    expect(spring('2026-03-29', 15)).toBe(true);
    expect(spring('2026-03-29', 16)).toBe(false);
    // Sun 25-10-2026: 03:00 becomes 02:00. Away from the second 02:00
    // (01:00 UTC) until 03:00 local: the slots of 02:00 count as away.
    const autumn = awaySlots(
      with1(at('2026-10-25T01:00:00Z'), at('2026-10-25T02:00:00Z')),
      at('2026-10-01T00:00:00Z'),
      at('2026-11-01T00:00:00Z'),
      AMS
    )!;
    expect(autumn('2026-10-25', 7)).toBe(false);
    expect(autumn('2026-10-25', 8)).toBe(true);
    expect(autumn('2026-10-25', 11)).toBe(true);
    expect(autumn('2026-10-25', 12)).toBe(false);
  });

  it('in another time zone the same moments are other quarters', () => {
    const s = with1(at('2026-12-18T17:00:00Z'), at('2026-12-18T18:00:00Z'));
    const ny = awaySlots(s, NOW - DAY, NOW + DAY, 'America/New_York')!;
    expect(ny('2026-12-18', 48)).toBe(true); // 12:00
    expect(ny('2026-12-18', 51)).toBe(true);
    expect(ny('2026-12-18', 72)).toBe(false);
    // Only the part inside the window.
    const part = awaySlots(s, at('2026-12-18T17:30:00Z'), NOW + DAY, AMS)!;
    expect(part('2026-12-18', 72)).toBe(false);
    expect(part('2026-12-18', 74)).toBe(true);
  });
});

describe('pastKey: learn again only when a finished day changes', () => {
  it('a period of today or later does not change it', () => {
    const none = pastKey(EMPTY_AWAY, NOW, AMS);
    expect(pastKey(switchOn(EMPTY_AWAY, NOW, null, 'page'), NOW, AMS)).toBe(
      none
    );
    expect(pastKey(with1(NOW + DAY, NOW + 3 * DAY), NOW, AMS)).toBe(none);
    // Options and answers do not either.
    expect(
      pastKey(
        { ...EMPTY_AWAY, keepOn: ['a'], manualW: 5, home: ['x'] },
        NOW,
        AMS
      )
    ).toBe(none);
  });

  it('a day marked afterwards, a period that began earlier, and a new day do', () => {
    const none = pastKey(EMPTY_AWAY, NOW, AMS);
    const marked = markDay(EMPTY_AWAY, '2026-12-12', true, AMS);
    expect(pastKey(marked, NOW, AMS)).not.toBe(none);
    const running = with1(NOW - 2 * DAY, null);
    const k = pastKey(running, NOW, AMS);
    expect(k).not.toBe(none);
    expect(pastKey(running, NOW + H, AMS)).toBe(k);
    expect(pastKey(running, NOW + DAY, AMS)).not.toBe(k);
    // Switched off today: yesterday and before stay as they were.
    expect(pastKey(switchOff(running, NOW), NOW, AMS)).toBe(k);
  });
});

describe('the away level', () => {
  const profile = {
    werkdag: Array.from({ length: 96 }, (_, s) => 200 + s * 10),
    weekend: flat(600),
  };
  const none = { keepOn: [], manualW: null, measured: null };

  it('the always-on use only', () => {
    const l = awayLoad({ baseW: 177, profile, ...none });
    expect(l.hourW).toEqual(Array(24).fill(177));
    expect(l).toMatchObject({
      meanW: 177,
      kwhDay: 4.25,
      source: 'estimate',
      baseW: 177,
      baseFrom: 'usage',
      parts: [],
      measuredHours: 0,
    });
  });

  it('without it: the 10th percentile of the profile', () => {
    const l = awayLoad({ baseW: null, profile, ...none });
    // 192 values sorted: index 19 is the 20th lowest working-day quarter.
    expect(l.baseW).toBe(390);
    expect(l.baseFrom).toBe('profile');
    expect(
      awayLoad({
        baseW: null,
        profile: { werkdag: flat(null), weekend: flat(null) },
        ...none,
      }).hourW
    ).toEqual(Array(24).fill(0));
  });

  it('a plug that stays on adds what it uses above its own lowest hour', () => {
    // 0.05 kWh an hour (50 W) all day, 0.45 kWh (450 W) from 06:00 to 08:00
    // on working days; the weekend was never measured.
    const hours = {
      werkdag: Array.from({ length: 24 }, (_, h) =>
        h === 6 || h === 7 ? 0.45 : 0.05
      ),
      weekend: Array<number>(24).fill(0),
    };
    expect(plugExtra(hours)[6]).toBeCloseTo(400, 9);
    expect(plugExtra(hours)[5]).toBe(0);
    const l = awayLoad({
      baseW: 177,
      profile,
      keepOn: [{ id: 'p', name: 'Boiler', hours }],
      manualW: null,
      measured: null,
    });
    expect(l.hourW[5]).toBe(177);
    expect(l.hourW[6]).toBe(577);
    expect(l.parts).toEqual([{ id: 'p', name: 'Boiler', w: 33 }]);
    // Working day and weekend both known: their mean.
    const both = plugExtra({
      werkdag: hours.werkdag,
      weekend: Array<number>(24).fill(0.05),
    });
    expect(both[6]).toBeCloseTo(200, 9);
    expect(plugExtra({ werkdag: [], weekend: [] })).toEqual(Array(24).fill(0));
  });

  it('the own number always wins, as a flat line', () => {
    const l = awayLoad({
      baseW: 177,
      profile,
      keepOn: [],
      manualW: 320,
      measured: {
        hourW: Array<number | null>(24).fill(500),
        quarters: 96,
        days: 1,
        meanW: 500,
      },
    });
    expect(l.hourW).toEqual(Array(24).fill(320));
    expect(l.source).toBe('manual');
    expect(l.kwhDay).toBe(7.68);
  });

  it('measured: the median per hour with 4 quarters, the estimate elsewhere', () => {
    const isAway = (date: string): boolean => date >= '2026-12-16';
    const days = [
      // Not away: never counts.
      day('2026-12-15', () => 5000),
      // Away: 400 W, one outlier per hour; hour 3 has a gap.
      day('2026-12-16', s => (s >> 2 === 3 ? null : s % 4 === 0 ? 2000 : 400)),
      day('2026-12-17', s => (s % 4 === 0 ? 9500 : 420)),
      // Older than 14 days.
      day('2026-12-01', () => 7000),
    ];
    const m = measuredAway(
      days,
      d => isAway(d) || d === '2026-12-01',
      '2026-12-18',
      9000
    )!;
    // Hour 0: 2000, 400 ×3, 420 ×3 (9 500 is above the limit) → 7 values.
    expect(m.hourW[0]).toBe(420);
    // Hour 3: the gap leaves 420 ×3, one short of 4.
    expect(m.hourW[3]).toBeNull();
    expect(m.quarters).toBe(23 * 4 + 24 * 3);
    expect(m.days).toBe(2);
    const full = measuredAway(
      [
        // After noon three quarters an hour: one short.
        day('2026-12-16', s => (s % 4 !== 0 ? 400 : s >> 2 < 12 ? 2000 : null)),
        day('2026-12-17', s => (s >> 2 < 12 ? 420 : null)),
      ],
      isAway,
      '2026-12-18',
      9000
    )!;
    // 400 ×3, 420 ×4, 2000: the median of 8 is 420, not the mean (606).
    expect(full.hourW.slice(0, 12)).toEqual(Array(12).fill(420));
    expect(full.hourW.slice(12)).toEqual(Array(12).fill(null));
    const l = awayLoad({ baseW: 177, profile, ...none, measured: full });
    expect(l.hourW.slice(0, 12)).toEqual(Array(12).fill(420));
    expect(l.hourW.slice(12)).toEqual(Array(12).fill(177));
    expect(l).toMatchObject({ source: 'measured', measuredHours: 12 });
    // One finished away day gives four quarters an hour: measured.
    const first = measuredAway(
      [day('2026-12-17', () => 400)],
      isAway,
      '2026-12-18',
      9000
    )!;
    expect(first.hourW).toEqual(Array(24).fill(400));
    expect(first.meanW).toBe(400);
    expect(
      awayLoad({ baseW: 177, profile, ...none, measured: first })
    ).toMatchObject({ source: 'measured', measuredHours: 24, meanW: 400 });
    expect(measuredAway(days, () => false, '2026-12-18', 9000)).toBeNull();
  });

  it('away from Friday 18:00: Saturday the estimate, from Sunday the measurement', () => {
    const s = with1(at('2026-12-18T17:00:00Z'), null);
    const days = ['2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'].map(
      d => day(d, () => 500)
    );
    const seen = ['2026-12-19', '2026-12-20', '2026-12-21'].map(today => {
      const nowMs = at(`${today}T09:00:00Z`);
      const l = awayLoad({
        baseW: 177,
        profile,
        ...none,
        measured: measuredAway(
          days,
          awaySlots(s, nowMs - 32 * DAY, nowMs, AMS)!,
          today,
          20000
        ),
      });
      return [l.measuredHours, l.source, l.hourW[12]];
    });
    expect(seen).toEqual([
      // Saturday: only Friday evening (6 hours of the day) is measured.
      [6, 'estimate', 177],
      // Sunday: Friday evening (6 hours) and the whole Saturday.
      [24, 'measured', 500],
      [24, 'measured', 500],
    ]);
  });
});

describe('awayLoadFor: the planner input', () => {
  const load = awayLoad({
    baseW: 100,
    profile: { werkdag: flat(300), weekend: flat(300) },
    keepOn: [],
    manualW: null,
    measured: {
      hourW: Array.from({ length: 24 }, (_, h) => 100 + h),
      quarters: 0,
      days: 0,
      meanW: null,
    },
  });
  const T0 = NOW - (NOW % Q); // 18:00 local

  it('undefined without an away quarter in the horizon', () => {
    expect(awayLoadFor(EMPTY_AWAY, load, T0, 96, AMS)).toBeUndefined();
    expect(
      awayLoadFor(with1(T0 + 96 * Q, null), load, T0, 96, AMS)
    ).toBeUndefined();
    expect(awayLoadFor(with1(T0 - DAY, T0), load, T0, 96, AMS)).toBeUndefined();
  });

  it('values only inside the period, by the hour of the local day', () => {
    // From now until 20:30 local.
    const w = awayLoadFor(with1(T0, T0 + 10 * Q), load, T0, 16, AMS)!;
    expect(w).toEqual([
      118,
      118,
      118,
      118,
      119,
      119,
      119,
      119,
      120,
      120,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it('a period that begins tomorrow 08:00 is in the plan of today', () => {
    const from = at('2026-12-19T07:00:00Z');
    const w = awayLoadFor(with1(from, from + 2 * DAY), load, T0, 120, AMS)!;
    const k = (from - T0) / Q;
    expect(k).toBe(56);
    expect(w.slice(0, k).every(x => x === null)).toBe(true);
    expect(w.slice(k, k + 5)).toEqual([108, 108, 108, 108, 109]);
    expect(w.slice(k).every(x => x !== null)).toBe(true);
  });

  it('without an end the whole horizon is away', () => {
    const w = awayLoadFor(with1(T0 - DAY, null), load, T0, 192, AMS)!;
    expect(w).toHaveLength(192);
    expect(w.every(x => x !== null)).toBe(true);
    expect(w[24]).toBe(100); // 00:00
  });
});

describe('a day that looked empty', () => {
  const quiet = (date: string): DayLoad =>
    day(date, s => (s === 40 ? 900 : 190));
  const busy = (date: string): DayLoad =>
    day(date, s => (s >= 68 && s < 84 ? 1500 : 190));

  it('near the always-on use between 07:00 and 23:00', () => {
    expect(emptyDay(quiet('2026-12-17'), 177)).toEqual({ meanW: 201 });
    expect(emptyDay(busy('2026-12-17'), 177)).toBeNull();
    // The night does not count, a day with too few quarters neither.
    expect(
      emptyDay(
        day('2026-12-17', s => (s < 28 ? 3000 : 190)),
        177
      )
    ).toEqual({ meanW: 190 });
    expect(
      emptyDay(
        day('2026-12-17', s => (s >= 28 && s < 40 ? null : 190)),
        177
      )
    ).toBeNull();
    // Quiet all day but well above always-on: someone was home.
    expect(
      emptyDay(
        day('2026-12-17', () => 300),
        177
      )
    ).toBeNull();
    expect(
      emptyDay(
        day('2026-12-17', () => 270),
        177
      )
    ).toEqual({ meanW: 270 });
  });

  it('the hint: yesterday only, once a day', () => {
    const days = [quiet('2026-12-15'), busy('2026-12-16'), quiet('2026-12-17')];
    const hint = (
      s: AwaySettings,
      sent?: string,
      isAway?: (d: string, q: number) => boolean
    ) => emptyHint(days, s, 177, isAway, sent, '2026-12-18');
    expect(hint(EMPTY_AWAY)).toEqual({ date: '2026-12-17', meanW: 201 });
    expect(hint(EMPTY_AWAY, '2026-12-17')).not.toBeNull();
    expect(hint(EMPTY_AWAY, '2026-12-18')).toBeNull();
    // The day before yesterday is not hinted at any more.
    expect(
      emptyHint(days, EMPTY_AWAY, 177, undefined, undefined, '2026-12-17')
    ).toBeNull();
    // No always-on use known yet.
    expect(
      emptyHint(days, EMPTY_AWAY, null, undefined, undefined, '2026-12-18')
    ).toBeNull();
  });

  it('never for a day inside a period or one answered; stops after three "was home"', () => {
    const days = [quiet('2026-12-15'), busy('2026-12-16'), quiet('2026-12-17')];
    const list = (
      s: AwaySettings,
      isAway?: (d: string, q: number) => boolean
    ) => emptyDays(days, s, 177, isAway, '2026-12-18').map(d => d.date);
    expect(list(EMPTY_AWAY)).toEqual(['2026-12-17', '2026-12-15']);
    expect(list(EMPTY_AWAY, (d, q) => d === '2026-12-17' && q === 60)).toEqual([
      '2026-12-15',
    ]);
    // Away in the night only: the day itself still counts.
    expect(list(EMPTY_AWAY, (d, q) => d === '2026-12-17' && q < 20)).toEqual([
      '2026-12-17',
      '2026-12-15',
    ]);
    const answered = markDay(EMPTY_AWAY, '2026-12-17', false, AMS);
    expect(list(answered)).toEqual(['2026-12-15']);
    expect(
      emptyHint(days, answered, 177, undefined, undefined, '2026-12-18')
    ).toBeNull();
    const thrice = {
      ...EMPTY_AWAY,
      home: ['2026-11-25', '2026-12-01', '2026-12-10'],
    };
    expect(list(thrice)).toEqual([]);
    // Answers older than 30 days do not count.
    expect(
      list({ ...EMPTY_AWAY, home: ['2026-10-01', '2026-10-02', '2026-12-10'] })
    ).toEqual(['2026-12-17', '2026-12-15']);
  });
});

describe('someone seems home while Not at home is on', () => {
  const period = { fromMs: NOW - 3 * H, untilMs: null, src: 'page' as const };
  const start: BackState = { aboveSinceMs: null, sentDate: null };
  const step = (st: BackState, min: number, over: object = {}) =>
    backHomeStep(st, {
      nowMs: NOW + min * 60_000,
      date: '2026-12-18',
      period,
      houseNowW: 900,
      awayW: 180,
      runBusy: false,
      ...over,
    });

  it('an hour of runs in a row above the away level, then once', () => {
    let st = start;
    for (let m = 0; m < 60; m += 5) {
      const r = step(st, m);
      expect(r.due).toBe(false);
      st = r.state;
    }
    const r = step(st, 60);
    expect(r.due).toBe(true);
    expect(r.state.sentDate).toBe('2026-12-18');
    // Not again today, however long it lasts; the next day it may.
    expect(step(r.state, 65).due).toBe(false);
    expect(step(r.state, 180).due).toBe(false);
    expect(step(r.state, 185, { date: '2026-12-19' }).due).toBe(false);
    let next = r.state;
    for (let m = 0; m <= 60; m += 5) {
      const x = step(next, 24 * 60 + m, { date: '2026-12-19' });
      next = x.state;
      if (m < 60) continue;
      expect(x.due).toBe(true);
    }
  });

  it('starts again after a quiet run, a run of a device, a missing reading or a gap', () => {
    const half = (over: object): BackState => {
      let st = start;
      for (let m = 0; m <= 30; m += 5) st = step(st, m).state;
      st = step(st, 35, over).state;
      return st;
    };
    for (const over of [
      { houseNowW: 400 },
      { runBusy: true },
      { houseNowW: null },
      { period: null },
    ]) {
      const st = half(over);
      expect(st.aboveSinceMs).toBeNull();
      expect(step(step(st, 40).state, 65).due).toBe(false);
    }
    // The app was away for a while: not "an hour in a row".
    let st = start;
    for (let m = 0; m <= 30; m += 5) st = step(st, m).state;
    const after = step(st, 90);
    expect(after.due).toBe(false);
    expect(after.state.aboveSinceMs).toBe(NOW + 90 * 60_000);
  });

  it('not in the first two hours, and the threshold follows the away level', () => {
    const fresh = { ...period, fromMs: NOW - H };
    let st = start;
    for (let m = 0; m <= 55; m += 5) st = step(st, m, { period: fresh }).state;
    expect(st.aboveSinceMs).toBeNull();
    // 180 W away: above 480 W. 600 W away: above 1 200 W.
    expect(step(start, 0, { houseNowW: 480 }).state.aboveSinceMs).toBeNull();
    expect(
      step(start, 0, { houseNowW: 481 }).state.aboveSinceMs
    ).not.toBeNull();
    expect(
      step(start, 0, { houseNowW: 1200, awayW: 600 }).state.aboveSinceMs
    ).toBeNull();
  });
});

describe('awayDo: one change from the page or a flow card', () => {
  const run = (s: AwaySettings, body: unknown, src?: 'page' | 'flow') =>
    awayDo(s, body, NOW, AMS, src);

  it('on, with an end as local text, as a moment, or without', () => {
    const open = run(EMPTY_AWAY, { do: 'on' });
    expect(open.error).toBeNull();
    expect(open.settings.periods[0]).toMatchObject({
      untilMs: null,
      src: 'page',
    });
    expect(run(EMPTY_AWAY, { do: 'on', until: null }).settings).toEqual(
      open.settings
    );
    const until = run(EMPTY_AWAY, {
      do: 'on',
      until: { date: '2026-12-20', time: '20:00' },
    });
    expect(until.settings.periods[0]!.untilMs).toBe(at('2026-12-20T19:00:00Z'));
    const flow = run(EMPTY_AWAY, { do: 'on', untilMs: NOW + 2 * H }, 'flow');
    expect(flow.settings.periods[0]).toMatchObject({
      untilMs: NOW + 2 * H,
      src: 'flow',
    });
    expect(
      run(EMPTY_AWAY, {
        do: 'on',
        until: { date: '2026-12-18', time: '18:00' },
      })
    ).toEqual({ settings: EMPTY_AWAY, error: 'past' });
    expect(
      run(EMPTY_AWAY, {
        do: 'on',
        until: { date: '2028-01-01', time: '18:00' },
      }).error
    ).toBe('long');
    expect(
      run(EMPTY_AWAY, { do: 'on', until: { date: 'x', time: '18:00' } }).error
    ).toBe('format');
  });

  it('off, a period, remove, the options and a day', () => {
    const on = run(EMPTY_AWAY, { do: 'on' }).settings;
    expect(awayDo(on, { do: 'off' }, NOW + H, AMS).settings.periods).toEqual([
      { fromMs: NOW - (NOW % Q), untilMs: NOW + H - (NOW % Q), src: 'page' },
    ]);
    const body = {
      do: 'period',
      from: { date: '2026-12-24', time: '10:00' },
      until: { date: '2026-12-27', time: '20:00' },
    };
    const planned = run(EMPTY_AWAY, body);
    expect(planned.error).toBeNull();
    expect(planned.settings.periods).toEqual([
      {
        fromMs: at('2026-12-24T09:00:00Z'),
        untilMs: at('2026-12-27T19:00:00Z'),
        src: 'page',
      },
    ]);
    expect(
      run(EMPTY_AWAY, { ...body, until: { date: '2026-12-24', time: '09:00' } })
        .error
    ).toBe('order');
    expect(run(EMPTY_AWAY, { ...body, until: 5 }).error).toBe('format');
    expect(
      run(planned.settings, {
        do: 'remove',
        fromMs: at('2026-12-24T09:00:00Z'),
      }).settings.periods
    ).toEqual([]);
    expect(run(planned.settings, { do: 'remove' }).error).toBe('format');
    const opt = run(planned.settings, {
      do: 'options',
      keepOn: ['a', 'b', 'a'],
      manualW: 250,
    });
    expect(opt.settings).toMatchObject({ keepOn: ['a', 'b'], manualW: 250 });
    expect(opt.settings.periods).toEqual(planned.settings.periods);
    expect(
      run(opt.settings, { do: 'options', manualW: null }).settings
    ).toMatchObject({ keepOn: ['a', 'b'], manualW: null });
    expect(run(opt.settings, { do: 'options', manualW: 20000 }).error).toBe(
      'format'
    );
    expect(run(opt.settings, { do: 'options', keepOn: 'a' }).error).toBe(
      'format'
    );
    // 0.7.0: one tick, whatever the page thinks of the others.
    const tick = (plug: unknown) => run(opt.settings, { do: 'options', plug });
    expect(tick({ id: 'c', on: true }).settings.keepOn.sort()).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(tick({ id: 'a', on: true }).settings.keepOn.sort()).toEqual([
      'a',
      'b',
    ]);
    expect(tick({ id: 'a', on: false }).settings.keepOn).toEqual(['b']);
    expect(tick({ id: 'x', on: false }).settings.keepOn).toEqual(['a', 'b']);
    for (const no of [null, 'a', {}, { id: 'a' }, { id: '', on: true }])
      expect(tick(no).error).toBe('format');
    const dayAway = run(EMPTY_AWAY, {
      do: 'day',
      date: '2026-12-17',
      away: true,
    });
    expect(dayAway.settings.periods[0]).toMatchObject({ src: 'day' });
    expect(
      run(dayAway.settings, { do: 'day', date: '2026-12-17', away: false })
        .settings
    ).toEqual({ ...EMPTY_AWAY, home: ['2026-12-17'] });
    // Afterwards only: today (18-12 in Amsterdam) and later are refused.
    for (const date of ['2026-12-18', '2026-12-19', '2027-06-01']) {
      for (const away of [true, false]) {
        expect(run(EMPTY_AWAY, { do: 'day', date, away })).toEqual({
          settings: EMPTY_AWAY,
          error: 'past',
        });
      }
    }
    // Still yesterday in Amsterdam, already the 19th in Tokyo.
    expect(
      awayDo(
        EMPTY_AWAY,
        { do: 'day', date: '2026-12-18', away: true },
        NOW,
        'Asia/Tokyo'
      ).error
    ).toBeNull();
    for (const bad of [
      null,
      'on',
      {},
      { do: 'x' },
      { do: 'day', date: '2026-12-17' },
      { do: 'day', date: '17-12-2026', away: true },
    ]) {
      expect(run(EMPTY_AWAY, bad)).toEqual({
        settings: EMPTY_AWAY,
        error: 'format',
      });
    }
  });
});
