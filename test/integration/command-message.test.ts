import { afterEach, describe, expect, it } from 'vitest';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { DiagStore } from '../../lib/diag/diag-store';
import { SHOWN_BY_NAME_MS } from '../../lib/protocol/named-check';
import { startDevice, type TestDevice } from '../battery-device';
import jetSingleUnit from '../fixtures/jet-single-unit.json';
import { waitFor } from './helpers';

/**
 * 0.6.7: the real battery device from a command of Live to the record for
 * tab Systeem and the message on the timeline.
 */

let sim: AeccSimulator | undefined;
let device: TestDevice | undefined;

afterEach(async () => {
  await device?.onUninit();
  await sim?.stop();
  device = undefined;
  sim = undefined;
});

/** Some seconds of the app, 50 times shorter here (test/battery-device.ts). */
const wait = (appS: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, appS * 20));

async function start(mode: 'live' | 'shadow', verifyS = 0) {
  const own = await AeccSimulator.start({
    scenario: jetSingleUnit as unknown as Scenario,
    port: 0,
    namedRegisters: true,
    registerReads: false,
  });
  sim = own;
  const settings = new Map<string, unknown>([['emsMode', mode]]);
  const store = {
    get: (key: string) => settings.get(key),
    set: (key: string, value: unknown) => void settings.set(key, value),
  };
  const diag = new DiagStore(() => store);
  const messages: Array<[string, string]> = [];
  const dev = await startDevice(
    own.port,
    {
      diag,
      settings: store,
      deviceMessage: async (kind: string, text: string) =>
        void messages.push([kind, text]),
    },
    { fastClock: true, verifyS }
  );
  device = dev;
  await waitFor(() => own.requests.length > 1, 5000, 5);
  // How the app learns that this battery answers by name.
  const moment = await (
    dev as unknown as { measureSettings(): Promise<string> }
  ).measureSettings();
  const record = () => Object.values(diag.devices())[0]?.command ?? null;
  return { sim: own, dev, messages, record, moment };
}

const WRONG = { PowerControlPeriod1: '1,0:0,23:59,-1500,0,6,100,10' };

describe('0.6.7: a command of Live that is not in the battery', () => {
  it('is on the card and told once, and the next one within six hours is not told', async () => {
    const { sim, dev, messages, record } = await start('live');
    sim.namedOverride = WRONG;
    expect(
      (await dev.applyLiveCommand({ kind: 'power', watts: 2000 })).ok
    ).toBe(true);
    // On the card at once. Told only when a look four minutes later differs too:
    // until then the battery may just be slow to show the command.
    await waitFor(() => record()?.differs.length === 1, 5000, 5);
    await wait(40);
    expect(messages).toEqual([]);
    await waitFor(() => messages.length > 0, 5000, 5);
    expect(
      Date.parse(record()!.readAt!) - Date.parse(record()!.at)
    ).toBeGreaterThanOrEqual(SHOWN_BY_NAME_MS);
    expect(messages[0]![0]).toBe('problem');
    expect(messages[0]![1]).toContain('blijft gewoon sturen');
    expect(record()).toMatchObject({
      answered: true,
      differs: [{ what: 'power', asked: 2000, found: 1500 }],
    });
    const sets = () =>
      sim.requests.filter(r => (r.parsed as { Set?: string }).Set).length;
    const before = sets();
    expect(
      (await dev.applyLiveCommand({ kind: 'power', watts: 1000 })).ok
    ).toBe(true);
    await waitFor(
      () => record()?.differs[0]?.asked === 1000 && record()!.asked,
      5000,
      5
    );
    // Past the looks at that one as well (15 s and four minutes after it).
    await wait(265);
    expect(messages).toHaveLength(1);
    expect(sets()).toBe(before + 1);
  }, 20_000);

  it('a battery that shows a command only after 40 s: the card comes right, no message', async () => {
    const { sim, dev, messages, record } = await start('live');
    sim.namedOverride = WRONG;
    expect(
      (await dev.applyLiveCommand({ kind: 'power', watts: 2000 })).ok
    ).toBe(true);
    await waitFor(() => record()?.differs.length === 1, 5000, 5);
    // Past the look at 15 s, which differs too.
    await wait(38);
    expect(record()!.differs).toHaveLength(1);
    sim.namedOverride = {};
    await waitFor(() => record()?.differs.length === 0, 5000, 5);
    expect(record()!.readAt).not.toBeNull();
    await wait(30);
    expect(messages).toEqual([]);
  }, 20_000);

  it('another app changes it later: the drift check sees it twice and it is told', async () => {
    const { sim, dev, messages, record } = await start('live', 60);
    expect(
      (await dev.applyLiveCommand({ kind: 'power', watts: 2000 })).ok
    ).toBe(true);
    // Right, and still right in the drift check, by name.
    await waitFor(() => (record()?.readAt ?? null) !== null, 5000, 5);
    const names = () =>
      sim.requests.filter(
        r =>
          (r.parsed as { Get?: string }).Get === 'EnergycontrolparametersList'
      ).length;
    const before = names();
    await waitFor(() => names() > before, 15_000, 5);
    expect(record()!.differs).toEqual([]);
    expect(messages).toEqual([]);
    const sets = () =>
      sim.requests.filter(r => (r.parsed as { Set?: string }).Set).length;
    const written = sets();
    sim.namedOverride = WRONG;
    await waitFor(() => messages.length > 0, 10_000, 5);
    expect(messages[0]![1]).toContain('staat niet goed in de accu');
    expect(messages).toHaveLength(1);
    expect(sets()).toBe(written);
  }, 40_000);

  it('in order: on the card, in the measuring moment, and no message', async () => {
    const { dev, messages, record } = await start('live');
    expect(
      (await dev.applyLiveCommand({ kind: 'power', watts: 2000 })).ok
    ).toBe(true);
    await waitFor(() => (record()?.readAt ?? null) !== null, 5000, 5);
    expect(record()).toMatchObject({ differs: [], missing: [] });
    const moment = await (
      dev as unknown as { measureSettings(): Promise<string> }
    ).measureSettings();
    expect(moment).toMatch(/\nRead back .* by name: as asked; the same: /);
    expect(messages).toEqual([]);
  }, 20_000);

  it('Live does not steer: on the card only', async () => {
    const { sim, dev, messages, record } = await start('shadow');
    sim.namedOverride = WRONG;
    await dev.setChargePower(2000);
    await waitFor(() => (record()?.differs.length ?? 0) > 0, 5000, 5);
    await wait(75);
    expect(record()!.differs).toHaveLength(1);
    expect(messages).toEqual([]);
  }, 20_000);
});
