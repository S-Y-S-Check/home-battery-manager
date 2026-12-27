import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  replayWay as replayWay055,
  SolarReplay as SolarReplay055,
} from '../../test/frozen/solar-replay-055';
import { DAYS, SETUP } from '../../test/replay-days';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import {
  PLANS_PER_STEP,
  replayWay,
  REPLAY_WAYS,
  SOLAR_EVAL_KEY,
  SOLAR_EVAL_VERSION,
  SolarReplay,
  type ReplayStep,
} from './solar-replay';

/**
 * 0.5.6: the replay of the solar advice became an engine for other plan
 * settings too (`WaySpec`). `test/frozen/solar-replay-055.ts` is the engine
 * of 0.5.5 (commit a7ad0a0), unchanged but for its import paths, so it runs
 * with the planner and the day model of now: for the five ways of the solar
 * advice old and new must give the same number on the same days.
 */

beforeAll(() => {
  vi.stubGlobal('setTimeout', (fn: () => void) => setImmediate(fn));
});
afterAll(() => void vi.unstubAllGlobals());

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

describe('0.5.6: the solar advice, old engine against new', () => {
  it('still one version, 6 plans per step and the same five ways', () => {
    expect(SOLAR_EVAL_VERSION).toBe(1);
    expect(PLANS_PER_STEP).toBe(6);
    expect(REPLAY_WAYS).toEqual(['50', '75', '100', '125', 'm']);
  });

  for (const day of DAYS) {
    it(`${day.name}: the same net cost for every way`, async () => {
      const setup = { ...SETUP, model: day.model ?? SETUP.model };
      const nets = new Set<number>();
      for (const way of REPLAY_WAYS) {
        const now = await replayWay(day.input, way, setup);
        const then = await replayWay055(day.input, way, setup);
        expect(now, `${day.name} · ${way}`).toBe(then);
        nets.add(now);
      }
      // A real comparison: a number per way, not NaN.
      expect([...nets].every(Number.isFinite)).toBe(true);
    }, 120_000);
  }

  it('the row that is kept is the same, byte for byte', async () => {
    const day = DAYS[1]!;
    const step: ReplayStep = {
      ...SETUP,
      nowS: day.input.startS + 2 * 86400,
      today: '2027-04-10',
      dates: () => [day.input.date],
      load: async () => day.input,
    };
    const rowOf = async (
      r: Pick<SolarReplay, 'load' | 'step'>
    ): Promise<string> => {
      const s = new SqliteStorage(sqlite, null);
      r.load(s, 0, 2e9);
      for (let k = 0; k < 200 && !(await r.step(s, step)); k++);
      const rows = s.readContextFor(['ems:eval'], 0, 2e9, SOLAR_EVAL_KEY);
      expect(rows).toHaveLength(1);
      return rows[0]!.value!;
    };
    const now = await rowOf(new SolarReplay());
    const then = await rowOf(new SolarReplay055());
    expect(now).toBe(then);
    expect(Object.keys(JSON.parse(now).net)).toEqual([...REPLAY_WAYS]);
  }, 120_000);
});
