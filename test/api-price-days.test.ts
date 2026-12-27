import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStorage } from '../lib/db/file-storage';
import { localDate, localDayStart } from '../lib/db/time';
import { ACTUAL_LOG_KEY, PRICE_SOURCE } from '../lib/ems/price-log';
import { RecorderService } from '../lib/recorder/service';
import { PRICE_DAY_SHOWN_DAYS } from '../lib/view/symbols';

/**
 * GET /ems/shadow sends how dear each listed day is against the
 * four weeks up to it (`symbols.priceDays`), from the prices the app kept
 * (price-log.ts) and the prices of today and tomorrow.
 */

type Handler = (args: { homey: unknown }) => Promise<Record<string, unknown>>;
const ZONE = 'Europe/Amsterdam';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function shadow(homey: unknown): Promise<Record<string, unknown>> {
  // As test/api-symbols.test.ts loads the app's api.ts.
  const file = 'api';
  const api = (await import(`../${file}.ts`)) as unknown as {
    default?: Record<string, Handler>;
  } & Record<string, Handler>;
  return (api.default ?? api).getEmsShadow!({ homey });
}

describe('GET /ems/shadow: the steps of the days', () => {
  it('from the kept prices, today wins with its own average', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const dayS = (k: number): number =>
      localDayStart(localDayStart(nowS, ZONE) + k * 86400 + 7200, ZONE);
    const date = (k: number): string => localDate(dayS(k) + 3600, ZONE);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-pd-'));
    dirs.push(dir);
    const storage = new FileStorage(path.join(dir, 'files'));
    // 40 days back up to yesterday, each kept the afternoon before: dearer
    // every day (0,20 + 0,01 per day); 3 days without a row.
    for (let k = -40; k <= -1; k++) {
      if (k === -30 || k === -10 || k === -5) continue;
      const p = Math.round((0.6 + k / 100) * 1e4) / 1e4;
      storage.writeContext([
        {
          ts: dayS(k) - 10 * 3600,
          source: PRICE_SOURCE,
          key: ACTUAL_LOG_KEY,
          value: JSON.stringify({
            date: date(k),
            at: 0,
            prices: Array<number>(96).fill(p),
          }),
        },
      ]);
    }
    // Kept for today with an older formula: the summary wins.
    storage.writeContext([
      {
        ts: dayS(0) - 10 * 3600,
        source: PRICE_SOURCE,
        key: ACTUAL_LOG_KEY,
        value: JSON.stringify({
          date: date(0),
          at: 0,
          prices: Array<number>(96).fill(0.99),
        }),
      },
    ]);
    const recorderService = Object.create(
      RecorderService.prototype
    ) as RecorderService;
    recorderService.storageHandle = () => storage;
    const status = {
      // Each test its own plan run (api.ts keeps an answer per run).
      lastRunAt: 111,
      prices: {
        intervalMin: 15,
        now: null,
        days: [
          {
            date: date(0),
            avg: 0.1,
            min: 0.1,
            max: 0.1,
            start: dayS(0) * 1000,
            q: Array<number>(96).fill(0.1),
          },
        ],
      },
    };
    const r = await shadow({
      app: {
        recorderService,
        shadowService: { status: () => status, groupStatus: () => null },
        solarService: { status: () => null },
      },
      settings: { get: () => null },
      clock: { getTimezone: () => ZONE },
    });
    storage.close();
    const days = (
      r.symbols as {
        priceDays: Array<{
          date: string;
          step: number;
          avg: number;
          days: number;
        }>;
      }
    ).priceDays;
    // Only the days the page lists (16 back), oldest first, minus the gaps.
    expect(days[0]!.date).toBe(date(-PRICE_DAY_SHOWN_DAYS));
    expect(days.map(d => d.date)).not.toContain(date(-10));
    expect(days.map(d => d.date)).not.toContain(date(-5));
    expect(days).toHaveLength(PRICE_DAY_SHOWN_DAYS + 1 - 2);
    // Yesterday: the dearest of its four weeks (2 days missing in them).
    expect(days[days.length - 2]).toMatchObject({
      date: date(-1),
      step: 5,
      avg: 0.59,
      days: 26,
    });
    // Today: the price as the page shows it, the cheapest.
    expect(days[days.length - 1]).toMatchObject({
      date: date(0),
      step: 1,
      avg: 0.1,
      days: 26,
    });
    // 0.6.9: the price of now from the day itself, also without `now`.
    expect(r.symbols).toMatchObject({
      days: expect.any(Array),
      price: { step: 3, flat: true, avg: 0.1 },
    });
  });

  it('without a database: only today and tomorrow, too few for a step', async () => {
    const r = await shadow({
      app: {
        shadowService: {
          status: () => ({ lastRunAt: 222 }),
          groupStatus: () => null,
        },
        solarService: { status: () => null },
      },
      settings: { get: () => null },
      clock: { getTimezone: () => ZONE },
    });
    expect((r.symbols as { priceDays: unknown[] }).priceDays).toEqual([]);
  });
});
