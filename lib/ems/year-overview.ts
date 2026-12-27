import { messageHead } from '../app-name';
import { localDate, localDateStart } from '../db/time';
import type { ContextRow, EventRow, Storage } from '../db/types';
import { costPeriods, countedDay, type CostDay } from './cost-periods';
import { EVAL_KEY, EVAL_SOURCE, evaluationRows } from './evaluate-day';
import { decimalText, euroText } from './amount';
import { eventMark } from './message-event';
import { weekdayName } from './messages';
import { MONTHS } from '../report/text';
import { pick, toned, type TextLang } from './text-lang';
import { energyDays, ENERGY_SOURCE, type EnergyDay } from './year-energy';

/**
 * 0.4.29: the past year in one message on 1 January and on one card
 * (tab Prijzen en kosten, in January). Both come from `yearOverview`, so
 * they cannot differ.
 *
 *  - Energy: every day the meters were recorded (`year-energy.ts`).
 *  - Cost: the sum per year of "Wat kostte een kWh?" (`cost-periods.ts`),
 *    over the days that count there. Those can be fewer: the app had no
 *    plan yet, or a meter missed hours. Both counts are in the answer.
 *
 * Only what was measured: no "× 365", nothing filled in.
 */

/** Less than a week measured: no overview (the app has just been installed). */
export const MIN_YEAR_DAYS = 7;

export interface YearDay {
  date: string;
  /** Net € by the meter, as in the table per day. */
  eur: number;
  houseKwh: number;
}

export interface YearOverview {
  year: number;
  /** The first day with data; `whole` = that is 1 January. */
  from: string;
  whole: boolean;
  /** The days from then up to 31 December. */
  span: number;
  /** 31 December is in: nothing more to wait for. */
  complete: boolean;
  energy: {
    days: number;
    houseKwh: number;
    sunKwh: number;
    /** % of the sun that did not go to the grid. */
    sunUsedPct: number | null;
    gridInKwh: number;
    gridOutKwh: number;
    batteryOutKwh: number;
    /** What came out of what went in (%), the battery's own use included. */
    batteryPct: number | null;
    /** 0.6.9: hours of those days that were not measured (in no number). */
    missingH?: number;
  } | null;
  cost: {
    days: number;
    /** Days of the span that do not count. */
    missing: number;
    houseKwh: number;
    /** Net € by the meter, and without a battery. */
    eur: number;
    none: number;
    cheapest: YearDay;
    dearest: YearDay;
  } | null;
}

const DAY_MS = 86_400_000;

/** The year the card shows on a date: last year, only in January. */
export function overviewYear(date: string): number | null {
  return date.slice(5, 7) === '01' ? Number(date.slice(0, 4)) - 1 : null;
}

export function yearOverview(
  year: number,
  energy: readonly EnergyDay[],
  days: readonly CostDay[]
): YearOverview | null {
  const inYear = (d: { date: string }): boolean =>
    d.date.startsWith(`${year}-`);
  const last = `${year}-12-31`;
  const kept = energy.filter(d => inYear(d) && d.quarters > 0);
  // As "Wat kostte een kWh?"; that shows no total with a day without the
  // charge of the battery, here such a day does not count.
  const counted = days.filter(
    d => inYear(d) && countedDay(d) && d.measured !== null
  );
  if (Math.max(kept.length, counted.length) < MIN_YEAR_DAYS) return null;
  const from = [...kept, ...counted].reduce(
    (m, d) => (d.date < m ? d.date : m),
    last
  );
  const span =
    Math.round(
      (Date.parse(`${last}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) /
        DAY_MS
    ) + 1;
  const sum = (f: (d: EnergyDay) => number): number =>
    Math.round(kept.reduce((s, d) => s + f(d), 0) * 10) / 10;
  const sun = sum(d => d.sunKwh);
  const batteryOut = sum(d => d.batteryOutKwh);
  const batteryIn = sum(d => d.batteryInKwh + d.batteryDcKwh);
  const pct = (x: number, of: number): number | null =>
    of >= 1 ? Math.round((x / of) * 100) : null;
  const period = costPeriods(counted, 'year')[0];
  const byCost = counted
    .map(d => ({
      date: d.date,
      eur: d.measured!.net,
      houseKwh: d.houseKwh!,
    }))
    .sort((a, b) => a.eur - b.eur || (a.date < b.date ? -1 : 1));
  return {
    year,
    from,
    whole: from === `${year}-01-01`,
    span,
    complete:
      energy.some(d => d.date === last) && days.some(d => d.date === last),
    energy:
      kept.length === 0
        ? null
        : {
            days: kept.length,
            houseKwh: sum(d => d.houseKwh),
            sunKwh: sun,
            sunUsedPct: pct(sun - sum(d => d.sunOutKwh), sun),
            gridInKwh: sum(d => d.gridInKwh),
            gridOutKwh: sum(d => d.gridOutKwh),
            batteryOutKwh: batteryOut,
            batteryPct: pct(batteryOut, batteryIn),
            missingH: Math.round(
              kept.reduce((s, d) => s + (d.of ?? d.quarters) - d.quarters, 0) /
                4
            ),
          },
    cost:
      period === undefined || period.measured === null
        ? null
        : {
            days: period.days,
            missing: span - period.days,
            houseKwh: period.houseKwh,
            eur: period.measured,
            none: period.none,
            cheapest: byCost[0]!,
            dearest: byCost[byCost.length - 1]!,
          },
  };
}

/** What `rows` of `yearCard` must hold: both a small row per day. */
export const YEAR_SOURCES: readonly string[] = [EVAL_SOURCE, ENERGY_SOURCE];

/** The same from the database, in one read of a year. */
export function readYearOverview(
  storage: Storage,
  year: number,
  nowS: number,
  timeZone: string
): YearOverview | null {
  const fromS = localDateStart(`${year}-01-01`, timeZone);
  if (fromS === null) return null;
  const rows = storage.readContextFor(YEAR_SOURCES, fromS, nowS + 60, EVAL_KEY);
  return yearOverview(
    year,
    energyDays(rows),
    evaluationRows(rows) as CostDay[]
  );
}

/**
 * For the card: last year's overview in January, null in the other months.
 * On 1 January not before 31 December is worked out (shortly after
 * midnight), or at noon with the days there are. `rows`: YEAR_SOURCES of
 * that year; `days`: the evaluated days among them.
 */
export function yearCard(
  rows: readonly ContextRow[],
  days: readonly CostDay[],
  nowS: number,
  timeZone: string
): YearOverview | null {
  const date = localDate(nowS, timeZone);
  const year = overviewYear(date);
  if (year === null) return null;
  const o = yearOverview(year, energyDays(rows), days);
  const morning =
    date.endsWith('-01') &&
    nowS - (localDateStart(date, timeZone) ?? 0) < 12 * 3600;
  return o !== null && !o.complete && morning ? null : o;
}

// --- the message (0.5.8: Dutch or English, like the other messages) ---------

/** "14,2 kWh", "412 kWh", "4.312 kWh"; in English "14.2 kWh". */
const kwh = (v: number, lang: TextLang): string =>
  `${decimalText(v, v < 100 ? 1 : 0, lang)} kWh`;

/** 0.6.10: "6 december" or "6 December"; the text of a message. */
const dayOfMonth = (date: string, lang: TextLang): string =>
  `${Number(date.slice(8, 10))} ${MONTHS[lang][Number(date.slice(5, 7)) - 1]}`;

/** The mark the message of a year is kept with (`message-event.ts`). */
export const yearKey = (year: number): string => `year:${year}`;

/**
 * The first words of the message of a year, always in the plain tone: until
 * 0.6.9 they were how it was known again in the events.
 */
export const yearMark = (year: number, lang: TextLang = 'nl'): string =>
  `${pick(lang, 'Jaaroverzicht', 'Year overview')} ${year}`;

/**
 * 0.5.8: was the message of this year sent already? In either
 * language: Homey's language can change between 1 and 7 January, and the
 * message must not come twice. 0.6.10: by its mark, whatever its words are;
 * the words only for a message of an older version.
 */
export const hasYearMark = (
  e: Pick<EventRow, 'text' | 'data'>,
  year: number
): boolean =>
  eventMark(e.data) === yearKey(year) ||
  e.text.includes(yearMark(year, 'nl')) ||
  e.text.includes(yearMark(year, 'en'));

/** "Jaaroverzicht 2026 (sinds 30-11)": the title of the card on the page. */
export function yearTitle(o: YearOverview, lang: TextLang = 'nl'): string {
  const since = o.whole
    ? ''
    : ` (${pick(lang, 'sinds', 'since')} ${o.from.slice(8, 10)}-${o.from.slice(5, 7)})`;
  return `${yearMark(o.year, lang)}${since}`;
}

/** What the meters say of the year. */
function energySentences(o: YearOverview, lang: TextLang): string[] {
  const e = o.energy;
  if (e === null) return [];
  const k = (v: number): string => kwh(v, lang);
  const out: string[] = [];
  const say = (...t: [string, string, string, string]): void =>
    void out.push(pick(lang, ...t));
  const house = k(e.houseKwh);
  say(
    `Het huis gebruikte ${house}.`,
    `The house used ${house}.`,
    `Het huis slurpte ${house} op.`,
    `The house gulped down ${house}.`
  );
  if (e.sunKwh >= 0.1) {
    const sun = k(e.sunKwh);
    const p = e.sunUsedPct;
    say(
      `De zon gaf ${sun}${p === null ? '' : `; daarvan gebruikte je ${p} % zelf`}.`,
      `The sun gave ${sun}${p === null ? '' : `; you used ${p} % of that yourself`}.`,
      `De zon schonk je ${sun}${p === null ? '' : `, en ${p} % werd daarvan lekker thuis opgesnabbeld`}.`,
      `The sun treated you to ${sun}${p === null ? '' : `, and ${p} % of it was happily munched up at home`}.`
    );
  }
  const [took, gave] = [k(e.gridInKwh), k(e.gridOutKwh)];
  const nothing = e.gridOutKwh < 0.05;
  // The knowing wink is about the years after net metering.
  const less = o.year >= 2027;
  say(
    `Je nam ${took} uit het net en leverde ${nothing ? `niets terug (${gave})` : `${gave} terug`}.`,
    `You took ${took} from the grid and fed ${nothing ? `nothing back (${gave})` : `${gave} back`}.`,
    `Het net leverde je ${took}; jij gaf er ${gave} terug. ` +
      (nothing
        ? 'Alles netjes zelf gehouden.'
        : less
          ? 'Lief van je, maar wordt helaas minder gewaardeerd dan je zou willen.'
          : 'Lief van je!'),
    `The grid supplied you with ${took}; you gave ${gave} back. ` +
      (nothing
        ? 'You kept it all to yourself.'
        : less
          ? 'Sweet of you, but sadly it’s appreciated less than you’d like.'
          : 'Sweet of you!')
  );
  if (e.batteryOutKwh >= 0.1) {
    const given = k(e.batteryOutKwh);
    const p = e.batteryPct;
    say(
      `De accu leverde ${given}.${p === null ? '' : ` Dat is ${p} % van wat erin ging, inclusief zijn eigen verbruik.`}`,
      `The battery supplied ${given}.${p === null ? '' : ` That is ${p} % of what went in, its own use included.`}`,
      p === null
        ? `De accu droeg z’n steentje bij met ${given}.`
        : `De accu leverde ${given}. Van wat erin ging kwam ${p} % er weer uit, z’n eigen kopjes koffie meegerekend.`,
      p === null
        ? `The battery did its bit with ${given}.`
        : `The battery supplied ${given}. Of everything that went in, ${p} % came back out, its own cups of coffee included.`
    );
  }
  const partly = e.days < o.span;
  if (partly) {
    say(
      `Deze cijfers zijn gemeten op ${e.days} van de ${o.span} dagen.`,
      `These figures were measured on ${e.days} of the ${o.span} days.`,
      `De meters keken ${e.days} van de ${o.span} dagen mee; de rest hebben ze gemist.`,
      `The meters were watching on ${e.days} of the ${o.span} days; they missed the rest.`
    );
  }
  const h = e.missingH ?? 0;
  if (h >= 1) {
    // "Die dagen" are those of the sentence before; without it, say which.
    const nl = `Binnen ${partly ? 'die' : 'de gemeten'} dagen`;
    const en = `Within ${partly ? 'those' : 'the measured'} days`;
    const hours = `${h} ${h === 1 ? 'hour' : 'hours'}`;
    say(
      `${nl} ontbreekt samen ${h} uur; die tijd telt niet mee.`,
      `${en} ${hours} ${h === 1 ? 'is' : 'are'} missing in total; that time does not count.`,
      `${nl} zaten de meters samen ${h} uur te suffen; die tijd telt niet mee.`,
      `${en} the meters dozed off for ${hours} in total; that time does not count.`
    );
  }
  return out;
}

/** What the power of the year cost. */
function costSentences(o: YearOverview, lang: TextLang): string[] {
  const c = o.cost;
  if (c === null) return [];
  const eur = (v: number, d = 2): string => euroText(v, d, lang);
  const paid = eur(c.eur);
  const mean = eur(c.eur / c.houseKwh, 3);
  const none = eur(c.none);
  const used = kwh(c.houseKwh, lang);
  const diff = c.eur - c.none;
  const x = eur(Math.abs(diff));
  const same = Math.abs(diff) < 0.005;
  const less = diff < 0;
  const day = (d: YearDay): string =>
    `${weekdayName(d.date, lang)} ${dayOfMonth(d.date, lang)}`;
  const [best, worst] = [day(c.cheapest), day(c.dearest)];
  const low = eur(Math.abs(c.cheapest.eur));
  const earned = Number(c.cheapest.eur.toFixed(2)) < 0;
  const high = eur(c.dearest.eur);
  const out = [
    pick(
      lang,
      `Je betaalde ${paid} voor ${used}, gemiddeld ${mean} per kWh (gemeten). ` +
        (same
          ? 'Zonder accu was dat net zoveel geweest.'
          : `Dat is ${x} ${less ? 'minder' : 'meer'} dan zonder accu (${none}).`),
      `You paid ${paid} for ${used}, ${mean} per kWh on average (measured). ` +
        (same
          ? 'Without a battery it would have been just as much.'
          : `That is ${x} ${less ? 'less' : 'more'} than without a battery (${none}).`),
      `Je stroom kostte ${paid} voor ${used} (gemiddeld ${mean} per kWh, gemeten). ` +
        (same
          ? 'Zonder accu was je precies hetzelfde kwijt geweest: gelijkspel.'
          : less
            ? `Zonder accu was het ${none} geweest: ${x} bleef mooi in eigen zak zitten.`
            : `Zonder accu was het ${none} geweest; die ${x} verschil verdient hij hopelijk nog terug.`),
      `Your power cost ${paid} for ${used} (${mean} per kWh on average, measured). ` +
        (same
          ? 'Without a battery you’d have paid exactly the same: a draw.'
          : less
            ? `Without a battery it would have been ${none}: ${x} stayed nicely in your own pocket.`
            : `Without a battery it would have been ${none}; here’s hoping it earns back that ${x}.`)
    ),
    pick(
      lang,
      earned
        ? `De goedkoopste dag was ${best}: die leverde ${low} op. De duurste was ${worst} (${high}).`
        : `De goedkoopste dag was ${best} (${low}), de duurste ${worst} (${high}).`,
      earned
        ? `The cheapest day was ${best}: it earned you ${low}. The most expensive was ${worst} (${high}).`
        : `The cheapest day was ${best} (${low}), the most expensive ${worst} (${high}).`,
      `Topdag: ${best}, ${earned ? `toen verdiende je zelfs ${low}` : `met ${low}`}. Tobdag: ${worst}, met ${high}.`,
      `Best day for your wallet: ${best}, ${earned ? `when you even earned ${low}` : `with ${low}`}. Worst: ${worst}, with ${high}.`
    ),
  ];
  if (c.missing > 0) {
    const one = c.missing === 1;
    const m = pick(
      lang,
      `${c.missing} ${one ? 'dag' : 'dagen'}`,
      `${c.missing} ${one ? 'day' : 'days'}`
    );
    out.push(
      pick(
        lang,
        `Dagen in de kosten: ${c.days}; ${m} ${one ? 'telt niet mee, omdat die niet helemaal gemeten is of nog geen plan van de app had' : 'tellen niet mee, omdat ze niet helemaal gemeten zijn of nog geen plan van de app hadden'}.`,
        `Days in the costs: ${c.days}; ${m} ${one ? 'does not count, because it was' : 'do not count, because they were'} not measured completely or had no plan of the app yet.`,
        `Dagen in de kosten: ${c.days}; ${m} ${one ? 'zat' : 'zaten'} op de reservebank (niet helemaal gemeten, of nog zonder plan van de app).`,
        `Days in the costs: ${c.days}; ${m} sat on the bench (not measured completely, or still without a plan of the app).`
      )
    );
  }
  return out;
}

/** The message of 1 January. In the playful tone the 🎉 is for all of it. */
export function yearReportText(o: YearOverview, lang: TextLang = 'nl'): string {
  const since = o.whole
    ? ''
    : pick(
        lang,
        `, vanaf ${dayOfMonth(o.from, lang)}`,
        `, from ${dayOfMonth(o.from, lang)}`
      );
  const title = toned(
    `${since}.`,
    `${pick(lang, ': het jaar van je accu in cijfers', ': your battery’s year in numbers')}${since}. 🎉`
  );
  return [
    `${messageHead(null, lang)}${yearMark(o.year, lang)}${title}`,
    ...energySentences(o, lang),
    ...costSentences(o, lang),
  ].join(' ');
}
