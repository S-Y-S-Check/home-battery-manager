import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShadowService } from '../lib/ems/shadow';
import type { SignalDef } from '../lib/db/types';
import { AMS, ID, NOW, world } from './set-world';
import { openSettings, type FakeEl } from './settings/page-runner';

/**
 * 0.7.0: the day of the battery on tab Vandaag with the answer the app
 * itself gives: the real plan service, the real quarter summaries of the
 * database and the real api.ts, so the shape is not only right for data made
 * up in a test.
 */

type Handler = (args: { homey: unknown }) => Promise<unknown>;
let api: Record<string, Handler>;
/** The recorder's class of the same modules as api.ts: it asks for that. */
let Recorder: { prototype: object };
beforeEach(async () => {
  vi.resetModules();
  const file = 'api';
  const m = (await import(`../${file}.ts`)) as { default?: typeof api };
  api = m.default ?? (m as unknown as typeof api);
  Recorder = (await import('../lib/recorder/service.js')).RecorderService;
});
afterEach(() => vi.useRealTimers());

const Q = 900;
/** Midnight of Saturday 05-12-2026 (s), and a quarter past noon. */
const DAY0 = Date.parse('2026-12-04T23:00:00Z') / 1000;
const NOON = NOW + 12 * 3_600_000;

const signal = (capability: string): SignalDef => ({
  key: `${ID.bat}/${capability}`,
  deviceId: ID.bat,
  capability,
  deviceName: 'Thuisaccu',
  title: capability,
  units: null,
  kind: 'gauge',
});

/** The app at noon, after a morning in which `hole` was not recorded. */
async function noon(hole: [number, number] = [0, 0]) {
  const x = world({ mode: 'live', plan: { capKwh: 4.8 } });
  vi.useFakeTimers({ now: NOON, toFake: ['Date'] });
  x.w.now = NOON;
  const ids = {
    soc: x.s.ensureSignal(signal('measure_battery'), DAY0),
    w: x.s.ensureSignal(signal('measure_power'), DAY0),
  };
  // Charged from 02:00 to 04:00, then it stood still.
  const rows = Array.from({ length: 49 }, (_, i) => i)
    .filter(i => i < hole[0] || i >= hole[1])
    .flatMap(i => {
      const soc = i < 8 ? 12 : i < 16 ? 12 + (i - 7) * 3 : 36;
      const w = i >= 8 && i < 16 ? 2200 : 12;
      const row = (signalId: number, v: number) => ({
        signalId,
        ts: DAY0 + i * Q,
        n: 15,
        ...{ mean: v, min: v, max: v, first: v, last: v },
        delta: null,
        rise: null,
      });
      return [row(ids.soc, soc), row(ids.w, w)];
    });
  x.s.writeAggregates('quarter', rows);
  await x.run(0);
  const app = {
    shadowService: x.service as ShadowService,
    solarService: null,
    recorderService: Object.assign(Object.create(Recorder.prototype), {
      storageHandle: () => x.s,
      backfillBrief: () => null,
      recorderBrief: () => null,
    }),
  };
  const homey = {
    app,
    settings: { get: (k: string) => x.settings.get(k) },
    clock: { getTimezone: () => AMS },
    drivers: { getDriver: () => ({ getDevices: () => [{}] }) },
  };
  const r = (await api.getEmsShadow!({ homey })) as {
    today: unknown[];
    status: { plan: { rows: Array<{ t: number; soc: number }> } | null };
  };
  const s = openSettings({ nowMs: NOON, nested: true });
  s.api['GET /ems/shadow'] = () => r;
  s.page.load(s.homey);
  const shape = s.byId('tdShape');
  const svg = shape.all().find(e => e.attrs.class === 'td-svg')!;
  return { r, s, shape, svg };
}
const plain = (x: string): string =>
  x.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');
const kinds = (svg: FakeEl): string[] =>
  svg
    .all()
    .map(e => e.attrs.class ?? '')
    .filter(c => /^td-(f |gap)/.test(c));

describe('the day of the battery with the answer of the app itself', () => {
  it('measured until now, the plan after it, a price at every quarter', async () => {
    const { r, s, shape, svg } = await noon();
    expect(r.today.length).toBeGreaterThan(45);
    expect(r.status.plan!.rows.length).toBeGreaterThan(40);
    // One break at now; no gap in the day.
    const list = kinds(svg);
    expect(list.slice(0, 3)).toEqual([
      'td-f td-keep td-past',
      'td-f td-in td-past',
      'td-f td-keep td-past',
    ]);
    expect(list.filter(c => c.includes('td-past'))).toHaveLength(3);
    expect(list.length).toBeGreaterThan(3);
    expect(list).not.toContain('td-gap');
    const story = plain(s.byId('tdStory').textContent);
    expect(story).toContain('02:00–04:00 laadde, naar 36 %');
    expect(story).toMatch(/12:15–\d\d:\d\d (levert|wacht|laadt|staat|is) /);
    // Here the prices come from a price device: only those from now on.
    expect(story).toContain(
      'Voor zover de prijzen bekend zijn, zijn ze gelijk: € 0,450 per kWh.'
    );
    // The plan as it is drawn ends where the plan of the app ends today.
    const last = r.status.plan!.rows.filter(
      x => (x.t < 1e11 ? x.t : x.t / 1000) < DAY0 + 96 * Q
    );
    for (const f of svg.listeners.keydown!)
      f({ key: 'End', preventDefault: () => undefined } as never);
    expect(plain(shape.querySelector('.td-say')!.textContent)).toContain(
      `${Math.round(last.at(-1)!.soc)} %`
    );
  });

  it('an hour that was not recorded is a gap, not the plan', async () => {
    const { s, svg } = await noon([28, 36]);
    expect(kinds(svg).filter(c => c === 'td-gap')).toHaveLength(1);
    expect(plain(s.byId('tdStory').textContent)).toContain(
      '07:00–09:00 geen meting'
    );
  });
});
