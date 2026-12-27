import { describe, expect, it } from 'vitest';
import { sunWidget, type WidgetInput } from '../widgets/view';
import { SOLAR_MODELS } from './open-meteo';
import { SOLAR_PLANES_KEY } from './planes';
import { SolarService } from './service';

const AMS = 'Europe/Amsterdam';

/** Every day more sun than the day before: 100 W/m² × its number, 10 h. */
function setup() {
  let clock = 0;
  let fails = false;
  let asked = 0;
  const errors: unknown[] = [];
  const service = new SolarService({
    settings: () => ({
      get: (k: string) =>
        k === SOLAR_PLANES_KEY
          ? [{ name: 'Dak', kwp: 2, tilt: 35, compass: 180, kind: 'ac' }]
          : null,
    }),
    storage: () => null,
    location: () => ({ lat: 52, lon: 5 }),
    fetch: async url => {
      asked += 1;
      if (fails) throw new TypeError('fetch failed');
      const q = new URL(url).searchParams;
      const day0 = Date.parse(
        `${new Date(clock).toISOString().slice(0, 10)}T00:00:00Z`
      );
      const n = 24 * Number(q.get('forecast_days'));
      const time = Array.from({ length: n }, (_, i) => day0 / 1000 + i * 3600);
      const hourly: Record<string, unknown> = { time };
      for (const v of q.get('hourly')!.split(',')) {
        const f = (t: number): number => {
          const hour = (t / 3600) % 24;
          const d = new Date((t - 3600) * 1000).getUTCDate();
          return v.startsWith('global')
            ? hour > 6 && hour <= 16
              ? 100 * (d - 19)
              : 0
            : 10;
        };
        if (q.get('models')) {
          for (const m of SOLAR_MODELS) hourly[`${v}_${m}`] = time.map(f);
        } else hourly[v] = time.map(f);
      }
      return { ok: true, status: 200, json: async () => ({ hourly }) };
    },
    timeZone: () => AMS,
    now: () => clock,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    log: () => undefined,
    error: (...a: unknown[]) => errors.push(a),
  });
  const at = (iso: string): { today: unknown; tomorrow: unknown } => {
    clock = Date.parse(iso);
    const p = service.status().planes[0];
    return { today: p?.todayKwh, tomorrow: p?.tomorrowKwh };
  };
  return {
    service,
    errors,
    at,
    asked: () => asked,
    fetchAt: async (iso: string, broken = false) => {
      clock = Date.parse(iso);
      fails = broken;
      await service.runOnce();
    },
  };
}

describe('"today" and "tomorrow" of the sun at midnight (0.6.9)', () => {
  it('move on at 00:00 local, without asking Open-Meteo', async () => {
    const x = setup();
    await x.fetchAt('2026-12-20T22:00:00Z'); // 20-12, 23:00 local
    const evening = x.at('2026-12-20T22:59:59Z');
    // 20-12 = 100 W/m², 21-12 = 200, 22-12 = 300.
    expect(evening.today).toBeGreaterThan(1);
    expect(evening.tomorrow).toBeCloseTo(2 * (evening.today as number), 2);
    const asked = x.asked();
    const plan = x.service.quarters(Date.parse('2026-12-20T23:00:00Z'), 96);
    const midnight = x.at('2026-12-20T23:00:00Z');
    expect(midnight.today).toBe(evening.tomorrow);
    expect(midnight.tomorrow).toBeCloseTo(3 * (evening.today as number), 2);
    // The widget Zon divides what was measured today by this number.
    const widget = sunWidget({
      solar: x.service.status(),
      status: null,
      solarMeasuredKwh: 0,
      nowMs: Date.parse('2026-12-20T23:00:00Z'),
      timeZone: AMS,
    } as unknown as WidgetInput);
    expect(widget.todayKwh).toBeCloseTo(midnight.today as number, 0);
    expect(widget.todayKwh).toBeGreaterThan(evening.today as number);
    expect(x.asked()).toBe(asked);
    expect(x.errors).toEqual([]);
    // The plan had the right day all along, and still has.
    expect(x.service.quarters(Date.parse('2026-12-20T23:00:00Z'), 96)).toEqual(
      plan
    );
  });

  it('also while Open-Meteo is away, until the forecast is a day old', async () => {
    const x = setup();
    await x.fetchAt('2026-12-20T22:00:00Z');
    const evening = x.at('2026-12-20T22:30:00Z');
    await x.fetchAt('2026-12-21T10:00:00Z', true); // 11:00, no answer
    expect(x.at('2026-12-21T10:00:00Z').today).toBe(evening.tomorrow);
    expect(x.service.status().lastError).not.toBeNull();
    expect(x.at('2026-12-21T22:30:00Z')).toEqual({
      today: undefined,
      tomorrow: undefined,
    });
  });

  it('a tomorrow the forecast does not reach is not known, not 0', async () => {
    const x = setup();
    await x.fetchAt('2026-12-20T23:30:00Z'); // 21-12, 00:30 local
    expect(x.at('2026-12-21T12:00:00Z').tomorrow).toBeGreaterThan(1);
    const next = x.at('2026-12-21T23:10:00Z'); // 22-12, 00:10 local
    expect(next.today).toBeGreaterThan(1);
    expect(next.tomorrow).toBeNull();
  });
});
