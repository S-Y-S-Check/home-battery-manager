/**
 * 0.6.7 (M8): a house with a roof and one battery under Live, to try "store
 * the sun while holding" (lib/ems/sun-hold.ts) over whole days. Steps of 10
 * s; the plan runs every 5 minutes and the look comes every minute, as in the
 * app. The battery follows a command after `delayS`; on self-consumption it
 * keeps the meter near zero, also from a roof surplus, WHICH IS AN ASSUMPTION:
 * that has not been measured on a real one.
 */
import { EXEC_CONFIG } from '../lib/ems/exec';
import { LiveSteer, type LiveBattery } from '../lib/ems/live';
import type { PlanResult } from '../lib/ems/planner';
import { localTime } from '../lib/ems/planner';
import type { LiveCommand, SelfMode } from '../lib/ems/steer';
import { sunHoldNow, sunQuarters } from '../lib/ems/sun-hold';
import { SunHoldRun } from '../lib/ems/sun-hold-run';

export const MIN = 60_000;
export const Q = 900_000;
const STEP = 10_000;
const ZONE = 'Europe/Amsterdam';
const OWN = 37;

/**
 * `unsaid`: done and read back so, but the answer never came. `unseen`: a
 * battery that cannot be read back answers, and does nothing.
 */
export type Fate =
  'ok' | 'lost' | 'silent' | 'late' | 'unread' | 'unsaid' | 'unseen';

export interface SunWorldOptions {
  /** The option; a function for one that is switched during the day. */
  on: boolean | ((ms: number) => boolean);
  startMs: number;
  endMs: number;
  /** W, by the moment. */
  roof: (ms: number) => number;
  house: (ms: number) => number;
  dc?: (ms: number) => number;
  /** The plan per quarter start; `HOLD` when absent. */
  plan?: (quarterMs: number) => string;
  soc: number;
  reserve?: number;
  delayS?: number | ((write: number) => number);
  fate?: (write: number, cmd: LiveCommand) => Fate;
  /** The app stands still between these moments, and starts anew after. */
  restart?: [number, number];
  /** Live is switched off from here. */
  liveOffMs?: number;
  selfMode?: SelfMode;
  /** The battery on self-consumption takes no roof surplus. */
  deaf?: boolean;
  /** The grid meter shows this instead (null: gone); undefined: real. */
  p1Seen?: (ms: number, real: number) => number | null | undefined;
  /** The battery's plug shows this instead; undefined: real. */
  plugSeen?: (ms: number, real: number) => number | undefined;
  dataAgeS?: (ms: number) => number;
  /** From here the look of every minute does not come any more. */
  blindMs?: number;
  room?: (ms: number, batteryW: number) => number | null;
  seed?: number;
}

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export async function runSun(o: SunWorldOptions) {
  const rand = rng(o.seed ?? 1);
  const reserve = o.reserve ?? 10;
  const config = { ...EXEC_CONFIG, liveNotBefore: 0, tradeFloorPct: reserve };
  let now = o.startMs;
  let kwh = (o.soc / 100) * 7.2;
  /** What the battery does, and what it was told but does not do yet. */
  let real: LiveCommand = { kind: 'power', watts: 0 };
  const coming: Array<{ at: number; cmd: LiveCommand }> = [];
  let tile = { m: 'homey', tp: 0 };
  let held: { at: number; ok: boolean | null } | null = null;
  const writes: Array<{ at: number; cmd: LiveCommand; fate: Fate }> = [];
  const said: string[] = [];
  const meta = new Map<string, string>();
  const metaWrites: Array<[string, string]> = [];
  let due = '';
  let mode = 'live';
  let up = true;
  let batteryW = OWN;
  let p1 = 0;
  const selfMode = o.selfMode ?? 'self';

  const battery: LiveBattery = {
    id: 'sim',
    mode: () => tile.m,
    targetPower: () => tile.tp,
    holds: since => (held === null || held.at < since ? null : held.ok),
    async apply(cmd) {
      const n = writes.length;
      const fate = o.fate?.(n, cmd) ?? 'ok';
      writes.push({ at: now, cmd, fate });
      const delay =
        typeof o.delayS === 'function' ? o.delayS(n) : (o.delayS ?? 45);
      if (fate !== 'lost' && fate !== 'silent' && fate !== 'unseen') {
        coming.push({ at: now + delay * 1000, cmd });
      }
      held = {
        at: now,
        ok:
          fate === 'silent' || fate === 'lost'
            ? false
            : fate === 'late' || fate === 'unread' || fate === 'unseen'
              ? null
              : true,
      };
      if (fate === 'lost' || fate === 'late' || fate === 'unsaid') {
        return { ok: false, ms: 30_000 };
      }
      tile =
        cmd.kind === 'self'
          ? { m: cmd.mode, tp: 0 }
          : { m: 'homey', tp: cmd.watts };
      return { ok: true, ms: 800 };
    },
  };
  const store = {
    getMeta: (k: string) => meta.get(k) ?? null,
    setMeta: (k: string, v: string) => {
      metaWrites.push([k, v]);
      meta.set(k, v);
    },
  };
  const errors: unknown[] = [];
  const make = () => {
    const sun = new SunHoldRun({
      store: () => store,
      error: (...a) => void errors.push(a),
    });
    const live = new LiveSteer({
      sun,
      store: () => store,
      battery: () => battery,
      notify: async t => void said.push(t),
      toShadow: () => void (mode = 'shadow'),
      due: { read: () => due, write: t => void (due = t) },
      log: () => undefined,
      error: () => undefined,
    });
    return { sun, live, plan: null as null | { at: number; q: number[] } };
  };
  let app = make();
  const isOn = (): boolean => (typeof o.on === 'function' ? o.on(now) : o.on);
  const soc = (): number => Math.round((kwh / 7.2) * 100);
  const age = (): number => o.dataAgeS?.(now) ?? 5;
  const seen = (): number | null => {
    const v = o.p1Seen?.(now, p1);
    return v === undefined ? p1 : v;
  };
  const plug = (): number => o.plugSeen?.(now, batteryW) ?? batteryW;
  const out = {
    exportKwh: 0,
    importKwh: 0,
    /** Given to the house while the plan held. */
    wrongKwh: 0,
    storedKwh: 0,
    lowest: o.soc,
    /** Self-consumption while the plan held and the option was off. */
    records: [] as unknown[],
    /** Per minute: the grid (W), the socket (W) and the phase. */
    trace: [] as Array<{ at: number; p1: number; w: number; phase: string }>,
  };

  const planRun = async (): Promise<void> => {
    if (o.liveOffMs !== undefined && now >= o.liveOffMs) mode = 'shadow';
    if (mode !== 'live') {
      if (app.live.isActive() || app.live.isDue()) {
        await app.live.handBack(now, selfMode);
      }
      if (app.sun.phase() !== 'idle') app.sun.over('live', now);
      return;
    }
    const q0 = now - (now % Q);
    const rows = Array.from({ length: 40 }, (_, i) => {
      const t = q0 + i * Q;
      const a = o.plan?.(t) ?? 'HOLD';
      const x = /^G/.test(a) ? Number(a.slice(1)) : 0;
      return { t, a, x, soc: soc() + x / 100, p: 0.3, rw: 0, dw: 0 };
    });
    const plan = {
      safe: false,
      reason: null,
      start: q0,
      n: rows.length,
      rows,
      blocks: [],
      plan: null,
      ref: null,
      inp: { soc: soc(), socAgeS: 5, houseNow: 300 },
    } as unknown as PlanResult;
    app.plan = isOn() ? { at: now, q: sunQuarters(rows) } : null;
    const r = await app.live.run({
      nowMs: now,
      plan,
      config,
      selfMode,
      soc: soc(),
      dataAgeS: age(),
      p1W: seen(),
      socketW: plug(),
      pvW: o.dc?.(now) ?? 0,
      otherSwitch: false,
      noOtherEms: false,
      ...(app.plan === null ? {} : { sun: { quarters: app.plan.q } }),
    });
    out.records.push(r.record);
  };
  const minute = async (): Promise<void> => {
    if (!app.live.isActive()) return;
    const base = { nowMs: now, p1W: seen(), socketW: plug(), selfMode };
    await app.live.minute({ ...base, config });
    if (!isOn() && !app.sun.busy()) return;
    if (o.blindMs !== undefined && now >= o.blindMs) return;
    await app.live.sunMinute({
      selfMode,
      timeZone: ZONE,
      look: {
        nowMs: now,
        date: localTime(now, ZONE).date,
        enabled: isOn(),
        hold: sunHoldNow(now, app.plan?.at ?? null, app.plan?.q ?? []),
        p1W: base.p1W,
        p1AgeS: 1,
        socketW: base.socketW,
        socketAgeS: 1,
        ownW: config.ownW,
        soc: soc(),
        dataAgeS: age(),
        maxSoc: 100,
        floorPct: reserve,
        roomW: o.room?.(now, batteryW) ?? null,
      },
    });
  };

  for (; now < o.endMs; now += STEP) {
    while (coming.length > 0 && coming[0]!.at <= now) {
      real = coming.shift()!.cmd;
    }
    const noise = (rand() - 0.5) * 12;
    const net = o.house(now) + noise - o.roof(now);
    const dc = kwh >= 7.2 ? 0 : (o.dc?.(now) ?? 0);
    let w: number;
    if (real.kind === 'power') w = real.watts;
    else {
      w = Math.max(-1100, Math.min(2400, -net));
      if (o.deaf && w > 0) w = 0;
    }
    if (w > 0 && kwh >= 7.2) w = 0;
    if (w < 0 && kwh <= 0.72) w = -Math.min(-w, dc);
    batteryW = w + (w >= 0 ? OWN : 0);
    p1 = Math.round((net + batteryW) * 10) / 10;
    const h = STEP / 3_600_000;
    kwh += ((w > 0 ? w * 0.91 : w / 0.91) + dc * 0.95) * (h / 1000);
    kwh = Math.max(0, Math.min(7.2, kwh));
    out.lowest = Math.min(out.lowest, (kwh / 7.2) * 100);
    out.exportKwh += (Math.max(0, -p1) * h) / 1000;
    out.importKwh += (Math.max(0, p1) * h) / 1000;
    const act = o.plan?.(now - (now % Q)) ?? 'HOLD';
    if (act === 'HOLD') {
      out.wrongKwh += (Math.max(0, -w) * h) / 1000;
      out.storedKwh += (Math.max(0, w) * h) / 1000;
    }
    const down =
      o.restart !== undefined && now >= o.restart[0] && now < o.restart[1];
    if (down) up = false;
    else {
      if (!up) {
        up = true;
        app = make();
      }
      if (now % (5 * MIN) === 90_000) await planRun();
      if (now % MIN === 20_000) {
        await minute();
        out.trace.push({ at: now, p1, w, phase: app.sun.phase() });
      }
    }
  }
  const at = writes.map(x => x.at);
  return {
    ...out,
    writes,
    said,
    meta,
    metaWrites,
    due,
    tile,
    errors,
    mode,
    soc: (kwh / 7.2) * 100,
    view: app.sun.view(true, false, now)!,
    phase: app.sun.phase(),
    active: app.live.isActive(),
    /** The most writes within one hour. */
    busiest: Math.max(
      0,
      ...at.map(t => at.filter(x => x >= t && x < t + 60 * MIN).length)
    ),
  };
}

/** Local noon of a day in spring, and the sun of a clear one (0–1). */
export const SPRING = Date.parse('2027-04-10T10:40:00Z');
export const clear = (ms: number): number => {
  const h = (ms - SPRING) / 3_600_000;
  return Math.abs(h) >= 6.5 ? 0 : Math.cos((h / 6.5) * (Math.PI / 2)) ** 1.3;
};
/** A house: 250 W, cooking and a kettle now and then. */
export const house = (ms: number): number => {
  const m = Math.floor(ms / MIN) % 1440;
  return (
    250 +
    (m % 17 < 4 ? 90 : 0) +
    (m % 190 < 4 ? 1950 : 0) +
    (m > 930 && m < 970 ? 1500 : 0)
  );
};
