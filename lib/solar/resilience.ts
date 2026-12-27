import { localTime } from '../ems/planner';
import { pick, type TextLang } from '../ems/text-lang';

/**
 * 0.5.1: when to ask Open-Meteo again, and what a
 * failure means in words. Pure: no Homey, no clock, no I/O.
 *
 * Seen 17-12: the app restarted 20:35, the first run two minutes later got
 * "HTTP 503: The service is overloaded" for the weather and the sun, and
 * the next try came only after the normal half hour: no sun and no weather
 * until ± 21:07. Now each part (weather, sun forecast) has its own clock:
 * after a failure it tries again after 5, 10 and 15 minutes, then every
 * half hour as normal. A busy answer (429 too many requests, 502/503/504
 * overloaded) stops the other requests to the same host in that run and
 * holds every request for at least 5 minutes (no hammering); a Retry-After
 * header is honoured up to an hour.
 */

export type SolarPart = 'weather' | 'forecast';
export const SOLAR_PARTS: readonly SolarPart[] = ['weather', 'forecast'];

/** The normal rhythm of both parts. */
export const RUN_EVERY_MS = 30 * 60_000;
/** After the 1st, 2nd and 3rd failure in a row; then RUN_EVERY_MS. */
export const RETRY_MS: readonly number[] = [
  5 * 60_000,
  10 * 60_000,
  15 * 60_000,
];
/** Never sooner than this after a busy answer (429, 502–504). */
export const BUSY_HOLD_MS = 5 * 60_000;
/** A longer Retry-After is not waited for: once an hour does no harm. */
export const RETRY_AFTER_MAX_MS = 60 * 60_000;
/** The timer never fires sooner than this (a run in progress, a clock step). */
export const WAKE_MIN_MS = 5_000;
/** Open-Meteo's own timeout of one request (`service.ts`). */
export const TIMEOUT_S = 20;

/**
 * What went wrong: `busy` = the server is overloaded (502, 503, 504),
 * `limit` = too many requests (429), `http` = another HTTP error,
 * `timeout` = no answer in time, `network` = not reachable, `answer` = an
 * answer the app could not read, `location` = Homey gives no location.
 */
export type FailKind =
  'busy' | 'limit' | 'http' | 'timeout' | 'network' | 'answer' | 'location';

export interface PartFailure {
  kind: FailKind;
  /** The HTTP status, or null. */
  status: number | null;
  at: number;
  /** For the log and the notes: never the location (`service.ts`). */
  text: string;
}

export interface PartState {
  /** When this part is due again (epoch ms). */
  dueAt: number;
  /** Failures in a row. */
  failures: number;
  /** The last good answer, or null. */
  okAt: number | null;
  /** The last failure, null after a good answer. */
  failure: PartFailure | null;
}

export interface FetchPlan {
  weather: PartState;
  forecast: PartState;
  /** No request to Open-Meteo before this moment (after a busy answer). */
  holdUntil: number;
}

/** For the settings page: per part, what went wrong and when it tries again. */
export interface FetchPartView {
  okAt: number | null;
  failure: PartFailure | null;
  /** Null without a failure. */
  retryAt: number | null;
}

/** A failed request with what the plan needs to know about it. */
export class OpenMeteoError extends Error {
  constructor(
    message: string,
    readonly kind: FailKind,
    readonly status: number | null = null,
    readonly retryAfterMs: number | null = null
  ) {
    super(message);
    this.name = 'OpenMeteoError';
  }
}

export function isBusy(kind: FailKind): boolean {
  return kind === 'busy' || kind === 'limit';
}

/** The kind of a failed request. */
export function failKindOf(
  status: number | null,
  timedOut: boolean,
  networkCode: string | null
): FailKind {
  if (timedOut) return 'timeout';
  if (status === 429) return 'limit';
  if (status === 502 || status === 503 || status === 504) return 'busy';
  if (status !== null) return 'http';
  return networkCode !== null ? 'network' : 'answer';
}

/**
 * Retry-After (seconds, or an HTTP date) in ms from now; null when absent,
 * unreadable or not in the future.
 */
export function parseRetryAfter(
  value: string | null | undefined,
  nowMs: number
): number | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) {
    const s = Number(v);
    return s > 0 && Number.isFinite(s) ? s * 1000 : null;
  }
  const at = Date.parse(v);
  if (!Number.isFinite(at) || at <= nowMs) return null;
  return at - nowMs;
}

/** The failure of a thrown error; `fallback` when it is not a request. */
export function failureOf(
  error: unknown,
  nowMs: number,
  text: string,
  fallback: FailKind = 'answer'
): { failure: PartFailure; retryAfterMs: number | null } {
  const om = error instanceof OpenMeteoError ? error : null;
  return {
    failure: {
      kind: om?.kind ?? fallback,
      status: om?.status ?? null,
      at: nowMs,
      text: text.slice(0, 200),
    },
    retryAfterMs: om?.retryAfterMs ?? null,
  };
}

/** How long to wait after the `failures`-th failure in a row. */
export function retryDelayMs(
  failures: number,
  kind: FailKind,
  retryAfterMs: number | null = null
): number {
  let ms =
    failures >= 1 && failures <= RETRY_MS.length
      ? RETRY_MS[failures - 1]!
      : RUN_EVERY_MS;
  if (isBusy(kind)) ms = Math.max(ms, BUSY_HOLD_MS);
  if (retryAfterMs !== null && retryAfterMs > ms) {
    ms = Math.min(retryAfterMs, RETRY_AFTER_MAX_MS);
  }
  return ms;
}

const freshPart = (dueAt: number): PartState => ({
  dueAt,
  failures: 0,
  okAt: null,
  failure: null,
});

/** Both parts due at `nowMs + firstMs` (the first run after a start). */
export function newPlan(nowMs: number, firstMs: number): FetchPlan {
  return {
    weather: freshPart(nowMs + firstMs),
    forecast: freshPart(nowMs + firstMs),
    holdUntil: 0,
  };
}

export function partOk(nowMs: number): PartState {
  return {
    dueAt: nowMs + RUN_EVERY_MS,
    failures: 0,
    okAt: nowMs,
    failure: null,
  };
}

export function partFailed(
  part: PartState,
  failure: PartFailure,
  nowMs: number,
  retryAfterMs: number | null = null
): PartState {
  const failures = part.failures + 1;
  return {
    dueAt: nowMs + retryDelayMs(failures, failure.kind, retryAfterMs),
    failures,
    okAt: part.okAt,
    failure,
  };
}

/** After a busy answer: nothing to Open-Meteo before the hold is over. */
export function holdAfter(
  plan: FetchPlan,
  failure: PartFailure,
  nowMs: number,
  retryAfterMs: number | null = null
): FetchPlan {
  if (!isBusy(failure.kind)) return plan;
  const wait = Math.max(
    BUSY_HOLD_MS,
    retryAfterMs === null ? 0 : Math.min(retryAfterMs, RETRY_AFTER_MAX_MS)
  );
  return { ...plan, holdUntil: Math.max(plan.holdUntil, nowMs + wait) };
}

/** The parts due at `nowMs` (a second early counts: timers are not exact). */
export function dueParts(plan: FetchPlan, nowMs: number): SolarPart[] {
  if (nowMs + 1000 < plan.holdUntil) return [];
  return SOLAR_PARTS.filter(p => plan[p].dueAt <= nowMs + 1000);
}

/** When the timer should fire next, from now (ms). */
export function nextWakeMs(plan: FetchPlan, nowMs: number): number {
  const due = Math.min(plan.weather.dueAt, plan.forecast.dueAt);
  return Math.max(WAKE_MIN_MS, due - nowMs, plan.holdUntil - nowMs);
}

/**
 * What a timer run fetches: after a kick (planes or place changed on tab
 * Bronnen) both parts, else the parts due; nothing inside a hold.
 */
export function partsToRun(
  plan: FetchPlan,
  nowMs: number,
  kicked: boolean
): SolarPart[] {
  if (nowMs + 1000 < plan.holdUntil) return [];
  return kicked ? [...SOLAR_PARTS] : dueParts(plan, nowMs);
}

/** A kick runs after `kickMs`, but never inside a hold. */
export function kickWakeMs(
  plan: FetchPlan,
  nowMs: number,
  kickMs: number
): number {
  return Math.max(kickMs, plan.holdUntil - nowMs);
}

export function partView(plan: FetchPlan, part: SolarPart): FetchPartView {
  const p = plan[part];
  return {
    okAt: p.okAt,
    failure: p.failure,
    retryAt: p.failure === null ? null : Math.max(p.dueAt, plan.holdUntil),
  };
}

/**
 * A failure in plain words, for the plan's notes (no location). 0.6.7: in
 * the language of Homey.
 */
export function failWords(
  f: Pick<PartFailure, 'kind' | 'status'>,
  lang: TextLang = 'nl'
): string {
  switch (f.kind) {
    case 'busy':
      return pick(
        lang,
        'Open-Meteo gaf geen antwoord (overbelast)',
        'Open-Meteo gave no answer (overloaded)'
      );
    case 'limit':
      return pick(
        lang,
        'Open-Meteo weigerde even: te veel vragen',
        'Open-Meteo refused for a moment: too many requests'
      );
    case 'timeout':
      return pick(
        lang,
        `Open-Meteo gaf geen antwoord binnen ${TIMEOUT_S} s`,
        `Open-Meteo gave no answer within ${TIMEOUT_S} s`
      );
    case 'network':
      return pick(
        lang,
        'Open-Meteo was niet bereikbaar',
        'Open-Meteo could not be reached'
      );
    case 'http':
      return pick(
        lang,
        `Open-Meteo gaf een fout (HTTP ${f.status ?? '?'})`,
        `Open-Meteo gave an error (HTTP ${f.status ?? '?'})`
      );
    case 'location':
      return pick(
        lang,
        'Homey geeft geen locatie (Instellen, Meters en zon)',
        'Homey gives no location (Set up, Meters and sun)'
      );
    default:
      return pick(
        lang,
        'het antwoord van Open-Meteo was onbruikbaar',
        'the answer of Open-Meteo could not be used'
      );
  }
}

/**
 * Review (0.5.1): a note on tab Zon en weer (the look back, another host):
 * an overloaded, refused, slow or unreachable Open-Meteo in plain Dutch,
 * as the error above it, never Open-Meteo's own English; any other error
 * as it is (it names what went wrong).
 */
export function noteText(
  error: unknown,
  text: string,
  lang: TextLang = 'nl'
): string {
  if (!(error instanceof OpenMeteoError)) return text;
  const k = error.kind;
  return isBusy(k) || k === 'timeout' || k === 'network'
    ? failWords(error, lang)
    : text;
}

/**
 * 0.6.7: the last error of a run on tab Zon en weer. In Dutch as it is; in
 * English the kinds of failure the app words itself, and else its own text.
 */
export function runErrorText(
  error: unknown,
  text: string,
  lang: TextLang
): string {
  if (lang === 'nl') return text;
  return error instanceof OpenMeteoError && error.kind === 'location'
    ? failWords(error, lang)
    : noteText(error, text, lang);
}

/**
 * The note on tab Zon en weer without roof planes. The page has the same
 * two texts (SOLAR_NO_PLANES): it shows its own card in their place.
 */
export const NO_PLANES_NOTE: Readonly<Record<TextLang, string>> = {
  nl: 'geen dakvlakken ingevuld (Instellen, Meters en zon)',
  en: 'no roof planes filled in (Set up, Meters and sun)',
};

/**
 * "Gelezen via" on tab Plan: the app's own forecast, with what it counts
 * with. 0.6.7: from here, in the language of Homey.
 */
export function solarRoute(
  r: {
    models: number;
    /** Days it learned from, or null when it did not learn yet. */
    days: number | null;
    /** A factor per position of the sun. */
    position: boolean;
    /** The last hour against the meter, when that counts. */
    ratio: number | null;
    /** The time of the forecast, when it is not fresh any more. */
    fromHm: string | null;
  },
  lang: TextLang = 'nl'
): string {
  const en = lang === 'en';
  const x = r.ratio === null ? '' : r.ratio.toFixed(1);
  const parts = en
    ? [
        r.days !== null
          ? `learned from ${r.days} days`
          : 'not learned yet: factor 0.8',
        r.position ? 'per position of the sun' : '',
        x === '' ? '' : `last hour × ${x}`,
        r.fromHm === null ? '' : `forecast of ${r.fromHm}`,
      ]
    : [
        r.days !== null
          ? `geleerd uit ${r.days} dagen`
          : 'nog niet geleerd: factor 0,8',
        r.position ? 'per zonnestand' : '',
        x === '' ? '' : `laatste uur × ${x.replace('.', ',')}`,
        r.fromHm === null ? '' : `verwachting van ${r.fromHm}`,
      ];
  const what = parts.filter(p => p !== '').join('; ');
  return en
    ? `own solar forecast (Open-Meteo, ${r.models} models, ${what})`
    : `eigen zonverwachting (Open-Meteo, ${r.models} modellen, ${what})`;
}

/** What `noSunNote` reads of the solar status. */
export interface NoSunInput {
  /** Roof planes filled in on tab Bronnen; undefined = not known yet. */
  planesSet?: number;
  lastRunAt: number | null;
  forecastAt: number | null;
  fetch?: { forecast: FetchPartView } | null;
}

/** The forecast is older than this: the planner leaves it out (24 h). */
export const FORECAST_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * The plan's note when it has no sun of its own, with the real cause
 * instead of "dakvlakken op tab Bronnen?" (shown on tab Plan and
 * Overzicht). 0.6.7: in the language of Homey, as the other plan notes.
 */
export function noSunNote(
  s: NoSunInput | null,
  nowMs: number,
  timeZone: string,
  lang: TextLang = 'nl'
): string {
  const tail = pick(lang, ': plan zonder zon', ': plan without sun');
  const planes = pick(
    lang,
    'geen eigen zonverwachting (dakvlakken bij Instellen, Meters en zon?)',
    'no solar forecast of its own (roof planes under Set up, Meters and sun?)'
  );
  if (s === null) return `${planes}${tail}`;
  if (s.planesSet === 0) {
    return (
      pick(
        lang,
        'geen eigen zonverwachting: geen dakvlakken ingevuld (Instellen, Meters en zon)',
        'no solar forecast of its own: no roof planes filled in (Set up, Meters and sun)'
      ) + tail
    );
  }
  const f = s.fetch?.forecast ?? null;
  if (f?.failure) {
    const hm = f.retryAt !== null ? localTime(f.retryAt, timeZone).hm : null;
    const again =
      hm !== null
        ? pick(
            lang,
            `; de app probeert het om ${hm} opnieuw`,
            `; the app tries again at ${hm}`
          )
        : '';
    return (
      pick(
        lang,
        'geen eigen zonverwachting: ',
        'no solar forecast of its own: '
      ) + `${failWords(f.failure, lang)}${again}${tail}`
    );
  }
  if (s.lastRunAt === null) {
    return (
      pick(
        lang,
        'nog geen eigen zonverwachting: de app haalt die 2 minuten na het starten op',
        'no solar forecast of its own yet: the app fetches it 2 minutes after its start'
      ) + tail
    );
  }
  if (s.forecastAt !== null && nowMs - s.forecastAt > FORECAST_MAX_AGE_MS) {
    return (
      pick(
        lang,
        'geen eigen zonverwachting: de laatste is ouder dan 24 uur',
        'no solar forecast of its own: the last one is older than 24 hours'
      ) + tail
    );
  }
  return `${planes}${tail}`;
}
