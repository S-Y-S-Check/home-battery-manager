import { describe, expect, it, type TestContext } from 'vitest';
import {
  AeccSimulator,
  type ReplyPlan,
  type Scenario,
  type SimulatorOptions,
} from '../sim/aecc-simulator';
import {
  AeccSession,
  type AeccSessionOptions,
  type SessionEvent,
} from '../../lib/session';
import jetSingleUnit from '../fixtures/jet-single-unit.json';
import { waitFor } from './helpers';

/**
 * 0.7.1: an order without an answer: the app first looks once whether the
 * battery has it, and sends it again only when that is not so (the maker's
 * document of 22-12-2026, page 5). On a Sunpura that answers by name.
 */

const FASTER = 100;
/** The read time-out (ms). */
const T = 400;
type Req = Record<string, unknown>;

const isName = (req: Req): boolean => req.Get === 'EnergycontrolparametersList';

interface Rig {
  sim: AeccSimulator;
  session: AeccSession;
  events: SessionEvent[];
  /** What happens to an answer from now on. */
  answers: { now: (req: Req) => ReplyPlan | undefined };
  /** Every order and every look since this moment. */
  since: () => () => string[];
}

async function rig(
  t: TestContext,
  o: {
    known?: boolean;
    sim?: Partial<SimulatorOptions>;
    session?: Partial<AeccSessionOptions>;
  } = {}
): Promise<Rig> {
  const answers: Rig['answers'] = { now: () => undefined };
  const sim = await AeccSimulator.start({
    scenario: jetSingleUnit as unknown as Scenario,
    namedRegisters: true,
    registerReads: false,
    replyPlan: req => answers.now(req),
    ...o.sim,
  });
  t.onTestFinished(() => sim.stop());
  const t0 = Date.now();
  const session = new AeccSession({
    host: '127.0.0.1',
    port: sim.port,
    brand: 'sunpura',
    limits: { maxChargeW: 2400, maxDischargeW: 2400 },
    scheduler: {
      setTimeout: (fn, ms) => setTimeout(fn, ms / FASTER),
      clearTimeout: handle => clearTimeout(handle as NodeJS.Timeout),
      now: () => t0 + (Date.now() - t0) * FASTER,
    },
    pollIntervalMs: 5000,
    verifyIntervalMs: 0,
    connectTimeoutMs: 500,
    readTimeoutMs: T,
    checkTimeoutMs: T / 2,
    deviceManagementTimeoutMs: T,
    backoffBaseMs: 10,
    backoffMaxMs: 40,
    closeGraceMs: 20,
    ...o.session,
  });
  t.onTestFinished(() => session.stop());
  const events: SessionEvent[] = [];
  session.subscribe(event => events.push(event));
  await session.start();
  if (o.known !== false) {
    await session.readControlList(['EnergyManagement', 'AIEnabled']);
  }
  return {
    sim,
    session,
    events,
    answers,
    since: () => {
      const from = sim.requests.length;
      return () =>
        sim.requests.slice(from).flatMap(r => {
          const q = r.parsed as Req;
          return q.Set ? ['order'] : isName(q) ? ['look'] : [];
        });
    },
  };
}
/** What a battery on self-consumption shows by name. */
const SELF_SHOWN = {
  EnergyManagement: '1',
  PowerControlPeriod1: '0,0:0,0:0,0,0,0,100,10',
  AIEnabled: '0',
  MeterEnabled: '1',
  ScheduledModeEnabled: '0',
};
const slot = (r: Rig): string => r.sim.registers.get('3003') ?? '';
/** The battery confirms no order; `reads` false: nor does it answer a look. */
const silent = (r: Rig, reads: boolean): void => {
  r.sim.writes = 'unanswered';
  if (!reads) r.answers.now = q => (isName(q) ? { drop: true } : undefined);
};
const writeEvents = (r: Rig): SessionEvent[] =>
  r.events.filter(e => e.type === 'write');

describe.concurrent('an order without an answer', () => {
  it('it is in the battery: confirmed, and not sent again', async t => {
    const r = await rig(t);
    await r.session.setTargetPower(500);
    await waitFor(() => writeEvents(r).length === 1, 5000, 5);
    silent(r, true);
    const sent = r.since();
    expect(await r.session.setTargetPower(2000)).toBe(true);
    expect(sent()).toEqual(['order', 'look']);
    expect(slot(r)).toContain('-2000');
    // As any confirmed order: the tile follows, and the record says so.
    expect(r.events.filter(e => e.type === 'order').at(-1)).toEqual({
      type: 'order',
      order: { mode: 'custom', watts: 2000 },
    });
    await waitFor(() => writeEvents(r).length === 2, 5000, 5);
    expect(writeEvents(r)[1]).toMatchObject({ ok: true, attempts: 1 });
    expect(r.session.lastCheck).toMatchObject({ answered: true });
    expect(r.session.lastCheck!.entries!.some(e => e.match === false)).toBe(
      false
    );
  }, 20_000);

  it('the same for self-consumption', async t => {
    const r = await rig(t);
    await r.session.setTargetPower(500);
    await waitFor(() => writeEvents(r).length === 1, 5000, 5);
    silent(r, true);
    const sent = r.since();
    expect(await r.session.setWorkMode('self_consumption_local')).toBe(true);
    expect(sent().filter(s => s === 'order')).toHaveLength(1);
    expect(r.sim.registers.get('3030')).toBe('0');
  }, 20_000);

  it('it got lost: looked once, and sent again', async t => {
    const r = await rig(t);
    await r.session.setTargetPower(500);
    await waitFor(() => writeEvents(r).length === 1, 5000, 5);
    r.sim.writes = 'lost';
    const sent = r.since();
    const done = r.session.setTargetPower(2000);
    await waitFor(() => sent().includes('look'), 5000, 2);
    r.sim.writes = 'ok';
    expect(await done).toBe(true);
    expect(sent().slice(0, 3)).toEqual(['order', 'look', 'order']);
    expect(slot(r)).toContain('-2000');
  }, 20_000);

  it('no answer to the look either: sent again as before, and one look at most', async t => {
    const r = await rig(t);
    await r.session.setTargetPower(500);
    await waitFor(() => writeEvents(r).length === 1, 5000, 5);
    silent(r, false);
    const sent = r.since();
    expect(await r.session.setTargetPower(2000)).toBe(false);
    expect(sent()).toEqual(['order', 'look', 'order', 'order']);
    expect(r.session.lastCheck).toMatchObject({ answered: false });
  }, 20_000);

  it('given again by who gave it, and by then found in the battery: not sent', async t => {
    const r = await rig(t);
    await r.session.setTargetPower(500);
    await waitFor(() => writeEvents(r).length === 1, 5000, 5);
    silent(r, false);
    expect(await r.session.setTargetPower(2000)).toBe(false);
    r.answers.now = () => undefined;
    const sent = r.since();
    expect(await r.session.setTargetPower(2000)).toBe(true);
    expect(sent().filter(s => s === 'order')).toEqual([]);
    await waitFor(() => writeEvents(r).length === 3, 5000, 5);
    expect(writeEvents(r)[2]).toMatchObject({ ok: true, attempts: 0 });
  }, 20_000);

  it('given again while the battery keeps silent: one look, then as before', async t => {
    const r = await rig(t);
    await r.session.setTargetPower(500);
    await waitFor(() => writeEvents(r).length === 1, 5000, 5);
    silent(r, false);
    expect(await r.session.setTargetPower(2000)).toBe(false);
    const sent = r.since();
    expect(await r.session.setTargetPower(2000)).toBe(false);
    expect(sent()).toEqual(['look', 'order', 'order', 'order']);
  }, 20_000);

  it('given again, and not in the battery: sent at once after the look', async t => {
    const r = await rig(t);
    await r.session.setTargetPower(500);
    await waitFor(() => writeEvents(r).length === 1, 5000, 5);
    r.sim.writes = 'lost';
    expect(await r.session.setTargetPower(2000)).toBe(false);
    r.sim.writes = 'ok';
    const sent = r.since();
    expect(await r.session.setTargetPower(2000)).toBe(true);
    expect(sent().slice(0, 2)).toEqual(['look', 'order']);
    expect(slot(r)).toContain('-2000');
  }, 20_000);
});

describe.concurrent(
  'where a look proves nothing, everything is as before',
  () => {
    const three = ['order', 'order', 'order'];

    it('the battery held the same before: only 3020 differs, and that has no name', async t => {
      const r = await rig(t, { session: { orderBase: '3' } });
      await r.session.setTargetPower(2000);
      await waitFor(() => writeEvents(r).length === 1, 5000, 5);
      r.session.updateOptions({ orderBase: '6' });
      r.sim.writes = 'lost';
      const sent = r.since();
      expect(await r.session.setTargetPower(2000)).toBe(false);
      expect(sent()).toEqual(three);
      // Nor when it is given once more: it is still not known to be there.
      const again = r.since();
      r.sim.writes = 'ok';
      expect(await r.session.setTargetPower(2000)).toBe(true);
      expect(again()[0]).toBe('order');
      expect(r.sim.registers.get('3020')).toBe('6');
    }, 20_000);

    // Our S2400 was asked by name 41 and 57 s after an order, and was right then;
    // how soon it is right nobody knows.
    it('it still shows what it held before the last command', async t => {
      const r = await rig(t);
      await r.session.setWorkMode('self_consumption_local');
      await waitFor(() => writeEvents(r).length === 1, 5000, 5);
      r.sim.namedOverride = SELF_SHOWN;
      expect(await r.session.setTargetPower(2000)).toBe(true);
      await waitFor(() => writeEvents(r).length === 2, 5000, 5);
      // Back at once (an overload), and that message gets lost.
      let n = 0;
      r.answers.now = q => {
        if (q.Set !== undefined) r.sim.writes = n++ === 0 ? 'lost' : 'ok';
        return undefined;
      };
      const sent = r.since();
      expect(await r.session.setWorkMode('self_consumption_local')).toBe(true);
      expect(sent().slice(0, 2)).toEqual(['order', 'order']);
      expect(r.sim.registers.get('3030')).toBe('0');
    }, 20_000);

    it('a charge limit: it cannot be read back', async t => {
      const r = await rig(t);
      silent(r, true);
      const sent = r.since();
      expect(await r.session.setMinSoc(20)).toBe(false);
      expect(sent()).toEqual(three);
    }, 20_000);

    it('a battery of which the app does not know yet that it answers by name', async t => {
      const r = await rig(t, { known: false });
      silent(r, true);
      const sent = r.since();
      expect(await r.session.setTargetPower(2000)).toBe(false);
      expect(sent()).toEqual(three);
    }, 20_000);

    it('another brand', async t => {
      const r = await rig(t, { session: { brand: 'fossibot' } });
      await r.session.setTargetPower(500);
      await waitFor(() => writeEvents(r).length === 1, 5000, 5);
      silent(r, true);
      const sent = r.since();
      expect(await r.session.setTargetPower(2000)).toBe(false);
      expect(sent()).toEqual(three);
    }, 20_000);

    it('an answer that leaves out a value', async t => {
      const r = await rig(t);
      await r.session.setTargetPower(500);
      await waitFor(() => writeEvents(r).length === 1, 5000, 5);
      r.sim.namedOverride = { PowerControlPeriod1: null };
      silent(r, true);
      const sent = r.since();
      expect(await r.session.setTargetPower(2000)).toBe(false);
      expect(sent()).toEqual(['order', 'look', 'order', 'order']);
    }, 20_000);

    it('a battery that is off the network: no look', async t => {
      const r = await rig(t);
      await r.session.setTargetPower(500);
      await waitFor(() => writeEvents(r).length === 1, 5000, 5);
      r.sim.setOffline(true);
      const sent = r.since();
      expect(await r.session.setTargetPower(2000)).toBe(false);
      expect(sent()).not.toContain('look');
    }, 20_000);
  }
);
