import { describe, expect, it } from 'vitest';

/**
 * 0.5.0: GET /ems/shadow sends the steps of the symbols with
 * the rest (lib/view/symbols.ts), so the settings page shows the same step
 * as the widgets and works none of them out itself.
 */

type Handler = (args: { homey: unknown }) => Promise<Record<string, unknown>>;

describe('GET /ems/shadow', () => {
  it('has the steps of today, tomorrow, the price now and the weather', async () => {
    // As test/widgets/pages.test.ts loads a widget's api.ts.
    const file = 'api';
    const api = (await import(`../${file}.ts`)) as unknown as {
      default?: Record<string, Handler>;
    } & Record<string, Handler>;
    const getEmsShadow = (api.default ?? api).getEmsShadow!;
    const now = Date.now();
    const zone = 'Europe/Amsterdam';
    const day = (k: number): string =>
      new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(
        new Date(now + k * 86_400_000)
      );
    const status = {
      lastRunAt: now - 1,
      // A run got through: there is a plan (the step "firstplan").
      last: {},
      prices: {
        intervalMin: 15,
        // 0.6.9: what the last plan run left behind; the quarter of now is
        // the dearest of the ten.
        now: { price: 0.3, rank: 1, of: 10 },
        days: [
          {
            start: now - 9 * 900_000 - 60_000,
            q: [...Array<number>(9).fill(0.3), 0.4],
            min: 0.2,
            max: 0.4,
          },
        ],
      },
    };
    const solar = {
      location: null,
      planes: [{ todayKwh: 1, tomorrowKwh: 3.5 }],
      weather: { days: [{ date: day(0), code: 61 }], hours: [] },
      backtest: { list: [{ date: day(0), meas: 4, pred: 4 }] },
    };
    const homey = {
      app: {
        shadowService: {
          status: () => status,
          groupStatus: () => ({
            cap: { w: 1100, sinceMs: now - 60_000, failed: false },
          }),
        },
        solarService: { status: () => solar },
      },
      settings: {
        get: (key: string) =>
          key === 'emsGroup' ? { shared: true, amps: 16, plugs: [] } : null,
      },
      drivers: {
        getDriver: (id: string) => ({
          getDevices: () =>
            id === 'plug'
              ? [
                  { repeatsOnHttp: true, getName: () => 'Lamp' },
                  { repeatsOnHttp: false, getName: () => 'Droger' },
                ]
              : [{}],
        }),
      },
      clock: { getTimezone: () => zone },
    };
    const r = await getEmsShadow({ homey });
    expect(r.status).toEqual({
      ...status,
      prices: { ...status.prices, now: { price: 0.4, rank: 10, of: 10 } },
    });
    expect(r.solar).toBe(solar);
    const sym = r.symbols as {
      days: Array<{ date: string; sun: { step: number } | null }>;
      price: { step: number; flat: boolean } | null;
      weatherNow: string | null;
    };
    expect(sym.days[0]).toMatchObject({
      date: day(0),
      sunKwh: 1,
      sun: { step: 2, good: 4, pct: 25 },
      code: 61,
      weather: 'rain',
    });
    expect(sym.days[1]?.sun?.step).toBe(4);
    expect(sym.price).toMatchObject({ step: 5, flat: false });
    expect(sym.weatherNow).toBeNull();
    // 0.5.0 (D3b): and the drawing of each day and hour (tab Zon en weer).
    expect(r.symbols).toMatchObject({
      weather: { days: [{ date: day(0), kind: 'rain' }], hours: [] },
    });
    // 0.6.7: a plug on http that is read through the battery.
    expect(r.plugsOnHttp).toEqual(['Lamp']);
    // 0.5.6: the steps of 'Begin hier' (lib/view/start-steps.ts), from
    // the settings as they are now, and the ceiling of the group guard.
    expect(r.start).toMatchObject({
      steps: [
        { id: 'battery', done: true },
        { id: 'sources', done: false },
        { id: 'numbers', done: false },
        { id: 'price', done: false },
        { id: 'group', done: true },
        // P20: the first plan; the app does not wait for a full day here.
        { id: 'firstplan', done: true },
        { id: 'shadow', done: false },
      ],
      done: 3,
      all: false,
      shadow: { advice: 'wait', days: 0, need: 5 },
    });
    expect(r.groupCap).toEqual({ w: 1100, sinceMs: now - 60_000 });
  });

  it('P20: the wait for the first plan, and the steps roof planes and first plan', async () => {
    const file = 'api';
    const api = (await import(`../${file}.ts`)) as unknown as {
      default?: Record<string, Handler>;
    } & Record<string, Handler>;
    const getEmsShadow = (api.default ?? api).getEmsShadow!;
    const wait = {
      code: 'profile_wait',
      firstPlanMs: 1,
      dayEndMs: 0,
      quartersToday: 3,
      need: 90,
    };
    const status = {
      // Its own time: the answer is kept per run (api.ts `cached`).
      lastRunAt: 1_000_000_007,
      lastError:
        'nog geen volledige dag in de database voor het verbruiksprofiel',
      errorCode: 'profile_wait',
      wait,
      prices: null,
      routes: { price: 'Homey Energie (15 min)', solar: [] },
    };
    const homey = {
      app: {
        shadowService: { status: () => status },
        solarService: { status: () => ({ planes: [], planesSet: 0 }) },
      },
      settings: { get: () => null },
      drivers: { getDriver: () => ({ getDevices: () => [] }) },
      clock: { getTimezone: () => 'Europe/Amsterdam' },
    };
    const r = (await getEmsShadow({ homey })) as {
      status: { wait: unknown };
      start: { steps: Array<{ id: string; done: boolean }> };
    };
    // Without a recorder: no Insights catch-up to tell.
    expect(r.status.wait).toEqual({ ...wait, backfill: null });
    const steps = Object.fromEntries(r.start.steps.map(x => [x.id, x.done]));
    expect(steps.planes).toBe(false);
    expect(steps.firstplan).toBe(false);
  });
});
