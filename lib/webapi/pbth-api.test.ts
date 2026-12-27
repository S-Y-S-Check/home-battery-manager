import { describe, expect, it } from 'vitest';
import {
  MAX_QUARTERS,
  parseDapPrices,
  pickDapDevice,
  quarterPrices,
  type DapDevice,
} from './pbth-api';

const Q = 900_000;
const T0 = Date.parse('2026-12-06T09:00:00Z');

function slotsEvery(
  minutes: number,
  n: number,
  from = T0,
  forecastFrom = Infinity
) {
  return Array.from({ length: n }, (_, i) => ({
    time: new Date(from + i * minutes * 60_000).toISOString(),
    importPrice: Math.round((0.3 + i / 100) * 10000) / 10000,
    exportPrice: 0.1,
    isForecast: i >= forecastFrom,
  }));
}

describe('parseDapPrices', () => {
  it('keeps electricity devices, sorted valid slots; gas left out', () => {
    const devices = parseDapPrices({
      generatedAt: '2026-12-06T09:01:00Z',
      prices: [
        {
          deviceName: 'Gasprijs PBTH',
          driverType: 'dapg',
          priceInterval: 60,
          slots: slotsEvery(60, 3),
        },
        {
          deviceName: 'Stroomprijs PBTH',
          driverType: 'dap15',
          priceInterval: 15,
          slots: [
            ...slotsEvery(15, 2, T0 + Q).reverse(),
            { time: 'nonsense', importPrice: 1 },
            { time: new Date(T0).toISOString(), importPrice: 'x' },
            {
              time: new Date(T0).toISOString(),
              importPrice: 0.25,
              isForecast: true,
            },
          ],
        },
        'junk',
      ],
    });
    expect(devices).toHaveLength(1);
    const d = devices[0]!;
    expect(d.name).toBe('Stroomprijs PBTH');
    expect(d.intervalMin).toBe(15);
    expect(d.slots.map(s => s.t)).toEqual([T0, T0 + Q, T0 + 2 * Q]);
    expect(d.slots[0]).toEqual({ t: T0, price: 0.25, forecast: true });
    expect(d.slots[1]?.forecast).toBe(false);
  });

  it('accepts a bare list, refuses an answer without one', () => {
    expect(
      parseDapPrices([{ driverType: 'dap', slots: [] }])[0]?.intervalMin
    ).toBe(60);
    expect(() => parseDapPrices({ error: 'x' })).toThrow(/prices/);
    expect(() => parseDapPrices(null)).toThrow(/prices/);
    expect(
      parseDapPrices({ prices: [{ driverType: 'dap', priceInterval: 30 }] })
    ).toEqual([]);
  });
});

describe('pickDapDevice', () => {
  const d = (name: string, driverType: string): DapDevice => ({
    name,
    driverType,
    intervalMin: driverType === 'dap15' ? 15 : 60,
    slots: [],
  });

  it('takes the chosen device by name, else the only quarter device', () => {
    const list = [d('Uur', 'dap'), d('Stroomprijs PBTH', 'dap15')];
    expect(pickDapDevice(list, 'Uur')?.name).toBe('Uur');
    expect(pickDapDevice(list, 'Anders')?.name).toBe('Stroomprijs PBTH');
    expect(pickDapDevice([d('Uur', 'dap')], 'Anders')?.name).toBe('Uur');
    expect(pickDapDevice([d('A', 'dap15'), d('B', 'dap15')], 'C')).toBeNull();
    expect(pickDapDevice([], 'C')).toBeNull();
  });
});

describe('quarterPrices', () => {
  it('quarter prices from the current quarter; stops at a gap', () => {
    const [dev] = parseDapPrices({
      prices: [
        {
          deviceName: 'S',
          driverType: 'dap15',
          priceInterval: 15,
          slots: [
            ...slotsEvery(15, 6, T0, 4),
            ...slotsEvery(15, 2, T0 + 7 * Q), // after a gap of one quarter
          ],
        },
      ],
    });
    // 09:07: the quarter 09:00 counts.
    const q = quarterPrices(dev!, T0 + 7 * 60_000);
    expect(q.prices).toEqual([0.3, 0.31, 0.32, 0.33, 0.34, 0.35]);
    expect([q.market, q.forecast]).toEqual([4, 2]);
    // 09:20: from the quarter 09:15.
    expect(quarterPrices(dev!, T0 + 20 * 60_000).prices[0]).toBe(0.31);
  });

  it('an hour price fills its four quarters, from the quarter inside the hour', () => {
    const [dev] = parseDapPrices({
      prices: [
        {
          deviceName: 'U',
          driverType: 'dap',
          priceInterval: 60,
          slots: slotsEvery(60, 3),
        },
      ],
    });
    const q = quarterPrices(dev!, T0 + 35 * 60_000); // 09:35 → 09:30
    expect(q.prices).toEqual([
      0.3, 0.3, 0.31, 0.31, 0.31, 0.31, 0.32, 0.32, 0.32, 0.32,
    ]);
    expect(q.market).toBe(10);
  });

  it('nothing when the first slot lies ahead; never more than 48 hours', () => {
    const [late] = parseDapPrices({
      prices: [{ driverType: 'dap15', slots: slotsEvery(15, 4, T0 + Q) }],
    });
    expect(quarterPrices(late!, T0).prices).toEqual([]);
    const [long] = parseDapPrices({
      prices: [{ driverType: 'dap', slots: slotsEvery(60, 72) }],
    });
    expect(quarterPrices(long!, T0).prices).toHaveLength(MAX_QUARTERS);
  });
});
