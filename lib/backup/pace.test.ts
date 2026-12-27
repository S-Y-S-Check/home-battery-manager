import { afterEach, describe, expect, it, vi } from 'vitest';
import { inParts, Pace, SWEEP_MS, WORK_MS } from './pace';

/** A clock that only goes on when work is done. */
let ms = 0;
const clock = (): void => {
  ms = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => ms);
};
const g = globalThis as { gc: (() => void) | undefined };
const gc = g.gc;
afterEach(() => {
  vi.restoreAllMocks();
  g.gc = gc;
});

describe('work in small parts', () => {
  it('rests after so long at work, and counts again from the end of the rest', async () => {
    clock();
    const rests: number[] = [];
    const pace = new Pace(async () => {
      rests.push(ms);
      ms += 100;
    });
    for (let i = 0; i < 7; i++) {
      ms += WORK_MS / 2;
      await pace.step();
    }
    expect(rests).toEqual([1025, 1150, 1275]);
  });

  it('collects what is left behind now and then, where Homey gives that', async () => {
    clock();
    let swept = 0;
    g.gc = () => void (swept += 1);
    const pace = new Pace(async () => {});
    const steps = async (n: number): Promise<void> => {
      for (let i = 0; i < n; i++) {
        ms += WORK_MS;
        await pace.step();
      }
    };
    const often = SWEEP_MS / WORK_MS;
    await steps(often - 1);
    expect(swept).toBe(0);
    await steps(1);
    expect(swept).toBe(1);
    await steps(often);
    expect(swept).toBe(2);
    g.gc = undefined;
    await steps(often);
    expect(swept).toBe(2);
  });

  let rests = 0;
  /** Each part takes `cost` ms for 100; gives how big the parts were. */
  async function sizes(cost: (n: number) => number, to = 5000) {
    clock();
    const out: number[] = [];
    let at = 0;
    rests = 0;
    await inParts(
      new Pace(async () => void (rests += 1)),
      { from: 0, to, first: 200, least: 100, most: 1600 },
      (a, b) => {
        // Nothing is skipped and nothing comes twice.
        expect(a).toBe(at);
        at = b;
        out.push(b - a);
        ms += cost(out.length) * ((b - a) / 100);
      }
    );
    expect(at).toBe(to);
    return out;
  }
  it('takes as much at a time as fits: never more than four times as much', async () => {
    expect(await sizes(() => 0)).toEqual([200, 800, 1600, 1600, 800]);
    // 10 ms for 500 of them.
    expect((await sizes(() => 2)).slice(0, 4)).toEqual([200, 500, 500, 500]);
  });
  it('goes back at once when it gets slower, down to the least', async () => {
    const slow = (n: number): number => (n < 4 ? 1 : 50);
    expect((await sizes(slow)).slice(0, 7)).toEqual([
      200, 800, 1000, 1000, 100, 100, 100,
    ]);
    // 20 ms for the first three, 500 for the fourth, 50 for each after it.
    expect(rests).toBe(1 + 20);
  });
  it('has nothing to do without a range', async () => {
    expect(await sizes(() => 1, 0)).toEqual([]);
  });
});
