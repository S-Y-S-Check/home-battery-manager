import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  planSummary,
  planSummaryText,
  type PlanSummaryInput,
} from './messages';
import { MANY_BLOCKS, minutesOf, shortDays, type Stretch } from './plan-short';
import { setTone, type TextLang } from './text-lang';

/** Owner, 31-12-2026: his message of 20:01 had 23 blocks. */

const REAL = [
  '31-12 20:00-20:45 SELF 10%',
  '31-12 20:45-23:30 HOLD 10%',
  '31-12 23:30-00:00 SELF 10%',
  '01-01 00:00-04:45 SELF 10%',
  '01-01 04:45-05:00 G2400 18%',
  '01-01 05:00-05:45 HOLD 18%',
  '01-01 05:45-06:15 G2400 33%',
  '01-01 06:15-08:45 HOLD 33%',
  '01-01 08:45-09:00 G1800 38%',
  '01-01 09:00-09:15 HOLD 38%',
  '01-01 09:15-09:30 G2400 45%',
  '01-01 09:30-09:45 G600 47%',
  '01-01 09:45-10:00 G2400 55%',
  '01-01 10:00-10:30 HOLD 55%',
  '01-01 10:30-11:30 G2400 86%',
  '01-01 11:30-13:00 HOLD 88%',
  '01-01 13:00-13:45 G1800 99%',
  '01-01 13:45-14:30 HOLD 99%',
  '01-01 14:30-20:30 SELF 22%',
  '01-01 20:30-21:00 HOLD 22%',
  '01-01 21:00-21:15 SELF 20%',
  '01-01 21:15-22:00 HOLD 20%',
  '01-01 22:00-00:00 SELF 10%',
];
const SUN = { expectedKwh: 1.24, measuredKwh: 1.55 };
const GREY =
  'Morgen wordt het grijs, met maar 0,8 kWh zon. Daarom laadt de accu vannacht (05:45–06:15) uit het net, voor gemiddeld € 0,18 per kWh. ☁️';
const input = (over: Partial<PlanSummaryInput> = {}): PlanSummaryInput => ({
  hm: '20:01',
  today: '31-12',
  soc: 17,
  res: 0,
  min: 10,
  blocks: REAL.join(' · '),
  previousBlocks: '31-12 13:00-20:15 SELF 20% · 31-12 20:15-23:00 HOLD 20%',
  previousWhen: '13:01',
  withTomorrow: true,
  mode: 'live',
  weather: GREY,
  sun: SUN,
  sunDays: { today: SUN, tomorrowKwh: 0.8 },
  why: 'Waarom levert de accu niets? Hij is leeg.',
  ...over,
});
const day = (...blocks: string[]): string =>
  blocks.map(b => `31-12 ${b}`).join(' · ');
const stretches = (over: Partial<PlanSummaryInput>): Stretch[] =>
  shortDays(input(over))!.today!.stretches;

afterEach(() => void setTone('plain'));

describe('the plan message of 31-12-2026', () => {
  it('plain: in stretches, with where all the times are', () => {
    expect(planSummaryText(input())).toBe(
      '20:01 – De accu is 17 % vol. Vandaag helpt hij tot 20:45 het huis (NOM), tot 10 %. Daarna levert hij niets meer. ' +
        'Morgen laadt hij tussen 04:45 en 13:45 in 6 keer uit het net (samen 3,5 uur), tot 99 %. Van 14:30 tot 24:00 helpt hij het huis, met 2 pauzes, tot 10 %. ' +
        `Het plan is aangepast sinds het bericht van 13:01. ${GREY} ` +
        'De zon gaf vandaag 1,6 kWh: 125 % van de verwachte 1,2 kWh. Alle tijden: in de app bij Vandaag, De dag van je accu.'
    );
  });

  it('short: only what it does, until when and the sun', () => {
    setTone('short');
    expect(planSummaryText(input())).toBe(
      '20:01 – Accu 17 %. Vandaag: helpt het huis tot 20:45, daarna leeg (10 %). ' +
        'Morgen: laadt 6 keer tussen 04:45 en 13:45, tot 99 %. Helpt het huis van 14:30 tot 24:00, tot 10 %. ' +
        'Zon: vandaag 1,6 kWh, morgen 0,8 kWh. Alle tijden: app, Vandaag.'
    );
    expect(planSummaryText(input({ lang: 'en' }))).toBe(
      '20:01 – Battery 17 %. Today: helps the house until 20:45, then empty (10 %). ' +
        'Tomorrow: charges 6 times between 04:45 and 13:45, up to 99 %. Helps the house from 14:30 to 24:00, ending at 10 %. ' +
        'Sun: 1.6 kWh today, 0.8 kWh tomorrow. All times: app, Today.'
    );
  });

  it('English and playful: the same facts, one emoji', () => {
    const en = planSummaryText(input({ lang: 'en', weather: null }));
    expect(en).toContain(
      'Today it helps the house until 20:45, keeping the meter near zero, and ends at 10 %. After that it supplies nothing more. ' +
        'Tomorrow it charges from the grid 6 times between 04:45 and 13:45 (3.5 hours in all), up to 99 %. From 14:30 to 24:00 it helps the house, with 2 pauses, and ends at 10 %.'
    );
    expect(en).toMatch(
      / All times: in the app under Today, Your battery’s day\.$/
    );
    setTone('fun');
    const fun = planSummaryText(input());
    for (const fact of ['20:45', '04:45 en 13:45', '6 keer', '99 %', '14:30'])
      expect(fun).toContain(fact);
    expect(fun.match(/\p{Extended_Pictographic}/gu)).toHaveLength(1);
  });
});

describe('when the plan is summed up', () => {
  const quiet = (n: number): string => REAL.slice(0, n).join(' · ');

  it('from nine blocks on; the short tone always', () => {
    const at = (n: number): string =>
      planSummaryText(input({ blocks: quiet(n) }));
    expect(at(MANY_BLOCKS)).toContain('Vandaag: 20:00–20:45 helpt de accu');
    expect(at(MANY_BLOCKS)).toContain('Waarom levert de accu niets?');
    expect(at(MANY_BLOCKS)).toContain('(Live).');
    expect(at(MANY_BLOCKS + 1)).toContain('Vandaag helpt hij tot 20:45');
    expect(at(MANY_BLOCKS + 1)).not.toContain('(Live)');
    setTone('short');
    expect(at(2)).toContain('Vandaag: helpt het huis tot 20:45, daarna leeg');
  });

  it('only the blocks the message is about count', () => {
    const t = planSummaryText(input({ withTomorrow: false }));
    expect(t).toContain('Vandaag: 20:00–20:45 helpt de accu het huis (NOM)');
    expect(t).not.toContain('Morgen laadt');
  });

  it('in shadow or off it still says so', () => {
    for (const tone of ['plain', 'short']) {
      setTone(tone);
      expect(planSummaryText(input({ mode: 'shadow' }))).toContain('(Schaduw)');
      expect(planSummaryText(input({ mode: 'off' }))).toContain('staat uit');
    }
  });

  it('what cannot be summed up is told in full, in every tone', () => {
    const odd = [
      REAL.join(' · ').replace('G600', 'ZZ9'),
      `${REAL.join(' · ')} · 02-01 00:00-01:00 HOLD 10%`,
      // The clock goes back: an hour that comes twice.
      REAL.join(' · ').replace('09:15-09:30', '02:30-02:15'),
    ];
    for (const blocks of odd) {
      expect(shortDays(input({ blocks }))).toBeNull();
      for (const tone of ['plain', 'short']) {
        setTone(tone);
        const t = planSummaryText(input({ blocks }));
        expect(t).toContain('20:45–23:30 bewaart hij zijn lading');
        expect(t).toContain('(Live).');
      }
    }
  });

  it('says whether the sentence about the weather was in it', () => {
    expect(planSummary(input()).weatherSaid).toBe(true);
    expect(planSummary(input({ weather: null })).weatherSaid).toBe(false);
    setTone('short');
    expect(planSummary(input()).weatherSaid).toBe(false);
  });
});

describe('the stretches', () => {
  it('a long pause ends one: no "helps the house" over hours of nothing', () => {
    const at = (hold: string, again: string): number =>
      stretches({
        soc: 90,
        blocks: day(
          '08:00-10:00 SELF 80%',
          `10:00-${hold} HOLD 80%`,
          `${again} SELF 60%`
        ),
      }).length;
    expect(at('12:00', '12:00-20:00')).toBe(1);
    expect(at('12:15', '12:15-20:00')).toBe(2);
  });

  it('charging counts its times and its minutes; another power is no new time', () => {
    const [s, ...rest] = stretches({
      blocks: day(
        '01:00-02:00 G2400 40% c1100x4',
        '02:00-02:30 G600 45%',
        '02:30-03:00 HOLD 45%',
        '03:00-04:00 G2400 80%',
        '04:00-05:00 G2400 100% f'
      ),
    });
    expect(rest).toEqual([]);
    expect(s).toEqual({
      does: 'charge',
      from: 60,
      to: 240,
      times: 2,
      minutes: 150,
      w: null,
      soc: 80,
    });
  });

  it('the sun is told, unless it shines between two times of charging', () => {
    const noon = day('09:00-10:00 G600 30%', '10:00-13:00 HOLD 60%');
    expect(stretches({ blocks: noon }).map(s => s.does)).toEqual([
      'charge',
      'sun',
    ]);
    expect(
      stretches({ blocks: `${noon} · 31-12 13:00-14:00 G600 70%` })
    ).toMatchObject([{ does: 'charge', times: 2, soc: 70 }]);
  });

  it('holding from midnight is not charging on the sun at midnight', () => {
    const blocks =
      '01-01 00:00-10:00 HOLD 55% · 01-01 10:00-13:00 SELF 87% · 01-01 13:00-00:00 HOLD 87%';
    const at = (tone: string, lang: TextLang): string => {
      setTone(tone);
      return planSummaryText(input({ blocks, soc: 49, lang }));
    };
    expect(at('short', 'nl')).toContain(
      'Morgen: bewaart zijn lading van 00:00 tot 10:00, met zon tot 55 %. Helpt het huis van 10:00 tot 13:00, daarna bewaren (87 %).'
    );
    expect(at('short', 'en')).toContain(
      'Tomorrow: holds its charge from 00:00 to 10:00, up to 55 % with sun.'
    );
    // Busy enough to be summed up in the other tones too.
    const busy = `${blocks.replace('13:00-00:00', '13:00-14:00')} · ${Array.from(
      { length: 10 },
      (_, k) =>
        `01-01 ${14 + k}:00-${k === 9 ? '00' : 15 + k}:00 ${k % 2 ? 'HOLD' : 'SELF'} 80%`
    ).join(' · ')}`;
    setTone('fun');
    expect(planSummaryText(input({ blocks: busy, soc: 49 }))).toContain(
      'Morgen houdt hij van 00:00 tot 10:00 z’n energie op zak; de zon laadt hem bij tot 55 %.'
    );
  });

  it('a day of nothing, and nothing left of today', () => {
    setTone('short');
    const at = (blocks: string, over: Partial<PlanSummaryInput> = {}): string =>
      planSummaryText(input({ blocks, sunDays: undefined, ...over }));
    expect(at('01-01 00:00-00:00 HOLD 13%', { soc: 13 })).toBe(
      '20:01 – Accu 13 %. Vandaag: niets meer gepland. Morgen: bewaart zijn lading (13 %).'
    );
    expect(at(day('20:00-00:00 SELF 10%'), { soc: 10, res: 20 })).toBe(
      '20:01 – Accu 10 % (noodstroom 20 %). Vandaag: leeg (10 %).'
    );
    expect(at('01-01 00:00-05:00 G600 60%', { soc: null, guessed: true })).toBe(
      '20:01 – Stand van de accu onbekend. Vandaag: niets meer gepland. Morgen: laadt van 00:00 tot 05:00, tot 60 %. De prijzen van morgen zijn nog een schatting.'
    );
  });

  it('the night the clock may change: no length that could be wrong', () => {
    const at = (date: string): string =>
      planSummaryText(
        input({
          today: date,
          blocks: REAL.slice(4)
            .join(' · ')
            .replaceAll('01-01', date)
            .replace('04:45-05:00', '01:45-02:00'),
        })
      );
    expect(at('28-03')).not.toContain('(samen ');
    expect(at('21-03')).toContain('(samen ');
  });
});

describe('three hundred busy plans at random', () => {
  let a = 192;
  const r = (n: number): number => {
    a = (a * 1103515245 + 12345) % 2147483648;
    return Math.floor((a / 2147483648) * n);
  };
  const hm = (q: number): string =>
    `${String(Math.floor(q / 4) % 24).padStart(2, '0')}:${String((q % 4) * 15).padStart(2, '0')}`;
  const plan = (): string => {
    const out: string[] = [];
    let soc = 50;
    for (const [date, start] of [
      ['31-12', 80],
      ['01-01', 0],
    ] as const) {
      for (let q: number = start; q < 96;) {
        const to = Math.min(96, q + 1 + r(date === '31-12' ? 6 : 14));
        const act = ['SELF', 'HOLD', 'G2400', 'G600', 'D800'][r(5)]!;
        const by = r(30);
        soc = Math.max(
          10,
          Math.min(
            100,
            soc + (act.startsWith('G') ? by : act === 'HOLD' ? r(8) : -by)
          )
        );
        out.push(`${date} ${hm(q)}-${hm(to)} ${act} ${soc}%`);
        q = to;
      }
    }
    return out.join(' · ');
  };
  const plans = Array.from({ length: 300 }, plan).filter(
    p => p.split(' · ').length > MANY_BLOCKS
  );

  it('whole sentences, and shorter than block by block', () => {
    expect(plans.length).toBeGreaterThan(150);
    for (const blocks of plans) {
      for (const lang of ['nl', 'en'] as TextLang[]) {
        const all = blocks.split(' · ').length;
        const texts = ['plain', 'fun', 'short'].map(tone => {
          setTone(tone);
          return planSummaryText(input({ blocks, soc: 50, lang }));
        });
        for (const t of texts) {
          expect(t).not.toMatch(/[{}]|undefined|null|NaN| {2}|\.\.|,,| [,.]/);
          expect(t).toMatch(/^20:01 – \p{Lu}/u);
        }
        // One block is about 60 characters.
        expect(texts[0]!.length, blocks).toBeLessThan(420 + all * 60);
        expect(texts[2]!.length, blocks).toBeLessThan(texts[0]!.length);
      }
    }
  });

  it('every charge is in a stretch, with its minutes, and none too many', () => {
    for (const blocks of plans) {
      const d = shortDays(input({ blocks, soc: 50 }))!;
      for (const [date, x] of [
        ['31-12', d.today],
        ['01-01', d.tomorrow],
      ] as const) {
        const own = blocks
          .split(' · ')
          .filter(b => b.startsWith(date))
          .map(b => b.split(' '))
          .map(([, span, act]) => {
            const [from, to] = span!.split('-').map(minutesOf);
            return { act: act!, from: from!, to: to! || 1440 };
          });
        for (const [does, is] of [
          ['charge', /^G/],
          ['supply', /^D/],
        ] as const) {
          const real = own.filter(b => is.test(b.act));
          const said = x!.stretches.filter(s => s.does === does);
          const sum = (l: readonly number[]): number =>
            l.reduce((t, v) => t + v, 0);
          expect(sum(said.map(s => s.minutes))).toBe(
            sum(real.map(b => b.to - b.from))
          );
          for (const b of real)
            expect(said.some(s => s.from <= b.from && b.to <= s.to)).toBe(true);
          for (const s of said) {
            expect(real.some(b => b.from === s.from)).toBe(true);
            expect(real.some(b => b.to === s.to)).toBe(true);
          }
        }
        // In the order of the day, and never over each other.
        x!.stretches.forEach((s, k, l) => {
          expect(s.from).toBeLessThan(s.to);
          if (k > 0) expect(s.from).toBeGreaterThanOrEqual(l[k - 1]!.to);
        });
      }
    }
  });
});

it('the page says the same: where the times are, and from how many blocks', () => {
  for (const lang of ['nl', 'en'] as const) {
    const t = (
      JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
        settings: {
          tab_overview: string;
          day: { title: string };
          notify: { kind_plan_note: string };
        };
      }
    ).settings;
    const text = planSummaryText(input({ lang }));
    expect(text).toContain(`${t.tab_overview}, ${t.day.title}.`);
    expect(t.notify.kind_plan_note).toContain(` ${MANY_BLOCKS} `);
  }
});
