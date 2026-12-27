import { describe, expect, it } from 'vitest';
import { decideExec, EXEC_CONFIG, FAST_W, fastCheck, fastLimitW } from './exec';
import type { ExecConfig, ExecPlan, ExecState } from './exec';
import { overloadText } from './live-say';
import {
  mainsAnswer,
  mainsExec,
  mainsText,
  MAINS_LEAST_A,
  MAINS_USUAL,
  readMains,
} from './mains';

const Q = 900_000;
const NOW = Date.parse('2026-12-17T12:00:00Z');

describe('the main connection as the user gives it', () => {
  it('reads what the page offers, another one, and "I do not know"', () => {
    for (const x of MAINS_USUAL) {
      expect(readMains(x), x).toMatchObject({ known: true });
      expect(mainsAnswer(x)).toBe(x);
    }
    expect(readMains('1x25')).toEqual({ phases: 1, amps: 25, known: true });
    expect(readMains('3x63')).toEqual({ phases: 3, amps: 63, known: true });
    expect(readMains('unknown')).toEqual({
      phases: 1,
      amps: MAINS_LEAST_A,
      known: false,
    });
  });

  it.each([
    null,
    undefined,
    '',
    35,
    '2x25',
    '1x9',
    '1x101',
    '1x025',
    '1 x 25',
    '3x35 A',
    { amps: 25 },
  ])('no answer: %j', raw => {
    expect(readMains(raw)).toBeNull();
    expect(mainsAnswer(raw)).toBeUndefined();
    expect(mainsExec(raw)).toEqual({});
  });

  it('in words', () => {
    expect(mainsText(readMains('3x25')!, 'nl')).toBe('3 x 25 A');
    expect(mainsText(readMains('unknown')!, 'nl')).toBe(
      'niet bekend, dus 1 x 25 A'
    );
  });
});

describe('what the two checks of the main fuse allow', () => {
  const at = (raw: unknown): ExecConfig => ({
    ...EXEC_CONFIG,
    liveNotBefore: 0,
    ...mainsExec(raw),
  });
  const charging: ExecState = {
    q: NOW,
    mode: 'homey',
    sp: 2400,
    a: 'G2400',
    live: true,
  };
  /**
   * The minute check with `houseW` in the house and a charge of 2400 W, and
   * with `roofW` from the solar panels, that the grid meter takes off.
   */
  const minute = (raw: unknown, houseW: number, roofW = 0) =>
    fastCheck(
      {
        nowMs: NOW + 60_000,
        p1W: houseW + 2437 - roofW,
        socketW: 2437,
        roofW,
        emsOn: true,
        mode: 'homey',
      },
      charging,
      null,
      at(raw)
    ).result;
  /** The charge power (W) a plan run leaves with that house. */
  const run = (raw: unknown, houseW: number, roofW = 0): number => {
    const plan: ExecPlan = {
      createdMs: NOW,
      socPct: 50,
      safe: false,
      rows: [
        { t: NOW, a: 'G2400', x: 2400, soc: 57.6, dw: 0 },
        { t: NOW + Q, a: 'G2400', x: 2400, soc: 65.2, dw: 0 },
      ],
    };
    return decideExec(
      {
        nowMs: NOW,
        plan,
        battery: { mode: 'device', targetPower: 0, soc: 50, dataAgeS: 5 },
        p1W: houseW - roofW,
        socketW: 0,
        pvW: null,
        roofW,
        emsOn: true,
        store: true,
        fast: null,
      },
      null,
      at(raw)
    ).state.sp;
  };

  it('1 x 35 A is exactly what it was without an answer', () => {
    expect(fastLimitW(at(null))).toBe(FAST_W);
    expect(fastLimitW(at('1x35'))).toBe(FAST_W);
    expect(fastLimitW(at('3x35'))).toBe(FAST_W);
    for (let house = 0; house <= 12_000; house += 37) {
      expect(minute('1x35', house), String(house)).toBe(minute(null, house));
      expect(run('1x35', house), String(house)).toBe(run(null, house));
    }
  });

  it('1 x 25 A: stops at 5.2 kW, where it went on up to 7.2 kW', () => {
    expect(fastLimitW(at('1x25'))).toBe(5175);
    expect(minute('1x25', 2700)).toBe('ok');
    expect(minute('1x25', 2750)).toBe('overload');
    expect(minute(null, 2750)).toBe('ok');
    expect(minute(null, 4800)).toBe('ok');
    // Three phases: as if everything runs over the one of the battery.
    expect(minute('3x25', 2750)).toBe('overload');
    // "I do not know" counts as the lowest usual one.
    expect(minute('unknown', 2750)).toBe('overload');
    expect(minute('1x40', 5800)).toBe('ok');
    expect(minute('1x40', 5900)).toBe('overload');
  });

  it('a plan run lowers the charge until it fits', () => {
    for (const [raw, amps] of [
      ['1x25', 25],
      ['1x35', 35],
      ['1x40', 40],
      ['3x63', 63],
      ['1x16', 16],
    ] as const) {
      for (let house = 0; house <= 16_000; house += 250) {
        const sp = run(raw, house);
        if (sp === 0) continue;
        const total = (house + sp + EXEC_CONFIG.ownW) / 230;
        expect(total, `${raw} ${house} W, ${sp} W`).toBeLessThan(0.9 * amps);
      }
    }
    expect(run('1x25', 3000)).toBeLessThan(run('1x35', 3000));
  });

  // The meter gives the sum of the phases. With 5 kW of sun on another one the
  // app saw 1.8 kW, and the phase of the battery had 29 A over a fuse of 25 A.
  it('three phases: the sun hides nothing of the phase of the battery', () => {
    for (const roofW of [0, 1500, 5000, 9000]) {
      for (let house = 0; house <= 9000; house += 90) {
        const same = `${house} W, ${roofW} W sun`;
        expect(minute('3x25', house, roofW), same).toBe(minute('3x25', house));
        expect(run('3x25', house, roofW), same).toBe(run('3x25', house));
      }
    }
    // Who does not know his connection does not know of three phases either.
    expect(minute('unknown', 4000, 5000)).toBe('overload');
    expect(run('unknown', 4000, 5000)).toBe(run('3x25', 4000));
    // One phase: the sun is on the same one, and takes that load off.
    expect(minute('1x25', 4000, 5000)).toBe('ok');
    expect(run('1x25', 4000, 5000)).toBe(2400);
    // Never asked, or no number of it: as it was.
    expect(minute(null, 4000, 5000)).toBe('ok');
    for (const roofW of [NaN, -300, null, undefined]) {
      const est = fastCheck(
        { nowMs: NOW, p1W: 2637, socketW: 2437, roofW, emsOn: true, mode: 'x' },
        charging,
        null,
        at('3x25')
      ).est;
      expect(est).toBe(2637);
    }
  });

  it('three phases: the message is about one of them', () => {
    const say = (lang: 'nl' | 'en') =>
      overloadText('12:07', 6400, true, lang, undefined, 5175, true);
    expect(say('nl')).toContain(
      'Te veel stroom voor één fase: het kan 6,4 kW worden en de grens is 5,2 kW.'
    );
    expect(say('en')).toContain(
      'Too much power for one phase: it can get to 6.4 kW and the limit is 5.2 kW.'
    );
  });

  it('the message names the limit of this connection', () => {
    const say = (raw: unknown, lang: 'nl' | 'en') =>
      overloadText('01:07', 7600, true, lang, undefined, fastLimitW(at(raw)));
    expect(say(null, 'nl')).toBe(overloadText('01:07', 7600, true, 'nl'));
    expect(say(null, 'nl')).toContain('de grens is 7,2 kW');
    expect(say('1x25', 'nl')).toContain('de grens is 5,2 kW');
    expect(say('1x25', 'en')).toContain('the limit is 5.2 kW');
    expect(say('1x40', 'nl')).toContain('de grens is 8,3 kW');
  });
});
