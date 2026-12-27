import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EXEC_CONFIG } from '../../lib/ems/exec';
import { LiveSteer } from '../../lib/ems/live';
import type { PlanResult } from '../../lib/ems/planner';
import { workModeFromRegisters } from '../../lib/protocol/control';
import { decodeSlot } from '../../lib/protocol/slot';
import { liveBatteryOf, startDevice, type TestDevice } from '../battery-device';
import jetSingleUnit from '../fixtures/jet-single-unit.json';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';

// 0.4.27 (found in the safety check): under a ceiling of the group guard the
// plan stops charging, and that command is lost or never confirmed. The
// guard's next minute must not write the old charge power back: the battery
// would then charge from the grid for the rest of the quarter. The real
// device code against the simulated battery, read back from its registers.
const Q = 900_000;
const q0 = Date.parse('2026-12-12T14:00:00Z');

let sim: AeccSimulator;
let device: TestDevice;
beforeEach(async () => {
  sim = await AeccSimulator.start({
    scenario: jetSingleUnit as unknown as Scenario,
  });
  device = await startDevice(sim.port);
});
afterEach(async () => {
  await device.onUninit();
  await sim.stop();
});

/** What the battery really does: self, device or "homey/<W>". */
function doing(): string {
  const r = (k: string): string | undefined => sim.registers.get(k);
  const mode = workModeFromRegisters(r('3021'), r('3022'), r('3030'));
  if (mode === 'self_consumption') return 'device';
  if (mode === 'self_consumption_local') return 'self';
  const slot = decodeSlot(r('3003') ?? '');
  const w = slot?.powerW ?? 0;
  return `homey/${slot?.direction === 'discharge' ? -w : w}`;
}

function plan(nowMs: number, a: string): PlanResult {
  const t = nowMs - (nowMs % Q);
  return {
    safe: false,
    reason: null,
    start: t,
    n: 2,
    rows: [0, 1].map(i => ({
      t: t + i * Q,
      a,
      x: a.startsWith('G') ? 2400 : 0,
      soc: 48 + i * 8,
      p: 0.3,
      rw: 0,
      dw: 0,
    })),
    blocks: [],
    plan: null,
    ref: null,
    inp: { soc: 40, socAgeS: 5, houseNow: 400 },
  } as unknown as PlanResult;
}

describe('Live under a ceiling of the group guard', () => {
  for (const how of ['lost', 'unanswered'] as const) {
    for (const [next, want] of [
      ['HOLD', 'homey/0'],
      ['SELF', 'self'],
    ] as const) {
      it(`the switch to ${next} is ${how}: no charging again`, async () => {
        const steer = new LiveSteer({
          battery: () => liveBatteryOf(device),
          notify: async () => undefined,
          toShadow: () => undefined,
          log: () => undefined,
          error: () => undefined,
        });
        const run = async (nowMs: number, a: string): Promise<void> => {
          const at = doing();
          const socket = at.startsWith('homey/')
            ? Number(at.slice(6)) + 38
            : -400;
          await steer.run({
            nowMs,
            plan: plan(nowMs, a),
            config: { ...EXEC_CONFIG, liveNotBefore: 0 },
            selfMode: 'self',
            soc: 40,
            dataAgeS: 5,
            p1W: 400 + socket,
            socketW: socket,
            pvW: 0,
            otherSwitch: false,
            noOtherEms: false,
          });
        };
        await run(q0 + 90_000, 'G2400');
        await steer.setGroupCap(1150);
        expect(doing()).toBe('homey/1150');

        sim.writes = how;
        await run(q0 + Q + 90_000, next);
        sim.writes = 'ok';
        // Unanswered: the battery did it, only the answer got lost.
        const then = how === 'lost' ? 'homey/1150' : want;
        expect(doing()).toBe(then);

        // The guard's next minute leaves it at that …
        await steer.setGroupCap(1150);
        expect(doing()).toBe(then);
        // … and the next plan run gets it right.
        await run(q0 + Q + 390_000, next);
        expect(doing()).toBe(want);
      });
    }
  }
});
