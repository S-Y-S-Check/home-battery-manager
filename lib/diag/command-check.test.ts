import { describe, expect, it } from 'vitest';
import { planSetpoint, planWorkMode } from '../protocol/control';
import { compareNamed, SHOWN_BY_NAME_MS } from '../protocol/named-check';
import type { CommandCheck } from '../session';
import {
  commandStep,
  differsOf,
  missingOf,
  readCommandDiag,
  SAME_CHECK_STORE_MS,
  TELL_EVERY_MS,
  type CommandDiag,
} from './command-check';

/** 0.6.7: the last command as tab Systeem shows it, and when it is told. */

const AT = Date.parse('2026-12-22T20:17:47Z');
const written = planSetpoint({
  targetPowerW: 2000,
  brand: 'sunpura',
  limits: { maxChargeW: 2400, maxDischargeW: 2400 },
  hasStorageList: true,
  minSoc: 10,
  maxSoc: 100,
}).payload;
const RIGHT = {
  EnergyManagement: '1',
  PowerControlPeriod1: '1,0:0,23:59,-2000,0,6,100,10',
  AIEnabled: '0',
  MeterEnabled: '0',
  ScheduledModeEnabled: '1',
};
const found = (fields: Record<string, unknown>) =>
  compareNamed(written, { ...RIGHT, ...fields });

const check = (extra: Partial<CommandCheck> = {}): CommandCheck => ({
  atMs: AT,
  operation: 'battery_control(charge, 2000W)',
  answered: true,
  asked: true,
  readAtMs: AT + 1000,
  by: 'name',
  entries: found({}),
  twice: false,
  ...extra,
});
const WRONG = found({ PowerControlPeriod1: '1,0:0,23:59,-1500,0,6,100,10' });
/** Read long enough after the command for a message. */
const SURE = AT + SHOWN_BY_NAME_MS;

describe('an order that went out again (0.7.1)', () => {
  const twice = (
    againMs: number,
    readMs: number,
    waitMs = 45_000
  ): CommandCheck =>
    check({
      entries: WRONG,
      twice: true,
      readAtMs: AT + readMs,
      again: {
        times: 2,
        atMs: AT + againMs,
        sureMs: AT + againMs + waitMs,
      },
    });
  const before = commandStep(null, check({ entries: WRONG }), true, AT).diag;

  it('is kept with it, and read back from the store', () => {
    const { diag, store } = commandStep(
      before,
      twice(240_000, 241_000),
      true,
      AT
    );
    expect(diag.again).toEqual({
      times: 2,
      at: new Date(AT + 240_000).toISOString(),
    });
    expect(store).toBe(true);
    expect(readCommandDiag(JSON.parse(JSON.stringify(diag)))).toEqual(diag);
    expect(before).not.toHaveProperty('again');
    for (const again of [null, 'x', {}, { times: 'a', at: 'b' }]) {
      expect(readCommandDiag({ ...diag, again })).not.toHaveProperty('again');
    }
  });

  it('is told only after the battery had its time for the last one', () => {
    const told = (readMs: number, waitMs: number): boolean =>
      commandStep(before, twice(240_000, readMs, waitMs), true, AT + readMs)
        .tell;
    expect(told(241_000, 45_000)).toBe(false);
    expect(told(300_000, 45_000)).toBe(true);
    // One of which nobody knows how soon it shows an order.
    expect(told(300_000, 225_000)).toBe(false);
    expect(told(480_000, 225_000)).toBe(true);
  });
});

describe('a look on self-consumption (0.7.1)', () => {
  const HOUR = 3_600_000;
  const calm = (
    entries: CommandCheck['entries'],
    twice: boolean,
    readMs: number
  ): CommandCheck =>
    check({ entries, twice, readAtMs: AT + readMs, calm: true });

  it('the same difference is told once, however long it lasts', () => {
    let diag = commandStep(null, check(), true, AT).diag;
    const said: number[] = [];
    const see = (hour: number, c: Partial<CommandCheck> = {}): void => {
      const readMs = hour * HOUR;
      const step = commandStep(
        diag,
        { ...calm(WRONG, true, readMs), ...c },
        true,
        AT + readMs
      );
      if (step.tell) said.push(hour);
      diag = readCommandDiag(JSON.parse(JSON.stringify(step.diag)))!;
    };
    see(1, { twice: false });
    for (let hour = 1.01; hour < 30; hour += 1) see(hour);
    expect(said).toEqual([1.01]);
    // It was put right, and later somebody did it again.
    see(31, { entries: found({}), twice: false });
    see(32, { twice: false });
    see(32.01);
    expect(said).toEqual([1.01, 32.01]);
  });

  it('an own order is told again after six hours, as before', () => {
    const before = commandStep(null, check({ entries: WRONG }), true, AT).diag;
    const told = {
      ...before,
      toldAt: new Date(AT + HOUR).toISOString(),
    };
    const at = 8 * HOUR;
    const again = check({ entries: WRONG, twice: true, readAtMs: AT + at });
    expect(commandStep(told, again, true, AT + at).tell).toBe(true);
  });

  it('by the tile of before a start: kept as such', () => {
    const { diag } = commandStep(
      null,
      { ...calm(found({}), false, 600_000), kept: true },
      true,
      AT
    );
    expect(diag.kept).toBe(true);
    expect(readCommandDiag(JSON.parse(JSON.stringify(diag)))).toEqual(diag);
  });
});

describe('differsOf', () => {
  it('the power in W, + = charge, in front of the switches', () => {
    expect(
      differsOf(
        found({
          PowerControlPeriod1: '1,0:0,23:59,800,0,6,100,10',
          EnergyManagement: '0',
          MeterEnabled: 1,
        })
      )
    ).toEqual([
      { what: 'power', register: '3003', asked: 2000, found: -800 },
      { what: 'ems', register: '3000', asked: '1', found: '0' },
      { what: 'meter', register: '3022', asked: '0', found: '1' },
    ]);
  });

  it.each([
    [
      '0,0:0,0:0,0,0,0,100,10',
      { what: 'power', register: '3003', asked: 2000, found: 0 },
    ],
    [
      '1,0:0,12:0,-2000,0,6,100,10',
      {
        what: 'times',
        register: '3003',
        asked: '00:00-23:59',
        found: '00:00-12:00',
      },
    ],
  ])('a slot %s', (slot, differs) => {
    expect(differsOf(found({ PowerControlPeriod1: slot }))).toEqual([differs]);
  });

  it('the limits of the slot: with the right power, and next to another power', () => {
    const slot = (raw: string) =>
      differsOf(found({ PowerControlPeriod1: raw }));
    const limits = [
      { what: 'charge_to', register: '3003', asked: 100, found: 90 },
      { what: 'discharge_to', register: '3003', asked: 10, found: 14 },
    ];
    expect(slot('1,0:0,23:59,-2000,0,6,90,14')).toEqual(limits);
    expect(slot('1,0:0,23:59,-1500,0,6,90,14')).toEqual([
      { what: 'power', register: '3003', asked: 2000, found: 1500 },
      ...limits,
    ]);
    // Off: what it still holds says nothing.
    expect(slot('0,0:0,0:0,0,0,0,90,14')).toEqual([
      { what: 'power', register: '3003', asked: 2000, found: 0 },
    ]);
  });

  it('a slot that is on without power, where none was asked', () => {
    const self = planWorkMode('self_consumption_local', 'sunpura');
    const slot = '1,0:0,23:59,0,0,6,100,10';
    expect(
      differsOf(compareNamed(self, { PowerControlPeriod1: slot }))
    ).toEqual([{ what: 'slot', register: '3003', asked: 0, found: 1 }]);
  });

  it('a register without a word keeps its number', () => {
    expect(
      differsOf([
        { register: '3020', expected: '6', actual: '3', match: false },
      ])
    ).toEqual([{ what: 'register', register: '3020', asked: '6', found: '3' }]);
  });

  it('nothing read, nothing different', () => {
    expect(differsOf(null)).toEqual([]);
    expect(differsOf(found({}))).toEqual([]);
  });
});

describe('missingOf', () => {
  it('only what has a name: 3020 and 3039 never have one', () => {
    expect(missingOf(found({}))).toEqual([]);
    expect(
      missingOf(found({ AIEnabled: undefined, PowerControlPeriod1: '' })).sort()
    ).toEqual(['ai', 'power']);
    expect(missingOf(null)).toEqual([]);
  });
});

describe('commandStep', () => {
  const step = (
    before: CommandDiag | null,
    c: CommandCheck,
    nowMs = AT + 2000,
    steers = true
  ) => commandStep(before, c, steers, nowMs);
  /** The look before: at the same command, and it differed as well. */
  const seen = (c: CommandCheck) =>
    step(null, { ...c, readAtMs: c.atMs + 1000, twice: false }).diag;

  it('stores a command, its check, and a check that only repeats once in five minutes', () => {
    const fresh = step(
      null,
      check({ asked: false, readAtMs: null, by: null, entries: null })
    );
    expect(fresh).toMatchObject({ store: true, tell: false });
    expect(fresh.diag).toEqual({
      at: '2026-12-22T20:17:47.000Z',
      answered: true,
      asked: false,
      readAt: null,
      differs: [],
      missing: [],
      toldAt: null,
    });
    const first = step(fresh.diag, check());
    expect(first.store).toBe(true);
    const again = (ms: number) =>
      step(first.diag, check({ readAtMs: AT + 1000 + ms })).store;
    expect(again(60_000)).toBe(false);
    expect(again(SAME_CHECK_STORE_MS)).toBe(true);
    // Something else in it: at once.
    expect(
      step(first.diag, check({ readAtMs: AT + 61_000, entries: WRONG })).store
    ).toBe(true);
  });

  it('tells a difference that was read twice, while Live steers', () => {
    const twice = check({ entries: WRONG, twice: true, readAtMs: SURE });
    const once = seen(twice);
    expect(step(once, twice)).toMatchObject({
      tell: true,
      store: true,
      diag: { toldAt: '2026-12-22T20:17:49.000Z' },
    });
    // Once is not enough; and in Shadow the app does not steer.
    expect(step(once, { ...twice, twice: false }).tell).toBe(false);
    expect(step(once, twice, AT + 2000, false).tell).toBe(false);
    // Nothing read, or a command the battery never confirmed.
    expect(step(once, { ...twice, entries: null }).tell).toBe(false);
    expect(step(once, { ...twice, answered: false }).tell).toBe(false);
  });

  it('one look at a real difference is not enough when only a limit differed before', () => {
    const now = check({ entries: WRONG, twice: true, readAtMs: SURE });
    // A battery that adjusts the limit: every look before differed too.
    const limit = check({
      entries: found({ PowerControlPeriod1: '1,0:0,23:59,-2000,0,6,100,14' }),
    });
    const first = step(seen(limit), now);
    expect(first.tell).toBe(false);
    expect(step(first.diag, { ...now, readAtMs: SURE + 60_000 }).tell).toBe(
      true
    );
    // Nor the look at another command, or none at all.
    expect(step(seen({ ...now, atMs: AT - 60_000 }), now).tell).toBe(false);
    expect(step(null, now).tell).toBe(false);
  });

  it('tells nothing that was read too soon: the battery may be slow to show it', () => {
    const early = check({
      entries: WRONG,
      twice: true,
      readAtMs: SURE - 1,
    });
    const step1 = step(null, early);
    expect(step1.tell).toBe(false);
    expect(step1.diag.differs).toHaveLength(1);
    expect(step(step1.diag, { ...early, readAtMs: SURE }).tell).toBe(true);
  });

  it('a limit that differs is on the card, and told only next to something else', () => {
    const told = (slot: string) => {
      const c = check({
        entries: found({ PowerControlPeriod1: slot }),
        twice: true,
        readAtMs: SURE,
      });
      return step(seen(c), c);
    };
    const limit = told('1,0:0,23:59,-2000,0,6,100,14');
    expect(limit.tell).toBe(false);
    expect(limit.diag.differs).toHaveLength(1);
    expect(told('1,0:0,23:59,-1500,0,6,100,14').tell).toBe(true);
  });

  it('at most once per six hours, over a new command and a restart', () => {
    const twice = check({ entries: WRONG, twice: true, readAtMs: SURE });
    let diag = step(seen(twice), twice).diag;
    const told = Date.parse(diag.toldAt!);
    // A new command that is right in between does not start the count again.
    diag = step(diag, check({ atMs: AT + 60_000 })).diag;
    // The next one differs at its first look.
    diag = step(
      diag,
      check({
        atMs: AT + 120_000,
        entries: WRONG,
        readAtMs: AT + 121_000,
      })
    ).diag;
    // As it comes back from the settings after a restart.
    diag = readCommandDiag(JSON.parse(JSON.stringify(diag)))!;
    const later = check({
      atMs: AT + 120_000,
      entries: WRONG,
      twice: true,
      readAtMs: SURE + 120_000,
    });
    expect(step(diag, later, told + TELL_EVERY_MS - 1).tell).toBe(false);
    expect(step(diag, later, told + TELL_EVERY_MS).tell).toBe(true);
    // The clock was set back: a message "from the future" blocks nothing.
    expect(step(diag, later, told - 1).tell).toBe(true);
  });
});

describe('readCommandDiag', () => {
  it('rubbish is no record', () => {
    for (const raw of [undefined, null, 'x', [], {}, { at: 'never' }]) {
      expect(readCommandDiag(raw)).toBeNull();
    }
  });
});
