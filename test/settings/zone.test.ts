import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { deviceIn, ELSEWHERE, HOME } from '../device-zone';

/**
 * 0.7.0: settings/zone.js, the clock of the Homey for the page, the report
 * and the widgets. The measure is the Date of the browser itself on a device
 * in Amsterdam: from anywhere else HbmZone has to say the same, to the
 * minute, also around the two moments the clock changes.
 */

const SOURCE = readFileSync(
  path.join(__dirname, '../../settings/zone.js'),
  'utf8'
);

interface Zone {
  set(name: unknown): boolean;
  date(...a: unknown[]): Date;
  name(): string | null;
}

/** The file on its own, as in a page that was just opened. */
function open(before = ''): { zone: Zone; run: (code: string) => unknown } {
  const ctx = vm.createContext({});
  vm.runInContext(before, ctx);
  vm.runInContext(SOURCE, ctx);
  return {
    zone: ctx.HbmZone as Zone,
    run: code => vm.runInContext(code, ctx),
  };
}

const MIN = 60_000;
const DAY = 86_400_000;
/** A moment every 5 minutes (and some seconds) from a to b. */
function between(a: string, b: string): number[] {
  const out: number[] = [];
  for (let t = Date.parse(a) + 31_007; t < Date.parse(b); t += 5 * MIN)
    out.push(t);
  return out;
}
// The clock goes on at 28 March 02:00 and back at 31 October 03:00.
const MOMENTS = [
  ...between('2027-03-27T21:00Z', '2027-03-29T01:00Z'),
  ...between('2027-10-30T20:00Z', '2027-11-01T02:00Z'),
  ...between('2026-12-31T20:00Z', '2027-01-01T02:00Z'),
];

const GET = [
  'getFullYear',
  'getMonth',
  'getDate',
  'getDay',
  'getHours',
  'getMinutes',
  'getSeconds',
  'getMilliseconds',
  'getTime',
  'getTimezoneOffset',
  'getUTCHours',
  'toISOString',
  'toDateString',
  'toJSON',
  'valueOf',
] as const;
const all = (d: Date): unknown[] => GET.map(k => (d[k] as () => unknown)());

type Make = (...a: unknown[]) => Date;
/** What the page does with dates, for every moment. */
function answers(make: Make): unknown[][] {
  return MOMENTS.map(t => {
    const d = make(t);
    const midnight = make(t);
    midnight.setHours(0, 0, 0, 0);
    const next = make(midnight.getTime());
    next.setDate(next.getDate() + 1);
    const back = make(t);
    back.setDate(back.getDate() - ((back.getDay() + 6) % 7));
    const year = make(t);
    year.setFullYear(year.getFullYear() + 1);
    const quarter = make(t);
    quarter.setMinutes(quarter.getMinutes() - (quarter.getMinutes() % 15), 0);
    // Written by the app as text: also 02:30 on the night it does not exist,
    // and on the night it comes twice.
    const [h, m] = [d.getHours(), d.getMinutes()];
    const written = [-1, 0, 1].map(k =>
      make(d.getFullYear(), d.getMonth(), d.getDate() + k, h, m).getTime()
    );
    const night = make(d.getFullYear(), d.getMonth(), d.getDate(), 2, 30);
    return [
      ...all(d),
      ...[midnight, next, back, year, quarter, night].flatMap(all),
      ...written,
      make(d.getFullYear(), d.getMonth()).getTime(),
    ];
  });
}

/** As the page writes them, and as somebody might later. */
const TEXTS: Array<[keyof Date, Intl.DateTimeFormatOptions?]> = [
  ['toLocaleString'],
  ['toLocaleTimeString'],
  ['toLocaleDateString'],
  ['toLocaleString', { weekday: 'short', hour: '2-digit', minute: '2-digit' }],
  ['toLocaleDateString', { day: 'numeric', month: 'long' }],
  ['toLocaleDateString', { hour: '2-digit' }],
  ['toLocaleTimeString', { hour: '2-digit', minute: undefined }],
  ['toLocaleString', { dateStyle: 'medium', timeStyle: 'short' }],
  ['toLocaleString', { timeZone: 'UTC' }],
];
const texts = (make: Make): string[] =>
  MOMENTS.filter((_, i) => i % 7 === 0).flatMap(t =>
    TEXTS.flatMap(([name, opts]) =>
      [undefined, 'nl', 'en-US'].map(lang =>
        (make(t)[name] as (l?: string, o?: object) => string)(lang, opts)
      )
    )
  );

const native: Make = (...a) =>
  new (Date as unknown as new (...a: unknown[]) => Date)(...a);

describe('the clock of the Homey on a device elsewhere', () => {
  it('says what a device in Amsterdam says, around every clock change', async () => {
    const want = answers(native);
    for (const device of ELSEWHERE) {
      const got = await deviceIn(device, () => {
        const { zone } = open();
        expect(zone.set(HOME)).toBe(true);
        expect(zone.name()).toBe(HOME);
        return answers(zone.date);
      });
      // Not one big toEqual: this names the first moment that differs.
      MOMENTS.forEach((t, i) =>
        expect(got[i], `${device} ${new Date(t).toISOString()}`).toEqual(
          want[i]
        )
      );
    }
  });

  it('writes dates and times as the browser there does', async () => {
    const want = texts(native);
    for (const device of ELSEWHERE) {
      const got = await deviceIn(device, () => {
        const { zone } = open();
        zone.set(HOME);
        return texts(zone.date);
      });
      expect(got, device).toEqual(want);
    }
  });

  it('of an hour that comes twice the first, of one that is skipped the hour after', async () => {
    await deviceIn('America/New_York', () => {
      const { zone } = open();
      zone.set(HOME);
      const iso = (...a: unknown[]) => zone.date(...a).toISOString();
      expect(iso(2027, 9, 31, 2, 30)).toBe('2027-10-31T00:30:00.000Z');
      expect(iso(2027, 9, 31, 3, 0)).toBe('2027-10-31T02:00:00.000Z');
      expect(iso(2027, 2, 28, 2, 30)).toBe('2027-03-28T01:30:00.000Z');
      expect(iso(2027, 2, 28)).toBe('2027-03-27T23:00:00.000Z');
      expect(iso(2027, 2, 29)).toBe('2027-03-28T22:00:00.000Z');
      expect(zone.date(Date.UTC(2027, 9, 31, 1, 30)).getHours()).toBe(2);
    });
  });

  it('is for the rest a date like any other', async () => {
    await deviceIn('Australia/Sydney', () => {
      const { zone, run } = open();
      zone.set(HOME);
      const t = Date.parse('2027-03-28T22:10:00Z');
      const d = zone.date(t);
      expect(+d).toBe(t);
      expect(zone.date(d).getTime()).toBe(t);
      expect(new Date(d as unknown as number).getTime()).toBe(t);
      expect(zone.date(d.toISOString()).getTime()).toBe(t);
      expect(JSON.stringify({ d })).toBe('{"d":"2027-03-28T22:10:00.000Z"}');
      expect(zone.date(t + 1) > d).toBe(true);
      expect((zone.date(t + 5) as unknown as number) - Number(d)).toBe(5);
      expect(d.setHours(0, 0, 0, 0)).toBe(d.getTime());
      expect(String(d)).toBe('Mon Mar 29 2027 00:00:00');
      const now = zone.date().getTime();
      expect(Math.abs(now - Date.now())).toBeLessThan(5000);
      // Nothing that can be read: as the browser, no error.
      for (const x of [NaN, 'soon', undefined]) {
        const bad = zone.date(x);
        expect(bad.getTime()).toBeNaN();
        expect(bad.getHours()).toBeNaN();
        expect(bad.toLocaleString()).toBe('Invalid Date');
        expect(bad.toDateString()).toBe('Invalid Date');
      }
      expect(run('HbmZone.date(1) instanceof Date')).toBe(false);
    });
  });
});

describe('the Date of the browser itself', () => {
  it('on a device in the zone of its Homey', () => {
    const { zone, run } = open();
    expect(zone.set(HOME)).toBe(false);
    expect(zone.name()).toBeNull();
    expect(run('HbmZone.date() instanceof Date')).toBe(true);
    expect(answers(zone.date)).toEqual(answers(native));
  });

  it('with an app that tells no zone, or one the browser does not know', async () => {
    await deviceIn('America/New_York', () => {
      for (const name of [undefined, null, '', 'Mars/Olympus', 7]) {
        const { zone, run } = open();
        expect(zone.set(name)).toBe(false);
        expect(zone.name()).toBeNull();
        expect(run('HbmZone.date(1) instanceof Date')).toBe(true);
        expect(zone.date(Date.UTC(2027, 0, 1, 12)).getHours()).toBe(7);
      }
      // An answer without it does not undo what an earlier one told.
      const { zone } = open();
      zone.set(HOME);
      expect(zone.set(undefined)).toBe(false);
      expect(zone.name()).toBe(HOME);
    });
  });

  it('a laptop that travels with the page open, there and back', async () => {
    const { zone } = open();
    const noon = Date.UTC(2027, 6, 1, 10);
    const hour = () => zone.date(noon).getHours();
    expect([zone.set(HOME), hour()]).toEqual([false, 12]);
    await deviceIn('America/New_York', () => {
      expect([zone.set(HOME), hour()]).toEqual([true, 12]);
      expect(zone.set(HOME)).toBe(false);
    });
    expect([zone.set(HOME), hour(), zone.name()]).toEqual([true, 12, null]);
  });
});

it('makes a formatter once, not once per date', async () => {
  // Making one takes the time of a thousand dates, and memory every time.
  const count = `var made = 0; (function (D) {
    Intl.DateTimeFormat = function (l, o) { made++; return new D(l, o); };
  })(Intl.DateTimeFormat);`;
  await deviceIn('America/New_York', () => {
    const { zone, run } = open(count);
    zone.set(HOME);
    const from = Date.UTC(2027, 0, 1);
    let sum = 0;
    for (let k = 0; k < 366 * 24; k++) {
      const d = zone.date(from + k * 3600_000);
      sum += d.getHours();
      if (k % 24 === 0) d.setHours(0, 0, 0, 0);
    }
    // Every hour of a year; 02:00 once less in March, once more in October.
    expect(sum).toBe(366 * 276);
    expect(run('made')).toBe(2);
    for (let k = 0; k < 500; k++) {
      zone.date(from + k * DAY).toLocaleString();
      zone.date(from + k * DAY).toLocaleTimeString();
      zone.set(HOME); // with every answer of the app
    }
    expect(run('made')).toBe(4);
  });
});
