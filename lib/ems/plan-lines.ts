import { quartersDur } from '../view/quarter-text';
import { localTime } from './planner';
import type { RunLoad } from './run-load';
import { actionText, type BlockAction } from './schedule';
import { pick, type TextLang } from './text-lang';

/**
 * 0.6.7: the lines under "Hoe de app rekent" on tab Plan that the app words
 * itself: the weekly schedule, the runs the plan reckons with and where the
 * prices came from. They were built inside the plan run (`shadow.ts`) and
 * were Dutch only; the Dutch words are the same as before.
 *
 * Pure: no Homey, no clock. Words only: nothing here is read back.
 */

/** "1,3" or, in English, "1.3". */
const dec1 = (x: number, lang: TextLang): string => {
  const s = (Math.round(x * 10) / 10).toFixed(1);
  return lang === 'en' ? s : s.replace('.', ',');
};

/** What the weekly schedule asks now, and for how long it fixes the plan. */
export function scheduleLine(
  constraints: ReadonlyArray<BlockAction | null>,
  lang: TextLang = 'nl'
): string {
  const now = actionText(
    constraints[0] ?? { kind: 'strategy', strategy: 'ems' },
    lang
  );
  // 0.6.0: how long, in hours and minutes (was "N kwartieren").
  const dur = quartersDur(constraints.filter(c => c !== null).length, lang);
  return pick(
    lang,
    `nu: ${now} · ${dur} vast`,
    `now: ${now} · fixed for ${dur}`
  );
}

/** The runs in progress, or undefined without one. */
export function runsLine(
  runs: RunLoad['runs'],
  zone: string,
  lang: TextLang = 'nl'
): string | undefined {
  const now = runs.filter(x => x.startMs === undefined);
  if (now.length === 0) return undefined;
  return now
    .map(x => {
      const kwh = dec1(x.restKwh, lang);
      const { hm } = localTime(x.endMs, zone);
      return pick(
        lang,
        `${x.name}: nog ± ${kwh} kWh, klaar ± ${hm}`,
        `${x.name}: ± ${kwh} kWh to go, done ± ${hm}`
      );
    })
    .join(' · ');
}

/** The runs set ready for later, or undefined without one. */
export function plannedLine(
  runs: RunLoad['runs'],
  zone: string,
  lang: TextLang = 'nl'
): string | undefined {
  const later = runs.filter(x => x.startMs !== undefined);
  if (later.length === 0) return undefined;
  return later
    .map(
      x =>
        `${x.name} ${localTime(x.startMs!, zone).hm}, ` +
        `± ${dec1(x.restKwh, lang)} kWh`
    )
    .join(' · ');
}

/** "Gelezen via" when the prices came from Homey Energie. */
export function energyRoute(
  r: {
    intervalMin: number;
    /** Quarters with a price from now on. */
    quarters: number;
    /** Those of tomorrow; null = Homey has no prices for tomorrow yet. */
    tomorrow: number | null;
    /** The user's cost formula, or null without one. */
    formula: string | null;
  },
  lang: TextLang = 'nl'
): string {
  const t = r.tomorrow;
  const counts =
    t === null
      ? pick(
          lang,
          `${r.quarters} kwartieren tot middernacht, morgen nog niet bekend`,
          `${r.quarters} quarter-hours until midnight, tomorrow not known yet`
        )
      : pick(
          lang,
          `${r.quarters - t} kwartieren vandaag + ${t} kwartieren morgen`,
          `${r.quarters - t} quarter-hours today + ${t} quarter-hours tomorrow`
        );
  const formula =
    r.formula === null
      ? pick(lang, 'zonder formule', 'without a formula')
      : pick(lang, `formule ${r.formula}`, `formula ${r.formula}`);
  return (
    pick(lang, 'Homey Energie', 'Homey Energy') +
    ` (${r.intervalMin} min: ${counts}; ${formula})`
  );
}

/** "Gelezen via" when the prices came from Power by the Hour. */
export function dapRoute(
  r: {
    /** Homey Energie was asked first and failed. */
    fallback: boolean;
    name: string;
    intervalMin: number;
    market: number;
  },
  lang: TextLang = 'nl'
): string {
  const { name, intervalMin, market } = r;
  return pick(
    lang,
    `${r.fallback ? 'terugval ' : ''}Power by the Hour (${name}, ${intervalMin} min: ${market} kwartieren markt; voorspelde prijzen niet gebruikt)`,
    `${r.fallback ? 'fallback ' : ''}Power by the Hour (${name}, ${intervalMin} min: ${market} market quarter-hours; predicted prices not used)`
  );
}
