import type { ApplianceView } from '../ems/appliances';
import type { EvalDay } from '../ems/evaluate';
import {
  dearStart,
  FLOW_LIMIT,
  FLOW_STEPS,
  FlowLimit,
  kwhLeft,
  PLAN_OLD_MS,
  reallyBegan,
  stepDone,
  stepOf,
  stepOrdered,
  stepText,
  stepWithin,
  stepWords,
  type FlowStep,
} from '../ems/flow-steps';
import { localTime } from '../ems/planner';
import { readTonight, TONIGHT_KEY, tonightSpan } from '../ems/tonight';
import {
  quickDo,
  type QuickDeps,
  type QuickFacts,
  type QuickHost,
} from '../ems/quick';
import {
  reserveNow,
  RESERVE_KEY,
  reserveUnder,
  reserveView,
} from '../ems/reserve';
import type { WatchState } from '../ems/run-watch';
import {
  actionText,
  constraintsFor,
  readSchedule,
  SCHEDULE_KEY,
  type Strategy,
} from '../ems/schedule';
import { PLAN_SETTINGS_KEY, readPlanSettings } from '../ems/plan-settings';
import type { EmsMode } from '../ems/steer';
import { pick, type TextLang } from '../ems/text-lang';
import { planFails, steerNow, type SteerSeen } from '../view/steer-now';

/**
 * 0.7.7 (owner, 02-01-2027): the flow cards about the plan, the steering, the
 * money and the three buttons of "Direct regelen" that a flow may press.
 *
 * Two rules. A card never sends the battery anything itself: what it changes
 * is a setting the page changes as well, and the plan steers on. And a
 * condition that cannot know answers with an error, not with "no": the other
 * way round ("gaat NIET laden") that would be a yes.
 */

interface Card<F> {
  registerRunListener(fn: F): void;
}
type Trigger = Card<(args: never, state: never) => Promise<boolean>> & {
  registerArgumentAutocompleteListener(
    arg: string,
    fn: (query: string) => Promise<unknown>
  ): void;
  trigger(
    tokens: Record<string, unknown>,
    state?: Record<string, unknown>
  ): Promise<unknown>;
};
export interface FlowHost {
  getTriggerCard(id: string): Trigger;
  getConditionCard(id: string): Card<(args: never) => Promise<boolean>>;
  getActionCard(id: string): Card<(args: never) => Promise<unknown>>;
}

export interface FlowsDeps {
  flow: () => FlowHost;
  settings: QuickDeps['settings'];
  /** The plan service; null while it is not there. */
  plan: () =>
    | (QuickHost & { status(): SteerSeen & { reasons?: string[] | null } })
    | null;
  mode: () => EmsMode;
  /** Kept over a restart; null while there is no database. */
  store: () => {
    getMeta(key: string): string | null;
    setMeta(key: string, value: string): void;
  } | null;
  /** The devices that can wait, for the list in a card. */
  choices: (query: string) => unknown[];
  /** The plug a card means now (`cardPlug` in app.ts). */
  plug: (device: { id?: unknown } | undefined) => unknown;
  zone: () => string;
  lang: () => TextLang;
  now: () => number;
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

/** Not steering this long before a flow hears of it. */
export const STOPPED_AFTER_MS = 15 * 60_000;
const META = 'flow.cards';

interface Kept {
  /** `none`: Live was not chosen, so whatever it does next is new. */
  step?: FlowStep | 'none';
  /** That step was a full battery. */
  full?: 1;
  /**
   * Live, but it does not steer: since when, and what was told: 1 = that it
   * waits, 2 = that the guard ended Live.
   */
  stop?: { at: number; told?: 1 | 2 };
  /** The hours a card charged in, up to the end of that night (ms). */
  night?: { from: number; to: number };
}

const isStep = (v: unknown): v is FlowStep =>
  FLOW_STEPS.includes(v as FlowStep);

/** An empty field is no 0: a reserve of nothing would be the worst reading. */
const numberOf = (v: unknown): number =>
  typeof v === 'number'
    ? v
    : typeof v === 'string' && v.trim() !== ''
      ? Number(v)
      : NaN;

export class EmsFlows {
  private kept: Kept | null = null;
  /** Something was told before there was a database to keep it in. */
  private unsaved = false;
  private readonly lower = new FlowLimit();
  /** The advice of just before a device began; it has none while it runs. */
  private readonly before = new Map<string, ApplianceView>();
  private readonly told = new Map<string, number>();

  constructor(private readonly deps: FlowsDeps) {}

  // --- the listeners ------------------------------------------------------

  register(): void {
    const flow = this.deps.flow();
    flow
      .getTriggerCard('plan_step')
      .registerRunListener(
        async (args: { step: unknown }, state: { step: unknown }) =>
          args.step === 'any' || args.step === state.step
      );
    const dear = flow.getTriggerCard('appliance_dear_start');
    dear.registerRunListener(
      async (
        args: { device?: { id?: unknown }; cents: unknown },
        state: { id: unknown; cents: number }
      ) =>
        this.deps.plug(args.device) === state.id &&
        state.cents >= Number(args.cents)
    );
    dear.registerArgumentAutocompleteListener('device', async query =>
      this.deps.choices(query)
    );
    flow
      .getConditionCard('plan_within')
      .registerRunListener(async (args: { step: unknown; when: unknown }) =>
        this.within(args.step, args.when)
      );
    flow
      .getConditionCard('steers_now')
      .registerRunListener(
        async () =>
          steerNow(this.deps.mode(), this.deps.plan()?.status()).steers
      );
    flow
      .getConditionCard('battery_has')
      .registerRunListener(async (args: { kwh: unknown }) => {
        const kwh = numberOf(args.kwh);
        if (!(kwh > 0)) throw new Error(this.noNumber());
        return (await this.left()) >= kwh;
      });
    flow
      .getActionCard('reserve_set')
      .registerRunListener(async (args: { pct: unknown }) =>
        this.reserveSet(numberOf(args.pct))
      );
    flow
      .getActionCard('reserve_back')
      .registerRunListener(async () => this.reserveBack());
    flow
      .getActionCard('charge_tonight')
      .registerRunListener(async () => this.chargeTonight());
  }

  // --- conditions -----------------------------------------------------------

  /** The plan that counts now, or an error that says why there is none. */
  private facts(): QuickFacts & { plan: NonNullable<QuickFacts['plan']> } {
    const { lang } = this;
    if (this.deps.mode() === 'off') {
      throw new Error(
        pick(
          lang,
          'De app staat op Uit en maakt geen plan.',
          'The app is Off and makes no plan.'
        )
      );
    }
    const host = this.deps.plan();
    const f = host?.quickFacts() ?? null;
    if (
      f === null ||
      f.plan === null ||
      f.planAt === null ||
      this.deps.now() - f.planAt > PLAN_OLD_MS ||
      planFails(host!.status())
    ) {
      throw new Error(
        pick(
          lang,
          'De app heeft nu geen plan. Probeer het over een paar minuten opnieuw.',
          'The app has no plan now. Try again in a few minutes.'
        )
      );
    }
    return { ...f, plan: f.plan };
  }

  within(step: unknown, when: unknown): boolean {
    const hours = when === 'now' ? 0 : Number(when);
    if (!isStep(step) || !Number.isFinite(hours)) {
      throw new Error('plan_within: no step or time');
    }
    const f = this.facts();
    // Now: what the battery was really told, as the trigger says it. Live that
    // does not steer knows nothing of it: the battery may do its last order.
    if (hours <= 0 && this.deps.mode() === 'live') {
      if (
        f.orderW === undefined ||
        !steerNow('live', this.deps.plan()?.status()).steers
      ) {
        throw new Error(
          pick(
            this.lang,
            'De app stuurt de accu nu niet, dus hij weet niet wat de accu doet.',
            'The app does not steer the battery now, so it does not know what the battery does.'
          )
        );
      }
      const s = stepDone(f.plan, f.orderW, this.deps.now(), false);
      return (s?.step ?? stepOrdered(f.orderW)) === step;
    }
    const r = stepWithin(f.plan, step, hours, this.deps.now());
    if (r === 'short') {
      throw new Error(
        pick(
          this.lang,
          'De prijzen van morgen zijn er nog niet. Zo ver kan de app nu niet vooruitkijken.',
          'The prices of tomorrow are not there yet. The app cannot look that far ahead now.'
        )
      );
    }
    if (r === null) {
      throw new Error(
        pick(
          this.lang,
          'De app heeft nu geen plan voor dit moment.',
          'The app has no plan for this moment.'
        )
      );
    }
    return r;
  }

  /** What the battery can still give (kWh), from a reading of now. */
  async left(): Promise<number> {
    const host = this.deps.plan();
    const read = (await host?.nowReading().catch(() => null)) ?? null;
    if (
      host === null ||
      read === null ||
      read.socPct === null ||
      read.batteryAway !== undefined
    ) {
      throw new Error(
        pick(
          this.lang,
          'De app kan de accu nu niet uitlezen.',
          'The app cannot read the battery now.'
        )
      );
    }
    const f = host.quickFacts();
    const ignores = this.ignoresReserve();
    const raw = this.deps.settings.get(PLAN_SETTINGS_KEY);
    const reserve = ignores ? 0 : reserveNow(raw);
    return kwhLeft(
      read.socPct,
      Math.max(f.minSocPct, reserve),
      f.capKwh,
      Number(readPlanSettings(raw).values.etaDPct) / 100
    );
  }

  // --- actions ----------------------------------------------------------------

  private quick(): QuickDeps {
    return {
      settings: this.deps.settings,
      host: this.deps.plan(),
      zone: this.deps.zone(),
      lang: this.lang,
      now: this.deps.now,
    };
  }

  private async press(body: Record<string, unknown>): Promise<true> {
    const r = await quickDo(this.quick(), body);
    if (r.ok) {
      this.deps.log(`flow card: ${JSON.stringify(body)}`);
      return true;
    }
    // Nothing to do is no fault.
    if (r.error === 'full') return true;
    throw new Error(r.why);
  }

  private tooOften(): Error {
    const min = FLOW_LIMIT.ms / 60_000;
    return new Error(
      pick(
        this.lang,
        `Flows hebben de reserve al ${FLOW_LIMIT.max} keer verlaagd in ${min} minuten; deze kaart doet nu niets. Kijk of twee flows elkaar tegenwerken.`,
        `Flows lowered the reserve ${FLOW_LIMIT.max} times in ${min} minutes already; this card does nothing now. Check for two flows that work against each other.`
      )
    );
  }

  async reserveSet(pct: number): Promise<true> {
    const { lang } = this;
    if (!Number.isInteger(pct) || pct < 0 || pct > 100) {
      throw new Error(
        pick(
          lang,
          'Vul een heel getal in van 0 tot en met 100.',
          'Fill in a whole number from 0 up to 100.'
        )
      );
    }
    const now = reserveNow(this.deps.settings.get(PLAN_SETTINGS_KEY));
    if (pct === now) return true; // as often as it likes: no new plan
    const s = this.strategy();
    if (pct > now && reserveUnder(s) === 'ignored') {
      throw new Error(
        pick(
          lang,
          `Bij de strategie “${actionText({ kind: 'strategy', strategy: s }, 'nl')}” telt de reserve niet. Kies eerst een andere strategie.`,
          `With the strategy “${actionText({ kind: 'strategy', strategy: s }, 'en')}” the reserve does not count. Choose another strategy first.`
        )
      );
    }
    // Up is the safe way: that is never refused.
    if (pct < now && !this.lower.allows(this.deps.now())) throw this.tooOften();
    return this.press({ do: 'reserve', pct });
  }

  async reserveBack(): Promise<true> {
    const { settings } = this.deps;
    const v = reserveView(
      settings.get(PLAN_SETTINGS_KEY),
      settings.get(RESERVE_KEY)
    );
    if (v.was === null) return true; // it is as it was
    if (v.was < v.pct && !this.lower.allows(this.deps.now()))
      throw this.tooOften();
    return this.press({ do: 'reserve_undo', was: v.was });
  }

  async chargeTonight(): Promise<true> {
    // Asked first: with a block that waits already, the button says "done" in
    // Schaduw too, and nothing would charge.
    if (this.deps.mode() !== 'live') {
      throw new Error(
        pick(
          this.lang,
          'De app stuurt de accu nu niet. Zet eerst Live aan op tab Sturing.',
          'The app is not steering the battery now. First switch on Live on the Steering tab.'
        )
      );
    }
    // Once a night: a flow that runs again at five would fill up what the
    // battery just gave.
    const now = this.deps.now();
    const was = this.load().night;
    if (was !== undefined && now >= was.from && now < was.to) return true;
    await this.press({ do: 'charge' });
    // Only when hours were really set: a full battery has none, and a block
    // that the user took away again may be set once more.
    const night = this.night();
    if (night !== null) this.save({ ...this.load(), night });
    return true;
  }

  /** The hours that stand there now, up to six in the morning after them. */
  private night(): { from: number; to: number } | null {
    const block = readTonight(this.deps.settings.get(TONIGHT_KEY));
    const zone = this.deps.zone();
    const span = block === null ? null : tonightSpan(block, zone);
    if (span === null) return null;
    let to = span.endMs;
    for (let i = 0; i < 40 && localTime(to, zone).hm < '06:00'; i++)
      to += 900_000;
    return { from: span.startMs, to };
  }

  // --- triggers -------------------------------------------------------------

  /** After every plan run, also one that failed. Never throws. */
  ran(): void {
    try {
      const now = this.deps.now();
      const was = this.load();
      const next: Kept = { ...was };
      this.steering(now, next);
      this.step(now, next);
      if (this.unsaved || JSON.stringify(next) !== JSON.stringify(was))
        this.save(next);
    } catch (error) {
      this.deps.error('Flow cards after the plan failed:', error);
    }
  }

  private steering(now: number, k: Kept): void {
    const mode = this.deps.mode();
    const s = steerNow(mode, this.deps.plan()?.status());
    if (s.steers) {
      if (k.stop?.told !== undefined) {
        this.fire('steering_back', {
          minutes: Math.round((now - k.stop.at) / 60_000),
        });
      }
      delete k.stop;
      return;
    }
    // Uit or Schaduw: chosen by the user, or told already (`fellBack`).
    if (mode !== 'live') {
      if (k.stop?.told === undefined) delete k.stop;
      return;
    }
    k.stop ??= { at: now };
    if (k.stop.told !== undefined || now - k.stop.at < STOPPED_AFTER_MS) return;
    const { lang } = this;
    const reason =
      s.waits === 'battery'
        ? pick(
            lang,
            'De accu is niet bereikbaar.',
            'The battery cannot be reached.'
          )
        : s.waits === 'plan'
          ? pick(
              lang,
              'De app kan geen plan maken.',
              'The app can make no plan.'
            )
          : s.waits === 'start'
            ? pick(
                lang,
                'De app is nog aan het starten.',
                'The app is still starting.'
              )
            : s.why !== null
              ? `${s.why.charAt(0).toUpperCase()}${s.why.slice(1)}.`
              : pick(
                  lang,
                  'De beveiliging houdt het tegen.',
                  'The safety lock holds it back.'
                );
    this.stopped(k, k.stop.at, reason, 1);
  }

  private stopped(k: Kept, at: number, reason: string, told: 1 | 2): void {
    k.stop = { at, told };
    this.fire('steering_stopped', {
      reason,
      since: localTime(at, this.deps.zone()).hm,
    });
  }

  /**
   * The guard ended Live by itself: that is told at once, also when "de accu is
   * weg" was told before, for now it does not come back by itself; and each
   * time again, for it only happens when Live was on.
   */
  fellBack(reason: string): void {
    try {
      const k: Kept = { ...this.load() };
      const at = k.stop?.told === 2 ? undefined : k.stop?.at;
      this.stopped(k, at ?? this.deps.now(), reason, 2);
      this.save(k);
    } catch (error) {
      this.deps.error('Flow card of the fall-back failed:', error);
    }
  }

  /** Only while the app steers, and what the battery was really told. */
  private step(now: number, k: Kept): void {
    // Not in Live: the battery looks after itself, so the next step is new,
    // also when it has the same name. Not for a battery that is only away.
    if (this.deps.mode() !== 'live') {
      k.step = 'none';
      delete k.full;
      return;
    }
    const host = this.deps.plan();
    const status = host?.status();
    const steer = steerNow(this.deps.mode(), status);
    // Without a plan the battery was handed back as well.
    if (steer.waits === 'plan' && k.step !== undefined) k.step = 'none';
    if (!host || !steer.steers) return;
    const f = host.quickFacts();
    if (
      f.plan === null ||
      f.planAt === null ||
      f.orderW === undefined ||
      now - f.planAt > PLAN_OLD_MS
    )
      return;
    // At the moment of the plan: its reason is about that quarter.
    const s = stepDone(f.plan, f.orderW, f.planAt, k.full === 1, f.maxSocPct);
    if (s === null) return;
    if (s.full) k.full = 1;
    else delete k.full;
    if (s.step === k.step) return;
    const first = k.step === undefined;
    k.step = s.step;
    if (first) return; // after the update: nothing began now
    const { lang } = this;
    const zone = this.deps.zone();
    // The reason is that of the plan: not for a step the plan did not choose.
    const row = f.plan.rows.find(
      r => r.t === f.planAt! - (f.planAt! % 900_000)
    );
    const why =
      row !== undefined && stepOf(row) === s.step
        ? (status?.reasons?.[0] ?? null)
        : null;
    this.fire(
      'plan_step',
      {
        step: stepWords(s.step, lang),
        code: s.step,
        watts: s.watts,
        until:
          s.toMs === null
            ? pick(lang, 'het eind van het plan', 'the end of the plan')
            : localTime(s.toMs, zone).hm,
        minutes: s.minutes,
        soc_end: s.socEnd,
        price: s.price,
        text: stepText(s, why, zone, lang),
      },
      { step: s.step }
    );
  }

  /** Every minute, per device that can wait. */
  watch(v: ApplianceView, s: WatchState, watchedFrom: number): void {
    const now = this.deps.now();
    if (!s.on || s.startMs === null) {
      // A run without a plan keeps the advice of hours ago.
      if (this.planIsFresh()) this.before.set(v.id, v);
      else this.before.delete(v.id);
      return;
    }
    const seen = this.before.get(v.id);
    if (
      seen === undefined ||
      this.told.get(v.id) === s.startMs ||
      this.deps.mode() === 'off' ||
      !reallyBegan(s, now, watchedFrom)
    )
      return;
    this.told.set(v.id, s.startMs);
    const d = dearStart(seen, s.startMs, this.deps.zone(), this.lang);
    if (d === null) return;
    this.fire(
      'appliance_dear_start',
      {
        device: v.name,
        text: d.text,
        saving: d.saving,
        cost_now: d.costNow,
        cost_best: d.costBest,
        best_time: d.bestTime,
      },
      { id: v.id, cents: d.cents }
    );
  }

  private planIsFresh(): boolean {
    const host = this.deps.plan();
    const at = host?.quickFacts().planAt ?? null;
    return (
      host !== null &&
      at !== null &&
      this.deps.now() - at <= PLAN_OLD_MS &&
      !planFails(host.status())
    );
  }

  /** The figures of yesterday, once a day (`ShadowService`). */
  dayReady(e: EvalDay, text: string): void {
    const r2 = (x: number): number => Math.round(x * 100) / 100;
    const r3 = (x: number): number => Math.round(x * 1000) / 1000;
    const net = (e.measured ?? e.app).net;
    const house = e.houseKwh ?? 0;
    this.fire('day_result', {
      date: e.date,
      cost: r2(net),
      saved: r2(e.none.cost - net),
      cost_kwh: house > 0.1 ? r3(net / house) : 0,
      price: r3(e.meanPrice ?? 0),
      house_kwh: r2(house),
      battery_kwh: r2(e.store?.outKwh ?? 0),
      measured: e.measured !== null,
      text,
    });
  }

  // --- small things ---------------------------------------------------------

  private get lang(): TextLang {
    return this.deps.lang();
  }

  private noNumber(): string {
    return pick(this.lang, 'Vul een getal in.', 'Fill in a number.');
  }

  private strategy(): Strategy {
    return readSchedule(this.deps.settings.get(SCHEDULE_KEY), this.lang)
      .schedule.base;
  }

  /** Whether the battery goes below the reserve now: by a block, or always. */
  private ignoresReserve(): boolean {
    const { schedule } = readSchedule(
      this.deps.settings.get(SCHEDULE_KEY),
      this.lang
    );
    const now = this.deps.now();
    const [a] = constraintsFor(
      schedule,
      now - (now % 900_000),
      1,
      this.deps.zone()
    );
    if (!a) return false;
    return a.kind === 'strategy'
      ? reserveUnder(a.strategy) === 'ignored'
      : a.kind === 'discharge';
  }

  private fire(
    id: string,
    tokens: Record<string, unknown>,
    state: Record<string, unknown> = {}
  ): void {
    try {
      void this.deps
        .flow()
        .getTriggerCard(id)
        .trigger(tokens, state)
        .catch((error: unknown) =>
          this.deps.error(`Flow card ${id} failed:`, error)
        );
    } catch (error) {
      this.deps.error(`Flow card ${id} failed:`, error);
    }
  }

  private load(): Kept {
    if (this.kept !== null) return this.kept;
    const db = this.deps.store();
    if (db === null) return { ...this.early };
    let k: Kept = {};
    try {
      const raw = JSON.parse(db.getMeta(META) ?? '{}') as Kept | null;
      const at = raw?.stop?.at;
      const told = raw?.stop?.told;
      k = {
        ...(isStep(raw?.step) || raw?.step === 'none'
          ? { step: raw.step }
          : {}),
        ...(raw?.full === 1 ? { full: 1 } : {}),
        ...(typeof raw?.night?.from === 'number' &&
        typeof raw.night.to === 'number'
          ? { night: { from: raw.night.from, to: raw.night.to } }
          : {}),
        ...(typeof at === 'number' && Number.isFinite(at)
          ? {
              stop: {
                at,
                ...(told === 1 || told === 2 ? { told } : {}),
              },
            }
          : {}),
      };
    } catch {
      // A broken value: as if nothing was kept.
    }
    // What was told before there was a database goes first.
    this.kept = { ...k, ...this.early };
    return this.kept;
  }

  /** Told at the start of the app, before the database was there. */
  private early: Kept = {};

  private save(k: Kept): void {
    const db = this.deps.store();
    if (db === null) {
      // Kept apart, so what the database has of before is not lost.
      if (this.kept === null) this.early = k;
      else this.kept = k;
      this.unsaved = true;
      return;
    }
    this.kept = k;
    db.setMeta(META, JSON.stringify(k));
    this.unsaved = false;
  }
}
