import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXTURE_2, evalDay } from '../../test/report-rows';
import { Accumulator, periodOf, type ReportData } from './period';
import { periodName, reportText, reportTokens, REPORT_TEXT_MAX } from './text';

/** 0.6.2: a report as one short text and as the tags of its flow card. */

const root = path.join(__dirname, '../..');
interface Card {
  title: Record<string, string>;
  titleFormatted: Record<string, string>;
  hint: Record<string, string>;
  args: Array<{ name: string; values: Array<{ id: string }> }>;
  tokens: Array<{ name: string; type: string; example: unknown }>;
}
const CARD = JSON.parse(
  readFileSync(
    path.join(root, '.homeycompose/flow/triggers/report_ready.json'),
    'utf8'
  )
) as Card;

/** The real report of fixture 2, with other figures where given. */
function report(
  kind: 'week' | 'month' | 'year',
  key: string,
  tot: Partial<ReportData['tot']> = {},
  battery?: number | null
): ReportData {
  const week = periodOf('week', '2026-W50')!;
  const sum = new Accumulator(week, week.to);
  for (const d of FIXTURE_2) sum.addDay(d);
  sum.addEval(evalDay('2026-12-10', 1.8, 2.6));
  sum.addEval(evalDay('2026-12-11', 3.4, 3.3));
  const d = sum.finish({
    prev: null,
    lastYear: null,
    app: '',
    madeAt: 0,
    weekStart: 1,
    capKwh: 0,
    names: new Map(),
  })!;
  const cost =
    battery === undefined
      ? d.cost
      : battery === null
        ? null
        : { ...d.cost!, none: battery, measured: 0 };
  return { ...d, kind, key, cost, tot: { ...d.tot, ...tot } };
}
const NOV = {
  houseKwh: 312.4,
  sunKwh: 41.2,
  gridInKwh: 265.1,
  gridOutKwh: 6.3,
  netEur: 78.2,
};

describe('the text of a report', () => {
  it('Dutch and English', () => {
    const d = report('month', '2026-11', NOV, 6.4);
    expect(reportText(d, 'nl')).toBe(
      'November 2026: huis 312 kWh, zon 41 kWh, van het net 265 kWh. ' +
        'Stroomkosten € 78,20. Accu scheelde € 6,40. ' +
        'Zie Inzicht, Rapport in de app.'
    );
    expect(reportText(d, 'en')).toBe(
      'November 2026: house 312 kWh, sun 41 kWh, from the grid 265 kWh. ' +
        'Electricity € 78.20. Battery saved € 6.40. ' +
        'See Insight, Report in the app.'
    );
  });

  it('fixture 2, from the rows to the text', () => {
    expect(reportText(report('week', '2026-W50'), 'nl')).toBe(
      'Week 50 van 2026: huis 28 kWh, zon 11 kWh, van het net 25 kWh. ' +
        'Stroomkosten € 5,99. Accu scheelde € 0,70. ' +
        'Zie Inzicht, Rapport in de app.'
    );
  });

  it('a battery that cost money', () => {
    const d = report('month', '2026-11', NOV, -1.1);
    expect(reportText(d, 'nl')).toContain(' Accu kostte € 1,10 extra. ');
    expect(reportText(d, 'en')).toContain(' Battery cost € 1.10 extra. ');
    expect(reportTokens(d, 'nl').battery).toBe('−€ 1,10');
    // Less than half a cent is nothing, not "-0,00".
    const zero = report('month', '2026-11', { ...NOV, netEur: -0.004 }, -0.004);
    expect(reportText(zero, 'nl')).toContain(
      'Stroomkosten € 0,00. Accu scheelde € 0,00.'
    );
  });

  it('what is not known is left out, and “unknown” in the tags', () => {
    const d = report('year', '2026', { ...NOV, sunKwh: 0, netEur: null }, null);
    expect(reportText(d, 'nl')).toBe(
      '2026: huis 312 kWh, van het net 265 kWh. Zie Inzicht, Rapport in de app.'
    );
    expect(reportTokens(d, 'nl')).toMatchObject({
      sun_kwh: 0,
      costs: 'onbekend',
      battery: 'onbekend',
    });
    expect(reportTokens(d, 'en')).toMatchObject({
      costs: 'unknown',
      battery: 'unknown',
    });
  });

  it('costs of a part of the days or quarters say so', () => {
    const few = report('month', '2026-12', {
      ...NOV,
      days: 31,
      pricedDays: 2,
      netEur: 5,
    });
    expect(reportText(few, 'nl')).toContain(
      ' Stroomkosten € 5,00 (2 van 31 dagen). '
    );
    expect(reportText(few, 'en')).toContain(
      ' Electricity € 5.00 (2 of 31 days). '
    );
    expect(reportTokens(few, 'nl').costs).toBe('€ 5,00 (2 van 31 dagen)');
    const part = report('month', '2026-12', { ...NOV, partPricedDays: 3 });
    expect(reportTokens(part, 'nl').costs).toBe('€ 78,20 (deels bekend)');
    expect(reportTokens(part, 'en').costs).toBe('€ 78.20 (partly known)');
    for (const lang of ['nl', 'en'] as const) {
      expect(reportText(few, lang)).toMatch(
        /(Zie Inzicht, Rapport in de|See Insight, Report in the)/
      );
    }
  });

  it('0.7.7: a day by its date', () => {
    const day = { kind: 'day', key: '2026-12-10' } as const;
    expect(periodName(day, 'nl')).toBe('10 december 2026');
    expect(periodName(day, 'en')).toBe('10 December 2026');
  });

  it('the names of the periods', () => {
    const name = (kind: 'week' | 'month' | 'year', key: string) => [
      periodName({ kind, key }, 'nl'),
      periodName({ kind, key }, 'en'),
    ];
    expect(name('week', '2027-W01')).toEqual([
      'week 1 van 2027',
      'week 1 of 2027',
    ]);
    expect(name('month', '2026-03')).toEqual(['maart 2026', 'March 2026']);
    expect(name('year', '2026')).toEqual(['2026', '2026']);
  });
});

/** Known and unknown parts, ordinary and absurd, in every combination. */
function* every(): Generator<[ReportData, 'nl' | 'en']> {
  for (const [kind, key] of [
    ['week', '2026-W50'],
    ['month', '2026-09'],
    ['year', '2026'],
  ] as const) {
    for (const kwh of [0, 9999.96, 1e9]) {
      for (const netEur of [null, -9999.99, 0, 1e9]) {
        for (const battery of [null, -999.99, 999.99, 1e9]) {
          for (const lang of ['nl', 'en'] as const) {
            const tot = { houseKwh: kwh, sunKwh: kwh, gridInKwh: kwh, netEur };
            yield [report(kind, key, tot, battery), lang];
          }
        }
      }
    }
  }
}

describe('whatever the figures are', () => {
  it('the text is at most 165 characters and ends with a sentence', () => {
    for (const [d, lang] of every()) {
      const text = reportText(d, lang);
      expect(text.length).toBeLessThanOrEqual(REPORT_TEXT_MAX);
      expect(text).toMatch(/\.$/);
      expect(text).not.toMatch(/null|NaN|undefined|-0[.,]00/);
      // Figures a house can have: nothing had to go.
      if (d.tot.houseKwh < 1e6 && (d.tot.netEur ?? 0) < 1e6) {
        if ((d.cost?.none ?? 0) < 1e6) {
          expect(text).toContain(
            lang === 'nl' ? 'Inzicht, Rapport' : 'Insight, Report'
          );
        }
      }
    }
  });

  it('the tags are those of the card, always of the declared type', () => {
    const names = CARD.tokens.map(t => t.name).sort();
    for (const [d, lang] of every()) {
      const tokens: Record<string, unknown> = reportTokens(d, lang);
      expect(Object.keys(tokens).sort()).toEqual(names);
      for (const t of CARD.tokens) {
        expect(typeof tokens[t.name], t.name).toBe(t.type);
        if (t.type === 'number')
          expect(Number.isFinite(tokens[t.name])).toBe(true);
        else expect(tokens[t.name]).not.toBe('');
      }
    }
  });
});

it('0.6.3: a week from Sunday is named by its number', () => {
  expect(periodName({ kind: 'week', key: '2026-S51' }, 'nl')).toBe(
    'week 51 van 2026'
  );
  expect(periodName({ kind: 'week', key: '2027-S01' }, 'en')).toBe(
    'week 1 of 2027'
  );
});

describe('the flow card', () => {
  it('has both languages, and every kind or one', () => {
    expect(CARD.title).toEqual({
      en: 'A report is ready',
      nl: 'Een rapport is klaar',
    });
    expect(CARD.titleFormatted.nl).toBe('Een rapport is klaar: [[kind]]');
    expect(CARD.titleFormatted.en).toBe('A report is ready: [[kind]]');
    expect(CARD.hint.nl).toBeTruthy();
    expect(CARD.hint.en).toBeTruthy();
    expect(CARD.args.map(a => [a.name, a.values.map(v => v.id)])).toEqual([
      ['kind', ['any', 'week', 'month', 'year']],
    ]);
  });

  it('its example is what the app writes', () => {
    const d = report('month', '2026-11', NOV, 6.4);
    const example = Object.fromEntries(
      CARD.tokens.map(t => [t.name, t.example])
    );
    for (const lang of ['nl', 'en'] as const) {
      for (const [name, value] of Object.entries(reportTokens(d, lang))) {
        const e = example[name];
        const shown =
          typeof e === 'object' ? (e as Record<string, unknown>)[lang] : e;
        expect(shown, name).toBe(value);
      }
    }
  });
});
