import { describe, expect, it } from 'vitest';
import {
  SimBattery,
  SimHouse,
  type SimBatteryOptions,
} from '../../test/sim/house-sim';
import {
  expectFrom,
  LEAD_MIN_MS,
  nextWrites,
  splitSet,
  type MemberTarget,
  type SetMember,
  type SetMemory,
  type SetWant,
} from './battery-set';

/**
 * 0.5.6: the split and the choice of the lead (`battery-set.ts`)
 * against the house model with several batteries on one meter
 * (`test/sim/house-sim.ts`). The model's regulation numbers are
 * assumptions: these tests show what the app's logic does with batteries
 * that behave like the model, not how a real battery behaves. Nothing here
 * is wired to Live: in 0.5.6 the app steers one battery.
 */

const battery = (
  id: string,
  over: Partial<SimBatteryOptions> = {}
): SimBattery =>
  new SimBattery({
    id,
    capKwh: 7.2,
    socPct: 60,
    minSocPct: 10,
    maxChargeW: 2400,
    maxDischargeW: 1100,
    etaC: 0.91,
    etaD: 0.91,
    ...over,
  });

const member = (b: SimBattery): SetMember => ({
  id: b.id,
  name: b.id,
  stack: 1,
  capKwh: 7.2,
  chargeMaxW: 2400,
  dischargeMaxW: 1100,
  socPct: b.socPct,
  minSocPct: 10,
  maxSocPct: 100,
  dataAgeS: 5,
  mode: b.mode(),
  targetW: b.targetPower(),
  acW: b.acW,
  available: b.mode() !== null,
});

/**
 * The app as a later version would run it: every 5 minutes an order split
 * over the batteries, every minute the next writes in the safe order.
 */
async function drive(
  house: SimHouse,
  want: (tMs: number) => SetWant,
  seconds: number,
  each?: (tMs: number, targets: MemberTarget[]) => void
): Promise<{
  changes: number[];
  twoRegulating: number;
  meanAbsP1: number;
  memory: SetMemory | null;
}> {
  let memory: SetMemory | null = null;
  let targets: MemberTarget[] = [];
  let lastQ = -1;
  let p1W = 0;
  let abs = 0;
  let twoRegulating = 0;
  const changes: number[] = [];
  const left = new Map<string, number>();
  for (let s = 0; s < seconds; s++) {
    const tMs = house.nowMs;
    if (s % 300 === 0) {
      const members = house.batteries.map(member);
      const q = Math.floor(tMs / 900_000);
      const acW = members.reduce((t, m) => t + (m.acW ?? 0), 0);
      const r = splitSet(want(tMs), members, memory, {
        nowMs: tMs,
        newQuarter: q !== lastQ,
        expect: expectFrom(p1W, acW),
        floorPct: 30,
      });
      if (memory !== null && r.memory.leadId !== memory.leadId) {
        changes.push(tMs);
      }
      lastQ = q;
      memory = r.memory;
      targets = r.targets;
      each?.(tMs, targets);
    }
    if (s % 60 === 0) {
      const members = house.batteries.map(member);
      const w = nextWrites(targets, members, tMs, left);
      for (const x of w.writes) {
        const b = house.batteries.find(y => y.id === x.id)!;
        const wasSelf = b.mode() !== 'homey';
        const res = await b.apply(
          x.cmd.kind === 'self' ? { kind: 'self', mode: 'self' } : x.cmd
        );
        if (res.ok && x.cmd.kind === 'power' && wasSelf) left.set(b.id, tMs);
      }
    }
    p1W = house.step(1).p1W;
    abs += Math.abs(p1W);
    if (house.batteries.filter(b => b.regulating).length > 1) twoRegulating++;
  }
  return { changes, twoRegulating, meanAbsP1: abs / seconds, memory };
}

describe('charging a set by room', () => {
  it('2 400 W over 80 % and 40 %: both full within 2 points of each other', async () => {
    const a = battery('a', { socPct: 80 });
    const b = battery('b', { socPct: 40 });
    const house = new SimHouse([a, b], () => 300);
    let firstFull: number | null = null;
    let gapAtFull = NaN;
    const seen: number[][] = [];
    await drive(
      house,
      () => ({ kind: 'power', watts: 2400 }),
      4 * 3600,
      (_t, targets) => {
        seen.push(
          targets.map(t => (t.cmd.kind === 'power' ? t.cmd.watts : NaN))
        );
        // By room they are full at the same moment; the gap in points
        // closes as they get there.
        if (firstFull === null && Math.max(a.socPct, b.socPct) >= 99.5) {
          firstFull = house.nowMs;
          gapAtFull = Math.abs(a.socPct - b.socPct);
        }
      }
    );
    expect(seen[0]).toEqual([600, 1800]);
    expect(firstFull).not.toBeNull();
    expect(gapAtFull).toBeLessThan(2);
    expect(a.socPct).toBeGreaterThan(99);
    expect(b.socPct).toBeGreaterThan(99);
    // Never more than was asked, never above a battery's limit.
    for (const [x, y] of seen) {
      expect(x! + y!).toBeLessThanOrEqual(2400);
      expect(Math.max(x!, y!)).toBeLessThanOrEqual(2400);
    }
  });

  it('discharging by the energy above the reserve: both reach it together', async () => {
    const a = battery('a', { socPct: 90 });
    const b = battery('b', { socPct: 50 });
    const house = new SimHouse([a, b], () => 2500);
    let gap = NaN;
    let done = false;
    await drive(
      house,
      () => ({ kind: 'power', watts: -1200 }),
      6 * 3600,
      () => {
        if (!done && Math.min(a.socPct, b.socPct) <= 30.7) {
          done = true;
          gap = Math.abs(a.socPct - b.socPct);
        }
      }
    );
    expect(done).toBe(true);
    expect(gap).toBeLessThan(2);
    // Each battery keeps the reserve of 30 % itself.
    expect(a.socPct).toBeGreaterThan(29);
    expect(b.socPct).toBeGreaterThan(29);
  });
});

describe('self-consumption with a set: one regulates, the others hold', () => {
  it('from two regulating batteries to one: the fight ends within two minutes', async () => {
    const a = battery('a', { socPct: 62 });
    const b = battery('b', { socPct: 52 });
    const house = new SimHouse([a, b], () => 600);
    // Before the app does anything: the model's fight.
    const fight = house.run(120);
    expect(fight.max - fight.min).toBeGreaterThanOrEqual(1000);
    const r = await drive(house, () => ({ kind: 'self' }), 600);
    expect(r.memory?.leadId).toBe('a');
    expect(b.mode()).toBe('homey');
    expect(b.regulating).toBe(false);
    const calm = house.run(600);
    expect(calm.meanAbs).toBeLessThan(50);
  });

  it('an evening: the lead changes at most twice an hour, never two regulate, the meter stays near zero', async () => {
    const a = battery('a', { socPct: 72 });
    const b = battery('b', { socPct: 62 });
    const house = new SimHouse(
      [a, b],
      tMs => 700 + 200 * Math.sin(tMs / 600_000)
    );
    // The hold of the second battery first, then the evening is measured.
    await drive(house, () => ({ kind: 'self' }), 300);
    const start = house.nowMs;
    const r = await drive(house, () => ({ kind: 'self' }), 5 * 3600);
    expect(r.twoRegulating).toBe(0);
    expect(r.changes.length).toBeGreaterThan(0);
    for (let i = 1; i < r.changes.length; i++) {
      expect(r.changes[i]! - r.changes[i - 1]!).toBeGreaterThanOrEqual(
        LEAD_MIN_MS
      );
    }
    for (const c of r.changes) {
      expect(c % 900_000).toBe(0); // at the start of a quarter
      expect(c).toBeGreaterThan(start);
      expect(
        r.changes.filter(x => x >= c && x < c + 3600_000).length
      ).toBeLessThanOrEqual(2);
    }
    // A change of lead takes a minute or two with nobody regulating.
    expect(r.meanAbsP1).toBeLessThan(50);
    // Both were used, and they stayed close.
    expect(Math.abs(a.socPct - b.socPct)).toBeLessThan(15);
    expect(a.socPct).toBeLessThan(72);
    expect(b.socPct).toBeLessThan(62);
  });

  it.each(['lost', 'unanswered', 'late', 'slow'] as const)(
    'the hold order of a change of lead is %s: still never two regulating',
    async fault => {
      // b's first hold is fine; a's first hold (at the change) has the fault.
      const a = battery('a', {
        socPct: 45,
        faults: n => (n === 1 ? fault : 'ok'),
      });
      const b = battery('b', { socPct: 80 });
      const house = new SimHouse([a, b], () => 600);
      await b.apply({ kind: 'power', watts: 0 });
      house.run(120);
      // The memory says a leads since long: the change comes at once.
      let memory: SetMemory | null = {
        leadId: 'a',
        leadSinceMs: -LEAD_MIN_MS,
        on: [],
      };
      const left = new Map<string, number>();
      let two = 0;
      let targets: MemberTarget[] = [];
      for (let s = 0; s < 1200; s++) {
        if (s % 300 === 0) {
          const r = splitSet(
            { kind: 'self' },
            house.batteries.map(member),
            memory,
            {
              nowMs: house.nowMs,
              newQuarter: s === 0,
              expect: 'discharge',
              floorPct: 30,
            }
          );
          memory = r.memory;
          targets = r.targets;
        }
        if (s % 60 === 0) {
          const w = nextWrites(
            targets,
            house.batteries.map(member),
            house.nowMs,
            left
          );
          for (const x of w.writes) {
            const bat = house.batteries.find(y => y.id === x.id)!;
            const wasSelf = bat.mode() !== 'homey';
            const res = await bat.apply(
              x.cmd.kind === 'self' ? { kind: 'self', mode: 'self' } : x.cmd
            );
            if (res.ok && x.cmd.kind === 'power' && wasSelf) {
              left.set(bat.id, house.nowMs);
            }
          }
        }
        house.step(1);
        if (house.batteries.filter(x => x.regulating).length > 1) two++;
      }
      expect(memory?.leadId).toBe('b');
      expect(two).toBe(0);
      // In the end the change is made.
      expect(a.regulating).toBe(false);
      expect(b.regulating).toBe(true);
      expect(house.run(300).meanAbs).toBeLessThan(50);
    }
  );

  it('the lead drops off the network: the other one is not put on self-consumption', async () => {
    const a = battery('a', { socPct: 70 });
    const b = battery('b', { socPct: 60 });
    const house = new SimHouse([a, b], () => 600);
    await drive(house, () => ({ kind: 'self' }), 600);
    expect(a.regulating).toBe(true);
    const writesB = b.writes.length;
    a.setAway(true);
    const r = await drive(house, () => ({ kind: 'self' }), 3600);
    // The memory of drive() starts empty: the battery that is away and may
    // be regulating keeps the turn.
    expect(b.writes.slice(writesB).filter(w => w.kind === 'self')).toEqual([]);
    expect(b.regulating).toBe(false);
    expect(r.twoRegulating).toBe(0);
  });
});

describe('a Master with 2 Slaves in the model', () => {
  it.each(['total', 'each', 'master'] as const)(
    'setpoint means "%s": on paper 7 200 W, in the model what the variant gives',
    async variant => {
      const m = battery('m', {
        socPct: 40,
        modeLagS: 0,
        stack: { devices: 3, slaveLagS: 2, setpoint: variant },
      });
      const house = new SimHouse([m], () => 0);
      // What the plan would ask of a Master with 2 Slaves at full power.
      const r = splitSet(
        { kind: 'power', watts: 7200 },
        [
          {
            ...member(m),
            stack: 3,
            capKwh: 21.6,
            chargeMaxW: 7200,
            dischargeMaxW: 3300,
          },
        ],
        null,
        { nowMs: 0, newQuarter: true, expect: null, floorPct: 30 }
      );
      expect(r.targets).toEqual([
        { id: 'm', cmd: { kind: 'power', watts: 7200 }, why: 'cap' },
      ]);
      await m.apply({ kind: 'power', watts: 7200 });
      house.run(30);
      // Total or each: all three at full power; Master only: one device.
      // Which of the three a real system does is not known: that is why
      // Live is refused for a Master in 0.5.6.
      expect(m.acW).toBeCloseTo(variant === 'master' ? 2400 : 7200, 6);
    }
  );
});
