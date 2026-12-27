import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BATTERIES_KEY } from '../../lib/ems/battery-set-read';
import { workModeFromRegisters } from '../../lib/protocol/control';
import { decodeSlot } from '../../lib/protocol/slot';
import { SessionRegistry } from '../../lib/session-registry';
import {
  batteryHandleOf,
  startDevice,
  type TestDevice,
} from '../battery-device';
import jetSingleUnit from '../fixtures/jet-single-unit.json';
import { USE_A, USE_B, USE_BOTH, world, type Options } from '../set-world';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';

/**
 * 0.5.6: two batteries, each a protocol simulator on its own port,
 * and two real battery devices on ONE session registry, as in the app.
 *  - A write for one battery never reaches the other, and a battery that
 *    loses writes, does not answer or is off the network does not hold up
 *    the other.
 *  - With two paired and one in use, Live writes to that one only, also
 *    when Homey's list and the app's list are in opposite order.
 *  - With two in use Live is refused and neither battery gets a control
 *    write; taking the second into use while Live runs hands the first
 *    one back and then writes nothing more.
 */

let simA: AeccSimulator;
let simB: AeccSimulator;
let devA: TestDevice;
let devB: TestDevice;
let base: { a: number; b: number };
/** What each battery did before the test touched anything. */
let start: { a: string; b: string };

/** Control writes a simulator received (what steers the battery). */
function controlWrites(sim: AeccSimulator): number {
  return sim.requests.filter(
    r =>
      typeof r.parsed === 'object' &&
      r.parsed !== null &&
      'SetControlInfo' in r.parsed
  ).length;
}
const written = (): { a: number; b: number } => ({
  a: controlWrites(simA) - base.a,
  b: controlWrites(simB) - base.b,
});

/** What a battery really does: self, device or "homey/<W>". */
function doing(sim: AeccSimulator): string {
  const r = (k: string): string | undefined => sim.registers.get(k);
  const mode = workModeFromRegisters(r('3021'), r('3022'), r('3030'));
  if (mode === 'self_consumption') return 'device';
  if (mode === 'self_consumption_local') return 'self';
  const slot = decodeSlot(r('3003') ?? '');
  const w = slot?.powerW ?? 0;
  return `homey/${slot?.direction === 'discharge' ? -w : w}`;
}

beforeEach(async () => {
  const scenario = jetSingleUnit as unknown as Scenario;
  simA = await AeccSimulator.start({ scenario });
  simB = await AeccSimulator.start({ scenario });
  const sessions = new SessionRegistry();
  devA = await startDevice(simA.port, { sessions }, { dataId: 'pair-a' });
  devB = await startDevice(
    simB.port,
    { sessions },
    { dataId: 'pair-b', name: 'Tweede accu' }
  );
  base = { a: controlWrites(simA), b: controlWrites(simB) };
  start = { a: doing(simA), b: doing(simB) };
});
afterEach(async () => {
  await devA.onUninit();
  await devB.onUninit();
  await simA.stop();
  await simB.stop();
});

describe('two devices on one registry', () => {
  it('each device has its own battery', async () => {
    expect(simA.port).not.toBe(simB.port);
    expect(batteryHandleOf(devA).key).not.toBe(batteryHandleOf(devB).key);
    expect(batteryHandleOf(devA).id).toBe('pair-a');
    expect(batteryHandleOf(devB).id).toBe('pair-b');
  });

  it('writes for A never reach B', async () => {
    const before = doing(simB);
    expect(
      (await devA.applyLiveCommand({ kind: 'power', watts: 1200 })).ok
    ).toBe(true);
    expect(doing(simA)).toBe('homey/1200');
    expect(doing(simB)).toBe(before);
    expect(written().a).toBeGreaterThan(0);
    expect(written().b).toBe(0);
    // And the other way round.
    const a = written().a;
    expect(
      (await devB.applyLiveCommand({ kind: 'power', watts: -600 })).ok
    ).toBe(true);
    expect(doing(simB)).toBe('homey/-600');
    expect(doing(simA)).toBe('homey/1200');
    expect(written().a).toBe(a);
    expect(devA.getCapabilityValue('target_power')).toBe(1200);
    expect(devB.getCapabilityValue('target_power')).toBe(-600);
  });

  it.each(['lost', 'unanswered'] as const)(
    'A %s its writes: B is written as usual',
    async how => {
      simA.writes = how;
      let aDone = false;
      const a = devA
        .applyLiveCommand({ kind: 'power', watts: 1200 })
        .finally(() => void (aDone = true));
      const b = await devB.applyLiveCommand({ kind: 'power', watts: 600 });
      expect(b.ok).toBe(true);
      expect(b.ms).toBeLessThan(2000);
      // B is done while A still waits for its answer.
      expect(aDone).toBe(false);
      expect(doing(simB)).toBe('homey/600');
      expect((await a).ok).toBe(false);
      simA.writes = 'ok';
    }
  );

  it('A off the network: B is written as usual', async () => {
    simA.setOffline(true);
    const a = devA.applyLiveCommand({ kind: 'power', watts: 1200 });
    const b = await devB.applyLiveCommand({ kind: 'power', watts: 600 });
    expect(b.ok).toBe(true);
    expect(b.ms).toBeLessThan(2000);
    expect(doing(simB)).toBe('homey/600');
    expect((await a).ok).toBe(false);
    expect(written().a).toBe(0);
    simA.setOffline(false);
  });
});

describe('the plan service with two real devices', () => {
  const real = {
    a: () => batteryHandleOf(devA),
    b: () => batteryHandleOf(devB),
  };
  const live = (o: Options) =>
    world({ mode: 'live', second: true, real, ...o });

  it.each([
    ['the first in use', { saved: USE_A }, 'a'],
    [
      'the first in use, Homey lists the second first',
      { saved: USE_A, bFirst: true },
      'a',
    ],
    [
      'the first in use, the app lists the second first',
      { saved: USE_A, listReversed: true },
      'a',
    ],
    ['the second in use', { saved: USE_B }, 'b'],
    [
      'the second in use, lists in opposite order',
      { saved: USE_B, listReversed: true },
      'b',
    ],
    [
      'never saved, the app lists the second first',
      { listReversed: true },
      'a',
    ],
  ] as const)(
    'Live, %s: every control write lands on that battery',
    async (_name, o, which) => {
      const x = live(o);
      for (let i = 0; i < 4; i++) await x.run();
      expect(x.service.status().steer?.live.active).toBe(true);
      const n = written();
      const other = which === 'a' ? 'b' : 'a';
      expect(n[which]).toBeGreaterThan(0);
      expect(n[other]).toBe(0);
      expect(doing(which === 'a' ? simA : simB)).toMatch(/^homey\//);
      expect(doing(which === 'a' ? simB : simA)).toBe(start[other]);
      x.service.stop();
    }
  );

  it('two that cannot be matched: Live is refused, no control write', async () => {
    const x = live({ saved: USE_A, blind: true });
    for (let i = 0; i < 4; i++) await x.run();
    expect(x.settings.get('emsMode')).toBe('shadow');
    expect(written()).toEqual({ a: 0, b: 0 });
    expect(x.service.status().batteries?.live.why).toBe('match');
    x.service.stop();
  });

  it('two in use: the lock is closed and neither gets a control write all evening', async () => {
    const x = live({ saved: USE_BOTH });
    for (let i = 0; i < 48; i++) {
      // The user tries Live again every hour.
      if (i % 12 === 0) x.settings.set('emsMode', 'live');
      await x.run();
    }
    expect(x.settings.get('emsMode')).toBe('shadow');
    expect(written()).toEqual({ a: 0, b: 0 });
    expect(doing(simA)).toBe(start.a);
    expect(doing(simB)).toBe(start.b);
    const st = x.service.status();
    expect(st.steer?.live.interlock.reasons.join(' ')).toMatch(
      /meer dan één accu in gebruik/
    );
    expect(st.batteries?.live).toEqual({ ok: false, why: 'many' });
    expect(
      x.said.filter(([, t]) => /^Live (is gestopt|kan nu niet aan): /.test(t))
    ).toHaveLength(4);
    x.service.stop();
  });

  it('the second taken into use while Live runs: the first is handed back, then nothing', async () => {
    const x = live({ saved: USE_A });
    for (let i = 0; i < 3; i++) await x.run();
    expect(doing(simA)).toMatch(/^homey\//);
    x.settings.set(BATTERIES_KEY, USE_BOTH);
    await x.run();
    expect(x.service.status().steer?.live.active).toBe(false);
    expect(x.settings.get('emsMode')).toBe('shadow');
    expect(doing(simA)).toBe('self');
    const after = written();
    expect(after.b).toBe(0);
    const stops = x.said.filter(([, t]) =>
      /^Live (is gestopt|kan nu niet aan): /.test(t)
    );
    expect(stops).toHaveLength(1);
    expect(stops[0]![1]).toMatch(/meer dan één accu in gebruik/);
    for (let i = 0; i < 24; i++) await x.run();
    expect(written()).toEqual(after);
    expect(doing(simA)).toBe('self');
    expect(doing(simB)).toBe(start.b);
    x.service.stop();
  });

  it('the hand-back is lost: tried again on the same battery, never on the other', async () => {
    const x = live({ saved: USE_A });
    for (let i = 0; i < 3; i++) await x.run();
    expect(doing(simA)).toMatch(/^homey\//);
    simA.writes = 'lost';
    x.settings.set(BATTERIES_KEY, USE_BOTH);
    await x.run();
    expect(x.settings.get('emsMode')).toBe('shadow');
    expect(doing(simA)).toMatch(/^homey\//); // not handed back yet
    simA.writes = 'ok';
    await x.run();
    expect(doing(simA)).toBe('self');
    expect(written().b).toBe(0);
    expect(doing(simB)).toBe(start.b);
    x.service.stop();
  });
});
