import { describe, expect, it } from 'vitest';
import {
  dapRoute,
  energyRoute,
  plannedLine,
  runsLine,
  scheduleLine,
} from './plan-lines';
import type { RunLoad } from './run-load';
import {
  actionText,
  readSchedule,
  STRATEGIES,
  type BlockAction,
} from './schedule';

/**
 * 0.6.7: the lines of tab Plan in both languages. The Dutch ones are what
 * the plan run wrote before (then inside shadow.ts), word for word.
 */

const AMS = 'Europe/Amsterdam';
const T = Date.parse('2026-12-21T11:30:00Z'); // 12:30 local

describe('the weekly schedule on tab Plan', () => {
  const charge: BlockAction = { kind: 'charge', w: 2400 };

  it('what holds now, and how long the plan is fixed', () => {
    const list = [charge, ...Array<BlockAction>(7).fill(charge), null, null];
    expect(scheduleLine(list)).toBe('nu: laden 2.400 W · 2 u vast');
    expect(scheduleLine(list, 'en')).toBe(
      'now: charging 2,400 W · fixed for 2 h'
    );
    // Nothing fixed now, a block later on.
    expect(scheduleLine([null, charge])).toBe(
      'nu: laagste rekening (het plan kiest) · 15 min vast'
    );
    expect(scheduleLine([null, charge], 'en')).toBe(
      'now: lowest bill (the plan chooses) · fixed for 15 min'
    );
  });

  it('every action has words in both languages', () => {
    const acts: BlockAction[] = [
      charge,
      { kind: 'discharge', w: 800 },
      ...STRATEGIES.map((strategy): BlockAction => ({
        kind: 'strategy',
        strategy,
      })),
    ];
    expect(acts.map(a => actionText(a))).toEqual([
      'laden 2.400 W',
      'ontladen 800 W',
      'laagste rekening (het plan kiest)',
      'nul op de meter',
      'goedkoop laden, verder nul op de meter',
      'handelen met het net',
      'bewaren',
      'niet laden uit het net',
      'niet ontladen',
    ]);
    expect(acts.map(a => actionText(a, 'en'))).toEqual([
      'charging 2,400 W',
      'discharging 800 W',
      'lowest bill (the plan chooses)',
      'zero on the meter',
      'charge cheap, otherwise zero on the meter',
      'trade with the grid',
      'hold',
      'no charging from the grid',
      'no discharging',
    ]);
  });

  it('a block that is not valid', () => {
    const raw = { blocks: [null, { days: [], from: '01:00', to: '02:00' }] };
    expect(readSchedule(raw).notes).toEqual([
      'blok 1: ongeldig',
      'blok 2: ongeldig (dagen, tijden of actie)',
    ]);
    const en = readSchedule(raw, 'en');
    expect(en.notes).toEqual([
      'block 1: not valid',
      'block 2: not valid (days, times or action)',
    ]);
    expect(en.schedule).toEqual(readSchedule(raw).schedule);
  });
});

describe('the runs the plan reckons with', () => {
  const runs: RunLoad['runs'] = [
    { name: 'Washer', restKwh: 0.84, endMs: T },
    { name: 'Dryer', restKwh: 1.25, endMs: T + 900_000 },
    { name: 'Dishwasher', restKwh: 1.3, endMs: T, startMs: T - 7_200_000 },
  ];

  it('in progress, and set ready for later', () => {
    expect(runsLine(runs, AMS)).toBe(
      'Washer: nog ± 0,8 kWh, klaar ± 12:30 · Dryer: nog ± 1,3 kWh, klaar ± 12:45'
    );
    expect(runsLine(runs, AMS, 'en')).toBe(
      'Washer: ± 0.8 kWh to go, done ± 12:30 · Dryer: ± 1.3 kWh to go, done ± 12:45'
    );
    expect(plannedLine(runs, AMS)).toBe('Dishwasher 10:30, ± 1,3 kWh');
    expect(plannedLine(runs, AMS, 'en')).toBe('Dishwasher 10:30, ± 1.3 kWh');
  });

  it('no line without such a run', () => {
    expect(runsLine([], AMS)).toBeUndefined();
    expect(runsLine(runs.slice(2), AMS, 'en')).toBeUndefined();
    expect(plannedLine(runs.slice(0, 2), AMS)).toBeUndefined();
  });
});

describe('where the prices came from', () => {
  const r = { intervalMin: 15, quarters: 140, tomorrow: 96, formula: null };

  it('Homey Energie', () => {
    expect(energyRoute(r)).toBe(
      'Homey Energie (15 min: 44 kwartieren vandaag + 96 kwartieren morgen; zonder formule)'
    );
    expect(energyRoute(r, 'en')).toBe(
      'Homey Energy (15 min: 44 quarter-hours today + 96 quarter-hours tomorrow; without a formula)'
    );
    const today = { ...r, quarters: 44, tomorrow: null, formula: '[[price]]' };
    expect(energyRoute(today)).toBe(
      'Homey Energie (15 min: 44 kwartieren tot middernacht, morgen nog niet bekend; formule [[price]])'
    );
    expect(energyRoute(today, 'en')).toBe(
      'Homey Energy (15 min: 44 quarter-hours until midnight, tomorrow not known yet; formula [[price]])'
    );
  });

  it('Power by the Hour, asked first or after Homey Energie', () => {
    const d = { fallback: false, name: 'Prices', intervalMin: 60, market: 80 };
    expect(dapRoute(d)).toBe(
      'Power by the Hour (Prices, 60 min: 80 kwartieren markt; voorspelde prijzen niet gebruikt)'
    );
    expect(dapRoute({ ...d, fallback: true })).toMatch(/^terugval Power by/);
    expect(dapRoute({ ...d, fallback: true }, 'en')).toBe(
      'fallback Power by the Hour (Prices, 60 min: 80 market quarter-hours; predicted prices not used)'
    );
  });
});
