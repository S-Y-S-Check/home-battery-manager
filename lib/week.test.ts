import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isoWeek,
  prevWeek,
  readWeekStart,
  startOfKey,
  weekAt,
  weekNo,
  weekOfKey,
  type WeekStart,
} from './week';

/**
 * 0.6.3: where a week begins (Monday or Sunday) and its number, which is
 * always the ISO number of the Monday in that week.
 */

const plus = (date: string, n: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000)
    .toISOString()
    .slice(0, 10);
const dates = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let d = from; d <= to; d = plus(d, 1)) out.push(d);
  return out;
};
const dayOf = (date: string): number =>
  new Date(`${date}T00:00:00Z`).getUTCDay();

describe('the setting', () => {
  it('only a real "sun" is Sunday; anything else Monday', () => {
    expect(readWeekStart('sun')).toBe(0);
    for (const raw of ['mon', null, undefined, '', 'SUN', 'zo', 0, {}, []]) {
      expect(readWeekStart(raw)).toBe(1);
    }
  });
});

describe('the ISO week', () => {
  it('around the turn of the year', () => {
    expect(isoWeek('2026-12-13')).toEqual({ year: 2026, week: 50 }); // Sunday
    expect(isoWeek('2026-12-14')).toEqual({ year: 2026, week: 51 });
    expect(isoWeek('2027-01-01')).toEqual({ year: 2026, week: 53 });
    expect(isoWeek('2027-01-04')).toEqual({ year: 2027, week: 1 });
    expect(isoWeek('2025-12-29')).toEqual({ year: 2026, week: 1 });
  });
});

describe('a week of either kind', () => {
  it.each([
    // date, from Monday, from Sunday
    ['2026-12-13', '2026-W50 2026-12-07', '2026-S51 2026-12-13'],
    ['2026-12-22', '2026-W52 2026-12-21', '2026-S52 2026-12-20'],
    ['2026-12-27', '2026-W52 2026-12-21', '2026-S53 2026-12-27'],
    ['2027-01-03', '2026-W53 2026-12-28', '2027-S01 2027-01-03'],
    ['2028-12-31', '2028-W52 2028-12-25', '2029-S01 2028-12-31'],
  ])('%s', (date, monday, sunday) => {
    for (const [start, want] of [
      [1, monday],
      [0, sunday],
    ] as const) {
      const w = weekAt(date, start);
      expect(`${w.key} ${w.from}`).toBe(want);
      expect(w.to).toBe(plus(w.from, 6));
      expect(w.no).toBe(w.key.replace('S', 'W'));
      expect(startOfKey(w.key)).toBe(start);
    }
  });

  it('every day of 2024 to 2039: no gaps, each number once', () => {
    const all = dates('2024-01-01', '2039-12-31');
    expect(all).toHaveLength(5844);
    for (const start of [0, 1] as WeekStart[]) {
      const seen = new Set<string>();
      let before = weekAt(plus(all[0]!, -7), start);
      let now = weekAt(all[0]!, start);
      let other = 0;
      for (const d of all) {
        const w = weekAt(d, start);
        if (w.key !== now.key) {
          before = now;
          now = w;
        }
        if (w.from > d || w.to < d || dayOf(w.from) !== start) {
          expect.fail(`${d}: ${w.from} – ${w.to}`);
        }
        if (d === w.from) {
          expect(seen.has(w.no)).toBe(false);
          seen.add(w.no);
          expect(plus(before.to, 1)).toBe(w.from);
          expect(prevWeek(w)).toEqual(before);
          expect(weekOfKey(w.key)).toEqual(w);
          // Later in time is later as text, also over the new year.
          expect(before.no < w.no).toBe(true);
        }
        // Six of the seven days have the number of the Dutch calendar.
        const same = w.no === weekAt(d, 1).no;
        if (!same) other++;
        expect(same).toBe(start === 1 || dayOf(d) !== 0);
      }
      expect(seen.size).toBeGreaterThanOrEqual(834);
      expect(other).toBe(start === 1 ? 0 : all.filter(d => !dayOf(d)).length);
    }
  });

  it('a key that is no week gives null', () => {
    for (const key of [
      '2027-W53',
      '2027-S53', // a year with 52 weeks
      '2026-W54',
      '2026-S54',
      '2026-W00',
      '2026-S00',
      '2026-X10',
      '2026-s10',
      '2026-S1',
      '1999-S10',
      '2026-12',
      '2026',
      '',
    ]) {
      expect(weekOfKey(key)).toBeNull();
    }
  });

  it('the number of a key; other keys stay as they are', () => {
    expect(weekNo('2026-S51')).toBe('2026-W51');
    expect(weekNo('2026-W51')).toBe('2026-W51');
    expect(weekNo('2026-12')).toBe('2026-12');
  });
});

/**
 * A week begins where the user chose, so nothing may work out a week by
 * itself. These places know a day of the week for another reason; a new one
 * fails here: use lib/week.ts, or add it with its reason.
 */
describe('no other place decides where a week begins', () => {
  const ALLOWED: Record<string, number> = {
    // The one place.
    'lib/week.ts': 4,
    // The name of a day; in messages.ts also the number of the week a
    // single Sunday is in.
    'lib/ems/away-text.ts': 1,
    'lib/ems/messages.ts': 2,
    'lib/ems/planner.ts': 1,
    'lib/ems/price-guess.ts': 1, // Saturday, Sunday or a working day
    'lib/widgets/view.ts': 1,
    // Holidays and long weekends.
    'lib/ems/holidays.ts': 2,
    // The day before, in a circle.
    'lib/ems/schedule.ts': 1,
    // The day of the week by number (the hours per weekday of a report).
    'lib/roles/battery-periods.ts': 1,
    'lib/report/period.ts': 1,
  };
  const root = path.join(__dirname, '..');
  const files = (dir: string): string[] =>
    readdirSync(path.join(root, dir)).flatMap(name => {
      const file = `${dir}/${name}`;
      if (name === 'node_modules') return [];
      if (statSync(path.join(root, file)).isDirectory()) return files(file);
      return /\.(ts|js|html)$/.test(name) && !/\.test\.ts$/.test(name)
        ? [file]
        : [];
    });
  const count = (file: string): number =>
    readFileSync(path.join(root, file), 'utf8').match(
      /\bisoWeek\(|\bget(UTC)?Day\(|% 7\b/g
    )?.length ?? 0;

  it('in the app and the widgets', () => {
    const found = Object.fromEntries(
      ['api.ts', 'app.ts', ...['lib', 'drivers', 'widgets'].flatMap(files)]
        .map(f => [f, count(f)] as const)
        .filter(([, n]) => n > 0)
    );
    expect(found).toEqual(ALLOWED);
  });

  it('on the settings page', () => {
    const report = count('settings/report.js');
    // The day by number, and the cells of the calendar of a year.
    expect(report).toBe(3);
    // Its copy; names of days (3), the weekend (2) and the rows of the week
    // schedule, which follow the setting (4).
    expect(count('settings/index.html') - report).toBe(9);
  });
});
