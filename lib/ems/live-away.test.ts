import { describe, expect, it } from 'vitest';
import {
  AWAY_MAX_MS,
  AWAY_TELL_MS,
  awayBack,
  awayStep,
  awayText,
  backText,
  orderText,
  steeredAt,
  type AwayState,
} from './live-away';

const T = Date.parse('2026-12-20T13:05:00Z');
const MIN = 60_000;

/** Plan runs every 5 minutes from T on; the minutes at which it tells. */
function tellsAt(minutes: number[]): number[] {
  let state: AwayState | null = null;
  const out: number[] = [];
  for (const m of minutes) {
    const step = awayStep(state, T + m * MIN);
    state = step.state;
    if (step.tell) out.push(m);
  }
  return out;
}

describe('awayStep: since when, and one message per outage', () => {
  it('keeps the first moment and tells nothing before 15 minutes', () => {
    const a = awayStep(null, T);
    expect(a).toEqual({
      state: { since: T, last: T, told: false },
      tell: false,
    });
    const b = awayStep(a.state, T + 5 * MIN);
    expect(b).toEqual({
      state: { since: T, last: T + 5 * MIN, told: false },
      tell: false,
    });
    const c = awayStep(b.state, T + AWAY_TELL_MS - 1);
    expect(c.tell).toBe(false);
    expect(c.state.since).toBe(T);
  });

  it('tells once at 15 minutes in a row, not again at 20 and 30', () => {
    expect(tellsAt([0, 5, 10, 15, 20, 25, 30, 60, 600])).toEqual([15]);
    expect(AWAY_TELL_MS).toBe(15 * MIN);
  });

  it('a late plan run tells at the first run after 15 minutes', () => {
    expect(tellsAt([0, 6, 12, 18, 24])).toEqual([18]);
    expect(tellsAt([0, 45, 50])).toEqual([45]);
  });

  it('an outage shorter than 15 minutes tells nothing, also the next one', () => {
    expect(tellsAt([0, 5, 10])).toEqual([]);
    // Back in between (the caller starts again from null): two outages of
    // 10 minutes are not one of 20.
    expect(tellsAt([0, 5, 10])).toEqual([]);
  });

  it('never changes what it was given, and a clock set back is no outage of hours', () => {
    const prev: AwayState = { since: T, last: T, told: false };
    const step = awayStep(prev, T - 60 * MIN);
    expect(prev).toEqual({ since: T, last: T, told: false });
    expect(step).toEqual({
      state: { since: T - 60 * MIN, last: T - 60 * MIN, told: false },
      tell: false,
    });
  });
});

describe('0.6.8 steeredAt: waiting for a battery is no steering that stopped', () => {
  const away = (since: number, last: number): AwayState => ({
    since: T + since * MIN,
    last: T + last * MIN,
    told: true,
  });
  /** Minutes since the app last steered, as the guard counts them. */
  const age = (a: AwayState | null, now: number, homey = true): number =>
    (T + now * MIN - steeredAt(a, T, T + now * MIN, homey)) / MIN;

  it('never away: as it was', () => {
    expect(age(null, 40)).toBe(40);
  });

  it('counts only the longest time in which the app did not look', () => {
    expect(age(away(5, 40), 45)).toBe(5);
    expect(age(away(20, 40), 45)).toBe(20);
    expect(age(away(5, 40), 58)).toBe(18);
  });

  it('under Homey control for a day at most', () => {
    const day = AWAY_MAX_MS / MIN;
    expect(age(away(5, day), day + 5)).toBe(5);
    expect(age(away(5, day + 1), day + 6)).toBe(day + 6);
    expect(age(away(5, day + 1), day + 6, false)).toBe(5);
  });

  it('a clock set back, or no time at all, gives no nonsense', () => {
    expect(age(away(-60, 40), -58)).toBe(0);
    expect(steeredAt(away(5, 40), NaN, T, true)).toBeNaN();
  });
});

describe('awayBack: the message "back" only after the first one', () => {
  it('says so', () => {
    expect(awayBack(null)).toBe(false);
    expect(awayBack({ since: T, last: T, told: false })).toBe(false);
    expect(awayBack({ since: T, last: T, told: true })).toBe(true);
  });
});

describe('the texts, Dutch and English', () => {
  it('the last command in words', () => {
    expect(orderText('nl', { mode: 'homey', sp: 2400 })).toBe(
      'laden uit het net met 2.400 W'
    );
    expect(orderText('en', { mode: 'homey', sp: 2400 })).toBe(
      'charging from the grid at 2,400 W'
    );
    expect(orderText('nl', { mode: 'homey', sp: -800 })).toBe('800 W leveren');
    expect(orderText('en', { mode: 'homey', sp: -800 })).toBe(
      'supplying 800 W'
    );
    expect(orderText('nl', { mode: 'homey', sp: 0 })).toBe(
      'zijn lading bewaren'
    );
    expect(orderText('en', { mode: 'homey', sp: 0 })).toBe(
      'holding its charge'
    );
    expect(orderText('nl', { mode: 'device', sp: 0 })).toBe(
      'zelf het huis helpen (NOM)'
    );
    expect(orderText('en', { mode: 'device', sp: 0 })).toBe(
      'keeping the meter near zero'
    );
    expect(orderText('nl', null)).toBeNull();
    expect(orderText('en', null)).toBeNull();
  });

  it('the message from an outage', () => {
    // 0.6.0 (owner, 20-12): "de app van de fabrikant", not the brand's
    // name for its app (that name changes).
    expect(awayText('nl', '14:20', { mode: 'homey', sp: 2400 })).toBe(
      `14:20 – De accu is al 15 minuten onbereikbaar en volgt nog zijn laatste opdracht: laden uit het net met 2.400 W. Kijk of hij stroom en wifi heeft, en kijk in de app van de fabrikant wat hij doet.`
    );
    expect(awayText('en', '14:20', { mode: 'homey', sp: 2400 })).toBe(
      `14:20 – The battery has been unreachable for 15 minutes and is keeping to its last command: charging from the grid at 2,400 W. Check that it has power and Wi-Fi, and check the manufacturer’s app to see what it is doing.`
    );
  });

  it('the message when it is back', () => {
    expect(backText('nl', '14:40')).toBe(
      `14:40 – De accu is weer bereikbaar en de app stuurt weer.`
    );
    expect(backText('en', '14:40')).toBe(
      `14:40 – The battery can be reached again and the app is steering again.`
    );
  });
});
