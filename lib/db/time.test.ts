import { describe, expect, it } from 'vitest';
import {
  hourStart,
  keptOffsetS,
  localDate,
  localDateStart,
  localDayStart,
  localTimestamp,
  minuteStart,
  nextLocalDayStart,
  OFFSET_BLOCK_S,
  parseLocalTimestamp,
  quarterStart,
  safeTimeZone,
  zoneOffsetS,
} from './time';

describe('parseLocalTimestamp', () => {
  it('reads “Last update” in the Homey time zone, in winter and summer', () => {
    const tz = 'Europe/Amsterdam';
    expect(parseLocalTimestamp('2026-12-10 14:21:46', tz)).toBe(
      Date.parse('2026-12-10T13:21:46Z')
    );
    expect(parseLocalTimestamp('2026-07-01 12:00:00', tz)).toBe(
      Date.parse('2026-07-01T10:00:00Z')
    );
    // Just after the clock goes back (25-10-2026 03:00 → 02:00).
    expect(parseLocalTimestamp('2026-10-25 04:00:00', tz)).toBe(
      Date.parse('2026-10-25T03:00:00Z')
    );
    for (const bad of ['x', '', null, 5, '2026-12-10']) {
      expect(parseLocalTimestamp(bad, tz)).toBeNaN();
    }
  });
});

const AMS = 'Europe/Amsterdam';
const s = (iso: string): number => Date.parse(iso) / 1000;

describe('buckets', () => {
  it('aligns minutes, quarters and hours', () => {
    const t = s('2026-11-30T19:44:37Z');
    expect(minuteStart(t)).toBe(s('2026-11-30T19:44:00Z'));
    expect(quarterStart(t)).toBe(s('2026-11-30T19:30:00Z'));
    expect(hourStart(t)).toBe(s('2026-11-30T19:00:00Z'));
  });
});

describe('local days', () => {
  it('starts a winter day at 23:00 UTC the evening before', () => {
    const t = s('2026-11-30T19:44:37Z');
    expect(localDayStart(t, AMS)).toBe(s('2026-11-29T23:00:00Z'));
    expect(nextLocalDayStart(t, AMS)).toBe(s('2026-11-30T23:00:00Z'));
    expect(localDate(t, AMS)).toBe('2026-11-30');
    expect(zoneOffsetS(t, AMS)).toBe(3600);
  });

  it('starts a summer day at 22:00 UTC', () => {
    const t = s('2026-07-01T12:00:00Z');
    expect(localDayStart(t, AMS)).toBe(s('2026-06-30T22:00:00Z'));
  });

  it('just after local midnight belongs to the new day', () => {
    const t = s('2026-11-30T23:00:30Z');
    expect(localDate(t, AMS)).toBe('2026-12-01');
    expect(localDayStart(t, AMS)).toBe(s('2026-11-30T23:00:00Z'));
  });

  it('gives the spring clock-change day 23 hours and the autumn one 25', () => {
    const spring = s('2027-03-28T12:00:00Z');
    expect(nextLocalDayStart(spring, AMS) - localDayStart(spring, AMS)).toBe(
      23 * 3600
    );
    const autumn = s('2026-10-25T12:00:00Z');
    expect(nextLocalDayStart(autumn, AMS) - localDayStart(autumn, AMS)).toBe(
      25 * 3600
    );
  });

  it('turns a date text into local midnight', () => {
    expect(localDateStart('2026-12-01', AMS)).toBe(s('2026-11-30T23:00:00Z'));
    expect(localDateStart('2026-02-30', AMS)).toBeNull();
    expect(localDateStart('gisteren', AMS)).toBeNull();
  });

  it('uses UTC for an unknown zone', () => {
    expect(safeTimeZone('Mars/Olympus')).toBe('UTC');
    expect(safeTimeZone('')).toBe('UTC');
    const t = s('2026-11-30T19:44:37Z');
    expect(localDayStart(t, 'Mars/Olympus')).toBe(s('2026-11-30T00:00:00Z'));
  });
});

/**
 * 0.4.12: counts Intl.DateTimeFormat constructions while `work` runs.
 * Each one keeps ICU memory outside the JavaScript heap until a full
 * garbage collection (+ 27 MB for 3 000, measured 12-12).
 */
function countFormatters(work: () => void): number {
  const original = Intl.DateTimeFormat;
  let built = 0;
  Intl.DateTimeFormat = new Proxy(original, {
    construct(target, args: ConstructorParameters<typeof original>) {
      built += 1;
      return new target(...args);
    },
  });
  try {
    work();
  } finally {
    Intl.DateTimeFormat = original;
  }
  return built;
}

describe('0.4.12: no new Intl formatter per call', () => {
  it('localDate, localDayStart and nextLocalDayStart build one per zone', () => {
    const tz = 'Asia/Kathmandu';
    const built = countFormatters(() => {
      for (let i = 0; i < 1000; i++) {
        localDate(1797000000 + i * 900, tz);
        localDayStart(1797000000 + i * 900, tz);
      }
      nextLocalDayStart(1797000000, tz);
      parseLocalTimestamp('2026-12-12 19:40:22', tz);
    });
    expect(built).toBeLessThanOrEqual(1);
    expect(countFormatters(() => safeTimeZone('Moon/Tranquility'))).toBe(1);
    expect(countFormatters(() => safeTimeZone('Moon/Tranquility'))).toBe(0);
  });
});

// 0.5.6: local time from a kept difference with UTC, not from Intl
// for every row. The answers must be those of Intl, also around a clock
// change and in zones with a half hour or three quarters.
describe('0.5.6: local time without Intl per row', () => {
  const zones = [
    'Europe/Amsterdam',
    'UTC',
    'Asia/Kathmandu',
    'Australia/Lord_Howe',
    'America/St_Johns',
    'Pacific/Chatham',
    'America/Sao_Paulo',
  ];

  function intlStamp(epochS: number, timeZone: string): string {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(epochS * 1000));
    const get = (type: string): string =>
      parts.find(part => part.type === type)?.value ?? '';
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
  }

  function countParts(work: () => void): number {
    const proto = Intl.DateTimeFormat.prototype;
    const original = proto.formatToParts;
    let asked = 0;
    proto.formatToParts = function counted(
      this: Intl.DateTimeFormat,
      ...args: Parameters<typeof original>
    ) {
      asked += 1;
      return original.apply(this, args);
    };
    try {
      work();
    } finally {
      proto.formatToParts = original;
    }
    return asked;
  }

  it('gives what Intl gives, every 13 minutes through a year and a half', () => {
    const fromS = Date.UTC(2026, 0, 1) / 1000;
    const toS = Date.UTC(2027, 6, 1) / 1000;
    for (const tz of zones) {
      const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      });
      let wrong = 0;
      for (let t = fromS + 7; t < toS; t += 13 * 60) {
        const p: Record<string, string> = {};
        for (const x of fmt.formatToParts(new Date(t * 1000))) {
          p[x.type] = x.value;
        }
        const want = `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
        if (localTimestamp(t, tz) !== want) wrong += 1;
        if (localDate(t, tz) !== want.slice(0, 10)) wrong += 1;
      }
      expect(`${tz}: ${wrong}`).toBe(`${tz}: 0`);
    }
  });

  it('gives what Intl gives in every second around a clock change', () => {
    // Amsterdam 29-3-2026 01:00 UTC (forward) and 25-10-2026 01:00 UTC
    // (back); Lord Howe moves by half an hour (4-10-2026 15:30 UTC).
    const changes: [string, number][] = [
      ['Europe/Amsterdam', Date.UTC(2026, 2, 29, 1) / 1000],
      ['Europe/Amsterdam', Date.UTC(2026, 9, 25, 1) / 1000],
      ['Australia/Lord_Howe', Date.UTC(2026, 9, 3, 15, 30) / 1000],
      ['America/St_Johns', Date.UTC(2026, 2, 8, 5, 30) / 1000],
    ];
    for (const [tz, at] of changes) {
      expect(zoneOffsetS(at - 1, tz)).not.toBe(zoneOffsetS(at, tz));
      for (let t = at - 3 * 3600; t <= at + 3 * 3600; t += 1) {
        if (localTimestamp(t, tz) !== intlStamp(t, tz)) {
          expect(`${tz} ${t}: ${localTimestamp(t, tz)}`).toBe(intlStamp(t, tz));
        }
      }
      // The block with the change in it is never kept.
      expect(keptOffsetS(at, tz)).toBeNull();
      expect(keptOffsetS(at - 1, tz)).toBeNull();
      // The blocks around it are, each with its own difference.
      const before = keptOffsetS(at - OFFSET_BLOCK_S, tz);
      const after = keptOffsetS(at + OFFSET_BLOCK_S, tz);
      expect(before).not.toBeNull();
      expect(after).not.toBeNull();
      expect(before).not.toBe(after);
    }
  });

  it('reads fractions of a second and odd moments as before', () => {
    const tz = 'Europe/Amsterdam';
    expect(localTimestamp(1797000000.999, tz)).toBe(intlStamp(1797000000, tz));
    // The whole second in local time minus the moment itself, as it was.
    expect(zoneOffsetS(1797000000.5, tz)).toBe(3599.5);
    // Outside 1970–2100 Intl is asked itself.
    expect(keptOffsetS(-1, tz)).toBeNull();
    expect(keptOffsetS(4_102_444_800, tz)).toBeNull();
    expect(keptOffsetS(Number.NaN, tz)).toBeNull();
    expect(localTimestamp(-86_400, tz)).toBe(intlStamp(-86_400, tz));
  });

  it('asks Intl twice per six hours, not once per row', () => {
    const tz = 'Europe/Vienna';
    // Four weeks of quarters, as the learner reads them: 2 688 rows.
    const fromS = Date.UTC(2026, 10, 1) / 1000;
    const rows = 28 * 96;
    const asked = countParts(() => {
      for (let i = 0; i < rows; i++) {
        localDate(fromS + i * 900, tz);
        zoneOffsetS(fromS + i * 900, tz);
      }
    });
    // 112 blocks of six hours, two questions each.
    expect(asked).toBeLessThanOrEqual((28 * 4 + 1) * 2);
    // A second pass asks nothing.
    expect(
      countParts(() => {
        for (let i = 0; i < rows; i++) localDate(fromS + i * 900, tz);
      })
    ).toBe(0);
  });
});
