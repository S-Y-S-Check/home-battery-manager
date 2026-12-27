import { describe, expect, it } from 'vitest';
import { openSettings } from './page-runner';

/**
 * 0.7.2: the sentence of the plan on random days, held against the plan
 * itself: every time it names must be there in the charge (%) of the
 * quarters. Before, it named the first quarter with a cloud as the moment it
 * supplies the house, and an empty battery had "daarna laadt hij uit het net
 * tot 06:45" without saying from when.
 */

const Q = 900_000;
const read = (x: string): string => x.replace(/[\u00a0\u2060]/g, ' ');
interface Row {
  t: number;
  a: string;
  soc: number;
  rw: number;
  dw: number;
  f?: 1;
}
interface Day {
  now: number;
  soc: number;
  rows: Row[];
  blocks: string;
}

/** A small generator with a seed, so a day that fails comes back. */
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const START = new Date(2026, 6, 14).getTime(); // a Tuesday in July
const two = (n: number): string => String(n).padStart(2, '0');
const hm = (ms: number): string => {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};
const dm = (ms: number): string => {
  const d = new Date(ms);
  return `${two(d.getDate())}-${two(d.getMonth() + 1)}`;
};

/** From a random quarter of today to the end of tomorrow. */
function day(seed: number): Day {
  const r = random(seed);
  const cap = 2400 * (1 + Math.floor(r() * 4)); // Wh
  const sunny = r() * 2500; // W at its most
  // The forecast is one per hour, as the app has it.
  const dull = r();
  const clouds = Array.from({ length: 24 }, () => (r() < dull ? r() : 1));
  const use = Array.from({ length: 24 }, (_, h) =>
    Math.round(100 + r() * (h === 12 || (h > 16 && h < 21) ? 2200 : 500))
  );
  const from = Math.floor(r() * 90);
  const soc0 = r() < 0.25 ? 10 : Math.round(10 + r() * 90);
  let soc = soc0;
  const rows: Row[] = [];
  const acts = ['SELF', 'SELF', 'SELF', 'HOLD', 'G2000', 'D600'];
  let act = 'SELF';
  let left = 0;
  for (let i = from; i < 192; i++) {
    if (left <= 0) {
      act = acts[Math.floor(r() * acts.length)]!;
      left =
        act === 'SELF' ? 8 + Math.floor(r() * 70) : 2 + Math.floor(r() * 24);
    }
    left--;
    const h = (i % 96) / 4;
    const sun = Math.max(0, Math.sin(((h - 6) / 14) * Math.PI)) * sunny;
    const rw = Math.round(sun * clouds[Math.floor(h)]!);
    const dw = Math.round(rw * 0.3);
    const wh = (w: number): number => ((w / 4) * 100) / cap;
    let to = soc;
    if (act === 'SELF')
      to += wh(Math.max(-800, Math.min(2400, rw + dw - use[Math.floor(h)]!)));
    else if (act === 'HOLD') to += wh(dw);
    else if (act === 'G2000') to += wh(2000);
    else to -= wh(600);
    const full = act === 'G2000' && soc >= 99.5;
    soc = Math.max(10, Math.min(100, to));
    rows.push({
      t: START + i * Q,
      a: act,
      soc: Math.round(soc * 100) / 100,
      rw,
      dw,
      ...(full ? { f: 1 as const } : {}),
    });
  }
  // The blocks of the app: one per action, cut at midnight.
  const blocks: string[] = [];
  let first = 0;
  rows.forEach((x, i) => {
    const y = rows[i + 1];
    if (y && y.a === x.a && y.f === x.f && hm(y.t) !== '00:00') return;
    blocks.push(
      `${dm(rows[first]!.t)} ${hm(rows[first]!.t)}-${hm(x.t + Q)} ${x.a} ` +
        `${Math.round(x.soc)}%${x.f ? ' f' : ''}`
    );
    first = i + 1;
  });
  return {
    now: START + from * Q + 300_000,
    soc: soc0,
    rows,
    blocks: blocks.join(' · '),
  };
}

/** What is wrong with a sentence about that day; [] when nothing is. */
function wrong(d: Day, said: string): string[] {
  const out: string[] = [];
  const midnight = START + 96 * Q;
  /** "morgen 07:15" in ms; from: a time without a day is after that one. */
  const ms = (x: string, from = d.now - Q): number => {
    const m = /(morgen )?(\d\d):(\d\d)/.exec(x)!;
    let t = START + (Number(m[2]) * 60 + Number(m[3])) * 60_000;
    if (m[1] || (t < from && from >= midnight - Q)) t += 96 * Q;
    return t;
  };
  /** The charge at a moment: at the end of the quarter before it. */
  const charge = (t: number): number =>
    d.rows.reduce((s, x) => (x.t < t ? x.soc : s), d.soc);
  const inside = (a: number, z: number): Row[] =>
    d.rows.filter(x => x.t + Q > a && x.t < z);
  /** The most it gets fuller again within a stretch. */
  const back = (a: number, z: number): number => {
    let low = charge(a);
    let most = 0;
    for (const x of inside(a, z)) {
      low = Math.min(low, x.soc);
      most = Math.max(most, x.soc - low);
    }
    return most;
  };
  const need = (ok: boolean, what: string): void => {
    if (!ok) out.push(what);
  };
  const gives = (a: number, z: number, what: string): void => {
    need(charge(a) >= charge(z) - 3, `${what}: it gets fuller`);
    need(back(a, z) < 6, `${what}: the sun fills it on the way`);
  };
  const T = '((?:morgen )?\\d\\d:\\d\\d)';
  const m = (re: string): RegExpExecArray | null => new RegExp(re).exec(said);

  const full = m(`is rond ${T} vol`);
  if (full) need(charge(ms(full[1]!) + Q) >= 98.5, 'not full then');
  const from = m(`levert van ${T} tot (± )?${T}`);
  if (from) {
    const a = ms(from[1]!);
    const z = ms(from[3]!, a);
    gives(a, z, 'levert van … tot');
    need(charge(a) >= charge(a - 2 * Q) - 1.5 * 25, 'it gave before that');
  }
  const until = m(`levert aan het huis tot (± )?${T}`);
  if (until && !from) {
    const z = ms(until[2]!);
    if (/^De accu levert aan het huis tot/.test(said))
      gives(d.now, z, 'levert aan het huis tot');
  }
  if (/dan is hij leeg/.test(said)) {
    const t = m(`tot ± ${T}; dan is hij leeg`)!;
    const a = from ? ms(from[1]!) : d.now - Q;
    need(charge(ms(t[1]!, a)) <= 11, 'not empty then');
  }
  const sun = m(`daarna laadt hij met eigen zon tot ${T}`);
  if (sun) {
    const at = m(`tot ${T}; daarna laadt hij met eigen zon`);
    const a = at ? ms(at[1]!) : d.now;
    const z = ms(sun[1]!, a);
    need(charge(z) - charge(a) >= 1, 'the sun does not fill it');
  }
  const again = m(`vanaf ${T} laadt hij met eigen zon`);
  if (again) {
    const a = ms(again[1]!);
    need(charge(a) <= 14, 'it is not empty when the sun begins');
    need(
      inside(a, a + 40 * Q).some(x => x.soc >= charge(a) + 3),
      'the sun does not begin'
    );
  }
  const grid = m(`van ${T} tot ${T} laadt hij uit het net`);
  if (grid) {
    const a = ms(grid[1]!);
    const z = ms(grid[2]!, a);
    need(
      inside(a, z).every(x => /^G/.test(x.a)),
      'the grid does not charge it all the time'
    );
    need(charge(a) <= 14, 'it is not empty when the grid begins');
  }
  if (/^De accu is leeg/.test(said)) {
    need(d.soc <= 11, 'not empty now');
    if (!again && !grid)
      need(
        d.rows.every(x => x.soc <= 16),
        'it is charged again, and that is not said'
      );
  }
  return out;
}

describe('the sentence of the plan', () => {
  it('on 1,500 random days every time in it is that of the plan', () => {
    const s = openSettings();
    const seen = new Map<string, number>();
    const bad: string[] = [];
    for (let i = 1; i <= Number(process.env.DAYS ?? 1500); i++) {
      const d = day(i);
      const said = read(
        s.page.dsSentence(
          s.homey,
          {
            last: { min: 10, max: 100, res: 0, soc: d.soc, blocks: d.blocks },
            plan: { rows: d.rows },
          },
          d.now
        ) ?? ''
      );
      expect(said, `day ${i}`).toMatch(/^De accu .*\.$|^Het plan vraagt .*\.$/);
      expect(said, `day ${i}`).not.toMatch(/[{}]|undefined|null|NaN/);
      const shape = said
        .replace(/(?:morgen )?\d\d:\d\d/g, '#')
        .replace(/\d+/g, '0');
      seen.set(shape, (seen.get(shape) ?? 0) + 1);
      for (const w of wrong(d, said)) bad.push(`day ${i}: ${w}: ${said}`);
    }
    if (process.env.SHOW)
      console.log(
        [...seen]
          .sort((a, b) => b[1] - a[1])
          .map(x => `${x[1]} ${x[0]}`)
          .join('\n')
      );
    expect(bad.slice(0, 12), `${bad.length} wrong`).toEqual([]);
    expect(seen.size).toBeGreaterThan(20);
  });

  it('in Eenvoudig in at most 20 words, with the same times', () => {
    const s = openSettings();
    const long: string[] = [];
    const other: string[] = [];
    const times = (x: string): string[] => x.match(/\d\d:\d\d/g) ?? [];
    for (let i = 1; i <= 1500; i++) {
      const d = day(i);
      const status = {
        last: { min: 10, max: 100, res: 0, soc: d.soc, blocks: d.blocks },
        plan: { rows: d.rows },
      };
      const full = read(s.page.dsSentence(s.homey, status, d.now) ?? '');
      const brief = read(s.page.dsSentence(s.homey, status, d.now, true) ?? '');
      expect(brief, `day ${i}`).not.toMatch(
        /[{}]|undefined|null|NaN|settings\./
      );
      const n = brief.split(' ').filter(w => /[\p{L}\p{N}]/u.test(w)).length;
      if (n > 20) long.push(`${n}: ${brief}`);
      const extra = times(brief).filter(x => !times(full).includes(x));
      if (extra.length) other.push(`${extra.join()}: ${brief} | ${full}`);
    }
    expect(long.slice(0, 6), `${long.length} too long`).toEqual([]);
    expect(other.slice(0, 6), `${other.length} other times`).toEqual([]);
  });
});
