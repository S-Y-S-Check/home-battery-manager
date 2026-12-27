import { describe, expect, it } from 'vitest';
import type { SqliteStorage } from '../db/sqlite-storage';
import { readApplianceSettings } from '../ems/appliances';
import { readLampSettings } from '../ems/lamps';
import { TEMP_LOG_KEY } from '../ems/profile-temp';
import { META } from '../recorder/summarizer';
import type { DeviceSnapshot } from '../webapi/devices';
import { AMS, DAY_S, DEC10, KEYS, reportWorld } from '../../test/report-world';
import { REPORT_META, reportDays } from './day';
import {
  fillReportDay,
  reportFrom,
  reportRange,
  type RecentPrices,
  type ReportFill,
  type ReportFrom,
} from './keeper';

const FROM: ReportFrom = {
  learnKeys: {
    gridPower: KEYS.grid,
    consumed: KEYS.consumed!,
    returned: KEYS.returned!,
    pvAc: KEYS.pvAc,
    batteryAc: KEYS.batteryAc,
  } as ReportFrom['learnKeys'],
  dcKeys: [],
  batteryId: 'bat',
  batteryMeter: true,
  classes: new Map(),
  exclude: new Set(['p1', 'roof', 'sock', 'bat']),
  priceKey: null,
};
const noPrices: RecentPrices = async () => null;
const fill = (nowS: number, over: Partial<ReportFill> = {}): ReportFill => ({
  nowS,
  timeZone: AMS,
  appliances: readApplianceSettings(undefined),
  lamps: readLampSettings(undefined),
  salderingEnd: '2027-01-01',
  worth: { at: () => 0.05 },
  prices: noPrices,
  ...over,
});
const kept = (s: SqliteStorage) =>
  reportDays(s.readContextFor(['report:day'], 0, 4e9));
const dates = (s: SqliteStorage): string[] => kept(s).map(d => d.date);
const steady = () => ({
  grid: 400,
  roof: 0,
  sock: 0,
  plugs: { fridge: 100, tv: 50, 'lamp:hall': 20 },
});

/** Seven days from 10-12, the grid meter first seen in the evening. */
function week(measured = 7) {
  const w = reportWorld(DEC10 + 70_000);
  for (let d = 0; d < measured; d++) w.fill(DEC10 + d * DAY_S, 96, steady);
  return w;
}
const NOW = DEC10 + 7 * DAY_S + 600; // 17-12, 00:10

describe('the days of the report are kept', () => {
  it('one per call: yesterday first, then back to the first day', async () => {
    const { s } = week();
    const seen: string[][] = [];
    const results: unknown[] = [];
    for (let i = 0; i < 8; i++) {
      const before = dates(s);
      results.push(await fillReportDay(s, FROM, fill(NOW)));
      seen.push(dates(s).filter(d => !before.includes(d)));
    }
    expect(seen).toEqual([
      ['2026-12-16'],
      ['2026-12-15'],
      ['2026-12-14'],
      ['2026-12-13'],
      ['2026-12-12'],
      ['2026-12-11'],
      ['2026-12-10'],
      [],
    ]);
    expect(results).toEqual([1, 1, 1, 1, 1, 1, 1, 0]);
    expect(reportRange(s)).toEqual({ from: '2026-12-10', to: '2026-12-16' });
    expect(s.readContextFor(['report:day'], 0, 4e9)).toHaveLength(7);
  });

  it('halfway a new day comes first; nothing is done twice', async () => {
    const { s, fill: record } = week();
    for (let i = 0; i < 3; i++) await fillReportDay(s, FROM, fill(NOW));
    // Off for two days, then on again: what is kept stands in the database.
    record(DEC10 + 7 * DAY_S, 96, steady);
    const later = fill(NOW + 2 * DAY_S);
    const order: string[] = [];
    for (;;) {
      const before = dates(s);
      if ((await fillReportDay(s, FROM, later)) !== 1) break;
      order.push(...dates(s).filter(d => !before.includes(d)));
    }
    expect(order).toEqual([
      '2026-12-17',
      '2026-12-18', // nothing recorded: a row all the same
      '2026-12-13',
      '2026-12-12',
      '2026-12-11',
      '2026-12-10',
    ]);
    expect(kept(s).find(d => d.date === '2026-12-18')!.q).toBe(0);
    expect(s.readContextFor(['report:day'], 0, 4e9)).toHaveLength(9);
  });

  it('goes back past 1 January, to the first day recorded', async () => {
    const { s } = week(1);
    const feb = DEC10 + 60 * DAY_S;
    let n = 0;
    while ((await fillReportDay(s, FROM, fill(feb))) === 1) n++;
    expect(n).toBe(60);
    expect(dates(s)[0]).toBe('2026-12-10');
  });

  it('waits for the last quarter of yesterday', async () => {
    const { s } = week();
    const midnight = DEC10 + 7 * DAY_S;
    s.setMeta(META.quarterNext, String(midnight - 900));
    expect(await fillReportDay(s, FROM, fill(NOW))).toBeNull();
    expect(dates(s)).toEqual([]);
    s.setMeta(META.quarterNext, String(midnight));
    expect(await fillReportDay(s, FROM, fill(NOW))).toBe(1);
  });

  it('without a grid meter, or on its first day, there is nothing', async () => {
    const { s } = week();
    const none = {
      ...FROM,
      learnKeys: { ...FROM.learnKeys, gridPower: null },
    };
    expect(await fillReportDay(s, none, fill(NOW))).toBe(0);
    expect(await fillReportDay(s, FROM, fill(DEC10 + 80_000))).toBe(0);
    expect(dates(s)).toEqual([]);
  });

  // 0.7.2: a back-up was put back; the days of now came along with `mg`.
  describe('a day that came in beside a back-up', () => {
    const DAY = '2026-12-16';
    const TS = DEC10 + 6 * DAY_S;
    /** Worked out in the clean days, with the meters of then. */
    const came = (s: SqliteStorage, over: object): void =>
      s.writeContext([
        {
          ts: TS,
          source: 'report:day',
          key: 'day',
          value: JSON.stringify({
            v: 2,
            date: DAY,
            q: 96,
            gi: 7.5,
            p: [0.2, 0.1, '02:00', 0.4, '18:00'],
            eur: [1.5, 0.25],
            eq: 96,
            ek: 7.5,
            t: 4,
            ...over,
          }),
        },
      ]);
    const again = async (over: object, hours: number) => {
      const { s, fill: record } = week(6);
      record(TS, hours * 4, steady);
      came(s, over);
      expect(await fillReportDay(s, FROM, fill(NOW))).toBe(1);
      const day = kept(s).find(d => d.date === DAY)!;
      return { s, day: day as typeof day & { mg?: 1 } };
    };

    it('stays when the meters of now know less of it, and is done', async () => {
      const { s, day } = await again({ mg: 1 }, 10);
      expect(day).toMatchObject({ q: 96, gi: 7.5, eur: [1.5, 0.25], mg: 1 });
      // Not looked at again: the next one is the day before it.
      expect(reportRange(s)).toEqual({ from: DAY, to: DAY });
      await fillReportDay(s, FROM, fill(NOW));
      expect(dates(s)).toEqual(['2026-12-15', DAY]);
    });
    it('is worked out again when they know as much', async () => {
      const { day } = await again({ mg: 1 }, 24);
      expect(day.q).toBe(96);
      expect(day.gi).toBeCloseTo(9.6);
      expect(day.mg).toBeUndefined();
    });
    it('and then keeps what it cost when nobody knows the prices', async () => {
      const { day } = await again({ mg: 1 }, 24);
      expect(day).toMatchObject({ eur: [1.5, 0.25], eq: 96, ek: 7.5, t: 4 });
      expect(day.p).toEqual([0.2, 0.1, '02:00', 0.4, '18:00']);
    });
    it('any other day is worked out again, whatever it said', async () => {
      const { day } = await again({}, 10);
      expect(day).toMatchObject({ q: 40, eur: null });
    });
  });

  it('a damaged mark: worked out again, the old temperature stays', async () => {
    const { s } = week();
    const log = (d: object) =>
      s.setMeta(TEMP_LOG_KEY, JSON.stringify({ v: 1, past: null, d }));
    log({ '2026-12-16': 5.5 });
    await fillReportDay(s, FROM, fill(NOW));
    log({});
    s.setMeta(REPORT_META, '{');
    expect(reportRange(s)).toBeNull();
    await fillReportDay(s, FROM, fill(NOW));
    expect(s.readContextFor(['report:day'], 0, 4e9)).toHaveLength(2);
    expect(kept(s)).toHaveLength(1);
    expect(kept(s)[0]!.t).toBe(5.5);
  });

  it('a failure keeps nothing, and the day comes back', async () => {
    const { s } = week();
    const prices = async () => Promise.reject(new Error('no prices'));
    await expect(fillReportDay(s, FROM, fill(NOW, { prices }))).rejects.toThrow(
      'no prices'
    );
    expect(reportRange(s)).toBeNull();
    await fillReportDay(s, FROM, fill(NOW));
    expect(dates(s)).toEqual(['2026-12-16']);
  });
});

describe('the prices of a day', () => {
  it('of the last 14 days may be asked, older ones only as kept', async () => {
    const { s } = week();
    s.writeContext([
      {
        ts: DEC10 - 40_000,
        source: 'ems:prices',
        key: 'actual',
        value: JSON.stringify({
          date: '2026-12-10',
          at: 0,
          prices: Array(96).fill(0.25),
          spots: Array(96).fill(0.1),
        }),
      },
    ]);
    const asked: string[] = [];
    const prices: RecentPrices = async (date, startS) => {
      asked.push(date);
      return { at: t => (((t - startS) / 900) % 2 ? 0.4 : 0.2) };
    };
    // 25-12: 11-12 is the fourteenth day back.
    const now = fill(NOW + 8 * DAY_S, { prices });
    while ((await fillReportDay(s, FROM, now)) === 1);
    expect(asked).toHaveLength(14);
    expect(asked).not.toContain('2026-12-10');
    const at = (date: string) => kept(s).find(d => d.date === date)!;
    expect(at('2026-12-11').eur).toEqual([2.88, 0]);
    expect(at('2026-12-10').eur).toEqual([2.4, 0]);
  });
});

describe('which devices count', () => {
  it('not behind another, not switched off, and lamps with a number', async () => {
    const { s } = week();
    await fillReportDay(
      s,
      FROM,
      fill(NOW, {
        appliances: readApplianceSettings({
          devices: { tv: { parent: 'fridge' } },
        }),
        lamps: readLampSettings({ devices: { hall: { w: 40 } } }),
      })
    );
    expect(kept(s)[0]!.u.map(u => [u[1], u[4]])).toEqual([
      ['fridge', undefined],
      ['hall', 1],
    ]);
  });

  it('nothing with a role, nor a copy of another meter', () => {
    const device = (id: string, driverId: string) =>
      ({ id, driverId, className: 'socket' }) as DeviceSnapshot;
    const ref = (deviceId: string) => [
      { deviceId, capability: 'measure_power' },
    ];
    const roles = {
      current: {
        grid: ref('p1'),
        pv_dc: ref('dc'),
        'battery_meter:bat': ref('sock'),
      },
      history: [],
    };
    const sources = {
      battery: { id: 'bat' },
      priceId: 'price',
      learnKeys: FROM.learnKeys,
    };
    const from = reportFrom(sources, roles, [
      device('fridge', 'homey:app:x:socket'),
      device('copy', 'homey:app:com.gruijter.powerhour:power'),
    ]);
    expect([...from.exclude].sort()).toEqual([
      'bat',
      'copy',
      'dc',
      'p1',
      'sock',
    ]);
    expect(from).toMatchObject({
      batteryMeter: true,
      dcKeys: ['dc/measure_power'],
      priceKey: 'price/meter_price_h0',
    });
    expect(from.classes.get('fridge')).toBe('socket');
    // 0.7.1: a battery of the app that Homey no longer has is no plug either.
    const gone = reportFrom(sources, roles, [], ['oldbat']);
    expect(gone.exclude.has('oldbat')).toBe(true);
    const bare = reportFrom({ ...sources, priceId: null }, null, []);
    expect(bare).toMatchObject({ batteryMeter: false, priceKey: null });
  });
});
