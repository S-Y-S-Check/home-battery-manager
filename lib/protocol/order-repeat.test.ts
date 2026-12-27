import { describe, expect, it } from 'vitest';
import { planSetpoint, planWorkMode, type VerifyEntry } from './control';
import { compareNamed } from './named-check';
import {
  FIRST_LOOK_MS,
  orderIn,
  OrderRepeat,
  repeatable,
  RepeatBrake,
  REPEATS_A_DAY,
  REPEAT_AT_MS,
  REPEAT_UNTIL_MS,
} from './order-repeat';

/** What an S2400 gives back by name (22-12-2026). */
const power = (watts: number) =>
  planSetpoint({
    targetPowerW: watts,
    brand: 'sunpura',
    limits: { maxChargeW: 2400, maxDischargeW: 2400 },
    hasStorageList: true,
    minSoc: 10,
    maxSoc: 100,
  }).payload;
const SELF = planWorkMode('self_consumption_local', 'sunpura');
const OFF = '0,0:0,0:0,0,0,0,100,10';
const slot = (watts: number): string =>
  watts === 0 ? OFF : `1,0:0,23:59,${-watts},0,6,100,10`;
const HAS = {
  self: {
    EnergyManagement: '1',
    PowerControlPeriod1: OFF,
    AIEnabled: '0',
    MeterEnabled: '1',
    ScheduledModeEnabled: '0',
  },
  power: (watts: number) => ({
    EnergyManagement: '1',
    PowerControlPeriod1: slot(watts),
    AIEnabled: '0',
    MeterEnabled: '0',
    ScheduledModeEnabled: '1',
  }),
};
const see = (
  asked: Record<string, string>,
  has: Record<string, string>,
  other: Record<string, string> = {}
): VerifyEntry[] => compareNamed(asked, { ...has, ...other });

const [FIRST, SECOND] = REPEAT_AT_MS as [number, number];

describe('orderIn', () => {
  const asked = power(1500);
  it.each<[string, Record<string, string>, boolean | null]>([
    ['as asked', {}, true],
    ['the old power', { PowerControlPeriod1: slot(700) }, false],
    ['the slot off', { PowerControlPeriod1: OFF }, false],
    ['still self-consumption', HAS.self, false],
    ['its control off', { EnergyManagement: '0' }, false],
    // None of these is a reason to give the order again.
    ['only the AI is on', { AIEnabled: '1' }, true],
    [
      'only another charge limit',
      { PowerControlPeriod1: '1,0:0,23:59,-1500,0,6,95,10' },
      true,
    ],
    [
      'the right power at other hours',
      { PowerControlPeriod1: '1,0:0,24:0,-1500,0,6,100,10' },
      null,
    ],
    ['a slot that cannot be read', { PowerControlPeriod1: '?' }, null],
  ])('%s', (_, other, is) => {
    expect(orderIn(see(asked, HAS.power(1500), other))).toBe(is);
  });

  it('says nothing when a value that decides was not read', () => {
    const { ScheduledModeEnabled: _mode, ...less } = HAS.power(1500);
    expect(orderIn(compareNamed(asked, less))).toBeNull();
    expect(orderIn(compareNamed(asked, {}))).toBeNull();
    expect(orderIn(null)).toBeNull();
  });
});

describe('which orders', () => {
  it('a power, waiting and self-consumption; not the AI, nor a charge limit', () => {
    expect(repeatable(power(1500))).toBe(true);
    expect(repeatable(power(0))).toBe(true);
    expect(repeatable(SELF)).toBe(true);
    expect(repeatable(planWorkMode('self_consumption', 'sunpura'))).toBe(false);
    expect(repeatable({ 3023: '20' })).toBe(false);
    const never = new OrderRepeat(false);
    never.look(500, see(SELF, HAS.power(1500)));
    expect(never.look(FIRST, see(SELF, HAS.power(1500)))).toBe(false);
  });
});

describe('the command once more', () => {
  const from = { self: HAS.self, charge: HAS.power(1500), hold: HAS.power(0) };
  it.each<[string, Record<string, string>, Record<string, string>]>([
    ['self to charge', power(1500), from.self],
    ['charge to wait', power(0), from.charge],
    ['wait to self', SELF, from.hold],
    ['charge to self', SELF, from.charge],
    ['another power', power(2400), from.charge],
  ])(
    '%s, not done: after 1 and after 4 minutes, then no more',
    (_, order, has) => {
      const r = new OrderRepeat(true);
      const wrong = see(order, has);
      const said: number[] = [];
      for (let age = 500; age < 3_600_000; age += 5_000) {
        if (!r.look(age, wrong)) continue;
        said.push(age);
        r.sent(age);
        expect(r.look(age + 700, wrong)).toBe(false);
      }
      expect(said).toEqual([FIRST + 500, SECOND + 500]);
      expect(r).toMatchObject({ right: false, times: 2, failed: true });
    }
  );

  it('helped the first time: never again, whatever is seen later', () => {
    const r = new OrderRepeat(true);
    const wrong = see(SELF, from.charge);
    expect(r.look(500, wrong)).toBe(false);
    expect(r.open).toBe(true);
    expect(r.look(FIRST, wrong)).toBe(true);
    r.sent(FIRST);
    expect(r.look(FIRST + 1_000, see(SELF, HAS.self))).toBe(false);
    expect(r).toMatchObject({ right: true, open: false, failed: false });
    for (const age of [SECOND, SECOND + 60_000]) {
      expect(r.look(age, wrong)).toBe(false);
    }
  });

  it('shown a little later (an S2400 had it right after 41 s): nothing', () => {
    const r = new OrderRepeat(true);
    r.look(500, see(SELF, from.charge));
    r.look(15_000, see(SELF, from.charge));
    expect(r.look(41_000, see(SELF, HAS.self))).toBe(false);
    expect(r.look(FIRST, see(SELF, from.charge))).toBe(false);
  });

  it('it was right: a difference after that is somebody’s choice', () => {
    const r = new OrderRepeat(true);
    r.look(500, see(power(1500), from.charge));
    for (const age of [15_000, FIRST, SECOND]) {
      expect(r.look(age, see(power(1500), HAS.self))).toBe(false);
    }
  });

  it('the first look came late, or had no answer: nobody knows who did it', () => {
    const r = new OrderRepeat(true);
    r.look(500, null);
    r.look(FIRST_LOOK_MS + 1, see(power(1500), HAS.self));
    expect(r.look(FIRST, see(power(1500), HAS.self))).toBe(false);
    expect(r.look(SECOND, see(power(1500), HAS.self))).toBe(false);
  });

  it.each<[string, Record<string, string>]>([
    ['Standby', { EnergyManagement: '0' }],
    ['the AI', { AIEnabled: '1' }],
    [
      'a schedule of its own',
      {
        ScheduledModeEnabled: '1',
        MeterEnabled: '0',
        PowerControlPeriod1: '1,13:0,15:0,-800,0,6,100,10',
      },
    ],
    ['another power', { PowerControlPeriod1: '1,9:0,10:0,800,0,6,100,10' }],
  ])('somebody chose %s before the minute was over: it stays', (_, other) => {
    const r = new OrderRepeat(true);
    r.look(500, see(power(1500), HAS.self));
    for (const age of [15_000, FIRST, FIRST + 5_000, SECOND]) {
      expect(r.look(age, see(power(1500), HAS.self, other))).toBe(false);
    }
  });

  it('it took a part of it: once more, from what it holds after each time', () => {
    const r = new OrderRepeat(true);
    // The switches as asked, the slot as it was.
    const part = see(power(1500), HAS.power(0));
    r.look(500, part);
    expect(r.look(FIRST, part)).toBe(true);
    r.sent(FIRST);
    // That time it lost the switches and took nothing.
    const none = see(power(1500), HAS.self);
    expect(r.look(FIRST + 700, none)).toBe(false);
    expect(r.look(SECOND, none)).toBe(true);
  });

  it('it came nearer by itself, or somebody did that: left alone', () => {
    const r = new OrderRepeat(true);
    r.look(500, see(power(1500), HAS.self));
    // As a schedule of the maker's app that leaves period 1 empty.
    expect(r.look(FIRST, see(power(1500), HAS.power(0)))).toBe(false);
    expect(r.look(SECOND, see(power(1500), HAS.power(0)))).toBe(false);
  });

  it('no answer right after it went out again: no second time', () => {
    const r = new OrderRepeat(true);
    r.look(500, see(SELF, from.charge));
    expect(r.look(FIRST, see(SELF, from.charge))).toBe(true);
    r.sent(FIRST);
    expect(r.look(FIRST + 5_000, null)).toBe(false);
    expect(r.look(SECOND, see(SELF, from.charge))).toBe(false);
    expect(r.failed).toBe(false);
  });

  it('a battery that was away for long: the order is too old', () => {
    const r = new OrderRepeat(true);
    r.look(500, see(power(1500), HAS.self));
    expect(r.look(REPEAT_UNTIL_MS + 1, see(power(1500), HAS.self))).toBe(false);
  });

  it('two times never come within a minute of each other', () => {
    const r = new OrderRepeat(true);
    const wrong = see(SELF, from.charge);
    r.look(500, wrong);
    const late = SECOND - 10_000;
    expect(r.look(late, wrong)).toBe(true);
    r.sent(late);
    r.look(late + 700, wrong);
    expect(r.look(SECOND, wrong)).toBe(false);
    expect(r.look(late + FIRST, wrong)).toBe(true);
  });
});

describe('its own control is off', () => {
  // Standby in the maker's app, or a power cut: control-off.ts decides there. A
  // look by name can show it before a reading does.
  it.each([
    ['at the first look', 500],
    ['only at the second', 15_000],
  ])('seen %s: never again by this rule', (_when, sinceMs) => {
    const r = new OrderRepeat(true);
    const asked = power(1500);
    const at = (ageMs: number): VerifyEntry[] =>
      see(asked, HAS.self, ageMs >= sinceMs ? { EnergyManagement: '0' } : {});
    for (const ageMs of [500, 15_000, FIRST, FIRST + 5000, SECOND]) {
      expect(r.look(ageMs, at(ageMs))).toBe(false);
    }
    expect(r.open).toBe(false);
    // Put on again by somebody: still not by this rule.
    expect(r.look(SECOND + 5000, see(asked, HAS.self))).toBe(false);
  });
});

describe('the brake', () => {
  /** Of a battery that showed an order in time. */
  const known = (): RepeatBrake => {
    const b = new RepeatBrake();
    b.shown(1000);
    return b;
  };

  it('two times without help: not for the next orders, until one is right', () => {
    const b = known();
    expect(b.allows(0, FIRST)).toBe(true);
    b.sent(0);
    b.ended({ right: false, failed: false, times: 1 }, FIRST);
    expect(b.allows(1, FIRST)).toBe(true);
    b.ended({ right: false, failed: true, times: 2 }, FIRST);
    expect(b.allows(2, FIRST)).toBe(false);
    b.ended({ right: false, failed: false, times: 1 }, FIRST);
    expect(b.allows(3, FIRST)).toBe(false);
    b.ended({ right: true, failed: false, times: 1 }, FIRST);
    expect(b.allows(4, FIRST)).toBe(true);
  });

  // How soon a battery shows an order by name was measured on one S2400 only.
  // One that needs longer than a minute did not miss the order.
  it('after a minute only when it showed one in time, else after four', () => {
    const b = new RepeatBrake();
    const at = (): boolean[] =>
      [FIRST, SECOND - 1, SECOND].map(ageMs => b.allows(0, ageMs));
    expect(at()).toEqual([false, false, true]);
    b.shown(FIRST);
    expect(at()).toEqual([false, false, true]);
    b.shown(FIRST - 1);
    expect(at()).toEqual([true, true, true]);
    // It did an order that it did not show.
    b.showsLate();
    expect(at()).toEqual([false, false, true]);
  });

  it('one that did not show an order in time gets it once more at most', () => {
    const b = new RepeatBrake();
    const again = { right: false, failed: false, times: 1 };
    b.sent(0);
    expect(b.allows(0, 2 * SECOND, 1)).toBe(false);
    // Four minutes for that one too; then it did not help, nor will the next.
    expect(b.waitMs).toBe(SECOND);
    b.ended(again, SECOND - 1);
    expect(b.allows(0, SECOND)).toBe(true);
    b.ended(again, SECOND);
    expect(b.allows(0, SECOND)).toBe(false);
    b.ended({ ...again, right: true }, SECOND);
    expect(b.allows(0, SECOND)).toBe(true);
    b.shown(1000);
    expect(b.waitMs).toBe(FIRST);
    expect(b.allows(0, SECOND, 1)).toBe(true);
  });

  it('no more than so many a day, also when each one helps', () => {
    const b = known();
    const hour = 3_600_000;
    for (let i = 0; i < REPEATS_A_DAY; i += 1) {
      expect(b.allows(i * hour, FIRST)).toBe(true);
      b.sent(i * hour);
      b.ended({ right: true, failed: false, times: 1 }, FIRST);
    }
    expect(b.allows(REPEATS_A_DAY * hour, FIRST)).toBe(false);
    expect(b.allows(24 * hour + 1, FIRST)).toBe(true);
    // The clock was put back a year: that is no new day every time.
    b.sent(24 * hour);
    expect(b.allows(24 * hour - 1, FIRST)).toBe(false);
  });

  it('a restart of the app is no new day', () => {
    const b = new RepeatBrake();
    for (let i = 0; i < REPEATS_A_DAY; i += 1) b.sent(i);
    const next = new RepeatBrake();
    next.keep(JSON.parse(JSON.stringify(b.times)));
    expect(next.allows(REPEATS_A_DAY, FIRST)).toBe(false);
    expect(next.room(24 * 3_600_000 + REPEATS_A_DAY)).toBe(true);
    // The same session taken up again by the device: each one counts once.
    const twice = new RepeatBrake();
    for (let i = 0; i < 6; i += 1) twice.sent(i);
    twice.keep(JSON.parse(JSON.stringify(twice.times)));
    expect(twice.times).toEqual([0, 1, 2, 3, 4, 5]);
    expect(twice.room(6)).toBe(true);
    for (const raw of [null, 'x', {}, [NaN, 'a', null]]) {
      const odd = new RepeatBrake();
      odd.keep(raw);
      expect(odd.times).toEqual([]);
    }
  });
});
