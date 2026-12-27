import { messageHead } from '../app-name';
import { SHARE_AT } from './gone-devices';
import {
  BATTERY_GRID_LABEL,
  BATTERY_GRID_LABEL_EN,
  type GridProblem,
  HANG_MS,
  type MeterNow,
  NO_VALUE_CONFIRM_MS,
  STALE_MS,
  START_GRACE_MS,
} from './grid-failover';
import { localTime } from './planner';
import { TELL_AGAIN_MS } from './stale-devices';
import { firstCapital, pick, type TextLang } from './text-lang';
import { listText, longWhen, wattText } from './words';

/**
 * 0.7.2 (owner, 26-12: "de melding is belangrijk, hij mag wel doorladen, want
 * het kan een tijdelijk moment zijn"): not one grid meter gives a good number
 * while Live steers. The app goes on; here is what it says about that.
 *
 * Until 0.7.1 that depended on what was wrong. A meter that is gone from Homey
 * was told after two plan runs, one that cannot be reached after an hour (as
 * any plug, without a word about the battery), one that hangs on its last
 * number not at all, and none of them when it was back. With a second meter
 * that works nothing is missing: `grid-failover.ts` says that it switched.
 *
 * One message for all of it: what is missing and why, that the app goes on
 * with the plan, what it cannot watch meanwhile, and what to do. At the second
 * plan run (5 to 10 minutes), not in the first ten minutes after the app
 * started. One more when there is a reading again for ten minutes. A meter that
 * drops out again within a day of that is told later every time (`AGAIN_MS`),
 * so one that comes and goes all day gives six messages, not twenty. On the
 * page as long as it lasts.
 *
 * A number that stays the same is told by how long a good meter shows one
 * number (`patience`). In the exports of December 2026 (20,467 minutes) a
 * meter in steps of 1 W did so for 4 minutes at most, in steps of 10 W (an
 * older smart meter) for 22, and in steps of 100 W for hours at night. And by
 * the number itself, not only by the time Homey gives with it: that may move
 * on while the number stands still. A meter that stood still has a reading
 * again when its number moves, not when the battery stops charging.
 *
 * Words and moments only: nothing here decides what the battery does. Pure: no
 * Homey, no clock, no I/O.
 */

/** Meta: since when there is no reading, and what was said about it. */
export const NO_GRID_META = 'noGrid';

/** A reading this long is really back. */
const BACK_MS = 10 * 60_000;
/** Within a day of the last time: only when it lasts this long, 2nd, 3rd, … */
const AGAIN_MS = [30 * 60_000, 2 * 3_600_000, 6 * 3_600_000];
/** A charge of this much (W) must show on the grid meter. */
const CHARGE_W = 300;
/** … and less than this part of it is no reading, but for a lot of sun. */
const LOW_PART = 0.75;
/** A meter in steps of 50 W may show one number this long … */
const ROUGH_MS = 2 * 3_600_000;
/** … and one in steps of 100 W, at night, this long. */
const ROUGHER_MS = 6 * 3_600_000;

/**
 * `gone`: Homey does not have it for the app; `hidden`: because the user does
 * not share it with the app, as Homey said (`webapi/device-sight.ts`).
 */
export type NoGridWhy = GridProblem | 'gone' | 'hidden';

export interface NoGridMeter {
  id: string;
  /** As the user knows it; null when the app does not. */
  name: string | null;
  /** It is what the battery itself reads, chosen as a grid meter. */
  battery?: true;
  why: NoGridWhy;
  /** The number it keeps showing (W), when that is what is wrong. */
  w: number | null;
}

/** For the page: there is no grid reading now. */
export interface NoGrid {
  /** Since when (epoch ms). */
  since: number;
  meters: NoGridMeter[];
  /** The battery reads the grid meter itself, and that still moves. */
  own: boolean;
}

export interface NoGridKept {
  /** Since when there is no reading (epoch ms); null: there is one. */
  sinceMs: number | null;
  /** When that was told (epoch ms); null: not (yet). */
  toldMs: number | null;
  /** Told, and there is a reading again since (epoch ms). */
  goodMs: number | null;
  /** When the last one that was told was over (epoch ms). */
  overMs: number | null;
  /** A meter shows far less than the battery takes, since (epoch ms). */
  lowMs: number | null;
  /** How often it was told, less than a day after one another. */
  times: number | null;
  /** The number of a meter that stands still, per device (W). */
  still: Record<string, number> | null;
}
export const NOTHING_KEPT: NoGridKept = {
  sinceMs: null,
  toldMs: null,
  goodMs: null,
  overMs: null,
  lowMs: null,
  times: null,
  still: null,
};

export interface NoGridLook {
  /** The grid meters at this check, in their order (`GridFailover.now`). */
  meters: readonly MeterNow[];
  /** The ids of the devices Homey has for the app. */
  here: ReadonlySet<string>;
  /** Of the others those the user only does not share with the app. */
  hidden?: ReadonlySet<string>;
  /** The battery charges from the grid, as the app asked, with this (W). */
  chargeW: number;
  /** The battery's own reading of the grid (W), fresh, else null. */
  ownW: number | null;
  /** Live steers. */
  live: boolean;
  nowMs: number;
  /** The first plan run since the app started (epoch ms). */
  startMs: number;
}

/** Since when a meter shows the number it shows; null: it gives none. */
const stillSince = (m: MeterNow): number | null => {
  if (m.w === null) return null;
  if (m.problem === 'stale' || m.problem === 'hanging') return m.sinceMs;
  return m.problem === null ? (m.stillMs ?? m.updatedMs) : null;
};

/** Far less than the battery takes from the grid at this moment. */
const tooLow = (w: number, chargeW: number): boolean =>
  chargeW >= CHARGE_W && w < LOW_PART * chargeW;

/**
 * How long the number of a meter may stay before it is no reading (ms); null:
 * as long as it likes. Exactly 0 W is what a battery that follows the house
 * well gives.
 */
function patience(m: MeterNow, chargeW: number): number | null {
  if (tooLow(m.w!, chargeW)) return STALE_MS;
  if (m.w === 0) return null;
  if (m.stepW >= 100) return ROUGHER_MS;
  if (m.stepW >= 50) return ROUGH_MS;
  return m.stepW < 10 && chargeW >= CHARGE_W ? STALE_MS : HANG_MS;
}

/** This meter shows one number for longer than a good one does. */
function standsStill(m: MeterNow, i: NoGridLook): boolean {
  const since = stillSince(m);
  if (since === null) return false;
  const wait = patience(m, i.chargeW);
  return wait !== null && i.nowMs - since >= wait;
}

export interface NoGridStep {
  kept: NoGridKept;
  /** No reading now, for the page. */
  now: NoGrid | null;
  /** To say now; `back`: there is a reading again since `goodMs`. */
  tell: 'none' | 'back' | null;
  goodMs?: number;
}

/** One plan run further. */
export function noGridStep(before: NoGridKept, i: NoGridLook): NoGridStep {
  const { nowMs } = i;
  // The charge may have begun a second ago: twice in a row, for the meter may
  // still have to answer.
  const low = (m: MeterNow): boolean =>
    m.w !== null && tooLow(m.w, i.chargeW) && standsStill(m, i);
  const lowMs = i.meters.some(low)
    ? Math.min(before.lowMs ?? nowMs, nowMs)
    : null;
  const seenLow = lowMs !== null && nowMs - lowMs >= NO_VALUE_CONFIRM_MS;
  // Those that stood still and did not move since.
  const same = i.meters.filter(
    m => m.w !== null && before.still?.[m.id] === m.w
  );
  const hangs = (m: MeterNow): boolean =>
    same.includes(m) || (standsStill(m, i) && (seenLow || !low(m)));
  const still =
    same.length === 0
      ? null
      : Object.fromEntries(same.map(m => [m.id, m.w!] as const));
  const kept = { ...before, lowMs, still };
  const why = i.meters.map((m): NoGridWhy | null =>
    m.problem === null
      ? hangs(m)
        ? 'hanging'
        : null
      : i.here.has(m.id)
        ? m.problem
        : i.hidden?.has(m.id) === true
          ? 'hidden'
          : 'gone'
  );
  if (why.length === 0 || why.includes(null)) {
    // Never told: as if nothing happened.
    if (kept.toldMs === null) {
      return {
        kept: { ...kept, sinceMs: null, goodMs: null },
        now: null,
        tell: null,
      };
    }
    // A clock that was set back: from now.
    const goodMs = Math.min(kept.goodMs ?? nowMs, nowMs);
    return nowMs - goodMs < BACK_MS
      ? { kept: { ...kept, goodMs }, now: null, tell: null }
      : {
          kept: { ...NOTHING_KEPT, overMs: nowMs, times: kept.times, lowMs },
          now: null,
          tell: 'back',
          goodMs,
        };
  }
  // Without a reading since the last of them stopped.
  const last = Math.max(
    ...i.meters.map(m => m.sinceMs ?? stillSince(m) ?? nowMs)
  );
  const sinceMs = Math.min(kept.sinceMs ?? last, nowMs);
  const next = { ...kept, sinceMs, goodMs: null };
  // Unreachable or without a value: two runs in a row, as for the switch.
  const sure = i.meters.every(m =>
    m.problem === 'unavailable' || m.problem === 'no_value'
      ? m.failed
      : hangs(m)
  );
  const settled = nowMs - i.startMs >= START_GRACE_MS;
  if (!i.live || !sure || !settled) {
    return { kept: next, now: null, tell: null };
  }
  const now: NoGrid = {
    since: sinceMs,
    meters: i.meters.map((m, k) => {
      const x = why[k]!;
      return {
        id: m.id,
        name: m.battery ? null : m.name,
        ...(m.battery ? { battery: true as const } : {}),
        why: x,
        w: x === 'stale' || x === 'hanging' ? m.w : null,
      };
    }),
    // One that hangs is still read every minute: then the app does not ask
    // the battery (`minute-grid.ts`).
    own: i.ownW !== null && why.every(x => x !== 'stale' && x !== 'hanging'),
  };
  // From here on it moves, or it is no reading.
  const stood = now.meters.flatMap(m =>
    m.w === null ? [] : [[m.id, m.w] as const]
  );
  next.still = stood.length === 0 ? null : Object.fromEntries(stood);
  const lately =
    kept.overMs !== null &&
    nowMs - kept.overMs >= 0 &&
    nowMs - kept.overMs < TELL_AGAIN_MS;
  const times = lately ? (kept.times ?? 1) : 0;
  const wait =
    times === 0 ? 0 : AGAIN_MS[Math.min(times, AGAIN_MS.length) - 1]!;
  if (kept.toldMs !== null || nowMs - sinceMs < wait) {
    return { kept: next, now, tell: null };
  }
  return {
    kept: { ...next, toldMs: nowMs, times: times + 1 },
    now,
    tell: 'none',
  };
}

/** Only a well-formed state; anything else is nothing kept. */
export function readNoGrid(raw: string | null): NoGridKept {
  try {
    const o = JSON.parse(raw || 'null') as Record<string, unknown> | null;
    const num = (x: unknown): number | null =>
      typeof x === 'number' && Number.isFinite(x) ? x : null;
    if (typeof o !== 'object' || o === null) return NOTHING_KEPT;
    const still = Object.entries(o.still ?? {}).filter(
      (x): x is [string, number] => num(x[1]) !== null
    );
    return {
      sinceMs: num(o.sinceMs),
      toldMs: num(o.toldMs),
      goodMs: num(o.goodMs),
      overMs: num(o.overMs),
      lowMs: num(o.lowMs),
      times: num(o.times),
      still: still.length === 0 ? null : Object.fromEntries(still),
    };
  } catch {
    return NOTHING_KEPT;
  }
}

/** What is kept; '' = nothing. */
export const keptNoGrid = (k: NoGridKept): string =>
  Object.values(k).every(x => x === null) ? '' : JSON.stringify(k);

// --- words -----------------------------------------------------------------

/** "13:20" today, else with the day. */
function whenText(
  ms: number,
  nowMs: number,
  zone: string,
  lang: TextLang
): string {
  const at = localTime(ms, zone);
  return at.date === localTime(nowMs, zone).date
    ? at.hm
    : longWhen(ms, zone, lang);
}

const nameOf = (
  m: Pick<NoGridMeter, 'name'> & { battery?: boolean },
  lang: TextLang
): string =>
  m.battery === true
    ? pick(lang, `de ${BATTERY_GRID_LABEL}`, `the ${BATTERY_GRID_LABEL_EN}`)
    : (m.name ?? pick(lang, 'de netmeter', 'the grid meter'));

/** One meter and what is wrong with it, as a part of a sentence. */
function meterText(m: NoGridMeter, lang: TextLang): string {
  const name = nameOf(m, lang);
  const w = m.w === null ? '' : ` (${wattText(m.w, lang)})`;
  switch (m.why) {
    case 'gone':
      return pick(
        lang,
        `${name} staat niet meer in Homey, of deze app mag hem niet meer zien`,
        `${name} is no longer in Homey, or this app may no longer see it`
      );
    case 'hidden':
      return pick(
        lang,
        `de app mag ${name} niet meer zien, want je deelt hem niet met deze app`,
        `Homey no longer lets the app see ${name}, because you do not share it with this app`
      );
    case 'unavailable':
      return pick(
        lang,
        `${name} is niet bereikbaar`,
        `${name} cannot be reached`
      );
    case 'no_value':
      return pick(lang, `${name} geeft geen waarde`, `${name} gives no value`);
    default:
      return pick(
        lang,
        `${name} geeft steeds dezelfde waarde${w}`,
        `${name} keeps giving the same value${w}`
      );
  }
}

/** The one message that there is no grid reading. `shave`: peaks are cut. */
export function noGridText(
  now: NoGrid,
  shave: boolean,
  nowMs: number,
  zone: string,
  lang: TextLang
): string {
  const at = whenText(now.since, nowMs, zone, lang);
  const why = firstCapital(
    listText(
      now.meters.map(m => meterText(m, lang)),
      lang
    )
  );
  const goes = now.own
    ? pick(
        lang,
        'De app gaat gewoon door met het plan voor de accu en kijkt zolang naar wat de accu zelf van de slimme meter leest.',
        'The app simply carries on with the plan for the battery, and meanwhile looks at what the battery itself reads from the smart meter.'
      )
    : pick(
        lang,
        `De app gaat gewoon door met het plan voor de accu, maar ziet nu niet of er te veel stroom uit het net komt${shave ? ', en vlakt geen pieken af' : ''}.`,
        `The app simply carries on with the plan for the battery, but it cannot see now whether too much power comes from the grid${shave ? ', and does not shave peaks' : ''}.`
      );
  const shut = now.meters.filter(m => m.why === 'hidden');
  const rest = now.meters.filter(m => m.why !== 'hidden');
  const which =
    rest.length > 0
      ? listText(
          shut.map(m => nameOf(m, lang)),
          lang
        )
      : shut.length === 1
        ? pick(lang, 'hem', 'it')
        : pick(lang, 'ze', 'them');
  const share = pick(
    lang,
    `Deel ${which} weer in Homey, ${SHARE_AT.nl}.`,
    `Share ${which} again in Homey, ${SHARE_AT.en}.`
  );
  const other = rest.every(m => m.why === 'gone')
    ? pick(
        lang,
        'Weg of vervangen? Kies een andere bij Instellen, Meters en zon. Staat hij er nog? Geef deze app dan in Homey weer toegang.',
        'Removed or replaced? Choose another one under Set up, Meters and sun. Still there? Then give this app access to it again in Homey.'
      )
    : pick(
        lang,
        'Kijk of de meter stroom en wifi heeft, of kies een andere bij Instellen, Meters en zon.',
        'Check that the meter has power and wifi, or choose another one under Set up, Meters and sun.'
      );
  const head = pick(
    lang,
    `Let op: de app heeft sinds ${at} geen netmeting.`,
    `Please note: the app has had no grid reading since ${at}.`,
    `Let op: de app tast sinds ${at} in het duister, want er is geen netmeting.`,
    `Heads up: the app has been in the dark since ${at}, for there is no grid reading.`
  );
  const soon = pick(
    lang,
    'Zodra er weer gemeten wordt, hoor je het.',
    'You will hear as soon as there is a reading again.'
  );
  const todo = [
    ...(rest.length > 0 ? [other] : []),
    ...(shut.length > 0 ? [share] : []),
  ].join(' ');
  return `${messageHead(null, lang)}${[head, `${why}.`, goes, todo, soon].join(' ')}${pick(lang, '', '', ' ⚠️', ' ⚠️')}`;
}

/**
 * There is a reading again. `meter`: the first one that works. `live`: the app
 * still steers, so it watches the grid again; in Schaduw it does not.
 */
export function gridBackText(
  meter: { name: string | null; battery?: boolean },
  sinceMs: number,
  nowMs: number,
  zone: string,
  lang: TextLang,
  live = true
): string {
  const at = whenText(sinceMs, nowMs, zone, lang);
  const name = meter.battery ? null : meter.name;
  const again = live
    ? ` ${pick(
        lang,
        'De app let weer op te veel stroom uit het net.',
        'The app watches for too much power from the grid again.'
      )}`
    : '';
  const back =
    name === null
      ? pick(
          lang,
          `Sinds ${at} is de netmeting er weer.`,
          `The grid reading has been back since ${at}.`,
          `Het licht is weer aan: sinds ${at} is er weer een netmeting.`,
          `The lights are back on: there has been a grid reading since ${at}.`
        )
      : pick(
          lang,
          `De netmeting is er weer: ${name} meet sinds ${at}.`,
          `The grid reading is back: ${name} has been measuring since ${at}.`,
          `Het licht is weer aan: ${name} meet sinds ${at}.`,
          `The lights are back on: ${name} has been measuring since ${at}.`
        );
  return `${messageHead(null, lang)}${back}${again}${pick(lang, '', '', ' 💡', ' 💡')}`;
}

/** The meters of these ids are told here, not once more as a silent device. */
export const saidHere = (now: NoGrid | null, id: string): boolean =>
  now?.meters.some(m => m.id === id) === true;
