import { expect, it } from 'vitest';
import { RecorderService } from '../../lib/recorder/service';
import { startDevice } from '../battery-device';
import sunpura from '../fixtures/sunpura-pv-and-ac.json';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { PacedClock } from './paced-clock';

/**
 * 0.7.1: five minutes after every new connection one event says what the
 * battery told of its own control meanwhile.
 */
it('a battery that comes back and switches its control off after a minute', async () => {
  const clock = new PacedClock();
  const sim = await AeccSimulator.start({
    now: clock.now,
    scenario: sunpura as unknown as Scenario,
    namedRegisters: true,
    registerReads: false,
  });
  sim.controlStatus = true;
  sim.registers.set('3000', '1');
  const events: Array<[string, string, Record<string, unknown>]> = [];
  const device = await startDevice(
    sim.port,
    {
      recorderService: Object.assign(Object.create(RecorderService.prototype), {
        noteEvent: (kind: string, text: string, data: object) =>
          void events.push([kind, text, data as Record<string, unknown>]),
        recordControlWrite: () => undefined,
        recordRegisterChanges: () => undefined,
        storageHandle: () => null,
      }),
    },
    { clock }
  );
  try {
    await clock.until(() => sim.requests.length > 5, 60);
    await clock.wait(60);
    sim.registers.set('3000', '0');
    const writes = (): number =>
      sim.requests.filter(r => r.raw.includes('"Set"')).length;
    await clock.until(() => events.length > 0, 400);
    const [kind, text, data] = events[0]!;
    expect(kind).toBe('battery_control');
    expect(text).toMatch(
      /^connected: its own control was on, off from \d+ s \(\d+ answers in \d+ s\)$/
    );
    expect(data).toMatchObject({
      turns: [
        [0, true],
        [expect.any(Number), false],
      ],
    });
    expect(JSON.stringify(data)).not.toContain('SIMSN');
    expect(writes()).toBe(0);
  } finally {
    await device.onUninit();
    clock.stop();
    await sim.stop();
  }
}, 40_000);
