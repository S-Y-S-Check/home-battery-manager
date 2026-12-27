import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { planB, type PlannerInput } from './planner';

// 0.5.6: the optional correction on the learned profile (loadAdjW).
// Without it, empty or all zeros, the plan is the script's (the equality
// test itself is in planner.test.ts and stays as it is).
interface Fixture {
  cases: Array<{
    name: string;
    input: PlannerInput;
    expected: { a: string };
  }>;
}

const fixture = JSON.parse(
  readFileSync(
    join(__dirname, '..', '..', 'test', 'fixtures', 'ems-plan-b.json'),
    'utf8'
  )
) as Fixture;

describe('planB with a correction on the profile (0.5.6, loadAdjW)', () => {
  it('absent, empty, zeros or broken: the plan of the script, in every case', () => {
    for (const c of fixture.cases) {
      const free = planB(c.input);
      const n = c.input.prices.length;
      expect(planB({ ...c.input, loadAdjW: [] }).rows).toEqual(free.rows);
      expect(planB({ ...c.input, loadAdjW: Array(n).fill(0) })).toEqual(free);
      expect(planB({ ...c.input, loadAdjW: Array(n).fill(NaN) }).rows).toEqual(
        free.rows
      );
      expect(free.rows.map(r => r.a).join(',')).toBe(c.expected.a);
    }
  });

  const base = fixture.cases.find(c => c.name.startsWith('werkdag nacht'))!;
  const input = base.input;
  const n = input.prices.length;

  it('more use counts as that much more load on the profile', () => {
    // The same arithmetic as a run in progress of 200 W in those quarters:
    // (1 − blend) × (profile + 200) + blend × the house now.
    const adj = Array<number>(n).fill(0);
    for (let i = 10; i <= 20; i++) adj[i] = 200;
    const more = planB({ ...input, loadAdjW: adj });
    expect(more).toEqual(planB({ ...input, extraLoadW: adj }));
    expect(more.plan!.costEur).toBeGreaterThan(planB(input).plan!.costEur);
  });

  it('a run in progress comes on top of the corrected profile', () => {
    const adj = Array<number>(n).fill(150);
    const run = Array<number>(n).fill(0);
    for (let i = 4; i < 8; i++) run[i] = 2000;
    expect(planB({ ...input, loadAdjW: adj, extraLoadW: run })).toEqual(
      planB({ ...input, extraLoadW: run.map(x => x + 150) })
    );
  });

  it('less use never brings the profile below 0', () => {
    const flat = (w: number): Array<number | null> =>
      Array<number | null>(96).fill(w);
    const full = {
      ...input,
      profile: { werkdag: flat(300), weekend: flat(300) },
    };
    const none = { ...input, profile: { werkdag: flat(0), weekend: flat(0) } };
    expect(planB({ ...full, loadAdjW: Array(n).fill(-100000) })).toEqual(
      planB(none)
    );
    expect(planB({ ...full, loadAdjW: Array(n).fill(-300) })).toEqual(
      planB(none)
    );
    // Half of it off: between the two.
    const half = planB({ ...full, loadAdjW: Array(n).fill(-150) }).plan!;
    expect(half.importKwh).toBeLessThanOrEqual(planB(full).plan!.importKwh);
    expect(half.importKwh).toBeGreaterThanOrEqual(planB(none).plan!.importKwh);
  });
});
