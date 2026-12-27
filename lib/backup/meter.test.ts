import { afterEach, describe, expect, it, vi } from 'vitest';
import { Meter } from './meter';

/** What `monitorEventLoopDelay` gives; one that says 0 when it is not asked. */
const delay = vi.hoisted(() => ({
  on: false,
  made: 0,
  broken: false,
  worst: 0,
}));
vi.mock('node:perf_hooks', () => ({
  monitorEventLoopDelay: () => {
    if (delay.broken) throw new Error('not here');
    delay.made += 1;
    return {
      enable: () => void (delay.on = true),
      disable: () => void (delay.on = false),
      get max() {
        return delay.worst;
      },
    };
  },
}));
afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(delay, { on: false, made: 0, broken: false, worst: 0 });
});
const MB = 1024 * 1024;

describe('what a job costs', () => {
  it('counts from its own beginning, and stops listening at the end', () => {
    let ms = 5000;
    vi.spyOn(performance, 'now').mockImplementation(() => ms);
    const cpu = vi
      .spyOn(process, 'cpuUsage')
      .mockReturnValueOnce({ user: 7e6, system: 1e6 })
      .mockReturnValueOnce({ user: 2_200_000, system: 700_000 });
    vi.spyOn(process.memoryUsage, 'rss').mockReturnValue(50 * MB);
    const meter = new Meter();
    expect(delay.on).toBe(true);
    ms += 8600;
    delay.worst = 58.4e6;
    expect(meter.stop('make', 2)).toEqual({
      kind: 'make',
      tookS: 9,
      cpuS: 3,
      topMb: 50,
      // Its own beat of 10 ms is no standstill.
      stillMs: 48,
      warned: 2,
    });
    // Only what was used since.
    expect(cpu).toHaveBeenLastCalledWith({ user: 7e6, system: 1e6 });
    expect(delay).toMatchObject({ on: false, made: 1 });
  });

  it('keeps the highest memory it saw, also when that is the last', () => {
    const rss = vi.spyOn(process.memoryUsage, 'rss');
    const top = (...mb: number[]): number => {
      const meter = new Meter();
      for (const x of mb.slice(0, -1)) {
        rss.mockReturnValueOnce(x * MB);
        meter.look();
      }
      rss.mockReturnValueOnce(mb.at(-1)! * MB);
      return meter.stop('check', 0).topMb;
    };
    expect(top(40, 71, 60)).toBe(71);
    expect(top(40, 71, 80)).toBe(80);
  });

  it('a Homey that hides it: the highest since the app began, or nothing', () => {
    const no = (): never => {
      throw new Error('ENOSYS');
    };
    vi.spyOn(process.memoryUsage, 'rss').mockImplementation(no);
    const most = vi
      .spyOn(process, 'resourceUsage')
      .mockReturnValue({ maxRSS: 90 * 1024 } as NodeJS.ResourceUsage);
    expect(new Meter().stop('merge', 0).topMb).toBe(90);
    most.mockImplementation(no);
    vi.spyOn(process, 'cpuUsage').mockImplementation(no);
    delay.broken = true;
    expect(new Meter().stop('merge', 1)).toEqual({
      kind: 'merge',
      tookS: 0,
      cpuS: 0,
      topMb: 0,
      stillMs: 0,
      warned: 1,
    });
  });
});
