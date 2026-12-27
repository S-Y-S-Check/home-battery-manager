/**
 * 0.5.6: more than one battery on one grid meter, as one "battery
 * set" ("group" already means the circuit in the fuse box in this app).
 *
 * What is here:
 *  - `setTotals`: capacity and power added up, the charge level weighted by
 *    energy, the oldest data age;
 *  - `splitSet`: an order of the execution (self-consumption, hold, charge
 *    or discharge at a power) divided over the batteries, on paper;
 *  - `chooseLead`: the ONE battery that regulates to zero on the meter;
 *  - `safeTargets`: the safe state of a set: at most one battery regulates
 *    itself, the others hold at 0 W. Two batteries that both regulate on
 *    one meter work against each other (a report from the community for
 *    this family of devices, not measured on this battery);
 *  - `nextWrites`: the order in which a later version would write. In 0.5.6
 *    nothing calls it: the app steers one battery only.
 *
 * The numbers below (10 points, 30 minutes, 200 W, 50 W) are design
 * choices, not measurements.
 *
 * Pure: no Homey, no clock, no I/O.
 */

/** Another battery must be this many points better to become the lead. */
export const LEAD_HYST_PCT = 10;
/** A lead stays at least this long. */
export const LEAD_MIN_MS = 30 * 60_000;
/** A smaller share is dropped and the order is split again. */
export const MIN_SHARE_W = 200;
export const SHARE_STEP_W = 50;
/** The maker (18-12): a parallel system has at most three devices. */
export const STACK_MAX = 3;
/** Within this many points of its floor or ceiling a lead cannot serve. */
export const LEAD_EDGE_PCT = 2;
/** A battery that left the split joins again this far from its limit. */
export const JOIN_PCT = 2;
/** Data older than this (s) makes the set unsure. */
export const SET_OLD_S = 300;
/** `nextWrites`: a battery that left self-consumption has settled. */
export const SETTLE_W = 50;
export const SETTLE_MS = 60_000;
/** `expectFrom`: less than this (W) either way says nothing. */
export const EXPECT_BAND_W = 50;

export interface SetMember {
  /** Homey device id. */
  id: string;
  name: string;
  /** 1 = a separate device; 2-3 = a Master with Slaves. */
  stack: number;
  /** Already × stack. */
  capKwh: number;
  /** Socket side, already × stack. */
  chargeMaxW: number;
  dischargeMaxW: number;
  socPct: number | null;
  minSocPct: number | null;
  maxSocPct: number | null;
  dataAgeS: number | null;
  /** target_power_mode. */
  mode: string | null;
  targetW: number | null;
  /** Socket meter, else the battery's own power; + = charging. */
  acW: number | null;
  available: boolean;
  /** Cold, circuit (later). */
  chargeCapW?: number;
  dischargeCapW?: number;
}

export type SetUnsure = 'soc' | 'old' | 'away' | 'match';

export interface SetTotals {
  n: number;
  /** Sum of stack. */
  devices: number;
  capKwh: number;
  /** All together, forced charging. */
  chargeW: number;
  /** All together, forced discharging. */
  dischargeW: number;
  /** What the one lead can take (the weakest member: any may lead). */
  selfChargeW: number;
  /** What the one lead can give. */
  selfDischargeW: number;
  /** Energy weighted; null when one is unknown. */
  socPct: number | null;
  minSocPct: number | null;
  maxSocPct: number | null;
  /** The oldest. */
  dataAgeS: number | null;
  acW: number | null;
  /** One mode only when every member has it; mixed: `homey` or `self`. */
  realMode: string | null;
  targetW: number | null;
  unsure: SetUnsure[];
}

const round = (x: number, digits: number): number => {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
};

function unsureOf(m: SetMember): SetUnsure[] {
  const out: SetUnsure[] = [];
  if (m.socPct === null || !Number.isFinite(m.socPct)) out.push('soc');
  if (m.dataAgeS === null || m.dataAgeS > SET_OLD_S) out.push('old');
  if (!m.available) out.push('away');
  return out;
}

/** The members as one battery. One member: its own numbers, untouched. */
export function setTotals(members: readonly SetMember[]): SetTotals {
  const unsure = (['soc', 'old', 'away'] as const).filter(u =>
    members.some(m => unsureOf(m).includes(u))
  );
  if (members.length === 1) {
    const m = members[0]!;
    return {
      n: 1,
      devices: m.stack,
      capKwh: m.capKwh,
      chargeW: m.chargeMaxW,
      dischargeW: m.dischargeMaxW,
      selfChargeW: m.chargeMaxW,
      selfDischargeW: m.dischargeMaxW,
      socPct: m.socPct,
      minSocPct: m.minSocPct,
      maxSocPct: m.maxSocPct,
      dataAgeS: m.dataAgeS,
      acW: m.acW,
      realMode: m.mode,
      targetW: m.targetW,
      unsure,
    };
  }
  const cap = members.reduce((s, m) => s + m.capKwh, 0);
  const sum = (f: (m: SetMember) => number | null): number | null =>
    members.some(m => f(m) === null)
      ? null
      : members.reduce((s, m) => s + f(m)!, 0);
  const weighted = (f: (m: SetMember) => number | null): number | null => {
    if (cap <= 0 || members.some(m => f(m) === null)) return null;
    return round(members.reduce((s, m) => s + m.capKwh * f(m)!, 0) / cap, 1);
  };
  const ages = members.map(m => m.dataAgeS);
  const modes = members.map(m => m.mode);
  const first = modes[0] ?? null;
  return {
    n: members.length,
    devices: members.reduce((s, m) => s + m.stack, 0),
    capKwh: round(cap, 3),
    chargeW: members.reduce((s, m) => s + m.chargeMaxW, 0),
    dischargeW: members.reduce((s, m) => s + m.dischargeMaxW, 0),
    selfChargeW:
      members.length === 0 ? 0 : Math.min(...members.map(m => m.chargeMaxW)),
    selfDischargeW:
      members.length === 0 ? 0 : Math.min(...members.map(m => m.dischargeMaxW)),
    socPct: weighted(m => m.socPct),
    minSocPct: weighted(m => m.minSocPct),
    maxSocPct: weighted(m => m.maxSocPct),
    dataAgeS:
      members.length === 0 || ages.some(a => a === null)
        ? null
        : Math.max(...(ages as number[])),
    acW: members.length === 0 ? null : sum(m => m.acW),
    realMode: modes.some(m => m === null)
      ? null
      : modes.every(m => m === first)
        ? first
        : modes.includes('homey')
          ? 'homey'
          : 'self',
    targetW: members.length === 0 ? null : sum(m => m.targetW),
    unsure,
  };
}

export type SetWant = { kind: 'self' } | { kind: 'power'; watts: number };

/** What the execution decided, as an order for the set. */
export function wantOf(state: { mode: string; sp: number }): SetWant {
  if (state.mode !== 'homey') return { kind: 'self' };
  const w = Number(state.sp);
  return { kind: 'power', watts: Number.isFinite(w) ? w : 0 };
}

/**
 * What the lead will have to do in self-consumption, from the meters: the
 * grid without the batteries. Null when unknown or near zero.
 */
export function expectFrom(
  p1W: number | null,
  acW: number | null
): 'charge' | 'discharge' | null {
  if (p1W === null || acW === null) return null;
  const net = p1W - acW;
  if (!Number.isFinite(net) || Math.abs(net) < EXPECT_BAND_W) return null;
  return net > 0 ? 'discharge' : 'charge';
}

export interface SetMemory {
  leadId: string | null;
  leadSinceMs: number | null;
  /** The members that took a share in the last split. */
  on: string[];
}
export type MemberCmd = { kind: 'self' } | { kind: 'power'; watts: number };
export type MemberWhy =
  'lead' | 'hold' | 'share' | 'full' | 'empty' | 'cap' | 'small' | 'away';
export interface MemberTarget {
  id: string;
  cmd: MemberCmd;
  why: MemberWhy;
}
export interface SetSplit {
  targets: MemberTarget[];
  memory: SetMemory;
  /** What of a power order fits nowhere (W, 0 or more). */
  restW: number;
  sure: boolean;
}

export interface SplitOptions {
  nowMs: number;
  /** The first run of a quarter: only then the lead may change. */
  newQuarter: boolean;
  expect: 'charge' | 'discharge' | null;
  /** The backup reserve (%), kept by each battery itself. */
  floorPct: number;
}

const HOLD: MemberCmd = { kind: 'power', watts: 0 };
const isSure = (m: SetMember): boolean => unsureOf(m).length === 0;

function floorOf(m: SetMember, floorPct: number): number {
  return Math.max(m.minSocPct ?? 0, Number.isFinite(floorPct) ? floorPct : 0);
}
const ceilOf = (m: SetMember): number => m.maxSocPct ?? 100;

function serves(
  m: SetMember,
  expect: 'charge' | 'discharge' | null,
  floorPct: number
): boolean {
  const soc = m.socPct ?? 0;
  const up = soc < ceilOf(m) - LEAD_EDGE_PCT;
  const down = soc > floorOf(m, floorPct) + LEAD_EDGE_PCT;
  return expect === 'charge' ? up : expect === 'discharge' ? down : up || down;
}

/**
 * The one battery that regulates. It stays, unless it cannot serve what is
 * expected or another is more than `LEAD_HYST_PCT` points better; a change
 * only at the first run of a quarter and at most once per `LEAD_MIN_MS`.
 * Without a lead that can be used (none yet, or it left the set) the best
 * one is chosen at once.
 */
export function chooseLead(
  members: readonly SetMember[],
  memory: SetMemory | null,
  o: SplitOptions
): { leadId: string | null; changed: boolean } {
  const was = memory?.leadId ?? null;
  const able = members.filter(isSure);
  // Fuller is better for discharging, emptier for charging.
  const score = (m: SetMember): number =>
    o.expect === 'charge' ? -(m.socPct ?? 0) : (m.socPct ?? 0);
  const best = (list: readonly SetMember[]): SetMember | null =>
    list.reduce<SetMember | null>(
      (b, m) => (b === null || score(m) > score(b) ? m : b),
      null
    );
  const current = able.find(m => m.id === was) ?? null;
  if (current === null) {
    const pick =
      best(able.filter(m => serves(m, o.expect, o.floorPct))) ?? best(able);
    const leadId = pick?.id ?? null;
    return { leadId, changed: leadId !== was };
  }
  const since = memory?.leadSinceMs ?? null;
  const mayChange =
    o.newQuarter && (since === null || o.nowMs - since >= LEAD_MIN_MS);
  if (!mayChange || o.expect === null) return { leadId: was, changed: false };
  const others = able.filter(
    m => m.id !== was && serves(m, o.expect, o.floorPct)
  );
  const other = best(others);
  if (other === null) return { leadId: was, changed: false };
  if (
    !serves(current, o.expect, o.floorPct) ||
    score(other) > score(current) + LEAD_HYST_PCT
  ) {
    return { leadId: other.id, changed: true };
  }
  return { leadId: was, changed: false };
}

/** A battery that may be regulating itself, as far as its tile says. */
const mayRegulate = (m: SetMember): boolean => m.mode !== 'homey';

/**
 * The safe state: at most one member on self-consumption, the others hold
 * at 0 W. A battery that cannot be reached and may be regulating keeps the
 * turn: nobody else may start. For a member that is away the target is
 * what it is taken to be doing; nothing can be written to it.
 */
export function safeTargets(
  members: readonly SetMember[],
  memory: SetMemory | null
): MemberTarget[] {
  const lead = members.find(m => m.id === (memory?.leadId ?? null)) ?? null;
  const there = members.filter(m => m.available);
  const one =
    // The lead of before that cannot be reached keeps the turn.
    (lead !== null && !lead.available ? lead : null) ??
    members.find(m => !m.available && mayRegulate(m)) ??
    lead ??
    there.find(m => m.mode !== null && mayRegulate(m)) ??
    there.reduce<SetMember | null>(
      (b, m) => (b === null || (m.socPct ?? -1) > (b.socPct ?? -1) ? m : b),
      null
    );
  return members.map(m => {
    if (one !== null && m.id === one.id) {
      return {
        id: m.id,
        cmd: { kind: 'self' },
        why: m.available ? 'lead' : 'away',
      };
    }
    return { id: m.id, cmd: HOLD, why: m.available ? 'hold' : 'away' };
  });
}

interface Share {
  m: SetMember;
  weight: number;
  capW: number;
}

/** Proportional to the weights, never above a cap; the rest re-split. */
function fill(askW: number, list: readonly Share[]): Map<string, number> {
  const out = new Map<string, number>();
  let free = [...list];
  let left = askW;
  for (;;) {
    const total = free.reduce((s, x) => s + x.weight, 0);
    if (free.length === 0 || total <= 0 || left <= 0) break;
    const over = free.filter(x => (left * x.weight) / total > x.capW);
    if (over.length === 0) {
      for (const x of free) out.set(x.m.id, (left * x.weight) / total);
      free = [];
      break;
    }
    for (const x of over) {
      out.set(x.m.id, x.capW);
      left -= x.capW;
    }
    free = free.filter(x => !over.includes(x));
  }
  for (const x of free) out.set(x.m.id, 0);
  return out;
}

function splitPower(
  watts: number,
  members: readonly SetMember[],
  memory: SetMemory | null,
  floorPct: number
): { targets: MemberTarget[]; on: string[]; restW: number } {
  const charging = watts > 0;
  const askW = Math.abs(watts);
  const wasOn = new Set(memory?.on ?? []);
  const why = new Map<string, MemberWhy>();
  let active: Share[] = [];
  for (const m of members) {
    const soc = m.socPct ?? 0;
    // A member that left at its limit joins again a little away from it.
    const edge = wasOn.has(m.id) ? 0 : JOIN_PCT;
    const points = charging ? ceilOf(m) - soc : soc - floorOf(m, floorPct);
    const maxW = charging ? m.chargeMaxW : m.dischargeMaxW;
    const extra = charging ? m.chargeCapW : m.dischargeCapW;
    const capW = Math.max(
      0,
      Math.min(maxW, extra !== undefined && extra >= 0 ? extra : Infinity)
    );
    if (points <= edge) why.set(m.id, charging ? 'full' : 'empty');
    else if (capW < SHARE_STEP_W) why.set(m.id, 'cap');
    else active.push({ m, weight: (m.capKwh * points) / 100, capW });
  }
  let shares = new Map<string, number>();
  for (;;) {
    shares = fill(askW, active);
    if (active.length <= 1) break;
    const small = active
      .filter(x => (shares.get(x.m.id) ?? 0) < MIN_SHARE_W)
      .sort((a, b) => (shares.get(a.m.id) ?? 0) - (shares.get(b.m.id) ?? 0))[0];
    if (small === undefined) break;
    why.set(small.m.id, 'small');
    active = active.filter(x => x !== small);
  }
  const given = new Map<string, number>();
  for (const x of active) {
    const raw = Math.min(shares.get(x.m.id) ?? 0, x.capW);
    // 1e-6: 1 799.9999 from the division is 1 800.
    const w = Math.floor((raw + 1e-6) / SHARE_STEP_W) * SHARE_STEP_W;
    given.set(x.m.id, w);
    why.set(x.m.id, w === 0 ? 'small' : raw >= x.capW - 1e-6 ? 'cap' : 'share');
  }
  // What rounding down left over goes, a step at a time, to who has room.
  let rest = askW - [...given.values()].reduce((s, w) => s + w, 0);
  const byRoom = [...active].sort((a, b) => b.weight - a.weight);
  for (let again = true; again && rest >= SHARE_STEP_W;) {
    again = false;
    for (const x of byRoom) {
      const w = given.get(x.m.id) ?? 0;
      if (rest >= SHARE_STEP_W && w > 0 && w + SHARE_STEP_W <= x.capW) {
        given.set(x.m.id, w + SHARE_STEP_W);
        rest -= SHARE_STEP_W;
        again = true;
      }
    }
  }
  const sign = charging ? 1 : -1;
  const targets = members.map((m): MemberTarget => {
    const w = given.get(m.id) ?? 0;
    return {
      id: m.id,
      cmd: { kind: 'power', watts: w === 0 ? 0 : sign * w },
      why: why.get(m.id) ?? 'hold',
    };
  });
  return {
    targets,
    on: members.filter(m => (given.get(m.id) ?? 0) > 0).map(m => m.id),
    restW: Math.max(0, rest),
  };
}

/**
 * One order over the members.
 *  - Self-consumption: the lead regulates, every other member holds at 0 W.
 *  - Charge: by room (kWh up to the upper limit), so that all are full
 *    together; discharge: by energy above the floor (the higher of the own
 *    lower limit and the reserve), so that all are empty together.
 *  - Hold: all at 0 W.
 *  - Unsure (a member away, with old data or an unknown charge): the safe
 *    targets, `sure` false.
 */
export function splitSet(
  want: SetWant,
  members: readonly SetMember[],
  memory: SetMemory | null,
  o: SplitOptions
): SetSplit {
  const keep: SetMemory = memory ?? { leadId: null, leadSinceMs: null, on: [] };
  if (members.some(m => !isSure(m))) {
    return {
      targets: safeTargets(members, memory),
      memory: keep,
      restW:
        want.kind === 'power' && Number.isFinite(want.watts)
          ? Math.abs(want.watts)
          : 0,
      sure: false,
    };
  }
  if (want.kind === 'self') {
    const lead = chooseLead(members, memory, o);
    return {
      targets: members.map(m =>
        m.id === lead.leadId
          ? { id: m.id, cmd: { kind: 'self' }, why: 'lead' }
          : { id: m.id, cmd: HOLD, why: 'hold' }
      ),
      memory: {
        leadId: lead.leadId,
        leadSinceMs:
          lead.changed || keep.leadSinceMs === null
            ? o.nowMs
            : keep.leadSinceMs,
        on: [],
      },
      restW: 0,
      sure: true,
    };
  }
  const watts = Number.isFinite(want.watts) ? want.watts : 0;
  if (watts === 0) {
    return {
      targets: members.map(m => ({ id: m.id, cmd: HOLD, why: 'hold' })),
      memory: { ...keep, on: [] },
      restW: 0,
      sure: true,
    };
  }
  const r = splitPower(watts, members, memory, o.floorPct);
  return {
    targets: r.targets,
    memory: { ...keep, on: r.on },
    restW: r.restW,
    sure: true,
  };
}

/**
 * For a later version (nothing calls this in 0.5.6): what to write next to
 * get from what the batteries do to the targets, in the order that never
 * has two batteries regulating:
 *  1. every member that must leave self-consumption, and nothing else until
 *     each one confirmed (its tile shows it);
 *  2. the setpoints;
 *  3. last, at most one member to self-consumption, and only once the
 *     others have settled: their power within `SETTLE_W` of the target, or
 *     `SETTLE_MS` after `leftSelfMs` says they left self-consumption.
 * A member that is away gets no write; while it must still leave
 * self-consumption nobody else is put on it.
 */
export function nextWrites(
  targets: readonly MemberTarget[],
  members: readonly SetMember[],
  nowMs: number,
  leftSelfMs?: ReadonlyMap<string, number>
): {
  writes: Array<{ id: string; cmd: MemberCmd }>;
  wait: 'none' | 'confirm' | 'settle';
} {
  const byId = new Map(members.map(m => [m.id, m]));
  const selfTargets = targets.filter(t => t.cmd.kind === 'self');
  // Never two on self-consumption, whatever was asked.
  const toSelf = selfTargets.length === 1 ? selfTargets[0]! : null;
  const powers = targets.filter(t => t.id !== toSelf?.id);
  const wattsOf = (t: MemberTarget): number =>
    t.cmd.kind === 'power' ? t.cmd.watts : 0;
  const leaving = powers.filter(t => {
    const m = byId.get(t.id);
    return m !== undefined && mayRegulate(m);
  });
  if (leaving.length > 0) {
    return {
      writes: leaving
        .filter(t => byId.get(t.id)!.available)
        .map(t => ({ id: t.id, cmd: { kind: 'power', watts: wattsOf(t) } })),
      wait: 'confirm',
    };
  }
  const setpoints = powers.filter(t => {
    const m = byId.get(t.id);
    return m !== undefined && m.available && m.targetW !== wattsOf(t);
  });
  if (setpoints.length > 0) {
    return {
      writes: setpoints.map(t => ({
        id: t.id,
        cmd: { kind: 'power', watts: wattsOf(t) },
      })),
      wait: 'confirm',
    };
  }
  const lead = toSelf === null ? undefined : byId.get(toSelf.id);
  if (lead === undefined || !lead.available || lead.mode !== 'homey') {
    return { writes: [], wait: 'none' };
  }
  const settled = powers.every(t => {
    const m = byId.get(t.id);
    if (m === undefined) return true;
    const left = leftSelfMs?.get(t.id);
    if (left !== undefined && nowMs - left >= SETTLE_MS) return true;
    return m.acW !== null && Math.abs(m.acW - wattsOf(t)) < SETTLE_W;
  });
  if (!settled) return { writes: [], wait: 'settle' };
  return {
    writes: [{ id: lead.id, cmd: { kind: 'self' } }],
    wait: 'confirm',
  };
}
