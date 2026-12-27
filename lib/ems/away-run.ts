import type { ApplianceView } from './appliances';
import {
  awayAt,
  awayUntil,
  awayLoad,
  awayLoadFor,
  awaySlots,
  backHomeStep,
  emptyDays,
  emptyHint,
  measuredAway,
  pastKey,
  plugExtra,
  readAway,
  addDays,
  type AwayError,
  type AwayLoad,
  type AwayPeriod,
  type AwaySettings,
  type BackState,
  type EmptyDay,
  type MeasuredAway,
} from './away';
import {
  awayDay,
  awayEndedText,
  awayStartedText,
  awayStatusText,
  awayWhen,
  backHomeText,
  deadMeterText,
  emptyHintText,
  type AwayLang,
} from './away-text';
import type { DayLoad } from './learner';
import { readSent } from './messages';
import { localTime, type ConsumptionProfile } from './planner';

/**
 * 0.5.6: "Niet thuis" in the shadow run: the glue between the pure
 * module (`away.ts`) and the run (`shadow.ts` only calls this). It keeps
 * what one run worked out for the next step and for the page: the periods,
 * which finished quarters were away (for the learner), what the house used
 * meanwhile, the away level, and the two messages.
 *
 * No Homey and no clock of its own; the database only through the two meta
 * values it is handed.
 */

const HOUR = 3_600_000;
const DAY = 86_400_000;
/** The learner reads maxDays + 2 days back (28 + 2), with a margin. */
const LEARN_BACK_MS = 32 * DAY;
/** How long "the page did this" counts for the next change. */
const BY_MS = 10 * 60_000;
/** A period that begins within this time shows on Overzicht already. */
const SOON_MS = 24 * HOUR;
/** The meta value with the last state the flow triggers were fired for. */
export const AWAY_STATE_META = 'awayState';

/** `status.away`: what the plan counts with, for the page and its chart. */
export interface AwayView {
  on: boolean;
  /** The running and the coming periods: [fromMs, untilMs | null]. */
  spans: Array<[number, number | null]>;
  /** The house load of an empty house per hour of the day (W). */
  hourW: number[];
  meanW: number;
  kwhDay: number;
  source: AwayLoad['source'];
  /** The line for Overzicht and above the plan; null when none applies. */
  text: string | null;
}

/** On or off changed: for the flow triggers and the message. */
export interface AwayChange {
  on: boolean;
  /** On: the end ("zo 27-12 20:00"), '' without one. */
  until: string;
  /** Off: how long it was on (hours, one decimal). */
  hours: number;
  text: string;
}

interface LocalMoment {
  date: string;
  time: string;
}

export interface AwayPeriodView {
  fromMs: number;
  untilMs: number | null;
  from: LocalMoment;
  until: LocalMoment | null;
  fromText: string;
  untilText: string | null;
  src: AwayPeriod['src'];
}

/** The answer of GET and POST /away. */
export interface AwayDetails {
  /** A plan run has worked out the away level (`load`, `plugs`, `hints`). */
  ready: boolean;
  on: boolean;
  period: AwayPeriodView | null;
  planned: AwayPeriodView[];
  /** The last ended periods, newest first (a day marked "was away" too). */
  past: AwayPeriodView[];
  load: AwayLoad | null;
  /** What the profile expects on an ordinary day (kWh). */
  normalKwhDay: number | null;
  /** The plugs that only explain the house load: tick what stays on. */
  plugs: Array<{ id: string; name: string; extraW: number; kept: boolean }>;
  manualW: number | null;
  /** What was measured while away, when there is any. */
  measured: { days: number; quarters: number; meanW: number | null } | null;
  /** Finished days that looked empty and are not answered yet. */
  hints: Array<{ date: string; dayText: string; meanW: number }>;
  zone: string;
  nowLocal: LocalMoment;
  error?: AwayError;
}

interface MetaStore {
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
}

type IsAway = (date: string, slot: number) => boolean;

const local = (ms: number, zone: string): LocalMoment => {
  const L = localTime(ms, zone);
  return { date: L.date, time: L.hm };
};

function periodView(
  p: AwayPeriod,
  zone: string,
  lang: AwayLang
): AwayPeriodView {
  return {
    fromMs: p.fromMs,
    untilMs: p.untilMs,
    from: local(p.fromMs, zone),
    until: p.untilMs === null ? null : local(p.untilMs, zone),
    fromText: awayWhen(p.fromMs, zone, lang),
    untilText: p.untilMs === null ? null : awayWhen(p.untilMs, zone, lang),
    src: p.src,
  };
}

/** kWh of an ordinary day in the profile (5 working days, 2 weekend days). */
export function normalKwhDay(profile: ConsumptionProfile): number | null {
  const day = (list: ReadonlyArray<number | null>): number | null => {
    const known = list.filter((x): x is number => x !== null);
    if (known.length === 0) return null;
    const mean = known.reduce((t, x) => t + x, 0) / known.length;
    return (list.reduce<number>((t, x) => t + (x ?? mean), 0) * 0.25) / 1000;
  };
  const w = day(profile.werkdag);
  const e = day(profile.weekend);
  if (w === null && e === null) return null;
  const kwh = w === null ? e! : e === null ? w : (5 * w + 2 * e) / 7;
  return Math.round(kwh * 10) / 10;
}

/**
 * Review (safety-3): two flows that switch Not at home on and off in a
 * loop ("when it went on, switch it off" and the other way round) made a
 * plan run, a trigger and a timeline message every few seconds, without
 * end. Flow cards may change Not at home at most this often in this time;
 * the next card fails with a sentence that says why, and because the
 * trigger fires only after a change, the loop ends there. Coming and going
 * a few times in a row stays possible. The page is not counted.
 */
export const FLOW_CHANGES_MAX = 4;
export const FLOW_CHANGES_MS = 10 * 60_000;

export class AwayFlowLimit {
  private at: number[] = [];

  /**
   * A flow card is about to change the setting from `before` to `after`:
   * false = refuse it. Only on <-> off counts: a later end time fires no
   * trigger, so it cannot keep a loop going.
   */
  allows(before: AwaySettings, after: AwaySettings, nowMs: number): boolean {
    if ((awayAt(before, nowMs) !== null) === (awayAt(after, nowMs) !== null)) {
      return true;
    }
    this.at = this.at.filter(t => t <= nowMs && nowMs - t < FLOW_CHANGES_MS);
    if (this.at.length >= FLOW_CHANGES_MAX) return false;
    this.at.push(nowMs);
    return true;
  }
}

/** The error of the flow card that is refused. */
export function flowLimitText(lang: AwayLang): string {
  const min = FLOW_CHANGES_MS / 60_000;
  return lang === 'nl'
    ? `Niet thuis is door flows al ${FLOW_CHANGES_MAX} keer omgezet in ${min} minuten; deze kaart doet nu niets. Kijk of twee flows elkaar aan- en uitzetten.`
    : `Flows changed Not at home ${FLOW_CHANGES_MAX} times in ${min} minutes already; this card does nothing now. Check for two flows that switch each other on and off.`;
}

export class AwayRun {
  private settings: AwaySettings = readAway(null, 0);
  private key: string | undefined;
  private slots: { id: string; fn: IsAway | undefined } | null = null;
  private isAway: IsAway | undefined;
  private measured: {
    days: readonly DayLoad[];
    id: string;
    value: MeasuredAway | null;
  } | null = null;
  /** What the last plan run counted with, for the page. */
  private seen: {
    profile: ConsumptionProfile;
    baseW: number | null;
    views: readonly ApplianceView[];
    days: readonly DayLoad[];
    houseMaxW: number;
  } | null = null;
  private load: AwayLoad | null = null;
  private back: BackState | null = null;
  private by: { src: 'page' | 'flow'; atMs: number } | null = null;
  private shown: AwayView | null = null;

  constructor(private readonly onError: (what: string, e: unknown) => void) {}

  /** `status.away` of the last plan run. */
  get view(): AwayView | null {
    return this.shown;
  }

  /** Who asked for the change that comes now (the page gets no message). */
  noteBy(src: 'page' | 'flow', nowMs: number): void {
    this.by = { src, atMs: nowMs };
  }

  private isAwayFor(
    s: AwaySettings,
    key: string,
    nowMs: number,
    zone: string
  ): IsAway | undefined {
    if (s.periods.length === 0) return undefined;
    const id = `${key}|${localTime(nowMs, zone).date}|${zone}`;
    if (this.slots === null || this.slots.id !== id) {
      this.slots = {
        id,
        fn: awaySlots(s, nowMs - LEARN_BACK_MS, nowMs, zone),
      };
    }
    return this.slots.fn;
  }

  /**
   * The start of a run: the periods of now. `relearn` = the away quarters
   * of finished days changed (a day marked afterwards, a period that
   * began earlier): the profile is learned again in this run. And when
   * Not at home went on or off since the last run: the flow trigger, and a
   * message unless the page did it. After a restart the last state comes
   * from the database, so nothing fires for a state that did not change.
   */
  begin(i: {
    raw: unknown;
    nowMs: number;
    zone: string;
    lang: AwayLang;
    store: MetaStore | null;
    changed?: (c: AwayChange) => void;
    message?: (text: string) => void;
  }): { isAway: IsAway | undefined; relearn: boolean } {
    try {
      const s = readAway(i.raw, i.nowMs);
      const key = pastKey(s, i.nowMs, i.zone);
      const relearn = this.key !== undefined && key !== this.key;
      this.key = key;
      this.settings = s;
      const isAway = this.isAwayFor(s, key, i.nowMs, i.zone);
      this.isAway = isAway;
      const by = this.by;
      this.by = null;
      if (i.store !== null) {
        const c = this.changeOf(s, i.nowMs, i.zone, i.lang, i.store);
        if (c !== null) {
          i.changed?.(c);
          const page =
            by !== null && by.src === 'page' && i.nowMs - by.atMs <= BY_MS;
          if (!page) i.message?.(c.text);
        }
      }
      return { isAway, relearn };
    } catch (error) {
      this.onError('begin', error);
      return { isAway: undefined, relearn: false };
    }
  }

  private changeOf(
    s: AwaySettings,
    nowMs: number,
    zone: string,
    lang: AwayLang,
    store: MetaStore
  ): AwayChange | null {
    const p = awayAt(s, nowMs);
    let prev: { on?: unknown; fromMs?: unknown } | null = null;
    try {
      const v = JSON.parse(store.getMeta(AWAY_STATE_META) ?? 'null') as unknown;
      if (typeof v === 'object' && v !== null) prev = v;
    } catch {
      prev = null;
    }
    const keep = (): void =>
      store.setMeta(
        AWAY_STATE_META,
        JSON.stringify(
          p === null ? { on: false } : { on: true, fromMs: p.fromMs }
        )
      );
    if (prev === null || typeof prev.on !== 'boolean') {
      // Never seen before (or after an update): no trigger, unless on.
      if (p !== null || prev !== null) keep();
      if (p === null) return null;
    } else if (prev.on === (p !== null)) {
      if (p !== null && prev.fromMs !== p.fromMs) keep();
      return null;
    } else {
      keep();
    }
    if (p !== null) {
      // The end of the whole away time: periods may follow on each other.
      const untilMs = awayUntil(s, nowMs) ?? null;
      const untilText = untilMs === null ? null : awayWhen(untilMs, zone, lang);
      const w =
        this.load === null
          ? null
          : (this.load.hourW[localTime(nowMs, zone).slot >> 2] ?? null);
      return {
        on: true,
        until: untilText ?? '',
        hours: 0,
        text: awayStartedText({ untilText, w }, lang),
      };
    }
    const fromMs = typeof prev?.fromMs === 'number' ? prev.fromMs : nowMs;
    const ended = s.periods.find(x => x.fromMs === fromMs);
    const endMs =
      ended && ended.untilMs !== null && ended.untilMs <= nowMs
        ? ended.untilMs
        : nowMs;
    return {
      on: false,
      until: '',
      hours: Math.max(0, Math.round(((endMs - fromMs) / HOUR) * 10) / 10),
      text: awayEndedText({}, lang),
    };
  }

  private measuredFor(
    days: readonly DayLoad[],
    isAway: IsAway | undefined,
    today: string,
    houseMaxW: number
  ): MeasuredAway | null {
    if (isAway === undefined) return null;
    const id = this.slots?.id ?? '';
    if (
      this.measured === null ||
      this.measured.days !== days ||
      this.measured.id !== id
    ) {
      this.measured = {
        days,
        id,
        value: measuredAway(days, isAway, today, houseMaxW),
      };
    }
    return this.measured.value;
  }

  private loadFor(s: AwaySettings, measured: MeasuredAway | null): AwayLoad {
    const seen = this.seen!;
    const keep = new Set(s.keepOn);
    return awayLoad({
      baseW: seen.baseW,
      profile: seen.profile,
      keepOn: seen.views
        .filter(
          v =>
            v.role === 'fixed' &&
            v.parent === null &&
            v.hours !== null &&
            keep.has(v.id)
        )
        .map(v => ({ id: v.id, name: v.name, hours: v.hours! })),
      manualW: s.manualW,
      measured,
    });
  }

  /**
   * After learning: the away level, and for the planner per quarter the
   * load to expect instead of the profile; undefined when no quarter of
   * the horizon is away (then the plan is what it was without this).
   */
  plan(i: {
    nowMs: number;
    startMs: number;
    n: number;
    zone: string;
    lang: AwayLang;
    days: readonly DayLoad[];
    profile: ConsumptionProfile;
    baseW: number | null;
    views: readonly ApplianceView[];
    houseMaxW: number;
  }): Array<number | null> | undefined {
    try {
      const s = this.settings;
      this.seen = {
        profile: i.profile,
        baseW: i.baseW,
        views: i.views,
        days: i.days,
        houseMaxW: i.houseMaxW,
      };
      const today = localTime(i.nowMs, i.zone).date;
      const load = this.loadFor(
        s,
        this.measuredFor(i.days, this.isAway, today, i.houseMaxW)
      );
      this.load = load;
      const spans = s.periods
        .filter(p => p.untilMs === null || p.untilMs > i.nowMs)
        .slice(0, 10);
      if (spans.length === 0) {
        this.shown = null;
        return undefined;
      }
      const first = spans[0]!;
      const on = first.fromMs <= i.nowMs;
      const untilMs = on ? (awayUntil(s, i.nowMs) ?? null) : first.untilMs;
      this.shown = {
        on,
        spans: spans.map(p => [p.fromMs, p.untilMs]),
        hourW: load.hourW,
        meanW: load.meanW,
        kwhDay: load.kwhDay,
        source: load.source,
        text:
          on || first.fromMs - i.nowMs <= SOON_MS
            ? awayStatusText(
                {
                  on,
                  fromText: awayWhen(first.fromMs, i.zone, i.lang),
                  untilText:
                    untilMs === null ? null : awayWhen(untilMs, i.zone, i.lang),
                },
                i.lang
              )
            : null,
      };
      return awayLoadFor(s, load, i.startMs, i.n, i.zone);
    } catch (error) {
      this.onError('plan', error);
      this.shown = null;
      return undefined;
    }
  }

  /**
   * The two messages of kind 'away': from `hintHour` on, once a day, that
   * yesterday looked empty; and that someone seems home while Not at home
   * is still on. What was sent when is kept with the other messages
   * (`SentState.awayHint`, `awayBack`). Nothing is switched.
   */
  async messages(i: {
    nowMs: number;
    zone: string;
    lang: AwayLang;
    houseNowW: number | null;
    runBusy: boolean;
    hintHour: number;
    getSent: () => string | null;
    setSent: (value: string) => void;
    /** `kind`: absent = a message of this module ('away'). */
    send: (text: string, kind?: 'problem') => Promise<void> | void;
  }): Promise<void> {
    try {
      const seen = this.seen;
      if (seen === null) return;
      const s = this.settings;
      const L = localTime(i.nowMs, i.zone);
      const period = awayAt(s, i.nowMs);
      const sentBefore = readSent(i.getSent());
      let hint: EmptyDay | null = null;
      if (period === null && Number(L.hm.slice(0, 2)) >= i.hintHour) {
        hint = emptyHint(
          seen.days,
          s,
          seen.baseW,
          this.isAway,
          sentBefore.awayHint,
          L.date
        );
      }
      this.back ??= {
        aboveSinceMs: null,
        sentDate: sentBefore.awayBack ?? null,
      };
      const step = backHomeStep(this.back, {
        nowMs: i.nowMs,
        date: L.date,
        period,
        houseNowW: i.houseNowW,
        awayW: this.load?.hourW[L.slot >> 2] ?? 0,
        runBusy: i.runBusy,
      });
      this.back = step.state;
      if (hint === null && !step.due) return;
      if (hint !== null) {
        const said = { ...hint, yesterday: hint.date === addDays(L.date, -1) };
        if (hint.dead) await i.send(deadMeterText(said, i.lang), 'problem');
        else await i.send(emptyHintText(said, i.lang));
      }
      if (step.due && period !== null) {
        await i.send(
          backHomeText(
            {
              houseW: i.houseNowW ?? 0,
              untilText:
                period.untilMs === null
                  ? null
                  : awayWhen(period.untilMs, i.zone, i.lang),
            },
            i.lang
          )
        );
      }
      // Read again: the other messages of this run may have been kept since.
      const sent = readSent(i.getSent());
      if (hint !== null) sent.awayHint = L.date;
      if (step.due) sent.awayBack = L.date;
      i.setSent(JSON.stringify(sent));
    } catch (error) {
      this.onError('messages', error);
    }
  }

  /**
   * 0.7.2: the house used nothing at all yesterday: its grid meter measures
   * nothing (`EmptyDay.dead`). For Vandaag; the message is that of `messages`.
   */
  deadYesterday(nowMs: number, zone: string): boolean {
    const seen = this.seen;
    return (
      seen !== null &&
      emptyDays(
        seen.days,
        this.settings,
        seen.baseW,
        this.isAway,
        localTime(nowMs, zone).date,
        1
      ).some(d => d.dead === true)
    );
  }

  /**
   * For the page (GET and POST /away): the setting as it is now, with the
   * away level of the last plan run worked out again for the options of
   * now, so a tick or a number shows at once.
   */
  details(i: {
    raw: unknown;
    nowMs: number;
    zone: string;
    lang: AwayLang;
  }): AwayDetails {
    const s = readAway(i.raw, i.nowMs);
    const period = awayAt(s, i.nowMs);
    const out: AwayDetails = {
      ready: false,
      on: period !== null,
      period: period === null ? null : periodView(period, i.zone, i.lang),
      // Also one that began inside the running period and outlasts it.
      planned: s.periods
        .filter(
          p => p !== period && (p.untilMs === null || p.untilMs > i.nowMs)
        )
        .map(p => periodView(p, i.zone, i.lang)),
      past: s.periods
        .filter(p => p.untilMs !== null && p.untilMs <= i.nowMs)
        .slice(-10)
        .reverse()
        .map(p => periodView(p, i.zone, i.lang)),
      load: null,
      normalKwhDay: null,
      plugs: [],
      manualW: s.manualW,
      measured: null,
      hints: [],
      zone: i.zone,
      nowLocal: local(i.nowMs, i.zone),
    };
    const seen = this.seen;
    if (seen === null) return out;
    try {
      const today = out.nowLocal.date;
      const measured = this.measured?.value ?? null;
      const keep = new Set(s.keepOn);
      out.ready = true;
      out.load = this.loadFor(s, measured);
      out.normalKwhDay = normalKwhDay(seen.profile);
      out.plugs = seen.views
        .filter(
          v => v.role === 'fixed' && v.parent === null && v.hours !== null
        )
        .map(v => {
          const extra = plugExtra(v.hours!);
          return {
            id: v.id,
            name: v.name,
            extraW: Math.round(extra.reduce((t, x) => t + x, 0) / 24),
            kept: keep.has(v.id),
          };
        });
      out.measured =
        measured === null
          ? null
          : {
              days: measured.days,
              quarters: measured.quarters,
              meanW: measured.meanW,
            };
      out.hints = emptyDays(
        seen.days,
        s,
        seen.baseW,
        s.periods.length === 0
          ? undefined
          : awaySlots(s, i.nowMs - 8 * DAY, i.nowMs, i.zone),
        today
      )
        // 0.7.2: "were you away?" is no question of a day without a reading.
        .filter(h => h.dead !== true)
        .map(h => ({ ...h, dayText: awayDay(h.date, i.lang) }));
    } catch (error) {
      this.onError('details', error);
    }
    return out;
  }
}
