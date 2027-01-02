import {
  decideExec,
  fastCheck,
  fastLimitW,
  startActionOf,
  tradeStopPct,
  type ExecConfig,
  type ExecState,
  type FastRecord,
} from './exec';
import { execPlanOf, type PaperRecord } from './exec-paper';
import { guardAfterAway, guardCheck, type GuardState } from './guard';
import { NEAR_FULL_SOC, nearFullNow } from './near-full';
import {
  awayBack,
  awayStep,
  awayText,
  backText,
  JUST_BACK_MS,
  steeredAt,
  type AwayState,
} from './live-away';
import {
  chargePowerText,
  fallbackText,
  guardWarningText,
  handBackText,
  liveStoppedText,
  overloadText,
  removedText,
  switchedText,
  switchFailedText,
  type EndText,
  type HandedBack,
} from './live-say';
import { shortUntil } from './live-short';
import { needsGrid, plainGuardIn } from './live-text';
import { orderAgainText, tileOrder } from './order-again';
import {
  localTime,
  pricesRanOut,
  type PlanAction,
  type PlanResult,
} from './planner';
import { inPlain, messageLang, pick, type TextLang } from './text-lang';
import { usualWords, type Tell, type Wordings } from './wording';
import {
  countSale,
  holdBroken,
  keepReads,
  keptSaleWatch,
  lowestRead,
  readSaleCount,
  readSaleReads,
  readSaleWatch,
  SALE_WATCH_META,
  saleEndNear,
  saleStopRead,
  soldWatts,
  watchSale,
  type SaleCount,
  type SaleRead,
  type SaleWatch,
} from './trade';
import { SHAVE_LESS_W, SHAVE_SETTLE_MS, type ShaveAsk } from './peak-shave';
import type { PeakShaveRun } from './peak-shave-run';
import type { SunEnd, SunLook } from './sun-hold';
import { sunExec, sunHolds, type SunHoldRun } from './sun-hold-run';
import { sunFailText, sunOkText, sunPlugText } from './sun-hold-text';
import {
  commandFor,
  execModeOf,
  interlock,
  standOf,
  tileOf,
  type Interlock,
  type LiveCommand,
  type SelfMode,
} from './steer';

/**
 * Phase C, step 2 (0.4.0): the execution for real. Each plan
 * run (5 min) the guard looks first (on what the last run decided against
 * what the battery does now), then the execution decides with the real
 * battery and the app writes the decision to its own battery device. Every
 * minute the overload check runs. Leaving live hands the battery back to
 * self-consumption.
 *
 * 0.4.27: the battery is handed back only once it confirmed; until then the
 * app owes it that (`due`, kept over a restart) and tries again every plan
 * run, unless someone else took over meanwhile (another tile).
 *
 * Writes go only through `LiveBattery.apply`, which is the battery
 * device's own command path (the same as its slider and mode picker).
 */

export interface LiveBattery {
  id: string;
  /** The device's mode and setpoint now (its capability values). */
  mode(): string | null;
  targetPower(): number | null;
  /**
   * 0.4.27: the highest discharge power the device lets the app ask (its
   * own setting), or null/absent when unknown.
   */
  maxDischargeW?(): number | null;
  /** 0.6.9: the same for charging. */
  maxChargeW?(): number | null;
  /** 0.6.9: the charge on its tile (%), or null. */
  shownSoc?(): number | null;
  apply(cmd: LiveCommand): Promise<{ ok: boolean; ms: number; error?: string }>;
  /**
   * 0.6.7: does the battery hold the command written since this moment
   * (ms), as read back from it? Null: not known (yet).
   */
  holds?(sinceMs: number): boolean | null;
  /** 0.6.9: the battery itself says that its own control is off. */
  controlOff?(): boolean;
  /**
   * 0.6.9: it came back like that, and this order may be sent once more now
   * (`order-again.ts`).
   */
  orderLost?(cmd: LiveCommand): boolean;
  /** 0.6.9: the last order, whoever gave it, got no answer. */
  orderUnanswered?(): boolean;
}

export interface LiveDeps {
  battery: () => LiveBattery | null;
  /** 0.4.6: kind = steering (a new stand) or a problem. */
  notify: (text: string, kind?: 'steer' | 'problem') => Promise<void>;
  /** Back to shadow (the guard fell back, or live was refused). */
  toShadow: () => void;
  /**
   * 0.6.9: the user chose another mode than Live while a plan run was at
   * work ("Stop de app"). Asked right before the run writes to the battery:
   * then it writes nothing more, and who called it hands the battery back.
   */
  left?: () => boolean;
  /** 0.4.1: the flow trigger "the app fell back to self-consumption". */
  fellBack?: (reason: string) => void;
  /**
   * 0.4.27: what is still to be handed back, kept over a restart: the tile
   * as Live left it (`tileOf`), '' = nothing; null = not readable yet. With
   * '?' in front the last write was not confirmed: the battery may have done
   * it all the same (a lost answer).
   */
  due?: { read(): string | null; write(tile: string): void };
  /**
   * Review: the meta table, to keep what Live watches of a sale
   * over a restart (`SALE_WATCH_META`); without it in memory only.
   */
  store?: () => {
    getMeta(key: string): string | null;
    setMeta(key: string, value: string): void;
  } | null;
  /** 0.6.7: store the sun while the plan holds (`sun-hold.ts`). */
  sun?: SunHoldRun;
  /** The user's own limit for the grid (`peak-shave.ts`). */
  shave?: PeakShaveRun;
  /**
   * 0.5.9: Homey's language, for the two messages about a battery that is
   * away (`live-away.ts`); without it Dutch, as the other messages.
   * 0.6.0: for every text of Live (the timeline, the status, the notes).
   */
  language?: (() => string) | undefined;
  /** 0.6.11: other words for a message that comes again; texts only. */
  words?: Pick<Wordings, 'message'>;
  /**
   * 0.7.2: the grid meter in use gives no new number (`grid-failover.ts`):
   * then nothing is said that rests on its last one. Texts only.
   */
  gridless?: () => boolean;
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export interface LiveRunInput {
  nowMs: number;
  plan: PlanResult;
  config: ExecConfig;
  selfMode: SelfMode;
  /** The real battery now (soc and data age; mode from the device). */
  soc: number | null;
  dataAgeS: number | null;
  p1W: number | null;
  socketW: number | null;
  pvW: number | null;
  otherSwitch: boolean | null | undefined;
  noOtherEms: boolean;
  /**
   * Review: a grid reading exactly the same as at the last run is
   * no observation for safety net 3: a meter that hangs, for instance at
   * the export of a sale, would else look like a battery that delivers by
   * itself. Set while trading or a backup grid meter is in use; without it
   * as 0.4.29.
   */
  skipSameP1?: boolean;
  /**
   * 0.7.2: the grid meter gives nothing new, `p1W` is its last number: no
   * observation for safety net 3 either. With that number it saw a battery that
   * helped the house as one that delivers by itself, and held it until the next
   * full hour, every hour again.
   */
  oldP1?: boolean;
  /**
   * 0.7.2: the solar panels of the house (W), for one with three phases
   * (`ExecInput.roofW`); absent: any other house.
   */
  roofW?: number | null;
  /**
   * 0.6.7: store the sun while holding: the option is on, and the quarters
   * the plan holds in by its own choice (`sunQuarters`). Absent: off.
   */
  sun?: { quarters: readonly number[] };
  /**
   * Peak shaving is on: the limit (W), and the quarters with a charge power
   * the user fixed himself, which it leaves alone. Absent: off.
   */
  shave?: { limitW: number; fixed: readonly number[] };
  /**
   * 0.6.9: the quarters of the small charge for an empty battery
   * (`empty-charge.ts`), in which it may take what it likes.
   */
  anyCharge?: readonly number[];
  /** 0.7.1: it was empty, and may give nothing yet (`GuardInput`). */
  mayRest?: boolean;
}

export interface LiveRecord extends PaperRecord {
  /** 1: the app steered in this run. */
  lv: 1;
  /** 0: a needed write failed. */
  ok?: 0;
  err?: string;
}

/** 0.6.7: one look of `sun-hold.ts`, with what Live itself does not know. */
export interface SunMinute {
  look: Omit<SunLook, 'ready' | 'holds'>;
  selfMode: SelfMode;
  timeZone: string;
}

export interface LiveStatus {
  active: boolean;
  interlock: Interlock;
  last: LiveRecord | null;
  guard: { problems: string[]; warnings: string[]; trip: boolean } | null;
  lastFast: FastRecord | null;
  /**
   * 0.5.9: Live steers (`active`), but the battery is not connected since
   * this moment (ms): Live waits and writes nothing, the battery keeps its
   * last order. Absent while the battery is there.
   */
  awaySince?: number;
}

const ERR_MAX = 120;
/** Older data (s) say nothing about now, as for `exec.ts` and `guard.ts`. */
const DATA_MAX_S = 120;
/** 0.4.27: the same switch that keeps failing: said at most this often. */
const FAIL_REPEAT_MS = 60 * 60_000;

export class LiveSteer {
  private state: ExecState | null = null;
  private fast: FastRecord | null = null;
  private guard: GuardState | null = null;
  /** 0.6.10: its first problem in the plain tone, for the record of a run. */
  private guardLine: string | null = null;
  private active = false;
  /**
   * 0.4.17: the ceiling of the group guard (W, 0 = hold), or null.
   * Every plan run and every minute keep a charge setpoint under it.
   */
  private groupCap: number | null = null;
  /**
   * The ceiling of the user's own limit for the grid (`peak-shave.ts`), or
   * null. Beside the group's: the lowest of the two counts. `shaveWant` and
   * `shaveFree`: what the last run would charge with without that ceiling,
   * and without the plan reckoning with it (W); 0 = it does not apply.
   */
  private shaveCap: number | null = null;
  private shaveWant = 0;
  private shaveFree = 0;
  /** 0.6.9: the last run decided the small charge for an empty battery. */
  private anyCharge = false;
  /** 0.6.9: the last charge (%) that was read in a run, for `nearlyFull`. */
  private lastSoc: number | null = null;
  /** When the minute check last lowered the charging for it (ms). */
  private shaveMs: number | null = null;
  /** The stand last put on the timeline (mode, setpoint, quarter). */
  private told: { mode: string; sp: number; q: number } | null = null;
  /** 0.4.27: the failed switch last put on the timeline. */
  private failTold: { stand: string; at: number } | null = null;
  /** 0.5.0 (review): the charge of a sale, to notice one that hangs. */
  private saleWatch: SaleWatch | null = null;
  /**
   * What was sold since the charge read last changed (`countSale`),
   * counted at every plan run and every minute check of a sale.
   */
  private saleCount: SaleCount | null = null;
  /**
   * Review: the DC solar into the battery at the last plan run (W), for
   * the minute checks of `saleCount` (null: unknown).
   */
  private lastPvW: number | null = null;
  /**
   * The charge reads of a sale of the last minutes (`keepReads`):
   * its stop is judged on the lowest (a read that jitters).
   */
  private saleReads: SaleRead[] | null = null;
  /** The socket reading of the last look (W), for `holdBroken`. */
  private lastSock: number | null = null;
  /** When a sale write was last not confirmed (ms), or null. */
  private unsureSale: number | null = null;
  /**
   * The last plan run ended a sale (the plan sells no more) with a
   * write the battery did not confirm: the minute check sends it again.
   */
  private saleEnd = false;
  /** Review: the kept sale watch was read; what is kept. */
  private watchRead = false;
  private watchKept: string | null = null;
  /** Review: the grid reading of the last run (W). */
  private lastP1: number | null = null;
  /**
   * Review: the last run decided a sale of the plan (a row with
   * `tr`) under Homey control: the minute check stops it at the reserve,
   * and sends a stop the battery did not confirm again. `stopQ`: the
   * quarter in which the minute check stopped it (it stays stopped).
   * `w`, the power it last sold at (W; 0 = not yet).
   */
  private sale: { stopQ: number | null; w: number } | null = null;
  /** 0.4.27: the tile as Live left it (`LiveDeps.due`); null = not read. */
  private owed: string | null = null;
  /** Writes of Live in progress (a slow battery: up to half a minute). */
  private writing = 0;
  /** 0.6.9: the order given again to a battery that was back (`orderAgain`). */
  private orderedBack: { cmd: LiveCommand; at: number } | null = null;
  /** 0.6.9: its battery is being removed (`removed`). */
  private leaving = false;
  /**
   * 0.5.9: the battery is away while Live steers (`live-away.ts`): since
   * when, and whether its message was said. Bookkeeping only: it changes
   * nothing in what Live decides, writes or owes. 0.6.8: once it is back,
   * the guard does not count that time (`steeredAt`).
   */
  private away: AwayState | null = null;
  /** 0.6.8: when a battery that was away was seen back (ms). */
  private backMs: number | null = null;
  private status: LiveStatus = {
    active: false,
    interlock: { ok: false, reasons: [] },
    last: null,
    guard: null,
    lastFast: null,
  };

  constructor(private readonly deps: LiveDeps) {}

  /** 0.6.0: the language of what Live says; it decides nothing. */
  private lang(): TextLang {
    return messageLang(this.deps.language);
  }

  view(): LiveStatus {
    return {
      ...this.status,
      active: this.active,
      // Only while it is away now: the minute check may steer a battery
      // that is back before the next plan run has seen it.
      ...(this.away !== null && this.gone(this.deps.battery())
        ? { awaySince: this.away.since }
        : {}),
    };
  }

  /** 0.5.9: no battery, or one without a mode (as the safety lock reads). */
  private gone(b: LiveBattery | null): boolean {
    return b === null || b.mode() === null;
  }

  /** 0.6.8: was the battery away until shortly before (`JUST_BACK_MS`)? */
  private justBack(nowMs: number): boolean {
    const age = nowMs - (this.backMs ?? NaN);
    return age >= 0 && age <= JUST_BACK_MS;
  }

  isActive(): boolean {
    return this.active;
  }

  /** 0.4.27: Live ended (or the app restarted) without handing back. */
  isDue(): boolean {
    return (this.due() ?? '') !== '';
  }

  /** Is this still the tile as Live left it, to be handed back? */
  owes(tile: string): boolean {
    return this.isDue() && this.due()!.replace('?', '') === tile;
  }

  /** Nothing to hand back any more (another steering has the battery). */
  forget(): void {
    this.keepDue('');
  }

  private due(): string | null {
    this.owed ??= this.deps.due ? this.deps.due.read() : '';
    return this.owed;
  }

  /**
   * The last write was not confirmed: write again, whatever the tile says.
   * 0.6.9: also one by hand: the tile no longer moves for an order without an
   * answer, but the battery may have done it.
   */
  private unsure(): boolean {
    return (
      this.ownUnsure() || this.deps.battery()?.orderUnanswered?.() === true
    );
  }

  /** The same, of the writes of Live only. */
  private ownUnsure(): boolean {
    return (this.due() ?? '').startsWith('?');
  }

  /**
   * 0.6.9: the power the battery was told last (W, + = charging) and may
   * still hold, because the app did not hand it back or got no answer to
   * that: it is out of reach, or the app started again. Null: it was handed
   * back and confirmed that, or there was nothing. For what the app says.
   */
  heldW(): number | null {
    const due = this.due();
    if (due === '') return null;
    const b = this.deps.battery();
    // No database yet: the tile alone.
    const tile = due ?? (b === null ? '' : tileOf(b));
    const m = /^\??homey\/(-?[\d.]+)$/.exec(tile);
    const asked = this.asked();
    if (m === null && asked === null) return due === null ? null : 0;
    return Math.max(m === null ? -Infinity : Number(m[1]), asked ?? -Infinity);
  }

  /**
   * 0.6.9: the last charge read (%), while Live charges a battery that is
   * nearly full, or lets it rest; else null. A plan can go on with it when
   * the charge is not known for a moment: without one the charge would end.
   */
  nearlyFull(): number | null {
    const s = this.state;
    return this.active &&
      this.guard?.top === 1 &&
      s?.mode === 'homey' &&
      Number(s.sp) >= 0
      ? this.lastSoc
      : null;
  }

  /** 0.6.9: with this charge, is or was it nearly full (`near-full.ts`)? */
  wasNearFull(soc: number | null): boolean {
    return nearFullNow(this.guard?.top === 1, { soc, rests: true });
  }

  /** 0.6.9: seen between two runs too: a % that falls back was there. */
  private seeTop(b: LiveBattery): void {
    if (!((b.shownSoc?.() ?? 0) >= NEAR_FULL_SOC)) return;
    this.guard = { ...this.guard, top: 1 };
  }

  /** 0.6.9: what Live asked last is the charge for an empty battery. */
  smallCharge(): boolean {
    return this.active && this.anyCharge;
  }

  /** A write of Live is in progress: the tile does not show it yet. */
  isWriting(): boolean {
    return this.writing > 0;
  }

  /** What Live asked (W) in a write the battery did not confirm, or null. */
  private asked(): number | null {
    return this.unsure() && this.state?.mode === 'homey'
      ? Number(this.state.sp)
      : null;
  }

  /**
   * The power Live gave the battery (W), null on self-consumption. After a
   * write without an answer the battery may do what was asked or still what
   * the tile says: the higher of the two.
   */
  powerW(): number | null {
    const b = this.deps.battery();
    if (!this.active || b === null) return null;
    const tp = b.mode() === 'homey' ? b.targetPower() : null;
    const asked = this.asked();
    return tp === null || asked === null ? (tp ?? asked) : Math.max(tp, asked);
  }

  private keepDue(tile: string): void {
    if (this.owed === tile) return;
    this.owed = tile;
    this.deps.due?.write(tile);
  }

  /** Every write of Live: what it owes the battery is kept beside it. */
  private async write(
    b: LiveBattery,
    cmd: LiveCommand,
    owe = false
  ): Promise<{ ok: boolean; ms: number; error?: string }> {
    this.keepDue(`?${tileOf(b)}`);
    this.writing++;
    try {
      const w = await b.apply(cmd);
      if (w.ok) this.keepDue(cmd.kind === 'self' && !owe ? '' : tileOf(b));
      return w;
    } finally {
      this.writing--;
    }
  }

  /**
   * 0.4.27: what the app last told the battery, for a plan that
   * starts from it; undefined while the app does not steer (yet).
   */
  currentAction(
    socPct: number | null,
    maxSocPct = 100
  ): PlanAction | undefined {
    return this.active
      ? startActionOf(this.state, socPct, maxSocPct)
      : undefined;
  }

  /** Whether live could start now (shown on the page, also in shadow). */
  preview(lock: Interlock): void {
    this.status.interlock = lock;
  }

  /** The mode the execution must see (the chosen self mode = device). */
  private batteryView(
    b: LiveBattery,
    selfMode: SelfMode,
    soc: number | null,
    dataAgeS: number | null
  ) {
    return {
      mode: execModeOf(b.mode(), selfMode),
      targetPower: b.targetPower(),
      soc,
      dataAgeS,
    };
  }

  /** One plan run, for real. Never throws; returns a note on trouble. */
  async run(
    input: LiveRunInput
  ): Promise<{ record: LiveRecord | null; note: string | null }> {
    const b = this.deps.battery();
    const lang = this.lang();
    const lock = interlock(
      {
        otherSwitch: input.otherSwitch,
        noOtherEms: input.noOtherEms,
        batteryReady: b !== null && b.mode() !== null,
      },
      lang
    );
    this.status.interlock = lock;
    // A battery that is briefly away is no reason to stop: nobody else
    // steers (the other switch is off), so wait and try again next run;
    // the guard catches old data once it is back.
    // 0.6.0: by its code, not by its words (they follow Homey's language).
    const others = lock.reasons.filter(
      (_r, k) => lock.codes?.[k] !== 'no_battery'
    );
    if (others.length > 0) {
      const why = others.join('; ');
      await this.stop(
        input.nowMs,
        input.selfMode,
        liveStoppedText(why, lang),
        input.otherSwitch === true,
        true
      );
      this.deps.fellBack?.(why);
      return {
        record: null,
        note: pick(lang, `live geweigerd: ${why}`, `live refused: ${why}`),
      };
    }
    if (b === null || !lock.ok) {
      // 0.5.9: said honestly (the status, one message after 15 minutes);
      // nothing else changes: Live waits as before.
      if (this.active) await this.awayLook(input.nowMs, input.config.timeZone);
      return {
        record: null,
        note: pick(
          lang,
          'live wacht: de accu is niet verbonden',
          'live waits: the battery is not connected'
        ),
      };
    }
    const now = input.nowMs;
    const hm = localTime(now, input.config.timeZone).hm;
    // 0.6.8: it came back during this run, whose data are from before. Those
    // say nothing about what it does now: the next run looks first.
    if (
      this.away !== null &&
      this.away.old !== true &&
      (input.dataAgeS === null || input.dataAgeS > DATA_MAX_S)
    ) {
      this.away = { ...this.away, last: now, old: true };
      return {
        record: null,
        note: pick(
          lang,
          'live wacht: de accu is terug, maar zijn gegevens zijn nog oud',
          'live waits: the battery is back, but its data is still old'
        ),
      };
    }
    let sunny = this.sunSeen(b, now);
    // 0.5.9: the battery is there again; said below, once Live steered.
    const back = awayBack(this.away);
    const away = this.away;
    this.away = null;
    if (away !== null) this.backMs = now;
    const battery = this.batteryView(
      b,
      input.selfMode,
      input.soc,
      input.dataAgeS
    );

    // 1. The guard, on what the last run decided against the battery now.
    if (this.state !== null) {
      const exec = sunny ? sunExec(this.state) : this.state;
      // 0.6.8: waiting for a battery that was away is no steering that
      // stopped. What it does now is looked at as always.
      const last = Date.parse(this.state.t ?? '');
      const steered = steeredAt(away, last, now, battery.mode === 'homey');
      // Only the time it was seen away: a battery that comes and goes was
      // there before that, and what it did then counts.
      if (away !== null) {
        this.guard = guardAfterAway(this.guard, now - away.since);
      }
      // The app asked for this charge: when it goes on in the hold after it,
      // it is no protection charge whose begin was missed.
      if (exec.mode === 'homey' && Number(exec.sp) >= 100) this.backMs = null;
      // 0.6.7: a socket that hung while the sun was stored would show that
      // charge in the hold after it, and the guard would let Live fall back.
      const hungPlug =
        this.state.mode === 'homey' &&
        Number(this.state.sp) === 0 &&
        this.deps.sun?.oldPlug(
          input.socketW,
          input.config.ownW,
          now,
          input.soc
        ) === true;
      // A battery that was told to charge less moments ago may still charge
      // with what it did: no deviation yet. Three such moments in a row would
      // else end Live. Nor is a plug that hangs since before that.
      const slowing =
        (this.shaveMs !== null &&
          Math.abs(now - this.shaveMs) < SHAVE_SETTLE_MS) ||
        (this.state.why === 'P' &&
          this.deps.shave?.plugHangs(input.socketW, now) === true);
      const lastWarn = this.guard?.lastWarn;
      const g = guardCheck(
        {
          nowMs: now,
          exec: Object.is(steered, last)
            ? exec
            : { ...exec, t: new Date(steered).toISOString() },
          plan: {
            createdMs: now,
            // 0.6.9: no prices left is no fault: self-consumption (below).
            safe: input.plan.safe && !pricesRanOut(input.plan),
            reason: input.plan.reason,
          },
          battery: {
            mode: battery.mode,
            soc: battery.soc,
            dataAgeS: battery.dataAgeS,
          },
          emsOn: true,
          p1W: input.p1W,
          socketW: hungPlug || slowing ? null : input.socketW,
          ...(input.config.disMaxW !== undefined
            ? { disMaxW: input.config.disMaxW }
            : {}),
          // 0.6.9: what it can take in, and the times in Homey's zone.
          chgMaxW: input.config.spMaxW,
          timeZone: input.config.timeZone,
          // 0.5.5: below 8 % the battery charges by itself (protect.ts).
          protect: true,
          back: this.justBack(now),
          // 0.6.9: nearly full it may pause; the charge order stays.
          nearFull: true,
          pvW: input.pvW,
          anyCharge: this.anyCharge,
          ...(input.mayRest === true ? { mayRest: true } : {}),
          controlOff: b.controlOff?.() === true,
        },
        this.guard
      );
      this.guard = g.state;
      if (input.soc !== null && input.soc > 0) this.lastSoc = input.soc;
      // 0.4.27: the guard speaks the script's words; here in plain Dutch.
      const problems = g.problems.map(p => plainGuardIn(p, lang));
      const blind = this.deps.gridless?.() === true;
      const warned = g.warnings.filter(w => !(blind && needsGrid(w)));
      const warnings = warned.map(w => plainGuardIn(w, lang));
      this.status.guard = { problems, warnings, trip: g.trip };
      this.guardLine = inPlain(() =>
        g.problems.length > 0 ? plainGuardIn(g.problems[0]!, lang) : null
      );
      if (g.trip) {
        await this.stop(now, input.selfMode, fallbackText(hm, problems, lang));
        this.deps.fellBack?.(problems.join('; '));
        return {
          record: null,
          note: pick(
            lang,
            `terugval: ${problems.join('; ')}`,
            `fallback: ${problems.join('; ')}`
          ),
        };
      }
      const all = g.problems.concat(warned);
      if (g.text && all.length > 0) {
        await this.say(guardWarningText(hm, all, lang), 'problem');
      } else if (g.text) {
        // Not said, so the next one need not wait for its turn.
        this.guard = { ...g.state, lastWarn };
      }
      const plugSince = hungPlug ? this.deps.sun?.tellPlug(now) : null;
      if (plugSince != null) {
        const from = localTime(plugSince, input.config.timeZone).hm;
        await this.say(sunPlugText(lang, hm, input.socketW!, from), 'problem');
      }
    }

    // 2. The execution, with the real battery. 0.6.7: self-consumption for
    // the sun is a hold to it, not a battery someone else switched.
    sunny = this.sunSeen(b, now);
    if (sunny) {
      battery.mode = 'homey';
      battery.targetPower = 0;
    } else if (input.sun !== undefined) {
      Object.assign(
        battery,
        this.batteryView(b, input.selfMode, input.soc, input.dataAgeS)
      );
    }
    const before = { mode: battery.mode ?? '', sp: battery.targetPower ?? 0 };
    const prevSock = this.lookSock(input.socketW);
    // Review: the same grid reading as at the last run proves
    // nothing for safety net 3 (`skipSameP1`).
    const p1 =
      input.p1W !== null && Number.isFinite(input.p1W) ? input.p1W : null;
    const same =
      input.oldP1 === true ||
      (input.skipSameP1 === true && p1 !== null && p1 === this.lastP1);
    this.lastP1 = p1;
    const result = decideExec(
      {
        nowMs: now,
        plan: execPlanOf(input.plan, now),
        battery,
        p1W: input.p1W,
        socketW: input.socketW,
        pvW: input.pvW,
        ...(input.roofW === undefined ? {} : { roofW: input.roofW }),
        emsOn: true,
        store: true,
        fast: this.fast,
        ...(same ? { observe: false } : {}),
      },
      this.active ? this.afterOverload(this.unshaved(this.state), now) : null,
      input.config
    );
    const s = result.state;
    let ok = true;
    let err: string | undefined;
    let said: string | null = null;
    const q0 = now - (now % 900_000);
    const row = input.plan.rows.find(r => r.t === q0);
    // 0.5.0 (review): a sale whose charge does not go down holds: where
    // it must stop above the reserve is no longer known (`watchSale`).
    // Review: what was watched is kept over a restart, and after a
    // start the tile says whether the battery was selling; when it was not,
    // what was kept is of an earlier sale.
    this.readWatch();
    const selling =
      this.state === null
        ? b.mode() === 'homey' && (b.targetPower() ?? 0) < 0
        : this.active &&
          this.state.mode === 'homey' &&
          Number(this.state.sp) < 0;
    const watch = watchSale(
      this.state === null && !selling ? null : this.saleWatch,
      {
        nowMs: now,
        soc: input.soc,
        sale: row?.tr === 1,
        selling,
        // What the battery gives, when it gives less than asked (its own
        // output setting lower): its charge then goes down slower.
        w: Math.min(
          Math.max(0, -Number(s.sp)),
          input.socketW !== null && input.socketW < -50
            ? -input.socketW
            : Infinity
        ),
        capKwh: input.config.capKwh,
      }
    );
    this.saleWatch = watch.watch;
    // Also by what was sold since the charge read last changed.
    // After a start the kept count goes on while the tile shows the app's
    // sale or hold (a hold does not move the charge); else it is of an
    // earlier sale. Review: DC solar into the battery is no sale from
    // its cells (kept for the minute checks).
    this.lastPvW = input.pvW;
    const count = countSale(
      this.state === null &&
        !(b.mode() === 'homey' && (b.targetPower() ?? 1) <= 0)
        ? null
        : this.saleCount,
      {
        nowMs: now,
        soc: input.soc,
        sale: row?.tr === 1,
        soldW: this.soldW(b, input.socketW, input.config.ownW, input.pvW),
        w: Math.max(0, -Number(s.sp)),
        capKwh: input.config.capKwh,
      }
    );
    this.saleCount = count.count;
    // The reads of a sale (pruned outside one).
    if (row?.tr === 1) {
      this.saleReads = keepReads(this.saleReads, now, input.soc);
    } else if (this.saleReads !== null) {
      this.saleReads = keepReads(this.saleReads, now, null);
    }
    this.keepWatch();
    const hung =
      (watch.hangs || count.hangs) && s.mode === 'homey' && Number(s.sp) < 0;
    if (hung) s.sp = 0;
    // Review: a sale the minute check stopped at the reserve stays
    // stopped for the rest of its quarter: a charge read a percent higher
    // again is no reason to sell on. Nor while a read of the last
    // minutes was at or below the stop (a read that jitters).
    const lowest = saleStopRead(this.saleReads, input.soc, input.pvW);
    const stopped =
      !hung &&
      row?.tr === 1 &&
      s.mode === 'homey' &&
      Number(s.sp) < 0 &&
      (this.sale?.stopQ === q0 ||
        (lowest !== null &&
          lowest <= tradeStopPct(input.config, -Number(s.sp))));
    if (stopped) s.sp = 0;
    // A stopped sale says why (before: what the execution decided,
    // e.g. 'U' "het laadvermogen is aangepast aan het plan").
    if (hung) s.why = 'T';
    else if (
      stopped ||
      (row?.tr === 1 &&
        result.want?.how === 'reserve bereikt (handelen)' &&
        s.mode === 'homey' &&
        Number(s.sp) === 0 &&
        // Review: a hold of safety net 3 keeps its own reason (the
        // timeline, and the safety nets counted per day on the page).
        s.why !== 'Z')
    ) {
      s.why = 'R';
    }
    // A hold of a sale the battery does not keep (a sale write
    // done after it) is written again.
    const rehold =
      row?.tr === 1 &&
      s.mode === 'homey' &&
      Number(s.sp) === 0 &&
      this.holdBroken(b, now, prevSock, input.config.ownW);
    // 0.4.17: never charge above the ceiling of the group guard.
    let capped = false;
    if (
      this.groupCap !== null &&
      s.mode === 'homey' &&
      Number(s.sp) > this.groupCap
    ) {
      s.sp = this.groupCap;
      s.why = 'K';
      capped = true;
    }
    // And never above that of the user's own limit.
    const shaved = this.shaveOver(input, s, row?.pk ?? 0, q0);
    // Set apart from what the execution decided (a ceiling, a hung or a
    // stopped sale).
    const over = capped || shaved || hung || stopped || rehold;
    // 0.6.7: still storing the sun, in a quarter the plan holds itself.
    // Nobody looked for minutes (the first run after a start: `expire`).
    const blind = this.state !== null && this.deps.sun?.blind(now) === true;
    const sunOn =
      sunny &&
      this.deps.sun?.phase() === 'on' &&
      !blind &&
      sunHolds(s) &&
      this.groupCap === null &&
      row?.a === 'HOLD' &&
      input.sun?.quarters.includes(q0) === true;
    const sunEnd: SunEnd =
      input.sun === undefined ? 'off' : blind ? 'data' : 'plan';
    const needWrite =
      this.unsure() ||
      (sunny && !sunOn) ||
      rehold ||
      (result.writes.length > 0 &&
        !(
          over &&
          b.mode() === 'homey' &&
          Math.abs((b.targetPower() ?? NaN) - s.sp) < 50
        ));
    const mustCap =
      over &&
      result.writes.length === 0 &&
      (b.mode() !== 'homey' || Math.abs((b.targetPower() ?? NaN) - s.sp) >= 50);
    // 0.6.9: stopped while this run was at work: no order after that. What
    // was decided above is dropped with the hand-back (`letGo`).
    if (this.deps.left?.() === true) return { record: null, note: null };
    if (needWrite || mustCap) {
      const w = await this.write(b, commandFor(s, input.selfMode));
      ok = w.ok;
      if (!ok) {
        said = w.error?.slice(0, ERR_MAX) ?? null;
        err = (
          w.error ??
          pick(
            lang,
            'geen bevestiging van de accu',
            'no confirmation from the battery'
          )
        ).slice(0, ERR_MAX);
      }
      s.wr = { t: new Date(now).toISOString(), ok: ok ? true : 'E', ms: w.ms };
      // The battery may still do a sale it did not confirm.
      if (!ok && s.mode === 'homey' && Number(s.sp) < 0) this.unsureSale = now;
    } else if (b.mode() === 'homey') {
      // As planned already (after a restart, or a ceiling set in shadow).
      this.keepDue(tileOf(b));
    }
    if (this.deps.sun?.busy() && !sunOn) {
      if (!sunHolds(s)) this.deps.sun.over('plan', now);
      else if (needWrite || mustCap) {
        this.deps.sun.holdAgain(sunEnd, ok, now, now);
      }
    }
    // A sale before this run, for `saleEnd`; after a start: the
    // tile sells and reads of a sale were kept, or the plan sells in some
    // quarter (a discharge of the weekly schedule looks the same on the
    // tile; without trading there are no reads nor sales in the plan).
    const wasSale =
      this.sale !== null ||
      (this.state === null &&
        b.mode() === 'homey' &&
        (b.targetPower() ?? 0) < 0 &&
        ((this.saleReads?.length ?? 0) > 0 ||
          input.plan.rows.some(r => r.tr === 1)));
    const prevSale = this.sale;
    this.state = s;
    this.active = true;
    this.anyCharge = input.anyCharge?.includes(q0) === true;
    this.sale =
      row?.tr === 1 && s.mode === 'homey'
        ? {
            stopQ: this.sale?.stopQ === q0 ? q0 : null,
            w: Number(s.sp) < 0 ? -Number(s.sp) : (this.sale?.w ?? 0),
          }
        : null;
    if (wasSale && this.sale === null && this.unsure()) {
      const w = prevSale?.w || Math.max(0, -(b.targetPower() ?? 0));
      this.saleEnd = saleEndNear(
        saleStopRead(this.saleReads, input.soc, input.pvW),
        tradeStopPct(input.config, w),
        input.config.capKwh,
        w
      );
    } else {
      this.saleEnd = false;
    }

    // 3. The timeline: a new stand, or a new charge power once a quarter.
    const stand = standOf(s.mode, s.sp);
    if (ok) {
      this.failTold = null;
      await this.tellStand(now, hm, before, s, input);
    } else if (
      // 0.6.7: back to hold after the sun has its own message (`sunMinute`).
      !this.deps.sun?.busy() &&
      (this.failTold?.stand !== stand ||
        now - this.failTold.at >= FAIL_REPEAT_MS)
    ) {
      this.failTold = { stand, at: now };
      await this.say(
        this.word(tell => switchFailedText(hm, s, said, lang, tell)),
        'problem'
      );
    }

    // 0.5.9: back after an outage that was said (`live-away.ts`); not next
    // to "omschakelen lukte niet" (the battery does not answer yet).
    if (back && ok) {
      await this.say(backText(lang, hm), 'problem');
    }

    const how = hung
      ? 'lading staat stil (handelen)'
      : stopped
        ? 'reserve bereikt (handelen)'
        : result.want?.how;
    const record: LiveRecord = {
      q: Math.floor(q0 / 1000),
      a: row ? row.a : '-',
      m: s.mode === 'homey' ? 'H' : 'D',
      sp: s.mode === 'homey' ? s.sp : 0,
      why: s.why ?? 'H',
      ...(hung || stopped || rehold || shaved
        ? needWrite || mustCap
          ? { w: `${shaved ? 'piekgrens' : 'target_power'} ${s.sp} W` }
          : {}
        : result.writes.length > 0 || mustCap
          ? {
              w: mustCap ? `groepsgrens ${s.sp} W` : result.writes.join(' → '),
            }
          : {}),
      ...(result.iEst !== null ? { i: result.iEst } : {}),
      ...(result.spZ !== null ? { z: result.spZ } : {}),
      ...(how && how !== 'dit kwartier' ? { how } : {}),
      soc: input.soc,
      ...(this.status.guard?.problems.length
        ? { gp: this.guardLine ?? this.status.guard.problems[0] }
        : {}),
      lv: 1,
      ...(sunOn ? { sun: 1 as const } : {}),
      ...(ok ? {} : { ok: 0 as const, err }),
    };
    this.status.last = record;
    return { record, note: null };
  }

  /**
   * The shadow run failed (no plan): the execution goes to its safe state
   * (self-consumption), as the script does when its plan is missing.
   */
  async runWithoutPlan(
    nowMs: number,
    selfMode: SelfMode,
    config: ExecConfig
  ): Promise<void> {
    const b = this.deps.battery();
    if (!this.active) return;
    // 0.5.9: the same books as a plan run (`live-away.ts`): since when the
    // battery is away, its one message, and "back". Nothing else changes.
    const back = !this.gone(b) && awayBack(this.away);
    if (this.gone(b)) await this.awayLook(nowMs, config.timeZone);
    else {
      if (this.away !== null) this.backMs = nowMs;
      this.away = null;
    }
    if (b === null) return;
    let backOk = true;
    const result = decideExec(
      {
        nowMs,
        plan: null,
        battery: this.batteryView(b, selfMode, null, null),
        p1W: null,
        socketW: null,
        pvW: null,
        emsOn: true,
        store: true,
        fast: this.fast,
      },
      this.state,
      config
    );
    const before = {
      mode: execModeOf(b.mode(), selfMode) ?? '',
      sp: b.targetPower() ?? 0,
    };
    if (result.writes.length > 0 || this.unsure()) {
      const w = await this.write(b, commandFor(result.state, selfMode));
      result.state.wr = { ok: w.ok ? true : 'E', ms: w.ms };
      backOk = w.ok;
      if (w.ok) {
        await this.tellStand(
          nowMs,
          localTime(nowMs, config.timeZone).hm,
          before,
          result.state
        );
      }
    }
    this.state = result.state;
    this.deps.sun?.over('plan', nowMs);
    this.shaveWant = 0;
    if (back && backOk) {
      await this.say(
        backText(this.lang(), localTime(nowMs, config.timeZone).hm),
        'problem'
      );
    }
    // A sale ended with a write the battery did not confirm, near
    // its stop (the lowest read of the last minutes; none: near).
    const w = this.sale?.w ?? 0;
    this.saleEnd =
      this.sale !== null &&
      this.unsure() &&
      saleEndNear(
        lowestRead(this.saleReads),
        tradeStopPct(config, w),
        config.capKwh,
        w
      );
    this.sale = null;
  }

  /**
   * The minute check (ems-exec 'fast'): while charging, an expected grid
   * power of 7 245 W or more switches to self-consumption until the next
   * quarter. Never throws.
   */
  async minute(input: {
    nowMs: number;
    p1W: number | null;
    socketW: number | null;
    selfMode: SelfMode;
    config: ExecConfig;
    /**
     * Review: the battery's charge now (%), while `wantsSoc()`:
     * a sale stops at the reserve within the minute.
     */
    soc?: number | null;
    /** 0.7.2: as in `LiveRunInput`. */
    roofW?: number | null;
  }): Promise<FastRecord | null> {
    const b = this.deps.battery();
    if (!this.active || b === null) return null;
    this.seeTop(b);
    const r = fastCheck(
      {
        nowMs: input.nowMs,
        p1W: input.p1W,
        socketW: input.socketW,
        ...(input.roofW === undefined ? {} : { roofW: input.roofW }),
        emsOn: true,
        mode:
          execModeOf(b.mode(), input.selfMode) === 'device'
            ? 'device'
            : b.mode(),
      },
      this.state,
      this.fast,
      input.config
    );
    this.fast = r.fast;
    const prevSock = this.lookSock(input.socketW);
    if (r.result !== 'overload') {
      if (this.saleEnd) await this.saleEndMinute(b, input);
      else await this.saleMinute(b, input, prevSock);
      return null;
    }
    this.status.lastFast = r.fast;
    if (r.writes.length > 0 || this.unsure()) {
      const w = await this.write(b, { kind: 'self', mode: input.selfMode });
      if (r.fast) r.fast.ok = w.ok ? 'ok' : 'E';
      const hm = localTime(input.nowMs, input.config.timeZone).hm;
      await this.say(
        this.word(tell =>
          overloadText(
            hm,
            r.est ?? 0,
            w.ok,
            this.lang(),
            tell,
            fastLimitW(input.config), // 0.7.2: of this connection
            input.config.phases === 3
          )
        ),
        'problem'
      );
    }
    return r.fast;
  }

  /**
   * 0.6.9: every minute: a battery that came back with its own control off
   * (after a power cut) gets the order its tile shows once more. Nothing is
   * decided here, so what is owed stays as it was. After an order without an
   * answer the next plan run writes anyway. It is told once the battery says
   * that its control is on again: one that always says off never did stand
   * still. Never throws.
   *
   * Not after Stop (the hand-back follows). The tile can be old: a power from
   * before a plan run that missed the battery waits for the next run, and so
   * does a charge above a ceiling that came while it was away.
   */
  async orderAgain(nowMs: number, timeZone: string): Promise<void> {
    try {
      const b = this.deps.battery();
      if (!this.active || b === null || this.deps.left?.() === true) return;
      const back = this.orderedBack;
      if (back !== null && b.controlOff?.() === false) {
        this.orderedBack = null;
        const { hm } = localTime(back.at, timeZone);
        await this.say(orderAgainText(back.cmd, hm, this.lang()), 'problem');
      }
      if (this.writing > 0 || this.ownUnsure()) return;
      const cmd = tileOrder(b);
      if (cmd === null || b.orderLost?.(cmd) !== true) return;
      if (cmd.kind === 'power') {
        const most = Math.min(
          this.groupCap ?? Infinity,
          this.shaveCap ?? Infinity
        );
        if (this.away !== null || cmd.watts > Math.max(0, most)) return;
      }
      this.writing++;
      const w = await b.apply(cmd).finally(() => this.writing--);
      if (w.ok) this.orderedBack ??= { cmd, at: nowMs };
      else {
        this.deps.error('Order not sent again:', w.error ?? 'no answer');
      }
    } catch (error) {
      this.deps.error('Order not sent again:', error);
    }
  }

  /**
   * 0.6.9: the user removes this battery from Homey. When it still has an
   * order of Live, one for self-consumption, and Live ends; true: it had. The
   * order is the last one: a run that is at work writes nothing any more.
   */
  async removed(
    b: LiveBattery,
    selfMode: SelfMode,
    nowMs: number
  ): Promise<boolean> {
    if (!this.owes(tileOf(b))) return false;
    this.leaving = true;
    try {
      const done = this.letGo(selfMode, nowMs, b);
      // The user may have left Live before, with this still to be done.
      const live = this.deps.left?.() !== true;
      if (live) this.deps.toShadow();
      const failed = (await done) !== 'ok';
      this.keepDue('');
      await this.say(removedText(failed, live, this.lang()), 'problem');
    } finally {
      this.leaving = false;
    }
    return true;
  }

  /**
   * 0.6.7: is the battery on self-consumption because of `sun-hold.ts`?
   * Another tile than the app left: someone else took over, so it is over
   * and the execution looks at the battery as always.
   */
  private sunSeen(b: LiveBattery, now: number): boolean {
    const sun = this.deps.sun;
    if (sun === undefined || !sun.busy()) return false;
    if (sun.phase(true) !== 'idle') sun.over('live', now); // on paper only
    // It is being switched now: still ours, on the tile it had.
    if (this.writing > 0) return b.mode() === 'self';
    const tile = b.mode();
    const held = tile === 'homey' && Math.abs(b.targetPower() ?? NaN) < 10;
    if (tile !== 'self' && !(held && sun.phase() === 'back')) {
      sun.over('other', now);
    }
    // The first run after a start: too long ago to go on with.
    if (this.state === null && sun.phase() === 'on' && sun.stale(now)) {
      sun.expire(now);
    }
    return tile === 'self' && sun.busy();
  }

  /**
   * 0.6.7: the look of every minute (`sun-hold.ts`), after `minute`. The
   * execution's decision stays "hold" all the time. Never throws.
   */
  async sunMinute(input: SunMinute): Promise<void> {
    const sun = this.deps.sun;
    const b = this.deps.battery();
    const s = this.state;
    if (!sun || !this.active || b === null || b.mode() === null) return;
    if (s === null || this.writing > 0) return;
    this.sunSeen(b, input.look.nowMs);
    const since = sun.commandMs();
    const { act, tell } = sun.look({
      ...input.look,
      ...(sunHolds(s) && this.groupCap === null ? {} : { hold: 'no' }),
      ready:
        b.mode() === 'homey' &&
        Math.abs(b.targetPower() ?? NaN) < 10 &&
        !this.unsure(),
      // A hold the battery did without an answer: the tile still says
      // self-consumption, so it is written once more to put that right.
      holds:
        since === null || (sun.phase() === 'back' && b.mode() !== 'homey')
          ? null
          : (b.holds?.(since) ?? null),
    });
    if (act !== 'none') {
      const w =
        act === 'on'
          ? // Not the way of self-consumption the user chose: owed then.
            await this.write(
              b,
              { kind: 'self', mode: 'self' },
              input.selfMode !== 'self'
            )
          : await this.write(b, { kind: 'power', watts: 0 });
      sun.wrote(act, w.ok, input.look.nowMs, input.look.nowMs);
      if (!w.ok) {
        this.deps.error('Sun while holding:', act, w.error ?? 'no answer');
      }
    }
    if (tell !== null) {
      const { hm } = localTime(input.look.nowMs, input.timeZone);
      await this.say(
        (tell === 'fail' ? sunFailText : sunOkText)(this.lang(), hm),
        'problem'
      );
    }
  }

  /**
   * The plan ended a sale with a write the battery did not confirm
   * (`saleEnd`): sent again every minute until it is, as a hold of a sale
   * is (`saleMinute`), instead of at the next plan run. Before, a restart
   * (Live away until its first plan run) plus that lost write let the
   * battery sell on for some 10 minutes: 2.4 kWh at 2 400 W to 27.5 %.
   */
  private async saleEndMinute(
    b: LiveBattery,
    input: { nowMs: number; selfMode: SelfMode; config: ExecConfig }
  ): Promise<void> {
    const s = this.state;
    if (s === null || this.writing > 0) return;
    // Review: never a charge. Its setpoint is the plan run's, which keeps
    // it under the group's ceiling (a ceiling written since may have failed)
    // and after the overload check (which may have put the battery on
    // self-consumption since); the next plan run sends it again, as before.
    if (!this.unsure() || (s.mode === 'homey' && Number(s.sp) > 0)) {
      this.saleEnd = false;
      return;
    }
    const now = input.nowMs;
    const before = {
      mode: execModeOf(b.mode(), input.selfMode) ?? '',
      sp: b.targetPower() ?? 0,
    };
    const w = await this.write(b, commandFor(s, input.selfMode));
    s.wr = { t: new Date(now).toISOString(), ok: w.ok ? true : 'E', ms: w.ms };
    if (!w.ok) {
      this.deps.error('Sale end not confirmed:', w.error ?? 'no answer');
      return;
    }
    this.saleEnd = false;
    await this.tellStand(
      now,
      localTime(now, input.config.timeZone).hm,
      before,
      s
    );
  }

  /**
   * Review: the minute check needs the charge (a sale goes on).
   * Also while a sale is held (its stop is judged on the reads of
   * the last minutes).
   */
  wantsSoc(): boolean {
    return (
      this.active &&
      this.sale !== null &&
      this.state?.mode === 'homey' &&
      Number(this.state.sp) <= 0
    );
  }

  /**
   * Review: the minute check of a sale. With the battery's charge
   * at or below the sale's stop (`tradeStopPct`, the plan's too), hold at
   * once instead of at the next plan run (5 minutes, more when it is late);
   * a hold the battery did not confirm is sent again every minute instead
   * of every 5. Before, one lost stop write could take a sale below the
   * reserve. Also a charge read that hangs (`countSale`): holds
   * once the battery sold more than the read would surely have shown.
   */
  private async saleMinute(
    b: LiveBattery,
    input: {
      nowMs: number;
      config: ExecConfig;
      soc?: number | null;
      socketW: number | null;
    },
    prevSock: number | null = null
  ): Promise<void> {
    const s = this.state;
    if (this.sale === null || s === null || s.mode !== 'homey') return;
    if (this.writing > 0) return; // the plan run writes; the next minute
    const sp = Number(s.sp);
    const soc = input.soc;
    // Only a sale the battery does (its tile), or may do (a write without
    // an answer): a battery someone else put on self-consumption is left
    // alone, as the plan run does ('X').
    const sells =
      this.unsure() || (b.mode() === 'homey' && (b.targetPower() ?? 0) < 0);
    // A charge read that hangs holds the sale within the minute
    // once more was sold than the read would surely have shown.
    let frozen = false;
    if (soc !== undefined) {
      this.readWatch();
      this.saleReads = keepReads(this.saleReads, input.nowMs, soc);
      const c = countSale(this.saleCount, {
        nowMs: input.nowMs,
        soc,
        sale: true,
        soldW: this.soldW(b, input.socketW, input.config.ownW, this.lastPvW),
        w: Math.max(0, -sp),
        capKwh: input.config.capKwh,
      });
      this.saleCount = c.count;
      this.keepWatch();
      frozen = c.hangs && sp < 0 && sells;
    }
    // On the lowest read of the last minutes (a read that jitters).
    const lowest = saleStopRead(this.saleReads, soc, this.lastPvW);
    const low =
      sp < 0 &&
      sells &&
      lowest !== null &&
      lowest <= tradeStopPct(input.config, -sp);
    // A hold the battery did not confirm, or does not keep.
    const again =
      !low &&
      sp === 0 &&
      (this.unsure() ||
        this.holdBroken(b, input.nowMs, prevSock, input.config.ownW));
    if (!low && !frozen && !again) return;
    const now = input.nowMs;
    const before = { mode: s.mode, sp };
    if (low || frozen) {
      s.sp = 0;
      // Its own reason (before 'U', "het laadvermogen is aangepast
      // aan het plan").
      s.why = low ? 'R' : 'T';
      if (low) this.sale.stopQ = now - (now % 900_000);
    }
    const w = await this.write(b, { kind: 'power', watts: 0 });
    s.wr = { t: new Date(now).toISOString(), ok: w.ok ? true : 'E', ms: w.ms };
    if (!w.ok) {
      this.deps.error('Sale stop not confirmed:', w.error ?? 'no answer');
      return;
    }
    await this.tellStand(
      now,
      localTime(now, input.config.timeZone).hm,
      before,
      s
    );
  }

  /**
   * What the battery sold since the last look (W), for `countSale`:
   * what Live asked (after a start: the tile), at most what the socket shows,
   * less the DC solar into the battery (review).
   */
  private soldW(
    b: LiveBattery,
    socketW: number | null | undefined,
    ownW: number,
    pvW: number | null
  ): number {
    const tile = b.mode() === 'homey' ? -(b.targetPower() ?? 0) : 0;
    const s = this.state;
    const asked =
      s === null ? tile : this.active && s.mode === 'homey' ? -Number(s.sp) : 0;
    return soldWatts({ askedW: asked, socketW, ownW, tileW: tile, pvW });
  }

  /**
   * Live held a sale already (0 W, and the tile shows it), but the
   * battery may sell all the same (`holdBroken`): a sale write it did after
   * the hold. Only while the hold stands since an earlier look, so the
   * socket shows what the battery does under it.
   */
  private holdBroken(
    b: LiveBattery,
    nowMs: number,
    prevSocketW: number | null,
    ownW: number
  ): boolean {
    const s = this.state;
    return (
      this.active &&
      this.sale !== null &&
      s !== null &&
      s.mode === 'homey' &&
      Number(s.sp) === 0 &&
      b.mode() === 'homey' &&
      Math.abs(b.targetPower() ?? NaN) < 50 &&
      holdBroken({
        nowMs,
        socketW: this.lastSock,
        prevSocketW,
        ownW,
        saleW: this.sale.w,
        unsureSaleMs: this.unsureSale,
      })
    );
  }

  /** The socket reading of this look kept; the last one returned. */
  private lookSock(w: number | null | undefined): number | null {
    const prev = this.lastSock;
    this.lastSock = typeof w === 'number' && Number.isFinite(w) ? w : null;
    return prev;
  }

  /** Review: the sale watch kept before a restart, read once. */
  private readWatch(): void {
    if (this.watchRead) return;
    this.watchRead = true;
    try {
      const raw = this.deps.store?.()?.getMeta(SALE_WATCH_META) ?? null;
      this.watchKept = raw;
      this.saleWatch = readSaleWatch(raw);
      this.saleCount = readSaleCount(raw);
      this.saleReads = readSaleReads(raw);
    } catch (error) {
      this.deps.error('Sale watch not read:', error);
    }
  }

  /** Review: keep the sale watch when it changed ('' = none). */
  private keepWatch(): void {
    const json = keptSaleWatch(this.saleWatch, this.saleCount, this.saleReads);
    if (json === (this.watchKept ?? '')) return;
    try {
      const st = this.deps.store?.() ?? null;
      if (st === null) return;
      st.setMeta(SALE_WATCH_META, json);
      this.watchKept = json;
    } catch (error) {
      this.deps.error('Sale watch not kept:', error);
    }
  }

  /**
   * 0.4.17: the group guard set (w) or lifted (null) its ceiling.
   * A charge setpoint above it is lowered at once; when lifted, the next
   * plan run (≤ 5 min) sets the plan's own setpoint again. Returns whether
   * a write was needed and went well (null: nothing written). 0.4.27:
   * `again` writes it once more to a battery that does not follow its
   * setpoint. Never throws.
   */
  async setGroupCap(
    capW: number | null,
    again = false
  ): Promise<boolean | null> {
    this.groupCap = capW;
    const b = this.deps.battery();
    if (capW === null || !this.active || b === null) return null;
    const now = this.powerW();
    if (now === null || (now <= capW + 50 && !again)) return null;
    const watts = Math.min(
      this.asked() ?? now,
      capW,
      this.shaveCap ?? Infinity
    );
    const w = await this.write(b, { kind: 'power', watts });
    if (this.state !== null && w.ok) {
      this.state.sp = watts;
      this.state.why = 'K';
    }
    if (!w.ok)
      this.deps.error('Group ceiling not written:', w.error ?? 'no answer');
    return w.ok;
  }

  /**
   * What a run decided (`s`), held under the user's own limit for the grid.
   * Only ever lower than it was, and only a charge the plan chose. Returns
   * whether it was lowered.
   */
  private shaveOver(
    input: LiveRunInput,
    s: ExecState,
    planW: number,
    q0: number
  ): boolean {
    const { shave } = input;
    const mine = shave !== undefined && !shave.fixed.includes(q0);
    const sp = mine && s.mode === 'homey' ? Math.max(0, Number(s.sp)) : 0;
    // What it would charge with if the plan did not reckon with the limit. A
    // charge the plan brings down to 0 W for the limit is no other plan: the
    // ceiling goes on, or the charging would come back at the next run
    // instead of after 10 minutes.
    const free = Math.max(
      sp,
      Math.min(planW, input.config.spMaxW, this.groupCap ?? Infinity)
    );
    const held =
      mine && s.mode === 'homey' && Number(s.sp) === 0 && s.a.startsWith('G');
    const want = held ? free : sp;
    this.shaveWant = want;
    this.shaveFree = want > 0 ? free : 0;
    this.shaveCap =
      shave === undefined
        ? null
        : (this.deps.shave?.run({
            nowMs: input.nowMs,
            limitW: shave.limitW,
            p1W: input.p1W,
            socketW: input.socketW,
            ownW: input.config.ownW,
            wantW: want,
            spW: this.powerW(),
            paper: false,
          }) ?? null);
    if (this.shaveCap !== null && sp > this.shaveCap) {
      s.sp = this.shaveCap;
      s.why = 'P';
      return true;
    }
    // Held back by the limit, the plan asks a little more or less every
    // quarter, as the house does. A little more is not worth a command.
    const b = this.deps.battery();
    const now = b?.mode() === 'homey' ? (b.targetPower() ?? 0) : 0;
    if (planW > 0 && now > 0 && sp > now && sp - now < SHAVE_LESS_W) {
      s.sp = now;
      return true;
    }
    return false;
  }

  /**
   * The last decision as it was before the user's own limit lowered it, so
   * that the next one is the same as without that limit.
   */
  private unshaved(s: ExecState | null): ExecState | null {
    return s?.why === 'P' && this.shaveWant > Number(s.sp)
      ? { ...s, sp: this.shaveWant }
      : s;
  }

  /**
   * The minute check itself put the battery on self-consumption after the
   * last run, in the quarter before this one: nobody else did.
   */
  private afterOverload(s: ExecState | null, now: number): ExecState | null {
    return s !== null && this.fast?.q === s.q && s.q !== now - (now % 900_000)
      ? { ...s, wr: undefined }
      : s;
  }

  /** For the look of every minute (`peak-shave.ts`). */
  shaveSeen(): Pick<ShaveAsk, 'wantW' | 'spW'> & {
    freeW: number;
    hold: boolean;
  } {
    const s = this.state;
    return {
      wantW: this.shaveWant,
      freeW: this.shaveFree,
      spW: this.powerW(),
      hold:
        this.active &&
        s !== null &&
        sunHolds(s) &&
        this.groupCap === null &&
        this.deps.sun?.busy() !== true,
    };
  }

  /**
   * The minute check set (w) or lifted (null) the ceiling of the user's own
   * limit, as `setGroupCap` does: lower at once, up at the next plan run. It
   * never writes above the group's ceiling. Never throws.
   */
  async setShaveCap(
    capW: number | null,
    nowMs: number,
    again = false
  ): Promise<boolean | null> {
    this.shaveCap = capW;
    const b = this.deps.battery();
    if (capW === null || !this.active || b === null) return null;
    // A write goes on: the next minute.
    if (this.shaveWant <= 0 || this.writing > 0) return null;
    const now = this.powerW();
    if (now === null || (now <= capW + 50 && !again)) return null;
    const watts = Math.min(
      this.asked() ?? now,
      capW,
      this.groupCap ?? Infinity
    );
    if (!again) this.shaveMs = nowMs;
    const w = await this.write(b, { kind: 'power', watts });
    if (this.state !== null && w.ok) {
      this.state.sp = watts;
      this.state.why = 'P';
    }
    if (!w.ok) {
      this.deps.error('Charge ceiling not written:', w.error ?? 'no answer');
    }
    return w.ok;
  }

  /**
   * 0.4.27: Live lets go, for whatever reason: nothing is steered any more
   * and the battery goes to self-consumption. Says how that went; when the
   * battery did not confirm, `handBack` tries again later.
   */
  private async letGo(
    selfMode: SelfMode,
    nowMs: number,
    b = this.deps.battery()
  ): Promise<HandedBack> {
    this.deps.sun?.over('live', nowMs);
    this.deps.shave?.over('live', nowMs);
    this.active = false;
    this.state = null;
    this.fast = null;
    this.guard = null;
    this.told = null;
    this.failTold = null;
    this.groupCap = null;
    this.shaveCap = null;
    this.shaveWant = 0;
    this.shaveFree = 0;
    this.shaveMs = null;
    this.readWatch();
    this.saleWatch = null;
    this.saleCount = null;
    this.saleReads = null;
    this.unsureSale = null;
    this.saleEnd = false;
    this.lastSock = null;
    this.keepWatch();
    this.sale = null;
    this.lastP1 = null;
    this.lastSoc = null;
    this.anyCharge = false;
    this.orderedBack = null;
    this.away = null; // 0.5.9: bookkeeping of an outage only
    this.backMs = null;
    if (b === null || b.mode() === null) {
      return this.isDue() ? 'away' : 'ok';
    }
    const w = await this.write(b, { kind: 'self', mode: selfMode });
    if (w.ok) return 'ok';
    this.deps.error(
      'Hand back to self-consumption failed:',
      w.error ?? 'no answer'
    );
    return 'failed';
  }

  /**
   * Leave live: back to self-consumption (the battery regulates itself),
   * when the app was steering. The message is put on the timeline: `text`
   * words it, knowing how the hand-back went and whether Live was steering.
   * `otherSteers`: another steering has the battery now, so the app tries
   * to hand it back once and not again later.
   * 0.6.0: `refused`: Live was refused (`liveStoppedText`), which is said
   * also when the app was not steering yet. Before, that was read from the
   * first words of the text ("Live gestopt"); those now follow the language.
   */
  async stop(
    nowMs: number,
    selfMode: SelfMode,
    text: EndText,
    otherSteers = false,
    refused = false
  ): Promise<void> {
    const wasActive = this.active;
    let back: HandedBack = wasActive ? await this.letGo(selfMode, nowMs) : 'ok';
    if (otherSteers) {
      this.keepDue('');
      if (back !== 'ok') back = 'given';
    }
    this.deps.toShadow();
    if (wasActive || refused) await this.say(text(back, wasActive), 'problem');
    void nowMs;
  }

  /**
   * Leave live because the user chose shadow or off. 0.4.27: also when Live
   * ended before without the battery confirming, or before a restart of the
   * app. Nothing when someone else took over since (another tile).
   * `noPlan`: not the user, but no plan yet after a restart (Live stays on).
   */
  async handBack(
    nowMs: number,
    selfMode: SelfMode,
    noPlan = false
  ): Promise<void> {
    if (this.leaving) return;
    const first = this.active;
    if (!first) {
      const due = this.due();
      const b = this.deps.battery();
      if (due === '' || b === null || b.mode() === null) return;
      if (due === null) {
        // No database: the tile says whether it is on Homey control.
        if (b.mode() !== 'homey') return;
      } else if (tileOf(b) !== due.replace('?', '')) {
        this.keepDue('');
        return;
      }
    }
    const back = await this.letGo(selfMode, nowMs);
    if (first || back === 'ok') {
      await this.say(
        handBackText(back, selfMode, noPlan, this.lang()),
        back === 'ok' ? 'steer' : 'problem'
      );
    }
    void nowMs;
  }

  /**
   * 0.5.9: a plan run (also one that failed, `runWithoutPlan`) found the
   * battery away while Live steers: since when is kept for the page, and
   * after 15 minutes in a row one message says that the battery keeps its
   * last order. Never throws, writes nothing.
   */
  private async awayLook(nowMs: number, timeZone: string): Promise<void> {
    const step = awayStep(this.away, nowMs);
    this.away = step.state;
    if (!step.tell) return;
    const s = this.state;
    await this.say(
      awayText(
        this.lang(),
        localTime(nowMs, timeZone).hm,
        s === null
          ? null
          : {
              mode: this.deps.sun?.phase() === 'on' ? 'device' : s.mode,
              sp: Number(s.sp),
            }
      ),
      'problem'
    );
  }

  private async tellStand(
    now: number,
    hm: string,
    before: { mode: string; sp: number },
    s: ExecState,
    /** M194: the run that decided this, for "until when". Words only. */
    input?: LiveRunInput
  ): Promise<void> {
    const q0 = now - (now % 900_000);
    const base = this.told ?? { ...before, q: 0 };
    const cNew = standOf(s.mode, s.sp);
    const cOld = standOf(base.mode, base.sp);
    const kind =
      cNew !== cOld
        ? 'stand'
        : cNew === 'L' && Math.abs(s.sp - base.sp) >= 100 && base.q !== q0
          ? 'setpoint'
          : '';
    if (!kind) return;
    const lang = this.lang();
    const why = s.why ?? 'H';
    const until = input ? this.until(input, now, hm, s, why, lang) : null;
    await this.say(
      this.word(tell =>
        kind === 'stand'
          ? switchedText(hm, s, base, why, lang, tell, until)
          : chargePowerText(hm, s.sp, base.sp, why, lang, tell, until)
      )
    );
    this.told = { mode: s.mode, sp: s.sp, q: q0 };
  }

  /** M194: "05:00", or "morgen 17:00" when today has that time as well. */
  private until(
    input: LiveRunInput,
    now: number,
    hm: string,
    s: ExecState,
    why: NonNullable<ExecState['why']>,
    lang: TextLang
  ): string | null {
    const at = shortUntil(input.plan.rows, now, s, why);
    if (at === null) return null;
    const zone = input.config.timeZone;
    const end = localTime(at, zone);
    if (end.date === localTime(now, zone).date) return end.hm;
    // Further than tomorrow: a time alone would say the wrong day.
    if (end.date !== localTime(now + 86_400_000, zone).date) return null;
    return end.hm <= hm
      ? end.hm
      : `${pick(lang, 'morgen', 'tomorrow')} ${end.hm}`;
  }

  /** 0.6.11: one message, in the words used longest ago (`wording.ts`). */
  private word(make: (tell: Tell) => string): string {
    return this.deps.words?.message(make) ?? make(usualWords);
  }

  private async say(
    text: string,
    kind: 'steer' | 'problem' = 'steer'
  ): Promise<void> {
    try {
      await this.deps.notify(text, kind);
    } catch (error) {
      this.deps.error('Timeline message failed:', error);
    }
  }
}
