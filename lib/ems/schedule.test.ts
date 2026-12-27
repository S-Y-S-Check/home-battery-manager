import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  actionText,
  blockAt,
  constraintsFor,
  readSchedule,
  STRATEGIES,
  STRATEGY_PRESETS,
  withBase,
  type Schedule,
} from './schedule';

const AMS = 'Europe/Amsterdam';

describe('readSchedule', () => {
  // 0.6.0: the page showed an old "1000 W" next to a strategy.
  it('a block with a strategy carries no power, also when one was stored', () => {
    const { schedule, notes } = readSchedule({
      base: 'ems',
      blocks: [
        {
          days: ['ma'],
          from: '17:00',
          to: '20:00',
          action: { kind: 'strategy', strategy: 'hold', w: 1000 },
        },
      ],
    });
    expect(notes).toEqual([]);
    expect(schedule.blocks[0]!.action).toEqual({
      kind: 'strategy',
      strategy: 'hold',
    });
  });

  it('keeps valid blocks and names the refused ones', () => {
    const { schedule, notes } = readSchedule({
      base: 'no_grid_charge',
      blocks: [
        {
          days: ['ma', 'di', 'xx'],
          from: '17:00',
          to: '20:00',
          action: { kind: 'discharge', w: 800 },
        },
        {
          days: ['za'],
          from: '02:10',
          to: '05:00',
          action: { kind: 'charge', w: 2400 },
        },
        {
          days: [],
          from: '01:00',
          to: '02:00',
          action: { kind: 'strategy', strategy: 'hold' },
        },
        {
          days: ['zo'],
          from: '23:00',
          to: '24:00',
          action: { kind: 'strategy', strategy: 'nope' },
        },
        {
          days: ['zo'],
          from: '22:00',
          to: '02:00',
          action: { kind: 'strategy', strategy: 'hold' },
        },
      ],
    });
    expect(schedule.base).toBe('no_grid_charge');
    expect(schedule.blocks).toEqual([
      {
        days: ['ma', 'di'],
        from: '17:00',
        to: '20:00',
        action: { kind: 'discharge', w: 800 },
      },
      {
        days: ['zo'],
        from: '22:00',
        to: '02:00',
        action: { kind: 'strategy', strategy: 'hold' },
      },
    ]);
    expect(notes).toHaveLength(3);
    expect(readSchedule(undefined).schedule).toEqual({
      base: 'ems',
      blocks: [],
    });
    expect(readSchedule({ base: 'x' }).schedule.base).toBe('ems');
  });

  it('refuses powers out of range', () => {
    const r = readSchedule({
      blocks: [
        {
          days: ['ma'],
          from: '01:00',
          to: '02:00',
          action: { kind: 'charge', w: 10 },
        },
        {
          days: ['ma'],
          from: '01:00',
          to: '02:00',
          action: { kind: 'charge', w: 1200.5 },
        },
      ],
    });
    expect(r.schedule.blocks).toEqual([]);
  });
});

describe('blockAt and constraintsFor', () => {
  const s: Schedule = {
    base: 'ems',
    blocks: [
      {
        days: ['wo'],
        from: '17:00',
        to: '20:00',
        action: { kind: 'discharge', w: 800 },
      },
      {
        days: ['wo'],
        from: '23:00',
        to: '01:00',
        action: { kind: 'strategy', strategy: 'hold' },
      },
      {
        days: ['wo'],
        from: '18:00',
        to: '19:00',
        action: { kind: 'charge', w: 500 },
      },
    ],
  };

  it('finds the first block that holds, also past midnight', () => {
    expect(blockAt(s, 'wo', 17 * 60)?.action).toEqual({
      kind: 'discharge',
      w: 800,
    });
    // Overlap: the first block in the list wins.
    expect(blockAt(s, 'wo', 18 * 60 + 15)?.action.kind).toBe('discharge');
    expect(blockAt(s, 'wo', 20 * 60)).toBeNull();
    expect(blockAt(s, 'wo', 23 * 60 + 30)?.action.kind).toBe('strategy');
    // Thursday 00:45 still belongs to Wednesday's 23:00–01:00 block.
    expect(blockAt(s, 'do', 45)?.action.kind).toBe('strategy');
    expect(blockAt(s, 'do', 60)).toBeNull();
    expect(blockAt(s, 'di', 30)).toBeNull();
  });

  it('per quarter of the plan, with the default strategy outside the blocks', () => {
    // Wednesday 09-12-2026 16:30 local.
    const start = Date.parse('2026-12-09T15:30:00Z');
    const c = constraintsFor(s, start, 8, AMS);
    expect(c.map(x => (x === null ? '-' : x.kind))).toEqual([
      '-',
      '-',
      'discharge',
      'discharge',
      'discharge',
      'discharge',
      'discharge',
      'discharge',
    ]);
    const sun = constraintsFor({ ...s, base: 'no_grid_charge' }, start, 2, AMS);
    expect(sun[0]).toEqual({ kind: 'strategy', strategy: 'no_grid_charge' });
  });

  it('says it in words', () => {
    expect(actionText({ kind: 'charge', w: 2400 })).toBe('laden 2.400 W');
    expect(actionText({ kind: 'strategy', strategy: 'no_discharge' })).toBe(
      'niet ontladen'
    );
  });
});

describe('withBase (flow card)', () => {
  it('changes only the default strategy', () => {
    const raw = {
      base: 'ems',
      blocks: [
        {
          days: ['za'],
          from: '02:00',
          to: '05:00',
          action: { kind: 'charge', w: 2400 },
        },
      ],
    };
    const s = withBase(raw, 'no_grid_charge');
    expect(s.base).toBe('no_grid_charge');
    expect(s.blocks).toHaveLength(1);
    expect(withBase(raw, 'nonsense').base).toBe('ems');
    expect(withBase(undefined, 'hold')).toEqual({ base: 'hold', blocks: [] });
  });
});

describe('a block on one date (wish 05-12)', () => {
  const s = readSchedule({
    base: 'ems',
    blocks: [
      {
        days: [],
        date: '2026-12-10',
        from: '02:00',
        to: '05:00',
        action: { kind: 'charge', w: 2400 },
      },
      {
        days: [],
        date: '2026-12-09',
        from: '23:00',
        to: '01:00',
        action: { kind: 'strategy', strategy: 'hold' },
      },
    ],
  }).schedule;

  it('is read without days', () => {
    expect(s.blocks).toHaveLength(2);
    expect(s.blocks[0]!.date).toBe('2026-12-10');
    expect(
      readSchedule({
        blocks: [
          {
            days: [],
            date: '2026-13-45',
            from: '02:00',
            to: '05:00',
            action: { kind: 'charge', w: 2400 },
          },
        ],
      }).schedule.blocks
    ).toEqual([]);
  });

  it('holds only on that date, also past midnight', () => {
    // From Wednesday 09-12 22:45 local, 30 quarters (to Thursday 06:15).
    const start = Date.parse('2026-12-09T21:45:00Z');
    const c = constraintsFor(s, start, 30, AMS);
    const at = (hm: string) => {
      const [h, m] = hm.split(':').map(Number);
      const local = new Date(start + 3600_000);
      const i =
        ((h! * 60 +
          m! -
          (local.getUTCHours() * 60 + local.getUTCMinutes()) +
          1440) %
          1440) /
        15;
      return c[i];
    };
    expect(at('22:45')).toBeNull();
    expect(at('23:00')).toEqual({ kind: 'strategy', strategy: 'hold' });
    expect(at('00:45')).toEqual({ kind: 'strategy', strategy: 'hold' });
    expect(at('01:00')).toBeNull();
    expect(at('02:00')).toEqual({ kind: 'charge', w: 2400 });
    expect(at('04:45')).toEqual({ kind: 'charge', w: 2400 });
    expect(at('05:00')).toBeNull();
    // A week later the same weekday: nothing.
    const later = constraintsFor(s, start + 7 * 86400_000, 30, AMS);
    expect(later.every(x => x === null)).toBe(true);
  });
});

// 0.4.27: a strategy the app knows must be everywhere the user
// can choose it, in both languages, presets first.
describe('the strategies on the page and in the flow card', () => {
  const root = join(__dirname, '../..');
  const read = (p: string): string => readFileSync(join(root, p), 'utf8');

  it('every strategy has a name and an explanation in nl and en', () => {
    for (const lang of ['nl', 'en']) {
      const t = (
        JSON.parse(read(`locales/${lang}.json`)) as {
          settings: { schedule: Record<string, string> };
        }
      ).settings.schedule;
      for (const id of STRATEGIES) {
        expect(t[`st_${id}`], `${lang} st_${id}`).toBeTruthy();
        expect(t[`sd_${id}`], `${lang} sd_${id}`).toBeTruthy();
      }
    }
  });

  it('the page and the flow card offer the same, presets first', () => {
    const page = read('settings/index.html');
    const list = (name: string): string[] =>
      [
        ...new RegExp(`var ${name} = \\[([^\\]]*)\\]`)
          .exec(page)![1]!
          .matchAll(/'([a-z_]+)'/g),
      ].map(m => m[1]!);
    expect(list('SCH_PRESETS')).toEqual(STRATEGY_PRESETS);
    expect([...list('SCH_PRESETS'), ...list('SCH_MORE')]).toEqual([
      ...STRATEGIES,
    ]);
    const card = JSON.parse(
      read('.homeycompose/flow/actions/ems_set_strategy.json')
    ) as { args: Array<{ values: Array<{ id: string }> }> };
    expect(card.args[0]!.values.map(v => v.id)).toEqual([...STRATEGIES]);
  });

  it('reads the new strategy, and says it in words', () => {
    const { schedule } = readSchedule({ base: 'self_charge', blocks: [] });
    expect(schedule.base).toBe('self_charge');
    expect(withBase(undefined, 'self_charge').base).toBe('self_charge');
    expect(actionText({ kind: 'strategy', strategy: 'self_charge' })).toBe(
      'goedkoop laden, verder nul op de meter'
    );
  });
});

// 0.6.9: in the night the clock goes back a day has an hour more; the date
// before then came from the minutes since midnight and was the same date.
describe('a block past midnight in the night of a clock change', () => {
  const Q = 900_000;
  /** The moments (UTC) a one-date block 23:00–05:00 holds, around `date`. */
  const held = (date: string): string[] => {
    const s = readSchedule({
      base: 'ems',
      blocks: [
        {
          days: [],
          date,
          from: '23:00',
          to: '05:00',
          action: { kind: 'charge', w: 2400 },
        },
      ],
    }).schedule;
    const start = Date.parse(`${date}T00:00:00Z`) - 48 * 3600_000;
    const on = constraintsFor(s, start, 6 * 96, AMS)
      .map((c, i) => (c === null ? null : start + i * Q))
      .filter((t): t is number => t !== null);
    // One stretch, without a hole or a second piece.
    on.forEach((t, i) => expect(t - on[0]!).toBe(i * Q));
    return [on[0]!, on.at(-1)! + Q].map(t => new Date(t).toISOString());
  };

  it('back: 23:00 to 05:00 is seven hours, once', () => {
    expect(held('2027-10-30')).toEqual([
      '2027-10-30T21:00:00.000Z',
      '2027-10-31T04:00:00.000Z',
    ]);
    // The evening after it: not a night early.
    expect(held('2027-10-31')).toEqual([
      '2027-10-31T22:00:00.000Z',
      '2027-11-01T04:00:00.000Z',
    ]);
  });

  it('forward: 23:00 to 05:00 is five hours', () => {
    expect(held('2027-03-27')).toEqual([
      '2027-03-27T22:00:00.000Z',
      '2027-03-28T03:00:00.000Z',
    ]);
    expect(held('2027-03-28')).toEqual([
      '2027-03-28T21:00:00.000Z',
      '2027-03-29T03:00:00.000Z',
    ]);
  });

  it('any other night: six hours, as before', () => {
    expect(held('2026-12-10')).toEqual([
      '2026-12-10T22:00:00.000Z',
      '2026-12-11T04:00:00.000Z',
    ]);
  });
});
