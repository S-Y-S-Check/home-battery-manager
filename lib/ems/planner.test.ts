import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  localTime,
  planB,
  PLAN_B_CONFIG,
  type PlanAction,
  type PlannerInput,
} from './planner';

// Equality test: the earlier Homey script ems-plan-b ran on these inputs and
// its plan is stored with them. Generated without a battery temperature, so
// the script used no vendor charge table (confidential, never in this repo);
// the measured ceiling near full (98 %/99 %) is in. See the fixture's header
// for the script version and its sha256.
interface Fixture {
  source: string;
  sha256: string;
  cases: Array<{
    name: string;
    input: Omit<PlannerInput, 'chargeCeilingW'>;
    expected: {
      ret: string;
      safe: boolean;
      reason: string | null;
      start: number;
      n: number;
      a: string;
      soc: number[];
      t: number[];
      x: number[];
      p: number[];
      rw: number[];
      dw: number[];
      inp: Record<string, unknown>;
    };
  }>;
}

const fixture = JSON.parse(
  readFileSync(join(__dirname, '../../test/fixtures/ems-plan-b.json'), 'utf8')
) as Fixture;

// 0.3.0: the script's "NETTO (kosten − eindwaarde)" (ems-plan-b v1.6 line
// 510–512), recomputed here from its own words: the charge above the backup
// reserve (30 % of 7.2 kWh) × 0.91 × mean price of the horizon × 0.9.
describe('net cost after the value of the end charge', () => {
  const B = PLAN_B_CONFIG.battery;
  const eRes = (B.capKwh * Math.round(PLAN_B_CONFIG.noodSoc * 100)) / 100;
  for (const c of fixture.cases.filter(x => !x.expected.safe)) {
    it(c.name, () => {
      const result = planB(c.input as PlannerInput);
      const prices = c.input.prices.slice(0, result.n);
      const meanP = prices.reduce((s, x) => s + x, 0) / prices.length;
      for (const tot of [result.plan!, result.ref!]) {
        const value = Math.max(0, tot.endKwh - eRes) * B.etaD * meanP * 0.9;
        expect(tot.endValueEur).toBeCloseTo(value, 12);
        expect(tot.netEur).toBeCloseTo(tot.costEur - value, 12);
        expect(tot.endValueEur).toBeGreaterThanOrEqual(0);
        expect(Math.round((tot.endKwh / B.capKwh) * 100)).toBe(tot.socEndPct);
      }
    });
  }
});

// 0.4.4 (the owner "eerlijke vergelijkingen"): "without steering" as shown
// keeps the backup reserve as the plan does; the script's `ref` does not.
describe('the comparison without steering on equal terms', () => {
  const B = PLAN_B_CONFIG.battery;
  const resPct = Math.round(PLAN_B_CONFIG.noodSoc * 100);
  for (const c of fixture.cases.filter(x => !x.expected.safe)) {
    it(c.name, () => {
      const result = planB(c.input as PlannerInput);
      const fair = result.refRes!;
      // It never goes below the reserve unless it started below it.
      const startPct = Number(c.input.socPct);
      expect(fair.socEndPct).toBeGreaterThanOrEqual(
        Math.min(resPct, Math.round(startPct)) - 1
      );
      // The script's comparison can only use more of the battery.
      expect(result.ref!.endKwh).toBeLessThanOrEqual(fair.endKwh + 1e-9);
      // The plan is chosen among ways that include this one (penalties
      // and switching costs aside): never clearly dearer.
      expect(result.plan!.netEur).toBeLessThanOrEqual(fair.netEur + 0.05);
      expect(B.capKwh).toBeGreaterThan(0);
    });
  }
});

describe(`planB equals ${fixture.source}`, () => {
  it('has the cases', () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(15);
    expect(fixture.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  for (const c of fixture.cases) {
    it(c.name, () => {
      // JSON turns NaN into null; the script read a missing P1 as NaN.
      const result = planB(c.input as PlannerInput);
      expect(result.safe).toBe(c.expected.safe);
      expect(result.reason).toBe(c.expected.reason);
      expect(result.start).toBe(c.expected.start);
      expect(result.n).toBe(c.expected.n);
      expect(result.rows.map(r => r.a).join(',')).toBe(c.expected.a);
      expect(result.rows.map(r => r.soc)).toEqual(c.expected.soc);
      expect(result.rows.map(r => r.t)).toEqual(c.expected.t);
      expect(result.rows.map(r => r.x)).toEqual(c.expected.x);
      expect(result.rows.map(r => r.p)).toEqual(c.expected.p);
      expect(result.rows.map(r => r.rw)).toEqual(c.expected.rw);
      expect(result.rows.map(r => r.dw)).toEqual(c.expected.dw);
      const inp: Record<string, unknown> = { ...result.inp };
      delete inp.ceiling;
      expect(inp).toEqual(c.expected.inp);
      if (!c.expected.safe) {
        expect(
          `plan B: ${result.n} kwartieren, ${result.blocks.length} blokken`
        ).toBe(c.expected.ret);
      }
    });
  }
});

describe('planB with a charge ceiling', () => {
  const base = fixture.cases.find(c => c.name.startsWith('werkdag nacht'))!;

  it('charges no faster than the ceiling when it is cold', () => {
    const cold = planB({
      ...(base.input as PlannerInput),
      chargeCeilingW: () => 1600,
    });
    expect(cold.inp.ceiling).toBe(1);
    // Rows after the first (a whole quarter): SoC rise × capacity, AC side.
    let prev = cold.rows[0]!.soc;
    for (const r of cold.rows.slice(1)) {
      const acW =
        ((((r.soc - prev) / 100) * 7.2 - (r.dw * 0.25 * 0.95) / 1000) /
          0.91 /
          0.25) *
        1000;
      expect(acW).toBeLessThanOrEqual(1600 + 30);
      prev = r.soc;
    }
  });

  it('plans the same as without one when the ceiling never binds', () => {
    const free = planB({
      ...(base.input as PlannerInput),
      chargeCeilingW: () => 99999,
    });
    expect(free.rows.map(r => r.a).join(',')).toBe(base.expected.a);
  });
});

// 0.4.27: the plan starts from what the battery does now, so that
// leaving it costs the switch threshold too.
describe('planB from what the battery does now', () => {
  const find = (start: string): PlannerInput =>
    fixture.cases.find(c => c.name.startsWith(start))!.input as PlannerInput;
  const first = (input: PlannerInput, startAction: PlanAction): string =>
    planB({ ...input, startAction }).rows[0]!.a;

  it('from SELF, or from an action it does not know, it is the plan of the script', () => {
    for (const name of ['werkdag nacht', 'vlakke prijs']) {
      const input = find(name);
      const main = planB(input);
      expect(planB({ ...input, startAction: 'SELF' })).toEqual(main);
      // D800 exists only while the weekly schedule asks for it.
      expect(planB({ ...input, startAction: 'D800' })).toEqual(main);
      expect(main.inp.st).toBeUndefined();
    }
  });

  it('stays in what the battery does when switching earns next to nothing', () => {
    const flat = find('vlakke prijs');
    expect(first(flat, 'SELF')).toBe('SELF');
    expect(first(flat, 'HOLD')).toBe('HOLD');
    const sat = find('zaterdag 09:15');
    for (const a of ['SELF', 'HOLD', 'G600', 'G2400'] as const) {
      expect(first(sat, a)).toBe(a);
    }
    expect(planB({ ...sat, startAction: 'HOLD' }).inp.st).toBe('HOLD');
  });

  it('switches anyway for a real gain, and where the schedule says so', () => {
    const cheap = find('goedkoop nu');
    for (const a of ['SELF', 'HOLD', 'G600', 'G2400'] as const) {
      expect(first(cheap, a)).toBe('G2400');
    }
    const flat = find('vlakke prijs');
    const r = planB({
      ...flat,
      startAction: 'HOLD',
      constraints: Array(flat.prices.length).fill({
        kind: 'strategy',
        strategy: 'self',
      }),
    });
    expect(new Set(r.rows.map(x => x.a))).toEqual(new Set(['SELF']));
  });

  it('a house load that jumps up and down no longer makes the plan flip', () => {
    const base = find('zaterdag 09:15');
    const t0 = base.nowMs - (base.nowMs % 900_000);
    const stand = (a: string): string => (a.startsWith('G') ? 'G' : a);
    const flips = (fromNow: boolean): number => {
      let n = 0;
      let prev: PlanAction | undefined;
      for (let k = 0; k < 12; k++) {
        const nowMs = t0 + 90_000 + k * 300_000;
        const q = Math.floor((nowMs - t0) / 900_000);
        const a = planB({
          ...base,
          nowMs,
          prices: base.prices.slice(q),
          roofW: base.roofW.slice(q),
          dcW: base.dcW.slice(q),
          houseNowW: k % 2 === 0 ? 650 : 150,
          ...(fromNow && prev !== undefined ? { startAction: prev } : {}),
        }).rows[0]!.a;
        if (prev !== undefined && stand(a) !== stand(prev)) n++;
        prev = a;
      }
      return n;
    };
    expect(flips(false)).toBeGreaterThanOrEqual(3);
    expect(flips(true)).toBe(0);
  });
});

// 0.4.1 (weekly schedule): per quarter only what the schedule allows; the
// rest of the plan works around it.
describe('planB with a schedule (0.4.1)', () => {
  const base = fixture.cases.find(c => c.name.startsWith('werkdag nacht'))!;
  const input = base.input as PlannerInput;
  const n = planB(input).n;
  const all = (c: PlannerInput['constraints'] extends infer T ? T : never) =>
    planB({ ...input, constraints: c });

  it('a strategy everywhere: only those actions', () => {
    const hold = all(Array(n).fill({ kind: 'strategy', strategy: 'hold' }));
    expect(new Set(hold.rows.map(r => r.a))).toEqual(new Set(['HOLD']));
    const sun = all(
      Array(n).fill({ kind: 'strategy', strategy: 'no_grid_charge' })
    );
    expect(sun.rows.every(r => r.a === 'SELF' || r.a === 'HOLD')).toBe(true);
    const keep = all(
      Array(n).fill({ kind: 'strategy', strategy: 'no_discharge' })
    );
    expect(keep.rows.some(r => r.a === 'SELF')).toBe(false);
  });

  it('a free schedule (all null) is the plan of the script', () => {
    expect(all(Array(n).fill(null)).rows).toEqual(planB(input).rows);
  });

  it('charges at a fixed power in a block and plans around it', () => {
    const c = Array(n).fill(null);
    for (let i = 4; i < 8; i++) c[i] = { kind: 'charge', w: 1000 };
    const r = all(c);
    expect(r.rows.slice(4, 8).map(x => x.a)).toEqual(Array(4).fill('G1000'));
    expect(r.rows[5]!.x).toBe(1000);
    // A whole quarter at 1 000 W AC: + 1 × 0.25 × 0.91 kWh in the cells.
    const rise = ((r.rows[5]!.soc - r.rows[4]!.soc) / 100) * 7.2;
    expect(rise).toBeLessThanOrEqual(0.2275 + 0.01);
    expect(r.rows.filter(x => x.a === 'G1000')).toHaveLength(4);
  });

  it('discharges at a fixed power, down to the floor at most', () => {
    const c = Array(n).fill(null);
    for (let i = 0; i < 4; i++) c[i] = { kind: 'discharge', w: 800 };
    const r = all(c);
    expect(r.rows.slice(0, 4).map(x => x.a)).toEqual(Array(4).fill('D800'));
    expect(r.rows[1]!.x).toBe(-800);
    // Falling SoC in a whole quarter: 0.8 × 0.25 ÷ 0.91 kWh, or less at the floor.
    const fall = ((r.rows[1]!.soc - r.rows[2]!.soc) / 100) * 7.2;
    expect(fall).toBeGreaterThanOrEqual(0);
    expect(fall).toBeLessThanOrEqual(0.2198 + 0.01);
    expect(r.rows[3]!.soc).toBeGreaterThanOrEqual(10 - 1e-9);
  });
});

// 0.4.27 (found in the review): with "cheap charging, else zero on the
// meter" a full battery waited for the dear evening by "charging" for hours.
describe('planB with cheap charging, else zero on the meter', () => {
  it('a full battery feeds the house, it does not go on charging', () => {
    const t0 = Date.parse('2026-12-07T05:00:00+01:00');
    const n = 76; // until midnight
    const hour = (i: number): number => 5 + i / 4;
    const input: PlannerInput = {
      nowMs: t0,
      prices: Array.from({ length: n }, (_, i) =>
        hour(i) >= 17 && hour(i) < 21 ? 0.6 : 0.3
      ),
      roofW: Array<number>(n).fill(0),
      dcW: Array<number>(n).fill(0),
      profile: {
        werkdag: Array<number>(96).fill(400),
        weekend: Array<number>(96).fill(400),
      },
      socPct: 100,
      socAgeMs: 1000,
      houseNowW: 400,
      devMinSocPct: 10,
      constraints: Array.from({ length: n }, () => ({
        kind: 'strategy' as const,
        strategy: 'self_charge' as const,
      })),
    };
    expect(planB(input).rows[0]!.a).toBe('SELF');
    // The normal plan may keep it for the evening.
    expect(planB({ ...input, constraints: [] }).rows[0]!.a).toBe('HOLD');
  });
});

describe('localTime', () => {
  it('gives date, quarter and weekday in the time zone', () => {
    expect(
      localTime(Date.UTC(2026, 8, 26, 16, 2, 15), PLAN_B_CONFIG.timeZone)
    ).toEqual({ date: '2026-09-26', hm: '18:02', slot: 72, wd: 'Sat' });
  });

  // 0.5.6: the local time comes from a kept difference with UTC;
  // it must be what Intl gave, also around a clock change.
  it('is what Intl gives, through a year and around a clock change', () => {
    const viaIntl = (t: number, timeZone: string) => {
      const p: Record<string, string> = {};
      const fmt = new Intl.DateTimeFormat('en-GB', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        weekday: 'short',
        hourCycle: 'h23',
      });
      for (const x of fmt.formatToParts(new Date(t))) p[x.type] = x.value;
      return {
        date: `${p.year}-${p.month}-${p.day}`,
        hm: `${p.hour}:${p.minute}`,
        slot: Number(p.hour) * 4 + Math.floor(Number(p.minute) / 15),
        wd: p.weekday ?? '',
      };
    };
    for (const tz of ['Europe/Amsterdam', 'Australia/Lord_Howe', 'UTC']) {
      // Every 5 h 7 min through 2026: all weekdays, months and quarters.
      for (
        let t = Date.UTC(2026, 0, 1) + 123;
        t < Date.UTC(2027, 0, 2);
        t += 307 * 60_000
      ) {
        expect(localTime(t, tz)).toEqual(viaIntl(t, tz));
      }
    }
    // Every minute of the nights the clock changes in Amsterdam.
    for (const at of [Date.UTC(2026, 2, 29, 1), Date.UTC(2026, 9, 25, 1)]) {
      for (let t = at - 4 * 3_600_000; t <= at + 4 * 3_600_000; t += 60_000) {
        expect(localTime(t, 'Europe/Amsterdam')).toEqual(
          viaIntl(t, 'Europe/Amsterdam')
        );
      }
    }
  });

  it('does not ask Intl for every quarter of a plan', () => {
    const proto = Intl.DateTimeFormat.prototype;
    const original = proto.formatToParts;
    let asked = 0;
    proto.formatToParts = function counted(
      this: Intl.DateTimeFormat,
      ...args: Parameters<typeof original>
    ) {
      asked += 1;
      return original.apply(this, args);
    };
    try {
      const fromMs = Date.UTC(2026, 5, 1);
      // Two weeks of quarters: 1 344 moments, 56 blocks of six hours.
      for (let i = 0; i < 14 * 96; i++) {
        localTime(fromMs + i * 900_000, 'Europe/Brussels');
      }
    } finally {
      proto.formatToParts = original;
    }
    expect(asked).toBeLessThanOrEqual(57 * 2);
  });
});

// 0.4.24: a run in progress adds its expected rest to the profile.
describe('planB with a run in progress', () => {
  const base = fixture.cases.find(c => c.name.startsWith('werkdag nacht'))!;
  const input = base.input as PlannerInput;
  const free = planB(input);

  it('without extra load (none, empty or zeros) it is the plan of the script', () => {
    expect(planB({ ...input, extraLoadW: [] }).rows).toEqual(free.rows);
    expect(planB({ ...input, extraLoadW: Array(free.n).fill(0) }).rows).toEqual(
      free.rows
    );
    expect(free.rows.map(r => r.a).join(',')).toBe(base.expected.a);
  });

  it('a washing machine heating for an hour makes the horizon dearer', () => {
    const extra = Array(free.n).fill(0);
    for (let i = 4; i < 8; i++) extra[i] = 2000;
    const busy = planB({ ...input, extraLoadW: extra });
    // 4 quarters × 2 kW × 0.25 h = 2 kWh more to cover, from the grid or
    // the battery: the plan costs more (no export in this night case).
    expect(busy.plan!.costEur).toBeGreaterThan(free.plan!.costEur);
    expect(
      busy.plan!.importKwh +
        (free.plan!.socEndPct - busy.plan!.socEndPct) * 0.072
    ).toBeGreaterThan(free.plan!.importKwh + 1.5);
    // A negative or broken value adds nothing.
    const odd = Array(free.n).fill(0);
    odd[2] = -500;
    odd[3] = NaN;
    expect(planB({ ...input, extraLoadW: odd }).rows).toEqual(free.rows);
  });
});

// 0.5.6: the outside temperature shifts the profile (`loadAdjW`).
describe('planB with a temperature adjustment', () => {
  const base = fixture.cases.find(c => c.name.startsWith('werkdag nacht'))!;
  const input = base.input as PlannerInput;
  const free = planB(input);

  it('none, empty, zeros or broken values: the plan of the script', () => {
    for (const c of fixture.cases) {
      const plain = planB(c.input as PlannerInput);
      for (const loadAdjW of [[], Array(plain.n).fill(0), [NaN, 0, NaN]]) {
        const got = planB({ ...(c.input as PlannerInput), loadAdjW });
        expect(got.rows).toEqual(plain.rows);
        expect(got.plan).toEqual(plain.plan);
      }
    }
    expect(free.rows.map(r => r.a).join(',')).toBe(base.expected.a);
  });

  it('+200 W in quarters 10 to 20 is 200 W more house there', () => {
    const adj = Array(free.n).fill(0);
    for (let i = 10; i <= 20; i++) adj[i] = 200;
    const colder = planB({ ...input, loadAdjW: adj });
    // Past the blend with the house now, so the same sum as an extra load.
    const extra = planB({ ...input, extraLoadW: adj });
    expect(colder.rows).toEqual(extra.rows);
    expect(colder.plan).toEqual(extra.plan);
    expect(colder.plan!.costEur).toBeGreaterThan(free.plan!.costEur);
    // In the first quarters only the profile's share moves.
    const first = Array(free.n).fill(0);
    first[0] = 200;
    expect(planB({ ...input, loadAdjW: first }).plan!.costEur).toBeLessThan(
      planB({ ...input, extraLoadW: [200 / (1 - PLAN_B_CONFIG.blend[0]!)] })
        .plan!.costEur + 1e-9
    );
  });

  it('a negative value never brings the profile below 0', () => {
    const zero = Array<number>(96).fill(0);
    const empty = planB({
      ...input,
      profile: { werkdag: zero, weekend: zero },
    });
    const warm = planB({ ...input, loadAdjW: Array(free.n).fill(-100_000) });
    expect(warm.rows).toEqual(empty.rows);
    expect(warm.plan).toEqual(empty.plan);
    // A little warmer: less to cover than the plain plan.
    const mild = planB({ ...input, loadAdjW: Array(free.n).fill(-50) });
    expect(mild.plan!.costEur).toBeLessThan(free.plan!.costEur);
  });
});

// 0.4.25: a charge cap per quarter (a run on the group).
describe('planB with a charge cap per quarter', () => {
  const base = fixture.cases.find(c => c.name.startsWith('werkdag nacht'))!;
  const input = base.input as PlannerInput;
  const free = planB(input);

  it('without a cap (none, Infinity or broken) it is the plan of the script', () => {
    expect(
      planB({ ...input, chargeCapW: Array(free.n).fill(Infinity) }).rows
    ).toEqual(free.rows);
    expect(
      planB({ ...input, chargeCapW: Array(free.n).fill(-1) }).rows
    ).toEqual(free.rows);
    expect(free.rows.map(r => r.a).join(',')).toBe(base.expected.a);
  });

  it('charges no faster than the cap, and charges anyway where there is room', () => {
    expect(free.rows.some(r => r.a.startsWith('G'))).toBe(true);
    const cap = Array(free.n).fill(Infinity);
    for (let i = 0; i < free.n; i++) if (i % 2 === 0) cap[i] = 0;
    const capped = planB({ ...input, chargeCapW: cap });
    let prev = capped.rows[0]!.soc;
    capped.rows.slice(1).forEach((r, k) => {
      const i = k + 1;
      const acW =
        ((((r.soc - prev) / 100) * 7.2 - (r.dw * 0.25 * 0.95) / 1000) /
          0.91 /
          0.25) *
        1000;
      if (i % 2 === 0) expect(acW).toBeLessThanOrEqual(30);
      prev = r.soc;
    });
    // The charging moves to the quarters with room: the battery still fills.
    const rise = (p: typeof free) =>
      Math.max(...p.rows.map(r => r.soc)) - p.rows[0]!.soc;
    expect(rise(capped)).toBeGreaterThan(rise(free) * 0.6);
  });

  it('0.4.27: says in the row and the block what it really charges with', () => {
    expect(free.rows.some(r => r.w !== undefined)).toBe(false);
    expect(free.blocks.some(b => b.cap !== undefined)).toBe(false);
    const i = free.rows.findIndex((r, k) => k > 0 && r.a.startsWith('G'));
    expect(i).toBeGreaterThan(0);
    const cap = Array(free.n).fill(Infinity);
    cap[i] = 500;
    cap[i + 1] = 400;
    const p = planB({ ...input, chargeCapW: cap });
    for (const [k, r] of p.rows.entries()) {
      if (r.w === undefined) continue;
      expect([i, i + 1]).toContain(k);
      expect(r.w).toBeLessThanOrEqual(cap[k]);
      expect(r.w).toBeLessThan(r.x);
    }
    const held = p.rows.filter(r => r.w !== undefined);
    expect(held.length).toBeGreaterThan(0);
    const inBlocks = p.blocks.flatMap(b => (b.cap ? [b.cap] : []));
    expect(inBlocks.reduce((s, c) => s + c.n, 0)).toBe(held.length);
    for (const c of inBlocks) expect([500, 400]).toContain(c.w);
  });

  it('0.4.27: the group does not get the blame for a battery that is full or cold', () => {
    const config = {
      ...PLAN_B_CONFIG,
      chgTop: [
        [0.97, 555],
        [0.99, 250],
      ] as const,
    };
    // Charging for two hours, whatever the price.
    const constraints = Array.from({ length: free.n }, (_, i) =>
      i < 8 ? ({ kind: 'charge', w: 2400 } as const) : null
    );
    const run = (socPct: number, group: number, cold?: number) => {
      const all = (w: number) => Array<number>(free.n).fill(w);
      return planB(
        {
          ...input,
          socPct,
          constraints,
          chargeCapW: all(group),
          ...(cold === undefined ? {} : { coldCapW: all(cold) }),
        },
        config
      );
    };
    const marked = (p: ReturnType<typeof planB>): number =>
      p.rows.filter(r => r.w !== undefined).length;
    // Almost full: it takes less than the group leaves.
    for (const soc of [97.2, 98.5]) {
      const full = run(soc, 1100);
      expect(full.rows[0]!.a).toBe('G2400');
      expect(marked(full)).toBe(0);
      expect(full.blocks.every(b => b.cap === undefined)).toBe(true);
    }
    // Cold (1 600 W) and the group leaves more: the cold.
    const cold = run(40, 2200, 1600);
    expect(marked(cold)).toBe(0);
    expect(cold.rows.map(r => r.soc)).toEqual(
      run(40, Infinity, 1600).rows.map(r => r.soc)
    );
    // Cold, and the group leaves less; or nothing at all: the group.
    expect(run(40, 1100, 1600).rows[0]!.w).toBe(1100);
    expect(run(40, 0, 1600).rows[0]!.w).toBe(0);
  });
});

describe('0.5.5: the cells’ limits per 10 % of charge', () => {
  const N = 24;
  // Saturday 12-12-2026 20:00 local, on the quarter.
  const NOW = Date.parse('2026-12-12T19:00:00Z');
  const zeros = Array<number>(N).fill(0);
  const input = (over: Partial<PlannerInput> = {}): PlannerInput => ({
    nowMs: NOW,
    prices: Array<number>(N).fill(0.3),
    roofW: zeros,
    dcW: zeros,
    profile: {
      werkdag: Array<number>(96).fill(380),
      weekend: Array<number>(96).fill(380),
    },
    socPct: 30,
    socAgeMs: 0,
    houseNowW: null,
    devMinSocPct: 10,
    ...over,
  });
  const all = <T>(x: T): T[] => Array<T>(N).fill(x);
  const rise = (p: ReturnType<typeof planB>, from: number): number[] => {
    let prev = from;
    return p.rows.map(r => {
      const d = Math.round((r.soc - prev) * 100) / 100;
      prev = r.soc;
      return d;
    });
  };
  // Sunpura's table at 5–10 °C with 3 packs (W at the cells).
  const COLD = [3600, 3600, 2160, 1440, 1440, 1440, 1440, 1440, 1440, 1440];

  it('charges at the charge it has: 0,2C from 30 %, 5 % a quarter', () => {
    const p = planB({
      ...input({ socPct: 10, constraints: all({ kind: 'charge', w: 2400 }) }),
      coldCellW: all(COLD),
    });
    const r = rise(p, 10);
    // Below 20 %: the inverter (2 400 W × 91 % = 2 184 W at the cells).
    expect(r[0]).toBeCloseTo(7.58, 1);
    // From 30 %: 1 440 W at the cells = 5 % of 7,2 kWh a quarter.
    const at30 = p.rows.findIndex(x => x.soc >= 35);
    for (const d of r.slice(at30 + 1, at30 + 8)) expect(d).toBeCloseTo(5, 2);
    // Without the table: the inverter all the way.
    const free = planB(
      input({ socPct: 10, constraints: all({ kind: 'charge', w: 2400 }) })
    );
    expect(rise(free, 10)[5]).toBeCloseTo(7.58, 1);
  });

  it('no limit (null) or a list without effect: the same plan', () => {
    const base = input({ constraints: all({ kind: 'charge', w: 2400 }) });
    const free = planB(base).rows.map(r => r.soc);
    expect(
      planB({ ...base, coldCellW: all(null) }).rows.map(r => r.soc)
    ).toEqual(free);
    const wide = all(Array<number>(10).fill(9999));
    planB({ ...base, coldCellW: wide }).rows.forEach((r, i) =>
      expect(r.soc).toBeCloseTo(free[i]!, 6)
    );
  });

  it('a quarter colder than the table allows: no charging at all', () => {
    const p = planB({
      ...input({ constraints: all({ kind: 'charge', w: 2400 }) }),
      coldCellW: all(Array<number>(10).fill(0)),
    });
    expect(p.rows.every(r => r.soc === 30)).toBe(true);
  });

  it('discharging: the lowest the cells give on the way down', () => {
    const busy = {
      werkdag: Array<number>(96).fill(2000),
      weekend: Array<number>(96).fill(2000),
    };
    const self = all({ kind: 'strategy', strategy: 'self' } as const);
    const out = [500, 500, 500, 500, 1000, 1000, 1000, 1000, 1000, 1000];
    const p = planB({
      ...input({ socPct: 45, profile: busy, constraints: self }),
      coldCellOutW: all(out),
    });
    const r = rise(p, 45);
    // 45 %: at most 1 100 W can take it to 40,8 %: still 1 000 W.
    expect(r[0]).toBeCloseTo(-3.47, 2);
    // From 41,5 % it could reach below 40 %: 500 W, 1,74 % a quarter.
    expect(r[1]).toBeCloseTo(-1.74, 1);
    expect(r[5]).toBeCloseTo(-1.74, 1);
    // Without it: 1 100 W at the socket (1 209 W at the cells).
    const free = planB(input({ socPct: 45, profile: busy, constraints: self }));
    expect(rise(free, 45)[1]).toBeCloseTo(-4.2, 1);
  });
});
