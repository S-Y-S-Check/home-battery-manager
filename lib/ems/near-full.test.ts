import { describe, expect, it } from 'vitest';
import { quickWorld } from '../../test/quick-world';
import { EXEC_CONFIG, type ExecState } from './exec';
import {
  guardCheck,
  NEAR_FULL_SOC,
  type GuardInput,
  type GuardState,
} from './guard';
import { LiveSteer, type LiveBattery, type LiveRunInput } from './live';
import { NEAR_FULL_LEAST } from './near-full';
import type { PlanResult } from './planner';
import type { LiveCommand } from './steer';

/**
 * 0.6.9 (owner, 23-12-2026: "Echt vol moet ook echt vol zijn. Dus liever
 * langer doorladen dan een fout of te kort laden"): nearly full a battery may
 * pause while it is asked to charge. The guard called that a deviation below
 * 97 %, and Live ended after about 15 minutes.
 */

const MIN = 60_000;
const Q = 15 * MIN;
const T0 = Date.parse('2026-12-24T03:00:00Z');

function exec(at: number, sp: number): ExecState {
  return {
    src: 'B',
    t: new Date(at - 5 * MIN).toISOString(),
    q: at - (at % Q),
    mode: 'homey',
    sp,
    a: sp > 0 ? 'G2400' : sp < 0 ? `D${-sp}` : 'HOLD',
    live: true,
  };
}
type Look = {
  soc: number | null;
  w: number;
  sp?: number;
  pv?: number | null;
  near?: boolean;
};
/** Looks 5 minutes apart: the first that ends Live (index), and the last. */
function looks(list: Look[]) {
  let state: GuardState | null = null;
  let trip: number | null = null;
  let last: ReturnType<typeof guardCheck> | null = null;
  const warned: string[] = [];
  list.forEach((l, k) => {
    const nowMs = T0 + k * 5 * MIN;
    const input: GuardInput = {
      nowMs,
      exec: exec(nowMs, l.sp ?? 2400),
      plan: { createdMs: nowMs, safe: false, reason: null },
      battery: { mode: 'homey', soc: l.soc, dataAgeS: 5 },
      emsOn: true,
      p1W: 400 + l.w,
      socketW: l.w,
      protect: true,
      nearFull: l.near ?? true,
      pvW: l.pv ?? null,
    };
    last = guardCheck(input, state);
    state = last.state;
    warned.push(...last.warnings);
    if (last.trip) trip ??= k;
  });
  return { trip, last: last!, warned };
}
const same = (n: number, l: Look): Look[] => Array.from({ length: n }, () => l);

describe('guard: a battery that is charged and nearly full', () => {
  it.each([90, 91, 93, 96, 97, 99])(
    'takes nothing at %s percent: no deviation, however long',
    soc => {
      const r = looks(same(30, { soc, w: 36 }));
      expect(r.trip).toBeNull();
      expect(r.last.problems).toEqual([]);
      expect(r.warned).toEqual([]);
    }
  );

  it('takes little: nothing is said about the cold either', () => {
    const r = looks(same(30, { soc: 92, w: 420 }));
    expect(r.trip).toBeNull();
    expect(r.warned).toEqual([]);
  });

  it.each([50, 80, 88, 89])('at %s percent it still is one', soc => {
    expect(looks(same(5, { soc, w: 36 })).trip).toBe(2);
  });

  it('delivers while it is asked to charge: still a deviation', () => {
    for (const soc of [90, 94, 96]) {
      expect(looks(same(5, { soc, w: -300 })).trip).toBe(2);
      expect(looks(same(5, { soc, w: -300, pv: 100 })).trip).toBe(2);
      // It only passes the power of its own panels on.
      expect(looks(same(5, { soc, w: -300, pv: 320 })).trip).toBeNull();
    }
  });

  it('charges more than asked, or while it should hold: still a deviation', () => {
    expect(looks(same(5, { soc: 93, w: 2400, sp: 600 })).trip).toBe(2);
    expect(looks(same(5, { soc: 93, w: 600, sp: 0 })).trip).toBe(2);
    expect(looks(same(5, { soc: 93, w: 36, sp: -800 })).trip).toBe(2);
  });

  it('an unknown charge counts as nearly full after it was seen there', () => {
    for (const none of [null, 0, Number.NaN]) {
      const seen = [...same(2, { soc: 93, w: 36 }), { soc: none, w: 36 }];
      expect(looks([...seen, ...same(20, seen[2]!)]).trip).toBeNull();
      expect(looks([...seen, ...same(9, { soc: none, w: -300 })]).trip).toBe(5);
      // Never seen there.
      expect(looks(same(30, { soc: none, w: 36 })).trip).toBe(2);
      // Emptied since, while its charge was not known.
      const used = [
        ...same(2, { soc: 93, w: 36 }),
        ...same(3, { soc: none, w: -800, sp: -838 }),
        ...same(9, { soc: none, w: 36 }),
      ];
      expect(looks(used).trip).toBe(7);
    }
  });

  it('full, a rest of the app itself, and a charge again: still full', () => {
    // 24-12-2026, attack 2: at 05:26 0 W, at 05:31 2400 W, at 05:46 Shadow.
    for (const soc of [null, 0, 89]) {
      const list = [
        ...same(2, { soc: 100, w: 36 }),
        ...same(3, { soc, w: 36, sp: 0 }),
        ...same(20, { soc, w: 36 }),
      ];
      expect(looks(list).trip).toBeNull();
    }
  });

  it('the shown % may fall back in the same charge, not to anything', () => {
    const up = same(2, { soc: NEAR_FULL_SOC, w: 36 });
    for (const soc of [89, 85, NEAR_FULL_LEAST]) {
      expect(looks([...up, ...same(20, { soc, w: 36 })]).trip).toBeNull();
      expect(looks([...up, ...same(20, { soc, w: 190 })]).trip).toBeNull();
      expect(looks([...up, ...same(9, { soc, w: -300 })]).trip).toBe(4);
      // The house used some of it since: another charge.
      const used = same(2, { soc, w: -800, sp: -838 });
      expect(looks([...up, ...used, ...same(9, { soc, w: 36 })]).trip).toBe(6);
    }
    const low = { soc: NEAR_FULL_LEAST - 1, w: 36 };
    expect(looks([...up, ...same(20, low)]).trip).toBe(4);
  });

  it('without `nearFull` it is the script', () => {
    expect(looks(same(5, { soc: 93, w: 36, near: false })).trip).toBe(2);
  });
});

/** Near full it takes what the S2400 took, and it pauses at `pauseAt`. */
class Battery implements LiveBattery {
  id = 'sim';
  m = 'self';
  tp = 0;
  soc = 80;
  /** What its tile shows, when that is not its charge. */
  shown: number | null = null;
  pausedMin = 0;
  writes: LiveCommand[] = [];
  constructor(
    readonly pauseAt: number,
    readonly pauseMin: number
  ) {}
  mode = () => this.m;
  targetPower = () => this.tp;
  shownSoc = () => this.shown ?? Math.min(99, Math.round(this.soc));
  async apply(cmd: LiveCommand) {
    this.writes.push(cmd);
    this.m = cmd.kind === 'power' ? 'homey' : cmd.mode;
    this.tp = cmd.kind === 'power' ? cmd.watts : 0;
    return { ok: true, ms: 1200 };
  }
  /** One minute; the socket (W). */
  minute(): number {
    let w = this.m === 'homey' ? this.tp : 0;
    if (w > 0) {
      const s = this.soc;
      w = Math.min(w, s >= 100 ? 0 : s >= 99 ? 300 : s >= 97 ? 590 : w);
      if (s >= this.pauseAt && this.pausedMin < this.pauseMin) {
        this.pausedMin++;
        w = 0;
      }
    }
    this.soc = Math.min(100, this.soc + (w * 0.91) / 60 / 72);
    return Math.round(w) + 38;
  }
}

/** A plan that charges for `n` quarters in all. */
function plan(at: number, end: number, soc0: number): PlanResult {
  const from = at - (at % Q);
  let soc = soc0;
  const rows = Array.from({ length: 24 }, (_, i) => {
    const t = from + i * Q;
    const charges = t < end && soc < 100;
    if (charges) soc = Math.min(100, soc + (soc >= 97 ? 1.8 : 7.6));
    const a = charges ? 'G2400' : 'HOLD';
    return { t, a, x: charges ? 2400 : 0, soc, p: 0.2, rw: 0, dw: 0 };
  });
  return {
    safe: false,
    reason: null,
    start: from,
    n: rows.length,
    rows: rows as PlanResult['rows'],
    blocks: [],
    plan: null,
    ref: null,
    inp: { soc: soc0, socAgeS: 5, houseNow: 300 },
  };
}

describe('Live charges on to a real 100 %', () => {
  it.each([
    [90, 45],
    [93, 60],
    [96, 90],
    [99, 30],
  ])('a pause at %i percent, %i minutes long', async (pauseAt, pauseMin) => {
    const b = new Battery(pauseAt, pauseMin);
    let shadow = 0;
    const live = new LiveSteer({
      battery: () => b,
      notify: async () => undefined,
      toShadow: () => void shadow++,
      log: () => undefined,
      error: () => undefined,
    });
    const end = T0 + 4 * 60 * MIN;
    let sock = 38;
    let full: number | null = null;
    for (let m = 1; m < 240; m++) {
      const now = T0 + m * MIN;
      if (m % 5 === 1) {
        // Measured on 4 and 7-12-2026: it shows 100 % when it stops by itself.
        const soc = b.soc >= 100 ? 100 : Math.min(99, Math.round(b.soc));
        const input: LiveRunInput = {
          nowMs: now,
          plan: plan(now, end, soc),
          config: { ...EXEC_CONFIG, liveNotBefore: 0 },
          selfMode: 'self',
          soc,
          dataAgeS: 5,
          p1W: 300 + sock,
          socketW: sock,
          pvW: 0,
          otherSwitch: false,
          noOtherEms: false,
        };
        await live.run(input);
        // Never a hold, nor self-consumption, before it is full.
        if (soc < 100) {
          expect(b.tp, `${soc} % at minute ${m}`).toBeGreaterThan(0);
        }
      }
      sock = b.minute();
      if (b.soc >= 100) full ??= m;
    }
    expect(b.pausedMin).toBe(pauseMin);
    expect(full).not.toBeNull();
    expect(shadow).toBe(0);
    expect(live.isActive()).toBe(true);
  });
});

describe('nearly full seen between two runs', () => {
  it('90 % for a minute, 89 % at the next run, and a pause: Live stays on', async () => {
    const play = async (seen: boolean) => {
      const b = new Battery(90, 300);
      b.soc = 89;
      let shadow = 0;
      const live = new LiveSteer({
        battery: () => b,
        notify: async () => undefined,
        toShadow: () => void shadow++,
        log: () => undefined,
        error: () => undefined,
      });
      const config = { ...EXEC_CONFIG, liveNotBefore: 0 };
      let sock = 38;
      for (let m = 1; m < 60; m++) {
        const now = T0 + m * MIN;
        // The tile shows 90 % at one minute only, none of a plan run.
        b.shown = seen && m === 8 ? 90 : 89;
        if (m % 5 === 1) {
          await live.run({
            ...{ nowMs: now, plan: plan(now, T0 + 4 * 60 * MIN, 89), config },
            ...{ selfMode: 'self', soc: 89, dataAgeS: 5, p1W: 300 + sock },
            ...{ socketW: sock, pvW: 0, otherSwitch: false, noOtherEms: false },
          });
        } else {
          await live.minute({
            ...{ nowMs: now, p1W: 300 + sock, socketW: sock },
            ...{ selfMode: 'self', config },
          });
        }
        sock = b.minute();
        if (m > 9) sock = 38;
      }
      return shadow;
    };
    expect(await play(true)).toBe(0);
    expect(await play(false)).toBeGreaterThan(0);
  });
});

describe('the plan service near the end of a charge', () => {
  const at0 = (hm: string): number => Date.parse(`2026-12-05T${hm}:00+01:00`);
  const days = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
  const CHARGE = {
    emsSchedule: {
      base: 'hold',
      blocks: [
        {
          days,
          from: '00:15',
          to: '04:00',
          action: { kind: 'charge', w: 2400 },
        },
      ],
    },
  };
  /** Charging, and shown at `from` or more. */
  const at = async (from: number) => {
    const a = quickWorld({ soc: from - 6 }, CHARGE);
    for (let i = 0; i < 60 && a.x.w.a.soc < from; i++) await a.minutes(5);
    expect(a.x.w.a.soc).toBeGreaterThanOrEqual(from);
    expect(a.x.w.a.tp).toBeGreaterThan(0);
    return a;
  };

  it('the charge is not known for half an hour: it charges on', async () => {
    const a = await at(91);
    a.state.noSoc = true;
    for (let i = 0; i < 6; i++) {
      await a.minutes(5);
      expect(a.x.w.a.mode).toBe('homey');
      expect(a.x.w.a.tp).toBeGreaterThan(0);
    }
    expect(a.x.settings.get('emsMode')).toBe('live');
    // It went on with what was read last.
    expect(a.x.service.status().plan!.inp.soc).toBeGreaterThanOrEqual(90);
  }, 60_000);

  it('full, and then its charge is not known for an hour: Live stays on', async () => {
    const a = await at(97);
    while (a.soc() < 100) await a.minutes(1);
    await a.minutes(6);
    a.state.noSoc = true;
    const n = a.log.length;
    await a.minutes(60);
    expect(a.x.settings.get('emsMode')).toBe('live');
    expect(a.x.said.filter(([k]) => k === 'problem')).toEqual([]);
    // It rests on what was read last: no charge and rest in turn.
    expect(a.log.slice(n).length).toBeLessThanOrEqual(1);
    a.state.noSoc = false;
    await a.minutes(10);
    expect(a.x.settings.get('emsMode')).toBe('live');
  }, 60_000);

  it('“Laad vannacht” goes on when the shown % fell back in a pause', async () => {
    const a = quickWorld({ soc: 75 });
    await a.minutes(6);
    const r = await a.press({ do: 'charge' });
    expect(r.ok).toBe(true);
    const block = () =>
      (a.x.settings.get('emsTonight') as { block: { to: string } } | null)
        ?.block.to;
    const end = block()!;
    for (let i = 0; i < 400 && a.soc() < 92; i++) await a.minutes(1);
    expect(a.soc()).toBeGreaterThanOrEqual(92);
    await a.minutes(6);
    // It pauses, and shows 89 % from now on.
    a.state.takes = () => 0;
    a.state.shows = () => 89;
    const past = () => a.x.w.now >= at0(end) + 20 * MIN;
    for (let i = 0; i < 400 && !past(); i++) await a.minutes(1);
    expect(a.x.settings.get('emsMode')).toBe('live');
    expect(block()! > end).toBe(true);
    expect(a.x.w.a.tp).toBeGreaterThan(0);
  }, 60_000);

  it('before that an unknown charge is what it was: an empty tile reads as 0', async () => {
    const a = await at(60);
    a.state.noSoc = true;
    await a.minutes(5);
    expect(a.x.service.status().plan!.inp.soc).toBe(0);
  }, 60_000);
});
