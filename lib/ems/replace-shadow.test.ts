import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Aggregate, SignalDef } from '../db/types';
import { RecorderService } from '../recorder/service';
import { applyRoles, HOUSE_SIDE, type Roles } from '../roles/roles';
import type { HomeyWebApi } from '../webapi/homey-web-api';
import { parseDevice, parseDevices } from '../webapi/devices';
import { GROUP_V } from './group-guard';
import type { PlanResult } from './planner';
import { ShadowService } from './shadow';
import { readSocketChecks, SOCKET_CHECK_META } from './socket-check';
import type { LiveCommand } from './steer';
import { ENERGY_META } from './year-energy';

/**
 * 0.6.4: a plug is replaced while the app steers, with the real recorder,
 * database, plan service and group guard, in steps of ten seconds: the
 * battery charges in the cheap night on a group with a washing machine that
 * leaves room for part of it.
 *
 * Proved: the ceiling of the group stays, and what the guard counts is never
 * below what really runs; no plan run is lost; the plan after it is the plan
 * of a house where nothing was replaced; and a wrong plug for the battery
 * does not make the group look free.
 */

const AMS = 'Europe/Amsterdam';
const OWN = 'homey:app:nl.syscheck.ems:';
const MIN = 60_000;
// Monday 14-12-2026 00:00 local.
const START = Date.parse('2026-12-13T23:00:00Z');
const BAT = '11111111-1111-4111-8111-111111111111';
const P1 = '33333333-3333-4333-8333-333333333333';
const SOCK = '44444444-4444-4444-8444-444444444444';
const WASH = '55555555-5555-4555-8555-555555555555';
const next = (id: string): string => id.replace(/^./, 'a');

/** The settings as the app has them: whoever sets one is heard. */
interface Handles {
  deps: { settings(): { set(k: string, v: unknown): void } };
}

const dirs: string[] = [];
const houses: House[] = [];
afterEach(() => {
  while (houses.length) houses.pop()!.stop();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

interface Options {
  /** From this minute on the washing machine draws 2 000 W. */
  washFrom?: number;
  /** From this minute on the old plugs keep their last value (no update). */
  frozenFrom?: number;
  /** What the new plug of the battery shows instead of its load. */
  wrongSocket?: number;
  /** The battery starts at this charge (%). */
  soc?: number;
  /** From this minute on the house draws 5 000 W besides. */
  busyFrom?: number;
  /** From this minute on Homey no longer has the old plug of the battery. */
  goneFrom?: number;
  /**
   * 0.7.8: from this minute on that plug is out of the wall. As a HomeWizard
   * plug: two minutes later Homey calls it unavailable, and its app writes
   * every minute why it cannot reach it, one reason after the other.
   */
  pulledFrom?: number;
  /** 0.7.8: only in this minute Homey cannot reach it. */
  blinkAt?: number;
}

class House {
  now = START;
  readonly settings = new Map<string, unknown>();
  readonly writes: Array<{ m: number; cmd: LiveCommand }> = [];
  readonly messages: Array<{ m: number; kind: string; text: string }> = [];
  readonly runs: number[] = [];
  readonly errors: string[] = [];
  readonly plans: PlanResult[] = [];
  /** Per check of the group: the minute, what it counted, what really ran. */
  readonly group: Array<{ m: number; w: number | null; real: number }> = [];
  recorder!: RecorderService;
  shadow!: ShadowService;
  soc: number;
  mode = 'device';
  tp = 0;
  private timers: Array<{ at: number; fn: () => void; id: number }> = [];
  private nTimer = 0;

  constructor(private readonly o: Options = {}) {
    this.soc = o.soc ?? 30;
    houses.push(this);
  }

  get m(): number {
    return Math.floor((this.now - START) / MIN);
  }
  /** What the battery takes at its plug, its own use included. */
  get batteryW(): number {
    if (this.mode === 'homey') return this.tp;
    return this.soc > 11 ? -Math.min(800, this.baseW + this.washW) : 0;
  }
  get baseW(): number {
    return this.m >= (this.o.busyFrom ?? Infinity) ? 5000 : 300;
  }
  get washW(): number {
    return this.m >= (this.o.washFrom ?? Infinity) ? 2000 : 1;
  }
  get gridW(): number {
    // A few watts to and fro: a meter that never moves is one that hangs.
    const some = Math.floor(this.m) % 4;
    return this.baseW + this.washW + this.batteryW + 38 + some;
  }

  /** The devices as Homey's Web API gives them. */
  private raw(): Record<string, unknown> {
    const at = this.now - 4000;
    const old =
      this.o.frozenFrom !== undefined && this.m >= this.o.frozenFrom
        ? START + this.o.frozenFrom * MIN - 4000
        : at;
    const dev = (
      id: string,
      name: string,
      caps: Record<string, unknown>,
      lu: number,
      extra: Record<string, unknown> = {}
    ) => [
      id,
      {
        id,
        name,
        class: 'socket',
        driverId: 'homey:app:other:plug',
        available: true,
        capabilitiesObj: Object.fromEntries(
          Object.entries(caps).map(([k, value]) => [
            k,
            {
              type: typeof value === 'number' ? 'number' : 'string',
              title: k,
              units: k.startsWith('meter_') ? 'kWh' : 'W',
              value,
              getable: true,
              lastUpdated: new Date(lu).toISOString(),
            },
          ])
        ),
        ...extra,
      },
    ];
    const kwh = 1000 + this.m / 60;
    const grid = {
      measure_power: this.gridW,
      'meter_power.consumed': kwh,
      'meter_power.returned': 200,
    };
    const all = Object.fromEntries([
      dev(
        BAT,
        'Thuisaccu',
        {
          measure_battery: Math.round(this.soc),
          measure_power: this.batteryW,
          battery_last_update: 'x',
          battery_min_soc: 10,
          target_power: this.tp,
          target_power_mode: this.mode,
        },
        at,
        { class: 'battery', driverId: `${OWN}battery` }
      ),
      dev(P1, 'Netmeter', grid, old),
      dev(SOCK, 'Accu stekker', { measure_power: this.batteryW + 38 }, old),
      dev(WASH, 'Wasmachine', { measure_power: this.washW }, old),
      dev(next(P1), 'Netmeter 2', grid, at),
      dev(
        next(SOCK),
        'Accu stekker 2',
        { measure_power: this.o.wrongSocket ?? this.batteryW + 38 },
        at
      ),
      dev(next(WASH), 'Wasmachine 2', { measure_power: this.washW }, at),
    ]) as Record<string, unknown>;
    if (this.m >= (this.o.goneFrom ?? Infinity)) delete all[SOCK];
    if (this.m === this.o.blinkAt) {
      (all[SOCK] as { available: boolean }).available = false;
    }
    const pulled = this.o.pulledFrom ?? Infinity;
    this.sockW = this.m < pulled ? this.batteryW + 38 : this.sockW;
    if (this.m >= pulled) {
      const [, d] = dev(
        SOCK,
        'Accu stekker',
        { measure_power: this.sockW },
        START + pulled * MIN - 4000,
        { available: this.m < pulled + 2 }
      ) as [string, { capabilitiesObj: Record<string, unknown> }];
      d.capabilitiesObj.connection_error = {
        type: 'string',
        title: 'Verbindingsfout',
        units: null,
        value: this.m % 2 === 0 ? 'TIMEOUT' : 'connect EHOSTUNREACH',
        getable: true,
        lastUpdated: new Date(START + this.m * MIN).toISOString(),
      };
      all[SOCK] = d;
    }
    return all;
  }

  private sockW = 38;

  private readonly dir = mkdtempSync(path.join(os.tmpdir(), 'ems-replace-'));
  /** From this write of a replacement on nothing gets through: killed. */
  private killAt = Infinity;
  private written = 0;
  get killed(): boolean {
    return this.written >= this.killAt;
  }
  private write(): void {
    this.written++;
    if (this.killed) throw new Error('killed');
  }

  async start(): Promise<void> {
    dirs.push(this.dir);
    const ref = (deviceId: string) => ({
      deviceId,
      capability: 'measure_power',
    });
    // As tab Bronnen writes it, with since when.
    this.settings.set(
      'roles',
      applyRoles(
        null,
        { grid: [ref(P1)], [`battery_meter:${BAT}`]: [ref(SOCK)] },
        START / 1000 - 21 * 86_400
      )
    );
    this.settings.set('emsMode', 'live');
    this.settings.set('emsNoOther', true);
    this.settings.set('planSettings', { chargeW: 2400 });
    this.settings.set('appliances', { devices: { [WASH]: { role: 'shift' } } });
    this.settings.set('emsGroup', {
      shared: true,
      amps: 16,
      plugs: [WASH],
      intervene: false,
    });
    this.settings.set('recSelection', {
      devices: {
        [BAT]: {
          name: 'Thuisaccu',
          caps: ['measure_power', 'measure_battery'],
        },
        [WASH]: { name: 'Wasmachine', caps: ['measure_power'] },
      },
    });
    await this.boot();
  }

  /** Dies at write number \`at\` of what follows. */
  kill(at: number): void {
    this.killAt = at;
    this.written = 0;
    const s = this.recorder.storageHandle()! as unknown as Record<
      string,
      (...a: unknown[]) => unknown
    >;
    for (const k of [
      'setMeta',
      'mergeSignal',
      'moveContext',
      'writeEvent',
      'writeAggregates',
    ]) {
      const real = s[k]!.bind(s);
      s[k] = (...a) => {
        this.write();
        return real(...a);
      };
    }
  }

  /** The app again, on the same database and settings. */
  async restart(): Promise<void> {
    this.killAt = Infinity;
    this.stop();
    this.timers = [];
    await this.boot();
  }

  private async boot(): Promise<void> {
    const settings = {
      get: (k: string) => this.settings.get(k),
      set: (k: string, v: unknown) => {
        if (this.killAt < Infinity) this.write();
        this.settings.set(k, structuredClone(v));
        // As app.ts listens.
        this.recorder.settingChanged(k);
        if (k === 'roles') this.shadow?.kick();
        if (k === 'appliances' || k === 'lamps') {
          this.shadow?.resetAppliances();
          this.shadow?.kick();
        }
        if (k === 'recSelection') this.recorder.backfillAgain();
      },
    };
    const later = (fn: () => void, ms: number): number => {
      this.timers.push({ at: this.now + ms, fn, id: ++this.nTimer });
      return this.nTimer;
    };
    const cancel = (id: unknown): void => {
      this.timers = this.timers.filter(t => t.id !== id);
    };
    this.recorder = new RecorderService({
      userdataDir: this.dir,
      settings: () => settings,
      webApi: () =>
        ({
          getDevices: async () => this.raw(),
          getDevice: async (id: string) => this.raw()[id] ?? null,
          getZones: async () => ({}),
          localUrl: async () => 'x',
        }) as unknown as HomeyWebApi,
      // Its minutes are called below.
      scheduler: {
        now: () => this.now,
        setTimeout: () => 0,
        clearTimeout: () => undefined,
      },
      timeZone: () => AMS,
      memory: () => null,
      replaceHost: () => this.shadow,
      log: () => undefined,
      error: (...a) => void this.errors.push(a.map(String).join(' ')),
    });
    await this.recorder.start('test');
    if (this.settings.get('filled') !== true) this.history();
    this.shadow = new ShadowService({
      settings: () => settings,
      storage: () => this.recorder.storageHandle(),
      devices: async () => parseDevices(this.raw()),
      device: async id => parseDevice(this.raw()[id]),
      dapPrices: async () => this.prices(),
      battery: () => ({
        id: BAT,
        mode: () => this.mode,
        targetPower: () => this.tp,
        apply: async cmd => {
          this.writes.push({ m: this.m, cmd });
          this.mode = cmd.kind === 'power' ? 'homey' : cmd.mode;
          this.tp = cmd.kind === 'power' ? cmd.watts : 0;
          return { ok: true, ms: 300 };
        },
      }),
      message: async (kind, text) =>
        void this.messages.push({ m: this.m, kind, text }),
      timeZone: () => AMS,
      now: () => this.now,
      setTimeout: later,
      clearTimeout: cancel,
      log: () => undefined,
      error: (...a) => void this.errors.push(a.map(String).join(' ')),
    });
    const run = this.shadow.runOnce.bind(this.shadow);
    this.shadow.runOnce = async () => {
      this.runs.push(this.m);
      const plan = await run();
      if (plan) this.plans.push(plan);
      return plan;
    };
    this.shadow.start();
  }

  /** Three weeks of the house, the washing machine now and then. */
  private history(): void {
    const s = this.recorder.storageHandle()!;
    const from = START / 1000 - 21 * 86_400;
    const signal = (deviceId: string): SignalDef => ({
      key: `${deviceId}/measure_power`,
      deviceId,
      capability: 'measure_power',
      deviceName: deviceId === WASH ? 'Wasmachine' : deviceId,
      title: 'Vermogen',
      units: 'W',
      kind: 'gauge',
    });
    const ids = [P1, SOCK, WASH].map(id => s.ensureSignal(signal(id), from));
    const rows: Aggregate[] = [];
    for (let q = 0; q < 21 * 96; q++) {
      const slot = q % 96;
      const day = Math.floor(q / 96);
      const at = 30 + ((day * 13) % 40);
      const wash = day % 3 === 0 && slot >= at && slot < at + 6 ? 1500 : 1;
      const base = slot >= 68 && slot < 88 ? 700 : 300;
      for (const [k, mean] of [base + wash, 0, wash].entries()) {
        rows.push({
          signalId: ids[k]!,
          ts: from + q * 900,
          n: 15,
          mean,
          min: mean,
          max: mean,
          first: mean,
          last: mean,
          delta: null,
          rise: null,
        });
      }
    }
    s.writeAggregates('quarter', rows);
    this.settings.set('filled', true);
  }

  private prices(): unknown {
    const q0 = this.now - (this.now % 900_000);
    return {
      prices: [
        {
          deviceName: 'Stroomprijs',
          driverType: 'dap15',
          priceInterval: 15,
          slots: Array.from({ length: 120 }, (_, i) => {
            const t = q0 + i * 900_000;
            const h = new Date(t).getUTCHours();
            return {
              time: new Date(t).toISOString(),
              importPrice:
                h < 4 || h > 22 ? 0.1 : h >= 16 && h < 20 ? 0.6 : 0.3,
              isForecast: false,
            };
          }),
        },
      ],
    };
  }

  private async settle(): Promise<void> {
    for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r));
  }

  /** Ten seconds further; a minute's work on the whole minute. */
  async step(): Promise<void> {
    const before = this.m;
    this.now += 10_000;
    const w = this.batteryW;
    this.soc += ((w > 0 ? w * 0.91 : w / 0.91) / 360_000 / 7.2) * 100;
    const due = this.timers.filter(t => t.at <= this.now);
    this.timers = this.timers.filter(t => t.at > this.now);
    for (const t of due) {
      t.fn();
      await this.settle();
      await expect
        .poll(() => (this.shadow as unknown as { running: boolean }).running, {
          interval: 2,
          timeout: 10_000,
        })
        .toBe(false);
      await this.settle();
    }
    if (this.m === before) return;
    await (
      this.recorder as unknown as { recorder: { tick(): Promise<unknown> } }
    ).recorder.tick();
    await this.shadow.groupMinute(k =>
      this.recorder.currentOrUnknown(k, this.now)
    );
    this.group.push({
      m: this.m,
      w: this.shadow.groupStatus()?.reading?.groupW ?? null,
      real: this.batteryW + 38 + this.washW,
    });
  }

  async until(minute: number): Promise<void> {
    while (this.m < minute) await this.step();
  }

  /** What the page does: ask, confirm, and do exactly that. */
  async replace(from: string, to = next(from)) {
    const check = await this.recorder.checkReplacement(from, to);
    if (!check.ok) return check;
    return this.recorder.replaceDevice(from, to, check.code);
  }

  stop(): void {
    try {
      this.shadow?.stop();
      this.recorder?.stop();
    } catch {
      // stopped already
    }
  }
}

/** The plan as far as it decides something. */
const plain = (p: PlanResult) => ({
  a0: p.blocks[0],
  rows: p.rows.map(r => [r.t, r.a, r.soc]),
});

describe('a plug replaced while the app charges the battery', () => {
  it('the ceiling stays, nothing is lost, and the plan is the same', async () => {
    const o: Options = { washFrom: 20, frozenFrom: 45 };
    const same = new House(o);
    const h = new House(o);
    await same.start();
    await h.start();
    await same.until(58);
    await h.until(58);
    // Charging, with the ceiling of the group: 3 680 − 2 000 − 200 W.
    expect(h.tp).toBe(1450);
    expect(h.shadow.groupStatus()?.cap).toMatchObject({
      w: 1450,
      failed: false,
    });
    const cap = h.shadow.groupStatus()!.cap!;
    const wrote = h.writes.length;

    for (const id of [SOCK, WASH, P1]) {
      const r = await h.replace(id);
      expect(r, id).toMatchObject({ ok: true, state: 'done', error: null });
    }
    // Before anything else ran: the checks of the coming minute look at the
    // new ones already.
    const refs = (
      h.shadow as unknown as {
        minuteRefs: Record<'p1' | 'socket', { deviceId: string }>;
      }
    ).minuteRefs;
    expect(refs.p1.deviceId).toBe(next(P1));
    expect(refs.socket.deviceId).toBe(next(SOCK));

    const planned = h.plans.length;
    await h.until(90);
    await same.until(90);
    expect(h.errors).toEqual([]);

    // The guard: never less than what really ran, and the same ceiling.
    for (const g of h.group.filter(x => x.m > 25)) {
      expect(g.w, `minute ${g.m}`).not.toBeNull();
      expect(g.w!, `minute ${g.m}`).toBeGreaterThanOrEqual(g.real - 1);
      expect(g.real).toBeLessThanOrEqual(16 * GROUP_V);
    }
    expect(h.shadow.groupStatus()?.cap).toEqual(cap);
    expect(h.tp).toBe(1450);
    expect(h.writes.slice(wrote)).toEqual(same.writes.slice(wrote));

    // The plan: one more run at once, and no fixed one missed.
    const fixed = same.runs.filter(m => m >= 58);
    expect(h.runs.filter(m => fixed.includes(m))).toEqual(
      expect.arrayContaining(fixed)
    );
    expect(h.runs.filter(m => m >= 58).length).toBe(fixed.length + 1);
    expect(h.plans.length - planned).toBe(fixed.length + 1);
    // Run by run what the house where nothing was replaced plans.
    const a = h.plans.slice(-fixed.length).map(plain);
    const b = same.plans.slice(-fixed.length).map(plain);
    expect(a).toEqual(b);

    // The plug of the battery proved itself within minutes.
    const meta = h.recorder.storageHandle()!.getMeta(SOCKET_CHECK_META);
    expect(meta).toBe('');
    // 0.7.2: the old grid meter stood still for ten minutes while the battery
    // charged from the grid. That is said, and that the new one measures.
    expect(
      h.messages.filter(x => x.kind === 'problem').map(x => [x.m, x.text])
    ).toEqual([
      [
        56,
        expect.stringContaining('. Netmeter geeft steeds dezelfde waarde ('),
      ],
      [71, expect.stringMatching(/^De netmeting is er weer: Netmeter 2 meet /)],
    ]);
    // And nothing the app keeps names an old plug, but for the past.
    for (const [key, value] of h.settings) {
      const text = JSON.stringify(
        key === 'roles' ? { ...(value as object), history: [] } : value
      ).replace(/"[^"]+":\{"hidden":true\}/g, '');
      for (const id of [SOCK, WASH, P1]) expect(text, key).not.toContain(id);
    }
  }, 300_000);

  // The owner, 02-01-2027: "meet nog", for as long as the old plug was there.
  it('0.7.8: the old one is pulled out and its app goes on writing errors', async () => {
    const h = new House({ pulledFrom: 20 });
    const same = new House();
    await h.start();
    await same.start();
    await h.until(25);
    const ask = () => h.recorder.checkReplacement(SOCK, next(SOCK));
    const soon = await ask();
    expect(soon.blocks).toEqual(['old_alive']);
    const lastMs = START + 20 * MIN - 4000;
    expect(soon.old).toMatchObject({ lastMs, freeMs: lastMs + 10 * MIN });
    await h.until(41);
    await same.until(41);
    // Live goes on by what the battery itself says.
    expect(h.tp).toBeGreaterThan(1000);
    expect(h.writes).toEqual(same.writes);
    // What the old one measured ends where it was pulled out.
    const check = await ask();
    expect(check).toMatchObject({ ok: true, blocks: [] });
    expect(check.cutS).toBe(START / 1000 + 30 * 60);
    expect(await h.replace(SOCK)).toMatchObject({ ok: true, state: 'done' });
    const from = h.group.length;
    await h.until(60);
    await same.until(60);
    expect(h.writes).toEqual(same.writes);
    for (const g of h.group.slice(from)) {
      expect(g.w!, `minute ${g.m}`).toBeGreaterThanOrEqual(g.real - 1);
    }
    expect(h.messages.filter(x => x.kind === 'problem')).toEqual([]);
    expect(h.errors).toEqual([]);
  }, 120_000);

  it('0.7.8: away at two looks, measuring in between: it still measures', async () => {
    const h = new House({ blinkAt: 30 });
    await h.start();
    await h.until(30);
    // The plan service, that looks once every few minutes, saw it away twice.
    h.shadow.awaySince = () => h.now - 60 * MIN;
    // Its app writes the power of a plug that it cannot reach, too.
    const r = await h.recorder.checkReplacement(SOCK, next(SOCK));
    expect(r.blocks).toEqual(['old_alive']);
    expect(r.old!.lastMs).toBeGreaterThan(h.now - 2 * MIN);
  }, 60_000);

  it('the app stops at any moment of it, and goes on with the new plug', async () => {
    let stops = 0;
    for (let at = 1; ; at++) {
      const h = new House({ washFrom: 3, frozenFrom: 8 });
      await h.start();
      await h.until(20);
      expect(h.tp).toBe(1450);
      const check = await h.recorder.checkReplacement(SOCK, next(SOCK));
      h.kill(at);
      const r = await h.recorder
        .replaceDevice(SOCK, next(SOCK), check.code)
        .catch(() => null);
      if (!h.killed) {
        expect(r).toMatchObject({ ok: true, state: 'done' });
        break;
      }
      stops++;
      // The battery goes on charging: nobody is there to stop it.
      expect(h.tp).toBe(1450);
      await h.restart();
      await h.until(28);
      const roles = JSON.stringify(
        (h.settings.get('roles') as { current: unknown }).current
      );
      // The journal was not written yet: nothing has happened. Else all of it.
      const moved = roles.includes(next(SOCK));
      expect(moved, `stop ${at}`).toBe(at > 1);
      expect(roles.includes(SOCK), `stop ${at}`).toBe(at === 1);
      expect(h.recorder.openReplace()).toBeNull();
      expect(
        h.recorder
          .storageHandle()!
          .listSignals()
          .filter(x => x.deviceId === (moved ? SOCK : next(SOCK)))
      ).toEqual([]);
      for (const g of h.group.filter(x => x.m > 21 && x.w !== null)) {
        expect(g.w!, `stop ${at}, minute ${g.m}`).toBeGreaterThanOrEqual(
          g.real - 1
        );
      }
      expect(h.group.at(-1)!.w).not.toBeNull();
      expect(h.tp, `stop ${at}`).toBe(1450);
      expect(h.shadow.status().lastError).toBeNull();
      h.stop();
    }
    expect(stops).toBeGreaterThan(10);
  }, 300_000);

  it('one line per appliance is learned on, with its runs', async () => {
    const h = new House({ frozenFrom: 5 });
    await h.start();
    await h.until(16);
    const before = h.shadow.status().appliances!.find(v => v.id === WASH)!;
    expect(before.learn!.n).toBeGreaterThan(5);
    // The runs are taken out of the consumption profile the plan counts with.
    // That must go on in the very first run: it learns the plugs again only
    // after it made the plan.
    const calm = (x: House) => {
      const { tuned } = x.shadow as unknown as {
        tuned: { result: { profile: unknown; runLayer: unknown } };
      };
      return [tuned.result.profile, tuned.result.runLayer];
    };
    const was = calm(h);
    expect(was[1]).toBeTruthy();
    await h.replace(WASH);
    await h.step();
    await h.step();
    expect(h.runs[h.runs.length - 1]).toBe(16);
    expect(calm(h)).toEqual(was);
    const seen = (): string[] => h.shadow.status().appliances!.map(v => v.id);
    expect(seen()).toEqual([next(WASH)]);
    await h.until(27);
    expect(seen()).toEqual([next(WASH)]);
    const after = h.shadow.status().appliances![0]!;
    expect(after.name).toBe('Wasmachine 2');
    expect(after.learn).toEqual(before.learn);
    expect(h.settings.get('emsGroup')).toMatchObject({ plugs: [next(WASH)] });
    expect(calm(h)).toEqual(was);
  }, 120_000);

  // 0.7.2: before, the days were done for today, also those from the change on.
  it('the energy per day is worked out again the same day', async () => {
    const h = new House({ frozenFrom: 5 });
    await h.start();
    await h.until(50); // every day of the past is there
    const db = h.recorder.storageHandle()!;
    const kept = (): unknown => JSON.parse(db.getMeta(ENERGY_META)!);
    const done = kept() as object;
    expect(done).toMatchObject({ from: '2026-11-23', to: '2026-12-13' });
    await h.replace(SOCK);
    // As when the old one had stopped on the 12th (`energyAgainFrom`).
    db.setMeta(ENERGY_META, JSON.stringify({ ...done, to: '2026-12-11' }));
    await h.until(62);
    expect(kept()).toEqual(done);
  }, 120_000);

  it('a wrong plug for the battery does not make the group look free', async () => {
    // Replaced while the battery stands still, so nothing gives it away: the
    // new plug is on a lamp.
    const h = new House({
      frozenFrom: 0,
      soc: 10,
      wrongSocket: 7,
      washFrom: 14,
    });
    h.settings.set('x', 0);
    await h.start();
    h.settings.set('emsMode', 'off');
    await h.until(11);
    const check = await h.recorder.checkReplacement(SOCK, next(SOCK));
    expect(check).toMatchObject({ ok: true, warns: ['battery_still'] });
    await h.recorder.replaceDevice(SOCK, next(SOCK), check.code);
    h.settings.set('emsMode', 'live');
    h.shadow.kick();
    await h.until(30);

    // It charged on that group with the washing machine: the guard saw it.
    const charging = h.group.filter(g => g.real > 2300 && g.m < 24);
    expect(charging.length).toBeGreaterThan(3);
    for (const g of charging) {
      expect(g.w!, `minute ${g.m}`).toBeGreaterThanOrEqual(g.real - 39);
    }
    expect(h.messages.some(x => x.kind === 'group')).toBe(true);
    const over = h.group.filter(g => g.real > 16 * GROUP_V);
    expect(over.length).toBeLessThanOrEqual(2);
    // Said once, in words.
    const told = h.messages.filter(x =>
      /nieuwe stekker van de accu/.test(x.text)
    );
    expect(told).toHaveLength(1);
    expect(told[0]!.text).toContain('Accu stekker 2');
    // And the steering lets go of the battery: it regulates itself.
    expect(h.mode).not.toBe('homey');
    // The check goes on, also after a restart.
    expect(
      readSocketChecks(h.recorder.storageHandle()!.getMeta(SOCKET_CHECK_META))
    ).toMatchObject({
      [`${next(SOCK)}/measure_power`]: { battery: BAT, told: true },
    });
  }, 300_000);

  it('a wrong plug that shows too much does not hide an overload of the main connection', async () => {
    // Also replaced while the battery stands still; the new plug is on a dryer
    // of 3 000 W. The check of every minute expects "grid − plug + charge".
    const h = new House({
      frozenFrom: 0,
      soc: 10,
      wrongSocket: 3000,
      busyFrom: 16,
    });
    await h.start();
    h.settings.set('emsMode', 'off');
    await h.until(11);
    const check = await h.recorder.checkReplacement(SOCK, next(SOCK));
    expect(check).toMatchObject({ ok: true, warns: ['battery_still'] });
    await h.recorder.replaceDevice(SOCK, next(SOCK), check.code);
    h.settings.set('emsMode', 'live');
    h.shadow.kick();
    await h.until(15);
    expect(h.tp).toBe(2400);
    await h.until(18);
    // 5 000 + 2 438 W is over the 7 245 W: within two minutes it lets go.
    expect(h.mode).not.toBe('homey');
    expect(
      h.messages.some(x => /Te veel stroom uit het net/.test(x.text))
    ).toBe(true);
  }, 120_000);

  it('a sun meter that is gone does not stop the overload check meanwhile', async () => {
    const gone = '66666666-6666-4666-8666-666666666666';
    const h = new House({ frozenFrom: 0, soc: 10, busyFrom: 17 });
    await h.start();
    const ref = (deviceId: string) => ({
      deviceId,
      capability: 'measure_power',
    });
    h.settings.set(
      'roles',
      applyRoles(
        h.settings.get('roles') as Roles,
        {
          grid: [ref(P1)],
          [`battery_meter:${BAT}`]: [ref(SOCK)],
          pv_dc: [ref(gone)],
        },
        START / 1000 + 60
      )
    );
    // As Homey answers for a device it does not have.
    const { deps } = h.shadow as unknown as {
      deps: { device(id: string): Promise<unknown> };
    };
    const known = deps.device;
    deps.device = async id => {
      if (id === gone) throw new Error('HTTP 404');
      return known(id);
    };
    h.settings.set('emsMode', 'off');
    await h.until(11);
    const check = await h.recorder.checkReplacement(SOCK, next(SOCK));
    await h.recorder.replaceDevice(SOCK, next(SOCK), check.code);
    h.settings.set('emsMode', 'live');
    h.shadow.kick();
    await h.until(15);
    expect(h.tp).toBe(2400);
    // Without the sun the plug is not judged: the check still runs.
    expect(
      readSocketChecks(h.recorder.storageHandle()!.getMeta(SOCKET_CHECK_META))
    ).not.toEqual({});
    await h.until(19);
    expect(h.errors.filter(e => /minute check failed/.test(e))).toEqual([]);
    // 5 000 + 2 438 W is over the 7 245 W: within two minutes it lets go.
    expect(h.mode).not.toBe('homey');
  }, 120_000);

  it('a full disk does not stop the guard of the group meanwhile', async () => {
    const h = new House({ frozenFrom: 25, washFrom: 45 });
    await h.start();
    await h.until(36);
    await h.replace(SOCK);
    const s = h.recorder.storageHandle()!;
    const real = s.setMeta.bind(s);
    s.setMeta = (key: string, value: string) => {
      if (key === SOCKET_CHECK_META) throw new Error('disk is full');
      real(key, value);
    };
    await h.until(50);
    const after = h.group.filter(g => g.m > 37);
    for (const g of after) {
      expect(g.w!, `minute ${g.m}`).toBeGreaterThanOrEqual(g.real - 1);
    }
    expect(h.errors.some(e => /Socket check not kept/.test(e))).toBe(true);
  }, 120_000);

  it('the new plug of the battery stood in the group list: it counts once', async () => {
    const same = new House({ frozenFrom: 25 });
    await same.start();
    await same.until(50);
    const h = new House({ frozenFrom: 25 });
    await h.start();
    h.settings.set('emsGroup', {
      shared: true,
      amps: 16,
      plugs: [WASH, next(SOCK)],
      intervene: false,
    });
    await h.until(36);
    await h.replace(SOCK);
    expect(h.settings.get('emsGroup')).toMatchObject({ plugs: [WASH] });
    await h.until(50);
    for (const g of h.group.filter(x => x.m > 36)) {
      expect(g.w!, `minute ${g.m}`).toBeGreaterThanOrEqual(g.real - 1);
      expect(g.w!, `minute ${g.m}`).toBeLessThanOrEqual(g.real + 1);
    }
    // It charges as a house in which nothing was replaced.
    expect(h.tp).toBeGreaterThan(1500);
    expect(h.tp).toBe(same.tp);
    expect(h.messages.filter(x => x.kind === 'group' && x.m > 36)).toEqual([]);
  }, 120_000);

  it('what the user corrects in the first minutes stays so after a restart', async () => {
    const h = new House({ frozenFrom: 25 });
    await h.start();
    await h.until(36);
    const before = structuredClone(h.settings.get('emsGroup'));
    const roles = structuredClone(h.settings.get('roles'));
    await h.replace(WASH);
    await h.replace(SOCK);
    await h.until(39);
    // Both were the wrong ones: the group and the task as they were.
    const set = (h.recorder as unknown as Handles).deps.settings().set;
    set('emsGroup', before);
    set('roles', roles);
    await h.until(41);
    await h.restart();
    await h.until(43);
    expect(h.settings.get('emsGroup')).toEqual(before);
    expect(h.settings.get('roles')).toEqual(roles);
  }, 120_000);

  it('the new plug got the task by hand: what was measured follows', async () => {
    const h = new House({ goneFrom: 5 });
    await h.start();
    await h.until(16);
    // Up to 0.6.3 the only way: pick the new one on tab Bronnen.
    const set = (h.recorder as unknown as Handles).deps.settings().set;
    const was = h.settings.get('roles') as Roles;
    set(
      'roles',
      applyRoles(
        was,
        {
          ...was.current,
          [`battery_meter:${BAT}`]: [
            { deviceId: next(SOCK), capability: 'measure_power' },
          ],
        },
        h.now / 1000
      )
    );
    await h.until(27);
    const { tp } = h;
    expect(tp).toBeGreaterThan(1500);
    const list = await h.recorder.checkReplacement(SOCK, null);
    expect((list as { candidates: unknown[] }).candidates[0]).toMatchObject({
      id: next(SOCK),
      hint: true,
    });
    const roles = structuredClone(h.settings.get('roles'));
    expect(await h.replace(SOCK)).toMatchObject({ ok: true, state: 'done' });
    expect(h.settings.get('roles')).toEqual(roles);
    const s = h.recorder.storageHandle()!;
    const signal = s.listSignals().filter(x => x.deviceId === next(SOCK));
    expect(signal).toHaveLength(1);
    expect(
      s.readAggregatesFor('quarter', [signal[0]!.id], 0, START / 1000)
    ).toHaveLength(21 * 96);
    // It has proved itself long ago: no check, and it charges on.
    expect(s.getMeta(SOCKET_CHECK_META) ?? '').toBe('');
    await h.until(29);
    expect(h.tp).toBe(tp);
    await h.until(40);
    expect(h.mode).toBe('homey');
    expect(h.errors).toEqual([]);
  }, 120_000);

  it('without a replacement the guard gets the plug, and asks nothing more', async () => {
    const h = new House({ washFrom: 5 });
    await h.start();
    await h.until(16);
    expect(h.tp).toBe(1450);
    const s = h.recorder.storageHandle()!;
    // The battery says something else than its plug: before 0.6.4 the group
    // guard did not look at that, and it still does not.
    const minute = async (plugW: number) => {
      const asked: string[] = [];
      await h.shadow.groupMinute(k => {
        asked.push(k);
        if (k === `${SOCK}/measure_power`) return plugW;
        if (k === `${WASH}/measure_power`) return 100;
        // Not recorded for a battery with a plug.
        if (k.endsWith(HOUSE_SIDE)) return undefined;
        return k.startsWith(BAT) ? 2400 : 500;
      });
      return { asked, w: h.shadow.groupStatus()!.reading!.groupW };
    };
    for (const meta of [null, '']) {
      if (meta !== null) s.setMeta(SOCKET_CHECK_META, meta);
      const r = await minute(7);
      expect(r.w).toBe(107);
      expect(r.asked).toEqual([
        `${WASH}/measure_power`,
        `${SOCK}/measure_power`,
        `${P1}/measure_power`,
      ]);
    }
    // A check of another plug (chosen by hand since) changes nothing either.
    const again = (): void => {
      (h.shadow as unknown as { socketChecks: undefined }).socketChecks =
        undefined;
    };
    again();
    const check = { battery: BAT };
    s.setMeta(
      SOCKET_CHECK_META,
      JSON.stringify({ 'other/measure_power': check })
    );
    expect(await minute(7)).toMatchObject({ w: 107 });
    // The same minute with the check of this plug: the higher of the two.
    again();
    s.setMeta(
      SOCKET_CHECK_META,
      JSON.stringify({ [`${SOCK}/measure_power`]: check })
    );
    const proving = await minute(7);
    expect(proving.w).toBe(2500);
    expect(proving.asked).toContain(`${BAT}/measure_power`);
    // Once it proved itself only its own check is over: the plug of another
    // battery still has to.
    again();
    const other = { battery: 'bat-2' };
    s.setMeta(
      SOCKET_CHECK_META,
      JSON.stringify({
        'other/measure_power': other,
        [`${SOCK}/measure_power`]: check,
      })
    );
    for (let i = 0; i < 4; i++) {
      await minute(2438);
      h.now += MIN;
    }
    expect(JSON.parse(s.getMeta(SOCKET_CHECK_META)!)).toEqual({
      'other/measure_power': other,
    });
    expect(await minute(7)).toMatchObject({ w: 107 });
  }, 60_000);

  it('refuses a wrong plug while the battery charges', async () => {
    const h = new House({ frozenFrom: 25, wrongSocket: 7 });
    await h.start();
    await h.until(36);
    expect(h.tp).toBeGreaterThan(1500);
    const r = await h.replace(SOCK);
    expect(r).toMatchObject({ ok: false, blocks: ['battery_differs'] });
    expect(JSON.stringify(h.settings.get('roles'))).toContain(SOCK);
  }, 120_000);
});

describe('the quiet moment', () => {
  it('waits for a run, a check and a write, and looks again after reading', async () => {
    const h = new House({ frozenFrom: 0 });
    await h.start();
    const s = h.shadow as unknown as {
      running: boolean;
      minuteBusy: boolean;
      groupBusyMs: number | null;
      reportBusy: boolean;
    };
    const order: string[] = [];
    s.running = true;
    const done = h.shadow.betweenRuns(
      () => {
        order.push('work');
        return 5;
      },
      async () => {
        order.push('read');
        // A check of the group begins while the devices are read.
        if (order.length === 1) s.groupBusyMs = h.now;
      }
    );
    const tick = async (): Promise<void> => {
      h.now += 1000;
      const t = (h as unknown as { timers: Array<{ at: number; fn(): void }> })
        .timers;
      const due = t.filter(x => x.at <= h.now && x.at < START + 60_000);
      for (const x of due) {
        t.splice(t.indexOf(x), 1);
        x.fn();
      }
      await new Promise(r => setImmediate(r));
    };
    await tick();
    expect(order).toEqual([]);
    s.running = false;
    await tick();
    expect(order).toEqual(['read']);
    await tick();
    expect(order).toEqual(['read']);
    s.groupBusyMs = null;
    s.minuteBusy = true;
    await tick();
    s.minuteBusy = false;
    s.reportBusy = true;
    await tick();
    expect(order).toEqual(['read']);
    s.reportBusy = false;
    await tick();
    await expect(done).resolves.toBe(5);
    expect(order).toEqual(['read', 'read', 'work']);
  });

  it('gives up after a minute and a half, and changes nothing', async () => {
    const h = new House({ frozenFrom: 0 });
    await h.start();
    await h.until(11);
    const before = JSON.stringify([...h.settings]);
    const s = h.shadow as unknown as { running: boolean };
    const check = await h.recorder.checkReplacement(WASH, next(WASH));
    s.running = true;
    const answer = h.recorder.replaceDevice(WASH, next(WASH), check.code);
    for (let i = 0; i < 12; i++) {
      h.now += 10_000;
      const t = (h as unknown as { timers: Array<{ at: number; fn(): void }> })
        .timers;
      for (const x of t.splice(0, t.length)) if (x.at <= h.now) x.fn();
      await new Promise(r => setImmediate(r));
    }
    await expect(answer).resolves.toEqual({ ok: false, state: 'waiting' });
    s.running = false;
    expect(JSON.stringify([...h.settings])).toBe(before);
  });

  it('does nothing when the list is not the one that was confirmed', async () => {
    const h = new House({ frozenFrom: 0 });
    await h.start();
    await h.until(11);
    const check = await h.recorder.checkReplacement(WASH, next(WASH));
    // Meanwhile the user put the machine on another plug.
    h.settings.set('appliances', { devices: { [WASH]: { parent: P1 } } });
    const before = JSON.stringify([...h.settings]);
    const r = await h.recorder.replaceDevice(WASH, next(WASH), check.code);
    expect(r).toMatchObject({ ok: false, state: 'changed' });
    expect(r.moves).toContainEqual({ k: 'behind', name: 'Netmeter' });
    expect(JSON.stringify([...h.settings])).toBe(before);
    // With the new list it does.
    const again = await h.recorder.replaceDevice(WASH, next(WASH), r.code);
    expect(again).toMatchObject({ ok: true, state: 'done' });
    // Flow cards that name the old plug mean the new one, until the old one
    // is recorded again for something else.
    expect(h.recorder.aliasOf(WASH)).toBe(next(WASH));
    expect(h.recorder.aliasOf(P1)).toBe(P1);
    expect(h.recorder.aliasOf(5)).toBe(5);
    h.settings.set('recSelection', {
      devices: { [WASH]: { name: 'x', caps: ['measure_power'] } },
    });
    expect(h.recorder.aliasOf(WASH)).toBe(WASH);
  }, 60_000);
});
