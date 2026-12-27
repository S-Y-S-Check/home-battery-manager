import { describe, expect, it } from 'vitest';
import {
  BATTERIES_KEY,
  checkBatteries,
  type BatteryHandle,
} from './battery-set-read';
import { EXEC_SOURCE } from './exec-paper';
import { LEARN_B_CONFIG, learnProfile, quarterHouseW } from './learner';
import type { Aggregate } from '../db/types';
import { SHADOW_SOURCE } from './shadow';
import {
  AMS,
  ID,
  NOW,
  MIN,
  world,
  USE_A,
  USE_BOTH,
  USE_B,
  MASTER,
} from '../../test/set-world';

/**
 * 0.5.6 inside the plan run:
 *  - one separate battery in use: status and stored records are the same
 *    with and without the new setting and the new list of devices;
 *  - a second battery that is paired but not in use changes nothing;
 *  - two in use, or a Master with Slaves: the plan counts them together,
 *    the paper shows per battery what it would do, Live is refused and
 *    nothing is written to any battery;
 *  - with two paired the steering writes to the battery the plan reads,
 *    also when Homey's list and the app's list are in opposite order.
 */

const json = (x: unknown): unknown => JSON.parse(JSON.stringify(x));

describe('one separate battery: nothing changes', () => {
  it.each(['shadow', 'live'] as const)(
    '%s: status and stored records equal, with and without the setting and the device list',
    async mode => {
      const worlds = [
        world({ mode, list: false }), // as the app of 0.5.5 called it
        world({ mode }),
        world({ mode, saved: USE_A }),
        world({ mode, saved: USE_A, list: false }),
      ];
      for (const x of worlds) {
        for (let i = 0; i < 4; i++) await x.run();
      }
      const [first, ...rest] = worlds;
      const status = json(first!.service.status());
      const records = first!.stored();
      expect(records.filter(r => r[1] === SHADOW_SOURCE)).toHaveLength(4);
      expect(records.filter(r => r[1] === EXEC_SOURCE)).toHaveLength(4);
      expect(status).not.toHaveProperty('batteries');
      if (mode === 'live') expect(first!.w.a.writes.length).toBeGreaterThan(0);
      for (const x of rest) {
        expect(json(x.service.status())).toEqual(status);
        expect(x.stored()).toEqual(records);
        expect(x.w.a.writes).toEqual(first!.w.a.writes);
        expect(x.said).toEqual(first!.said);
        expect(json(await x.service.nowReading())).toEqual(
          json(await first!.service.nowReading())
        );
      }
    }
  );
});

describe('a second battery that is paired but not in use', () => {
  it('plan and records as with one battery; the page gets both', async () => {
    const one = world();
    const two = world({ second: true });
    for (const x of [one, two]) {
      for (let i = 0; i < 3; i++) await x.run();
    }
    expect(two.stored()).toEqual(one.stored());
    expect(two.service.status().plan).toEqual(one.service.status().plan);
    expect(two.service.status().sources?.batteryId).toBe(ID.bat);
    const view = two.service.status().batteries!;
    expect(view).toMatchObject({
      set: false,
      paired: 2,
      inUse: 1,
      totals: { capKwh: 7.2, socPct: 36 },
      live: { ok: true, why: null },
    });
    expect(view.list.map(b => [b.name, b.use, b.paper])).toEqual([
      ['Thuisaccu', true, null],
      ['Tweede accu', false, null],
    ]);
    // "Nu" stays the one battery.
    expect(await two.service.nowReading()).toEqual(
      await one.service.nowReading()
    );
  });

  it('Live writes to the battery in use only, whatever the command of the lists', async () => {
    for (const o of [
      { saved: USE_A },
      { saved: USE_A, bFirst: true },
      { saved: USE_A, listReversed: true },
      { saved: USE_B },
      { saved: USE_B, bFirst: true },
      { saved: USE_B, listReversed: true },
      // Never saved: the first of Homey's list, as 0.5.5 planned.
      { listReversed: true },
      { bFirst: true },
    ]) {
      const x = world({ mode: 'live', second: true, ...o });
      for (let i = 0; i < 4; i++) await x.run();
      const usesB =
        o.saved === USE_B || (o.bFirst === true && o.saved === undefined);
      const used = usesB ? x.w.b! : x.w.a;
      const other = usesB ? x.w.a : x.w.b!;
      expect(x.service.status().steer?.live.active).toBe(true);
      expect(used.writes.length).toBeGreaterThan(0);
      expect(other.writes).toEqual([]);
      expect(x.service.status().sources?.batteryId).toBe(
        usesB ? ID.bat2 : ID.bat
      );
    }
  });

  it('two that cannot be told apart: Live is refused, nothing is written', async () => {
    const x = world({ mode: 'live', second: true, blind: true });
    for (let i = 0; i < 3; i++) await x.run();
    expect(x.settings.get('emsMode')).toBe('shadow');
    expect(x.w.a.writes).toEqual([]);
    expect(x.w.b!.writes).toEqual([]);
    expect(x.service.status().batteries?.live).toEqual({
      ok: false,
      why: 'match',
    });
    expect(x.service.status().steer?.live.interlock.reasons.join(' ')).toMatch(
      /niet uit elkaar houden/
    );
    const stops = x.said.filter(([, t]) =>
      /^Live (is gestopt|kan nu niet aan): /.test(t)
    );
    expect(stops).toHaveLength(1);
    expect(stops[0]![1]).toMatch(/niet uit elkaar houden/);
  });
});

describe('two batteries in use: a set', () => {
  it('the plan counts them together and the paper shows each', async () => {
    const x = world({ second: true, saved: USE_BOTH });
    await x.run();
    const st = x.service.status();
    expect(st.lastError).toBeNull();
    // 7.2 kWh at 36 % and 7.2 kWh at 76 %.
    expect(st.plan?.inp.soc).toBe(56);
    expect(st.last?.soc).toBe(56);
    const view = st.batteries!;
    expect(view).toMatchObject({
      set: true,
      paired: 2,
      inUse: 2,
      devices: 2,
      totals: {
        capKwh: 14.4,
        socPct: 56,
        chargeW: 4800,
        dischargeW: 1600,
        selfDischargeW: 800,
        acW: 74,
      },
      sure: true,
      live: { ok: false, why: 'many' },
    });
    expect(view.notes).toEqual(['eval_not_yet', 'self_one']);
    // Per battery what it would do; never two on self-consumption.
    const papers = view.list.map(b => b.paper);
    expect(papers.every(p => p !== null)).toBe(true);
    expect(papers.filter(p => p!.kind === 'self').length).toBeLessThanOrEqual(
      1
    );
    const state = st.paper!.state;
    if (state.mode === 'homey') {
      const sum = papers.reduce((t, p) => t + p!.watts, 0);
      expect(sum + view.restW * Math.sign(state.sp)).toBe(state.sp);
    } else {
      expect(papers.map(p => p!.kind).sort()).toEqual(['power', 'self']);
      expect(view.leadId).not.toBeNull();
    }
    // The sockets of both are in the house load of the paper execution.
    expect(st.meters?.socketW).toBe(74);
  });

  it('charging on paper is split by room: more to the emptier battery', async () => {
    const x = world({ second: true, saved: USE_BOTH });
    x.w.a.soc = 20;
    x.w.b!.soc = 60;
    let seen = false;
    for (let i = 0; i < 6; i++) {
      await x.run();
      const st = x.service.status();
      const state = st.paper!.state;
      if (state.mode !== 'homey' || state.sp < 400) continue;
      seen = true;
      const [a, b] = st.batteries!.list.map(v => v.paper!.watts);
      expect(a! + b! + st.batteries!.restW).toBe(state.sp);
      expect(a!).toBeGreaterThan(b!);
      expect(a!).toBeLessThanOrEqual(2400);
    }
    expect(seen).toBe(true);
  });

  it('“Nu” shows the set as one battery, and each member', async () => {
    const x = world({ second: true, saved: USE_BOTH });
    await x.run();
    const now = (await x.service.nowReading())!;
    expect(now.socPct).toBe(56);
    expect(now.socketW).toBe(74);
    expect(now.batteries).toEqual([
      { id: ID.bat, name: 'Thuisaccu', socPct: 36, w: 0 },
      { id: ID.bat2, name: 'Tweede accu', socPct: 76, w: 0 },
    ]);
    // House = grid − both sockets.
    expect(now.houseW).toBe(260 - 74);
  });

  it('Live is refused with the reason, and nothing is written all evening', async () => {
    const x = world({ mode: 'live', second: true, saved: USE_BOTH });
    for (let i = 0; i < 36; i++) await x.run();
    expect(x.settings.get('emsMode')).toBe('shadow');
    expect(x.w.a.writes).toEqual([]);
    expect(x.w.b!.writes).toEqual([]);
    const st = x.service.status();
    expect(st.steer?.live.active).toBe(false);
    expect(st.steer?.live.interlock.ok).toBe(false);
    expect(st.steer?.live.interlock.reasons).toEqual([
      'er is meer dan één accu in gebruik; de app laat wel zien wat hij zou doen, maar kan nog maar één accu sturen',
    ]);
    const stops = x.said.filter(([, t]) =>
      /^Live (is gestopt|kan nu niet aan): /.test(t)
    );
    expect(stops).toHaveLength(1);
    expect(stops[0]![0]).toBe('problem');
    // Choosing Live again is refused again, still without a write.
    x.settings.set('emsMode', 'live');
    await x.run();
    expect(x.settings.get('emsMode')).toBe('shadow');
    expect(x.w.a.writes).toEqual([]);
    expect(x.w.b!.writes).toEqual([]);
  });

  it('a second battery taken into use while Live runs: Live stops and hands back', async () => {
    const x = world({ mode: 'live', second: true, saved: USE_A });
    for (let i = 0; i < 3; i++) await x.run();
    expect(x.service.status().steer?.live.active).toBe(true);
    // Live has the first battery on Homey control.
    expect(x.w.a.mode).toBe('homey');
    const before = x.w.a.writes.length;
    x.settings.set(BATTERIES_KEY, USE_BOTH);
    await x.run();
    expect(x.service.status().steer?.live.active).toBe(false);
    expect(x.settings.get('emsMode')).toBe('shadow');
    // One write: the first battery back to self-consumption.
    expect(x.w.a.writes.slice(before)).toEqual([
      { kind: 'self', mode: 'self' },
    ]);
    expect(x.w.b!.writes).toEqual([]);
    const stop = x.said.filter(([, t]) =>
      /^Live (is gestopt|kan nu niet aan): /.test(t)
    );
    expect(stop).toHaveLength(1);
    expect(stop[0]![1]).toMatch(/meer dan één accu in gebruik/);
    // No write follows.
    for (let i = 0; i < 24; i++) await x.run();
    expect(x.w.a.writes).toHaveLength(before + 1);
    expect(x.w.b!.writes).toEqual([]);
  });

  it('the battery in use swapped while Live runs: Live hands back the one it steered', async () => {
    const x = world({ mode: 'live', second: true, saved: USE_A });
    for (let i = 0; i < 3; i++) await x.run();
    expect(x.w.a.mode).toBe('homey');
    const before = x.w.a.writes.length;
    // (The page refuses this in Live; a setting written some other way.)
    x.settings.set(BATTERIES_KEY, USE_B);
    for (let i = 0; i < 6; i++) await x.run();
    expect(x.settings.get('emsMode')).toBe('shadow');
    expect(x.w.a.writes.slice(before)).toEqual([
      { kind: 'self', mode: 'self' },
    ]);
    expect(x.w.b!.writes).toEqual([]);
    expect(
      x.said.filter(([, t]) => /^Live (is gestopt|kan nu niet aan): /.test(t))
    ).toHaveLength(1);
  });
});

describe('a Master with 2 Slaves', () => {
  it('3 times the capacity and the power on paper; Live refused with its own sentence', async () => {
    const x = world({ mode: 'live', saved: MASTER });
    for (let i = 0; i < 3; i++) await x.run();
    const st = x.service.status();
    expect(st.lastError).toBeNull();
    expect(st.batteries).toMatchObject({
      set: true,
      paired: 1,
      inUse: 1,
      devices: 3,
      totals: {
        capKwh: 21.6,
        chargeW: 7200,
        dischargeW: 2400,
        selfChargeW: 7200,
        socPct: 36,
      },
      live: { ok: false, why: 'stack' },
      notes: ['eval_not_yet'],
    });
    expect(st.batteries!.list[0]).toMatchObject({ stack: 3, capKwh: 21.6 });
    expect(x.settings.get('emsMode')).toBe('shadow');
    expect(x.w.a.writes).toEqual([]);
    const stops = x.said.filter(([, t]) =>
      /^Live (is gestopt|kan nu niet aan): /.test(t)
    );
    expect(stops).toHaveLength(1);
    expect(stops[0]![1]).toMatch(/Master met Slaves/);
    // One battery: the readings are its own, not weighted or rounded.
    expect(st.plan?.inp.soc).toBe(36);
  });

  it('the plan charges faster and further than with one device', async () => {
    const one = world();
    const master = world({ saved: MASTER });
    await one.run();
    await master.run();
    const most = (x: typeof one): number =>
      Math.max(
        ...x.service.status().plan!.rows.map(r => (r.w === undefined ? 0 : r.w))
      );
    const end = (x: typeof one): number =>
      Math.max(...x.service.status().plan!.rows.map(r => r.x));
    expect(end(master)).toBeGreaterThanOrEqual(end(one));
    expect(most(master)).toBeGreaterThanOrEqual(most(one));
    expect(master.service.status().plan).not.toEqual(one.service.status().plan);
  });
});

describe('the circuit guard with a set', () => {
  const GROUP = { shared: true, amps: 16, plugs: ['wm'], intervene: true };
  const over: Record<string, number> = {
    [`${ID.sock}/measure_power`]: 2451,
    [`${ID.p1}/measure_power`]: 4780,
    'wm/measure_power': 2286,
  };
  const current = (k: string): number | undefined => over[k];

  it('one battery: it lowers the charging (the test bites)', async () => {
    const x = world({ group: GROUP });
    await x.run();
    for (let m = 0; m <= 4; m++) {
      x.w.now = NOW + 5 * MIN + m * MIN;
      await x.service.groupMinute(current);
    }
    expect(x.w.a.writes.length).toBeGreaterThan(0);
    expect(x.w.a.writes[0]).toEqual({ kind: 'power', watts: 1150 });
  });

  it.each([
    ['two in use', { second: true, saved: USE_BOTH }],
    ['a Master with Slaves', { saved: MASTER }],
  ] as const)('%s: a message, no write', async (_name, o) => {
    const x = world({ group: GROUP, ...o });
    await x.run();
    for (let m = 0; m <= 6; m++) {
      x.w.now = NOW + 5 * MIN + m * MIN;
      await x.service.groupMinute(current);
    }
    expect(x.w.a.writes).toEqual([]);
    expect(x.w.b?.writes ?? []).toEqual([]);
    const msgs = x.said.filter(([kind]) => kind === 'group');
    expect(msgs).toHaveLength(1);
    expect(msgs[0]![1]).toMatch(/trekt 20,6 A/);
    expect(x.service.groupStatus()).toMatchObject({ mayAct: false });
    expect(x.service.groupStatus()?.whyNot).toMatch(/accu/);
  });
});

describe('batteriesInfo (for the page)', () => {
  it('reads the batteries now and changes nothing in the service', async () => {
    const x = world({ second: true });
    await x.run();
    const before = json(x.service.status());
    x.settings.set(BATTERIES_KEY, USE_BOTH);
    const info = (await x.service.batteriesInfo())!;
    expect(info.set?.totals.capKwh).toBe(14.4);
    expect(info.block).toBe('many');
    expect(json(x.service.status())).toEqual(before);
  });
});

describe('the consumption profile with a set', () => {
  const keys = {
    gridPower: `${ID.p1}/measure_power`,
    consumed: null,
    returned: null,
    pvAc: [`${ID.pv}/measure_power`],
    batteryAc: [`${ID.sock}/measure_power`],
  };
  const learn = (x: ReturnType<typeof world>, extra?: string[]) =>
    learnProfile(
      x.s,
      { ...keys, ...(extra ? { batteryAcExtra: extra } : {}) },
      Math.floor(NOW / 1000),
      { ...LEARN_B_CONFIG, timeZone: AMS }
    );
  const SOCK2 = `${ID.sock2}/measure_power`;

  it('a second battery without history costs no day, and the plan goes on', async () => {
    const x = world({ second: true, saved: USE_BOTH, noHistory2: true });
    expect(learn(x, [SOCK2])).toEqual(learn(x));
    await x.run();
    expect(x.service.status().lastError).toBeNull();
    expect(x.service.status().plan?.rows.length).toBeGreaterThan(0);
  });

  it('where the second battery was recorded, its charging is no house load', () => {
    const x = world({ second: true, history2W: 137 });
    const one = learn(x);
    const two = learn(x, [SOCK2]);
    expect(two.used).toEqual(one.used);
    const day = one.profile.werkdag.some(v => v !== null)
      ? 'werkdag'
      : 'weekend';
    const at = one.profile[day].findIndex(v => v !== null);
    // 300 W grid − 37 W socket, and − 137 W for the second socket.
    expect(one.profile[day][at]).toBeCloseTo(263, 6);
    expect(two.profile[day][at]).toBeCloseTo(126, 6);
  });

  it('one battery charging from the other: the house load is what is left, not what the second gave', () => {
    // Grid 300 W, the first charges 1 000 W, the second gives 900 W:
    // the house used 200 W.
    const x = world({ second: true, history1W: 1000, history2W: -900 });
    const two = learn(x, [SOCK2]);
    const day = two.profile.werkdag.some(v => v !== null)
      ? 'werkdag'
      : 'weekend';
    const at = two.profile[day].findIndex(v => v !== null);
    expect(two.profile[day][at]).toBeCloseTo(200, 6);
    const agg = (mean: number): Aggregate => ({
      signalId: 0,
      ts: 0,
      n: 15,
      mean,
      min: mean,
      max: mean,
      first: mean,
      last: mean,
      delta: null,
      rise: null,
    });
    const q = {
      consumed: undefined,
      returned: undefined,
      grid: agg(0),
      pv: [],
      bat: [agg(1000)],
    };
    expect(quarterHouseW(q, [], -1200)?.houseW).toBe(200);
    // Without it, and with 0 W: as before.
    expect(quarterHouseW(q, [])).toEqual(quarterHouseW(q));
    expect(quarterHouseW(q, [], 0)).toEqual(quarterHouseW(q));
    expect(quarterHouseW(q)?.houseW).toBe(0);
  });

  it('without the extra input the learner reads as before', () => {
    const x = world({ second: true });
    expect(learn(x, [])).toEqual(learn(x));
  });
});

describe('Live keeps its battery through trouble (two paired, one in use)', () => {
  const stops = (x: ReturnType<typeof world>): number =>
    x.said.filter(([, t]) => /^Live (is gestopt|kan nu niet aan): /.test(t))
      .length;

  it('the address of the steered battery changes: Live goes on, and hands that battery back later', async () => {
    const x = world({ mode: 'live', second: true, saved: USE_A });
    for (let i = 0; i < 3; i++) await x.run();
    expect(x.w.a.mode).toBe('homey');
    // Another address from the router, repaired in the device settings.
    x.w.keys.a = ['data-a', '10.0.0.9:8080'];
    for (let i = 0; i < 6; i++) await x.run();
    expect(x.settings.get('emsMode')).toBe('live');
    expect(x.service.status().steer?.live.active).toBe(true);
    expect(stops(x)).toBe(0);
    expect(x.service.status().batteries?.live).toEqual({ ok: true, why: null });
    // The owner leaves Live: the battery goes back to self-consumption.
    x.settings.set('emsMode', 'shadow');
    await x.run();
    expect([x.w.a.mode, x.w.a.tp]).toEqual(['self', 0]);
    expect(x.w.b!.writes).toEqual([]);
  });

  it.each([
    ['none yet', (): BatteryHandle[] => []],
    [
      'only the battery not in use',
      (all: BatteryHandle[]) => all.filter(h => h.id === 'data-b'),
    ],
  ])(
    'the driver does not give all its devices (%s): Live waits, as with one battery',
    async (_label, driver) => {
      const x = world({ mode: 'live', second: true, saved: USE_A });
      x.w.driver = driver;
      await x.run(1);
      expect(x.settings.get('emsMode')).toBe('live');
      expect(stops(x)).toBe(0);
      expect(x.service.status().steer?.live.interlock?.reasons).toEqual([
        'de accu is niet verbonden',
      ]);
      expect(x.w.a.writes).toEqual([]);
      expect(x.w.b!.writes).toEqual([]);
      x.w.driver = null;
      for (let i = 0; i < 3; i++) await x.run();
      expect(x.settings.get('emsMode')).toBe('live');
      expect(x.w.a.mode).toBe('homey');
      expect(x.w.b!.writes).toEqual([]);
    }
  );

  it('a device briefly away while Live steers: no stop, and never a write to the other', async () => {
    const x = world({ mode: 'live', second: true, saved: USE_A });
    for (let i = 0; i < 3; i++) await x.run();
    const before = x.w.a.writes.length;
    x.w.driver = all => all.filter(h => h.id === 'data-b');
    for (let i = 0; i < 2; i++) await x.run();
    expect(x.w.b!.writes).toEqual([]);
    expect(x.w.a.writes).toHaveLength(before);
    expect(stops(x)).toBe(0);
    expect(x.settings.get('emsMode')).toBe('live');
  });

  it('a restart with a hand-back owed, and meanwhile the other battery chosen: the first is handed back', async () => {
    const x = world({ mode: 'live', second: true, saved: USE_A });
    for (let i = 0; i < 3; i++) await x.run();
    expect(x.w.a.mode).toBe('homey');
    const before = x.w.a.writes.length;
    // The app stops (an update); the setting changes; it starts in Schaduw.
    x.settings.set(BATTERIES_KEY, USE_B);
    x.settings.set('emsMode', 'shadow');
    x.restart();
    for (let i = 0; i < 2; i++) await x.run();
    expect(x.w.a.writes.slice(before)).toEqual([
      { kind: 'self', mode: 'self' },
    ]);
    expect(x.w.a.mode).toBe('self');
    expect(x.w.b!.writes).toEqual([]);
  });

  it('that restart, and at the first run only the other device is there: wait, then hand back', async () => {
    const x = world({ mode: 'live', second: true, saved: USE_A });
    for (let i = 0; i < 3; i++) await x.run();
    const before = x.w.a.writes.length;
    x.settings.set(BATTERIES_KEY, USE_B);
    x.settings.set('emsMode', 'shadow');
    x.restart();
    x.w.driver = all => all.filter(h => h.id === 'data-b');
    for (let i = 0; i < 2; i++) await x.run();
    expect(x.w.a.mode).toBe('homey');
    expect(x.w.b!.writes).toEqual([]);
    x.w.driver = null;
    for (let i = 0; i < 2; i++) await x.run();
    expect(x.w.a.writes.slice(before)).toEqual([
      { kind: 'self', mode: 'self' },
    ]);
    expect(x.w.b!.writes).toEqual([]);
  });

  it('one battery paired: nothing is kept about which one', async () => {
    const x = world({ mode: 'live' });
    for (let i = 0; i < 3; i++) await x.run();
    expect(x.w.a.mode).toBe('homey');
    expect(x.s.getMeta('livePin')).toBeNull();
  });
});

describe('0.7.2 [S]: nobody ever chose a battery, and there is a second one', () => {
  const kept = (x: ReturnType<typeof world>): unknown =>
    JSON.parse(x.s.getMeta('batteryUsed') ?? 'null');
  const A = [ID.bat, 'data-a'];
  const B = [ID.bat2, 'data-b'];
  const plannedFor = (x: ReturnType<typeof world>) =>
    x.service.status().sources?.batteryId;

  it('the one that was used stays the one, also when Homey lists the new one first', async () => {
    const one = world();
    const { getMeta, setMeta } = one.s;
    let [reads, writes] = [0, 0];
    one.s.getMeta = key => {
      if (key === 'batteryUsed') reads++;
      return getMeta.call(one.s, key);
    };
    one.s.setMeta = (key, value) => {
      if (key === 'batteryUsed') writes++;
      setMeta.call(one.s, key, value);
    };
    for (let i = 0; i < 3; i++) await one.run();
    // Once each, not at every run.
    expect([reads, writes]).toEqual([1, 1]);
    expect(kept(one)).toEqual(A);

    const x = world({ mode: 'live', second: true, bFirst: true });
    x.s.setMeta('batteryUsed', JSON.stringify(A));
    for (let i = 0; i < 3; i++) await x.run();
    expect(plannedFor(x)).toBe(ID.bat);
    expect(x.w.a.writes.length).toBeGreaterThan(0);
    expect(x.w.b!.writes).toEqual([]);
    // The page says the same.
    const info = await x.service.batteriesInfo();
    expect(info?.primaryId).toBe(ID.bat);
    // Added again, so with another number.
    const again = world({ second: true, bFirst: true });
    again.s.setMeta('batteryUsed', JSON.stringify(['before', 'data-a']));
    await again.run();
    expect(plannedFor(again)).toBe(ID.bat);
    expect(kept(again)).toEqual(A);
  });

  it('nothing known yet: the first one, as ever, and from then on that one', async () => {
    const x = world({ second: true, bFirst: true });
    await x.run();
    expect(plannedFor(x)).toBe(ID.bat2);
    expect(kept(x)).toEqual(B);
    x.w.bFirst = false;
    x.restart();
    await x.run();
    expect(plannedFor(x)).toBe(ID.bat2);
  });

  it('not in the list of Homey for a moment: it stays the one; removed: the other one is', async () => {
    const x = world({ second: true });
    await x.run();
    expect(kept(x)).toEqual(A);
    // The app still has the device.
    const away: BatteryHandle = {
      id: 'data-a',
      key: '10.0.0.1:8080',
      name: 'Thuisaccu',
      available: false,
      mode: () => null,
      targetPower: () => null,
      apply: async () => ({ ok: false, ms: 0 }),
    };
    x.w.aGone = true;
    x.w.driver = all => [...all, away];
    await x.run();
    expect(kept(x)).toEqual(A);
    x.w.driver = null;
    await x.run();
    expect(plannedFor(x)).toBe(ID.bat2);
    expect(kept(x)).toEqual(B);
  });

  it('a database that does not answer for a moment: nothing is written over it', async () => {
    const x = world({ second: true, bFirst: true });
    x.s.setMeta('batteryUsed', JSON.stringify(A));
    const { getMeta } = x.s;
    x.s.getMeta = key => {
      if (key === 'batteryUsed') throw new Error('locked');
      return getMeta.call(x.s, key);
    };
    await x.run();
    x.s.getMeta = getMeta;
    expect(kept(x)).toEqual(A);
    await x.run();
    expect(plannedFor(x)).toBe(ID.bat);
  });

  it('a database that fails does not stop a run', async () => {
    const x = world({ second: true, bFirst: true });
    const { getMeta, setMeta } = x.s;
    x.s.getMeta = key => {
      if (key === 'batteryUsed') throw new Error('locked');
      return getMeta.call(x.s, key);
    };
    x.s.setMeta = (key, value) => {
      if (key === 'batteryUsed') throw new Error('full');
      setMeta.call(x.s, key, value);
    };
    await x.run();
    expect(x.service.status().lastError).toBeNull();
    expect(plannedFor(x)).toBe(ID.bat2);
  });
});

describe('review (safety-1): two paired, one in use with its own numbers', () => {
  const OWN = { capKwh: 2, chargeW: 300, dischargeW: 300 };
  const saved = {
    order: [ID.bat, ID.bat2],
    byId: {
      [ID.bat]: { use: true, stack: 1, ...OWN },
      [ID.bat2]: { use: false, stack: 1 },
    },
  };
  const execs = (x: ReturnType<typeof world>) =>
    x.stored().filter(r => r[1] === EXEC_SOURCE);

  it('the plan and Live count with them, as if they stood bij Instellen, Accu', async () => {
    const own = world({ mode: 'live', second: true, saved });
    const tab = world({ mode: 'live', second: true, saved: USE_A, plan: OWN });
    const base = world({ mode: 'live', second: true, saved: USE_A });
    for (const x of [own, tab, base]) {
      for (let i = 0; i < 4; i++) await x.run();
    }
    // The world charges in the first quarters: at its own 300 W, not at
    // the 1 800 W of the tab.
    expect(base.w.a.writes).toContainEqual({ kind: 'power', watts: 1800 });
    expect(own.w.a.writes).toContainEqual({ kind: 'power', watts: 300 });
    expect(
      own.w.a.writes.every(c => c.kind !== 'power' || Math.abs(c.watts) <= 300)
    ).toBe(true);
    expect(own.w.a.writes).toEqual(tab.w.a.writes);
    expect(own.service.status().plan).toEqual(tab.service.status().plan);
    expect(execs(own)).toEqual(execs(tab));
    expect(own.w.b!.writes).toEqual([]);
    // What the page shows is what is counted with; still no set.
    expect(own.service.status().batteries).toMatchObject({
      set: false,
      totals: { capKwh: 2, chargeW: 300, dischargeW: 300 },
      live: { ok: true, why: null },
    });
    expect((await own.service.batteriesInfo())?.set).toBeNull();
  });

  it('one battery paired: numbers saved for it change nothing (the page does not offer them)', async () => {
    for (const mode of ['shadow', 'live'] as const) {
      const one = world({ mode });
      const kept = world({
        mode,
        saved: { order: [ID.bat], byId: { [ID.bat]: saved.byId[ID.bat] } },
      });
      for (const x of [one, kept]) {
        for (let i = 0; i < 4; i++) await x.run();
      }
      expect(kept.stored()).toEqual(one.stored());
      expect(kept.w.a.writes).toEqual(one.w.a.writes);
      expect(kept.said).toEqual(one.said);
    }
  });
});

describe('review (safety-2): the battery Live steers is removed from Homey', () => {
  const A_NOT_B = {
    order: [ID.bat, ID.bat2],
    byId: {
      [ID.bat]: { use: true, stack: 1 },
      [ID.bat2]: { use: false, stack: 1 },
    },
  };
  const stops = (x: ReturnType<typeof world>): string[] =>
    x.said
      .filter(([, t]) => /^Live (is gestopt|kan nu niet aan): /.test(t))
      .map(([, t]) => t);
  const liveOnA = async () => {
    const x = world({ mode: 'live', second: true, saved: A_NOT_B });
    for (let i = 0; i < 3; i++) await x.run();
    expect(x.w.a.mode).toBe('homey');
    expect(x.w.b!.writes).toEqual([]);
    return x;
  };

  it('the other one was saved as not in use: it is not taken into use, Live stops and says so', async () => {
    const x = await liveOnA();
    x.w.aGone = true;
    for (let i = 0; i < 4; i++) await x.run();
    expect(x.w.b!.writes).toEqual([]);
    expect(x.settings.get('emsMode')).toBe('shadow');
    expect(x.service.status().steer?.live.active).toBe(false);
    expect(stops(x)).toHaveLength(1);
    expect(stops(x)[0]).toMatch(/niet meer gekoppeld in Homey/);
    expect(stops(x)[0]).toMatch(/niet vanzelf een andere accu over/);
    // The plan does not guess either: the run fails and says why.
    expect(x.service.status().lastError).toMatch(/geen accu in gebruik/);
    const info = await x.service.batteriesInfo();
    expect(info?.settings.byId[ID.bat2]).toEqual({ use: false, stack: 1 });
    expect(info?.primaryId).toBeNull();
  });

  it('the owner then takes the other one into use: a plan again, in Schaduw, and Live only when chosen', async () => {
    const x = await liveOnA();
    x.w.aGone = true;
    for (let i = 0; i < 2; i++) await x.run();
    const info = await x.service.batteriesInfo();
    const take = { byId: { [ID.bat2]: { use: true } } };
    // Still owed to the battery that left; choosing is allowed all the same.
    expect(x.service.liveHolds()).toBe(true);
    const checked = checkBatteries(take, info!.settings, false, true);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    x.settings.set(BATTERIES_KEY, checked.settings);
    for (let i = 0; i < 3; i++) await x.run();
    expect(x.service.status().lastError).toBeNull();
    expect(x.service.status().sources?.batteryId).toBe(ID.bat2);
    expect(x.settings.get('emsMode')).toBe('shadow');
    // Nothing was handed "back" to a battery Live never steered.
    expect(x.w.b!.writes).toEqual([]);
    expect(x.service.liveHolds()).toBe(false);
    expect(stops(x)).toHaveLength(1);
    x.settings.set('emsMode', 'live');
    for (let i = 0; i < 3; i++) await x.run();
    expect(x.service.status().steer?.live.active).toBe(true);
    expect(x.w.b!.writes.length).toBeGreaterThan(0);
    expect(stops(x)).toHaveLength(1);
  });

  it('it comes back before another is chosen: that battery is handed back, the other never written', async () => {
    const x = await liveOnA();
    const before = x.w.a.writes.length;
    x.w.aGone = true;
    for (let i = 0; i < 2; i++) await x.run();
    expect(x.settings.get('emsMode')).toBe('shadow');
    x.w.aGone = false;
    for (let i = 0; i < 2; i++) await x.run();
    expect(x.w.a.writes.slice(before)).toEqual([
      { kind: 'self', mode: 'self' },
    ]);
    expect(x.w.b!.writes).toEqual([]);
    expect(x.service.status().lastError).toBeNull();
  });

  it('the other one has no saved choice (as after pairing again): the plan reads it, but Live does not move to it', async () => {
    const x = world({ mode: 'live', second: true, saved: USE_A });
    for (let i = 0; i < 3; i++) await x.run();
    expect(x.w.a.mode).toBe('homey');
    x.w.aGone = true;
    for (let i = 0; i < 4; i++) await x.run();
    expect(x.w.b!.writes).toEqual([]);
    expect(x.settings.get('emsMode')).toBe('shadow');
    expect(stops(x)).toHaveLength(1);
    expect(stops(x)[0]).toMatch(/niet meer gekoppeld in Homey/);
    expect(x.service.status().lastError).toBeNull();
    expect(x.service.status().sources?.batteryId).toBe(ID.bat2);
    expect(x.service.liveHolds()).toBe(false);
  });

  it('removed while the app was stopped, and it starts in Live: no write to the other one', async () => {
    for (const saved of [A_NOT_B, USE_A]) {
      const x = world({ mode: 'live', second: true, saved });
      for (let i = 0; i < 3; i++) await x.run();
      x.w.aGone = true;
      x.restart();
      for (let i = 0; i < 4; i++) await x.run();
      expect(x.w.b!.writes).toEqual([]);
      expect(x.settings.get('emsMode')).toBe('shadow');
      expect(stops(x)).toHaveLength(1);
    }
  });

  it('the battery NOT in use is removed: Live goes on with its own', async () => {
    const x = await liveOnA();
    const before = x.w.a.writes.length;
    x.w.b = null; // no device, no handle
    for (let i = 0; i < 4; i++) await x.run();
    expect(x.settings.get('emsMode')).toBe('live');
    expect(x.service.status().steer?.live.active).toBe(true);
    expect(stops(x)).toEqual([]);
    expect(x.w.a.mode).toBe('homey');
    expect(x.w.a.writes.length).toBeGreaterThanOrEqual(before);
  });

  it('a pin from when there were two does not stop a later Live on the one that is left', async () => {
    // Schaduw with two paired (the app keeps which one the plan reads),
    // then the first is removed and the second is the only battery.
    const x = world({ second: true, saved: USE_A });
    for (let i = 0; i < 2; i++) await x.run();
    expect(x.s.getMeta('livePin')).toMatch(/data-a/);
    x.w.aGone = true;
    x.settings.set(BATTERIES_KEY, {
      order: [ID.bat2],
      byId: { [ID.bat2]: { use: true, stack: 1 } },
    });
    await x.run();
    x.restart();
    x.settings.set('emsMode', 'live');
    for (let i = 0; i < 4; i++) await x.run();
    expect(x.settings.get('emsMode')).toBe('live');
    expect(x.service.status().steer?.live.active).toBe(true);
    expect(stops(x)).toEqual([]);
    expect(x.w.b!.writes.length).toBeGreaterThan(0);
  });
});

describe('0.6.9: when a run last made a plan, and last ran on Uit', () => {
  it('a run that fails moves lastRunAt only; Uit has its own', async () => {
    const x = world({ mode: 'shadow' });
    await x.run();
    const good = x.service.status().lastRunAt;
    expect(x.service.status().lastOkAt).toBe(good);
    expect(x.service.status().lastOffAt).toBeUndefined();
    x.w.aGone = true; // the battery is no longer in Homey
    await x.run();
    const failed = x.service.status();
    expect(failed.lastError).not.toBeNull();
    expect(failed.lastRunAt).toBe(good! + 5 * MIN);
    expect(failed.lastOkAt).toBe(good);
    x.settings.set('emsMode', 'off');
    await x.run();
    expect(x.service.status()).toMatchObject({
      lastError: null,
      lastOkAt: good,
      lastOffAt: good! + 10 * MIN,
    });
  });
});
