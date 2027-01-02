import { noPlanText } from './no-plan-text';
import { type Outage, outageOf } from './outage';
import {
  PLAN_SETTINGS_KEY,
  readPlanSettings,
  withDeviceLimits,
} from './plan-settings';
import { localTime, type PlanResult } from './planner';
import type { GuessView } from './price-guess-run';
import type { PriceSummary } from './price-summary';
import type { StatusCode } from './profile-wait';
import {
  readReserveKept,
  RESERVE_KEY,
  reserveUnder,
  reserveView,
  setReserve,
  undoReserve,
  type ReserveWrite,
} from './reserve';
import {
  constraintsFor,
  readSchedule,
  SCHEDULE_KEY,
  type Schedule,
  type Strategy,
} from './schedule';
import {
  EMS_MODE_KEY,
  readEmsMode,
  readSelfMode,
  SELF_MODE_KEY,
  type EmsMode,
  type Interlock,
  type SelfMode,
} from './steer';
import { pick, type TextLang } from './text-lang';
import {
  chooseTonight,
  readTonight,
  TONIGHT_KEY,
  TONIGHT_TOP,
  tonightOver,
  tonightOverrides,
  tonightSpan,
  type Span,
  type Tonight,
  type TonightRefusal,
} from './tonight';

/**
 * 0.6.9: the card "Direct regelen" on tab Overview: charge tonight, keep
 * power for an outage, stop the app. One route (POST /ems/quick); every
 * answer has the state the card shows after it.
 *
 * Nothing here writes to the battery. A press changes a setting and asks for
 * a plan run, and that run steers as always, with its guards. The settings
 * are read again right before each change, and nothing waits between that
 * read and the write, so two presses at the same moment give one effect.
 *
 * No Homey: the settings, the plan service and the clock come from api.ts.
 */

/** What the plan service knows (`ShadowService.quickFacts`). */
export interface QuickFacts {
  /** The last plan that was made, or null. */
  plan: PlanResult | null;
  /** When it was made (ms). */
  planAt: number | null;
  /** Why the last run made none, in the language of Homey; null: it did. */
  lastError: string | null;
  /** The same as a code there are words for (`no-plan-text.ts`). */
  errorCode: StatusCode | null;
  prices: PriceSummary | null;
  /** The guess for tomorrow, or for today without prices (`price-guess.ts`). */
  guess?: () => ReadonlyArray<Pick<GuessView, 'start' | 'q'>>;
  capKwh: number;
  /** The limits of the battery (%). */
  minSocPct: number;
  maxSocPct: number;
  etaC: number;
  /** The user's own maximum charge power (W), or the device's when lower. */
  chargeW: number;
  /** See `tonight-room.ts`. */
  room: ((t: number, socPct: number) => number) | null;
  lock: Interlock;
  /** Live gives the battery its orders. */
  active: boolean;
  /** Live ended and the battery did not confirm self-consumption yet. */
  due: boolean;
  /** The battery cannot be reached now. */
  away: boolean;
  /**
   * 0.7.2: it was just added to Homey and nobody told it anything yet, so
   * what it does is not known (`TILE_UNKNOWN`).
   */
  unknown?: boolean;
  /**
   * What the battery was told last and may still hold (W, + = charging);
   * null once it was handed back (`LiveSteer.heldW`).
   */
  heldW: number | null;
  /**
   * 0.7.7: what Live has the battery do now (W, + = charging, 0 = hold, null =
   * self-consumption); absent while Live does not steer. After a write without
   * an answer the higher of the old and the new one (`LiveSteer.powerW`).
   */
  orderW?: number | null;
  /** The guard of the group may lower the charging, also without Live. */
  groupMayAct: boolean;
  /** The battery shares its group in the fuse box. */
  groupShared: boolean;
  /** 0.7.2: what the house always uses, also at night (W); null: not known. */
  baseW?: number | null;
}

export interface QuickHost {
  quickFacts(): QuickFacts;
  nowReading(): Promise<{
    at: number;
    socPct: number | null;
    batteryAway?: unknown;
  } | null>;
  kick(): void;
}

/**
 * 0.7.0: kept once "Stop de app" ended Live: { atMs }. The card then has the
 * way back to Live, also later that day, on another phone and after a restart.
 */
const STOPPED_KEY = 'emsStopped';

export interface QuickDeps {
  settings: {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
    unset?(key: string): void;
  };
  /** Null while the plan service is not there (yet). */
  host: QuickHost | null;
  zone: string;
  lang: TextLang;
  now: () => number;
}

export interface QuickTonight extends Span {
  id: string;
  date: string;
  from: string;
  to: string;
  w: number;
  /** The charge at its end (%): by the plan once it counts with it. */
  endSoc: number | null;
  /** Its hours are going on now. */
  now: boolean;
  /** The battery was charging in it already. */
  begun: boolean;
  /**
   * The app cannot steer the battery now, but it was told to charge and
   * nothing says that it stopped.
   */
  still: boolean;
  /** The blocks of the weekly schedule it goes before, in words. */
  over: string | null;
  /** Will it charge, as things are now? */
  works: boolean;
  /** If not: 'mode' (not Live), or in words. */
  why: { code: 'mode' | 'away' | 'lock' | 'plan'; text: string } | null;
}

export interface QuickView {
  /** When this was looked at (ms): the page keeps the newest. */
  atMs: number;
  mode: EmsMode;
  /** The app gives the battery its orders now. */
  steers: boolean;
  /** Live is chosen, and why it does not steer (yet); null otherwise. */
  waits: string | null;
  /** With `waits`: the battery keeps its last order meanwhile. */
  holds: boolean;
  /** The app stopped; the battery did not go back to self-consumption yet. */
  pending: boolean;
  /** 0.7.2: the app gave this battery no order yet: "Stop" leaves it alone. */
  untold?: true;
  /** 0.7.0: not Live, and "Stop de app" ended it once (`STOPPED_KEY`). */
  stopped: boolean;
  away: boolean;
  groupMayAct: boolean;
  /** What the battery does by itself: self-consumption, or Sunpura AI. */
  selfMode: SelfMode;
  /**
   * There is a card: a plan was made, or Live is on or a block is set (then
   * there is something to stop, also right after a start).
   */
  ready: boolean;
  tonight: QuickTonight | null;
  /**
   * The plan charges from the grid now: until when, and when that plan was
   * made (ms). Null while the app does not steer.
   */
  charging: { to: string; planMs: number } | null;
  reserve: {
    pct: number;
    was: number | null;
    /** 0.7.2: the question about the backup outlet (`ReserveView.ask`). */
    ask?: 'open' | 'later';
    /** 0.7.2: how long a reserve lasts in this house. */
    outage: Outage;
    /** The charge at the last plan (%), or null. */
    soc: number | null;
    /** The last plan counts with this reserve. */
    planned: boolean;
    /** When the battery holds it by that plan (ms); null: not in it. */
    reachMs: number | null;
    capKwh: number | null;
    minPct: number | null;
    /** The strategy outside the blocks, and what it does with the reserve. */
    base: Strategy;
    baseDoes: 'ignored' | 'holds' | null;
    /** The same for a block that holds now; null: no block, or it counts. */
    blockDoes: 'ignored' | 'holds' | null;
  };
}

export interface QuickPreview {
  date: string;
  from: string;
  to: string;
  w: number;
  startSoc: number;
  endSoc: number;
  kwh: number;
  eur: number | null;
  prices: 'known' | 'guessed' | 'none';
  full: boolean;
  over: string | null;
  groupShared: boolean;
  /**
   * The plan charges in this night already: from, to and the charge then.
   * Null with `noPlan` as well: the plan of before is not carried out.
   */
  plan: { from: string; to: string; socPct: number } | null;
  /** The app cannot make a plan now, in words: then it charges only later. */
  noPlan: string | null;
}

export type QuickError =
  | 'invalid'
  | 'unavailable'
  | 'mode'
  | 'starting'
  | 'lock'
  | 'battery'
  | TonightRefusal
  | 'other_hours'
  | 'changed'
  | 'nothing'
  | 'not_kept';

export type QuickAnswer =
  | { ok: true; state: QuickView; preview?: QuickPreview }
  | {
      ok: false;
      error: QuickError;
      why: string;
      state: QuickView;
      /** With 'other_hours': what it is now, to ask again. */
      preview?: QuickPreview;
    };

const Q = 900_000;

const scheduleOf = (d: QuickDeps): Schedule =>
  readSchedule(d.settings.get(SCHEDULE_KEY), d.lang).schedule;

const modeOf = (d: QuickDeps): EmsMode =>
  readEmsMode(d.settings.get(EMS_MODE_KEY));

/** The stored block, while it counts. */
function tonightOf(d: QuickDeps): Tonight | null {
  const t = readTonight(d.settings.get(TONIGHT_KEY));
  return t === null || tonightOver(t, d.now(), d.zone) ? null : t;
}

/**
 * The app has no plan to steer by: the last run failed, or the plan it made
 * is empty (hardly any prices left). Live then leaves the battery to itself.
 */
const planFails = (f: QuickFacts): boolean =>
  f.lastError !== null || f.plan?.safe === true;

const noPlanWhy = (f: QuickFacts, lang: TextLang): string =>
  noPlanText(
    f.lastError === null && /horizon|prijs/.test(f.plan?.reason ?? '')
      ? 'no_prices'
      : f.errorCode,
    lang
  );

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const reasonsText = (lock: Interlock, lang: TextLang): string =>
  lock.reasons.length > 0
    ? `${capital(lock.reasons.join('; '))}.`
    : pick(
        lang,
        'De app start nog op. Dat duurt enkele minuten.',
        'The app is still starting. That takes a few minutes.'
      );

const awayText = (lang: TextLang): string =>
  pick(
    lang,
    'De accu is nu niet verbonden.',
    'The battery is not connected now.'
  );

/** The charge at the end of the block in the plan that counts with it. */
function plannedEnd(f: QuickFacts, t: Tonight, span: Span): number | null {
  if (f.plan === null || f.planAt === null || f.planAt <= t.atMs) return null;
  const row = f.plan.rows.find(r => r.t === span.endMs - Q);
  return row?.a === `G${t.w}` ? Math.round(row.soc) : null;
}

function tonightView(
  d: QuickDeps,
  f: QuickFacts | null,
  mode: EmsMode
): QuickTonight | null {
  const t = tonightOf(d);
  const span = t === null ? null : tonightSpan(t, d.zone);
  if (t === null || span === null) return null;
  const { lang } = d;
  let why: QuickTonight['why'] = null;
  if (mode !== 'live') {
    why = {
      code: 'mode',
      text: pick(
        lang,
        'De app stuurt de accu nu niet.',
        'The app is not steering the battery now.'
      ),
    };
  } else if (f === null || f.away) {
    why = { code: 'away', text: awayText(lang) };
  } else if (!f.lock.ok) {
    why = { code: 'lock', text: reasonsText(f.lock, lang) };
  } else if (planFails(f)) {
    why = { code: 'plan', text: noPlanWhy(f, lang) };
  }
  const now = d.now();
  // One that is over is no block any more (`tonightOf`).
  const inside = now >= span.startMs;
  return {
    id: t.id,
    date: t.block.date,
    from: t.block.from,
    to: t.block.to,
    w: t.w,
    endSoc: (f === null ? null : plannedEnd(f, t, span)) ?? t.endSoc,
    startMs: span.startMs,
    endMs: span.endMs,
    now: inside,
    begun: t.begun === 1,
    still: inside && mode === 'live' && why !== null && (f?.heldW ?? 0) > 0,
    over: tonightOverrides(scheduleOf(d), span, d.zone, lang),
    works: why === null,
    why,
  };
}

/** It was not handed back (or that is not known yet, right at a start). */
const holdsOrder = (f: QuickFacts | null): boolean =>
  f === null || f.heldW !== null;

/** What the battery does until the app steers again; '' while not known. */
const untilThen = (f: QuickFacts | null, lang: TextLang): string =>
  f === null
    ? ''
    : holdsOrder(f)
      ? pick(
          lang,
          ' Tot dan volgt de accu nog zijn laatste opdracht.',
          ' Until then the battery still follows its last command.'
        )
      : f.unknown === true
        ? pick(
            lang,
            ' Tot dan blijft de accu doen wat hij nu doet.',
            ' Until then the battery goes on with what it does now.'
          )
        : pick(
            lang,
            ' Tot dan regelt de accu het zelf.',
            ' Until then the battery runs itself.'
          );

/** Until when the plan charges from the grid now; null: it does not. */
function chargingNow(
  f: QuickFacts,
  now: number,
  zone: string
): QuickView['charging'] {
  const rows = f.plan?.rows ?? [];
  let i = rows.findIndex(r => r.t === now - (now % Q));
  if (f.planAt === null || i < 0) return null;
  let to: number | null = null;
  // 0.6.9: up to where the battery is full.
  while (/^G\d/.test(rows[i]?.a ?? '') && rows[i]!.f !== 1)
    to = rows[i++]!.t + Q;
  return to === null ? null : { to: localTime(to, zone).hm, planMs: f.planAt };
}

/** The state of the card. */
export function quickView(d: QuickDeps): QuickView {
  const mode = modeOf(d);
  const f = d.host?.quickFacts() ?? null;
  const schedule = scheduleOf(d);
  const now = d.now();
  // The block that holds now, apart from the one of "Laad vannacht".
  const held = constraintsFor(
    { base: 'ems', blocks: schedule.blocks },
    now - (now % Q),
    1,
    d.zone
  )[0];
  const steers =
    mode === 'live' &&
    f !== null &&
    f.active &&
    !f.away &&
    f.lock.ok &&
    !planFails(f);
  const { lang } = d;
  let waits: string | null = null;
  if (mode === 'live' && !steers) {
    const first = f === null || (f.plan === null && !planFails(f));
    if (first) {
      waits =
        pick(
          lang,
          'De app start nog op. Het eerste plan komt binnen enkele minuten.',
          'The app is still starting. The first plan comes within a few minutes.'
        ) + untilThen(f, lang);
      // 0.7.2: none in Homey is something else than one out of reach.
    } else if (f.errorCode === 'no_battery') waits = noPlanWhy(f, lang);
    else if (f.away) waits = awayText(lang);
    else if (!f.lock.ok) waits = reasonsText(f.lock, lang);
    else if (planFails(f)) waits = noPlanWhy(f, lang) + untilThen(f, lang);
    else {
      waits = pick(
        lang,
        'De app begint bij het volgende plan te sturen.',
        'The app begins to steer at its next plan.'
      );
    }
  }
  const tonight = tonightView(d, f, mode);
  const reserve = reserveView(
    d.settings.get(PLAN_SETTINGS_KEY),
    d.settings.get(RESERVE_KEY)
  );
  // Not a plan from before the reserve was changed.
  const setMs = readReserveKept(d.settings.get(RESERVE_KEY))?.atMs ?? 0;
  const planned =
    f !== null && f.planAt !== null && !planFails(f) && f.planAt > setMs;
  const reach = planned
    ? f.plan?.rows.find(r => r.soc >= reserve.pct - 0.5)
    : undefined;
  return {
    atMs: now,
    mode,
    steers,
    waits,
    holds: waits !== null && holdsOrder(f),
    pending: mode !== 'live' && f !== null && (f.active || f.due),
    ...(f?.unknown === true && !f.active && !f.due ? { untold: true } : {}),
    stopped: mode !== 'live' && !!d.settings.get(STOPPED_KEY),
    away: f?.away ?? false,
    groupMayAct: f?.groupMayAct ?? false,
    selfMode: readSelfMode(d.settings.get(SELF_MODE_KEY)),
    ready:
      (f !== null && f.plan !== null) || mode === 'live' || tonight !== null,
    tonight,
    charging: steers ? chargingNow(f, now, d.zone) : null,
    reserve: {
      ...reserve,
      outage: outageOf(
        withDeviceLimits(
          readPlanSettings(d.settings.get(PLAN_SETTINGS_KEY)).values,
          f?.minSocPct ?? null,
          null
        ),
        f?.baseW ?? null
      ),
      soc: f?.plan?.inp.soc ?? null,
      planned,
      reachMs: reach === undefined ? null : reach.t + Q,
      capKwh: f === null || f.plan === null ? null : f.capKwh,
      minPct: f === null || f.plan === null ? null : f.minSocPct,
      base: schedule.base,
      baseDoes: reserveUnder(schedule.base),
      blockDoes: held?.kind === 'strategy' ? reserveUnder(held.strategy) : null,
    },
  };
}

/** Every price that is known, per quarter: today and tomorrow, or the plan's. */
export function quarterPrices(
  f: Pick<QuickFacts, 'prices' | 'plan'>
): Array<{ t: number; p: number }> {
  const out: Array<{ t: number; p: number }> = [];
  const len = (f.prices?.intervalMin ?? 0) * 60_000;
  if (len >= Q) {
    for (const day of f.prices!.days) {
      day.q.forEach((p, i) => {
        for (let k = 0; k * Q < len; k++) {
          out.push({ t: day.start + (day.at?.[i] ?? i) * len + k * Q, p });
        }
      });
    }
  }
  return out.length > 0
    ? out
    : (f.plan?.rows ?? [])
        .filter(r => r.g !== 1)
        .map(r => ({ t: r.t, p: r.p }));
}

/** The guessed price of quarter t, or null. */
export function guessAt(
  f: Pick<QuickFacts, 'guess'>
): (t: number) => number | null {
  const days = f.guess?.() ?? [];
  return t => {
    for (const g of days) {
      const p = g.q[(t - g.start) / Q];
      if (p !== undefined) return p;
    }
    return null;
  };
}

/** What the plan charges from the grid in the night around the window. */
function planCharges(
  plan: PlanResult,
  span: Span,
  zone: string
): QuickPreview['plan'] {
  const near = plan.rows.filter(
    r =>
      r.t >= span.startMs - 9 * 3_600_000 &&
      r.t < span.endMs + 9 * 3_600_000 &&
      /^G\d/.test(r.a) &&
      r.f !== 1 // full: the plan charges nothing then (0.6.9)
  );
  // In the night itself: 22:00–07:00, as the window.
  const night = near.filter(r => {
    const { hm } = localTime(r.t, zone);
    return hm >= '22:00' || hm < '07:00';
  });
  if (night.length === 0) return null;
  return {
    from: localTime(night[0]!.t, zone).hm,
    to: localTime(night.at(-1)!.t + Q, zone).hm,
    socPct: Math.round(night.at(-1)!.soc),
  };
}

const REFUSALS: Record<TonightRefusal, [string, string]> = {
  soc_unknown: [
    'De app weet nu niet hoe vol de accu is. Probeer het over een paar minuten opnieuw.',
    'The app does not know how full the battery is now. Try again in a few minutes.',
  ],
  soc_old: [
    'De gegevens van de accu zijn te oud. Probeer het over een paar minuten opnieuw.',
    'The battery’s data is too old. Try again in a few minutes.',
  ],
  full: [
    'De accu is al vol en blijft dat tot vannacht. Laden is niet nodig.',
    'The battery is already full and will still be full tonight. There is no need to charge.',
  ],
  no_time: [
    'De accu kan vannacht niet laden: de kou, je groep in de meterkast of je eigen grens voor het net laat geen ruimte.',
    'The battery cannot charge tonight: the cold, your circuit in the fuse box or your own limit for the grid leaves no room.',
  ],
  no_window: [
    'Vannacht wordt de klok verzet en de app vindt geen tijd die zeker klopt. Probeer het morgen opnieuw.',
    'The clock changes tonight, and the app cannot find a time that is sure to be right. Try again tomorrow.',
  ],
};

type No = { error: QuickError; why: string };

/** The hours for this night, worked out now; or why not. */
async function windowNow(d: QuickDeps): Promise<
  | No
  | {
      choice: Extract<ReturnType<typeof chooseTonight>, { ok: true }>;
      facts: QuickFacts;
    }
> {
  const { lang, host } = d;
  const mayNot = (): No | QuickFacts => {
    if (modeOf(d) !== 'live') {
      return {
        error: 'mode',
        why: pick(
          lang,
          'De app stuurt de accu nu niet. Laad vannacht zou nu niets doen. Zet eerst Live aan op tab Sturing.',
          'The app is not steering the battery now. Charge tonight would do nothing now. First switch on Live on the Steering tab.'
        ),
      };
    }
    const f = host?.quickFacts() ?? null;
    if (f === null || f.plan === null) {
      return {
        error: 'starting',
        why:
          f !== null && planFails(f)
            ? noPlanWhy(f, lang)
            : pick(
                lang,
                'De app heeft nog geen plan gemaakt. Dat komt meestal binnen enkele minuten. Probeer het dan opnieuw.',
                'The app has made no plan yet. That usually comes within a few minutes. Try again then.'
              ),
      };
    }
    if (f.away) return { error: 'battery', why: awayText(lang) };
    if (!f.lock.ok) {
      return {
        error: 'lock',
        why:
          pick(
            lang,
            'De app kan de accu nu niet sturen. ',
            'The app cannot steer the battery now. '
          ) + reasonsText(f.lock, lang),
      };
    }
    return f;
  };
  const before = mayNot();
  if ('error' in before) return before;
  // Homey did not answer: said below.
  const read = await host!.nowReading().catch(() => null);
  // The reading took a moment: the app may have stopped meanwhile.
  const f = mayNot();
  if ('error' in f) return f;
  if (read === null || read.batteryAway !== undefined) {
    return {
      error: 'battery',
      why: pick(
        lang,
        'De app kan de accu nu niet uitlezen. Probeer het over een paar minuten opnieuw.',
        'The app cannot read the battery now. Try again in a few minutes.'
      ),
    };
  }
  const now = d.now();
  const rows = new Map(f.plan!.rows.map(r => [r.t, r.soc]));
  const lastT = f.plan!.rows.at(-1)?.t ?? null;
  const choice = chooseTonight({
    nowMs: now,
    zone: d.zone,
    prices: quarterPrices(f),
    guess: guessAt(f),
    socPct: read.socPct,
    socAgeMs: now - read.at,
    socAt: t =>
      rows.get(t - Q) ??
      (lastT !== null && t > lastT ? (rows.get(lastT) ?? null) : null),
    capKwh: f.capKwh,
    minSocPct: f.minSocPct,
    maxSocPct: f.maxSocPct,
    etaC: f.etaC,
    chargeW: f.chargeW,
    nearFull: TONIGHT_TOP,
    ...(f.room === null ? {} : { capW: f.room }),
  });
  return choice.ok
    ? { choice, facts: f }
    : { error: choice.why, why: pick(lang, ...REFUSALS[choice.why]) };
}

type Hours = Exclude<Awaited<ReturnType<typeof windowNow>>, No>;

function shownOf(d: QuickDeps, r: Hours): QuickPreview {
  const { choice: c, facts } = r;
  return {
    date: c.block.date,
    from: c.block.from,
    to: c.block.to,
    w: c.w,
    startSoc: c.startSoc,
    endSoc: c.endSoc,
    kwh: c.kwh,
    eur: c.eur,
    prices: c.prices,
    full: c.full,
    over: tonightOverrides(scheduleOf(d), c, d.zone, d.lang),
    groupShared: facts.groupShared,
    plan: planFails(facts) ? null : planCharges(facts.plan!, c, d.zone),
    noPlan: planFails(facts) ? noPlanWhy(facts, d.lang) : null,
  };
}

async function preview(d: QuickDeps): Promise<QuickPreview | No> {
  const r = await windowNow(d);
  return 'error' in r ? r : shownOf(d, r);
}

/** `seen`: the hours that stood in the panel when "yes" was pressed. */
async function charge(
  d: QuickDeps,
  seen: Record<string, unknown>
): Promise<No | (No & { preview: QuickPreview }) | null> {
  if (tonightOf(d) !== null) return null; // set already: one press or two
  const r = await windowNow(d);
  if ('error' in r) return r;
  // The other press was first while the battery was read.
  if (tonightOf(d) !== null) return null;
  const { block, w, endSoc } = r.choice;
  // The prices or the charge changed since: "yes" was said to other hours.
  if (
    seen.from !== undefined &&
    (seen.date !== block.date ||
      seen.from !== block.from ||
      seen.to !== block.to)
  ) {
    return {
      error: 'other_hours',
      why: pick(
        d.lang,
        'De tijden zijn intussen veranderd. Kijk hieronder of het zo ook goed is.',
        'The times have changed meanwhile. See below whether this is right too.'
      ),
      preview: shownOf(d, r),
    };
  }
  const atMs = d.now();
  const t: Tonight = { id: `n${atMs.toString(36)}`, block, atMs, w, endSoc };
  d.settings.set(TONIGHT_KEY, t);
  d.host!.kick();
  return null;
}

const changed = (lang: TextLang): No => ({
  error: 'changed',
  why: pick(
    lang,
    'Dit is intussen veranderd. Hieronder staat hoe het nu is.',
    'This has changed meanwhile. Below is how it is now.'
  ),
});

function clear(d: QuickDeps, key: string): void {
  if (d.settings.unset) d.settings.unset(key);
  else d.settings.set(key, null);
}

function chargeUndo(d: QuickDeps, id: unknown): No | null {
  const t = tonightOf(d);
  if (t === null) return null; // gone already
  if (id !== t.id) return changed(d.lang);
  clear(d, TONIGHT_KEY);
  d.host?.kick();
  return null;
}

function keepReserve(d: QuickDeps, w: ReserveWrite | null, no: No): No | null {
  if (w === null) return no;
  // What it was first: a break in between leaves no "back" that is wrong,
  // because that is only offered while the reserve is what it set.
  if (w.kept !== null) d.settings.set(RESERVE_KEY, w.kept);
  if (w.plan === null) clear(d, PLAN_SETTINGS_KEY);
  else d.settings.set(PLAN_SETTINGS_KEY, w.plan);
  if (w.kept === null && readReserveKept(d.settings.get(RESERVE_KEY))) {
    clear(d, RESERVE_KEY);
  }
  d.host?.kick();
  return null;
}

/** Stop: the app watches on and steers nothing; the run hands back. */
function stop(d: QuickDeps): void {
  const live = modeOf(d) === 'live';
  if (live) d.settings.set(EMS_MODE_KEY, 'shadow');
  d.host?.kick();
  // Live chosen again tonight must not charge by a button that was pressed
  // before the stop. After the switch: that one counts most, and once it is
  // saved the app has stopped, also when this fails.
  try {
    if (d.settings.get(TONIGHT_KEY) != null) clear(d, TONIGHT_KEY);
    if (live) d.settings.set(STOPPED_KEY, { atMs: d.now() });
  } catch (error) {
    if (!live) throw error;
  }
}

/** One press, or a look ('state'). */
export async function quickDo(
  d: QuickDeps,
  body: unknown
): Promise<QuickAnswer> {
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<
    string,
    unknown
  >;
  const { lang } = d;
  const invalid: No = {
    error: 'invalid',
    why: pick(lang, 'Dat kan niet.', 'That is not possible.'),
  };
  let no: No | null = null;
  let shown: QuickPreview | undefined;
  try {
    switch (b.do) {
      case 'state':
        break;
      case 'charge_preview': {
        const p = tonightOf(d) === null ? await preview(d) : null;
        if (p !== null && 'error' in p) no = p;
        else if (p !== null) shown = p;
        break;
      }
      case 'charge':
        {
          const r = await charge(d, b);
          no = r;
          if (r !== null && 'preview' in r) shown = r.preview;
        }
        break;
      case 'charge_undo':
        no = chargeUndo(d, b.id);
        break;
      case 'reserve':
        no = keepReserve(
          d,
          setReserve(
            d.settings.get(PLAN_SETTINGS_KEY),
            d.settings.get(RESERVE_KEY),
            b.pct,
            d.now(),
            b.fixed === true
          ),
          {
            error: 'invalid',
            why: pick(
              lang,
              'Vul een heel getal in van 0 tot en met 100.',
              'Fill in a whole number from 0 up to 100.'
            ),
          }
        );
        break;
      case 'reserve_undo':
        no = keepReserve(
          d,
          undoReserve(
            d.settings.get(PLAN_SETTINGS_KEY),
            d.settings.get(RESERVE_KEY),
            b.was
          ),
          changed(lang)
        );
        break;
      case 'stop':
        stop(d);
        break;
      default:
        no = invalid;
    }
  } catch {
    no = {
      error: 'not_kept',
      why: pick(
        lang,
        'Homey kon dit niet opslaan. Probeer het opnieuw.',
        'Homey could not save this. Try again.'
      ),
    };
  }
  const state = quickView(d);
  const more = shown === undefined ? {} : { preview: shown };
  return no === null
    ? { ok: true, state, ...more }
    : { ok: false, error: no.error, why: no.why, state, ...more };
}
