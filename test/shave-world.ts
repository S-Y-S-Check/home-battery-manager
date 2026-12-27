/**
 * Peak shaving (lib/ems/peak-shave.ts): a house with one battery under Live,
 * with the app's own planner, over hours or days. Steps of 5 s; the plan runs
 * every 5 minutes and the looks come every minute, as in the app. The battery
 * follows a command after `lagS`, and its plug tells it `plugLagS` later than
 * the grid meter does. Nothing of a real battery or meter is used.
 */
import { EXEC_CONFIG } from '../lib/ems/exec';
import {
  groupStep,
  type GroupResult,
  type GroupSettings,
  type GroupState,
} from '../lib/ems/group-guard';
import { LiveSteer, type LiveBattery } from '../lib/ems/live';
import { readShave, shaveRoom, type ShaveLook } from '../lib/ems/peak-shave';
import { PeakShaveRun } from '../lib/ems/peak-shave-run';
import {
  localTime,
  PLAN_B_CONFIG,
  planB,
  type PlanResult,
} from '../lib/ems/planner';
import type { BlockAction } from '../lib/ems/schedule';
import type { LiveCommand } from '../lib/ems/steer';
import { sunHoldNow, sunQuarters } from '../lib/ems/sun-hold';
import { rng } from './sun-world';

export const MIN = 60_000;
export const Q = 900_000;
const STEP = 5_000;
const ZONE = 'Europe/Amsterdam';
const OWN = 37;
export { rng };

export type Fate = 'ok' | 'lost' | 'late' | 'silent';

export interface ShaveWorldOptions {
  /** Peak shaving: off without it; `help`: also on paper while holding. */
  limitW?: number | ((ms: number) => number | null);
  help?: boolean;
  /** Neither the option nor its state is there at all (as before it). */
  absent?: boolean;
  startMs: number;
  endMs: number;
  /** W, by the moment, without the battery. */
  house: (ms: number) => number;
  /** The price per quarter (€). */
  price: (quarterMs: number) => number;
  usualW?: number;
  soc: number;
  reserve?: number;
  lagS?: number | ((write: number) => number);
  plugLagS?: number;
  fate?: (write: number) => Fate;
  /** What the user fixed, by the quarter. */
  fixed?: (quarterMs: number) => BlockAction | null;
  /** A machine on the battery's own group (W); then the group is guarded. */
  machine?: (ms: number) => number;
  p1Seen?: (ms: number, real: number) => number | null | undefined;
  plugSeen?: (ms: number, real: number) => number | null | undefined;
  /** The app stands still between these moments, and starts anew after. */
  restart?: [number, number];
  /** Someone else puts the battery on self-consumption at this moment. */
  handMs?: number;
  /** The cold: the battery takes no more than this (W). */
  coldW?: number;
  seed?: number;
}

export async function runShave(o: ShaveWorldOptions) {
  const rand = rng(o.seed ?? 1);
  const reserve = o.reserve ?? 10;
  const config = {
    ...EXEC_CONFIG,
    liveNotBefore: 0,
    tradeFloorPct: reserve,
    disMaxW: 1100,
  };
  let now = o.startMs;
  let kwh = (o.soc / 100) * 7.2;
  let real: LiveCommand = { kind: 'power', watts: 0 };
  let coming: Array<{ at: number; cmd: LiveCommand }> = [];
  let tile = { m: 'homey', tp: 0 };
  const writes: Array<{ at: number; cmd: LiveCommand; fate: Fate }> = [];
  const said: string[] = [];
  const over: Array<{ at: number; w: number }> = [];
  const meta = new Map<string, string>();
  let due = '';
  let mode = 'live';
  const errors: unknown[] = [];

  const battery: LiveBattery = {
    id: 'sim',
    mode: () => tile.m,
    targetPower: () => tile.tp,
    async apply(cmd) {
      const n = writes.length;
      const fate = o.fate?.(n) ?? 'ok';
      writes.push({ at: now, cmd, fate });
      const lag = typeof o.lagS === 'function' ? o.lagS(n) : (o.lagS ?? 40);
      if (fate === 'ok' || fate === 'late') {
        const at = now + lag * 1000;
        coming = [...coming.filter(c => c.at <= at), { at, cmd }];
      }
      if (fate === 'lost' || fate === 'late') return { ok: false, ms: 30_000 };
      tile =
        cmd.kind === 'self'
          ? { m: cmd.mode, tp: 0 }
          : { m: 'homey', tp: cmd.watts };
      return { ok: true, ms: 800 };
    },
  };
  const store = {
    getMeta: (k: string) => meta.get(k) ?? null,
    setMeta: (k: string, v: string) => void meta.set(k, v),
  };
  const quiet = { log: () => undefined, error: () => undefined };
  /** The same steering without the limit, on a battery that only listens. */
  const twinOf = () => {
    let its = { ...tile };
    return new LiveSteer({
      battery: () => ({
        id: 'twin',
        mode: () => its.m,
        targetPower: () => its.tp,
        async apply(cmd) {
          its =
            cmd.kind === 'self'
              ? { m: cmd.mode, tp: 0 }
              : { m: 'homey', tp: cmd.watts };
          return { ok: true, ms: 1 };
        },
      }),
      notify: async () => undefined,
      toShadow: () => undefined,
      ...quiet,
    });
  };
  const make = () => {
    const shave = new PeakShaveRun({
      store: () => store,
      error: (...a) => void errors.push(a),
    });
    return {
      shave,
      twin: twinOf(),
      live: new LiveSteer({
        ...(o.absent ? {} : { shave }),
        store: () => store,
        battery: () => battery,
        notify: async t => void said.push(t),
        toShadow: () => void (mode = 'shadow'),
        due: { read: () => due, write: t => void (due = t) },
        ...quiet,
      }),
      plan: null as null | { at: number; holds: number[]; fixed: number[] },
      group: null as GroupState | null,
      view: null as GroupResult | null,
    };
  };
  let app = make();
  let up = true;
  let batteryW = OWN;
  let p1 = 0;
  const seen: number[] = [];
  const limit = (): number | null => {
    const v = typeof o.limitW === 'function' ? o.limitW(now) : o.limitW;
    return v ?? null;
  };
  const settings = () => {
    const w = limit();
    const all: Record<string, unknown> = {
      emsShave: w !== null,
      emsShaveW: w ?? 3000,
      emsShaveHelp: o.help === true,
    };
    return readShave(k => all[k]);
  };
  const soc = (): number => Math.round((kwh / 7.2) * 100);
  const grid = (): number | null => {
    const v = o.p1Seen?.(now, p1);
    return v === undefined ? p1 : v;
  };
  const plug = (): number | null => {
    const lag = Math.round(((o.plugLagS ?? 10) * 1000) / STEP);
    const w = seen[Math.max(0, seen.length - 1 - lag)] ?? batteryW;
    const v = o.plugSeen?.(now, w);
    return v === undefined ? w : v;
  };
  const out = {
    importKwh: 0,
    chargedKwh: 0,
    costEur: 0,
    lowest: o.soc,
    /** The highest mean of a quarter on the meter (W). */
    topQuarterW: 0,
    /** Runs that asked more than the same steering without the limit. */
    higher: [] as Array<{ at: number; w: number; twin: number }>,
    /** Over the limit while the battery charges (Wh). */
    overWh: 0,
    records: [] as unknown[],
    /** Per minute: the meter, the battery, what was asked and the ceiling. */
    trace: [] as Array<{
      at: number;
      p1: number;
      house: number;
      w: number;
      asked: number;
      want: number;
      cap: number | null;
    }>,
  };
  const quarters = new Map<number, number[]>();
  const usual = o.usualW ?? 330;
  const profile = {
    werkdag: Array<number>(96).fill(usual),
    weekend: Array<number>(96).fill(usual),
  };

  const planRun = async (): Promise<void> => {
    if (mode !== 'live') return;
    const q0 = now - (now % Q);
    const n = 96;
    const at = Array.from({ length: n }, (_, i) => q0 + i * Q);
    const fixed = at.map(t => o.fixed?.(t) ?? null);
    const set = settings();
    const sock = plug();
    const p = grid();
    const start = app.live.currentAction(soc());
    const plan: PlanResult = planB(
      {
        nowMs: now,
        prices: at.map(o.price),
        roofW: at.map(() => 0),
        dcW: at.map(() => 0),
        profile,
        socPct: soc(),
        socAgeMs: 5000,
        houseNowW: p === null || sock === null ? null : p - sock,
        devMinSocPct: 10,
        ...(fixed.some(x => x !== null) ? { constraints: fixed } : {}),
        ...(start === undefined ? {} : { startAction: start }),
        ...(set.on ? { shaveRoomW: w => shaveRoom(set.limitW, w) } : {}),
      },
      { ...PLAN_B_CONFIG, noodSoc: reserve / 100 }
    );
    app.plan = set.on
      ? {
          at: now,
          holds: sunQuarters(plan.rows, fixed),
          fixed: at.filter((_, i) => fixed[i]?.kind === 'charge'),
        }
      : null;
    const input = {
      nowMs: now,
      plan,
      config,
      selfMode: 'self' as const,
      soc: soc(),
      dataAgeS: 5,
      p1W: p,
      socketW: sock,
      pvW: 0,
      otherSwitch: false,
      noOtherEms: true,
    };
    const r = await app.live.run({
      ...input,
      ...(app.plan === null
        ? {}
        : { shave: { limitW: set.limitW, fixed: app.plan.fixed } }),
    });
    out.records.push(r.record);
    if (o.handMs === undefined) {
      const own = (await app.twin.run(input)).record;
      if (r.record && own && r.record.sp > Math.max(0, own.sp)) {
        out.higher.push({ at: now, w: r.record.sp, twin: own.sp });
      }
    }
  };

  const guard = async (): Promise<void> => {
    if (o.machine === undefined) return;
    const group: GroupSettings = {
      shared: true,
      amps: 16,
      plugs: ['m'],
      intervene: false,
    };
    const live = app.live.isActive() && app.live.powerW() !== null;
    const r = groupStep(
      {
        nowMs: now,
        hmOf: ms => localTime(ms, ZONE).hm,
        settings: group,
        batteryW: plug(),
        batteryName: 'plug',
        plugs: [{ id: 'm', name: 'Machine', w: o.machine(now) }],
        p1W: grid(),
        others: { withValue: 0, total: 0 },
        mayAct: live,
        fullW: config.spMaxW,
        wasW: null,
      },
      app.group
    );
    app.group = r.state;
    app.view = r;
    if (r.message !== null) said.push(r.message);
    if (!app.live.isActive()) return;
    const { cap } = r.state;
    const again = r.action?.kind === 'cap' && r.action.again === true;
    await app.live.setGroupCap(cap === null ? null : cap.w, again);
    await app.twin.setGroupCap(cap === null ? null : cap.w);
  };

  const minute = async (): Promise<void> => {
    if (!app.live.isActive()) return;
    const base = { nowMs: now, p1W: grid(), socketW: plug() };
    await app.live.minute({ ...base, selfMode: 'self', config });
    const set = settings();
    if (o.absent || (!set.on && !app.shave.busy())) return;
    const seenNow = app.live.shaveSeen();
    const look: ShaveLook = {
      ...base,
      ...seenNow,
      on: set.on,
      limitW: set.limitW,
      date: localTime(now, ZONE).date,
      p1AgeS: 1,
      socketAgeS: 1,
      ownW: config.ownW,
      paper: false,
      help: set.help,
      hold:
        seenNow.hold &&
        sunHoldNow(now, app.plan?.at ?? null, app.plan?.holds ?? []) !== 'no',
      soc: soc(),
      dataAgeS: 5,
      floorPct: reserve,
      giveW: config.disMaxW,
      capKwh: 7.2,
      etaD: 0.91,
      groupOk:
        o.machine === undefined ||
        (app.group?.cap === null &&
          (app.view?.reading.othersW ?? 9999) <= 16 * 230 - 200),
      sunSwitches: 0,
    };
    const { capW, again, overW } = app.shave.look(look);
    if (overW !== null) over.push({ at: now, w: overW });
    await app.live.setShaveCap(capW, now, again);
  };

  for (; now < o.endMs; now += STEP) {
    while (coming.length > 0 && coming[0]!.at <= now) {
      real = coming.shift()!.cmd;
    }
    if (o.handMs !== undefined && now === o.handMs) {
      tile = { m: 'self', tp: 0 };
      real = { kind: 'self', mode: 'self' };
    }
    const net = o.house(now) + (o.machine?.(now) ?? 0) + (rand() - 0.5) * 30;
    let w =
      real.kind === 'power'
        ? real.watts
        : Math.max(-1100, Math.min(2400, -net));
    if (w > 0) w = kwh >= 7.2 ? 0 : Math.min(w, o.coldW ?? w);
    if (w < 0 && kwh <= 0.72) w = 0;
    batteryW = Math.round(w + (w >= 0 ? OWN : 0) + (w > 0 ? rand() * 8 : 0));
    seen.push(batteryW);
    if (seen.length > 200) seen.splice(0, 100);
    p1 = Math.round(net + batteryW);
    const h = STEP / 3_600_000;
    kwh += (w > 0 ? w * 0.91 : w / 0.91) * (h / 1000);
    kwh = Math.max(0, Math.min(7.2, kwh));
    out.lowest = Math.min(out.lowest, (kwh / 7.2) * 100);
    out.importKwh += (Math.max(0, p1) * h) / 1000;
    out.chargedKwh += (Math.max(0, w) * h) / 1000;
    const q0 = now - (now % Q);
    out.costEur += (p1 * h * o.price(q0)) / 1000;
    const list = quarters.get(q0) ?? [];
    if (list.length === 0) quarters.set(q0, list);
    list.push(p1);
    const lim = limit();
    if (lim !== null && w > 100) out.overWh += Math.max(0, p1 - lim) * h;
    const down =
      o.restart !== undefined && now >= o.restart[0] && now < o.restart[1];
    if (down) {
      up = false;
      continue;
    }
    if (!up) {
      up = true;
      app = make();
    }
    if (now % (5 * MIN) === 90_000) await planRun();
    if (now % MIN === 40_000) await guard();
    if (now % MIN === 20_000) {
      await minute();
      const s = app.live.shaveSeen();
      out.trace.push({
        at: now,
        p1,
        house: Math.round(net),
        w: Math.round(w),
        asked: tile.m === 'homey' ? tile.tp : 0,
        want: s.wantW,
        cap: app.shave.view(settings(), MORE)?.cap?.w ?? null,
      });
    }
  }
  for (const list of quarters.values()) {
    if (list.length < 170) continue;
    const mean = list.reduce((a, b) => a + b, 0) / list.length;
    out.topQuarterW = Math.max(out.topQuarterW, Math.round(mean));
  }
  return {
    ...out,
    writes,
    said,
    over,
    meta,
    due,
    tile,
    mode,
    errors,
    soc: (kwh / 7.2) * 100,
    active: app.live.isActive(),
    view: app.shave.view({ ...settings(), on: true }, MORE)!,
  };
}

const MORE = {
  blocked: false,
  paper: false,
  usualW: 330,
  fullW: 2400,
  giveW: 1100,
};
