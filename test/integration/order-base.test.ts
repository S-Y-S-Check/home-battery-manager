import { afterEach, describe, expect, it } from 'vitest';
import { startDevice, type TestDevice } from '../battery-device';
import sunpura from '../fixtures/sunpura-pv-and-ac.json';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { waitFor } from './helpers';

/**
 * 0.7.1: register 3020 with an own order (charge, wait, discharge): 3, as the
 * manufacturer does it, or 6, as this app always did. The real battery device
 * on the simulated battery.
 */

let sim: AeccSimulator;
let device: TestDevice | undefined;
afterEach(async () => {
  await device?.onUninit();
  device = undefined;
  await sim.stop();
});

const start = async (raw: Record<string, string | number> = {}) => {
  sim = await AeccSimulator.start({
    scenario: sunpura as unknown as Scenario,
    namedRegisters: true,
    registerReads: false,
  });
  device = await startDevice(
    sim.port,
    {},
    { raw, tile: { target_power_mode: 'self', battery_max_soc: null } }
  );
  await waitFor(() => sim.requests.length > 1, 5000, 5);
  return device;
};
/** The messages to the battery, as text. */
const sets = (): string[] =>
  sim.requests.flatMap(r => {
    const p = r.parsed as { SetControlInfo?: object };
    return p.SetControlInfo === undefined
      ? []
      : [JSON.stringify(p.SetControlInfo)];
  });
/** The orders of 0.7.0 for 1500 W in, 700 W out, waiting and by itself. */
const SLOT = (w: number): string =>
  w === 0
    ? '0,00:00,00:00,0,0,0,0,0,0,100,10'
    : `1,00:00,23:59,${-w},0,6,5,0,0,100,10`;
const power = (w: number, base: string): string =>
  `{"3000":"1","3003":"${SLOT(w)}","3020":"${base}","3021":"0","3022":"0","3030":"1","3039":"2400"}`;
const SELF = `{"3000":"1","3003":"${SLOT(0)}","3020":"3","3021":"0","3022":"1","3030":"0"}`;

async function four(d: TestDevice): Promise<string[]> {
  const from = sets().length;
  await d.applyLiveCommand({ kind: 'power', watts: 1500 });
  await d.applyLiveCommand({ kind: 'power', watts: -700 });
  await d.applyLiveCommand({ kind: 'power', watts: 0 });
  await d.applyLiveCommand({ kind: 'self', mode: 'self' });
  return sets().slice(from);
}

describe('3020 of a Sunpura battery', () => {
  it('a battery from before 0.7.1, without the setting: 3', async () => {
    expect(await four(await start())).toEqual([
      power(1500, '3'),
      power(-700, '3'),
      power(0, '3'),
      SELF,
    ]);
  });

  it('"as before (6)": the messages of 0.7.0, to the letter', async () => {
    expect(await four(await start({ order_base: '6' }))).toEqual([
      power(1500, '6'),
      power(-700, '6'),
      power(0, '6'),
      SELF,
    ]);
  });

  it.each(['3', '6'])('another brand (%s chosen): 6', async order_base => {
    const said = await four(await start({ brand: 'fossibot', order_base }));
    expect(said.map(s => (JSON.parse(s) as { 3020: string })[3020])).toEqual([
      '6',
      '6',
      '6',
      '3',
    ]);
  });

  it('another choice sends nothing: it counts from the next command', async () => {
    const d = await start();
    await d.applyLiveCommand({ kind: 'power', watts: 1500 });
    const n = sets().length;
    const oldSettings = { ...d.raw };
    d.raw = { ...d.raw, order_base: '6' };
    await d.onSettings({
      oldSettings,
      newSettings: d.raw,
      changedKeys: ['order_base'],
    });
    // A charge limit that stays the same: the order that runs is not outdated.
    await d.one.get('battery_max_soc')!(100);
    await new Promise(r => setTimeout(r, 300));
    expect(sets().slice(n)).toEqual(['{"3024":"100"}']);
    await d.applyLiveCommand({ kind: 'power', watts: 1200 });
    expect(sets().at(-1)).toBe(power(1200, '6'));
  });
});
