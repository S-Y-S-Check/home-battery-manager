import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileStorage } from '../lib/db/file-storage';
import { localDate, localDayStart } from '../lib/db/time';
import { EVAL_VERSION } from '../lib/ems/evaluate';
import { EVAL_KEY, EVAL_SOURCE } from '../lib/ems/evaluate-day';
import { readPlanSettings } from '../lib/ems/plan-settings';
import * as planner from '../lib/ems/planner';
import { pointOf, tuneView, TUNE_VERSION, wayId } from '../lib/ems/tune';
import { RecorderService } from '../lib/recorder/service';

/**
 * 0.5.6: what the page gets for the advice, the example before saving
 * (GET /plan/settings: `tune`) and the card "how close to perfect?"
 * (GET /ems/shadow: `perfect`). Both only hand out what the plan run kept:
 * no plan is made when the page asks.
 */

vi.mock('../lib/ems/planner', async importOriginal => {
  const actual = await importOriginal<typeof import('../lib/ems/planner')>();
  return { ...actual, planB: vi.fn(actual.planB) };
});
const planB = vi.mocked(planner.planB);

type Handler = (args: { homey: unknown }) => Promise<Record<string, unknown>>;
const ZONE = 'Europe/Amsterdam';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function handler(name: string): Promise<Handler> {
  // As test/api-symbols.test.ts loads the app's api.ts.
  const file = 'api';
  const api = (await import(`../${file}.ts`)) as unknown as {
    default?: Record<string, Handler>;
  } & Record<string, Handler>;
  return (api.default ?? api)[name]!;
}

describe('GET /plan/settings: the recalculation of the plan settings', () => {
  it('hands out the view the plan run kept, and makes no plan', async () => {
    planB.mockClear();
    const cur = pointOf(readPlanSettings({}).values);
    const id3 = wayId({ ...cur, fc: 0.03 });
    const tune = tuneView(
      [
        {
          v: TUNE_VERSION,
          date: '2026-12-18',
          base: 'b',
          meanP: 0.3,
          etaD: 0.91,
          ways: {
            [wayId(cur)]: { c: 1, s: 3, e: 3, n: 6, g: 2 },
            [id3]: { c: 0.96, s: 3, e: 3, n: 5, g: 1.4 },
          },
        },
      ],
      cur,
      '2026-12-18',
      { yardstick: { etaPct: 91, measured: false } }
    );
    const get = await handler('getPlanSettings');
    const r = await get({
      homey: {
        app: {
          shadowService: { status: () => ({ tune }), coldStatus: () => null },
        },
        settings: { get: () => null },
      },
    });
    expect(planB).not.toHaveBeenCalled();
    expect(r.tune).toEqual(tune);
    expect(r.tune).toMatchObject({
      days: 1,
      need: 14,
      from: '2026-12-18',
      to: '2026-12-18',
      redo: false,
      yardstick: { etaPct: 91, measured: false },
    });
    const first = (r.tune as typeof tune).settings[0]!;
    expect(first).toEqual({
      id: 'minProfitEur',
      current: 0.02,
      values: [
        {
          value: 0.03,
          perDay: -0.04,
          sum: -0.04,
          days: 1,
          wins: 1,
          yesterday: -0.04,
          switches: 5,
          chargedKwh: 1.4,
          nowSwitches: 6,
          nowChargedKwh: 2,
        },
      ],
      days: 1,
      best: 0.03,
      gain: 0.04,
      wins: 1,
      why: 'few',
    });
    // The setting that waits for the recalculation is among the definitions.
    const defs = r.defs as Array<{ id: string; offer?: string }>;
    expect(defs.find(d => d.id === 'endValuePct')).toMatchObject({
      offer: 'tune',
      def: 90,
    });
    expect((r.values as Record<string, number>).endValuePct).toBe(90);
    expect(r.changed).toEqual([]);
  });

  it('null before the first plan run, and without the service', async () => {
    const get = await handler('getPlanSettings');
    const none = await get({
      homey: { app: {}, settings: { get: () => null } },
    });
    expect(none.tune).toBeNull();
    const early = await get({
      homey: {
        app: { shadowService: { status: () => ({}), coldStatus: () => null } },
        settings: { get: () => ({ endValuePct: 80 }) },
      },
    });
    expect(early.tune).toBeNull();
    expect(early.changed).toEqual(['endValuePct']);
  });
});

describe('GET /ems/shadow: how close to perfect?', () => {
  it('joins the kept day table with the kept plans, and makes no plan', async () => {
    planB.mockClear();
    const nowS = Math.floor(Date.now() / 1000);
    const dayS = (k: number): number =>
      localDayStart(localDayStart(nowS, ZONE) + k * 86400 + 7200, ZONE);
    const date = (k: number): string => localDate(dayS(k) + 3600, ZONE);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-pf-'));
    dirs.push(dir);
    const storage = new FileStorage(path.join(dir, 'files'));
    const way = (net: number) => ({ cost: net, net, socEnd: 50 });
    for (const k of [-1, -2, -3]) {
      storage.writeContext([
        {
          // Not in the future when this runs just after midnight.
          ts: Math.min(dayS(k) + 86400 + 1800, nowS),
          source: EVAL_SOURCE,
          key: EVAL_KEY,
          value: JSON.stringify({
            v: EVAL_VERSION,
            date: date(k),
            quarters: k === -3 ? 70 : 96,
            planned: k === -3 ? 70 : 96,
            prices: 'x',
            socStart: 50,
            measured: way(2.88),
            actual: way(2.9),
            app: way(2.69),
            self: way(2.95),
            none: { cost: 3 },
          }),
        },
      ]);
    }
    const recorderService = Object.create(
      RecorderService.prototype
    ) as RecorderService;
    recorderService.storageHandle = () => storage;
    const perfect = [-3, -2, -1].map(k => ({
      date: date(k),
      quarters: k === -3 ? 70 : 96,
      best: 2.58,
      rules: 2.61,
    }));
    const status = {
      lastRunAt: 5601, // its own plan run (api.ts keeps an answer per run)
      strategies: { perfect, perfectTodo: 4 },
    };
    const get = await handler('getEmsShadow');
    const r = await get({
      homey: {
        app: {
          recorderService,
          shadowService: { status: () => status },
          solarService: { status: () => null },
        },
        settings: { get: () => null },
        clock: { getTimezone: () => ZONE },
      },
    });
    storage.close();
    expect(planB).not.toHaveBeenCalled();
    expect(r.perfect).toEqual({
      days: [
        {
          date: date(-3),
          best: 0.42,
          app: 0.31,
          real: 0.12,
          appPct: 74,
          realPct: 29,
          counts: false, // too few quarters
          off: false,
        },
        {
          date: date(-2),
          best: 0.42,
          app: 0.31,
          real: 0.12,
          appPct: 74,
          realPct: 29,
          counts: true,
          off: false,
        },
        {
          date: date(-1),
          best: 0.42,
          app: 0.31,
          real: 0.12,
          appPct: 74,
          realPct: 29,
          counts: true,
          off: false,
        },
      ],
      yesterday: {
        date: date(-1),
        best: 0.42,
        app: 0.31,
        real: 0.12,
        appPct: 74,
        realPct: 29,
        counts: true,
        off: false,
      },
      sum: { n: 2, best: 0.84, app: 0.62, real: 0.24, appPct: 74, realPct: 29 },
      todo: 4,
    });
    // The day table itself is handed out as before.
    expect((r.report as { evaluation: unknown[] }).evaluation).toHaveLength(3);
  });

  it('null without a database or before the strategies ran', async () => {
    const get = await handler('getEmsShadow');
    const r = await get({
      homey: {
        app: {
          shadowService: { status: () => ({ lastRunAt: 5602 }) },
          solarService: { status: () => null },
        },
        settings: { get: () => null },
        clock: { getTimezone: () => ZONE },
      },
    });
    expect(r.perfect).toBeNull();
    expect(r.report).toBeNull();
  });
});
