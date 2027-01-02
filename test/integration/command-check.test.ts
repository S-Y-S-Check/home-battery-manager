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
  type CommandCheck,
  type SessionEvent,
} from '../../lib/session';
import jetSingleUnit from '../fixtures/jet-single-unit.json';
import { SHOWN_BY_NAME_MS } from '../../lib/protocol/named-check';
import { waitFor } from './helpers';

/**
 * 0.6.7: a command is looked up in the battery, by name when the battery
 * answers that way and not by register number (as the S2400). Against the
 * simulator, with every wait of the session 100 times shorter: a poll every
 * 50 ms, the drift check every 600 ms. The tests of one group run side by
 * side: they mostly wait.
 */

const FASTER = 100;
/** The read time-out (ms), long enough for a busy machine. */
const T = 400;
/** What the schedule watch asks: enough to learn that it answers by name. */
const WATCH = [
  'EnergyManagement',
  'ScheduledModeEnabled',
  'PowerControlPeriod1',
];
/** A battery that answers by name only. */
const BY_NAME: Partial<SimulatorOptions> = {
  namedRegisters: true,
  registerReads: false,
};

type Req = Record<string, unknown>;

const wait = (appMs: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, appMs / FASTER));

async function battery(
  t: TestContext,
  options: Partial<SimulatorOptions>
): Promise<AeccSimulator> {
  const sim = await AeccSimulator.start({
    scenario: jetSingleUnit as unknown as Scenario,
    port: 0,
    ...options,
  });
  t.onTestFinished(() => sim.stop());
  return sim;
}

interface Rig {
  sim: AeccSimulator;
  session: AeccSession;
  events: SessionEvent[];
  checks: () => CommandCheck[];
  /** The requests from now on, short: 'poll', 'set', 'number', 'name'. */
  since: () => () => string[];
}

const kindOf = (req: Req): string =>
  req.Set
    ? 'set'
    : req.Get === 'EnergyParameter'
      ? 'poll'
      : req.Get === 'Energycontrolparameters'
        ? 'number'
        : req.Get === 'EnergycontrolparametersList'
          ? 'name'
          : 'id';

// Not a poll or the wifi strength, which come by themselves.
const own = (kind: string): boolean => kind !== 'poll' && kind !== 'id';

function connect(
  t: TestContext,
  sim: AeccSimulator,
  overrides: Partial<AeccSessionOptions> = {}
): Rig {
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
    verifyIntervalMs: 60_000,
    connectTimeoutMs: 500,
    readTimeoutMs: T,
    checkTimeoutMs: T / 2,
    deviceManagementTimeoutMs: T,
    backoffBaseMs: 10,
    backoffMaxMs: 40,
    closeGraceMs: 20,
    ...overrides,
  });
  t.onTestFinished(() => session.stop());
  const events: SessionEvent[] = [];
  session.subscribe(event => events.push(event));
  return {
    sim,
    session,
    events,
    checks: () => events.flatMap(e => (e.type === 'check' ? [e.check] : [])),
    since: () => {
      const from = sim.requests.length;
      return () => sim.requests.slice(from).map(r => kindOf(r.parsed as Req));
    },
  };
}

/** Polling, and past what it takes to know how this battery answers. */
async function learned(
  t: TestContext,
  options: Partial<SimulatorOptions>,
  overrides: Partial<AeccSessionOptions> = {}
): Promise<Rig> {
  const rig = connect(t, await battery(t, options), overrides);
  const sent = rig.since();
  await rig.session.start();
  expect(await rig.session.setTargetPower(500)).toBe(true);
  await rig.session.readControlList(WATCH);
  await waitFor(() => rig.session.writeHistory.length > 0, 5000, 5);
  if (options.registerReads === false && overrides.verifyIntervalMs !== 0) {
    // At the start, after the write, and by the drift check: all silent.
    await waitFor(
      () => sent().filter(kind => kind === 'number').length >= 3,
      8000,
      5
    );
    await new Promise(resolve => setTimeout(resolve, T + 50));
  }
  return rig;
}

const read = (rig: Rig): Promise<void> =>
  waitFor(() => rig.session.lastCheck?.asked === true, 5000, 5);

describe.concurrent('0.6.7: a battery that answers by name only', () => {
  it('the check after a write goes by name, and the register read is no longer sent', async t => {
    const rig = await learned(t, BY_NAME);
    const sent = rig.since();
    expect(await rig.session.setTargetPower(2000)).toBe(true);
    await read(rig);
    const check = rig.session.lastCheck!;
    expect(check).toMatchObject({ answered: true, by: 'name', twice: false });
    expect(check.entries!.find(e => e.register === '3003')).toMatchObject({
      actual: '1,0:0,23:59,-2000,0,6,100,10',
      match: true,
    });
    expect(check.entries!.filter(e => e.match === null)).toHaveLength(2);
    // The same in the history and the write event.
    await waitFor(() => rig.session.writeHistory.length > 1, 5000, 5);
    expect(rig.session.writeHistory.at(-1)?.verify).toEqual(check.entries);

    // And two drift checks later there still is no question by number.
    await wait(130_000);
    expect(sent()).toContain('name');
    expect(sent()).not.toContain('number');
    expect(sent().filter(kind => kind === 'set')).toHaveLength(1);
    expect(rig.session.lastCheck!.readAtMs!).toBeGreaterThan(check.readAtMs!);
  }, 20_000);

  it('before the first answer by name everything is as before', async t => {
    const rig = connect(t, await battery(t, BY_NAME));
    await rig.session.start();
    const sent = rig.since();
    expect(await rig.session.setTargetPower(2000)).toBe(true);
    await waitFor(() => rig.session.writeHistory.length > 0, 5000, 5);
    expect(rig.session.writeHistory[0]?.verify).toBeNull();
    await wait(130_000);
    expect(sent()).toContain('number');
    expect(sent()).not.toContain('name');
    expect(rig.session.lastCheck).toMatchObject({
      asked: true,
      readAtMs: null,
      entries: null,
    });

    // The schedule watch gets an answer: the last command is looked up then.
    await rig.session.readControlList(WATCH);
    await waitFor(() => rig.session.lastCheck?.readAtMs !== null, 5000, 5);
    expect(rig.session.lastCheck).toMatchObject({ by: 'name', twice: false });
  }, 20_000);

  // 0.7.1: not within four minutes, that is: see order-repeat.test.ts.
  it('a difference is looked up twice and told once, and never written again', async t => {
    const rig = await learned(t, BY_NAME);
    rig.sim.namedOverride = {
      PowerControlPeriod1: '1,0:0,23:59,-1500,0,6,100,10',
    };
    const sent = rig.since();
    expect(await rig.session.setTargetPower(2000)).toBe(true);
    await read(rig);
    // The first look says so; on a busy computer the second may be there by now.
    const looks = (): CommandCheck[] =>
      rig
        .checks()
        .filter(c => c.operation.includes('2000') && c.readAtMs !== null);
    expect(looks()[0]!.twice).toBe(false);
    await waitFor(() => rig.session.lastCheck!.twice, 5000, 5);
    // Three drift checks further: still one write, no drift event.
    await wait(190_000);
    expect(sent().filter(kind => kind === 'set')).toHaveLength(1);
    expect(rig.events.filter(e => e.type === 'drift')).toEqual([]);
    expect(rig.session.lastCheck).toMatchObject({ twice: true });

    // The battery shows it after all: the record says so.
    rig.sim.namedOverride = {};
    await waitFor(
      () => rig.session.lastCheck!.entries!.every(e => e.match !== false),
      5000,
      5
    );
    expect(rig.session.lastCheck!.twice).toBe(false);
  }, 20_000);

  it('a battery that shows a new command only after some seconds is no difference', async t => {
    const rig = await learned(t, BY_NAME, { verifyIntervalMs: 0 });
    // Known only by its earlier answers: the drift check is off here.
    rig.sim.namedOverride = { PowerControlPeriod1: '0,0:0,0:0,0,0,0,100,10' };
    expect(await rig.session.setTargetPower(2000)).toBe(true);
    await read(rig);
    expect(
      rig
        .checks()
        .at(-1)!
        .entries!.some(e => e.match === false)
    ).toBe(true);
    rig.sim.namedOverride = {};
    await waitFor(
      () => rig.session.lastCheck!.entries!.every(e => e.match !== false),
      5000,
      5
    );
    expect(rig.checks().some(check => check.twice)).toBe(false);
  }, 20_000);

  it('a difference is looked up 15 s and four minutes after the command, and then no more', async t => {
    const rig = await learned(t, BY_NAME, { verifyIntervalMs: 0 });
    rig.sim.namedOverride = { PowerControlPeriod1: '0,0:0,0:0,0,0,0,100,10' };
    expect(await rig.session.setTargetPower(2000)).toBe(true);
    const looks = () =>
      rig
        .checks()
        .filter(c => c.operation.includes('2000') && c.readAtMs !== null);
    await waitFor(() => looks().length === 3, 5000, 5);
    await wait(100_000);
    expect(looks().map(c => c.twice)).toEqual([false, true, true]);
    const after = looks().map(c => c.readAtMs! - c.atMs);
    expect(after[0]).toBeLessThan(15_000);
    expect(after[1]).toBeGreaterThanOrEqual(15_000);
    expect(after[1]).toBeLessThan(SHOWN_BY_NAME_MS);
    expect(after[2]).toBeGreaterThanOrEqual(SHOWN_BY_NAME_MS);
  }, 20_000);

  // Asked once: a new command would wait for the next question as well.
  it('no answer to the check: said as such, nothing told, and it is not asked again', async t => {
    let quiet = false;
    const rig = await learned(
      t,
      {
        ...BY_NAME,
        replyPlan: req =>
          quiet && req.Get === 'EnergycontrolparametersList'
            ? { drop: true }
            : undefined,
      },
      { verifyIntervalMs: 0 }
    );
    quiet = true;
    const sent = rig.since();
    expect(await rig.session.setTargetPower(2000)).toBe(true);
    await wait(240_000);
    expect(rig.session.lastCheck).toMatchObject({
      asked: true,
      readAtMs: null,
      twice: false,
    });
    expect(sent().filter(kind => kind === 'name')).toHaveLength(1);
    expect(sent()).not.toContain('number');
  }, 20_000);

  it('the same for self-consumption, where no drift check follows: one look more after four minutes', async t => {
    let quiet = false;
    const rig = await learned(
      t,
      {
        ...BY_NAME,
        replyPlan: req =>
          quiet && req.Get === 'EnergycontrolparametersList'
            ? { drop: true }
            : undefined,
      },
      { verifyIntervalMs: 0 }
    );
    quiet = true;
    const sent = rig.since();
    expect(await rig.session.setWorkMode('self_consumption_local')).toBe(true);
    await wait(30_000);
    expect(rig.session.lastCheck).toMatchObject({ readAtMs: null });
    quiet = false;
    await wait(SHOWN_BY_NAME_MS);
    expect(rig.session.lastCheck?.readAtMs).not.toBeNull();
    expect(sent().filter(kind => kind === 'name')).toHaveLength(2);
  }, 20_000);

  it('a command that is already followed by another is not looked up, and the next one does not wait for it', async t => {
    const rig = await learned(t, BY_NAME, { verifyIntervalMs: 0 });
    // Nothing left to look at from before.
    await waitFor(() => rig.session.lastCheck?.readAtMs !== null, 5000, 5);
    const sent = rig.since();
    const results = await Promise.all([
      rig.session.setTargetPower(1000),
      rig.session.setTargetPower(1100),
      rig.session.setTargetPower(1200),
    ]);
    expect(results).toEqual([true, true, true]);
    expect(sent().filter(own)).toEqual(['set', 'set', 'set']);
    await read(rig);
    expect(rig.session.lastCheck!.operation).toBe(
      'battery_control(charge, 1200W)'
    );
    await waitFor(() => rig.session.writeHistory.length === 4, 5000, 5);
    expect(rig.session.writeHistory.slice(1, 3).map(w => w.verify)).toEqual([
      null,
      null,
    ]);
  }, 20_000);

  it('a charge limit has no name: no question, and the last command stays', async t => {
    const rig = await learned(t, BY_NAME, { verifyIntervalMs: 0 });
    await rig.session.setTargetPower(2000);
    await read(rig);
    const command = rig.session.lastCheck!;
    const sent = rig.since();
    expect(await rig.session.setMinSoc(20)).toBe(true);
    await wait(10_000);
    expect(sent().filter(own)).toEqual(['set']);
    expect(rig.session.writeHistory.at(-1)).toMatchObject({
      operation: 'min_soc(20%)',
      verify: null,
    });
    expect(rig.session.lastCheck).toBe(command);
  }, 20_000);

  it('firmware that stays silent on a name it does not know: the other names are read', async t => {
    const rig = await learned(
      t,
      {
        ...BY_NAME,
        replyPlan: req =>
          (req.RegControlField as string[] | undefined)?.includes('AIEnabled')
            ? { drop: true }
            : undefined,
      },
      { verifyIntervalMs: 0 }
    );
    // Two questions without an answer teach it; the next command is read.
    await rig.session.setTargetPower(1000);
    await read(rig);
    await rig.session.setTargetPower(1500);
    await read(rig);
    await rig.session.setTargetPower(2000);
    await waitFor(() => rig.session.lastCheck?.readAtMs !== null, 8000, 5);
    const entries = rig.session.lastCheck!.entries!;
    expect(Object.fromEntries(entries.map(e => [e.register, e.match]))).toEqual(
      {
        '3000': true,
        '3003': true,
        '3020': null,
        '3021': null,
        '3022': null,
        '3030': true,
        '3039': null,
      }
    );
  }, 20_000);
});

describe.concurrent('0.6.7: other batteries are asked as before', () => {
  it('by number only: checked and corrected by number', async t => {
    const rig = await learned(t, {});
    const sent = rig.since();
    expect(await rig.session.setTargetPower(2000)).toBe(true);
    await read(rig);
    expect(rig.session.lastCheck).toMatchObject({ by: 'register' });
    expect(rig.session.lastCheck!.entries!.every(e => e.match === true)).toBe(
      true
    );
    rig.sim.registers.set('3003', '1,00:00,23:59,-700,0,6,5,0,0,80,10');
    await waitFor(() => rig.events.some(e => e.type === 'drift'), 5000, 5);
    await waitFor(
      () => rig.sim.registers.get('3003')?.split(',')[3] === '-2000',
      5000,
      5
    );
    expect(sent()).not.toContain('name');
  }, 20_000);

  it('both: it keeps its correction, so by number', async t => {
    const rig = await learned(t, { namedRegisters: true });
    const sent = rig.since();
    rig.sim.registers.set('3003', '1,00:00,23:59,-700,0,6,5,0,0,80,10');
    await waitFor(() => rig.events.some(e => e.type === 'drift'), 5000, 5);
    await waitFor(() => sent().includes('set'), 5000, 5);
    expect(sent()).not.toContain('name');
  }, 20_000);

  it('both, but silent by number at first: its correction comes back', async t => {
    let busy = true;
    const rig = await learned(
      t,
      {
        namedRegisters: true,
        replyPlan: req =>
          busy && kindOf(req) === 'number' ? { drop: true } : undefined,
      },
      {}
    );
    const sent = rig.since();
    // By name from the third silence on, so nothing is corrected.
    await waitFor(() => sent().includes('name'), 8000, 5);
    busy = false;
    rig.sim.registers.set('3003', '1,00:00,23:59,-700,0,6,5,0,0,80,10');
    // One question by number five minutes after the last one.
    await waitFor(() => rig.events.some(e => e.type === 'drift'), 10_000, 5);
    await waitFor(
      () => rig.sim.registers.get('3003')?.split(',')[3] === '-500',
      5000,
      5
    );
  }, 30_000);

  it('by name only: one question by number after five minutes, and then the look by name', async t => {
    const rig = await learned(t, BY_NAME);
    const sent = rig.since();
    await waitFor(() => sent().includes('number'), 10_000, 5);
    await wait(120_000);
    const own = sent().filter(kind => kind === 'number' || kind === 'name');
    expect(own.filter(kind => kind === 'number')).toHaveLength(1);
    expect(own.lastIndexOf('name')).toBeGreaterThan(own.indexOf('number'));
    expect(rig.events.filter(e => e.type === 'drift')).toEqual([]);
  }, 30_000);

  it('neither: by number, and no answer', async t => {
    const rig = await learned(t, { registerReads: false });
    const sent = rig.since();
    expect(await rig.session.setTargetPower(2000)).toBe(true);
    await wait(150_000);
    expect(sent().filter(kind => kind === 'number').length).toBeGreaterThan(1);
    expect(sent()).not.toContain('name');
    expect(rig.session.lastCheck).toMatchObject({
      asked: true,
      readAtMs: null,
      twice: false,
    });
  }, 20_000);
});

describe.concurrent(
  '0.6.7: slow, lost, late, doubled and re-numbered answers during writes of Live',
  () => {
    const isName = (req: Req): boolean =>
      req.Get === 'EnergycontrolparametersList';

    // A battery with a counter of its own that ran along with the app's, and
    // then missed one: every answer carries the number of the one before.
    function oneBehind(): (req: Req) => ReplyPlan {
      let lag = 0;
      return req => {
        if (isName(req)) lag = 1;
        return { serial: Number(req.SerialNumber) - lag };
      };
    }

    async function writes(
      rig: Rig,
      watts: readonly number[]
    ): Promise<{ ok: boolean[]; sets: number }> {
      const from = rig.sim.requests.length;
      const ok: boolean[] = [];
      for (const w of watts) {
        ok.push(await rig.session.setTargetPower(w));
        await wait(20_000);
      }
      const sets = rig.sim.requests
        .slice(from)
        .filter(r => (r.parsed as Req).Set).length;
      return { ok, sets };
    }

    const WATTS = [1000, -800, 0, 2000, 1500];
    // A battery that answers by name only, whose answers change halfway.
    function planned(): {
      plan: { now: (req: Req) => ReplyPlan | undefined };
      options: Partial<SimulatorOptions>;
    } {
      const plan = { now: (_req: Req): ReplyPlan | undefined => undefined };
      return { plan, options: { ...BY_NAME, replyPlan: req => plan.now(req) } };
    }

    it.for<[string, (req: Req) => ReplyPlan | undefined]>([
      ['slow', () => ({ delayMs: 0.35 * T })],
      ['late by name', req => (isName(req) ? { delayMs: 0.7 * T } : undefined)],
      [
        'late by name, past a poll',
        req => (isName(req) ? { delayMs: 1.2 * T } : undefined),
      ],
      ['lost by name', req => (isName(req) ? { drop: true } : undefined)],
      ['every answer twice, glued', () => ({ copies: 2 })],
      ['every answer twice', () => ({ copies: 2, gapMs: 30 })],
      [
        'numbers of its own',
        req => ({ serial: Number(req.SerialNumber) + 900 }),
      ],
      ['no numbers', () => ({ serial: null })],
    ])(
      '%s: every write confirmed, sent once, and never a false difference',
      { timeout: 30_000 },
      async ([, answers], t) => {
        const { plan, options } = planned();
        const rig = await learned(t, options);
        plan.now = answers;
        expect(await writes(rig, WATTS)).toEqual({
          ok: WATTS.map(() => true),
          sets: WATTS.length,
        });
        expect(rig.checks().filter(check => check.twice)).toEqual([]);
        expect(rig.events.filter(e => e.type === 'drift')).toEqual([]);
        expect(rig.sim.connections).toBe(1);
      }
    );

    // 0.7.8: on its own. On a slow computer a question by name can go out just
    // before a write (red at GitHub: 6 and not 5). The confirmation then has
    // the number of that question, and is taken for its answer: as one that
    // never came, so the same order goes out once more. Nowhere else.
    it('numbers one behind, from the first question by name: every write confirmed, sent once, and never a false difference', async t => {
      const { plan, options } = planned();
      const rig = await learned(t, options);
      plan.now = oneBehind();
      const from = rig.sim.requests.length;
      const { ok, sets } = await writes(rig, WATTS);
      expect(ok).toEqual(WATTS.map(() => true));
      const sent = rig.sim.requests
        .slice(from)
        .map(r => r.parsed as Req)
        .filter(req => kindOf(req) === 'set' || kindOf(req) === 'name');
      const again = sent.filter((req, k) => {
        const before = sent[k - 1];
        if (!req.Set || !before?.Set) return false;
        // Two in a row: the same order, and a question right before the first.
        expect(req.Set).toEqual(before.Set);
        expect(sent[k - 2] && kindOf(sent[k - 2]!)).toBe('name');
        return true;
      });
      expect(sets - again.length).toBe(WATTS.length);
      expect(rig.checks().filter(check => check.twice)).toEqual([]);
      expect(rig.events.filter(e => e.type === 'drift')).toEqual([]);
      expect(rig.sim.connections).toBe(1);
    }, 30_000);

    it('… and a write right behind that question: the same order twice at most, nothing else', async t => {
      const { plan, options } = planned();
      const rig = await learned(t, options);
      plan.now = oneBehind();
      const from = rig.sim.requests.length;
      const asked = rig.session.readControlList(WATCH);
      expect(await rig.session.setTargetPower(2000)).toBe(true);
      await asked;
      await read(rig);
      const sets = rig.sim.requests
        .slice(from)
        .flatMap(r => (r.parsed as Req).Set ?? []);
      expect(sets.length).toBeGreaterThanOrEqual(1);
      expect(sets.length).toBeLessThanOrEqual(2);
      for (const set of sets) expect(set).toEqual(sets[0]);
      expect(rig.session.lastWrite?.attempts).toBe(sets.length);
      expect(rig.sim.registers.get('3003')?.split(',')[3]).toBe('-2000');
      expect(rig.checks().filter(check => check.twice)).toEqual([]);
      expect(rig.events.filter(e => e.type === 'drift')).toEqual([]);
    }, 30_000);

    it('the confirmation in one chunk behind a late answer by name: one write, confirmed at once', async t => {
      const rig = connect(
        t,
        await battery(t, { ...BY_NAME, controlListWithNext: true })
      );
      const late = rig.session.readControlList(WATCH);
      const sent = rig.since();
      const write = rig.session.setTargetPower(2000);
      expect(await late).toBeNull();
      expect(await write).toBe(true);
      expect(sent().filter(kind => kind === 'set')).toHaveLength(1);
      expect(rig.session.lastWrite?.attempts).toBe(1);
      expect(rig.sim.registers.get('3003')?.split(',')[3]).toBe('-2000');
    }, 20_000);

    it('a late answer from before a command is not taken for the answer after it', async t => {
      const { plan, options } = planned();
      const rig = await learned(t, options, { verifyIntervalMs: 0 });
      await rig.session.setTargetPower(1000);
      await read(rig);
      // The battery was asked, and answers after the time-out, when it has a
      // new command already and is asked about that one.
      let n = 0;
      plan.now = req => {
        if (!isName(req)) return undefined;
        n += 1;
        return { delayMs: n === 1 ? T + 30 : 90 };
      };
      const old = rig.session.readControlList(WATCH);
      const next = rig.session.setTargetPower(-2000);
      expect(await old).toBeNull();
      expect(await next).toBe(true);
      await read(rig);
      expect(
        rig
          .checks()
          .filter(c => c.operation === 'battery_control(discharge, 2000W)')
          .flatMap(c => c.entries ?? [])
          .filter(e => e.match === false)
      ).toEqual([]);
      expect(rig.session.lastCheck!.readAtMs).not.toBeNull();
    }, 20_000);

    it('without numbers, a late check is not taken for the schedule read behind it', async t => {
      const { plan, options } = planned();
      const rig = await learned(t, options, { verifyIntervalMs: 0 });
      let n = 0;
      plan.now = req => {
        if (isName(req)) n += 1;
        // The check answers past its time-out (T / 2).
        return { serial: null, delayMs: isName(req) && n === 1 ? 0.7 * T : 0 };
      };
      const sent = rig.since();
      expect(await rig.session.setTargetPower(2000)).toBe(true);
      await waitFor(() => sent().includes('name'), 5000, 1);
      const names = [...WATCH, 'MeterSelector'];
      rig.sim.namedOverride = { MeterSelector: '50' };
      const reply = await rig.session.readControlList(names);
      expect(Object.keys(reply!.fields!).sort()).toEqual([...names].sort());
    }, 20_000);

    it('a lost write is never called found', async t => {
      const rig = await learned(t, BY_NAME);
      rig.sim.writes = 'lost';
      expect(await rig.session.setTargetPower(2000)).toBe(false);
      expect(rig.session.lastCheck).toMatchObject({
        answered: false,
        asked: false,
        readAtMs: null,
      });
      // The drift check reads what is there, and still writes nothing.
      const sent = rig.since();
      await waitFor(() => rig.session.lastCheck!.asked, 5000, 5);
      expect(rig.session.lastCheck!.entries).toContainEqual(
        expect.objectContaining({ register: '3003', match: false })
      );
      expect(sent()).not.toContain('set');
    }, 20_000);

    // 0.7.1: and counts as confirmed (order-arrived.test.ts); before, it
    // failed after three times the same order.
    it('a write of which only the confirmation was lost is found in the battery', async t => {
      const rig = await learned(t, BY_NAME);
      // Only of a battery that was seen to show the order before it.
      await waitFor(() => rig.session.lastCheck?.by === 'name', 8000, 5);
      rig.sim.writes = 'unanswered';
      expect(await rig.session.setTargetPower(2000)).toBe(true);
      await waitFor(() => rig.session.lastCheck!.asked, 5000, 5);
      expect(rig.session.lastCheck).toMatchObject({
        answered: true,
        twice: false,
      });
      expect(rig.session.lastCheck!.entries!.some(e => e.match === false)).toBe(
        false
      );
    }, 20_000);
  }
);

describe.concurrent('0.6.7: the session changes halfway', () => {
  it('stopped during a check: nothing is said about it, and the next session starts without knowing', async t => {
    let late = false;
    const sim = await battery(t, {
      ...BY_NAME,
      replyPlan: req =>
        late && req.Get === 'EnergycontrolparametersList'
          ? { delayMs: T / 4 }
          : undefined,
    });
    const rig = connect(t, sim);
    await rig.session.start();
    await rig.session.readControlList(WATCH);
    late = true;
    const sent = rig.since();
    expect(await rig.session.setTargetPower(2000)).toBe(true);
    await waitFor(() => sent().includes('name'), 5000, 1);
    await rig.session.stop();
    const events = rig.checks().length;
    const requests = sim.requests.length;
    await wait(60_000);
    expect(rig.checks()).toHaveLength(events);
    expect(rig.session.lastCheck).toMatchObject({
      asked: false,
      readAtMs: null,
    });
    expect(sim.requests).toHaveLength(requests);

    late = false;
    const next = connect(t, sim);
    await next.session.start();
    expect(next.session.lastCheck).toBeNull();
    const after = next.since();
    expect(await next.session.setTargetPower(1000)).toBe(true);
    await read(next);
    expect(after()).toContain('number');
    expect(after()).not.toContain('name');
    expect(sim.refusedConnections).toBe(0);
  }, 20_000);
});
