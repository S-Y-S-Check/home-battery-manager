import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { liveBatteryOf, startDevice, type TestDevice } from '../battery-device';
import jetSingleUnit from '../fixtures/jet-single-unit.json';
import { workModeFromRegisters } from '../../lib/protocol/control';
import { decodeSlot } from '../../lib/protocol/slot';
import { SqliteStorage, type SqliteModule } from '../../lib/db/sqlite-storage';
import { EXEC_CONFIG } from '../../lib/ems/exec';
import { LiveSteer } from '../../lib/ems/live';
import { ShadowService } from '../../lib/ems/shadow';
import type { PlanResult } from '../../lib/ems/planner';
import type { SelfMode } from '../../lib/ems/steer';
import type { DeviceSnapshot } from '../../lib/webapi/devices';

/**
 * 0.4.27: the steering on the real battery device and the simulated battery:
 * what the app thinks (the tile) against what the battery does (its
 * registers), when a write gets lost or its answer does.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

let sim: AeccSimulator;
let device: TestDevice;

beforeEach(async () => {
  sim = await AeccSimulator.start({
    scenario: jetSingleUnit as unknown as Scenario,
  });
  device = await startDevice(sim.port);
});

afterEach(async () => {
  await device.onUninit();
  await sim.stop();
});

const tile = (): string =>
  `${device.tile.get('target_power_mode')}/${device.tile.get('target_power')}`;

/** As Homey has it after the first answer of a battery that was just added. */
const justAdded = (): void => {
  device.tile.set('target_power_mode', null);
  device.tile.set('battery_last_update', '26-12-2026 16:27:03');
};

/** What the battery really does: "device", "self" or "homey/<W>". */
function doing(): string {
  const r = (k: string): string | undefined => sim.registers.get(k);
  const mode = workModeFromRegisters(r('3021'), r('3022'), r('3030'));
  if (mode === 'self_consumption') return 'device';
  if (mode === 'self_consumption_local') return 'self';
  const slot = decodeSlot(r('3003') ?? '');
  const w = slot?.powerW ?? 0;
  return `homey/${slot?.direction === 'discharge' ? -w : w}`;
}

const writes = (): number =>
  sim.requests.filter(
    r => (r.parsed as { Set?: string }).Set === 'Energycontrolparameters'
  ).length;

describe('applyLiveCommand: the tile follows only after the battery confirmed', () => {
  it('confirmed: battery and tile together', async () => {
    const ok = await device.applyLiveCommand({ kind: 'power', watts: 1150 });
    expect(ok.ok).toBe(true);
    expect([doing(), tile()]).toEqual(['homey/1150', 'homey/1150']);
    await device.applyLiveCommand({ kind: 'self', mode: 'self' });
    expect([doing(), tile()]).toEqual(['self', 'self/0']);
    await device.applyLiveCommand({ kind: 'self', mode: 'device' });
    expect([doing(), tile()]).toEqual(['device', 'device/0']);
  });

  it('a lost write: the tile stays where the battery is, and the next one gets through', async () => {
    await device.applyLiveCommand({ kind: 'power', watts: 1150 });
    sim.writes = 'lost';
    // 0.6.7: no words from here: live.ts says it in the language of Homey.
    const lost = await device.applyLiveCommand({
      kind: 'self',
      mode: 'device',
    });
    expect(lost).toEqual({ ok: false, ms: expect.any(Number) });
    expect([doing(), tile()]).toEqual(['homey/1150', 'homey/1150']);
    sim.writes = 'ok';
    await device.applyLiveCommand({ kind: 'self', mode: 'device' });
    expect([doing(), tile()]).toEqual(['device', 'device/0']);
  });

  it('a lost answer or a battery that is away: not confirmed, the tile waits', async () => {
    await device.applyLiveCommand({ kind: 'power', watts: 0 });
    sim.writes = 'unanswered';
    const w = await device.applyLiveCommand({ kind: 'power', watts: 600 });
    expect(w.ok).toBe(false);
    expect([doing(), tile()]).toEqual(['homey/600', 'homey/0']);
    await sim.stop();
    expect(
      (await device.applyLiveCommand({ kind: 'power', watts: 900 })).ok
    ).toBe(false);
    expect(tile()).toBe('homey/0');
    sim = await AeccSimulator.start({
      scenario: jetSingleUnit as unknown as Scenario,
    });
  });
});

describe('the slider, the mode picker and the flow cards, as before', () => {
  it('the mode picker writes the mode, the slider its power under Homey control', async () => {
    await device.ems!({ target_power_mode: 'self' });
    expect(doing()).toBe('self');
    device.tile.set('target_power_mode', 'self'); // Homey, after the listener
    // The slider while the battery regulates itself: nothing to write.
    const n = writes();
    await device.ems!({ target_power: 700 });
    expect(writes()).toBe(n);
    device.tile.set('target_power', 700);
    await device.ems!({ target_power_mode: 'homey' });
    expect(doing()).toBe('homey/700');
    device.tile.set('target_power_mode', 'homey');
    await device.ems!({ target_power: -300 });
    expect(doing()).toBe('homey/-300');
    expect(tile()).toBe('homey/-300');
    await device.ems!({ target_power_mode: 'device' });
    expect(doing()).toBe('device');
  });

  it('says so when the battery does not confirm', async () => {
    sim.writes = 'lost';
    await expect(device.ems!({ target_power_mode: 'self' })).rejects.toThrow(
      'Overschakelen naar zelfconsumptie zonder AI is mislukt.'
    );
    await expect(device.setChargePower(500)).rejects.toThrow(
      'De accu heeft de laadopdracht niet bevestigd.'
    );
  });

  it('the flow cards write, and the tile follows (0.6.9)', async () => {
    await device.setChargePower(500);
    expect([doing(), tile()]).toEqual(['homey/500', 'homey/500']);
    await device.setDischargePower(400);
    expect([doing(), tile()]).toEqual(['homey/-400', 'homey/-400']);
    await device.stopBattery();
    expect([doing(), tile()]).toEqual(['homey/0', 'homey/0']);
  });
});

const Q = 900_000;
const q0 = Date.parse('2026-12-12T14:00:00Z');

function plan(now: number, acts: string[]): PlanResult {
  const from = now - (now % Q);
  let soc = 40;
  return {
    safe: false,
    reason: null,
    start: from,
    n: acts.length,
    rows: acts.map((a, i) => {
      const x = /^G/.test(a) ? Number(a.slice(1)) : 0;
      soc += (x * 0.25 * 0.91) / 72;
      return { t: from + i * Q, a: a as never, x, soc, p: 0.3, rw: 0, dw: 0 };
    }),
    blocks: [],
    plan: null,
    ref: null,
    inp: { soc: 40, socAgeS: 5, houseNow: 400 },
  };
}

describe('Live on the battery device', () => {
  function live(selfMode: SelfMode = 'self', kept?: { due: string }) {
    const said: string[] = [];
    const steer = new LiveSteer({
      battery: () => liveBatteryOf(device),
      ...(kept === undefined
        ? {}
        : {
            due: {
              read: () => kept.due,
              write: (tile: string) => void (kept.due = tile),
            },
          }),
      notify: async t => void said.push(t),
      toShadow: () => undefined,
      log: () => undefined,
      error: () => undefined,
    });
    const run = (nowMs: number, acts: string[]) => {
      const at = doing();
      const sock = at.startsWith('homey/') ? Number(at.slice(6)) + 38 : -400;
      return steer.run({
        nowMs,
        plan: plan(nowMs, acts),
        config: { ...EXEC_CONFIG, liveNotBefore: 0 },
        selfMode,
        soc: 40,
        dataAgeS: 5,
        p1W: 400 + sock,
        socketW: sock,
        pvW: 0,
        otherSwitch: false,
        noOtherEms: false,
      });
    };
    return { steer, said, run };
  }

  it('writes a switch that got lost again at the next run', async () => {
    const { run, said } = live();
    await run(q0 + 90_000, ['HOLD']);
    expect(doing()).toBe('homey/0');
    sim.writes = 'lost';
    const r = await run(q0 + Q + 90_000, ['SELF']);
    expect(r.record).toMatchObject({ ok: 0 });
    expect(doing()).toBe('homey/0');
    sim.writes = 'ok';
    await run(q0 + Q + 390_000, ['SELF']);
    expect([doing(), tile()]).toEqual(['self', 'self/0']);
    expect(said.at(-1)).toMatch(
      /De accu helpt nu het huis \(NOM\)\. Daarvoor bewaarde hij zijn lading\.$/
    );
  });

  // 0.7.2: as Homey has it just after adding the battery, for ever if nobody
  // touches the tile: "the battery is not connected", and Live did nothing.
  it.each([
    ['SELF', 'self', 'self/0'],
    ['HOLD', 'homey/0', 'homey/0'],
    ['G2400', 'homey/2400', 'homey/2400'],
  ])(
    'a tile nobody ever touched: the first order goes out (%s)',
    async (act, does, shows) => {
      justAdded();
      const { run, said } = live();
      const r = await run(q0 + 90_000, [act]);
      expect(r.record).not.toHaveProperty('ok', 0);
      expect([doing(), tile()]).toEqual([does, shows]);
      expect(said.join()).not.toMatch(/niet verbonden/);
    }
  );

  // What it does then is not known: it may hold an order of somebody else. So
  // the first order goes out as well when the plan wants what the user chose
  // for self-consumption, Sunpura AI included.
  it.each([
    ['self', 'self', 'self/0'],
    ['device', 'device', 'device/0'],
  ] as const)(
    'a tile nobody ever touched, self-consumption is "%s": told so all the same',
    async (selfMode, does, shows) => {
      await device.applyLiveCommand({ kind: 'power', watts: 600 });
      justAdded();
      device.tile.set('target_power', 0);
      const { run } = live(selfMode);
      const n = writes();
      await run(q0 + 90_000, ['SELF']);
      expect([doing(), tile(), writes() - n]).toEqual([does, shows, 1]);
      await run(q0 + 390_000, ['SELF']);
      expect(writes() - n).toBe(1);
    }
  );

  it('its first order got no answer, and the app starts again without Live: ended all the same', async () => {
    justAdded();
    const kept = { due: '' };
    sim.writes = 'unanswered';
    await live('self', kept).run(q0 + 90_000, ['G2400']);
    expect([doing(), tile()]).toEqual(['homey/2400', 'null/0']);
    sim.writes = 'ok';
    await live('self', kept).steer.handBack(q0 + 390_000, 'self');
    expect([doing(), tile(), kept.due]).toEqual(['self', 'self/0', '']);
  });

  it('a charge whose answer got lost is stopped when the plan changes', async () => {
    const { run } = live();
    await run(q0 + 90_000, ['SELF']);
    sim.writes = 'unanswered';
    await run(q0 + Q + 90_000, ['G2400']);
    // The battery charges, the tile does not know it.
    expect([doing(), tile()]).toEqual(['homey/2400', 'self/0']);
    sim.writes = 'ok';
    await run(q0 + Q + 390_000, ['SELF']);
    expect(doing()).toBe('self');
  });

  it('hands the battery back once it confirms', async () => {
    const { run, steer, said } = live();
    await run(q0 + 90_000, ['G2400']);
    sim.writes = 'lost';
    await steer.handBack(q0 + 390_000, 'self');
    expect([doing(), steer.isDue()]).toEqual(['homey/2400', true]);
    expect(said.at(-1)).toMatch(
      /lukte niet, .* De app probeert het elke 5 min/
    );
    sim.writes = 'ok';
    await steer.handBack(q0 + 690_000, 'self');
    expect([doing(), steer.isDue()]).toEqual(['self', false]);
  });
});

describe('the group guard on the battery device, with the app on Off', () => {
  const dev = (
    id: string,
    driverId: string,
    caps: Record<string, unknown>
  ): DeviceSnapshot => ({
    id,
    name: id,
    zoneId: null,
    className: null,
    driverId,
    available: true,
    capabilities: Object.fromEntries(
      Object.entries(caps).map(([k, value]) => [
        k,
        {
          id: k,
          type: 'number',
          title: k,
          units: null,
          value,
          getable: true,
          lastUpdated: null,
        },
      ])
    ),
  });

  function guard() {
    const storage = new SqliteStorage(sqlite, null);
    const settings = new Map<string, unknown>([
      ['emsMode', 'off'],
      ['emsNoOther', true],
      ['emsGroup', { shared: true, amps: 16, plugs: ['wm'], intervene: true }],
      [
        'roles',
        {
          current: {
            grid: [{ deviceId: 'p1', capability: 'measure_power' }],
            'battery_meter:bat': [
              { deviceId: 'sock', capability: 'measure_power' },
            ],
          },
          history: [],
        },
      ],
    ]);
    const w = { now: q0, wash: 2286, msgs: [] as string[] };
    const svc = new ShadowService({
      settings: () => ({ get: (k: string) => settings.get(k) }),
      storage: () => storage,
      devices: async () => [
        dev('bat', 'homey:app:nl.syscheck.ems:battery', {
          measure_battery: 40,
        }),
        dev('p1', 'homey:app:x:energy', { measure_power: 400 }),
        dev('sock', 'homey:app:x:socket', { measure_power: 40 }),
        dev('wm', 'homey:app:x:socket', { measure_power: 5 }),
      ],
      dapPrices: async () => null,
      timeZone: () => 'Europe/Amsterdam',
      now: () => w.now,
      setTimeout: () => null,
      clearTimeout: () => undefined,
      log: () => undefined,
      error: () => undefined,
      battery: () => liveBatteryOf(device),
      message: async (_k, t) => void w.msgs.push(t),
    });
    const minutes = async (n: number): Promise<void> => {
      for (let i = 0; i < n; i++) {
        w.now += 60_000;
        const at = doing();
        // Sunpura AI charges with 2 400 W here.
        const sock = at.startsWith('homey/') ? Number(at.slice(6)) + 38 : 2438;
        await svc.groupMinute(k =>
          k.startsWith('wm/')
            ? w.wash
            : k.startsWith('sock/')
              ? sock
              : k.startsWith('p1/')
                ? 4800
                : undefined
        );
      }
    };
    return { svc, w, minutes };
  }

  beforeEach(async () => {
    await device.applyLiveCommand({ kind: 'self', mode: 'device' });
  });

  it('a lost ceiling and a lost give-back are written again', async () => {
    const { svc, w, minutes } = guard();
    await svc.runOnce(); // Off: only the meters
    sim.writes = 'lost';
    await minutes(1);
    expect([doing(), tile()]).toEqual(['device', 'device/0']);
    expect(w.msgs[0]).toMatch(/te laden, maar dat lukte niet/);
    sim.writes = 'ok';
    await minutes(1);
    expect([doing(), tile()]).toEqual(['homey/1150', 'homey/1150']);
    w.wash = 5;
    sim.writes = 'lost';
    await minutes(10);
    expect(doing()).toBe('homey/1150');
    expect(w.msgs.at(-1)).toMatch(/lukte niet\. .*De app probeert het opnieuw/);
    sim.writes = 'ok';
    await minutes(6);
    expect([doing(), tile()]).toEqual(['device', 'device/0']);
  });

  // 0.7.2: nobody knows what a battery does that was just added, so it could
  // not be put back as it was: it would have gone to Sunpura AI.
  it('an empty tile: no order, and why; after a tap it guards', async () => {
    justAdded();
    const { svc, w, minutes } = guard();
    await svc.runOnce();
    const n = writes();
    await minutes(3);
    expect([writes() - n, tile()]).toEqual([0, 'null/0']);
    expect(w.msgs).toHaveLength(1);
    expect(w.msgs[0]).toMatch(
      /De app grijpt niet in: de app weet nog niet wat je accu doet; kies dat één keer op zijn tegel/
    );
    expect(svc.groupStatus()).toMatchObject({ mayAct: false, cap: null });
    await device.ems!({ target_power_mode: 'self' });
    device.tile.set('target_power_mode', 'self'); // Homey, after the listener
    await minutes(3);
    expect(doing()).toBe('homey/1150');
    w.wash = 5;
    await minutes(10);
    expect([doing(), tile()]).toEqual(['self', 'self/0']);
  });

  it('a ceiling whose answer got lost is lifted all the same', async () => {
    const { svc, w, minutes } = guard();
    await svc.runOnce();
    sim.writes = 'unanswered';
    await minutes(2);
    expect([doing(), tile()]).toEqual(['homey/1150', 'device/0']);
    sim.writes = 'ok';
    w.wash = 5;
    await minutes(10);
    expect([doing(), tile()]).toEqual(['device', 'device/0']);
  });
});

describe('the kWh counters and the poll interval (0.6.9)', () => {
  it('follow the setting, also when it changes', async () => {
    const limit = (): number =>
      (device as unknown as { meter: { maxGapMs: number } }).meter.maxGapMs;
    const polled = async (): Promise<void> => {
      await new Promise(resolve => setTimeout(resolve, 300));
    };
    await polled();
    expect(limit()).toBe(60_000);
    const change = async (s: number): Promise<void> => {
      const { raw } = device;
      await (
        device as unknown as {
          onSettings(e: object): Promise<void>;
        }
      ).onSettings({
        oldSettings: raw,
        newSettings: { ...raw, poll_interval: s },
        changedKeys: ['poll_interval'],
      });
    };
    await change(120);
    await polled();
    expect(limit()).toBe(360_000);
  });
});
