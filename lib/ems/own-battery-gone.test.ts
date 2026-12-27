import { describe, expect, it } from 'vitest';
import { ID, USE_B, world } from '../../test/set-world';

/**
 * 0.7.1: the power of the app's own battery is always recorded. Of a battery
 * that Homey no longer has that is no use of a device in the house.
 */

const WASH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

describe('a battery of this app that was removed from Homey', () => {
  it('is no appliance, whatever the app recorded of it', async () => {
    const x = world({ second: true, saved: USE_B });
    const nowS = Math.floor(x.w.now / 1000);
    for (const [deviceId, deviceName] of [
      [ID.bat, 'Thuisaccu'],
      [ID.bat2, 'Tweede accu'],
      [WASH, 'Wasmachine'],
    ] as const) {
      const id = x.s.ensureSignal(
        {
          key: `${deviceId}/measure_power`,
          deviceId,
          capability: 'measure_power',
          deviceName,
          title: 'Power',
          units: 'W',
          kind: 'gauge',
        },
        nowS - 86_400
      );
      x.s.writeAggregates('quarter', [
        {
          signalId: id,
          ts: nowS - (nowS % 900) - 7200,
          n: 15,
          mean: 2000,
          min: 2000,
          max: 2000,
          first: 2000,
          last: 2000,
          delta: null,
          rise: null,
        },
      ]);
    }
    const names = () => (x.service.status().appliances ?? []).map(a => a.name);
    await x.run();
    expect(names()).toEqual(['Wasmachine']);
    // Paired anew: Homey gives it another id, the old one is gone.
    x.w.aGone = true;
    await x.run();
    expect(names()).toEqual(['Wasmachine']);
    x.restart();
    await x.run();
    expect(names()).toEqual(['Wasmachine']);
  });
});
