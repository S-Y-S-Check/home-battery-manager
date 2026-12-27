import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import type { DeviceSnapshot } from '../webapi/devices';
import { awayDo, EMPTY_AWAY } from './away';
import { AWAY_STATE_META, type AwayChange } from './away-run';
import { RUN_KEY, SHADOW_SOURCE, ShadowService } from './shadow';

/**
 * 0.5.6: Not at home through the whole plan run. Without the
 * setting the run is what it was; with a period the plan gets the away
 * load, the learner leaves the away quarters out, the page gets
 * `status.away`, and the flow trigger fires once.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const OWN = 'homey:app:nl.syscheck.ems:';
const PBTH = 'homey:app:com.gruijter.powerhour:';
const ID = {
  bat: '11111111-1111-4111-8111-111111111111',
  p1: '33333333-3333-4333-8333-333333333333',
  sock: '44444444-4444-4444-8444-444444444444',
  price: '66666666-6666-4666-8666-666666666666',
};
// Monday 21-12-2026 17:40 local.
const NOW = Date.parse('2026-12-21T16:40:30Z');
const T0 = NOW - (NOW % 900_000);
/** Local midnight of 12-12 (Sat), 13-12 (Sun), 19-12 (Sat), 20-12 (Sun). */
const DAYS = ['12', '13', '19', '20'].map(
  d => Date.parse(`2026-12-${d}T00:00:00+01:00`) / 1000
);

function dev(
  id: string,
  name: string,
  driverId: string,
  caps: Record<string, { value: unknown; lastUpdated?: string }>
): DeviceSnapshot {
  return {
    id,
    name,
    zoneId: null,
    className: null,
    driverId,
    available: true,
    capabilities: Object.fromEntries(
      Object.entries(caps).map(([k, v]) => [
        k,
        {
          id: k,
          type: 'number',
          title: k,
          units: null,
          value: v.value,
          getable: true,
          lastUpdated: v.lastUpdated ?? null,
        },
      ])
    ),
  };
}

const devices = (now: number, p1W: number): DeviceSnapshot[] => [
  dev(ID.bat, 'Thuisaccu', `${OWN}battery`, {
    measure_battery: { value: 60 },
    battery_last_update: {
      value: 'x',
      lastUpdated: new Date(now - 12_000).toISOString(),
    },
    battery_min_soc: { value: 10 },
    measure_power: { value: 0 },
  }),
  dev(ID.p1, 'P1-meter', 'homey:app:x:p1', {
    measure_power: { value: p1W },
  }),
  dev(ID.sock, 'Stekker accu', 'homey:app:x:socket', {
    measure_power: { value: 0 },
  }),
  dev(ID.price, 'Stroomprijs', `${PBTH}dap15`, {
    meter_price_h0: { value: 0.3 },
  }),
];

const ROLES = {
  current: {
    grid: [{ deviceId: ID.p1, capability: 'measure_power' }],
    [`battery_meter:${ID.bat}`]: [
      { deviceId: ID.sock, capability: 'measure_power' },
    ],
    price: [{ deviceId: ID.price, capability: 'meter_price_h0' }],
  },
  history: [],
};

const signal = (key: string): SignalDef => {
  const [deviceId = '', capability = ''] = key.split('/');
  return {
    key,
    deviceId,
    capability,
    deviceName: deviceId,
    title: capability,
    units: 'W',
    kind: 'gauge',
  };
};
const agg = (signalId: number, ts: number, mean: number): Aggregate => ({
  signalId,
  ts,
  n: 15,
  mean,
  min: mean,
  max: mean,
  first: mean,
  last: mean,
  delta: null,
  rise: null,
});

/**
 * Three weekend days at home (600 W) and Saturday 19-12 nearly empty
 * (150 W). A flat price, so the plan only covers the house.
 */
function world(set: Record<string, unknown> = {}) {
  const s = new SqliteStorage(sqlite, null);
  const p1 = s.ensureSignal(signal(`${ID.p1}/measure_power`), DAYS[0]!);
  const sock = s.ensureSignal(signal(`${ID.sock}/measure_power`), DAYS[0]!);
  const rows: Aggregate[] = [];
  for (const [i, day] of DAYS.entries()) {
    for (let k = 0; k < 96; k++) {
      rows.push(
        agg(p1, day + k * 900, i === 2 ? 150 : 600),
        agg(sock, day + k * 900, 0)
      );
    }
  }
  s.writeAggregates('quarter', rows);
  const settings = new Map<string, unknown>([
    ['roles', ROLES],
    ['emsNoOther', true],
    ...Object.entries(set),
  ]);
  const clock = { now: NOW, p1W: 500 };
  const changes: AwayChange[] = [];
  const messages: Array<[string, string]> = [];
  const service = (lang = 'nl') =>
    new ShadowService({
      settings: () => ({ get: (k: string) => settings.get(k) }),
      storage: () => s,
      devices: async () => devices(clock.now, clock.p1W),
      dapPrices: async () => ({
        prices: [
          {
            deviceName: 'Stroomprijs',
            driverType: 'dap15',
            priceInterval: 15,
            slots: Array.from({ length: 120 }, (_, i) => ({
              time: new Date(
                clock.now - (clock.now % 900_000) + i * 900_000
              ).toISOString(),
              importPrice: 0.3,
              isForecast: false,
            })),
          },
        ],
      }),
      awayChanged: c => changes.push(c),
      message: async (kind, text) => void messages.push([kind, text]),
      language: () => lang,
      timeZone: () => AMS,
      now: () => clock.now,
      setTimeout: () => null,
      clearTimeout: () => undefined,
      log: () => undefined,
      error: () => undefined,
    });
  return { s, settings, clock, changes, messages, service };
}

const lastRun = (s: SqliteStorage): string | null =>
  s
    .readContextFor([SHADOW_SOURCE], 0, Math.floor(NOW / 1000) + 9e6, RUN_KEY)
    .at(-1)?.value ?? null;
const on = (untilMs: number | null, extra: object = {}) => ({
  emsAway: {
    ...awayDo(
      EMPTY_AWAY,
      { do: 'on', ...(untilMs ? { untilMs } : {}) },
      NOW,
      AMS
    ).settings,
    ...extra,
  },
});

describe('Not at home in the plan run', () => {
  it('without the setting, or with an empty one, the run is the same', async () => {
    const plain = world();
    const plainSvc = plain.service();
    const base = await plainSvc.runOnce();
    expect(plainSvc.status().lastError).toBeNull();
    expect(base).not.toBeNull();
    const record = lastRun(plain.s);
    expect(record).not.toBeNull();
    for (const emsAway of [
      {},
      { periods: [] },
      'x',
      { keepOn: ['a'], manualW: 2000, home: ['2026-12-19'] },
    ]) {
      const w = world({ emsAway });
      const svc = w.service();
      const plan = await svc.runOnce();
      expect(svc.status().lastError).toBeNull();
      expect(plan).toEqual(base);
      expect(lastRun(w.s)).toBe(record);
      expect(svc.status().away).toBeNull();
      expect(svc.status().profile).toEqual(plainSvc.status().profile);
      expect(svc.status().reasons).toEqual(plainSvc.status().reasons);
      expect(svc.status().appliances).toEqual(plainSvc.status().appliances);
      expect(w.s.getMeta(AWAY_STATE_META)).toBeNull();
      expect([w.changes, w.messages.filter(m => m[0] === 'away')]).toEqual([
        [],
        [],
      ]);
    }
  });

  it('on until 20:00: the plan uses the away load in those quarters', async () => {
    const plain = world();
    const base = (await plain.service().runOnce())!;
    const until = Date.parse('2026-12-21T19:00:00Z');
    // 3 000 W while away: the house takes far more than the profile.
    const w = world(on(until, { manualW: 3000 }));
    const svc = w.service();
    const plan = (await svc.runOnce())!;
    expect(svc.status().lastError).toBeNull();
    expect(svc.status().away).toEqual({
      on: true,
      spans: [[T0, until]],
      hourW: Array(24).fill(3000),
      meanW: 3000,
      kwhDay: 72,
      source: 'manual',
      text: 'Niet thuis tot ma 21-12 20:00',
    });
    const k = (until - T0) / 900_000;
    expect(k).toBe(10);
    const used = (p: typeof plan): number =>
      p.plan!.importKwh + ((base.rows[0]!.soc - p.plan!.socEndPct) / 100) * 7.2;
    // About 10 quarters × (3 000 − 600) W more, less the load of now that
    // is mixed into the first hour.
    expect(used(plan) - used(base)).toBeGreaterThan(4);
    expect(used(plan) - used(base)).toBeLessThan(6.5);
    // An empty house (0 W) the other way round.
    const none = world(on(until, { manualW: 0 }));
    const less = (await none.service().runOnce())!;
    expect(used(base) - used(less)).toBeGreaterThan(0.8);
    expect(used(base) - used(less)).toBeLessThan(1.6);
  });

  it('the first run uses the profile for the always-on use, then the measured one', async () => {
    const w = world(on(null));
    const svc = w.service();
    await svc.runOnce();
    const first = svc.status().away!;
    expect(first).toMatchObject({ on: true, source: 'estimate' });
    expect(first.spans).toEqual([[T0, null]]);
    expect(first.text).toBe('Niet thuis (tot je het uitzet)');
    // The lowest tenth of the profile (flat here: 3 days of 600 W, one of 150).
    expect(first.meanW).toBe(svc.status().profile!.weekend![0]);
    expect(first.meanW).toBeGreaterThan(400);
    w.clock.now += 5 * 60_000;
    await svc.runOnce();
    // Sluipverbruik of the last nights (150 W on the quiet Saturday).
    expect(svc.status().away!.meanW).toBe(svc.status().usage!.baseW);
  });

  it('a day marked “was away” does not train the profile at the next run', async () => {
    const w = world();
    const svc = w.service();
    await svc.runOnce();
    const before = svc.status().profile!.weekend!;
    // 3 × 600 W and 1 × 150 W, the newest weighing most.
    expect(before[12]!).toBeLessThan(560);
    w.settings.set(
      'emsAway',
      awayDo(
        EMPTY_AWAY,
        { do: 'day', date: '2026-12-19', away: true },
        NOW,
        AMS
      ).settings
    );
    w.clock.now += 5 * 60_000;
    await svc.runOnce();
    expect(svc.status().lastError).toBeNull();
    expect(svc.status().profile!.weekend).toEqual(Array(24).fill(600));
    // Nothing is away in the plan, so no line and no trigger.
    expect(svc.status().away).toBeNull();
    expect(w.changes).toEqual([]);
    // And "was home" brings the day back.
    w.settings.set(
      'emsAway',
      awayDo(
        w.settings.get('emsAway') as typeof EMPTY_AWAY,
        { do: 'day', date: '2026-12-19', away: false },
        NOW,
        AMS
      ).settings
    );
    w.clock.now += 5 * 60_000;
    await svc.runOnce();
    expect(svc.status().profile!.weekend).toEqual(before);
  });

  it('a day marked while the EMS is off is still learned again when it plans', async () => {
    const w = world();
    const svc = w.service();
    await svc.runOnce();
    expect(svc.status().profile!.weekend![12]!).toBeLessThan(560);
    // Off: the run stops before the learner; the mark comes in that run.
    w.settings.set('emsMode', 'off');
    w.settings.set(
      'emsAway',
      awayDo(
        EMPTY_AWAY,
        { do: 'day', date: '2026-12-19', away: true },
        NOW,
        AMS
      ).settings
    );
    w.clock.now += 5 * 60_000;
    expect(await svc.runOnce()).toBeNull();
    // On again five minutes later, long before the hourly round.
    w.settings.set('emsMode', 'shadow');
    w.clock.now += 5 * 60_000;
    await svc.runOnce();
    expect(svc.status().lastError).toBeNull();
    expect(svc.status().profile!.weekend).toEqual(Array(24).fill(600));
  });

  it('the trigger fires once; not again after a restart; also with the EMS off', async () => {
    const w = world(on(Date.parse('2026-12-23T19:00:00Z')));
    let svc = w.service('en');
    await svc.runOnce();
    expect(w.changes).toHaveLength(1);
    expect(w.changes[0]).toMatchObject({ on: true, until: 'Wed 23-12 20:00' });
    // Not by the page: a message of kind 'away'.
    expect(w.messages.filter(m => m[0] === 'away')).toEqual([
      ['away', w.changes[0]!.text],
    ]);
    w.clock.now += 5 * 60_000;
    await svc.runOnce();
    svc = w.service();
    w.clock.now += 5 * 60_000;
    await svc.runOnce();
    expect(w.changes).toHaveLength(1);
    // The page switches off while the EMS is off: the trigger, no message.
    w.settings.set('emsMode', 'off');
    w.clock.now += 5 * 60_000;
    svc.awayChanged('page');
    w.settings.set(
      'emsAway',
      awayDo(
        w.settings.get('emsAway') as typeof EMPTY_AWAY,
        { do: 'off' },
        w.clock.now,
        AMS
      ).settings
    );
    await svc.runOnce();
    expect(w.changes).toHaveLength(2);
    expect(w.changes[1]).toMatchObject({ on: false, hours: 0.3 });
    expect(w.messages.filter(m => m[0] === 'away')).toHaveLength(1);
  });

  it('GET /away: ready after a run, and it follows the setting at once', async () => {
    const w = world();
    const svc = w.service();
    expect(svc.awayStatus()).toMatchObject({ ready: false, on: false });
    await svc.runOnce();
    expect(svc.awayStatus()).toMatchObject({
      ready: true,
      on: false,
      period: null,
      zone: AMS,
      nowLocal: { date: '2026-12-21', time: '17:40' },
    });
    w.settings.set('emsAway', on(null).emsAway);
    const d = svc.awayStatus();
    expect(d).toMatchObject({
      on: true,
      period: { fromText: 'ma 21-12 17:30', untilText: null, until: null },
    });
    expect(d.load!.meanW).toBeGreaterThan(0);
  });

  it('"someone seems home" after an hour, through the run', async () => {
    const before = awayDo(EMPTY_AWAY, { do: 'on' }, NOW - 3 * 3_600_000, AMS);
    const w = world({ emsAway: before.settings });
    const svc = w.service();
    w.clock.p1W = 2500;
    for (let m = 0; m <= 65; m += 5) {
      w.clock.now = NOW + m * 60_000;
      await svc.runOnce();
      expect(svc.status().lastError).toBeNull();
    }
    const away = w.messages.filter(m => m[0] === 'away').map(m => m[1]);
    // The first is "it is on" (no page said so), then the one hint.
    expect(away).toHaveLength(2);
    expect(away[1]).toContain('Ben je weer thuis?');
    expect(away[1]).toContain('± 2.500 W');
    // Still on: the app switched nothing.
    expect(svc.status().away).toMatchObject({ on: true });
  });
});
