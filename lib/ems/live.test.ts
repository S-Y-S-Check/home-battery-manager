import { describe, expect, it } from 'vitest';
import { EXEC_CONFIG } from './exec';
import { LiveSteer, type LiveBattery, type LiveRunInput } from './live';
import type { PlanResult } from './planner';
import {
  commandFor,
  execModeOf,
  interlock,
  readEmsMode,
  readSelfMode,
  standText,
  type LiveCommand,
} from './steer';
import { setTone } from './text-lang';

const Q = 900_000;
const q0 = Date.parse('2026-12-12T14:00:00Z'); // Sat 15:00 local
const CONFIG = { ...EXEC_CONFIG, liveNotBefore: 0 };

describe('steer helpers', () => {
  it('reads the switch with shadow and, since 0.4.4, no AI as defaults', () => {
    expect(readEmsMode(undefined)).toBe('shadow');
    expect(readEmsMode('live')).toBe('live');
    expect(readEmsMode('nonsense')).toBe('shadow');
    expect(readSelfMode(undefined)).toBe('self');
    expect(readSelfMode('self')).toBe('self');
    expect(readSelfMode('device')).toBe('device');
    expect(readSelfMode('nonsense')).toBe('self');
  });

  it('locks live while another steering may write', () => {
    const base = { otherSwitch: false, noOtherEms: false, batteryReady: true };
    expect(interlock(base).ok).toBe(true);
    expect(interlock({ ...base, otherSwitch: true }).ok).toBe(false);
    expect(interlock({ ...base, otherSwitch: undefined }).ok).toBe(false);
    expect(interlock({ ...base, otherSwitch: null }).ok).toBe(false);
    expect(interlock({ ...base, otherSwitch: null, noOtherEms: true }).ok).toBe(
      true
    );
    expect(interlock({ ...base, batteryReady: false }).reasons).toEqual([
      'de accu is niet verbonden',
    ]);
  });

  it('turns a decision into the battery command', () => {
    expect(commandFor({ mode: 'homey', sp: 1840 }, 'device')).toEqual({
      kind: 'power',
      watts: 1840,
    });
    expect(commandFor({ mode: 'device', sp: 0 }, 'self')).toEqual({
      kind: 'self',
      mode: 'self',
    });
    // The chosen self mode counts as the execution's "device".
    expect(execModeOf('self', 'self')).toBe('device');
    expect(execModeOf('device', 'self')).toBe('device-ai');
    expect(execModeOf('device', 'device')).toBe('device');
    expect(execModeOf('homey', 'device')).toBe('homey');
    expect(standText('homey', 0)).toBe('bewaren');
    expect(standText('homey', 1200)).toBe('laden uit het net (1.200 W)');
  });
});

/**
 * A battery that does what it is told, as the S2400 under the app: Homey
 * control at a setpoint takes setpoint + 38 W at the socket (less when
 * full), self-consumption follows the house within 1 100 W.
 */
class SimBattery implements LiveBattery {
  id = 'sim';
  m = 'homey';
  tp = 0;
  soc = 40;
  ok = true;
  writes: LiveCommand[] = [];
  mode(): string | null {
    return this.m;
  }
  targetPower(): number | null {
    return this.tp;
  }
  async apply(cmd: LiveCommand) {
    this.writes.push(cmd);
    if (!this.ok) return { ok: false, ms: 10_000, error: 'time-out' };
    if (cmd.kind === 'power') {
      this.m = 'homey';
      this.tp = cmd.watts;
    } else {
      this.m = cmd.mode;
      this.tp = 0;
    }
    return { ok: true, ms: 1200 };
  }
  socket(houseW: number): number {
    if (this.m === 'homey') return this.soc >= 100 ? 38 : this.tp + 38;
    return -Math.min(1100, houseW);
  }
}

function plan(from: number, acts: string[], soc0: number): PlanResult {
  let soc = soc0;
  return {
    safe: false,
    reason: null,
    start: from,
    n: acts.length,
    rows: acts.map((a, i) => {
      const x = /^G/.test(a) ? Number(a.slice(1)) : 0;
      soc = Math.min(100, soc + (x * 0.25 * 0.91) / 72);
      return { t: from + i * Q, a: a as never, x, soc, p: 0.3, rw: 0, dw: 0 };
    }),
    blocks: [],
    plan: null,
    ref: null,
    inp: { soc: soc0, socAgeS: 5, houseNow: 400 },
  };
}

function world(otherSwitch: boolean | null = false) {
  const bat = new SimBattery();
  const said: string[] = [];
  const fell: string[] = [];
  let shadow = 0;
  /** 0.4.27: what is kept over a restart, and a battery that is away. */
  const kept = { due: '', away: false };
  const start = () =>
    new LiveSteer({
      due: {
        read: () => kept.due,
        write: tile => void (kept.due = tile),
      },
      fellBack: r => void fell.push(r),
      battery: () => (kept.away ? null : bat),
      notify: async t => {
        said.push(t);
      },
      toShadow: () => {
        shadow++;
      },
      log: () => undefined,
      error: () => undefined,
    });
  const live = start();
  const input = (
    nowMs: number,
    p: PlanResult,
    over: Partial<LiveRunInput> = {}
  ): LiveRunInput => {
    const house = 400;
    const sock = bat.socket(house);
    return {
      nowMs,
      plan: p,
      config: CONFIG,
      selfMode: 'device',
      soc: bat.soc,
      dataAgeS: 5,
      p1W: house + sock,
      socketW: sock,
      pvW: 0,
      otherSwitch,
      noOtherEms: false,
      ...over,
    };
  };
  return { bat, said, fell, live, input, shadow: () => shadow, kept, start };
}

describe('LiveSteer (with a simulated battery)', () => {
  it('0.6.9: another mode chosen while a run is at work: no order any more', async () => {
    let left = false;
    const bat = new SimBattery();
    bat.m = 'device';
    const live = new LiveSteer({
      battery: () => bat,
      notify: async () => undefined,
      toShadow: () => undefined,
      left: () => left,
      log: () => undefined,
      error: () => undefined,
    });
    const w = world();
    const at = (n: number) => q0 + n * Q + 90_000;
    await live.run(w.input(at(0), plan(q0, ['SELF', 'G2400'], 40)));
    expect(bat.writes).toEqual([]); // the plan asks nothing yet
    const next = w.input(at(1), plan(q0 + Q, ['G2400', 'G2400'], 40));
    left = true;
    expect(await live.run(next)).toEqual({ record: null, note: null });
    expect(bat.writes).toEqual([]);
    left = false;
    await live.run(next);
    expect(bat.writes).toEqual([{ kind: 'power', watts: 2400 }]);
  });

  it('refuses while the switch of the scripts is on, and writes nothing', async () => {
    const w = world(true);
    const out = await w.live.run(w.input(q0 + 90_000, plan(q0, ['G2400'], 40)));
    expect(out.record).toBeNull();
    expect(out.note).toMatch(/^live geweigerd/);
    expect(w.bat.writes).toEqual([]);
    expect(w.shadow()).toBe(1);
    expect(w.fell).toHaveLength(1);
    expect(w.said[0]).toMatch(
      /^Live kan nu niet aan: de andere sturing staat aan/
    );
  });

  it('M194: in the short tone it says until when, with the same order', async () => {
    const times = (n: number, a: string): string[] => Array<string>(n).fill(a);
    const said = async (
      acts: string[],
      tone: 'short' | 'plain' = 'short',
      soc = 40
    ) => {
      setTone(tone);
      const w = world();
      w.bat.m = 'device';
      await w.live.run(w.input(q0 + 90_000, plan(q0, acts, soc)));
      setTone('plain');
      return [w.said[0], w.bat.writes] as const;
    };
    const acts = [...times(4, 'G2400'), ...times(4, 'SELF')];
    const order = [{ kind: 'power', watts: 2400 }];
    expect(await said(acts)).toEqual([
      '15:01 – De accu laadt tot 16:00: 2.400 W uit het net.',
      order,
    ]);
    const plain = await said(acts, 'plain');
    expect(plain[0]).not.toContain('16:00');
    expect(plain[1]).toEqual(order);
    // Full before the plan stops: until then, not until the plan says else.
    expect((await said([...times(12, 'G2400'), 'SELF'], 'short', 85))[0]).toBe(
      '15:01 – De accu laadt tot 15:30: 2.400 W uit het net.'
    );
    // Tomorrow, at a time today has as well; and later than that: no time.
    const hold = async (n: number) =>
      (await said([...times(n, 'HOLD'), 'SELF']))[0];
    expect(await hold(96 + 4)).toBe(
      '15:01 – De accu bewaart zijn lading tot morgen 16:00.'
    );
    expect(await hold(96 * 2)).toBe('15:01 – De accu bewaart zijn lading.');
  });

  it('charges, keeps the setpoint within the quarter, then self-consumption', async () => {
    const w = world();
    w.bat.m = 'device';
    const charge = plan(q0, ['G2400', 'G2400', 'SELF', 'SELF'], 40);
    const r1 = await w.live.run(w.input(q0 + 90_000, charge));
    expect(r1.record).toMatchObject({ lv: 1, m: 'H', why: 'Q' });
    expect(w.bat.writes).toEqual([{ kind: 'power', watts: 2400 }]);
    expect(w.said[0]).toMatch(
      new RegExp(
        String.raw`^15:01 – De accu laadt nu met 2.400 W uit het net\. Daarvoor hielp hij het huis \(NOM\)\.$`
      )
    );
    // 5 min later, same plan: nothing to write.
    await w.live.run(w.input(q0 + 390_000, charge));
    expect(w.bat.writes).toHaveLength(1);
    // Every 5 minutes on; two quarters later: self-consumption, as the AI
    // (default). (A gap of more than 15 min would make the guard fall back.)
    for (let t = q0 + 690_000; t <= q0 + 2 * Q + 90_000; t += 300_000) {
      await w.live.run(w.input(t, charge));
    }
    expect(w.bat.writes.at(-1)).toEqual({ kind: 'self', mode: 'device' });
    expect(w.said.at(-1)).toMatch(
      /– De accu helpt nu het huis \(NOM\)\. Het laden uit het net \(.*\) is gestopt\.$/
    );
  });

  it('writes self-consumption without AI when chosen, and sees it as done', async () => {
    const w = world();
    w.bat.m = 'homey';
    const self = plan(q0, ['SELF', 'SELF'], 40);
    await w.live.run(w.input(q0 + 90_000, self, { selfMode: 'self' }));
    expect(w.bat.writes).toEqual([{ kind: 'self', mode: 'self' }]);
    await w.live.run(w.input(q0 + 390_000, self, { selfMode: 'self' }));
    expect(w.bat.writes).toHaveLength(1);
  });

  it('falls back to self-consumption and to shadow when the guard trips', async () => {
    const w = world();
    w.bat.m = 'device';
    const charge = plan(q0, ['G1200', 'G1200', 'G1200'], 40);
    await w.live.run(w.input(q0 + 90_000, charge));
    expect(w.bat.m).toBe('homey');
    // The battery data are 5 minutes old: the guard falls back at once.
    const out = await w.live.run(
      w.input(q0 + 390_000, charge, { dataAgeS: 300 })
    );
    expect(out.note).toBe(
      'terugval: de app kreeg al 5 minuten geen nieuwe gegevens van de accu'
    );
    expect(w.bat.writes.at(-1)).toEqual({ kind: 'self', mode: 'device' });
    expect(w.shadow()).toBe(1);
    expect(w.live.isActive()).toBe(false);
    expect(w.said.at(-1)).toMatch(
      /^\d\d:\d\d – Live is gestopt: .*De accu helpt nu zelf het huis/
    );
    // The flow trigger fires with the reason (for a push message).
    expect(w.fell).toEqual([
      'de app kreeg al 5 minuten geen nieuwe gegevens van de accu',
    ]);
    // 0.4.27: it says where to switch Live on again.
    expect(w.said.at(-1)).toMatch(/Zet Live dan weer aan op tab Sturing/);
  });

  it("0.6.9: filling up in the sun is no fault; a real one is said with Homey's time", async () => {
    const run = async (soc: number, timeZone: string): Promise<string[]> => {
      const w = world();
      w.bat.m = 'device';
      for (let t = q0 + 90_000; t < q0 + 2 * Q; t += 300_000) {
        await w.live.run(
          w.input(t, plan(q0, ['SELF', 'SELF'], soc), {
            config: { ...CONFIG, timeZone },
            soc,
            p1W: -1500,
            socketW: 593,
          })
        );
      }
      return w.said.filter(x =>
        /volgt de slimme meter niet|oorzaak ligt dus niet bij het plan/i.test(x)
      );
    };
    expect(await run(97, 'Europe/Amsterdam')).toEqual([]);
    const nl = await run(60, 'Europe/Amsterdam');
    const uk = await run(60, 'Europe/London');
    expect(nl).toHaveLength(1);
    expect(uk).toHaveLength(1);
    const times = (x: string): string[] => x.match(/\d\d:\d\d/g) ?? [];
    expect(times(nl[0]!)).toHaveLength(2);
    const minutes = (hm: string): number =>
      Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
    times(nl[0]!).forEach((hm, i) =>
      expect((minutes(hm) - minutes(times(uk[0]!)[i]!) + 1440) % 1440).toBe(60)
    );
  });

  it('0.4.27: says what the battery does now, for a plan that starts from it', async () => {
    const w = world();
    w.bat.m = 'device';
    expect(w.live.currentAction(40)).toBeUndefined();
    const charge = plan(q0, ['G1800', 'HOLD'], 40);
    await w.live.run(w.input(q0 + 90_000, charge));
    expect(w.live.currentAction(40)).toBe('G1800');
    expect(w.live.currentAction(99)).toBe('G1800');
    expect(w.live.currentAction(100)).toBe('HOLD');
    await w.live.handBack(q0 + 390_000, 'device');
    expect(w.live.currentAction(40)).toBeUndefined();
  });

  it('0.4.27: a discharge block that reaches the limit stands still, without a fall back', async () => {
    const w = world();
    w.bat.m = 'device';
    w.bat.soc = 12;
    const acts = ['D800', 'D800', 'D800', 'D800'];
    for (let t = q0 + 90_000; t < q0 + 4 * Q; t += 300_000) {
      const out = await w.live.run(
        w.input(t, plan(q0, acts, w.bat.soc), {
          config: { ...CONFIG, disMaxW: 800 },
        })
      );
      expect(out.note).toBeNull();
      // Two runs of discharging, then the battery is at its limit of 10 %.
      if (t >= q0 + 390_000) w.bat.soc = 10;
    }
    expect(w.live.isActive()).toBe(true);
    expect(w.bat.writes).toEqual([
      { kind: 'power', watts: -800 },
      { kind: 'power', watts: 0 },
    ]);
    expect(w.fell).toEqual([]);
  });

  it('0.4.27: a battery that gives less than asked is a warning, not a fall back', async () => {
    const w = world();
    w.bat.m = 'device';
    w.bat.soc = 60;
    const acts = ['D1100', 'D1100', 'D1100'];
    for (let t = q0 + 90_000; t < q0 + 2 * Q; t += 300_000) {
      await w.live.run(
        w.input(t, plan(q0, acts, 60), {
          // Its own limit in the app of the battery: 800 W.
          ...(t > q0 + 90_000 ? { socketW: -800, p1W: -400 } : {}),
          config: { ...CONFIG, disMaxW: 1100 },
        })
      );
    }
    expect(w.live.isActive()).toBe(true);
    expect(w.said.filter(x => /Let op: /.test(x))).toHaveLength(1);
    expect(w.said.at(-1)).toMatch(
      /Let op: sinds \d\d:\d\d levert de accu 800 W in plaats van 1\.100 W/
    );
  });

  it('stops charging within the minute on overload, until the next quarter', async () => {
    const w = world();
    w.bat.m = 'device';
    const charge = plan(q0, ['G2400', 'G2400', 'G2400'], 40);
    await w.live.run(w.input(q0 + 90_000, charge));
    // House − roof 5 000 W while charging 2 400 W: 7 438 W expected.
    const fast = await w.live.minute({
      nowMs: q0 + 180_000,
      p1W: 5000 + 2438,
      socketW: 2438,
      selfMode: 'device',
      config: CONFIG,
    });
    expect(fast?.est).toBe(7437);
    expect(w.bat.writes.at(-1)).toEqual({ kind: 'self', mode: 'device' });
    expect(w.said.at(-1)).toMatch(
      /Te veel stroom uit het net: de app verwacht 7,4 kW/
    );
    // The next plan run in the same quarter keeps self-consumption (F).
    const r = await w.live.run(w.input(q0 + 390_000, charge));
    expect(r.record).toMatchObject({ m: 'D', why: 'F' });
    // The next quarter charges again.
    const r2 = await w.live.run(w.input(q0 + Q + 90_000, charge));
    expect(r2.record).toMatchObject({ m: 'H', why: 'Q' });
  });

  // The overload stop came after the last run of a quarter: the first run of
  // the next one took it for somebody else and skipped that quarter.
  it('its own overload stop just before a new quarter is nobody else', async () => {
    const w = world();
    w.bat.m = 'device';
    const charge = plan(q0, ['G2400', 'G2400', 'G2400'], 40);
    await w.live.run(w.input(q0 + 90_000, charge));
    const fast = await w.live.minute({
      nowMs: q0 + Q - 60_000,
      p1W: 5000 + 2438,
      socketW: 2438,
      selfMode: 'device',
      config: CONFIG,
    });
    expect(fast).not.toBeNull();
    const r = await w.live.run(w.input(q0 + Q + 90_000, charge));
    expect(r.record).toMatchObject({ m: 'H', why: 'Q' });
    expect(w.said.some(x => /iemand anders/.test(x))).toBe(false);
    // Somebody else later on is still seen.
    w.bat.m = 'device';
    const r2 = await w.live.run(w.input(q0 + Q + 390_000, charge));
    expect(r2.record).toMatchObject({ why: 'X' });
  });

  // 23-12-2026: a battery at 0 % with a fault its own answers do not show.
  it('a battery at 0 % that hardly charges: an hour, then self-consumption', async () => {
    const night = async (takes: (min: number) => number) => {
      const w = world();
      w.bat.m = 'device';
      w.bat.soc = 0;
      const p = plan(q0, Array<string>(8).fill('G2400'), 0);
      let min = 1;
      for (; min <= 116 && w.shadow() === 0; min += 5) {
        const at = q0 + min * 60_000;
        // It does what it was told some time ago, but only this much of it.
        const socketW = w.bat.m === 'homey' ? takes(min) : 38;
        await w.live.run(w.input(at, p, { socketW, p1W: 400 + socketW }));
      }
      return { w, min: min - 5 };
    };
    const bad = await night(() => 230);
    expect(bad.w.shadow()).toBe(1);
    // Asked at 15:11, seen to be slow at 15:16; an hour later it is over.
    expect(bad.min).toBe(76);
    expect(bad.w.bat.writes.at(-1)).toEqual({ kind: 'self', mode: 'device' });
    expect(bad.w.said.at(-1)).toMatch(
      /Live is gestopt: de accu laadt al langer dan een uur bijna niet: 230 W .*Kijk in de app van de fabrikant of de accu een storing heeft\. De accu helpt nu zelf het huis \(NOM\) en de app rekent alleen mee \(Schaduw\)/
    );
    // Slow for 40 minutes, then as asked: Live goes on.
    const slow = await night(min => (min < 40 ? 230 : 2438));
    expect(slow.w.shadow()).toBe(0);
    expect(slow.w.bat.m).toBe('homey');
    // Nothing at all: as before, within minutes.
    expect((await night(() => 38)).min).toBe(26);
  });

  it('goes to the safe state without a plan, and hands back on leaving', async () => {
    const w = world();
    w.bat.m = 'device';
    await w.live.run(w.input(q0 + 90_000, plan(q0, ['G600', 'G600'], 40)));
    await w.live.runWithoutPlan(q0 + 390_000, 'device', CONFIG);
    expect(w.bat.writes.at(-1)).toEqual({ kind: 'self', mode: 'device' });
    expect(w.live.isActive()).toBe(true);
    await w.live.handBack(q0 + 600_000, 'device');
    expect(w.live.isActive()).toBe(false);
    expect(w.said.at(-1)).toMatch(/De app stuurt de accu niet meer/);
    // Not active: handing back again does nothing.
    const n = w.bat.writes.length;
    await w.live.handBack(q0 + 700_000, 'device');
    expect(w.bat.writes).toHaveLength(n);
  });

  it('says so when the battery does not confirm, and tries again', async () => {
    const w = world();
    w.bat.m = 'device';
    w.bat.ok = false;
    const charge = plan(q0, ['G1800', 'G1800'], 40);
    const r = await w.live.run(w.input(q0 + 90_000, charge));
    expect(r.record).toMatchObject({ ok: 0, err: 'time-out' });
    expect(w.said.at(-1)).toMatch(/lukte niet \(melding: time-out\)/);
    w.bat.ok = true;
    await w.live.run(w.input(q0 + 390_000, charge));
    expect(w.bat.writes).toHaveLength(2);
    expect(w.bat.writes.at(-1)!.kind).toBe('power');
    expect(w.bat.m).toBe('homey');
  });

  it('waits, without stopping, while the battery is briefly away', async () => {
    const said: string[] = [];
    let shadow = 0;
    const live = new LiveSteer({
      battery: () => null,
      notify: async t => void said.push(t),
      toShadow: () => void shadow++,
      log: () => undefined,
      error: () => undefined,
    });
    const out = await live.run({
      nowMs: q0 + 90_000,
      plan: plan(q0, ['G1200'], 40),
      config: CONFIG,
      selfMode: 'device',
      soc: 40,
      dataAgeS: 5,
      p1W: 400,
      socketW: 0,
      pvW: 0,
      otherSwitch: false,
      noOtherEms: false,
    });
    expect(out.note).toBe('live wacht: de accu is niet verbonden');
    expect(shadow).toBe(0);
    expect(said).toEqual([]);
  });

  it('after a restart (NUC back-up) it carries on without needless writes', async () => {
    const w = world();
    // The battery is already charging at 2 400 W from before the restart.
    w.bat.m = 'homey';
    w.bat.tp = 2400;
    const charge = plan(q0, ['G2400', 'G2400'], 40);
    const r = await w.live.run(w.input(q0 + 90_000, charge));
    expect(r.record).toMatchObject({ m: 'H', sp: 2400, why: 'Q' });
    expect(w.bat.writes).toEqual([]);
    expect(w.said).toEqual([]);
  });

  it('keeps full: from 97 % the charge step itself, all the way', async () => {
    const w = world();
    w.bat.m = 'device';
    w.bat.soc = 98;
    const top = plan(q0, ['G1200', 'G1200'], 98);
    const r = await w.live.run(w.input(q0 + 90_000, top));
    expect(r.record).toMatchObject({ m: 'H', sp: 1200, how: 'vol houden' });
    // Later in the quarter: the same setpoint, nothing written.
    await w.live.run(w.input(q0 + 390_000, top));
    expect(w.bat.writes).toEqual([{ kind: 'power', watts: 1200 }]);
  });

  it('a day in the simulator: one write per change, no flapping', async () => {
    const w = world();
    w.bat.m = 'device';
    // 15:00–17:00: charge two quarters, hold two, then self-consumption.
    const acts = [
      'G2400',
      'G2400',
      'HOLD',
      'HOLD',
      'SELF',
      'SELF',
      'SELF',
      'SELF',
    ];
    for (let k = 0; k < 8 * 3; k++) {
      const t = q0 + k * 300_000 + 90_000;
      const qStart = t - (t % Q);
      const p = plan(qStart, acts.slice((qStart - q0) / Q), w.bat.soc);
      await w.live.run(w.input(t, p));
    }
    expect(w.bat.writes).toEqual([
      { kind: 'power', watts: 2400 },
      { kind: 'power', watts: 0 },
      { kind: 'self', mode: 'device' },
    ]);
    expect(w.said).toHaveLength(3);
  });

  it('keeps charging under the ceiling of the group guard (0.4.17)', async () => {
    const w = world();
    w.bat.m = 'device';
    const charge = plan(q0, ['G2400', 'G2400', 'G2400'], 40);
    await w.live.run(w.input(q0 + 90_000, charge));
    expect(w.bat.tp).toBe(2400);
    // The washing machine heats on the same group: ceiling 1 150 W at once.
    expect(await w.live.setGroupCap(1150)).toBe(true);
    expect(w.bat.writes.at(-1)).toEqual({ kind: 'power', watts: 1150 });
    // The next plan run keeps it (reason K), without writing it again.
    const n = w.bat.writes.length;
    const r = await w.live.run(w.input(q0 + 390_000, charge));
    expect(r.record).toMatchObject({ m: 'H', sp: 1150, why: 'K' });
    expect(w.bat.writes).toHaveLength(n);
    // A lower ceiling lowers at once; hold at 0 W.
    expect(await w.live.setGroupCap(0)).toBe(true);
    expect(w.bat.tp).toBe(0);
    // A ceiling above the setpoint writes nothing.
    expect(await w.live.setGroupCap(2000)).toBeNull();
    // Lifted: the next plan run charges as planned again.
    await w.live.setGroupCap(null);
    const r2 = await w.live.run(w.input(q0 + Q + 90_000, charge));
    expect(r2.record).toMatchObject({ m: 'H', sp: 2400 });
    expect(w.bat.tp).toBe(2400);
  });

  it('caps a new charge setpoint of a plan run under a ceiling already on', async () => {
    const w = world();
    w.bat.m = 'device';
    await w.live.run(w.input(q0 + 90_000, plan(q0, ['SELF', 'SELF'], 40)));
    await w.live.setGroupCap(800);
    const r = await w.live.run(
      w.input(q0 + Q + 90_000, plan(q0 + Q, ['G2400', 'G2400'], 40))
    );
    expect(r.record).toMatchObject({ m: 'H', sp: 800, why: 'K' });
    expect(w.bat.writes.at(-1)).toEqual({ kind: 'power', watts: 800 });
  });

  describe('0.4.27: a battery that does not confirm', () => {
    /** Live has the battery on `act`, confirmed. */
    async function on(act: string) {
      const w = world();
      w.bat.m = 'device';
      await w.live.run(w.input(q0 + 90_000, plan(q0, [act, act], 40)));
      return w;
    }
    const at = (k: number): number => q0 + 90_000 + k * 300_000;

    it('keeps trying a switch, and says so at most once an hour', async () => {
      const w = await on('HOLD');
      w.bat.ok = false;
      const self = plan(q0, ['HOLD', 'SELF', 'SELF', 'SELF', 'SELF'], 40);
      await w.live.run(w.input(at(3), self));
      await w.live.run(w.input(at(4), self));
      expect(w.bat.writes.slice(1)).toEqual([
        { kind: 'self', mode: 'device' },
        { kind: 'self', mode: 'device' },
      ]);
      expect(w.said.filter(t => /lukte niet/.test(t))).toHaveLength(1);
      expect(w.said.at(-1)).toMatch(/probeert het elke 5 minuten opnieuw\.$/);
      // The battery stayed on hold, so the guard sees it, falls back and
      // goes on trying to hand it back.
      await w.live.run(w.input(at(5), self));
      await w.live.run(w.input(at(6), self));
      expect(w.live.isActive()).toBe(false);
      expect(w.said.at(-1)).toMatch(
        /Live is gestopt: .* De accu terugzetten op zelfconsumptie lukte niet\. De app probeert/
      );
      expect(w.live.isDue()).toBe(true);
      w.bat.ok = true;
      await w.live.handBack(at(7), 'device');
      expect(w.bat.m).toBe('device');
      expect(w.live.isDue()).toBe(false);
    });

    it('writes again after a lost answer, also when the tile looks right', async () => {
      const w = await on('SELF');
      w.bat.ok = false; // it may charge now, unconfirmed
      await w.live.run(w.input(at(3), plan(q0 + Q, ['G2400'], 40)));
      expect(w.bat.writes.at(-1)).toMatchObject({ kind: 'power' });
      w.bat.ok = true;
      await w.live.run(w.input(at(4), plan(q0 + Q, ['SELF'], 40)));
      expect(w.bat.writes.at(-1)).toEqual({ kind: 'self', mode: 'device' });
      const n = w.bat.writes.length;
      await w.live.run(w.input(at(5), plan(q0 + Q, ['SELF'], 40)));
      expect(w.bat.writes).toHaveLength(n);
    });

    it('Live off with the battery away: handed back when it returns', async () => {
      const w = await on('G2400');
      w.kept.away = true;
      await w.live.handBack(at(1), 'self');
      expect(w.said.at(-1)).toBe(
        `De app stuurt de accu niet meer, maar de accu is nu niet bereikbaar. Zodra hij terug is, zet de app hem op zelfconsumptie.`
      );
      const n = w.said.length;
      await w.live.handBack(at(2), 'self');
      expect(w.said).toHaveLength(n);
      w.kept.away = false;
      await w.live.handBack(at(3), 'self');
      expect(w.bat.m).toBe('self');
      expect(w.said.at(-1)).toBe(
        `De app stuurt de accu niet meer. De accu helpt nu zelf het huis (NOM, zonder AI).`
      );
      // Once is enough.
      w.bat.writes = [];
      await w.live.handBack(at(4), 'self');
      expect(w.bat.writes).toEqual([]);
    });

    it('a battery already on self-consumption is owed nothing while it is away', async () => {
      const w = await on('HOLD');
      await w.live.run(w.input(at(3), plan(q0 + Q, ['SELF'], 40)));
      w.kept.away = true;
      await w.live.handBack(at(4), 'self');
      expect(w.live.isDue()).toBe(false);
      expect(w.said.at(-1)).toMatch(
        /niet meer\. De accu helpt nu zelf het huis/
      );
    });

    it('leaves the battery alone when someone else took over meanwhile', async () => {
      for (const [m, tp] of [
        ['device', 0],
        ['homey', 600],
      ] as const) {
        const w = await on('G2400');
        w.bat.ok = false;
        await w.live.handBack(at(1), 'self');
        w.bat.ok = true;
        w.bat.m = m;
        w.bat.tp = tp;
        w.bat.writes = [];
        await w.live.handBack(at(2), 'self');
        expect(w.bat.writes).toEqual([]);
        expect(w.live.isDue()).toBe(false);
      }
    });

    it('a restart while Live, then Shadow: handed back by the new process', async () => {
      const w = await on('G2400');
      expect(w.kept.due).toMatch(/^homey\/2\d\d0$/);
      const after = w.start();
      expect(after.isDue()).toBe(true);
      await after.handBack(at(1), 'self');
      expect(w.bat.m).toBe('self');
      expect(w.kept.due).toBe('');
      // And nothing after a restart with nothing to hand back.
      w.bat.writes = [];
      w.bat.m = 'homey'; // the user's own choice
      await w.start().handBack(at(2), 'self');
      expect(w.bat.writes).toEqual([]);
    });

    it('without a database only the tile tells: Homey control is handed back', async () => {
      const w = await on('G2400');
      const blind = new LiveSteer({
        battery: () => w.bat,
        due: { read: () => null, write: () => undefined },
        notify: async () => undefined,
        toShadow: () => undefined,
        log: () => undefined,
        error: () => undefined,
      });
      expect(blind.isDue()).toBe(false);
      await blind.handBack(at(1), 'self', true);
      expect(w.bat.m).toBe('self');
      w.bat.writes = [];
      await blind.handBack(at(2), 'self', true);
      expect(w.bat.writes).toEqual([]);
    });

    it('0.6.9: heldW: what the battery may still hold, until it confirmed the hand-back', async () => {
      expect(world().live.heldW()).toBeNull(); // nothing asked yet
      const w = await on('G2400');
      expect(w.live.heldW()).toBe(2400);
      // Out of reach, or the app started again: it keeps that order.
      w.kept.away = true;
      expect(w.live.heldW()).toBe(2400);
      expect(w.start().heldW()).toBe(2400);
      w.kept.away = false;
      // The hand-back without an answer: not sure that it stopped.
      w.bat.ok = false;
      await w.live.runWithoutPlan(at(1), 'self', CONFIG);
      expect(w.live.heldW()).toBe(2400);
      w.bat.ok = true;
      await w.live.runWithoutPlan(at(2), 'self', CONFIG);
      expect(w.live.heldW()).toBeNull();
      // Holding is no charging; a charge that got no answer may be one.
      const h = await on('HOLD');
      expect(h.live.heldW()).toBe(0);
      h.bat.ok = false;
      await h.live.run(h.input(at(3), plan(q0 + Q, ['G2400'], 40)));
      expect(h.bat.writes.at(-1)).toMatchObject({ kind: 'power' });
      expect(h.bat.tp).toBe(0); // the tile does not show it
      expect(h.live.heldW()).toBe(2400);
      // No database yet: the tile alone.
      const blind = new LiveSteer({
        battery: () => w.bat,
        due: { read: () => null, write: () => undefined },
        notify: async () => undefined,
        toShadow: () => undefined,
        log: () => undefined,
        error: () => undefined,
      });
      expect(blind.heldW()).toBeNull();
      w.bat.m = 'homey';
      w.bat.tp = 900;
      expect(blind.heldW()).toBe(900);
    });

    it('a restart while Live goes on as it was, and still owes the battery', async () => {
      const w = await on('G2400');
      w.kept.due = '';
      const after = w.start();
      w.bat.writes = [];
      await after.run(w.input(at(1), plan(q0, ['G2400', 'G2400'], 40)));
      expect(w.bat.writes).toEqual([]);
      expect(w.kept.due).toBe(`homey/${w.bat.tp}`);
    });

    it('the other steering switched on: handed back once, not again', async () => {
      const w = await on('G2400');
      w.bat.ok = false;
      await w.live.run(
        w.input(at(1), plan(q0, ['G2400'], 40), { otherSwitch: true })
      );
      expect(w.said.at(-1)).toMatch(/^Live is gestopt, .* lukte niet; kijk in/);
      w.bat.ok = true;
      w.bat.writes = [];
      await w.live.handBack(at(2), 'self');
      expect(w.bat.writes).toEqual([]);
    });

    it('a ceiling that fails is written again; after Live it is gone', async () => {
      const w = await on('G2400');
      w.bat.ok = false;
      expect(await w.live.setGroupCap(1150)).toBe(false);
      expect(w.bat.tp).toBeGreaterThan(2000);
      w.bat.ok = true;
      expect(await w.live.setGroupCap(1150)).toBe(true);
      expect(w.bat.tp).toBe(1150);
      expect(await w.live.setGroupCap(1150)).toBeNull();
      // The battery does not follow it: once more on request.
      expect(await w.live.setGroupCap(1150, true)).toBe(true);
      expect(w.bat.writes.at(-1)).toEqual({ kind: 'power', watts: 1150 });
      await w.live.handBack(at(1), 'self');
      await w.live.run(w.input(at(3), plan(q0 + Q, ['G2400'], 40)));
      expect(w.bat.tp).toBeGreaterThan(2000);
    });
  });
});
