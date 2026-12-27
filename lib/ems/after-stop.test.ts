import { afterEach, describe, expect, it } from 'vitest';
import {
  AfterStop,
  FIRST_LOOK_MS,
  stillDoes,
  stillDoesText,
  type StillDoes,
  type StopLook,
} from './after-stop';
import { setTone } from './text-lang';

afterEach(() => void setTone('plain'));

const MIN = 60_000;
const seen = (over: Partial<StopLook>): StopLook => ({
  batteryW: null,
  ownW: over.batteryW ?? null,
  gridW: null,
  soc: 50,
  holds: null,
  ...over,
});

describe('0.7.2: what is no self-consumption', () => {
  const does = (over: Partial<StopLook>, orderW: number | null = null) =>
    stillDoes(seen(over), orderW);

  it('charging with power from the grid, supplying to the grid', () => {
    expect(does({ batteryW: 2000, gridW: 2300 })).toEqual({
      does: 'charge',
      w: 2000,
    });
    expect(does({ batteryW: -800, gridW: -500 })).toEqual({
      does: 'supply',
      w: 800,
    });
    // The sun charges it, or it helps the house as far as it can.
    expect(does({ batteryW: 1200, gridW: -40 })).toBeNull();
    expect(does({ batteryW: 1200, gridW: 40 })).toBeNull();
    expect(does({ batteryW: -800, gridW: 900 })).toBeNull();
    expect(does({ batteryW: 120, gridW: 2300 })).toBeNull();
    expect(does({ gridW: 2300 })).toBeNull();
  });

  // Attack 26-12, on the whole app: a full battery in the sun got "hij levert
  // nog 770 W, en een deel daarvan gaat het net op".
  it('its own reading must say the same as its plug', () => {
    const sun = { batteryW: -770, gridW: -2100, soc: 100 };
    expect(does({ ...sun, ownW: 0 }, 2000)).toBeNull();
    expect(does({ ...sun, ownW: -20 }, 0)).toBeNull();
    // Without it the sun cannot be told from what it gives itself.
    expect(does({ ...sun, ownW: null }, 0)).toBeNull();
    expect(does({ ...sun, ownW: -740 }, -800)).toEqual({
      does: 'supply',
      w: 770,
    });
    // The plug repeats its last number; the battery helps the house by now.
    const old = { batteryW: 2000, gridW: 650 };
    expect(does({ ...old, ownW: -800 }, 2000)).toBeNull();
    expect(does({ ...old, ownW: 1900 }, 2000)).not.toBeNull();
    expect(does({ ...old, ownW: null }, 2000)).not.toBeNull();
  });

  it('nearly empty it may charge by itself', () => {
    expect(does({ batteryW: 1000, gridW: 1400, soc: 12 })).toBeNull();
    expect(does({ batteryW: 1000, gridW: 1400, soc: null })).not.toBeNull();
  });

  it('without a grid meter: exactly what the app asked last', () => {
    expect(does({ batteryW: 2040 }, 2000)).toEqual({ does: 'charge', w: 2040 });
    expect(does({ batteryW: 1500 }, 2000)).toBeNull();
    expect(does({ batteryW: -800 }, 2000)).toBeNull();
    expect(does({ batteryW: 2000 }, null)).toBeNull();
  });

  it('nothing while the house needs it: only when another order is in it', () => {
    const idle = { batteryW: 30, gridW: 900 };
    expect(does({ ...idle, holds: false })).toEqual({ does: 'order' });
    expect(does({ ...idle, holds: null })).toBeNull();
    expect(does({ ...idle, holds: true })).toBeNull();
    // Little in it, or it helps: then that other order does no harm.
    expect(does({ ...idle, holds: false, soc: 15 })).toBeNull();
    expect(does({ batteryW: -700, gridW: 900, holds: false })).toBeNull();
  });
});

describe('0.7.2: when it looks, and that it tells once', () => {
  /** Runs the looks on a clock; `at(min)` gives what there is to see. */
  async function play(at: (min: number) => StopLook | null | 'fails') {
    let now = 0;
    let timer: { fn: () => void; at: number } | null = null;
    const looks: number[] = [];
    const told: Array<[number, StillDoes]> = [];
    const x = new AfterStop({
      look: async () => {
        const min = now / MIN;
        looks.push(min);
        const s = at(min);
        if (s === 'fails') throw new Error('timeout');
        return s;
      },
      tell: s => told.push([now / MIN, s]),
      now: () => now,
      setTimeout: (fn, ms) => (timer = { fn, at: now + ms }),
      clearTimeout: () => (timer = null),
      error: () => undefined,
    });
    x.begin(0, 2000);
    const next = () => timer as { fn: () => void; at: number } | null;
    for (let t = next(); t !== null; t = next()) {
      timer = null;
      now = t.at;
      t.fn();
      await new Promise(r => setImmediate(r));
    }
    return { looks, told, x };
  }
  const bad = seen({ batteryW: 2000, gridW: 2300 });
  const good = seen({ batteryW: -400, gridW: 10 });

  it('from four minutes on, five times in a row', async () => {
    expect(FIRST_LOOK_MS).toBe(4 * MIN);
    const { looks, told } = await play(() => bad);
    expect(looks).toEqual([4, 5, 6, 7, 8]);
    expect(told).toEqual([[8, { does: 'charge', w: 2000 }]]);
    const idle = seen({ batteryW: 20, gridW: 900, holds: false });
    expect((await play(() => idle)).told).toEqual([[8, { does: 'order' }]]);
    // Slow is not disobedient.
    const slow = await play(min => (min < 8 ? bad : good));
    expect(slow.told).toEqual([]);
  });

  it('one good look in between starts it anew; after half an hour it stops', async () => {
    const some = await play(min => (min % 3 === 0 ? good : bad));
    expect(some.told).toEqual([]);
    expect(some.looks.at(-1)).toBe(30);
    // In the sun it may do what the app asked last, and nobody can tell.
    const sun = seen({ batteryW: 2000, gridW: -200 });
    const late = await play(min => (min < 12 ? sun : bad));
    expect(late.told.map(t => t[0])).toEqual([16]);
    // A look that fails is no look.
    const gaps = await play(min => (min === 5 ? 'fails' : bad));
    expect(gaps.told.map(t => t[0])).toEqual([10]);
  });

  it('did as asked: what comes after that is somebody else', async () => {
    // At 12 minutes the app of the maker makes it charge.
    const { looks, told } = await play(min => (min < 12 ? good : bad));
    expect(looks).toEqual([4, 5, 6]);
    expect(told).toEqual([]);
  });

  it('not while it is coming down', async () => {
    const at = (min: number) =>
      seen({ batteryW: 2000 - 180 * min, gridW: 2300 - 180 * min });
    expect((await play(at)).told).toEqual([]);
    // It stays where it is after that: then it does.
    const stays = await play(min => at(Math.min(min, 6)));
    expect(stays.told.map(t => t[0])).toEqual([10]);
  });

  it('over: when the user chose something else, or the app stops', async () => {
    const { looks, told } = await play(min => (min < 6 ? bad : null));
    expect(looks).toEqual([4, 5, 6]);
    expect(told).toEqual([]);
    let timers = 0;
    const x = new AfterStop({
      look: async () => bad,
      tell: () => undefined,
      now: () => 0,
      setTimeout: () => (timers += 1),
      clearTimeout: () => (timers -= 1),
      error: () => undefined,
    });
    x.begin(0, null);
    x.begin(0, null);
    expect(timers).toBe(1);
    x.end();
    expect(timers).toBe(0);
  });
});

describe('0.7.2: the words of it', () => {
  it('what it does, that the app leaves it alone, and what to do', () => {
    expect(stillDoesText({ does: 'charge', w: 2014 }, '13:20', 'nl')).toBe(
      'Let op: de accu doet niet wat de app vroeg. Om 13:20 stopte de app en vroeg hij de accu om zelf het huis te helpen (NOM), maar hij laadt nog met 2.010 W, ook uit het net. De app laat de accu nu met rust. Kies op zijn tegel in Homey nog eens Zelfconsumptie (zo nodig eerst even iets anders), of zet hem goed in de app van de fabrikant.'
    );
    expect(stillDoesText({ does: 'supply', w: 800 }, '13:20', 'en')).toContain(
      'but it is still supplying 800 W, and part of that goes to the grid. The app leaves the battery alone now.'
    );
    expect(stillDoesText({ does: 'order' }, '13:20', 'nl')).toContain(
      'maar er staat nog een andere opdracht in de accu, en hij helpt het huis niet.'
    );
    for (const lang of ['nl', 'en'] as const) {
      setTone('fun');
      expect(stillDoesText({ does: 'order' }, '13:20', lang)).toMatch(/ ⚠️$/);
    }
  });
});
