import { describe, expect, it } from 'vitest';
import type { QuarterData } from './evaluate';
import { gridSilent, SilentGrid, silentText } from './grid-silent';
import type { GridSeen } from './grid-moves';
import { liveNeeds } from './live-needs';

const HOUR = 3_600_000;
const STILL: GridSeen = { state: 'still', w: 0, flat: true };
const MOVES: GridSeen = { state: 'moves', w: null };
const T0 = 1_797_235_200_000;

describe('a grid meter that gives 0 W all the time', () => {
  const start = () => {
    const g = new SilentGrid();
    let told = '';
    return (h: number, seen: GridSeen, hour = 12, key = 'bat/net'): boolean => {
      const r = g.step({ key, seen, told, nowMs: T0 + h * HOUR, hour });
      told = r.told;
      return r.tell;
    };
  };

  it('is told once, two hours after it was seen to stand still', () => {
    const at = start();
    expect([0, 1, 1.9, 2, 3, 30].map(h => at(h, STILL))).toEqual(
      [false, false, false, true, false, false] // once
    );
  });

  it('not in the night, but in the morning after it', () => {
    const at = start();
    expect(at(0, STILL, 20)).toBe(false);
    expect(at(3, STILL, 23)).toBe(false);
    expect(at(9, STILL, 5)).toBe(false);
    expect(at(11, STILL, 7)).toBe(true);
  });

  it('again for another meter, and after it was seen to move', () => {
    const at = start();
    at(0, STILL);
    expect(at(2, STILL)).toBe(true);
    expect(at(2.1, STILL, 12, 'p1/measure_power')).toBe(true);
    at(3, MOVES, 12, 'p1/measure_power');
    at(4, STILL, 12, 'p1/measure_power');
    expect(at(5, STILL, 12, 'p1/measure_power')).toBe(false);
    expect(at(6, STILL, 12, 'p1/measure_power')).toBe(true);
  });

  it('not for a meter that was only just chosen, gone, or stuck at a number', () => {
    for (const seen of [
      { state: 'new', w: 0, flat: true },
      { state: 'gone', w: 0, flat: true },
      { state: 'still', w: null },
      // An empty house at night is no broken meter.
      { state: 'still', w: 37 },
      // Nor one that a battery keeps at zero, give or take a watt.
      { state: 'still', w: 0 },
      { state: 'still', w: 1 },
      MOVES,
    ] as GridSeen[]) {
      const at = start();
      expect([0, 2, 5].some(h => at(h, seen))).toBe(false);
    }
  });

  it('says what is wrong, what it means and what to do, in both languages', () => {
    const need = (lang: 'nl' | 'en') =>
      liveNeeds(
        { group: {}, mains: '1x25', grid: STILL, money: null, platform: 2 },
        lang
      ).find(n => n.code === 'grid')!;
    expect(silentText(need('nl'), 'nl')).toBe(
      'De netmeting staat al langer dan een uur stil op 0 W. Zo leert de app je verbruik niet, en tellen deze dagen niet mee. ' +
        'Zet een waterkoker aan en wacht twee minuten: beweegt de meter mee, dan is dit opgelost. Zo niet: kies bij Instellen, Meters en zon een meter die het hele huis meet, zoals een P1-meter.'
    );
    expect(silentText(need('en'), 'en')).toMatch(
      /^The grid meter has stood still at 0 W .*these days do not count\. Switch on a kettle/
    );
  });
});

describe('a day on which it did', () => {
  const day = (n: number, w: (i: number) => number): QuarterData[] =>
    Array.from({ length: n }, (_, i) => {
      const kwh = w(i);
      return {
        gridKwh: kwh,
        takenKwh: Math.max(0, kwh),
        backKwh: Math.max(0, -kwh),
      } as QuarterData;
    });

  it('is silent only when nothing came in or went out at all', () => {
    expect(gridSilent(day(96, () => 0))).toBe(true);
    // A battery that keeps the meter at zero: some Wh all the same.
    expect(gridSilent(day(96, i => (i === 40 ? 0.001 : 0)))).toBe(false);
    expect(gridSilent(day(96, i => (i === 40 ? -0.002 : 0)))).toBe(false);
    // Just installed: too little to say anything of.
    expect(gridSilent(day(11, () => 0))).toBe(false);
    expect(gridSilent([])).toBe(false);
  });
});
