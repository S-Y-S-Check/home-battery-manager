import { describe, expect, it } from 'vitest';
import {
  chooseLead,
  expectFrom,
  LEAD_MIN_MS,
  MIN_SHARE_W,
  nextWrites,
  safeTargets,
  setTotals,
  SHARE_STEP_W,
  splitSet,
  wantOf,
  type MemberTarget,
  type SetMember,
  type SetMemory,
  type SplitOptions,
} from './battery-set';

/** 0.5.6: more than one battery as one set, on paper. */

function member(id: string, over: Partial<SetMember> = {}): SetMember {
  return {
    id,
    name: id,
    stack: 1,
    capKwh: 7.2,
    chargeMaxW: 2400,
    dischargeMaxW: 1100,
    socPct: 50,
    minSocPct: 10,
    maxSocPct: 100,
    dataAgeS: 12,
    mode: 'self',
    targetW: 0,
    acW: 0,
    available: true,
    ...over,
  };
}

const Q = 900_000;
const T0 = Date.parse('2026-12-19T17:00:00Z');
const opts = (over: Partial<SplitOptions> = {}): SplitOptions => ({
  nowMs: T0,
  newQuarter: true,
  expect: null,
  floorPct: 30,
  ...over,
});

const selfCount = (targets: readonly MemberTarget[]): number =>
  targets.filter(t => t.cmd.kind === 'self').length;
const watts = (targets: readonly MemberTarget[]): number[] =>
  targets.map(t => (t.cmd.kind === 'power' ? t.cmd.watts : NaN));

describe('setTotals', () => {
  it('7.2 kWh at 80 % plus 7.2 kWh at 40 % is 14.4 kWh at 60 %', () => {
    const t = setTotals([
      member('a', { socPct: 80 }),
      member('b', { socPct: 40 }),
    ]);
    expect(t).toMatchObject({
      n: 2,
      devices: 2,
      capKwh: 14.4,
      chargeW: 4800,
      dischargeW: 2200,
      selfChargeW: 2400,
      selfDischargeW: 1100,
      socPct: 60,
      minSocPct: 10,
      maxSocPct: 100,
      dataAgeS: 12,
      acW: 0,
      realMode: 'self',
      unsure: [],
    });
  });

  it('weighs the charge by energy: 7.2 at 80 % plus 2.4 at 40 % is 70 %', () => {
    const t = setTotals([
      member('a', { socPct: 80 }),
      member('b', { socPct: 40, capKwh: 2.4 }),
    ]);
    expect(t.capKwh).toBe(9.6);
    expect(t.socPct).toBe(70);
  });

  it('one unknown charge: null, and the set is unsure', () => {
    const t = setTotals([member('a'), member('b', { socPct: null })]);
    expect(t.socPct).toBeNull();
    expect(t.unsure).toContain('soc');
  });

  it('the oldest data counts; old data and a battery away make it unsure', () => {
    const t = setTotals([
      member('a', { dataAgeS: 12 }),
      member('b', { dataAgeS: 900, available: false }),
    ]);
    expect(t.dataAgeS).toBe(900);
    expect(t.unsure).toEqual(['old', 'away']);
    expect(
      setTotals([member('a'), member('b', { dataAgeS: null })]).dataAgeS
    ).toBeNull();
  });

  it('one member: its own numbers, strictly equal (no arithmetic)', () => {
    const m = member('a', {
      capKwh: 7.2 * 3,
      socPct: 33.333333333333336,
      minSocPct: 10.000000000000002,
      chargeMaxW: 2400.0000001,
      acW: -0.1 - 0.2,
      stack: 3,
    });
    const t = setTotals([m]);
    expect(t.capKwh).toBe(m.capKwh);
    expect(t.socPct).toBe(m.socPct);
    expect(t.minSocPct).toBe(m.minSocPct);
    expect(t.maxSocPct).toBe(m.maxSocPct);
    expect(t.chargeW).toBe(m.chargeMaxW);
    expect(t.selfChargeW).toBe(m.chargeMaxW);
    expect(t.dischargeW).toBe(m.dischargeMaxW);
    expect(t.acW).toBe(m.acW);
    expect(t.dataAgeS).toBe(m.dataAgeS);
    expect(t.realMode).toBe(m.mode);
    expect(t.devices).toBe(3);
  });

  it('the mode of a set: one word only when all agree', () => {
    const mode = (a: string | null, b: string | null) =>
      setTotals([member('a', { mode: a }), member('b', { mode: b })]).realMode;
    expect(mode('device', 'device')).toBe('device');
    expect(mode('device', 'self')).toBe('self');
    expect(mode('device', 'homey')).toBe('homey');
    expect(mode('device', null)).toBeNull();
  });

  it('the lead power is that of the weakest member', () => {
    const t = setTotals([
      member('a', { dischargeMaxW: 1100 }),
      member('b', { dischargeMaxW: 800, chargeMaxW: 1200 }),
    ]);
    expect(t.selfDischargeW).toBe(800);
    expect(t.selfChargeW).toBe(1200);
    expect(t.dischargeW).toBe(1900);
  });
});

describe('wantOf and expectFrom', () => {
  it('the execution on Homey control is a power, anything else self', () => {
    expect(wantOf({ mode: 'homey', sp: 1200 })).toEqual({
      kind: 'power',
      watts: 1200,
    });
    expect(wantOf({ mode: 'homey', sp: 0 })).toEqual({
      kind: 'power',
      watts: 0,
    });
    expect(wantOf({ mode: 'device', sp: 0 })).toEqual({ kind: 'self' });
  });

  it('what the lead will have to do, from the grid without the batteries', () => {
    expect(expectFrom(900, 0)).toBe('discharge');
    expect(expectFrom(0, -900)).toBe('discharge');
    expect(expectFrom(-1500, 0)).toBe('charge');
    expect(expectFrom(20, 0)).toBeNull();
    expect(expectFrom(null, 0)).toBeNull();
  });
});

describe('splitSet: charge and discharge', () => {
  it('2 400 W over rooms of 1.44 and 4.32 kWh is 600 and 1 800 W', () => {
    const r = splitSet(
      { kind: 'power', watts: 2400 },
      [member('a', { socPct: 80 }), member('b', { socPct: 40 })],
      null,
      opts()
    );
    expect(watts(r.targets)).toEqual([600, 1800]);
    expect(r.targets.map(t => t.why)).toEqual(['share', 'share']);
    expect(r.restW).toBe(0);
    expect(r.sure).toBe(true);
    expect(r.memory.on).toEqual(['a', 'b']);
  });

  it('discharge by the energy above the floor (reserve 30 %)', () => {
    // 50 % and 20 % above the floor of 30 %: 5 to 2.
    const r = splitSet(
      { kind: 'power', watts: -1400 },
      [member('a', { socPct: 80 }), member('b', { socPct: 50 })],
      null,
      opts()
    );
    expect(watts(r.targets)).toEqual([-1000, -400]);
  });

  it('each battery keeps the reserve itself: at the floor it gives nothing', () => {
    const r = splitSet(
      { kind: 'power', watts: -800 },
      [member('a', { socPct: 30 }), member('b', { socPct: 60 })],
      null,
      opts()
    );
    expect(watts(r.targets)).toEqual([0, -800]);
    expect(r.targets[0]!.why).toBe('empty');
    // A higher own lower limit counts as the floor.
    const own = splitSet(
      { kind: 'power', watts: -800 },
      [member('a', { socPct: 40, minSocPct: 45 }), member('b', { socPct: 60 })],
      null,
      opts()
    );
    expect(watts(own.targets)).toEqual([0, -800]);
  });

  it('a capped member: the rest moves to the other, never above a cap', () => {
    const r = splitSet(
      { kind: 'power', watts: 3000 },
      [
        member('a', { socPct: 40, chargeMaxW: 2400, chargeCapW: 800 }),
        member('b', { socPct: 40 }),
      ],
      null,
      opts()
    );
    expect(watts(r.targets)).toEqual([800, 2200]);
    expect(r.targets[0]!.why).toBe('cap');
    expect(r.restW).toBe(0);
  });

  it('what fits nowhere is reported as restW', () => {
    const r = splitSet(
      { kind: 'power', watts: 6000 },
      [member('a', { socPct: 40 }), member('b', { socPct: 40 })],
      null,
      opts()
    );
    expect(watts(r.targets)).toEqual([2400, 2400]);
    expect(r.restW).toBe(1200);
    const full = splitSet(
      { kind: 'power', watts: 1000 },
      [member('a', { socPct: 100 }), member('b', { socPct: 100 })],
      null,
      opts()
    );
    expect(watts(full.targets)).toEqual([0, 0]);
    expect(full.targets.map(t => t.why)).toEqual(['full', 'full']);
    expect(full.restW).toBe(1000);
  });

  it('a share under 200 W is dropped and the order split again', () => {
    // Room 0.36 and 4.32 kWh: 1 000 W would be 77 and 923 W.
    const r = splitSet(
      { kind: 'power', watts: 1000 },
      [member('a', { socPct: 95 }), member('b', { socPct: 40 })],
      null,
      opts()
    );
    expect(watts(r.targets)).toEqual([0, 1000]);
    expect(r.targets[0]!.why).toBe('small');
    expect(r.memory.on).toEqual(['b']);
  });

  it('the limit is 200 W: a share of 150 W is dropped, one of 250 W stays', () => {
    // Room 9 and 51 points of 7.2 kWh: 1 000 W would be 150 and 850 W.
    const low = splitSet(
      { kind: 'power', watts: 1000 },
      [member('a', { socPct: 91 }), member('b', { socPct: 49 })],
      null,
      opts()
    );
    expect(watts(low.targets)).toEqual([0, 1000]);
    expect(low.targets[0]!.why).toBe('small');
    // Room 25 and 75 points: 250 and 750 W.
    const high = splitSet(
      { kind: 'power', watts: 1000 },
      [member('a', { socPct: 75 }), member('b', { socPct: 25 })],
      null,
      opts()
    );
    expect(watts(high.targets)).toEqual([250, 750]);
    expect(MIN_SHARE_W).toBe(200);
  });

  it('the last battery left takes a small order whole', () => {
    const r = splitSet(
      { kind: 'power', watts: 150 },
      [member('a', { socPct: 50 }), member('b', { socPct: 50 })],
      null,
      opts()
    );
    expect(watts(r.targets).reduce((s, w) => s + w, 0)).toBe(150);
    expect(watts(r.targets).filter(w => w !== 0)).toHaveLength(1);
  });

  it('steps of 50 W; what rounding leaves goes to who has room', () => {
    const r = splitSet(
      { kind: 'power', watts: 1030 },
      [member('a', { socPct: 50 }), member('b', { socPct: 50 })],
      null,
      opts()
    );
    const w = watts(r.targets);
    expect(w.every(x => x % SHARE_STEP_W === 0)).toBe(true);
    expect(w[0]! + w[1]!).toBe(1000);
    expect(r.restW).toBe(30);
  });

  it('a member that left at its limit joins again 2 points away from it', () => {
    const at = (soc: number, on: string[]) =>
      watts(
        splitSet(
          { kind: 'power', watts: 4800 },
          [member('a', { socPct: soc }), member('b', { socPct: 50 })],
          { leadId: null, leadSinceMs: null, on },
          opts()
        ).targets
      )[0]!;
    expect(at(99, ['b'])).toBe(0); // was out: stays out
    expect(at(97, ['b'])).toBeGreaterThan(0);
    expect(at(40, ['a', 'b'])).toBeGreaterThan(0);
  });

  it('hold: all at 0 W', () => {
    const r = splitSet(
      { kind: 'power', watts: 0 },
      [member('a'), member('b')],
      null,
      opts()
    );
    expect(watts(r.targets)).toEqual([0, 0]);
    expect(r.targets.map(t => t.why)).toEqual(['hold', 'hold']);
  });

  it('random orders: never above a limit, never more than asked', () => {
    let seed = 7;
    const rnd = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let i = 0; i < 3000; i++) {
      const members = Array.from(
        { length: 2 + Math.floor(rnd() * 3) },
        (_, k) =>
          member(`m${k}`, {
            capKwh: 2.4 * (1 + Math.floor(rnd() * 4)),
            socPct: Math.round(rnd() * 100),
            chargeMaxW: 800 + Math.round(rnd() * 32) * 50,
            dischargeMaxW: 800 + Math.round(rnd() * 32) * 50,
            ...(rnd() < 0.3 ? { chargeCapW: Math.round(rnd() * 2000) } : {}),
            ...(rnd() < 0.3 ? { dischargeCapW: Math.round(rnd() * 2000) } : {}),
          })
      );
      const ask = Math.round((rnd() * 2 - 1) * 9000);
      const r = splitSet({ kind: 'power', watts: ask }, members, null, opts());
      let sum = 0;
      r.targets.forEach((t, k) => {
        const m = members[k]!;
        const w = t.cmd.kind === 'power' ? t.cmd.watts : NaN;
        expect(Number.isFinite(w)).toBe(true);
        expect(Math.sign(w) === 0 || Math.sign(w) === Math.sign(ask)).toBe(
          true
        );
        const max =
          ask > 0
            ? Math.min(m.chargeMaxW, m.chargeCapW ?? Infinity)
            : Math.min(m.dischargeMaxW, m.dischargeCapW ?? Infinity);
        expect(Math.abs(w)).toBeLessThanOrEqual(max);
        sum += Math.abs(w);
      });
      expect(sum).toBeLessThanOrEqual(Math.abs(ask));
      expect(r.restW).toBe(Math.abs(ask) - sum);
      const shares = watts(r.targets).filter(w => w !== 0);
      if (shares.length > 1) {
        expect(Math.min(...shares.map(Math.abs))).toBeGreaterThanOrEqual(
          MIN_SHARE_W
        );
      }
    }
  });
});

describe('splitSet: self-consumption and the lead', () => {
  it('the lead regulates, every other member holds at 0 W', () => {
    const r = splitSet(
      { kind: 'self' },
      [member('a', { socPct: 62 }), member('b', { socPct: 48 })],
      null,
      opts({ expect: 'discharge' })
    );
    expect(r.targets).toEqual([
      { id: 'a', cmd: { kind: 'self' }, why: 'lead' },
      { id: 'b', cmd: { kind: 'power', watts: 0 }, why: 'hold' },
    ]);
    expect(r.memory).toEqual({ leadId: 'a', leadSinceMs: T0, on: [] });
  });

  it('for charging the emptiest leads', () => {
    const r = chooseLead(
      [member('a', { socPct: 62 }), member('b', { socPct: 48 })],
      null,
      opts({ expect: 'charge' })
    );
    expect(r).toEqual({ leadId: 'b', changed: true });
  });

  it('the lead stays within 10 points, and changes beyond', () => {
    const mem: SetMemory = {
      leadId: 'a',
      leadSinceMs: T0 - 2 * 3600_000,
      on: [],
    };
    const lead = (a: number, b: number) =>
      chooseLead(
        [member('a', { socPct: a }), member('b', { socPct: b })],
        mem,
        opts({ expect: 'discharge' })
      ).leadId;
    expect(lead(50, 60)).toBe('a');
    expect(lead(50, 61)).toBe('b');
  });

  it('a lead that cannot serve hands over (within 2 points of its floor)', () => {
    const mem: SetMemory = {
      leadId: 'a',
      leadSinceMs: T0 - 2 * 3600_000,
      on: [],
    };
    const r = chooseLead(
      [member('a', { socPct: 31 }), member('b', { socPct: 36 })],
      mem,
      opts({ expect: 'discharge' })
    );
    expect(r).toEqual({ leadId: 'b', changed: true });
    // Nobody else can either: it stays.
    expect(
      chooseLead(
        [member('a', { socPct: 31 }), member('b', { socPct: 30 })],
        mem,
        opts({ expect: 'discharge' })
      ).leadId
    ).toBe('a');
  });

  it('no change inside a quarter, and none within 30 minutes', () => {
    const members = [member('a', { socPct: 40 }), member('b', { socPct: 80 })];
    const old: SetMemory = { leadId: 'a', leadSinceMs: T0 - 3600_000, on: [] };
    expect(
      chooseLead(members, old, opts({ expect: 'discharge', newQuarter: false }))
        .leadId
    ).toBe('a');
    const fresh: SetMemory = {
      leadId: 'a',
      leadSinceMs: T0 - LEAD_MIN_MS + 60_000,
      on: [],
    };
    expect(
      chooseLead(members, fresh, opts({ expect: 'discharge' })).leadId
    ).toBe('a');
    expect(chooseLead(members, old, opts({ expect: 'discharge' })).leadId).toBe(
      'b'
    );
  });

  it('the lead time is 30 minutes: a change due at 15 minutes waits, at 30 it happens', () => {
    const members = [member('a', { socPct: 40 }), member('b', { socPct: 80 })];
    const since = (min: number): SetMemory => ({
      leadId: 'a',
      leadSinceMs: T0 - min * 60_000,
      on: [],
    });
    const lead = (min: number): string | null =>
      chooseLead(members, since(min), opts({ expect: 'discharge' })).leadId;
    expect(lead(15)).toBe('a');
    expect(lead(29)).toBe('a');
    expect(lead(30)).toBe('b');
    expect(LEAD_MIN_MS).toBe(30 * 60_000);
  });

  it('a lead within 2 points of its upper limit cannot take charge: replaced at the next quarter', () => {
    const mem: SetMemory = {
      leadId: 'a',
      leadSinceMs: T0 - 2 * 3600_000,
      on: [],
    };
    // 4 points apart: inside the 10 points, so only the edge decides.
    const members = [member('a', { socPct: 99 }), member('b', { socPct: 95 })];
    expect(
      chooseLead(members, mem, opts({ expect: 'charge', newQuarter: false }))
    ).toEqual({ leadId: 'a', changed: false });
    expect(chooseLead(members, mem, opts({ expect: 'charge' }))).toEqual({
      leadId: 'b',
      changed: true,
    });
    // 97 % is not within 2 points of 100 %: it stays.
    expect(
      chooseLead(
        [member('a', { socPct: 97 }), member('b', { socPct: 95 })],
        mem,
        opts({ expect: 'charge' })
      ).leadId
    ).toBe('a');
    // With its own upper limit of 90 %: 89 % is at the edge.
    expect(
      chooseLead(
        [
          member('a', { socPct: 89, maxSocPct: 90 }),
          member('b', { socPct: 85 }),
        ],
        mem,
        opts({ expect: 'charge' })
      ).leadId
    ).toBe('b');
  });

  it('a lead that left the set is replaced at once', () => {
    const r = chooseLead(
      [member('b', { socPct: 40 }), member('c', { socPct: 70 })],
      { leadId: 'a', leadSinceMs: T0 - 60_000, on: [] },
      opts({ expect: 'discharge', newQuarter: false })
    );
    expect(r).toEqual({ leadId: 'c', changed: true });
  });

  it('an evening: no change within 30 minutes, at most 2 an hour', () => {
    // Two batteries 10 points apart; only the lead discharges (900 W).
    const soc = { a: 62, b: 52 };
    let memory: SetMemory | null = null;
    const changes: number[] = [];
    let lastQ = -1;
    for (let t = T0; t < T0 + 5 * 3600_000; t += 5 * 60_000) {
      const q = Math.floor(t / Q);
      const r = splitSet(
        { kind: 'self' },
        [member('a', { socPct: soc.a }), member('b', { socPct: soc.b })],
        memory,
        { nowMs: t, newQuarter: q !== lastQ, expect: 'discharge', floorPct: 30 }
      );
      expect(selfCount(r.targets)).toBe(1);
      if (memory !== null && r.memory.leadId !== memory.leadId) {
        changes.push(t);
        // Only at the first run of a quarter.
        expect(q).not.toBe(lastQ);
      }
      lastQ = q;
      memory = r.memory;
      const lead = r.memory.leadId as 'a' | 'b';
      soc[lead] = Math.max(30, soc[lead] - (900 / 12 / 7200) * 100);
    }
    expect(changes.length).toBeGreaterThan(0);
    for (let i = 1; i < changes.length; i++) {
      expect(changes[i]! - changes[i - 1]!).toBeGreaterThanOrEqual(LEAD_MIN_MS);
    }
    for (const c of changes) {
      expect(
        changes.filter(x => x >= c && x < c + 3600_000).length
      ).toBeLessThanOrEqual(2);
    }
  });
});

describe('unsure: the safe state', () => {
  const lead: SetMemory = { leadId: 'a', leadSinceMs: T0, on: [] };

  it.each([
    ['away', { available: false }],
    ['old data', { dataAgeS: 4000 }],
    ['no data age', { dataAgeS: null }],
    ['an unknown charge', { socPct: null }],
  ] as const)('a member with %s: not sure, the safe targets', (_n, over) => {
    const members = [member('a'), member('b', over)];
    const r = splitSet({ kind: 'power', watts: 2400 }, members, lead, opts());
    expect(r.sure).toBe(false);
    expect(r.targets).toEqual(safeTargets(members, lead));
    expect(r.memory).toEqual(lead);
    expect(r.restW).toBe(2400);
    expect(selfCount(r.targets)).toBe(1);
  });

  it('an unreachable former lead keeps the turn: nobody else starts', () => {
    const t = safeTargets(
      [
        member('a', { available: false, mode: 'homey' }),
        member('b'),
        member('c'),
      ],
      lead
    );
    expect(t).toEqual([
      { id: 'a', cmd: { kind: 'self' }, why: 'away' },
      { id: 'b', cmd: { kind: 'power', watts: 0 }, why: 'hold' },
      { id: 'c', cmd: { kind: 'power', watts: 0 }, why: 'hold' },
    ]);
  });

  it('a battery away that may be regulating: the lead holds too', () => {
    const t = safeTargets(
      [member('a'), member('b', { available: false, mode: 'self' })],
      lead
    );
    expect(t.map(x => x.cmd.kind)).toEqual(['power', 'self']);
    expect(t.map(x => x.why)).toEqual(['hold', 'away']);
  });

  it('a battery away on a setpoint is not regulating: the lead goes on', () => {
    const t = safeTargets(
      [member('a'), member('b', { available: false, mode: 'homey' })],
      lead
    );
    expect(t.map(x => x.cmd.kind)).toEqual(['self', 'power']);
  });

  it('without a lead: the one already on self-consumption, else the fullest', () => {
    expect(
      safeTargets(
        [
          member('a', { mode: 'homey' }),
          member('b', { mode: 'self', socPct: 20 }),
        ],
        null
      ).map(x => x.cmd.kind)
    ).toEqual(['power', 'self']);
    expect(
      safeTargets(
        [
          member('a', { mode: 'homey', socPct: 30 }),
          member('b', { mode: 'homey', socPct: 70 }),
        ],
        null
      ).map(x => x.cmd.kind)
    ).toEqual(['power', 'self']);
  });

  it('nobody there: nobody on self-consumption', () => {
    const t = safeTargets(
      [
        member('a', { available: false, mode: 'homey' }),
        member('b', { available: false, mode: 'homey' }),
      ],
      null
    );
    expect(selfCount(t)).toBe(0);
  });
});

describe('never two on self-consumption', () => {
  it('10 000 random states, splitSet and safeTargets', () => {
    let seed = 20261219;
    const rnd = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const pick = <T>(list: readonly T[]): T =>
      list[Math.floor(rnd() * list.length)]!;
    let memory: SetMemory | null = null;
    for (let i = 0; i < 10_000; i++) {
      const members = Array.from(
        { length: 1 + Math.floor(rnd() * 4) },
        (_, k) =>
          member(`m${k}`, {
            stack: pick([1, 1, 2, 3]),
            capKwh: pick([2.4, 4.8, 7.2, 21.6]),
            socPct: pick([null, 0, 5, 10, 31, 50, 98, 100, rnd() * 100]),
            minSocPct: pick([null, 5, 10, 30]),
            maxSocPct: pick([null, 80, 100]),
            dataAgeS: pick([null, 5, 60, 299, 301, 9000]),
            mode: pick([null, 'self', 'device', 'homey']),
            targetW: pick([null, 0, 1200, -800]),
            acW: pick([null, 0, 600, -900]),
            available: rnd() > 0.15,
            chargeMaxW: pick([0, 800, 2400, 7200]),
            dischargeMaxW: pick([0, 800, 1100, 2400]),
          })
      );
      const want = pick([
        { kind: 'self' } as const,
        { kind: 'power', watts: 0 } as const,
        { kind: 'power', watts: Math.round(rnd() * 8000) } as const,
        { kind: 'power', watts: -Math.round(rnd() * 8000) } as const,
        { kind: 'power', watts: NaN } as const,
      ]);
      const mem: SetMemory | null = pick([
        memory,
        null,
        { leadId: 'm1', leadSinceMs: null, on: ['m0'] },
        { leadId: 'gone', leadSinceMs: 5, on: [] },
      ]);
      const r = splitSet(want, members, mem, {
        nowMs: T0 + i * 60_000,
        newQuarter: rnd() < 0.3,
        expect: pick([null, 'charge', 'discharge'] as const),
        floorPct: pick([0, 20, 30, NaN]),
      });
      expect(selfCount(r.targets)).toBeLessThanOrEqual(1);
      expect(selfCount(safeTargets(members, mem))).toBeLessThanOrEqual(1);
      expect(r.targets.map(t => t.id)).toEqual(members.map(m => m.id));
      for (const t of r.targets) {
        if (t.cmd.kind === 'power') {
          expect(Number.isFinite(t.cmd.watts)).toBe(true);
        }
      }
      expect(r.restW).toBeGreaterThanOrEqual(0);
      // Sure and self-consumption with someone able: exactly one regulates.
      if (r.sure && want.kind === 'self' && members.length > 0) {
        expect(selfCount(r.targets)).toBe(1);
      }
      memory = r.memory;
    }
  });
});

describe('nextWrites (for a later version; nothing calls it in 0.5.6)', () => {
  const hold = (id: string): MemberTarget => ({
    id,
    cmd: { kind: 'power', watts: 0 },
    why: 'hold',
  });
  const self = (id: string): MemberTarget => ({
    id,
    cmd: { kind: 'self' },
    why: 'lead',
  });

  it('first every member that must leave self-consumption, nothing else', () => {
    const r = nextWrites(
      [self('a'), hold('b'), hold('c')],
      [
        member('a', { mode: 'homey', targetW: 0 }),
        member('b', { mode: 'self' }),
        member('c', { mode: 'device' }),
      ],
      T0
    );
    expect(r).toEqual({
      writes: [
        { id: 'b', cmd: { kind: 'power', watts: 0 } },
        { id: 'c', cmd: { kind: 'power', watts: 0 } },
      ],
      wait: 'confirm',
    });
  });

  it('then the setpoints', () => {
    const r = nextWrites(
      [
        { id: 'a', cmd: { kind: 'power', watts: 600 }, why: 'share' },
        { id: 'b', cmd: { kind: 'power', watts: 1800 }, why: 'share' },
      ],
      [
        member('a', { mode: 'homey', targetW: 600 }),
        member('b', { mode: 'homey', targetW: 0 }),
      ],
      T0
    );
    expect(r).toEqual({
      writes: [{ id: 'b', cmd: { kind: 'power', watts: 1800 } }],
      wait: 'confirm',
    });
  });

  it('last one member to self-consumption, once the others have settled', () => {
    const targets = [self('a'), hold('b')];
    const a = member('a', { mode: 'homey', targetW: 0 });
    // b confirmed Homey control but still gives 700 W.
    const moving = member('b', { mode: 'homey', targetW: 0, acW: -700 });
    expect(nextWrites(targets, [a, moving], T0)).toEqual({
      writes: [],
      wait: 'settle',
    });
    // 60 s after it left self-consumption it counts as settled.
    expect(
      nextWrites(targets, [a, moving], T0, new Map([['b', T0 - 61_000]]))
    ).toEqual({
      writes: [{ id: 'a', cmd: { kind: 'self' } }],
      wait: 'confirm',
    });
    const still = member('b', { mode: 'homey', targetW: 0, acW: 12 });
    expect(nextWrites(targets, [a, still], T0)).toEqual({
      writes: [{ id: 'a', cmd: { kind: 'self' } }],
      wait: 'confirm',
    });
  });

  it('all as asked: nothing to write', () => {
    expect(
      nextWrites(
        [self('a'), hold('b')],
        [
          member('a', { mode: 'self' }),
          member('b', { mode: 'homey', targetW: 0, acW: 3 }),
        ],
        T0
      )
    ).toEqual({ writes: [], wait: 'none' });
  });

  it('a battery away that must leave self-consumption: nobody goes on it', () => {
    const r = nextWrites(
      [self('a'), hold('b')],
      [
        member('a', { mode: 'homey', targetW: 0 }),
        member('b', { mode: 'self', available: false }),
      ],
      T0
    );
    expect(r).toEqual({ writes: [], wait: 'confirm' });
  });

  it('two targets on self-consumption are never written', () => {
    const r = nextWrites(
      [self('a'), self('b')],
      [
        member('a', { mode: 'homey', targetW: 0 }),
        member('b', { mode: 'homey', targetW: 0 }),
      ],
      T0
    );
    expect(r.writes.filter(w => w.cmd.kind === 'self')).toEqual([]);
  });

  it('in every step of a change of lead at most one regulates', () => {
    // a regulates, b holds; the targets swap them. Each write is carried
    // out at once; the battery settles a step later.
    const state = [
      member('a', { mode: 'self', acW: -900 }),
      member('b', { mode: 'homey', targetW: 0, acW: 0 }),
    ];
    const targets = [hold('a'), self('b')];
    const left = new Map<string, number>();
    let now = T0;
    for (let step = 0; step < 10; step++) {
      const r = nextWrites(targets, state, now, left);
      for (const w of r.writes) {
        const m = state.find(x => x.id === w.id)!;
        if (w.cmd.kind === 'power') {
          if (m.mode !== 'homey') left.set(m.id, now);
          m.mode = 'homey';
          m.targetW = w.cmd.watts;
        } else m.mode = 'self';
      }
      expect(state.filter(m => m.mode !== 'homey').length).toBeLessThanOrEqual(
        1
      );
      now += 30_000;
      if (r.wait === 'none') break;
    }
    expect(state.map(m => m.mode)).toEqual(['homey', 'self']);
  });
});
