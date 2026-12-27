import { describe, expect, it } from 'vitest';
import { nl, openSettings, today, type FakeEl } from './page-runner';

/**
 * 0.6.9: while the prices of a day are not there yet the plan counts with a
 * guess. The page says so in one line, draws those bars lighter with a word
 * of their own, and calls the amounts an estimate.
 */

const Q = 900_000;
const at = (h: number, m = 0, day = 18): number =>
  new Date(2026, 11, day, h, m).getTime();
const NOW = at(16, 4);
const plain = (s: string): string =>
  s
    .split(String.fromCharCode(160))
    .join(' ')
    .split(String.fromCharCode(8288))
    .join('');
const q = (n = 96): number[] =>
  Array.from({ length: n }, (_, i) => 0.2 + i / 500);

/** Friday 16:00 to Saturday 24:00; `guess`: Saturday is guessed. */
function status(guess: boolean, x: Record<string, unknown> = {}) {
  const rows = [];
  for (let t = at(16); t < at(0, 0, 20); t += Q) {
    rows.push({
      t,
      a: 'SELF',
      soc: 50,
      p: 0.3,
      ...(guess && t >= at(0, 0, 19) ? { g: 1 } : {}),
    });
  }
  const day = (d: number) => ({
    date: `2026-12-${d}`,
    start: at(0, 0, d),
    q: q(),
    avg: 0.3,
    min: 0.2,
    max: 0.4,
  });
  return {
    lastRunAt: NOW - 60_000,
    lastError: null,
    last: {
      a0: 'SELF',
      soc0: 50,
      soc: 50,
      res: 0,
      min: 10,
      net: 2.5,
      refNet: 2.9,
      blocks: '18-12 16:00-00:00 SELF 50% · 19-12 00:00-00:00 SELF 50%',
    },
    plan: { rows },
    prices: { intervalMin: 15, days: guess ? [day(18)] : [day(18), day(19)] },
    guess: guess
      ? {
          date: '2026-12-19',
          start: at(0, 0, 19),
          q: q(),
          days: 26,
          last: '2026-12-18',
          from: at(0, 0, 19),
        }
      : null,
    ...x,
  };
}
const LINE =
  'De prijzen van morgen zijn er nog niet. De app rekent met een schatting uit de afgelopen 26 dagen.';
const line = (box: FakeEl): string[] =>
  box
    .all()
    .filter(e => e.className.includes('guess-line'))
    .map(e => plain(e.textContent));

describe('the page with guessed prices', () => {
  it('says it on tab Vandaag, once, with the amounts as an estimate', () => {
    const s = openSettings({ nowMs: NOW });
    const draw = (guess: boolean): FakeEl => {
      s.page.renderShadow(s.homey, { status: status(guess) });
      s.page.renderOverview(s.homey, { status: status(guess) });
      return today(s);
    };
    const box = draw(true);
    expect(line(box)).toEqual([LINE]);
    expect(plain(box.textContent)).toContain('Dit bedrag is een schatting.');
    // 0.7.0: in the drawing of tomorrow too, as striped bars.
    s.byId('planDays').press('Morgen');
    expect(
      plain(s.byId('tdShape').querySelector('.td-legend')!.textContent)
    ).toContain('binnen de daggeschat');
    s.byId('planDays').press('Vandaag');
    const real = draw(false);
    expect(line(real)).toEqual([]);
    expect(plain(real.textContent)).not.toContain('schatting');
  });

  it('0.6.9: tab Prijzen and the price of now say the same after midnight', () => {
    const s = openSettings({ nowMs: at(0, 15, 19) });
    const st = { ...status(true), prices: null, routes: { price: 'geschat' } };
    s.page.renderPrices(s.homey, st, null);
    const text = plain(s.byId('prices').textContent);
    expect(text).toContain(
      'De prijzen van vandaag zijn er nog niet. De app rekent met een schatting uit de afgelopen 26 dagen.'
    );
    expect(text).not.toContain('contract');
    // In the afternoon the prices of today with the same line on top.
    s.page.renderPrices(s.homey, status(true), null);
    expect(line(s.byId('prices'))).toHaveLength(1);
    // Nothing is counted while the app is off.
    s.page.renderPrices(s.homey, { ...st, steer: { mode: 'off' } }, null);
    expect(plain(s.byId('prices').textContent)).not.toContain('schatting');
    const o = openSettings({ nowMs: at(0, 15, 19) });
    o.page.renderOverview(o.homey, {
      status: st,
      solar: { weather: { days: [{ date: '2026-12-19', code: 3 }] } },
    });
    const all = plain(o.byId('overviewMore').textContent);
    expect(all).toContain(nl('settings.guess.cell'));
    expect(all).not.toContain(nl('settings.firstuse.price_cell'));
  });

  it('has words for one day, for today, and none for an old plan', () => {
    const s = openSettings({ nowMs: NOW });
    const say = (g: Record<string, unknown>, x = {}): string | null => {
      const st = status(true, x);
      const el = s.page.guessLine(s.homey, {
        ...st,
        guess: { ...st.guess, ...g },
      }) as FakeEl | null;
      return el === null ? null : plain(el.textContent);
    };
    expect(say({ days: 1 })).toContain('uit de prijzen van vandaag.');
    expect(say({ date: '2026-12-18' })).toContain(
      'De prijzen van vandaag zijn er nog niet.'
    );
    expect(say({ date: '2026-12-18', days: 1 })).toContain(
      'uit de prijzen van gisteren.'
    );
    // A day with a hole: most of its prices are there.
    expect(say({ part: 1 })).toBe(
      'Van morgen ontbreken een paar prijzen. Voor die uren rekent de app met een schatting uit de afgelopen 26 dagen.'
    );
    // The last run made no plan: it does not count with anything now.
    expect(say({}, { lastError: 'x' })).toBeNull();
  });

  it('draws them in stripes, up to the end of the guess, and says so on a tap', () => {
    const drawn = (guess: boolean, day: string): FakeEl => {
      const s = openSettings({ nowMs: NOW });
      s.page.tdDay = day;
      const box = s.page.document.createElement('div') as FakeEl;
      s.page.tdShape(s.homey, { status: status(guess) }, box, 343);
      return box;
    };
    const striped = (box: FakeEl): boolean[] =>
      box
        .all()
        .find(e => e.getAttribute('class') === 'td-bars')!
        .querySelectorAll('rect')
        .map(e => /^url\(#tdEst\d\)$/.test(e.getAttribute('fill') ?? ''));
    // From the hour of now: 32 quarters of today, 96 of tomorrow.
    const both = drawn(true, 'both');
    expect(striped(both)).toEqual([
      ...Array<boolean>(32).fill(false),
      ...Array<boolean>(96).fill(true),
    ]);
    expect(new Set(striped(drawn(true, 'today')))).toEqual(new Set([false]));
    expect(new Set(striped(drawn(true, 'tomorrow')))).toEqual(new Set([true]));
    // A tap: the price of the day itself, and one that is a guess.
    const tap = (k: string): string => {
      for (const f of both.querySelector('svg')!.listeners.keydown!)
        f({ key: k, preventDefault() {} } as never);
      return plain(both.querySelector('.td-say')!.textContent);
    };
    expect(tap('Home')).toMatch(/Stroom kost(te)? (nu|dan|toen) € 0,328/);
    expect(tap('End')).toContain('Stroom kost dan naar schatting € 0,');
    const s = openSettings({ nowMs: NOW });
    expect(
      s.page.applFill('nu € {p}, straks € {q}', { p: '-0,0420', q: '-0,00' })
    ).toBe('nu −€ 0,0420, straks € 0,00');
  });
});
