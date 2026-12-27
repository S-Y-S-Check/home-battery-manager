import { describe, expect, it } from 'vitest';
import type { DeviceSnapshot } from '../webapi/devices';
import { readRoles, type Roles } from '../roles/roles';
import {
  BACK_SHOWN_MS,
  BATTERY_GRID_LABEL,
  GRID_FAILOVER_META,
  GridFailover,
  HANG_MS,
  type StepResult,
} from './grid-failover';

/**
 * Review: the grid failover after the integrated review.
 *  - an app restart while on the backup because meter 1 hangs never
 *    goes back to meter 1 while it still hangs (no false "werkt weer goed",
 *    no flapping).
 *  - devices: never the Homey name of this app's own battery in a
 *    message or the view (its old default name holds the serial).
 *  - a switch back is shown for a day, not for weeks.
 */

const AMS = 'Europe/Amsterdam';
const OWN = 'homey:app:nl.syscheck.ems:';
const MIN = 60_000;
// Tuesday 22-12-2026 21:00 local.
const T0 = Date.parse('2026-12-22T20:00:00Z');
const P1 = '33333333-3333-4333-8333-333333333333';
const P2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BAT = '11111111-1111-4111-8111-111111111111';
const PV = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SERIAL = 'SECRETSN0042';

function snap(
  id: string,
  name: string,
  driverId: string,
  cap: string,
  v: number | null,
  lastUpdatedMs: number
): DeviceSnapshot {
  return {
    id,
    name,
    zoneId: null,
    className: 'sensor',
    driverId,
    available: true,
    capabilities: {
      [cap]: {
        id: cap,
        type: 'number',
        title: cap,
        units: 'W',
        value: v,
        getable: true,
        lastUpdated: new Date(lastUpdatedMs).toISOString(),
      },
    },
  };
}

const grid = (...refs: Array<[string, string]>): Roles =>
  readRoles({
    current: {
      grid: refs.map(([deviceId, capability]) => ({ deviceId, capability })),
    },
    history: [],
  })!;
const TWO = grid([P1, 'measure_power'], [P2, 'measure_power']);

function memStore() {
  const meta = new Map<string, string>();
  return {
    meta,
    getMeta: (k: string) => meta.get(k) ?? null,
    setMeta: (k: string, v: string) => void meta.set(k, v),
  };
}

/**
 * Meter 1 hangs at 512 W from minute 0 to `hangTo` (its app still reports:
 * Homey's time of the last update keeps moving, the value is stuck); meter
 * 2 moves. Checks every 5 minutes; the app restarts at the given minutes
 * (a new GridFailover with the same meta table).
 */
function hangRun(restarts: number[], hangTo = 180, to = 180) {
  const store = memStore();
  let fo = new GridFailover();
  const texts: string[] = [];
  const used: number[] = [];
  for (let m = 0; m <= to; m += 5) {
    if (restarts.includes(m)) fo = new GridFailover();
    const now = T0 + m * MIN;
    const r: StepResult = fo.step({
      roles: TWO,
      devices: [
        snap(
          P1,
          'P1 meter',
          'homey:app:other:p1',
          'measure_power',
          m < hangTo ? 512 : 400 + (m % 7) * 17,
          now - 3000
        ),
        snap(
          P2,
          'P1-meter',
          `${OWN}p1meter`,
          'measure_power',
          400 + (m % 7) * 13,
          now - 3000
        ),
      ],
      nowMs: now,
      store,
      timeZone: AMS,
    });
    used.push(r.choice.slot + 1);
    for (const t of r.texts) texts.push(`${m} ${t}`);
  }
  return { texts, used, store };
}

describe('a restart while meter 1 hangs', () => {
  it('without a restart: one switch, meter 2 to the end', () => {
    const r = hangRun([]);
    expect(r.texts).toHaveLength(1);
    expect(r.texts[0]).toMatch(
      /^30 De P1 meter \(meter 1\) .* hangen op 512 W/
    );
    expect(r.used.slice(6).every(s => s === 2)).toBe(true);
  });

  it('a restart on the backup: no switch back to the hanging meter, for 3 hours', () => {
    // As built (review): back at minute 65 with a false
    // "werkt weer goed", switch again at 80.
    for (const at of [35, 50, 120, 175]) {
      const r = hangRun([at]);
      expect(r.texts, `restart at ${at}`).toHaveLength(1);
      expect(r.texts.join('\n')).not.toMatch(/weer goed/);
      expect(
        r.used.slice(6).every(s => s === 2),
        `restart at ${at}`
      ).toBe(true);
    }
    // Two restarts close together.
    const twice = hangRun([40, 55]);
    expect(twice.texts).toHaveLength(1);
    expect(twice.used.slice(6).every(s => s === 2)).toBe(true);
  });

  it('a meter that really works again after the restart: back, HANG_MS after the start', () => {
    // Meter 1 hangs to minute 50, the app restarts at 50; meter 1 moves.
    const r = hangRun([50], 50, 120);
    expect(r.texts).toHaveLength(2);
    expect(r.texts[1]).toMatch(
      /^80 De P1 meter \(meter 1\) werkt .* weer goed/
    );
    expect(50 + HANG_MS / MIN).toBe(80);
    expect(r.store.meta.get(GRID_FAILOVER_META)).toBe('');
  });
});

describe('devices: no serial from a battery name', () => {
  const now = T0;
  const devices = (): DeviceSnapshot[] => [
    snap(P1, 'P1 meter', 'homey:app:other:p1', 'measure_power', 300, now),
    snap(
      BAT,
      `Thuisaccu ${SERIAL}`,
      `${OWN}battery`,
      'measure_power.grid',
      305,
      now
    ),
    snap(P2, 'P1-meter', `${OWN}p1meter`, 'measure_power', 301, now),
    snap(PV, `Thuisaccu ${SERIAL} PV`, `${OWN}pv`, 'measure_power', 0, now),
  ];

  it('the battery’s grid reading has a fixed label, another own device no name', () => {
    expect(
      GridFailover.names(
        grid(
          [P1, 'measure_power'],
          [BAT, 'measure_power.grid'],
          [P2, 'measure_power']
        ),
        devices()
      )
    ).toEqual(['P1 meter', BATTERY_GRID_LABEL, 'P1-meter']);
    // The battery's or its PV's other values (not a grid meter): no name.
    expect(
      GridFailover.names(
        grid([BAT, 'measure_power'], [PV, 'measure_power']),
        devices()
      )
    ).toEqual([null, null]);
  });

  it('the switch message and the view never hold the serial', () => {
    const roles = grid([P1, 'measure_power'], [BAT, 'measure_power.grid']);
    const fo = new GridFailover();
    const store = memStore();
    const texts: string[] = [];
    for (let m = 0; m <= 20; m += 5) {
      const t = T0 + m * MIN;
      const list = devices().map(d =>
        d.id === P1 && m >= 5 ? { ...d, available: false } : d
      );
      const r = fo.step({
        roles,
        devices: list.map(d =>
          d.id === BAT
            ? snap(
                BAT,
                d.name,
                `${OWN}battery`,
                'measure_power.grid',
                300 + m,
                t
              )
            : d
        ),
        nowMs: t,
        store,
        timeZone: AMS,
      });
      texts.push(...r.texts);
    }
    expect(texts).toEqual([
      `De P1 meter (meter 1) is sinds 21:05 niet bereikbaar. De app gebruikt nu meter 2 (${BATTERY_GRID_LABEL}).`,
    ]);
    const view = fo.view(roles, store, T0 + 20 * MIN);
    expect(JSON.stringify(view)).not.toContain(SERIAL);
    expect(view.meters.map(m => m.name)).toEqual([
      'P1 meter',
      BATTERY_GRID_LABEL,
    ]);
  });
});

describe('a switch back is shown for a day', () => {
  it('then only the meter in use', () => {
    const store = memStore();
    const fo = new GridFailover();
    // Meter 1 without a value from minute 5 to 15, then healthy: switch at
    // 10 (after the start's 10 minutes), back at 40 (30 min after it).
    let back: number | null = null;
    for (let m = 0; m <= 60; m += 5) {
      const t = T0 + m * MIN;
      const r = fo.step({
        roles: TWO,
        devices: [
          snap(
            P1,
            'P1 meter',
            'homey:app:other:p1',
            'measure_power',
            m >= 5 && m < 15 ? null : 300 + (m % 7) * 11,
            t - 3000
          ),
          snap(
            P2,
            'P1-meter',
            `${OWN}p1meter`,
            'measure_power',
            310 + ((m / 5) % 7) * 7,
            t - 3000
          ),
        ],
        nowMs: t,
        store,
      });
      if (r.events.some(e => e.kind === 'back')) back = t;
    }
    expect(back).toBe(T0 + 40 * MIN);
    const at = (ms: number) => fo.view(TWO, store, back! + ms);
    expect(at(60 * MIN)).toMatchObject({
      active: 0,
      reason: 'back',
      sinceMs: back,
      fromSlot: 1,
    });
    expect(at(BACK_SHOWN_MS - MIN)).toMatchObject({ reason: 'back' });
    // A day later (and three days later): no "weer sinds 21:40" any more.
    for (const later of [BACK_SHOWN_MS, 3 * BACK_SHOWN_MS]) {
      expect(at(later)).toMatchObject({
        active: 0,
        reason: null,
        sinceMs: null,
        fromSlot: null,
        problemSinceMs: null,
      });
    }
  });
});
