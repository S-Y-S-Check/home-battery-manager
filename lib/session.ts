import { AeccClient, RequestQueue } from './transport/client';
import type { SerialEchoStatus } from './transport/client';
import type { SocketFactory } from './transport/connection';
import type { Logger } from './logger';
import { describeError, silentLogger } from './logger';
import type { BrandId, DeviceIdentity, Direction, EnergyFrame } from './types';
import { CLEANERS, type CleanerContext } from './protocol/cleaners';
import { getBrandProfile, type OrderBase } from './protocol/brands';
import {
  isNear,
  kindOf,
  OrderBaseWatch,
  type BaseKept,
  type BaseSaid,
} from './protocol/order-base';
import { OwnStaleCounter, type OwnStaleStats } from './protocol/data-fresh';
import { FrameGuard, type FrameGuardStats } from './protocol/frame-guard';
import {
  derive,
  frameUnits,
  parseEnergyFrame,
  systemValue,
  wallPowerSignalW,
  type DerivedTelemetry,
} from './protocol/telemetry';
import {
  AI_BY_FIRMWARE_MS,
  AI_STAYS_OFF_FIRMWARE,
  aiAfterOrder,
  compareVerify,
  planMaxSoc,
  planMinSoc,
  planSetpoint,
  planWorkMode,
  SWITCHES_AGAIN,
  wholeWatts,
  workModeFromRegisters,
  type ControlPayload,
  type SetpointLimits,
  type SetpointPlan,
  type VerifyEntry,
  type WorkMode,
} from './protocol/control';
import { CheckRoute, type CheckBy } from './protocol/check-route';
import {
  allThere,
  compareNamed,
  compareRegisters,
  namesOf,
  sameByName,
  SHOWN_BY_NAME_MS,
  slotMeaning,
  verifiedOf,
} from './protocol/named-check';
import { ControlOff, controlOn } from './protocol/control-off';
import { ControlNotes, type ControlNote } from './protocol/control-note';
import {
  orderIn,
  OrderRepeat,
  repeatable,
  RepeatBrake,
  REPEAT_AT_MS,
} from './protocol/order-repeat';
import { decodeSlot } from './protocol/slot';
import { parsePlugs, type PlugReading } from './protocol/plugs';
import {
  readRegister,
  ResponseShapeError,
  unwrapContainer,
} from './protocol/frames';
import {
  REG_AI_SMART_CHARGE,
  REG_AI_SMART_DISC,
  REG_CONTROL_TIME1,
  REG_CUSTOM_MODE,
  REG_EMS_ENABLE,
  REG_MAX_SOC,
  REG_MIN_SOC,
  REG_SCHEDULE_MODE,
} from './protocol/registers';

const DEFAULT_POLL_INTERVAL_MS = 5000;
const MIN_POLL_INTERVAL_MS = 2000;
const DEFAULT_VERIFY_INTERVAL_MS = 60000;
const RSSI_REFRESH_INTERVAL_MS = 60000;
const FAILURE_TOLERANCE = 5;
// 0.6.9: and by time: without any answer for this long (or 2.5 polls when
// those are far apart). A battery without an address took five minutes.
export const SILENT_MS = 100_000;
const DEFAULT_MIN_SOC = 10;
const DEFAULT_MAX_SOC = 100;
const WRITE_VERIFY_DELAY_MS = 500;
const WRITE_RETRY_ATTEMPTS = 2;
const WRITE_RETRY_DELAY_MS = 1000;
const WRITE_RETRY_OUTAGE_STREAK = 3;
// 0.7.1: the look whether an order without an answer is in the battery: not
// longer, because the order goes out again when it says nothing.
const ARRIVED_LOOK_MS = 2000;
const WRITE_HISTORY_MAX = 20;
// 0.6.7: a battery that was away and then calls every answer stale counts as
// back after this long: the limit the steering puts on the age of its data
// (exec.ts, guard.ts). It then does what it does with any old data: it hands
// the battery back to itself. Without a battery it could not even do that.
export const STALE_IS_BACK_MS = 120_000;
// 0.6.7: the check of a command by name. A battery that is asked this way
// answered it before, within a second (measured); a longer wait would only
// hold up the next command. Never longer than the usual read time-out.
const DEFAULT_CHECK_TIMEOUT_MS = 5000;
// 0.6.7: when the check of a command differs, the battery is asked again this
// long after the command, for what the app shows, and once more after
// SHOWN_BY_NAME_MS, for the message: it may be slow to show a new command. A
// first difference that is found later is looked up again after this long.
const LOOK_AGAIN_MS = 15_000;
// That look got no answer: once more after this, then no more.
const LOOK_AGAIN_RETRY_MS = 60_000;
const LOOK_AGAIN_TRIES = 2;
// 0.6.10: how often the two switches go out again for one command, as long as
// the battery does not confirm them.
const SWITCHES_AGAIN_MAX = 3;
// 0.7.1: an order that is not followed: so often the battery is asked whether it
// holds it, before it goes out with the other 3020 (order-base.ts).
const BASE_LOOKS_MAX = 3;
// 0.7.1: a reading of longer ago says nothing of what the battery does now.
const POWER_FRESH_MS = 30_000;
// 0.7.1: the look that decides whether an order that went out again helped may
// come this much sooner than planned.
const AGAIN_SOONER_MS = 15_000;
const BASE_LOOK_MS = 60_000;
// 0.7.1: on self-consumption without AI no order comes for hours or days. So
// often the battery is asked whether it still stands that way: only to tell.
const SELF_LOOK_MS = 10 * 60_000;
const SELF_LOCAL = 'work_mode(self_consumption_local)';
const CONTROL_LIST_RESPONSE = 'energycontrolparameterslist';

// Opaque timer handle: never inspected, only ever round-tripped back to
// clearTimeout. Kept as unknown (not a Node type) so this stays swappable
// for homey.setTimeout's own handle type.
export type SchedulerHandle = unknown;

/**
 * All time/scheduling in this module goes through this interface, never a
 * bare setTimeout, so it is fake-timer testable and Homey can pass
 * this.homey.setTimeout for cleanup on unload.
 */
export interface Scheduler {
  setTimeout(handler: () => void, ms: number): SchedulerHandle;
  clearTimeout(handle: SchedulerHandle): void;
  now(): number;
}

// Real-timer Scheduler, handy for integration tests and any non-Homey host.
export const systemScheduler: Scheduler = {
  setTimeout: (handler, ms) => setTimeout(handler, ms),
  clearTimeout: handle => clearTimeout(handle as NodeJS.Timeout),
  now: () => Date.now(),
};

export interface AeccSessionOptions {
  host: string;
  port: number;
  brand: BrandId;
  /**
   * 0.7.1: 3020 with an own order of a Sunpura, and watched whether the battery
   * follows it (order-base.ts). Absent: 6, and not watched, as before.
   */
  orderBase?: OrderBase;
  /**
   * 0.7.1: false: an order never goes out more often than until 0.7.0, whatever
   * the battery makes of it. Default true.
   */
  orderAgain?: boolean;
  limits: SetpointLimits;
  scheduler: Scheduler;
  pollIntervalMs?: number;
  verifyIntervalMs?: number;
  startDelayMs?: number;
  logger?: Logger;
  // Transport tuning passthrough. Production omits these and gets the
  // ported defaults; tests use them for short real timeouts instead of
  // mixing fake timers with the real simulator's socket I/O.
  connectTimeoutMs?: number;
  readTimeoutMs?: number;
  deviceManagementTimeoutMs?: number;
  // 0.6.7: for the check of a command by name; readTimeoutMs still caps it.
  checkTimeoutMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  closeGraceMs?: number;
  socketFactory?: SocketFactory;
}

export interface AeccSessionUpdatableOptions {
  pollIntervalMs?: number;
  verifyIntervalMs?: number;
  limits?: SetpointLimits;
  brand?: BrandId;
  orderBase?: OrderBase;
  orderAgain?: boolean;
}

export interface SessionSnapshot {
  brand: BrandId;
  telemetry: DerivedTelemetry | null;
  identity: DeviceIdentity | null;
  workMode: WorkMode | null;
  commandedTargetPowerW: number;
  minSoc: number;
  maxSoc: number;
  hasStorageList: boolean;
  available: boolean;
  consecutiveFailedPolls: number;
  lastPollAtMs: number | null;
  lastGoodPollAtMs: number | null;
  frameGuard: FrameGuardStats;
  // 0.6.7: answers the battery itself called stale (data-fresh.ts); the
  // session always sets it.
  ownStale?: OwnStaleStats;
  // 0.5.0: the plugs in the frame in use (PlugInfoList), serials
  // hashed. Undefined until the first frame; empty when it has none.
  plugs?: PlugReading[];
}

// How long one control write took (0.2.8, time-outs): waiting behind an
// earlier write, and the write itself until the battery acknowledged it,
// retries included. The read-back check after it is not part of either.
export interface WriteTiming {
  waitMs: number;
  writeMs: number;
}

export interface WriteHistoryEntry extends WriteTiming {
  timestampMs: number;
  operation: string;
  payload: ControlPayload;
  attempts: number;
  ok: boolean;
  verify: VerifyEntry[] | null;
  /** 0.7.1: the same order for the 1st or 2nd time more (order-repeat.ts). */
  again?: number;
}

/**
 * 0.6.7: the last command for the mode or the power, and whether the app
 * found it in the battery. A charge limit is no such command.
 */
export interface CommandCheck {
  // When the battery confirmed it, or the last attempt ended.
  atMs: number;
  operation: string;
  // The battery confirmed the write.
  answered: boolean;
  // The battery was asked what it holds; without `readAtMs`: no answer yet.
  asked: boolean;
  readAtMs: number | null;
  by: CheckBy | null;
  // Per register; null until something was read.
  entries: VerifyEntry[] | null;
  // This look differed, and the one before it did too.
  twice: boolean;
  // 0.7.1: how often it went out once more because it was not in the battery,
  // when last, and from when on a look says whether that helped
  // (order-repeat.ts); absent: never.
  again?: { times: number; atMs: number; sureMs: number };
  // 0.7.1: a look on self-consumption, long after the order: only to tell. And
  // whether the order is of before this start of the app: then the tile said
  // self-consumption, `atMs` is that start, and nobody knows when it was.
  calm?: true;
  kept?: true;
}

interface Command {
  payload: ControlPayload;
  check: CommandCheck;
  // 0.7.1: what the battery shows by name may lag behind what it holds. It was
  // seen to have come to the order before this one, and this one reads
  // otherwise: so an answer by name tells that this one is in it.
  readonly tells: boolean;
  readonly moves: boolean;
  // 0.7.1: the first order of this start of the app; and seen to have come to
  // this one: it had to change for it, or it was asked long enough after it.
  readonly first: boolean;
  shown: boolean;
  // 0.6.10: its AI was off once (read, or the battery confirmed the switches),
  // or was found on too late: from then on it is somebody's choice. And how
  // often the switches went out again.
  aiLeft: boolean;
  switchesAgain: number;
  // 0.7.1: when it goes out once more; and when it did last, or the first time.
  readonly repeat: OrderRepeat;
  sentAtMs: number;
  // 0.7.1: since when this very order runs, for `watchBase`: given again while
  // the battery holds it, it is no new one (sun-hold.ts does that every 4
  // minutes for as long as the battery does not stand still). And the same for
  // the orders of this kind with this 3020, whatever their power.
  runsMs: number;
  kindMs: number;
  // 0.7.1: the questions before a try with the other 3020, and when the next.
  baseLooks: number;
  baseLookMs: number;
  // 0.7.1: what the looks of the first minutes said, for the steering; and the
  // last look on self-consumption (`calm`), which it does not go by.
  holds: boolean | null;
  selfLookMs: number;
}

// When a command is looked at again, and how often that got no answer.
interface LookAgain {
  dueAtMs: number;
  tries: number;
}

// What readInitialState found on the device before this session wrote
// anything. Kept apart from the live fields, which every write overwrites.
export interface InitialDeviceState {
  minSoc: number | null;
  maxSoc: number | null;
  workMode: WorkMode;
  // Signed like commandedTargetPowerW. Null unless slot 1 was enabled and
  // decoded, as HA's initial_power: a disabled slot is no setpoint at all.
  targetPowerW: number | null;
}

// Private state the diagnostics dump needs and nothing else reads.
export interface SessionDiagnosticsState {
  limits: SetpointLimits;
  pollIntervalMs: number;
  initial: InitialDeviceState | null;
  // The last EnergyParameter response the frame guard accepted, exactly as
  // the device sent it (envelope fields included). A frame the guard holds
  // back does not replace it, as in HA's last_poll.
  lastRawFrame: Record<string, unknown> | null;
  cleanerLastAccepted: Record<string, number>;
  cleanerLastAcceptedAtMs: Record<string, number>;
}

export type SessionEvent =
  | { type: 'snapshot'; snapshot: SessionSnapshot }
  | { type: 'available' }
  // `silentMs`: since the last answer, or since the start without one.
  | { type: 'unavailable'; reason: string; silentMs: number }
  | ({
      type: 'write';
      operation: string;
      ok: boolean;
      attempts: number;
      verify: VerifyEntry[] | null;
      again?: number;
    } & WriteTiming)
  // Emitted only by the periodic drift check, so consumers never have to infer
  // a correction from the surrounding write events. Both values are signed in
  // the Homey convention: positive charges, negative discharges.
  | { type: 'drift'; expectedPowerW: number; foundPowerW: number }
  // 0.6.7: a new command, or what the battery holds of it was looked up.
  // Only to show and to tell: who hears it writes nothing because of it.
  | { type: 'check'; check: CommandCheck }
  // 0.6.9: the battery confirmed an order for mode or power, whoever gave it.
  | { type: 'order'; order: ConfirmedOrder }
  // 0.6.9: a charge limit the battery confirmed, or gave by itself. Null: not
  // known from the battery.
  | { type: 'limits'; limits: SocLimits }
  // 0.6.9: its own control was put off by somebody (true), or is on again.
  | { type: 'chosenOff'; chosen: boolean }
  // 0.7.1: what became of an own order that the battery did not follow; `said`
  // null: only something to keep. `watts`: that order, + = charging.
  | {
      type: 'base';
      said: Exclude<BaseSaid, 'again'> | 'try' | 'reset' | null;
      watts: number;
      kept: BaseKept;
    }
  // 0.7.1: something went out more than once: when that was in the last 24
  // hours, for the limit of a day.
  | { type: 'ordersAgain'; atMs: number[] }
  // 0.7.1: what it said of its own control after a new connection. To note.
  | { type: 'controlNote'; note: ControlNote };

/** 0.6.9: what the battery confirmed: a mode, or a power (+ = charging). */
export type ConfirmedOrder =
  { mode: Exclude<WorkMode, 'custom'> } | { mode: 'custom'; watts: number };

export interface SocLimits {
  minSoc: number | null;
  maxSoc: number | null;
}

export type SessionListener = (event: SessionEvent) => void;

// Reply to the named-field read. `params` is the register map found under
// one of the known container keys, or null when the reply has none; the
// reply's top-level keys are kept either way, never its values.
export interface ControlFieldsResult {
  params: Record<string, unknown> | null;
  responseKeys: string[];
}

// 0.5.0: reply to the documented named read. `response` is the
// reply's `Response` name (null without one), `fields` the object under
// `ControlInfoField` (null when there is none); the top-level keys are kept
// without the envelope, never their values.
export interface ControlListReply {
  response: string | null;
  fields: Record<string, unknown> | null;
  responseKeys: string[];
}

const ENVELOPE_KEYS = new Set([
  'Response',
  'SerialNumber',
  'Target',
  'CommandSource',
]);

/**
 * 0.6.7: the settings in a reply to the named read, or null when it is the
 * answer to another question or holds none.
 */
function listFields(
  reply: ControlListReply | null
): Record<string, unknown> | null {
  if (reply === null) return null;
  const name = reply.response?.toLowerCase() ?? CONTROL_LIST_RESPONSE;
  return name === CONTROL_LIST_RESPONSE ? reply.fields : null;
}

// 0.6.7: a write for the mode or the power, not for a charge limit.
function isCommand(payload: ControlPayload): boolean {
  return REG_CONTROL_TIME1 in payload || REG_CUSTOM_MODE in payload;
}

/** 0.7.1: an own order (a power of the app) with 3 in 3020. */
const ownWith3 = (p: ControlPayload): boolean =>
  p[REG_CUSTOM_MODE] === '1' && p[REG_SCHEDULE_MODE] === '3';

/** 0.7.1: both an own order to do the same, with the same 3020. */
function sameKind(a: ControlPayload, b: ControlPayload): boolean {
  const kind = (p: ControlPayload): string | null => {
    const watts = slotMeaning(p[REG_CONTROL_TIME1])?.watts;
    return p[REG_CUSTOM_MODE] !== '1' || watts === undefined
      ? null
      : `${kindOf(watts)} ${p[REG_SCHEDULE_MODE]}`;
  };
  return kind(a) !== null && kind(a) === kind(b);
}

export function directionOf(targetPowerW: number): Direction {
  return targetPowerW > 0 ? 'charge' : targetPowerW < 0 ? 'discharge' : 'idle';
}

/**
 * Polling and control orchestrator for one AECC device: self-rescheduling
 * poll loop, frame validation/cleaning, and serialised writes with retry and
 * post-write verification.
 */
export class AeccSession {
  private readonly client: AeccClient;
  private readonly scheduler: Scheduler;
  private readonly logger: Logger;
  private readonly frameGuard = new FrameGuard();
  private readonly ownStale = new OwnStaleCounter();
  private readonly writeQueue = new RequestQueue();
  private readonly listeners = new Set<SessionListener>();
  private readonly cleanerLastAccepted = new Map<string, number>();
  private readonly cleanerLastAcceptedAt = new Map<string, number>();
  private writeHistoryEntries: WriteHistoryEntry[] = [];
  // 0.6.6: the last write as soon as it ended. The history gets it only
  // after the check that follows, up to 10 s later. Read-only outside.
  private lastWriteEntry: WriteHistoryEntry | null = null;
  // 0.6.7: how this battery is asked what it holds (check-route.ts), the
  // last command with its check, the second look that is still to come, and
  // how many writes are waiting or on their way.
  private readonly route = new CheckRoute();
  private command: Command | null = null;
  private lookAgain: LookAgain | null = null;
  private readonly brake = new RepeatBrake();
  // The last question by number, and on which connection (check-route.ts).
  private lastNumberAtMs = 0;
  private lastConnection = 0;
  private writesOpen = 0;
  // 0.6.9: does the battery's own control stand off (control-off.ts)?
  private readonly control = new ControlOff();
  private readonly controlNotes = new ControlNotes();

  private brand: BrandId;
  // 0.7.1: which 3020 goes with an own order; and whether anything may go out
  // more often than it did until 0.7.0.
  private readonly baseWatch: OrderBaseWatch;
  private readonly baseWatched: boolean;
  // 0.7.1: own orders with 3020 = 3: one was found in the battery, so it takes
  // them; one was not, also not when it was given once more.
  private takes3 = false;
  private left3 = false;
  private againOn: boolean;
  private limits: SetpointLimits;
  private pollIntervalMs: number;
  private verifyIntervalMs: number;
  private readonly startDelayMs: number;
  private readonly checkTimeoutMs: number;

  private stopped = true;
  // stop() was called: what comes in after that says nothing of the battery.
  private ended = false;
  private pollTimerHandle: SchedulerHandle | null = null;

  private telemetry: DerivedTelemetry | null = null;
  private identity: DeviceIdentity | null = null;
  private workMode: WorkMode | null = null;
  private commandedTargetPowerW = 0;
  private minSoc = DEFAULT_MIN_SOC;
  private maxSoc = DEFAULT_MAX_SOC;
  // 0.6.9: the limits the battery confirmed or gave; else the two above are
  // the usual ones, or those kept from before (keepLimits).
  private known: SocLimits = { minSoc: null, maxSoc: null };
  private hasStorageList = false;
  private rssiSupported = false;
  private initialState: InitialDeviceState | null = null;
  private lastRawFrame: Record<string, unknown> | null = null;
  private plugs: PlugReading[] | undefined = undefined;

  private consecutiveFailedPolls = 0;
  private unavailableEmitted = false;
  // 0.6.9: the last answer to a poll, stale or not (at first the start), and
  // the timer that ends the wait for the next one.
  private lastAnswerAtMs = 0;
  // 0.7.1: the connection of the last good poll, and since when it is that one.
  private polledConnection = 0;
  private connectedAtMs = 0;
  // 0.7.1: how long the look on self-consumption took in this poll cycle.
  private selfLookTookMs = 0;
  private silenceTimer: SchedulerHandle | null = null;
  // 0.6.7: since when every answer was one the battery calls stale.
  private staleSinceMs: number | null = null;
  private lastPollAtMs: number | null = null;
  private lastGoodPollAtMs: number | null = null;
  private lastRssiRefreshAtMs: number | null = null;
  private lastDriftCheckAtMs: number | null = null;

  constructor(options: AeccSessionOptions) {
    this.brand = options.brand;
    this.baseWatch = new OrderBaseWatch(options.orderBase ?? '6');
    this.baseWatched = options.orderBase !== undefined;
    this.againOn = options.orderAgain ?? true;
    this.limits = options.limits;
    this.scheduler = options.scheduler;
    this.logger = options.logger ?? silentLogger;
    this.pollIntervalMs = Math.max(
      options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
      MIN_POLL_INTERVAL_MS
    );
    this.verifyIntervalMs =
      options.verifyIntervalMs ?? DEFAULT_VERIFY_INTERVAL_MS;
    this.startDelayMs = options.startDelayMs ?? 0;
    this.checkTimeoutMs = options.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
    this.client = new AeccClient({
      host: options.host,
      port: options.port,
      connectTimeoutMs: options.connectTimeoutMs,
      readTimeoutMs: options.readTimeoutMs,
      deviceManagementTimeoutMs: options.deviceManagementTimeoutMs,
      backoffBaseMs: options.backoffBaseMs,
      backoffMaxMs: options.backoffMaxMs,
      closeGraceMs: options.closeGraceMs,
      socketFactory: options.socketFactory,
      logger: this.logger,
    });
  }

  get snapshot(): SessionSnapshot {
    return {
      brand: this.brand,
      telemetry: this.telemetry,
      identity: this.identity,
      workMode: this.workMode,
      commandedTargetPowerW: this.commandedTargetPowerW,
      minSoc: this.minSoc,
      maxSoc: this.maxSoc,
      hasStorageList: this.hasStorageList,
      available: !this.unavailableEmitted,
      consecutiveFailedPolls: this.consecutiveFailedPolls,
      lastPollAtMs: this.lastPollAtMs,
      lastGoodPollAtMs: this.lastGoodPollAtMs,
      frameGuard: this.frameGuard.stats,
      ownStale: this.ownStale.stats,
      plugs: this.plugs,
    };
  }

  get writeHistory(): WriteHistoryEntry[] {
    return [...this.writeHistoryEntries];
  }

  /** 0.6.6: the last write, answered or not, before its check. */
  get lastWrite(): WriteHistoryEntry | null {
    return this.lastWriteEntry;
  }

  /** 0.6.7: the last command for mode or power, and its check. */
  get lastCheck(): CommandCheck | null {
    return this.command?.check ?? null;
  }

  /**
   * 0.6.7: whether the battery holds the last command, when that was written at
   * or after this moment; null: not known. For the steering. 0.7.1: by the looks
   * of the first minutes, as it always was: those on self-consumption are only
   * to tell.
   */
  holdsSince(sinceMs: number): boolean | null {
    const command = this.command;
    return command === null || command.check.atMs < sinceMs
      ? null
      : command.holds;
  }

  /**
   * 0.7.1: right after a start of the app, when its tile says self-consumption:
   * that is what the battery has to hold until the next order. Only looked at
   * and told, never sent.
   */
  keepSelf(): void {
    if (this.command !== null) return;
    const payload = planWorkMode('self_consumption_local', this.brand);
    const nowMs = this.scheduler.now();
    const command = this.newCommand(payload, SELF_LOCAL, nowMs, true, false);
    command.aiLeft = true;
    command.check = { ...command.check, kept: true };
    this.command = command;
  }

  /** 0.6.9: an order or a limit waits or is on its way. */
  get writing(): boolean {
    return this.writesOpen > 0;
  }

  /** 0.6.9: the battery says that its own control is off. */
  get controlOff(): boolean {
    return this.brand === 'sunpura' && this.control.off;
  }

  /**
   * 0.6.9: the battery came back with its own control off, and nothing was
   * sent since that put it on: the last order is due again.
   */
  get orderLost(): boolean {
    return (
      this.brand === 'sunpura' &&
      !this.writing &&
      this.control.due(this.scheduler.now())
    );
  }

  /** 0.6.9: before a restart of the app somebody had put its control off. */
  keepChosenOff(): void {
    this.control.keepChosenOff();
  }

  /**
   * 0.6.9: the limits the battery confirmed before a restart of the app. An
   * S2400 never says which it holds, so without these the app began with
   * 10 and 100 % again. What the battery itself gave goes first.
   */
  keepLimits(kept: SocLimits): void {
    if (this.known.minSoc === null) this.minSoc = kept.minSoc ?? this.minSoc;
    if (this.known.maxSoc === null) this.maxSoc = kept.maxSoc ?? this.maxSoc;
  }

  /** 0.5.6: the client's serial-rule counters, read-only. */
  get serialEcho(): SerialEchoStatus {
    return this.client.serialEchoStatus;
  }

  get diagnosticsState(): SessionDiagnosticsState {
    return {
      limits: this.limits,
      pollIntervalMs: this.pollIntervalMs,
      initial: this.initialState,
      lastRawFrame: this.lastRawFrame,
      cleanerLastAccepted: Object.fromEntries(this.cleanerLastAccepted),
      cleanerLastAcceptedAtMs: Object.fromEntries(this.cleanerLastAcceptedAt),
    };
  }

  /**
   * Reads control registers for the diagnostics dump. Goes through the same
   * client queue as polling, so it waits for an in-flight poll rather than
   * opening anything of its own. Null when the device did not answer;
   * throws ResponseShapeError when it answered without a register map.
   */
  async readControlRegisters(
    addresses: number[]
  ): Promise<Record<string, unknown> | null> {
    const resp = await this.client.getControlParameters(addresses);
    if (resp === null) return null;
    const params = unwrapContainer(resp, 'control');
    if (params === null) throw new ResponseShapeError(Object.keys(resp));
    // Silence says nothing here: the diagnostics ask a very wide range.
    if (addresses.some(a => readRegister(params, String(a)) !== undefined)) {
      this.route.noteRegisters(true);
    }
    return params;
  }

  // 0.6.7: a read by register number for the app itself, with the lesson
  // whether this battery answers it (check-route.ts). `alive`: the battery
  // answered something else just before, so silence is about this question.
  private async readRegisters(
    addresses: number[],
    alive: boolean,
    maxWaitMs?: number
  ): Promise<Record<string, unknown> | null> {
    this.lastNumberAtMs = this.scheduler.now();
    const resp = await this.client.getControlParameters(addresses, maxWaitMs);
    const params = unwrapContainer(resp, 'control');
    if (addresses.some(a => readRegister(params, String(a)) !== undefined)) {
      this.route.noteRegisters(true);
    } else if (alive && this.connected) {
      this.route.noteRegisters(false);
    }
    return params;
  }

  // No request failed on the connection itself since the last answer.
  private get connected(): boolean {
    return !this.ended && this.client.consecutiveFailures === 0;
  }

  /**
   * Reads named control fields (`RegControlField`) through the same queue as
   * polling. Null when the device did not answer. The reply shape of this
   * variant is not documented, so a reply without a known container key is
   * returned with params null instead of throwing.
   */
  async readControlFields(
    names: readonly string[]
  ): Promise<ControlFieldsResult | null> {
    const resp = await this.client.getControlFields(names);
    if (resp === null) return null;
    return {
      params: unwrapContainer(resp, 'control'),
      responseKeys: Object.keys(resp).filter(key => !ENVELOPE_KEYS.has(key)),
    };
  }

  /**
   * 0.5.0: the control settings by name, the way the maker documents
   * it (`Get: "EnergycontrolparametersList"`), through the same queue as
   * polling: one attempt with the usual read timeout. Null when the device
   * did not answer. A read: it never carries a Set. 0.6.7: a good answer,
   * whoever asked, is also how the app learns that this battery answers by
   * name; `maxWaitMs` shortens the time-out.
   */
  async readControlList(
    names: readonly string[],
    maxWaitMs?: number
  ): Promise<ControlListReply | null> {
    const resp = await this.client.getControlParametersList(names, maxWaitMs);
    if (resp === null) return null;
    const reply: ControlListReply = {
      response: typeof resp.Response === 'string' ? resp.Response : null,
      fields: unwrapContainer(resp, 'controlList'),
      responseKeys: Object.keys(resp).filter(key => !ENVELOPE_KEYS.has(key)),
    };
    const fields = listFields(reply);
    if (fields !== null) this.route.noteNames(fields);
    return reply;
  }

  /**
   * 0.6.7: what the battery holds of this write, by name. Null when nothing
   * of it could be read: no names for these registers, no answer, or an
   * answer without any of them.
   */
  private async readByName(
    payload: ControlPayload,
    maxWaitMs = this.checkTimeoutMs
  ): Promise<VerifyEntry[] | null> {
    // 0.6.10: the AI is asked for all the same, or two lost answers early on
    // leave it out, and with it the correction, until the app starts again.
    const names = this.looksSooner(payload)
      ? namesOf(payload)
      : this.route.names(payload);
    if (names.length === 0) return null;
    const reply = await this.readControlList(names, maxWaitMs);
    const fields = listFields(reply);
    if (fields === null) {
      if (reply === null && this.connected) this.route.noteNamesSilent(names);
      return null;
    }
    const entries = compareNamed(payload, fields);
    return verifiedOf(entries) === null ? null : entries;
  }

  /** 0.6.9: how often the battery is read now, for the kWh counters. */
  get pollEveryMs(): number {
    return this.pollIntervalMs;
  }

  subscribe(fn: SessionListener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  async start(): Promise<void> {
    this.stopped = false;
    if (this.startDelayMs > 0) await this.sleep(this.startDelayMs);
    if (this.stopped) return;
    this.lastAnswerAtMs = this.scheduler.now();

    // 0.6.9: whatever one of these three makes of an odd answer, the reading
    // goes on after it.
    await this.pollOnce();
    await this.attempt('start state', () => this.readInitialState());
    await this.attempt('identity', () => this.probeIdentity());
    if (this.stopped) return;

    this.schedulePoll(this.pollIntervalMs);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.ended = true;
    if (this.pollTimerHandle !== null) {
      this.scheduler.clearTimeout(this.pollTimerHandle);
      this.pollTimerHandle = null;
    }
    this.endSilence();
    await this.client.disconnect();
  }

  updateOptions(patch: AeccSessionUpdatableOptions): void {
    if (patch.pollIntervalMs !== undefined) {
      this.pollIntervalMs = Math.max(
        patch.pollIntervalMs,
        MIN_POLL_INTERVAL_MS
      );
    }
    if (patch.verifyIntervalMs !== undefined) {
      this.verifyIntervalMs = patch.verifyIntervalMs;
    }
    if (patch.limits !== undefined) {
      this.limits = patch.limits;
    }
    if (patch.brand !== undefined) {
      this.brand = patch.brand;
    }
    // These send nothing: they count for the next order.
    if (patch.orderAgain !== undefined) this.againOn = patch.orderAgain;
    if (patch.orderBase !== undefined) {
      if (this.baseWatch.choose(patch.orderBase)) this.tellBase(null, 0);
    }
  }

  /** 0.7.1: what was found of 3020 before a start of the app. */
  keepBase(kept: BaseKept): void {
    this.baseWatch.keep(kept);
    this.noteFirmware(this.identity?.firmware);
  }

  /** 0.7.1: what went out more than once before a start of the app. */
  keepOrdersAgain(raw: unknown): void {
    this.brake.keep(raw);
  }

  private countAgain(nowMs: number): void {
    this.brake.sent(nowMs);
    this.emit({ type: 'ordersAgain', atMs: this.brake.times });
  }

  /** 3020 for an own order of this power that goes out now. */
  private baseFor(watts: number): OrderBase {
    return this.againOn
      ? this.baseWatch.baseAt(this.scheduler.now(), kindOf(watts))
      : this.baseWatch.choice;
  }

  private tellBase(
    said: Extract<SessionEvent, { type: 'base' }>['said'],
    watts: number
  ): void {
    this.emit({ type: 'base', said, watts, kept: this.baseWatch.state });
  }

  /** Other firmware: what was found of 3020 was not about this one. */
  private noteFirmware(version: string | undefined): void {
    const { found, triedMs, firmware, did } = this.baseWatch.state;
    const other = this.baseWatch.firmware(version);
    if (found.length === 0 && triedMs === null && did === undefined) return;
    if (other) this.tellBase('reset', 0);
    else if (firmware !== this.baseWatch.state.firmware) this.tellBase(null, 0);
  }

  async readInitialState(): Promise<void> {
    const params = await this.readRegisters(
      [
        Number(REG_EMS_ENABLE),
        Number(REG_CONTROL_TIME1),
        Number(REG_AI_SMART_CHARGE),
        Number(REG_AI_SMART_DISC),
        Number(REG_MIN_SOC),
        Number(REG_MAX_SOC),
        Number(REG_CUSTOM_MODE),
      ],
      this.lastGoodPollAtMs !== null && this.consecutiveFailedPolls === 0
    );
    if (params === null) return;

    const minSocRaw = readRegister(params, REG_MIN_SOC);
    const maxSocRaw = readRegister(params, REG_MAX_SOC);
    const aiCharge = readRegister(params, REG_AI_SMART_CHARGE);
    const aiDischarge = readRegister(params, REG_AI_SMART_DISC);
    const slotRaw = readRegister(params, REG_CONTROL_TIME1);

    const customMode = readRegister(params, REG_CUSTOM_MODE);

    const initial: InitialDeviceState = {
      minSoc: null,
      maxSoc: null,
      workMode: workModeFromRegisters(aiCharge, aiDischarge, customMode),
      targetPowerW: null,
    };
    if (minSocRaw !== undefined) {
      const parsed = Number(minSocRaw);
      if (Number.isFinite(parsed)) initial.minSoc = parsed;
    }
    if (maxSocRaw !== undefined) {
      const parsed = Number(maxSocRaw);
      if (Number.isFinite(parsed)) initial.maxSoc = parsed;
    }
    const decoded = slotRaw === undefined ? null : decodeSlot(slotRaw);
    const slotTargetW =
      decoded === null
        ? null
        : decoded.direction === 'charge'
          ? decoded.powerW
          : decoded.direction === 'discharge'
            ? -decoded.powerW
            : 0;
    if (slotTargetW !== null && slotRaw?.split(',')[0] === '1') {
      initial.targetPowerW = slotTargetW;
    }

    if (initial.minSoc !== null || initial.maxSoc !== null) {
      this.learnLimits(initial);
    }
    if (slotTargetW !== null) this.commandedTargetPowerW = slotTargetW;
    this.workMode = initial.workMode;
    // First successful read only: a later call must not replace what the
    // device held before this session started writing to it.
    if (this.initialState === null) this.initialState = initial;
    this.emitSnapshot();
  }

  async probeIdentity(): Promise<void> {
    const identity = await this.client.getDeviceIdentity();
    if (identity === null) return;
    this.identity = identity;
    this.noteFirmware(identity.firmware);
    if (identity.rssi !== undefined) this.rssiSupported = true;
    this.emitSnapshot();
  }

  async setTargetPower(watts: number): Promise<boolean> {
    this.commandedTargetPowerW = wholeWatts(watts);
    const ok = await this.reapplySetpoint();
    if (ok) this.workMode = 'custom';
    this.emitSnapshot();
    return ok;
  }

  async setWorkMode(mode: WorkMode): Promise<boolean> {
    const base = this.baseFor(this.commandedTargetPowerW);
    const payload = planWorkMode(mode, this.brand, base);
    const ok = await this.loggedWrite(payload, `work_mode(${mode})`, () => {
      if (mode !== 'custom') this.emit({ type: 'order', order: { mode } });
    });
    if (!ok) return false;
    this.workMode = mode;
    if (mode === 'custom') {
      const reapplied = await this.reapplySetpoint();
      this.emitSnapshot();
      return reapplied;
    }
    this.emitSnapshot();
    return true;
  }

  // 0.6.9: a limit counts from the moment the battery confirmed it. Before,
  // one that got lost was shown and went into the next order.
  async setMinSoc(pct: number): Promise<boolean> {
    const ok = await this.loggedWrite(planMinSoc(pct), `min_soc(${pct}%)`, () =>
      this.learnLimits({ minSoc: pct, maxSoc: null })
    );
    this.emitSnapshot();
    return ok;
  }

  async setMaxSoc(pct: number): Promise<boolean> {
    const ok = await this.loggedWrite(planMaxSoc(pct), `max_soc(${pct}%)`, () =>
      this.learnLimits({ minSoc: null, maxSoc: pct })
    );
    this.emitSnapshot();
    return ok;
  }

  /** `why`: said behind the order in the records. */
  async reapplySetpoint(why = ''): Promise<boolean> {
    const targetPowerW = this.commandedTargetPowerW;
    const { brand, hasStorageList } = this;
    // 0.6.9: with the limits as they are when it goes out: a new limit may be
    // on its way in front of it.
    const plan = (): SetpointPlan =>
      this.planPower(targetPowerW, brand, hasStorageList);
    const { direction, powerW } = plan();
    const ok = await this.loggedWrite(
      () => plan().payload,
      `battery_control(${direction}, ${powerW}W)${why}`,
      () =>
        this.emit({
          type: 'order',
          order: { mode: 'custom', watts: targetPowerW },
        })
    );
    this.emitSnapshot();
    return ok;
  }

  private planPower(
    targetPowerW: number,
    brand = this.brand,
    hasStorageList = this.hasStorageList
  ): SetpointPlan {
    const { limits, minSoc, maxSoc } = this;
    return planSetpoint({
      targetPowerW,
      brand,
      limits,
      hasStorageList,
      minSoc,
      maxSoc,
      base: this.baseFor(targetPowerW),
    });
  }

  /**
   * 0.7.1: one good reading while an own order of a Sunpura runs: does the
   * battery follow it (order-base.ts)? If not, the same order goes out once
   * with the other 3020; only when the battery really holds it, and nobody put
   * its AI on or its own control off.
   */
  private async watchBase(nowMs: number): Promise<void> {
    const command = this.command;
    const t = this.telemetry;
    if (this.brand !== 'sunpura' || !this.baseWatched || !this.againOn) {
      return;
    }
    if (command === null || t === null || !command.check.answered) return;
    if (this.writesOpen > 0 || this.control.off) return;
    // Not in the battery at the last look: then its power says nothing of 3020.
    if (command.repeat.missing) return;
    const { payload } = command;
    if (payload[REG_CUSTOM_MODE] !== '1') return;
    const watts = slotMeaning(payload[REG_CONTROL_TIME1])?.watts;
    if (watts === undefined) return;
    const said = this.baseWatch.look({
      nowMs,
      sinceMs: Math.max(command.runsMs, this.connectedAtMs),
      kindMs: Math.max(command.kindMs, this.connectedAtMs),
      watts,
      base: payload[REG_SCHEDULE_MODE] === '3' ? '3' : '6',
      acW: this.acPower(),
      totalW: t.measurePowerW,
      soc: t.socPct,
      minSoc: this.minSoc,
      maxSoc: this.maxSoc,
    });
    if (this.baseWatch.takeNews()) this.tellBase(null, watts);
    if (said === null) return;
    if (said !== 'again') {
      this.tellBase(said, watts);
      return;
    }
    if (command.baseLooks >= BASE_LOOKS_MAX || nowMs < command.baseLookMs) {
      return;
    }
    if (!this.brake.room(nowMs)) return;
    command.baseLooks += 1;
    command.baseLookMs = nowMs + BASE_LOOK_MS;
    let entries = await this.readByName(payload);
    if (entries === null && this.route.afterWrite === 'register') {
      const actual = await this.readRegisters(
        Object.keys(payload).map(Number),
        true,
        this.checkTimeoutMs
      );
      entries = actual && compareRegisters(payload, actual);
    }
    if (this.command !== command || this.writesOpen > 0) return;
    const aiOn = entries?.some(
      e => e.register === REG_AI_SMART_CHARGE && e.match === false
    );
    if (orderIn(entries) !== true || aiOn === true) return;
    this.logger.log(
      `The battery does not follow ${command.check.operation}: once with the other 3020`
    );
    this.beginBase(watts);
    await this.reapplySetpoint(`, 3020=${this.baseFor(watts)}`);
  }

  /** From here on orders like this one go out with the other 3020. */
  private beginBase(watts: number): void {
    const nowMs = this.scheduler.now();
    this.baseWatch.began(nowMs, kindOf(watts));
    this.countAgain(nowMs);
    this.tellBase('try', watts);
  }

  /**
   * 0.6.9: once the writes that wait are done: would an order for this power
   * now say something else than the last one the battery confirmed? After a start
   * of the app that one is not known: true when it is seen to do it. Not after an
   * order without an answer: who gave that one gives it again. And not when
   * the battery no longer holds that order (Standby or AI in the maker's
   * app): a new limit would start an old charge.
   */
  async orderOutdated(watts: number): Promise<boolean> {
    await this.writeQueue.run(() => Promise.resolve());
    if (this.writing) return false; // a newer order; it takes them along
    if (this.controlOff) return false;
    const last = this.command;
    if (last === null) return this.doesNow(watts);
    // 0.7.1: another choice for 3020 alone is no reason: it sends nothing.
    const now = {
      ...this.planPower(watts).payload,
      [REG_SCHEDULE_MODE]: last.payload[REG_SCHEDULE_MODE],
    };
    return (
      last.check.answered &&
      verifiedOf(last.check.entries) !== false &&
      JSON.stringify(last.payload) !== JSON.stringify(now)
    );
  }

  /** Within 15 % (100 W at least): the tile can be of long ago. */
  private doesNow(watts: number): boolean {
    const w = this.telemetry?.measurePowerW ?? 0;
    return Math.abs(w - watts) <= Math.max(100, Math.abs(watts) * 0.15);
  }

  /**
   * 0.6.9: this is another battery than the one the limits were kept of: only
   * what it confirmed or gave itself counts. Returns that.
   */
  dropKeptLimits(): SocLimits {
    this.minSoc = this.known.minSoc ?? DEFAULT_MIN_SOC;
    this.maxSoc = this.known.maxSoc ?? DEFAULT_MAX_SOC;
    return this.known;
  }

  private learnLimits(got: SocLimits): void {
    this.known = {
      minSoc: got.minSoc ?? this.known.minSoc,
      maxSoc: got.maxSoc ?? this.known.maxSoc,
    };
    this.minSoc = this.known.minSoc ?? this.minSoc;
    this.maxSoc = this.known.maxSoc ?? this.maxSoc;
    this.emit({ type: 'limits', limits: this.known });
  }

  private sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise(resolve => {
      this.scheduler.setTimeout(() => resolve(), ms);
    });
  }

  private schedulePoll(delayMs: number): void {
    if (this.stopped) return;
    this.pollTimerHandle = this.scheduler.setTimeout(() => {
      this.pollTimerHandle = null;
      void this.pollOnce().then(() => {
        // 0.7.1: the look on self-consumption moves no reading: the plan goes
        // by the reading of its moment, so another moment is another order.
        const wait = Math.max(0, this.pollIntervalMs - this.selfLookTookMs);
        this.selfLookTookMs = 0;
        this.schedulePoll(wait);
      });
    }, delayMs);
  }

  // 0.6.9: never throws, so the next poll is always planned. An error counts
  // as one failed poll: until 0.6.8 it ended the reading for good, and Homey
  // stops an app for a rejection nobody handles.
  private async pollOnce(): Promise<void> {
    const failedBefore = this.consecutiveFailedPolls;
    try {
      await this.runPollCycle();
    } catch (error) {
      this.logger.error(
        'A reading of the battery failed:',
        describeError(error)
      );
      this.consecutiveFailedPolls = failedBefore + 1;
      await this.attempt('failed reading', () => {
        this.maybeEmitUnavailable();
        this.watchSilence();
        this.emitSnapshot();
      });
    }
  }

  private async attempt(
    what: string,
    step: () => void | Promise<void>
  ): Promise<void> {
    try {
      await step();
    } catch (error) {
      this.logger.error(`Battery, ${what}:`, describeError(error));
    }
  }

  private async runPollCycle(): Promise<void> {
    const nowMs = this.scheduler.now();
    this.lastPollAtMs = nowMs;
    const raw = await this.client.getEnergyParameters();
    const frame = raw !== null ? parseEnergyFrame(raw) : null;
    const ownStale = raw !== null ? this.ownStale.look(raw, nowMs) : null;

    if (frame === null) {
      this.consecutiveFailedPolls += 1;
      this.maybeEmitUnavailable();
      this.watchSilence();
      this.emitSnapshot();
      return;
    }

    this.consecutiveFailedPolls = 0;
    this.lastAnswerAtMs = this.scheduler.now();
    this.endSilence();
    let fresh = false;
    if (ownStale === null) {
      this.staleSinceMs = null;

      const guarded = this.frameGuard.accept(frame);
      fresh = !guarded.held;
      // As HA's last_poll: the last frame the guard accepted, so a dump taken
      // during a hold shows what the app is using, not what it rejected.
      if (!guarded.held) {
        this.lastRawFrame = raw;
        // 0.6.9: not from an answer the app does not believe.
        const before = this.control.chosenOff;
        const connection = this.client.connectionCount;
        const on = controlOn(raw);
        this.control.look(connection, on);
        const chosen = this.control.chosenOff;
        if (chosen !== before) this.emit({ type: 'chosenOff', chosen });
        const note = this.controlNotes.look(connection, on, nowMs);
        if (note !== null && this.brand === 'sunpura') {
          this.emit({ type: 'controlNote', note });
        }
      }
      this.applyFrame(guarded.frame, nowMs);
      this.lastGoodPollAtMs = nowMs;
      if (this.client.connectionCount !== this.polledConnection) {
        this.polledConnection = this.client.connectionCount;
        this.connectedAtMs = nowMs;
      }
      this.maybeEmitAvailable();
    } else {
      // 0.6.7: the battery calls its own data stale: the last good values
      // and their time stay, so their age grows. The connection works, so
      // it is no failed poll; a battery that was away is back with fresh
      // data, or when the stale answers go on for STALE_IS_BACK_MS.
      this.staleSinceMs ??= nowMs;
      if (nowMs - this.staleSinceMs > STALE_IS_BACK_MS) {
        this.maybeEmitAvailable();
      }
      // The shape of the answer is no measurement: the first setpoint may
      // need it.
      if (this.telemetry === null) {
        this.hasStorageList = frameUnits(frame).length > 0;
      }
    }

    // The reading itself is in: an error in what follows is no failed poll.
    await this.attempt('check after the reading', async () => {
      await this.maybeRefreshRssi(nowMs);
      if (!(await this.maybeLookAgain(nowMs))) {
        await this.maybeCheckDrift(nowMs);
      }
      if (fresh) await this.watchBase(nowMs);
    });

    this.emitSnapshot();
  }

  private applyFrame(frame: EnergyFrame, nowMs: number): void {
    const wallPowerW = wallPowerSignalW(frame);
    const rawSoc = systemValue(frame, 'battery_soc');
    const cleanedSoc =
      rawSoc === undefined
        ? null
        : this.runCleaner('battery_soc', rawSoc, wallPowerW, nowMs);
    this.telemetry = derive(frame, cleanedSoc);
    this.hasStorageList = frameUnits(frame).length > 0;
    // From the same frame as the telemetry: during a frame-guard hold that
    // is the last good one, so plugs and battery never disagree in time.
    this.plugs = parsePlugs(frame);
  }

  private runCleaner(
    key: string,
    rawValue: number,
    wallPowerW: number | null,
    nowMs: number
  ): number | null {
    const cleaner = CLEANERS[key];
    if (!cleaner) return rawValue;
    const ctx: CleanerContext = {
      key,
      rawValue,
      lastAcceptedValue: this.cleanerLastAccepted.get(key) ?? null,
      lastAcceptedAtMs: this.cleanerLastAcceptedAt.get(key) ?? null,
      nowMs,
      wallPowerW,
      profile: getBrandProfile(this.brand),
    };
    const cleaned = cleaner(ctx);
    if (cleaned === null) {
      // A rejected sample holds the last accepted value for the brand's hold
      // window instead of reading unknown, so a glitch does not flicker the
      // capability. The anchor is deliberately not advanced: the cleaner must
      // keep comparing against the last value it actually trusted.
      const last = this.cleanerLastAccepted.get(key);
      const lastAtMs = this.cleanerLastAcceptedAt.get(key);
      if (
        last !== undefined &&
        lastAtMs !== undefined &&
        nowMs - lastAtMs <= ctx.profile.holdLastValueSeconds * 1000
      ) {
        return last;
      }
      return null;
    }
    this.cleanerLastAccepted.set(key, cleaned);
    this.cleanerLastAcceptedAt.set(key, nowMs);
    return cleaned;
  }

  // 0.6.9: a request can take a minute while the battery is away (the wait
  // before a new attempt), so five failed polls took up to five minutes.
  private watchSilence(): void {
    if (this.unavailableEmitted || this.silenceTimer !== null || this.stopped) {
      return;
    }
    const limit = Math.max(SILENT_MS, 2.5 * this.pollIntervalMs);
    const left = this.lastAnswerAtMs + limit - this.scheduler.now();
    this.silenceTimer = this.scheduler.setTimeout(
      () => {
        this.silenceTimer = null;
        void this.attempt('silence', () => this.maybeEmitUnavailable(true));
      },
      Math.max(0, left)
    );
  }

  private endSilence(): void {
    if (this.silenceTimer === null) return;
    this.scheduler.clearTimeout(this.silenceTimer);
    this.silenceTimer = null;
  }

  private maybeEmitUnavailable(silent = false): void {
    if (this.unavailableEmitted) return;
    if (!silent && this.consecutiveFailedPolls < FAILURE_TOLERANCE) return;
    this.endSilence();
    this.unavailableEmitted = true;
    // Stale answers from before it went away do not count for its return.
    this.staleSinceMs = null;
    this.emit({
      type: 'unavailable',
      reason: `no valid response from device after ${this.consecutiveFailedPolls} consecutive failed polls`,
      silentMs: Math.max(0, this.scheduler.now() - this.lastAnswerAtMs),
    });
  }

  private maybeEmitAvailable(): void {
    if (!this.unavailableEmitted) return;
    this.unavailableEmitted = false;
    this.emit({ type: 'available' });
  }

  private async maybeRefreshRssi(nowMs: number): Promise<void> {
    if (!this.rssiSupported) return;
    if (
      this.lastRssiRefreshAtMs !== null &&
      nowMs - this.lastRssiRefreshAtMs < RSSI_REFRESH_INTERVAL_MS
    ) {
      return;
    }
    this.lastRssiRefreshAtMs = nowMs;
    const identity = await this.client.getDeviceIdentity();
    if (identity !== null) {
      this.identity = { ...this.identity, ...identity };
      this.noteFirmware(identity.firmware);
    }
  }

  // New versus the ported Python: roughly 2% of writes are silently dropped
  // in the field and the vendor app can overwrite the slot from elsewhere,
  // so a custom-mode setpoint is periodically re-verified against the
  // device and re-applied if it has drifted.
  // 0.6.7: a battery that never answers by register number is asked by name
  // (check-route.ts). That answer is only shown; it writes nothing, but for
  // the two switches of `putSwitchesRight` (0.6.10).
  // Why: the correction below was made for, and tried on, answers by
  // register number. How soon and how exactly the answer by name follows a
  // command was measured on one evening on one battery; a correction on an
  // answer that lags behind would send the same command over and over, or
  // put an older one back. First the app shows for a while how often it
  // differs, and why.
  private async maybeCheckDrift(nowMs: number): Promise<void> {
    if (this.verifyIntervalMs <= 0) return;
    if (this.workMode !== 'custom') {
      await this.maybeLookAtSelf(nowMs);
      return;
    }
    if (
      this.lastDriftCheckAtMs !== null &&
      nowMs - this.lastDriftCheckAtMs < this.verifyIntervalMs
    ) {
      return;
    }
    const byName = this.route.drift === 'name';
    if (byName) {
      // A new command is on its way: its own check comes after it.
      if (this.writesOpen > 0) return;
      if (!this.numberDue(nowMs)) {
        this.lastDriftCheckAtMs = nowMs;
        await this.lookAndPlan();
        return;
      }
      // One question by number after all. Without an answer it was no drift
      // check: the look by name follows in the next poll cycle.
    } else {
      this.lastDriftCheckAtMs = nowMs;
    }

    const params = await this.readRegisters(
      [
        Number(REG_CONTROL_TIME1),
        Number(REG_SCHEDULE_MODE),
        Number(REG_CUSTOM_MODE),
      ],
      true,
      byName ? this.checkTimeoutMs : undefined
    );
    if (byName) {
      if (this.route.drift === 'name') {
        this.route.noteNumberSilent();
        return;
      }
      this.lastDriftCheckAtMs = nowMs;
      // A command that came meanwhile: the answer is about an older one.
      if (this.writesOpen > 0) return;
    }
    if (params === null) return;
    const slotRaw = readRegister(params, REG_CONTROL_TIME1);
    if (slotRaw === undefined) return;
    const decoded = decodeSlot(slotRaw);
    if (decoded === null) return;

    const expectedDirection = directionOf(this.commandedTargetPowerW);
    const expectedPowerW = Math.min(
      Math.abs(this.commandedTargetPowerW),
      expectedDirection === 'charge'
        ? this.limits.maxChargeW
        : expectedDirection === 'discharge'
          ? this.limits.maxDischargeW
          : 0
    );

    const disagrees =
      decoded.direction !== expectedDirection ||
      (expectedDirection !== 'idle' && decoded.powerW !== expectedPowerW);
    if (!disagrees) return;

    const signed = (direction: Direction, magnitude: number): number =>
      direction === 'charge'
        ? magnitude
        : direction === 'discharge'
          ? -magnitude
          : 0;

    this.emit({
      type: 'drift',
      expectedPowerW: signed(expectedDirection, expectedPowerW),
      foundPowerW: signed(decoded.direction, decoded.powerW),
    });

    await this.reapplySetpoint();
  }

  /**
   * 0.7.1: does a Sunpura on self-consumption without AI still stand that way?
   * Until 0.7.0 it was asked once, right after the order, and what somebody
   * changed later stood there for hours. Not on the maker's AI: its cloud writes
   * slots of its own. A difference is looked at once more after 15 s, and then
   * told; nothing is ever written because of it.
   */
  private async maybeLookAtSelf(nowMs: number): Promise<void> {
    const command = this.command;
    if (command === null || !command.check.answered) return;
    if (this.brand !== 'sunpura' || this.route.afterWrite !== 'name') return;
    const { payload } = command;
    if (payload[REG_CUSTOM_MODE] !== '0') return;
    if (payload[REG_AI_SMART_CHARGE] !== '0') return;
    if (this.lookAgain !== null || this.writesOpen > 0) return;
    const last = Math.max(command.sentAtMs, command.selfLookMs);
    if (Math.abs(nowMs - last) < SELF_LOOK_MS) return;
    command.selfLookMs = nowMs;
    command.aiLeft = true;
    command.check = { ...command.check, calm: true };
    const fromMs = this.scheduler.now();
    await this.lookAndPlan();
    this.selfLookTookMs = Math.max(0, this.scheduler.now() - fromMs);
  }

  // 0.6.7: time for one more question by number (check-route.ts). Not right
  // after a command: another one may follow it soon, and would wait for this.
  private numberDue(nowMs: number): boolean {
    const connection = this.client.connectionCount;
    if (connection !== this.lastConnection) {
      if (this.lastConnection > 0) this.route.noteReconnect();
      this.lastConnection = connection;
    }
    const age = nowMs - (this.command?.check.atMs ?? 0);
    return (
      age >= LOOK_AGAIN_MS && this.route.numberDue(nowMs - this.lastNumberAtMs)
    );
  }

  /**
   * 0.6.7: one more look at a command whose check differed, or that was
   * never looked up by name because the app did not know yet that this
   * battery answers that way. In the poll cycle, in the place of the drift
   * check: so there is never one question more in front of a new command than
   * before. True when it asked the battery.
   */
  private async maybeLookAgain(nowMs: number): Promise<boolean> {
    const again = this.lookAgain;
    if (again === null || nowMs < again.dueAtMs) return false;
    // By name only. A battery that never answered by name is asked nothing
    // extra; once it did, the last command is still looked up.
    if (this.route.afterWrite !== 'name' || this.writesOpen > 0) return false;
    if (this.route.drift === 'name') this.lastDriftCheckAtMs = nowMs;
    const found = await this.lookAndPlan();
    // Matched, differed, or a new command: this look is done.
    if (found !== null || this.lookAgain !== again) return true;
    again.tries += 1;
    again.dueAtMs = nowMs + LOOK_AGAIN_RETRY_MS;
    // 0.6.10: the look that came sooner takes no later one away.
    const command = this.command;
    if (command !== null && this.looksSooner(command.payload)) {
      again.dueAtMs = Math.max(
        again.dueAtMs,
        command.check.atMs + SHOWN_BY_NAME_MS
      );
    }
    if (again.tries >= LOOK_AGAIN_TRIES) this.lookAgain = null;
    return true;
  }

  // 0.6.7: a look, and when it differs the next one, until two in a row
  // differed of which the last long enough after the command.
  private async lookAndPlan(): Promise<boolean | null> {
    const command = this.command;
    const found = await this.lookAtCommand();
    if (command !== null && found === false) this.lookLater(command);
    return found;
  }

  /**
   * 0.7.1: one look by name at this order. True: it is not in the battery and
   * goes out once more now (order-repeat.ts). Not while the battery's own
   * control is off: control-off.ts does that.
   */
  private repeatsNow(command: Command, entries: VerifyEntry[] | null): boolean {
    const nowMs = this.scheduler.now();
    const ageMs = nowMs - command.check.atMs;
    const due = command.repeat.look(ageMs, entries);
    this.brake.ended(command.repeat, nowMs - command.sentAtMs);
    this.noteShown(command, ageMs);
    if (command.moves && command.repeat.right) this.brake.shown(ageMs);
    if (!due || !this.againOn || this.control.off) return false;
    if (this.doesPower(command.payload, nowMs)) {
      this.brake.showsLate();
      return false;
    }
    return this.brake.allows(nowMs, ageMs, command.repeat.times);
  }

  /**
   * 0.7.1: has what the battery shows by name come to this order? Right at once
   * is no proof when it was not seen to show the order before: two orders soon
   * after each other, and it can still be the stand of before both.
   */
  private noteShown(command: Command, ageMs: number): void {
    if (!command.repeat.right) return;
    const changed = command.first || command.moves;
    if (changed || ageMs >= SHOWN_BY_NAME_MS) command.shown = true;
    if (ownWith3(command.payload)) this.takes3 ||= changed;
  }

  /** What the battery takes from the house now, its own panels apart. */
  private acPower(): number | null {
    const t = this.telemetry;
    if (t === null || t.measurePowerW === null) return null;
    return t.measurePowerW - (t.pvTotalPowerW ?? 0);
  }

  /**
   * 0.7.1: it charges or delivers what this order asks, whatever it shows by
   * name. Not for 0 W: a battery stands still for other reasons too.
   */
  private doesPower(payload: ControlPayload, nowMs: number): boolean {
    if (payload[REG_CUSTOM_MODE] !== '1') return false;
    if (nowMs - (this.lastGoodPollAtMs ?? 0) > POWER_FRESH_MS) return false;
    const watts = slotMeaning(payload[REG_CONTROL_TIME1])?.watts ?? 0;
    return watts !== 0 && isNear(this.acPower(), watts);
  }

  /**
   * 0.7.1: the same order once more, one attempt, and asked again. Call it
   * inside the queue of the writes: a new order waits for it, or goes first
   * and replaces this one.
   */
  private async sendAgain(
    command: Command,
    entries: VerifyEntry[] | null
  ): Promise<VerifyEntry[] | null> {
    const replaced = (): boolean =>
      this.ended || this.writesOpen > 0 || this.command !== command;
    if (replaced()) return entries;
    const { repeat, check } = command;
    const startedAtMs = this.scheduler.now();
    // The last time with 6: 3 may be what it does not take. For a battery that
    // never showed an order in time that is the only time more: then only when
    // it left out one before too and never took one. One that just started may
    // miss an order, and that says nothing of 3.
    const refuses = this.brake.once && this.left3 && !this.takes3;
    const six =
      (repeat.times === 1 || refuses) &&
      command.payload[REG_CUSTOM_MODE] === '1' &&
      command.payload[REG_SCHEDULE_MODE] === '3' &&
      this.baseWatched &&
      this.baseWatch.mayTry(startedAtMs);
    if (six) {
      command.payload = { ...command.payload, [REG_SCHEDULE_MODE]: '6' };
      const slot = slotMeaning(command.payload[REG_CONTROL_TIME1]);
      this.beginBase(slot?.watts ?? 0);
    } else this.countAgain(startedAtMs);
    const { payload } = command;
    // Not longer than a look: an order that comes now waits for it.
    const resp = await this.client.setControlParameters(
      payload,
      this.checkTimeoutMs
    );
    const doneAtMs = this.scheduler.now();
    repeat.sent(doneAtMs - check.atMs);
    command.sentAtMs = doneAtMs;
    command.runsMs = doneAtMs;
    command.kindMs = doneAtMs;
    command.check = {
      ...command.check,
      again: {
        times: repeat.times,
        atMs: doneAtMs,
        sureMs: doneAtMs + this.brake.waitMs - AGAIN_SOONER_MS,
      },
    };
    this.logger.log(
      `The battery confirmed ${check.operation} but did not take it: sent again (${repeat.times}), ${resp === null ? 'no answer' : 'confirmed'}`
    );
    let now: VerifyEntry[] | null = null;
    if (!replaced()) {
      await this.sleep(WRITE_VERIFY_DELAY_MS);
      if (!replaced()) now = await this.readByName(payload);
      if (!replaced()) now = await this.putSwitchesRight(command, now, 'name');
    }
    repeat.look(this.scheduler.now() - check.atMs, now);
    if (repeat.right) command.shown = true; // it showed another one until now
    this.brake.ended(repeat, this.scheduler.now() - doneAtMs);
    const write: WriteHistoryEntry = {
      timestampMs: doneAtMs,
      operation: check.operation + (six ? ', 3020=6' : ''),
      payload,
      attempts: 1,
      ok: resp !== null,
      verify: now,
      waitMs: 0,
      writeMs: doneAtMs - startedAtMs,
      again: repeat.times,
    };
    this.recordWrite(write);
    const { timestampMs: _at, payload: _what, ...event } = write;
    this.emit({ type: 'write', ...event });
    return now ?? entries;
  }

  // 0.6.7: asks by name what the battery holds of the last command, and
  // whether that is what was asked. Null when nothing was read, or when a
  // new command came meanwhile: the answer is then about an old one.
  private async lookAtCommand(): Promise<boolean | null> {
    const command = this.command;
    if (command === null) return null;
    const entries = await this.readByName(command.payload);
    if (this.command !== command || this.writesOpen > 0) return null;
    // 0.6.10: in the queue of the writes: a new order waits for it, or goes
    // first and replaces this one.
    let now = this.aiByFirmware(command, entries)
      ? await this.writeQueue.run(() =>
          this.putSwitchesRight(command, entries, 'name')
        )
      : entries;
    if (this.command !== command || this.writesOpen > 0) return null;
    if (this.repeatsNow(command, now)) {
      const before = now;
      now = await this.writeQueue.run(() => this.sendAgain(command, before));
      if (this.command !== command || this.writesOpen > 0) return null;
    }
    this.noteCheck(command, now, 'name');
    return verifiedOf(now);
  }

  // 0.6.10: a battery whose mode may put the AI on (`SWITCHES_AGAIN`).
  // `known`: only when it told its firmware.
  private modeMayPutAiOn(known: boolean): boolean {
    const firmware = this.identity?.firmware;
    return (
      this.brand === 'sunpura' &&
      firmware !== AI_STAYS_OFF_FIRMWARE &&
      (!known || firmware !== undefined)
    );
  }

  /**
   * 0.6.10: notes what was read of the AI after this order, once per answer.
   * True when it is on and the firmware did that.
   */
  private aiByFirmware(
    command: Command,
    entries: VerifyEntry[] | null
  ): boolean {
    const on = aiAfterOrder(command.payload, entries);
    if (on === null) return false;
    const ageMs = this.scheduler.now() - command.sentAtMs;
    if (!on || ageMs > AI_BY_FIRMWARE_MS) command.aiLeft = true;
    return !command.aiLeft && this.modeMayPutAiOn(false);
  }

  /**
   * 0.6.10: newer firmware puts its AI on by itself when the mode goes to
   * self-consumption. Then the two switches go out once more, alone, and the
   * battery is asked again. Returns what it holds after that; a battery that
   * has it right, as an S2400 with 1.4.9.9.9.3.8, is written nothing. One
   * attempt: the next look sees whether it got lost. Call it inside the queue
   * of the writes.
   */
  private async putSwitchesRight(
    command: Command,
    entries: VerifyEntry[] | null,
    by: CheckBy
  ): Promise<VerifyEntry[] | null> {
    const replaced = (): boolean =>
      this.ended || this.writesOpen > 0 || this.command !== command;
    if (!command.check.answered || !this.aiByFirmware(command, entries)) {
      return entries;
    }
    if (command.switchesAgain >= SWITCHES_AGAIN_MAX || replaced()) {
      return entries;
    }
    // The question at the start got lost: nothing is written before the
    // firmware is known. Without an answer now the next look asks again.
    if (this.identity?.firmware === undefined) {
      await this.probeIdentity();
      if (replaced() || !this.modeMayPutAiOn(true)) return entries;
    }
    command.switchesAgain += 1;
    const startedAtMs = this.scheduler.now();
    // Not longer than a look: an order that comes now waits for it.
    const resp = await this.client.setControlParameters(
      SWITCHES_AGAIN,
      this.checkTimeoutMs
    );
    // Confirmed: it is off. On after that is a choice, or a battery that
    // does not let it go; then the check tells it, and nothing is repeated.
    command.aiLeft = resp !== null;
    const doneAtMs = this.scheduler.now();
    this.recordWrite({
      timestampMs: doneAtMs,
      operation: 'switches_again(AI off)',
      payload: SWITCHES_AGAIN,
      attempts: 1,
      ok: resp !== null,
      verify: null,
      waitMs: 0,
      writeMs: doneAtMs - startedAtMs,
    });
    this.logger.log(
      `The battery had its AI on after ${command.check.operation}: switches sent again, ${resp === null ? 'no answer' : 'confirmed'}`
    );
    if (replaced()) return entries;
    await this.sleep(WRITE_VERIFY_DELAY_MS);
    if (replaced()) return entries;
    let now: VerifyEntry[] | null;
    if (by === 'name') now = await this.readByName(command.payload);
    else {
      const actual = await this.readRegisters(
        Object.keys(command.payload).map(Number),
        true
      );
      now = actual && compareRegisters(command.payload, actual);
    }
    this.aiByFirmware(command, now);
    return now ?? entries;
  }

  // 0.6.7: keeps what was read of a command and tells the listeners. Never
  // writes to the battery.
  private noteCheck(
    command: Command,
    entries: VerifyEntry[] | null,
    by: CheckBy
  ): void {
    if (this.ended || this.command !== command) return;
    const found = verifiedOf(entries);
    if (found === null) {
      // What was read before stays; only the first time is news.
      if (command.check.asked) return;
      command.check = { ...command.check, asked: true };
    } else {
      if (found) this.lookAgain = null;
      if (command.check.calm !== true) command.holds = found;
      command.check = {
        ...command.check,
        asked: true,
        readAtMs: this.scheduler.now(),
        by,
        entries,
        twice: !found && verifiedOf(command.check.entries) === false,
      };
    }
    this.emit({ type: 'check', check: command.check });
  }

  /**
   * 0.7.1: an order that got no answer: is it in the battery? Null: it did
   * not say, or it is no Sunpura that answers by name. Then the order goes out
   * again as before.
   */
  private async arrived(payload: ControlPayload): Promise<boolean | null> {
    if (this.brand !== 'sunpura' || !this.againOn) return null;
    if (this.route.afterWrite !== 'name') return null;
    if (!this.connected || this.route.names(payload).length === 0) return null;
    const entries = await this.readByName(
      payload,
      Math.min(ARRIVED_LOOK_MS, this.checkTimeoutMs)
    );
    return entries === null ? null : allThere(entries);
  }

  // 0.2.8: the caller (the capability listener, and through it a flow or
  // HomeyScript) gets its answer as soon as the battery acknowledged the
  // write. The read-back check runs afterwards as its own queue task: on a
  // battery that does not answer control-register reads (the owner's S2400)
  // it waited for the read timeout first, which pushed the listener past
  // Homey's 10 s and reported a write that had arrived as failed.
  // 0.6.9: `confirmed`: called at the moment the battery confirmed it, before
  // the next write goes out.
  private async loggedWrite(
    what: ControlPayload | (() => ControlPayload),
    operation: string,
    confirmed?: () => void
  ): Promise<boolean> {
    const queuedAtMs = this.scheduler.now();
    this.writesOpen += 1;
    const write = this.writeQueue.run(async () => {
      const payload = typeof what === 'function' ? what() : what;
      const again = this.control.due(this.scheduler.now());
      const startedAtMs = this.scheduler.now();
      const before = this.command;
      // 0.7.1: the same order again after one without an answer.
      const repeats =
        before !== null &&
        !before.check.answered &&
        JSON.stringify(before.payload) === JSON.stringify(payload);
      const tells =
        isCommand(payload) &&
        (repeats
          ? before.tells
          : before === null ||
            ((before.shown || before.check.kept === true) &&
              !sameByName(before.payload, payload)));
      let attempts = 0;
      const there = repeats && tells ? await this.arrived(payload) : false;
      let written = there === true;
      for (
        let attempt = 0;
        !written && attempt <= WRITE_RETRY_ATTEMPTS;
        attempt += 1
      ) {
        attempts = attempt + 1;
        written = (await this.client.setControlParameters(payload)) !== null;
        if (written || attempt >= WRITE_RETRY_ATTEMPTS) break;
        if (this.client.consecutiveFailures >= WRITE_RETRY_OUTAGE_STREAK) break;
        // 0.7.1: once, and not when it kept silent just now.
        if (attempt === 0 && tells && there !== null) {
          written = (await this.arrived(payload)) === true;
          if (written) break;
        }
        await this.sleep(WRITE_RETRY_DELAY_MS);
      }

      const doneAtMs = this.scheduler.now();
      const timing: WriteTiming = {
        waitMs: startedAtMs - queuedAtMs,
        writeMs: doneAtMs - startedAtMs,
      };
      this.lastWriteEntry = {
        timestampMs: doneAtMs,
        operation,
        payload,
        attempts,
        ok: written,
        verify: null,
        ...timing,
      };
      const command = isCommand(payload)
        ? this.startCommand(payload, operation, doneAtMs, written, tells)
        : null;
      if (command !== null) this.control.ordered(written, again, doneAtMs);
      if (command !== null && again) this.countAgain(doneAtMs);
      if (written) confirmed?.();
      if (!written) {
        this.recordWrite({
          timestampMs: doneAtMs,
          operation,
          payload,
          attempts,
          ok: false,
          verify: null,
          ...timing,
        });
        this.emit({
          type: 'write',
          operation,
          ok: false,
          attempts,
          verify: null,
          ...timing,
        });
        return false;
      }
      // Queued behind this task, not awaited: the next write still waits
      // for the check, the caller does not.
      void this.writeQueue
        .run(async () => {
          const verify = await this.verifyWrite(payload, command);
          this.recordWrite({
            timestampMs: doneAtMs,
            operation,
            payload,
            attempts,
            ok: true,
            verify,
            ...timing,
          });
          this.emit({
            type: 'write',
            operation,
            ok: true,
            attempts,
            verify,
            ...timing,
          });
        })
        .catch(() => undefined);
      return true;
    });
    try {
      return await write;
    } finally {
      this.writesOpen -= 1;
    }
  }

  // `command`: the write as the last command, null for a charge limit.
  private async verifyWrite(
    expected: ControlPayload,
    command: Command | null
  ): Promise<VerifyEntry[] | null> {
    if (this.route.afterWrite === 'name') {
      return this.verifyByName(expected, command);
    }
    await this.sleep(WRITE_VERIFY_DELAY_MS);
    const actual = await this.readRegisters(
      Object.keys(expected).map(Number),
      true
    );
    if (command !== null) {
      let entries = actual && compareRegisters(expected, actual);
      // 0.6.10: right after a start the app does not know yet that this
      // battery answers by name only.
      if (
        entries === null &&
        this.looksSooner(command.payload) &&
        this.route.names(expected).length > 0
      ) {
        return this.verifyByName(expected, command, 0);
      }
      // Twice at most: no look follows by number, and the first can get lost.
      entries = await this.putSwitchesRight(command, entries, 'register');
      entries = await this.putSwitchesRight(command, entries, 'register');
      this.noteCheck(command, entries, 'register');
      if (verifiedOf(entries) === null) this.lookLater(command);
    }
    return actual === null ? null : compareVerify(expected, actual);
  }

  /**
   * 0.6.7: the same check by name. The next write waits for it, so it steps
   * aside for one that waits or already went out: this command is then
   * replaced, and what the battery holds is no answer about it. A write that
   * cannot be read by name costs no wait at all.
   */
  private async verifyByName(
    expected: ControlPayload,
    command: Command | null,
    delayMs = WRITE_VERIFY_DELAY_MS
  ): Promise<VerifyEntry[] | null> {
    const replaced = (): boolean =>
      this.writesOpen > 0 || (command !== null && this.command !== command);
    // 0.6.10: a charge limit that goes out right after this order takes the
    // place of its check: then a look later, or an AI that is on stays unseen.
    const aside = (): null => {
      if (command !== null && this.looksSooner(command.payload)) {
        this.lookLater(command);
      }
      return null;
    };
    if (this.route.names(expected).length === 0) return null;
    if (replaced()) return aside();
    await this.sleep(delayMs);
    if (replaced()) return aside();
    let entries = await this.readByName(expected);
    if (command !== null) {
      entries = await this.putSwitchesRight(command, entries, 'name');
      this.repeatsNow(command, entries); // the first look: never due yet
      this.noteCheck(command, entries, 'name');
      // Only when it differs. A battery that did not answer now may not
      // answer the next time either, and a new command would wait for that.
      // 0.6.10: or when its AI may be on.
      if (
        verifiedOf(entries) === false ||
        (entries === null && this.looksSooner(command.payload))
      )
        this.lookLater(command);
      // In self-consumption no drift check follows: one look more, or a
      // command the battery did not carry out is never seen.
      else if (entries === null && this.workMode !== 'custom')
        this.lookAgain = {
          dueAtMs: command.check.atMs + SHOWN_BY_NAME_MS,
          tries: LOOK_AGAIN_TRIES - 1,
        };
    }
    return entries;
  }

  // 0.6.10: self-consumption without AI on firmware that may put it on: the
  // app wants to know soon, or it cannot tell any more who did it.
  private looksSooner(payload: ControlPayload): boolean {
    return (
      payload[REG_CUSTOM_MODE] === '0' &&
      payload[REG_AI_SMART_CHARGE] === '0' &&
      this.modeMayPutAiOn(true)
    );
  }

  private lookLater(command: Command): void {
    if (this.command !== command) return;
    const { atMs, readAtMs, twice } = command.check;
    const last = atMs + SHOWN_BY_NAME_MS;
    const nowMs = this.scheduler.now();
    // 0.7.1: it went out once more just now: that gets its time as well.
    const settled = command.sentAtMs + this.brake.waitMs;
    let dueAtMs = nowMs + LOOK_AGAIN_MS;
    if (readAtMs !== null && readAtMs >= last) {
      if (command.repeat.times > 0 && readAtMs < settled) dueAtMs = settled;
      else if (twice) {
        this.lookAgain = null;
        return;
      }
    } else if (readAtMs !== null) {
      const soon = atMs + LOOK_AGAIN_MS;
      // 0.7.1: after a minute it may go out once more.
      const again = atMs + REPEAT_AT_MS[0]!;
      const open =
        command.repeat.open && this.brake.allows(nowMs, REPEAT_AT_MS[0]!);
      dueAtMs =
        readAtMs < soon ? soon : open && readAtMs < again ? again : last;
    }
    this.lookAgain = { dueAtMs, tries: 0 };
  }

  // 0.6.7: a write for mode or power ended, confirmed or not.
  private startCommand(
    payload: ControlPayload,
    operation: string,
    atMs: number,
    answered: boolean,
    tells: boolean
  ): Command {
    const before = this.command;
    if (before !== null && before.repeat.times > 0 && before.repeat.missing) {
      this.left3 ||= ownWith3(before.payload);
    }
    // Not for the same order again, after no answer: that may be in it already.
    const moves =
      before?.shown === true && !sameByName(before.payload, payload);
    const goesOn =
      before !== null &&
      before.check.answered &&
      answered &&
      before.repeat.right &&
      !before.repeat.missing;
    const command = {
      ...this.newCommand(payload, operation, atMs, answered, tells),
      moves,
      first: before === null || before.check.kept === true,
      runsMs:
        goesOn && JSON.stringify(before.payload) === JSON.stringify(payload)
          ? before.runsMs
          : atMs,
      kindMs:
        goesOn && sameKind(before.payload, payload) ? before.kindMs : atMs,
    };
    this.command = command;
    this.lookAgain = null;
    this.emit({ type: 'check', check: command.check });
    return command;
  }

  private newCommand(
    payload: ControlPayload,
    operation: string,
    atMs: number,
    answered: boolean,
    tells: boolean
  ): Command {
    return {
      payload,
      tells,
      moves: false,
      first: false,
      shown: false,
      aiLeft: false,
      switchesAgain: 0,
      // The setting "0 s" switches off that the app puts anything right.
      repeat: new OrderRepeat(
        answered &&
          this.againOn &&
          this.brand === 'sunpura' &&
          this.verifyIntervalMs > 0 &&
          repeatable(payload)
      ),
      sentAtMs: atMs,
      runsMs: atMs,
      kindMs: atMs,
      baseLooks: 0,
      baseLookMs: 0,
      holds: null,
      selfLookMs: 0,
      check: {
        atMs,
        operation,
        answered,
        asked: false,
        readAtMs: null,
        by: null,
        entries: null,
        twice: false,
      },
    };
  }

  private recordWrite(entry: WriteHistoryEntry): void {
    this.writeHistoryEntries.push(entry);
    if (this.writeHistoryEntries.length > WRITE_HISTORY_MAX) {
      this.writeHistoryEntries.shift();
    }
  }

  private emit(event: SessionEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private emitSnapshot(): void {
    this.emit({ type: 'snapshot', snapshot: this.snapshot });
  }
}
