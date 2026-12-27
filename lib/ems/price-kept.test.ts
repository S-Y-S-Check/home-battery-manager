import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import { compileFormula, importPrice } from '../webapi/homey-energy';
import { FORMULA_SEEN_META } from './energy-tax';
import { keptEnergy, keptRoute, withKept } from './price-kept';
import { ACTUAL_LOG_KEY, PRICE_SOURCE } from './price-log';

/** 0.6.9: real prices the app kept, while Homey Energie gives none or less. */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;
const AMS = 'Europe/Amsterdam';
const F = compileFormula('{{ (0.1081 + [[price]]) * 1.21 }}');
const OTHER = compileFormula('{{ (0.1300 + [[price]]) * 1.21 }}');
const NOW = Date.parse('2026-12-05T18:20:00+01:00');
const Q = 900_000;
const spotOf = (k: number): number => Math.round(k * 13.7) / 1e4 - 0.02;
const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;

const store = (
  days: Array<{ date: string; n?: number; f?: typeof F | null; at?: string }>,
  change: (v: Record<string, unknown>) => unknown = v => v
) => {
  const s = new SqliteStorage(sqlite, null);
  s.writeContext(
    days.map(({ date, n = 96, f = F, at }) => ({
      ts: Date.parse(at ?? '2026-12-04T13:05:00+01:00') / 1000,
      source: PRICE_SOURCE,
      key: ACTUAL_LOG_KEY,
      value: JSON.stringify(
        change({
          date,
          at: 1,
          prices: Array.from({ length: n }, (_, k) =>
            r4(importPrice(spotOf(k), f))
          ),
          spots: Array.from({ length: n }, (_, k) => spotOf(k)),
        })
      ),
    }))
  );
  return s;
};
const BOTH = [
  { date: '2026-12-04' },
  { date: '2026-12-05' },
  { date: '2026-12-06', at: '2026-12-05T13:05:00+01:00' },
];

describe('kept real prices', () => {
  it('today and tomorrow, with the formula of now', () => {
    const k = keptEnergy(store(BOTH), NOW, AMS, OTHER)!;
    expect(k.formula).toBe(OTHER);
    expect(k.days.map(d => new Date(d.slots[0]!.t).toISOString())).toEqual([
      '2026-12-04T23:00:00.000Z',
      '2026-12-05T23:00:00.000Z',
    ]);
    expect(k.days[1]!.slots).toHaveLength(96);
    expect(k.days[1]!.slots[7]).toEqual({
      t: Date.parse('2026-12-05T23:00:00Z') + 7 * Q,
      lenMs: Q,
      spot: spotOf(7),
    });
  });

  it('only days that were kept whole', () => {
    const none = (change: (v: Record<string, unknown>) => unknown) =>
      keptEnergy(store(BOTH, change), NOW, AMS, F);
    expect(none(v => ({ ...v, spots: undefined }))).toBeNull();
    expect(
      none(v => ({ ...v, prices: [null, ...(v.prices as number[]).slice(1)] }))
    ).toBeNull();
    expect(
      none(v => ({ ...v, spots: [null, ...(v.spots as number[]).slice(1)] }))
    ).toBeNull();
    expect(none(v => ({ ...v, date: '2026-12-01' }))).toBeNull();
    expect(
      none(v => ({ ...v, prices: (v.prices as number[]).slice(1) }))
    ).toBeNull();
    const short = store([{ date: '2026-12-05', n: 95 }, BOTH[2]!]);
    expect(keptEnergy(short, NOW, AMS, F)!.days).toHaveLength(1);
    // The day the clock goes forward has 92 quarters, back 100.
    for (const [date, n] of [
      ['2027-03-28', 92],
      ['2026-10-25', 100],
    ] as const) {
      const at = `${date}T04:00:00+01:00`;
      const noon = Date.parse(`${date}T12:00:00+01:00`);
      expect(
        keptEnergy(store([{ date, n, at }]), noon, AMS, F)!.days[0]!.slots
      ).toHaveLength(n);
      expect(keptEnergy(store([{ date, at }]), noon, AMS, F)).toBeNull();
    }
  });

  it('after a restart: the formula seen last, if it gives those prices', () => {
    const seen = (s: SqliteStorage, f: typeof F) => {
      s.setMeta(
        FORMULA_SEEN_META,
        JSON.stringify({ text: f.text, since: '2026-12-01' })
      );
      return s;
    };
    const k = keptEnergy(seen(store(BOTH), F), NOW, AMS, undefined)!;
    expect(k.formula!.text).toBe(F.text);
    // Another formula than the prices were kept with: not known, so nothing.
    expect(
      keptEnergy(seen(store(BOTH), OTHER), NOW, AMS, undefined)
    ).toBeNull();
    expect(keptEnergy(store(BOTH), NOW, AMS, undefined)).toBeNull();
    // A user without a formula: the market price is the price.
    const bare = store(BOTH.map(d => ({ ...d, f: null })));
    expect(keptEnergy(bare, NOW, AMS, undefined)!.formula).toBeNull();
  });

  it('fills only what Homey did not give, or gave with a hole', () => {
    const { days } = keptEnergy(store(BOTH), NOW, AMS, F)!;
    const real = days.map(d => ({ ...d, intervalMin: 60 }));
    expect(withKept(real, days)).toEqual({ days: real, used: [] });
    const [today, tomorrow] = real;
    const less = withKept([today!], days);
    expect(less.days).toEqual([today, days[1]]);
    expect(less.used).toEqual([days[1]!.slots[0]!.t]);
    const hole = { ...today!, slots: today!.slots.slice(0, 40) };
    expect(withKept([hole, tomorrow!], days).days).toEqual([days[0], tomorrow]);
    expect(withKept([], days).used).toHaveLength(2);
    expect(keptRoute(less.used, AMS, 'nl')).toBe(
      'Homey Energie, eerder gelezen (06-12)'
    );
    expect(keptRoute(withKept([], days).used, AMS, 'en')).toBe(
      'Homey Energy, read earlier (05-12 and 06-12)'
    );
  });
});
