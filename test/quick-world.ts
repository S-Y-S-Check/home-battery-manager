/**
 * 0.6.9: the world of `set-world.ts` with a battery that really fills and
 * empties, minute by minute, and the presses of the card "Direct regelen".
 * Used by lib/ems/quick-shadow.test.ts.
 */
import { quickDo, type QuickAnswer, type QuickDeps } from '../lib/ems/quick';
import type { LiveCommand } from '../lib/ems/steer';
import type { DeviceSnapshot } from '../lib/webapi/devices';
import { AMS, ID, MIN, world, type Options } from './set-world';

export const local = (t: number): string =>
  new Date(t).toLocaleString('sv-SE', { timeZone: AMS }).slice(5, 16);

type Deps = {
  -readonly [
    K in 'devices' | 'device' | 'batteries' | 'battery' | 'dapPrices'
  ]: (...a: unknown[]) => unknown;
};

export interface QuickOptions extends Options {
  soc?: number;
  houseW?: number;
  capKwh?: number;
  /** What the battery lets the app wait for an answer. */
  apply?: (
    cmd: LiveCommand,
    go: () => Promise<{ ok: boolean; ms: number }>
  ) => Promise<{ ok: boolean; ms: number }>;
}

export function quickWorld(
  o: QuickOptions = {},
  set: Record<string, unknown> = {}
) {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const x = world({ mode: 'live', ...o, timers });
  for (const [k, v] of Object.entries(set)) x.settings.set(k, v);
  const cap = o.capKwh ?? 7.2;
  const house = o.houseW ?? 330;
  let real = 37;
  let dead = false;
  let soc = o.soc ?? 40;
  x.w.a.soc = Math.round(soc);
  const state = {
    /** The battery is gone from Homey. */
    away: false,
    /** There are no prices. */
    noPrices: false,
    /** Only this many quarters of prices from now on. */
    fewPrices: null as number | null,
    /** The tile of the charge is empty. */
    noSoc: false,
    /** The battery device lets no more than this through (W). */
    maxChargeW: null as number | null,
    /** What the battery takes at most at a charge (W): a pause near full. */
    takes: null as ((soc: number) => number) | null,
    /** What its tile shows, when that is not its charge (%). */
    shows: null as ((soc: number) => number) | null,
    /** After it was empty it gives nothing below this charge (%). */
    keeps: null as number | null,
    /** Its own power (the cells) goes with its plug, as on a real one. */
    cells: false,
    /** Homey cannot reach its plug, and keeps this last value (W). */
    plugAway: null as number | null,
    /** Its lower limit (%). */
    minSoc: 10,
    /** Runs in the middle of a plan run, once its devices were read. */
    during: null as (() => void) | null,
  };
  const wrap = (): void => {
    const d = (x.service as unknown as { deps: Deps }).deps;
    const devices0 = d.devices as () => Promise<DeviceSnapshot[]>;
    const see = async (): Promise<DeviceSnapshot[]> => {
      const list = await devices0();
      for (const q of list) {
        const c = q.capabilities;
        if (q.id === ID.sock) c.measure_power!.value = state.plugAway ?? real;
        if (q.id === ID.sock && state.plugAway !== null) q.available = false;
        if (q.id === ID.bat && state.cells) c.measure_power!.value = real - 37;
        if (q.id === ID.bat && state.away) q.available = false;
        if (q.id === ID.bat && state.noSoc) c.measure_battery!.value = null;
        if (q.id === ID.bat) c.battery_min_soc!.value = state.minSoc;
      }
      return list;
    };
    d.devices = async () => {
      const list = await see();
      state.during?.();
      state.during = null;
      return list;
    };
    d.device = async id => (await see()).find(q => q.id === id) ?? null;
    const batteries0 = d.batteries as () => Array<{
      available: boolean;
      mode: () => string | null;
      apply: (c: LiveCommand) => Promise<{ ok: boolean; ms: number }>;
    }>;
    d.batteries = () =>
      batteries0().map(b => ({
        ...b,
        mode: () => (state.away ? null : b.mode()),
        maxChargeW: () => state.maxChargeW,
        apply: (cmd: LiveCommand) =>
          o.apply ? o.apply(cmd, () => b.apply(cmd)) : b.apply(cmd),
      }));
    d.battery = () => (d.batteries() as unknown[])[0] ?? null;
    const dap0 = d.dapPrices;
    d.dapPrices = async () => {
      if (state.noPrices) throw new Error('no prices');
      const all = (await dap0()) as {
        prices: Array<{ slots: Array<{ time: string }> }>;
      };
      if (state.fewPrices === null) return all;
      const left = state.fewPrices;
      const from = x.w.now - (x.w.now % (15 * MIN));
      return {
        prices: all.prices.map(p => ({
          ...p,
          slots: p.slots.filter(s => Date.parse(s.time) >= from).slice(0, left),
        })),
      };
    };
  };
  wrap();
  const deps = (): QuickDeps => ({
    settings: {
      get: k => x.settings.get(k),
      set: (k, v) => void x.settings.set(k, structuredClone(v)),
      unset: k => void x.settings.delete(k),
    },
    host: x.service,
    zone: AMS,
    lang: o.language === 'en' ? 'en' : 'nl',
    now: () => x.w.now,
  });
  const log: string[] = [];
  let seen = 0;
  const tell = (): void => {
    const w = x.w.a.writes;
    for (; seen < w.length; seen++) {
      const c = w[seen]!;
      log.push(
        `${local(x.w.now)} ${c.kind === 'self' ? 'self' : `${c.watts} W`}`
      );
    }
  };
  return {
    x,
    log,
    state,
    timers,
    deps,
    press: (body: unknown): Promise<QuickAnswer> => quickDo(deps(), body),
    soc: () => soc,
    /** The battery confirms what it is told, and does nothing. */
    dead: (on: boolean): void => void (dead = on),
    /** Minutes as they go by, with a plan run every five. */
    minutes: async (n: number): Promise<void> => {
      for (let i = 0; i < n; i++) {
        const { mode, tp } = x.w.a;
        let ac = mode === 'homey' ? tp : -Math.min(800, house);
        if (ac > 0) {
          ac = Math.min(ac, soc >= 100 ? 0 : soc >= 99 ? 250 : Infinity);
          if (soc >= 97 && ac > 555) ac = 555;
          if (state.takes !== null) ac = Math.min(ac, state.takes(soc));
        }
        if ((ac < 0 && soc <= state.minSoc) || dead) ac = 0;
        if (ac < 0 && state.keeps !== null && soc < state.keeps) ac = 0;
        soc += ((ac > 0 ? ac * 0.91 : ac / 0.91) / 60_000 / cap) * 100;
        soc = Math.max(0, Math.min(100, soc));
        x.w.a.soc = Math.round(state.shows?.(soc) ?? soc);
        real = 37 + ac + (i % 3);
        x.w.p1W = Math.round(house + ac + 37 - (i % 5));
        x.w.now += MIN;
        if (Math.floor(x.w.now / MIN) % 5 === 1) await x.service.runOnce();
        const due = timers.splice(0).filter(t => t.ms === MIN);
        due.forEach(t => t.fn());
        for (let j = 0; j < 3; j++) {
          await new Promise(resolve => setImmediate(resolve));
        }
        tell();
      }
    },
    restart: (): void => {
      timers.length = 0;
      x.restart();
      wrap();
    },
  };
}
