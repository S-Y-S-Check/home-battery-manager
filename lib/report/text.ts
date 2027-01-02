import { euroText, intText } from '../ems/amount';
import { pick, type TextLang } from '../ems/text-lang';
import type { AnyReportKind, ReportData } from './period';

/**
 * 0.6.2: a report in one short text and in the tags of the flow card
 * `report_ready`. Pure.
 */

/**
 * A push message is cut off beyond about this. 0.7.0: a few more, for the
 * signs in "1.121 kWh": no sentence goes for them.
 */
export const REPORT_TEXT_MAX = 165;
/** Less than this is no solar power (as section "sun" of the report). */
const NO_SUN_KWH = 0.05;

/** The tags; the types are those of `report_ready.json`. */
export type ReportTokens = {
  text: string;
  period: string;
  kind: AnyReportKind;
  house_kwh: number;
  sun_kwh: number;
  grid_in_kwh: number;
  grid_out_kwh: number;
  /** "€ 78,20", or "onbekend": never a 0 that was not measured. */
  costs: string;
  battery: string;
};

export const MONTHS: Record<TextLang, readonly string[]> = {
  nl: [
    'januari',
    'februari',
    'maart',
    'april',
    'mei',
    'juni',
    'juli',
    'augustus',
    'september',
    'oktober',
    'november',
    'december',
  ],
  en: [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ],
};

/** "week 50 van 2026", "november 2026", "2026", "10 december 2026". */
export function periodName(
  p: Pick<ReportData, 'kind' | 'key'>,
  lang: TextLang
): string {
  const year = p.key.slice(0, 4);
  if (p.kind === 'year') return year;
  const n = Number(p.key.slice(-2));
  if (p.kind === 'day') {
    return `${n} ${MONTHS[lang][Number(p.key.slice(5, 7)) - 1]} ${year}`;
  }
  if (p.kind === 'month') return `${MONTHS[lang][n - 1]} ${year}`;
  return pick(lang, `week ${n} van ${year}`, `week ${n} of ${year}`);
}

const euro = (v: number, lang: TextLang): string => {
  const s = (Math.round(v * 100) / 100 || 0).toFixed(2); // never "-0.00"
  return euroText(Number(s), 2, lang);
};

/** What the battery saved, whole cents; null = not worked out. */
const benefit = (d: ReportData): number | null =>
  d.cost === null
    ? null
    : Math.round((d.cost.none - d.cost.measured) * 100) / 100;

/** The electricity costs, and over what when prices are missing. */
function costsText(t: ReportData['tot'], lang: TextLang): string | null {
  if (t.netEur === null) return null;
  const eur = euro(t.netEur, lang);
  if (t.pricedDays < t.days) {
    const n = `${t.pricedDays}`;
    return pick(
      lang,
      `${eur} (${n} van ${t.days} dagen)`,
      `${eur} (${n} of ${t.days} days)`
    );
  }
  return t.partPricedDays > 0
    ? pick(lang, `${eur} (deels bekend)`, `${eur} (partly known)`)
    : eur;
}

/** The report in one text; what is not known is left out. */
export function reportText(d: ReportData, lang: TextLang): string {
  const { tot } = d;
  const kwh = (nl: string, en: string, v: number): string =>
    `${pick(lang, nl, en)} ${intText(v, lang)} kWh`;
  const name = periodName(d, lang);
  const parts = [
    `${name.charAt(0).toUpperCase()}${name.slice(1)}: ` +
      [
        kwh('huis', 'house', tot.houseKwh),
        ...(tot.sunKwh < NO_SUN_KWH ? [] : [kwh('zon', 'sun', tot.sunKwh)]),
        kwh('van het net', 'from the grid', tot.gridInKwh),
      ].join(', ') +
      '.',
  ];
  const costs = costsText(tot, lang);
  if (costs !== null) {
    parts.push(pick(lang, `Stroomkosten ${costs}.`, `Electricity ${costs}.`));
  }
  const saved = benefit(d);
  if (saved !== null) {
    const eur = euro(Math.abs(saved), lang);
    parts.push(
      saved < 0
        ? pick(lang, `Accu kostte ${eur} extra.`, `Battery cost ${eur} extra.`)
        : pick(lang, `Accu scheelde ${eur}.`, `Battery saved ${eur}.`)
    );
  }
  parts.push(
    pick(
      lang,
      'Zie Inzicht, Rapport in de app.',
      'See Insight, Report in the app.'
    )
  );
  // Only with absurd figures: whole sentences go, the last one first.
  while (parts.length > 1 && parts.join(' ').length > REPORT_TEXT_MAX) {
    parts.pop();
  }
  return parts.join(' ').slice(0, REPORT_TEXT_MAX);
}

export function reportTokens(d: ReportData, lang: TextLang): ReportTokens {
  const { tot } = d;
  const r1 = (v: number): number => Math.round(v * 10) / 10 || 0;
  const unknown = pick(lang, 'onbekend', 'unknown');
  const saved = benefit(d);
  return {
    text: reportText(d, lang),
    period: periodName(d, lang),
    kind: d.kind,
    house_kwh: r1(tot.houseKwh),
    sun_kwh: r1(tot.sunKwh),
    grid_in_kwh: r1(tot.gridInKwh),
    grid_out_kwh: r1(tot.gridOutKwh),
    costs: costsText(tot, lang) ?? unknown,
    battery: saved === null ? unknown : euro(saved, lang),
  };
}
