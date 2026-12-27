import { describe, expect, it } from 'vitest';
import en from '../../locales/en.json';
import { FakeEl, nl, openSettings } from './page-runner';

/**
 * 0.7.2: "De dag van je accu": the word at the line of now ("nu 13:07: 92 %,
 * laadt met zon") ran out of the drawing on a sunny afternoon, over the word
 * "vol" beside it. It stands right of the line, else left of it, else it says
 * less; and what else stands on that row gives way. Here every quarter of a
 * day, everything the battery can do, both languages, on a small and a large
 * phone and in a wide window. With the letters of a real browser:
 * tools\pagina-app\nu-woord.cjs.
 */

const Q = 900_000;
/** Thursday 24-12-2026, at a local time. */
const at = (quarter: number): number =>
  new Date(2026, 11, 24, 0, 7).getTime() + quarter * Q;
/** As wide as the page draws it on 320, 375, 430 and 1300 px (tdWidth). */
const WIDE = [300, 343, 398, 486];
/** Letters of 13 px as Roboto has them, on average; a hair wider when bold. */
const wide = (word: string, size: number, bold: boolean): number =>
  word.length * size * (bold ? 0.53 : 0.5);

interface Live {
  at: number;
  soc: number;
  does: string | null;
  away?: boolean;
}
const STATES: Record<string, Partial<Live>> = {
  laadt: { does: 'in', soc: 44 },
  'laadt met zon': { does: 'sun', soc: 92 },
  levert: { does: 'out', soc: 63 },
  bewaart: { does: 'res', soc: 30 },
  wacht: { does: 'keep', soc: 55 },
  vol: { does: 'full', soc: 100 },
  leeg: { does: 'empty', soc: 10 },
  verkoopt: { does: 'sell', soc: 80 },
  'geeft zon door': { does: null, soc: 71 },
  'geen contact': { away: true, soc: 52 },
};

/** What the page gives settings/today.js for its drawing, once. */
function tools(lang: 'nl' | 'en') {
  const s = openSettings({ nested: true, nowMs: at(0) });
  const homey =
    lang === 'nl'
      ? s.homey
      : {
          __: (key: string): string =>
            key
              .split('.')
              .reduce<unknown>(
                (o, k) => (o as Record<string, unknown>)[k],
                en
              ) as string,
        };
  const page = s.page as unknown as {
    tdTools: (homey: unknown, st: object, now: number) => object;
    HbmToday: { create: (p: object) => { node: FakeEl } };
  };
  const rows = Array.from({ length: 192 }, (_, i) => ({
    t: at(0) - 420_000 + i * Q,
    // Empty in the morning, full in the afternoon: with a number at the top.
    a: i % 96 < 40 ? 'SELF' : i % 96 < 60 ? 'G2400' : 'SELF',
    soc: i % 96 < 40 ? 20 : i % 96 < 60 ? 20 + (i % 96) - 40 : 40,
    p: 0.2 + (i % 96) / 500,
    rw: 0,
    dw: 0,
  }));
  const q = (k: number): object => ({
    date: `2026-12-${24 + k}`,
    avg: 0.3,
    start: rows[k * 96]!.t,
    q: rows.slice(0, 96).map(x => x.p),
  });
  const r = (now: number): object => ({
    mode: 'live',
    status: {
      last: { soc: 63, min: 10, max: 100, res: 30 },
      plan: { rows: rows.filter(x => x.t > now - Q) },
      prices: { intervalMin: 15, days: [q(0), q(1)] },
    },
    today: rows
      .filter(x => x.t + Q <= now && x.t < rows[96]!.t)
      .map(x => ({ t: x.t, soc: x.soc, w: -300, p: x.p })),
  });
  return (now: number, w: number, live: Partial<Live>, day = 'today') =>
    page.HbmToday.create({
      ...page.tdTools(homey, { prices: null }, now),
      wide,
      r: r(now),
      now,
      w,
      day,
      iso: (ms: number) => {
        const d = new Date(ms);
        const two = (n: number): string => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
      },
      kind: (row: { a: string }) => (row.a === 'SELF' ? 'self' : 'charge'),
      use: () => null,
      keep: { at: null },
      fold: () => new FakeEl('details'),
      sample: true,
      steers: true,
      live: { at: now, ...live },
      none: '-',
    }).node;
}

interface Word {
  text: string;
  x0: number;
  x1: number;
  y: number;
}
/** Every word of the drawing with its room, and the drawing itself. */
function read(node: FakeEl): { words: Word[]; x0: number; x1: number } {
  const svg = node.querySelector('svg')!;
  const all = svg.all();
  const words = all
    .filter(x => x.tag === 'text' && x.textContent !== '')
    .map(x => {
      const long = wide(x.textContent, 13, / td-b/.test(x.attrs.class ?? ''));
      const at = Number(x.attrs.x);
      const how = x.attrs['text-anchor'];
      const x0 =
        how === 'end' ? at - long : how === 'middle' ? at - long / 2 : at;
      return { text: x.textContent, x0, x1: x0 + long, y: Number(x.attrs.y) };
    });
  // From edge to edge: the longest of its lines.
  const line = all
    .filter(x => x.tag === 'line' && x.attrs.y1 === x.attrs.y2)
    .sort(
      (a, b) =>
        Number(b.attrs.x2) -
        Number(b.attrs.x1) -
        Number(a.attrs.x2) +
        Number(a.attrs.x1)
    )[0]!;
  return { words, x0: Number(line.attrs.x1), x1: Number(line.attrs.x2) };
}

describe('the word at the line of now stays in the drawing', () => {
  for (const lang of ['nl', 'en'] as const)
    it(`every quarter, every state, 320 to 1300 px (${lang})`, () => {
      const draw = tools(lang);
      const wrong: string[] = [];
      const said = new Set<string>();
      for (const w of WIDE)
        for (const [name, live] of Object.entries(STATES))
          for (let i = 0; i < 96; i++) {
            const { words, x0, x1 } = read(draw(at(i), w, live));
            const now = words.filter(x => /^(nu|now) /.test(x.text));
            const where = `${w} px, ${name}, quarter ${i}`;
            if (now.length !== 1) {
              wrong.push(`${where}: ${now.length} times now`);
              continue;
            }
            const me = now[0]!;
            said.add(me.text.replace(/^\S+ [\d:]+/, '').replace(/\d+/, '#'));
            if (me.x0 < x0 - 0.5 || me.x1 > x1 + 0.5)
              wrong.push(`${where}: "${me.text}" outside`);
            for (const o of words)
              if (
                o !== me &&
                Math.abs(o.y - me.y) < 12 &&
                o.x0 < me.x1 &&
                o.x1 > me.x0
              )
                wrong.push(`${where}: "${me.text}" over "${o.text}"`);
          }
      expect(wrong.slice(0, 5)).toEqual([]);
      // Not by leaving it out: the long word is there where it fits.
      const long = lang === 'nl' ? 'laadt met zon' : en.settings.day.then_sun;
      expect([...said].filter(x => x.endsWith(long))).toHaveLength(1);
      expect(said.size).toBeGreaterThan(8);
    });

  it('first right of the line, then left of it, then shorter', () => {
    const draw = tools('nl');
    const word = (i: number, name: string): [string, string] => {
      const all = draw(at(i), 398, STATES[name]!).querySelector('svg')!.all();
      const x = all.find(y => y.tag === 'text' && /^nu /.test(y.textContent))!;
      return [
        x.attrs['text-anchor']!,
        x.textContent.replace(/\u00a0/g, ' ').replace(/^nu [\d:]+: /, ''),
      ];
    };
    expect(word(20, 'laadt met zon')).toEqual(['start', '92 %, laadt met zon']);
    // Both sides too small around one o'clock: fewer words.
    expect(word(52, 'laadt met zon')).toEqual(['end', '92 %, laadt']);
    expect(word(80, 'laadt met zon')).toEqual(['end', '92 %, laadt met zon']);
    // What stands on the same row gives way to it, and is there with room.
    const row = (i: number, w: number): string[] =>
      read(draw(at(i), w, STATES['laadt met zon']!)).words.map(x => x.text);
    const was = nl('settings.day.row_was');
    const plan = nl('settings.day.row_plan');
    expect(row(90, 343)).toContain(was);
    expect(row(4, 343)).not.toContain(was);
    expect(row(20, 486)).toContain(plan);
    expect(row(24, 343)).not.toContain(plan);
  });
});
