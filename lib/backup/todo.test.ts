import { describe, expect, it } from 'vitest';
import {
  openOf,
  plannedEnds,
  plannedNow,
  todoOf,
  type TodoFacts,
} from './todo';

/** 0.7.2: "Doe dit nog": what is in it, in which order, and when it goes. */

const NONE: TodoFacts = {
  batteries: [{ on: 'self' }],
  powers: [],
  sets: [],
  missing: [],
  hidden: [],
  gone: [],
  unrecorded: [],
  intervene: false,
  planned: null,
  counting: 0,
  live: null,
  off: new Set(),
};
const P = (chargeW: number, dischargeW: number) => ({ chargeW, dischargeW });
const ALL: TodoFacts = {
  batteries: [{ on: 'fixed', watts: 1500 }],
  powers: [{ name: 'Battery', was: P(2400, 1100), is: P(800, 800) }],
  sets: [{ name: 'Battery', was: [['order_base', '6']] }],
  missing: ['Dryer'],
  hidden: ['Lamp'],
  gone: ['Meter'],
  unrecorded: ['A', 'B', 'C', 'D', 'E'],
  intervene: true,
  planned: { names: ['Washer'], night: true, away: false },
  counting: 3,
  live: { fromMs: 5 },
  off: new Set(),
};

it('nothing to do is an empty list', () => {
  expect(todoOf(NONE)).toEqual([]);
  expect(openOf([])).toBe(0);
});

it('everything, in the command of the sheet', () => {
  const list = todoOf(ALL);
  expect(list).toEqual([
    { k: 'battery', mode: 'fixed', watts: 1500 },
    { k: 'limits', name: 'Battery', was: P(2400, 1100), is: P(800, 800) },
    { k: 'sets', name: 'Battery', was: [['order_base', '6']] },
    { k: 'missing', names: ['Dryer'] },
    { k: 'hidden', names: ['Lamp'] },
    { k: 'gone', names: ['Meter'] },
    { k: 'unrecorded', names: ['A', 'B', 'C'], more: 2 },
    { k: 'intervene' },
    { k: 'planned', names: ['Washer'], night: true, away: false },
    { k: 'counting', days: 3 },
    { k: 'live', fromMs: 5 },
  ]);
  // Working out days goes by itself.
  expect(openOf(list)).toBe(10);
});

it('what the user answered with "not needed" stays away', () => {
  const list = todoOf({
    ...ALL,
    off: new Set(['limits', 'sets', 'unrecorded', 'live']),
  });
  expect(list.map(x => x.k)).toEqual([
    'battery',
    'missing',
    'hidden',
    'gone',
    'intervene',
    'planned',
    'counting',
  ]);
});

describe('[S] the battery', () => {
  it.each<[string, TodoFacts['batteries'], unknown[]]>([
    ['the app steers it: no line', null, []],
    ['it runs itself: no line', [{ on: 'self' }], []],
    [
      'just added: not known yet',
      [{ on: 'unknown' }],
      [{ k: 'battery', mode: 'unknown' }],
    ],
    [
      'one of two on an order: that one counts',
      [{ on: 'unknown' }, { on: 'fixed', watts: 0 }],
      [{ k: 'battery', mode: 'fixed', watts: 0 }],
    ],
  ])('%s', (_, batteries, want) => {
    expect(todoOf({ ...NONE, batteries })).toEqual(want);
  });

  it('the powers: only a battery that has others than then', () => {
    const list = todoOf({
      ...NONE,
      powers: [
        { name: 'One', was: P(2400, 800), is: P(2400, 800) },
        { name: 'Two', was: P(2400, 800), is: P(2400, 700) },
        { name: 'Three', was: P(2400, 800), is: P(2300, 800) },
      ],
    });
    expect(list.map(x => (x.k === 'limits' ? x.name : x.k))).toEqual([
      'Two',
      'Three',
    ]);
  });
});

it('up to three names are shown without "and more"', () => {
  const list = todoOf({ ...NONE, unrecorded: ['A', 'B', 'C'] });
  expect(list).toEqual([{ k: 'unrecorded', names: ['A', 'B', 'C'], more: 0 }]);
});

describe('what was set ready, until its time is over', () => {
  const H = 3_600_000;
  // Monday 28 December 2026, 14:00 in Amsterdam.
  const NOW = Date.parse('2026-12-28T13:00:00Z');
  const zone = 'Europe/Amsterdam';
  const name = (id: string): string => `<${id}>`;
  const night = {
    id: 'n1',
    atMs: NOW - H,
    w: 2000,
    endSoc: 80,
    block: {
      days: ['ma'],
      date: '2026-12-28',
      from: '23:00',
      to: '02:00',
      action: { kind: 'charge', w: 2000 },
    },
  };

  it('a run counts until an hour after its start', () => {
    const planned = { ids: ['wash', 'dry'], night: false, away: false };
    const now = {
      emsPlanned: [
        { id: 'wash', startMs: NOW + 2 * H, setAtMs: NOW, src: 'page' },
        { id: 'dry', startMs: NOW + 5 * H, setAtMs: NOW, src: 'page' },
      ],
    };
    const ends = plannedEnds(planned, now, {}, NOW, zone);
    expect(plannedNow(ends, NOW, name)).toEqual({
      names: ['<wash>', '<dry>'],
      night: false,
      away: false,
    });
    expect(plannedNow(ends, NOW + 4 * H, name)?.names).toEqual(['<dry>']);
    expect(plannedNow(ends, NOW + 6 * H, name)).toBeNull();
  });

  it('a run that was taken back is not named', () => {
    const planned = { ids: ['wash'], night: false, away: false };
    const now = {
      emsPlanned: [
        { id: 'wash', startMs: NOW + H, setAtMs: NOW, src: 'plug', off: true },
      ],
    };
    const ends = plannedEnds(planned, now, {}, NOW, zone);
    expect(plannedNow(ends, NOW, name)).toBeNull();
  });

  it('charging tonight counts until its last hour is over', () => {
    const planned = { ids: [], night: true, away: false };
    const ends = plannedEnds(planned, { emsTonight: night }, {}, NOW, zone);
    // 02:00 on the 29th in Amsterdam.
    const end = Date.parse('2026-12-29T01:00:00Z');
    expect(ends?.night).toBe(end);
    expect(plannedNow(ends, end - 1, name)?.night).toBe(true);
    expect(plannedNow(ends, end, name)).toBeNull();
    // The block for an empty battery is one too; one that is over is none.
    const empty = { emsEmptyBlock: { ...night, soc0: 10 } };
    expect(plannedEnds(planned, empty, {}, NOW, zone)?.night).toBe(end);
    const old = { emsTonight: night };
    const late = plannedEnds(planned, old, {}, end + H, zone);
    expect(plannedNow(late, end + H, name)).toBeNull();
  });

  it('Niet thuis, of now or of the back-up, until it would have ended', () => {
    const planned = { ids: [], night: false, away: true };
    const away = (untilMs: number | null) => ({
      emsAway: { periods: [{ fromMs: NOW - H, untilMs, src: 'page' }] },
    });
    const both = plannedEnds(
      planned,
      away(NOW + 2 * H),
      away(NOW + 9 * H),
      NOW,
      zone
    );
    expect(plannedNow(both, NOW + 8 * H, name)?.away).toBe(true);
    expect(plannedNow(both, NOW + 9 * H, name)).toBeNull();
    // Without an end it is over when the user says so.
    const open = plannedEnds(planned, away(null), away(NOW + H), NOW, zone);
    expect(plannedNow(open, NOW + 999 * H, name)?.away).toBe(true);
    // What is over already does not count.
    const over = plannedEnds(planned, away(NOW - 1), {}, NOW, zone);
    expect(plannedNow(over, NOW, name)).toBeNull();
  });

  it('what the user kept is not named: only what was left behind', () => {
    const now = {
      emsPlanned: [
        { id: 'wash', startMs: NOW + 2 * H, setAtMs: NOW, src: 'page' },
        { id: 'dry', startMs: NOW + 5 * H, setAtMs: NOW, src: 'page' },
      ],
      emsTonight: night,
      emsAway: { periods: [{ fromMs: NOW, untilMs: null, src: 'page' }] },
    };
    const planned = { ids: ['dry'], night: false, away: false };
    const ends = plannedEnds(planned, now, {}, NOW, zone);
    expect(plannedNow(ends, NOW, name)).toEqual({
      names: ['<dry>'],
      night: false,
      away: false,
    });
  });

  it('nothing was left behind: no line', () => {
    expect(plannedEnds(null, {}, {}, NOW, zone)).toBeNull();
    expect(plannedNow(null, NOW, name)).toBeNull();
  });
});
