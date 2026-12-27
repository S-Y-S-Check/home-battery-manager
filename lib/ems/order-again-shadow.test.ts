import { describe, expect, it } from 'vitest';
import { quickWorld } from '../../test/quick-world';
import type { LiveBattery } from './live';
import type { LiveCommand } from './steer';

/**
 * 0.6.9: the whole steering, with a battery that is back after a power cut:
 * who gives it its order again, and what happens when it is removed.
 */
type Raw = LiveBattery & { key: string };
type Deps = { deps: { batteries: () => Raw[]; battery: () => Raw | null } };

function world() {
  const a = quickWorld({ soc: 60 }, { emsSchedule: { base: 'self' } });
  const lost = {
    off: false,
    order: false,
    unanswered: false,
    asked: [] as LiveCommand[],
  };
  const { deps } = a.x.service as unknown as Deps;
  const before = deps.batteries;
  deps.batteries = () =>
    before().map(b => ({
      ...b,
      controlOff: () => lost.off,
      orderUnanswered: () => lost.unanswered,
      orderLost: cmd => {
        lost.asked.push(cmd);
        return lost.order;
      },
      apply: async cmd => {
        if (lost.order) lost.order = lost.off = false;
        lost.unanswered = false;
        return b.apply(cmd);
      },
    }));
  deps.battery = () => deps.batteries()[0] ?? null;
  return { a, lost, deps };
}

describe('ShadowService: the order again', () => {
  it('within a minute, once, and never when nothing was lost', async () => {
    const { a, lost } = world();
    await a.minutes(12);
    const n = a.log.length;
    expect(lost.asked.length).toBeGreaterThan(3);
    lost.off = lost.order = true;
    await a.minutes(2);
    expect(a.log).toHaveLength(n + 1);
    expect(a.log.at(-1)).toMatch(/ self$/);
    await a.minutes(60);
    expect(a.log).toHaveLength(n + 1);
  });
});

describe('ShadowService: an order by hand without an answer', () => {
  it('the battery may have done it: Live gives its own again, once', async () => {
    const { a, lost } = world();
    a.x.settings.set('emsSchedule', { base: 'hold' });
    await a.minutes(12);
    const n = a.log.length;
    lost.unanswered = true;
    await a.minutes(6);
    expect(a.log.slice(n).map(l => l.slice(-4))).toEqual([' 0 W']);
    await a.minutes(20);
    expect(a.log).toHaveLength(n + 1);
    expect(a.x.settings.get('emsMode')).toBe('live');
  });
});

describe('ShadowService: the battery is removed', () => {
  it('one order, Shadow, and nothing more after it', async () => {
    const { a, deps } = world();
    a.x.settings.set('emsSchedule', { base: 'hold' });
    await a.minutes(12);
    expect(a.log.at(-1)).toMatch(/ 0 W$/);
    const b = deps.battery()!;
    const n = a.log.length;
    await a.x.service.batteryRemoved(b, b.key);
    a.state.away = true;
    await a.minutes(20);
    expect(a.x.settings.get('emsMode')).toBe('shadow');
    expect(a.log.slice(n).map(l => l.split(' ').at(-1))).toEqual(['self']);
    expect(a.x.service.liveHolds()).toBe(false);
  });
});
