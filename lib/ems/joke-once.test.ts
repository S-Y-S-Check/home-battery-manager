import { afterEach, describe, expect, it } from 'vitest';
import { jokeOnce, saidToday, type JokesSaid } from './joke-once';
import {
  planSummary,
  planSummaryText,
  type PlanSummaryInput,
} from './messages';
import { setTone } from './text-lang';

afterEach(() => void setTone('plain'));

const TODAY: JokesSaid = { date: '2026-12-24', said: [] };
const fun = (from: string, eur: string): string =>
  `Waarom bewaren? Geduld is een schone zaak: de accu bewaart zijn lading voor ${from}. Dan kost stroom ${eur}.`;
const plain = (from: string, eur: string): string =>
  `Waarom bewaren? De accu bewaart zijn lading voor ${from}. Dan kost stroom ${eur}.`;

describe('a joke once a day', () => {
  it('the second time in plain words, also with other numbers', () => {
    const a = jokeOnce(
      fun('16:30–19:45', '€ 0,45'),
      plain('16:30–19:45', '€ 0,45'),
      TODAY
    );
    expect(a.text).toContain('Geduld is een schone zaak');
    const b = jokeOnce(
      fun('morgen 07:00–08:45', '€ 0,33'),
      plain('morgen 07:00–08:45', '€ 0,33'),
      a.today
    );
    expect(b.text).toBe(plain('morgen 07:00–08:45', '€ 0,33'));
    // Another joke may still be told.
    const other = 'Op is op: hij staat op zijn minimum.';
    expect(jokeOnce(other, 'Hij staat op zijn minimum.', b.today).text).toBe(
      other
    );
  });

  it('"nu" and "dan" are the same joke', () => {
    const vat = (when: string): [string, string] => [
      `Ontladen levert ${when} te weinig op (€ 0,22); wat in ’t vat zit, verzuurt niet.`,
      `Ontladen levert ${when} te weinig op (€ 0,22).`,
    ];
    const a = jokeOnce(...vat('dan'), TODAY);
    expect(jokeOnce(...vat('nu'), a.today).text).toBe(vat('nu')[1]);
  });

  it('nothing is kept in the plain tone, nor of another day', () => {
    const p = plain('16:30–19:45', '€ 0,45');
    expect(jokeOnce(p, p, TODAY)).toEqual({ text: p, today: TODAY });
    const kept = { date: '2026-12-23', said: ['Geduld is een schone'] };
    expect(saidToday(kept, '2026-12-24')).toEqual(TODAY);
    expect(saidToday(kept, '2026-12-23')).toEqual(kept);
    for (const x of [null, undefined, { date: '2026-12-24' } as JokesSaid])
      expect(saidToday(x, '2026-12-24')).toEqual(TODAY);
  });
});

describe('the plan messages of one day', () => {
  const at = (hm: string, previousWhen: string): PlanSummaryInput => ({
    hm,
    today: '24-12',
    soc: 50,
    res: null,
    blocks: `24-12 ${hm}-00:00 SELF 20%`,
    previousBlocks: `24-12 ${hm}-00:00 HOLD 50%`,
    previousWhen,
    withTomorrow: false,
    mode: 'live',
  });

  it('Eureka at 08:00, and the same fact without it at 12:00', () => {
    setTone('fun');
    const a = planSummary({ ...at('08:00', 'gisteravond om 20:00') });
    expect(a.text).toContain(
      'Eureka! Nieuwe inzichten: het plan is bijgesteld'
    );
    const b = planSummary({ ...at('12:00', '08:00'), jokes: a.jokes });
    expect(b.text).not.toContain('Eureka');
    expect(b.text).toContain(
      'Het plan is aangepast sinds het bericht van 08:00.'
    );
    expect(b.text.match(/🔋/g)).toHaveLength(1);
    const en = planSummary({ ...at('12:00', '08:00'), lang: 'en' });
    expect(en.text).toContain('Eureka! Fresh insights');
  });

  it('missing prices: of today or of tomorrow', () => {
    const i = { ...at('08:00', '20:00'), guessed: true };
    expect(planSummaryText(i)).toContain(
      'De prijzen van morgen zijn er nog niet. Dit plan rekent met een schatting.'
    );
    const t = { ...i, guessedToday: true };
    expect(planSummaryText(t)).toContain('De prijzen van vandaag zijn er nog');
    expect(planSummaryText(t)).not.toContain('van morgen');
    setTone('fun');
    expect(planSummaryText({ ...t, lang: 'en' })).toContain(
      'Today’s prices are taking their time.'
    );
  });
});

describe('holding far under the reserve', () => {
  const block = (soc: number): string =>
    planSummaryText({
      hm: '16:00',
      today: '31-12',
      soc,
      res: 20,
      blocks: `31-12 18:00-20:00 HOLD ${soc}%`,
      previousBlocks: null,
      previousWhen: null,
      withTomorrow: false,
      mode: 'live',
    });
  it('is no reserve that is kept', () => {
    expect(block(19)).toContain('bewaart de accu zijn noodstroomreserve');
    expect(block(10)).toContain(
      'bewaart de accu zijn lading en levert niets (stand 10 %)'
    );
  });
});
