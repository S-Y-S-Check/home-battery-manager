import {
  buildGet,
  buildSet,
  encodeRequest,
  JsonAccumulator,
  readRegister,
  unwrapContainer,
  type RequestPayload,
} from '../protocol/frames';
import {
  DEVICE_MANAGEMENT_SAFE_REGISTERS,
  DM_FIRMWARE,
  DM_MODEL,
  DM_RSSI,
  DM_SERIAL,
} from '../protocol/registers';
import type { DeviceIdentity } from '../types';
import type { Logger } from '../logger';
import { describeError, silentLogger } from '../logger';
import {
  AeccConnection,
  type SocketFactory,
  type SocketLike,
} from './connection';

const DEFAULT_CONNECT_TIMEOUT_MS = 5000;
const DEFAULT_READ_TIMEOUT_MS = 10000;
const DEFAULT_DEVICE_MANAGEMENT_TIMEOUT_MS = 3000;
// 3 consecutive silent reads (device connected but never replies) recycle
// the socket, it is likely half-open after a device-side reset.
const READ_TIMEOUT_STREAK_LIMIT = 3;
// 0.5.3: the serial rule of isStrayReply. Set to false to switch it
// off in code (there is no setting for it); the shape rule then guards
// writes on its own, as on a battery that never echoes the serial.
const SET_SERIAL_RULE = true;
// 0.5.3: how many recent requests the serial rule remembers. A
// battery that wraps the serial (16 bits, say) echoes a number outside this
// window, which is then accepted as before; its answers no longer echo
// their own serial from then on, so the rule switches itself off (review,
// see noteSerial).
const ISSUED_REMEMBERED = 64;

export interface AeccClientOptions {
  host: string;
  port: number;
  connectTimeoutMs?: number;
  readTimeoutMs?: number;
  deviceManagementTimeoutMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  closeGraceMs?: number;
  socketFactory?: SocketFactory;
  logger?: Logger;
}

class ReadTimeoutError extends Error {}
class ProtocolError extends Error {
  constructor(
    message: string,
    readonly byteLength: number = 0
  ) {
    super(message);
  }
}

// Serialises async work one-at-a-time in call order, the Python _io_lock
// equivalent. Exported so lib/session.ts can reuse it for the write lock.
export class RequestQueue {
  private tail: Promise<void> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const started = this.tail.then(fn);
    this.tail = started.then(
      () => undefined,
      () => undefined
    );
    return started;
  }
}

/**
 * Thins out the error lines of one outage. A battery that is off for a day
 * fails every poll, and logging each one would fill the app log that Homey's
 * diagnostic report carries until the report is too large to send. Logging
 * failures 1, 2, 4, 8 and so on keeps the start of an outage in full and
 * still shows it is ongoing: a day-long outage at a 5 second poll logs 15
 * failures, a few dozen lines once a connection error's reconnect line is
 * counted.
 */
export class OutageLog {
  private failures = 0;

  // Counts one failure and says whether this one should be logged.
  noteFailure(): boolean {
    this.failures += 1;
    return (this.failures & (this.failures - 1)) === 0;
  }

  // Ends the outage and returns how many failures it had, 0 if none.
  noteSuccess(): number {
    const failures = this.failures;
    this.failures = 0;
    return failures;
  }
}

// The read by name (0.5.0), answered under `ControlInfoField`.
const CONTROL_LIST = 'EnergycontrolparametersList';

/**
 * 0.5.2: the app reads the battery's schedules every hour
 * (`Get: "EnergycontrolparametersList"`, answered under `ControlInfoField`).
 * An answer that comes after that read's time-out can land while the next
 * poll waits for its own answer. Only for a poll (`Get: "EnergyParameter"`,
 * whose answer never holds `ControlInfoField`) such a reply is set aside;
 * every other request is handled exactly as before. (0.5.3: writes
 * have their own rules now, see isStrayReply.)
 */
export function isLateScheduleReply(
  payload: RequestPayload,
  reply: object
): boolean {
  return payload.Get === 'EnergyParameter' && 'ControlInfoField' in reply;
}

// 0.5.3: keys only a read answer holds: the schedule list
// (ControlInfoField), a poll (Storage_list, SSumInfoList) and
// DeviceManagement on Sunpura (DeviceManagementInfo). Never in a write ack.
const READ_ANSWER_KEYS = [
  'ControlInfoField',
  'Storage_list',
  'SSumInfoList',
  'DeviceManagementInfo',
] as const;
// 0.5.3: Response names only a read answer carries. Not
// 'EnergycontrolparametersList': the maker's own Set has that name, and
// what the S2400 puts in its write ack is unknown. ControlInfoField above
// already catches a late schedule answer.
const READ_ANSWER_RESPONSES: ReadonlySet<string> = new Set([
  'EnergyParameter',
  'DeviceManagement',
]);

/**
 * 0.5.3: the SerialNumber of a reply, a number or a numeric string;
 * undefined when it has none, or something else.
 */
export function replySerial(reply: object): number | undefined {
  const raw = (reply as { SerialNumber?: unknown }).SerialNumber;
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
  }
  if (typeof raw === 'string' && /^\s*\d{1,15}\s*$/.test(raw)) {
    return Number(raw);
  }
  return undefined;
}

/**
 * 0.5.3: what a request asks, without its SerialNumber. Two attempts
 * of the same write have the same signature.
 */
export function requestSignature(payload: RequestPayload): string {
  const rest: Record<string, unknown> = { ...payload };
  delete rest.SerialNumber;
  return JSON.stringify(rest);
}

/** 0.5.3: one recent request of this client, for the serial rule. */
export interface IssuedRequest {
  // requestSignature of the request.
  signature: string;
  // Whether it was a write (Set).
  set: boolean;
  // 0.6.7: a read by name: the names it asked, and whether it ran into its
  // time-out, so its answer is still to come (see earlierRead).
  names?: readonly string[];
  overdue?: boolean;
}

/** 0.5.3: what the serial rule of isStrayReply needs to know. */
export interface SerialRule {
  // This request kind's answer once echoed the request's own SerialNumber,
  // and the last answer with a SerialNumber still did (see noteSerial).
  armed: boolean;
  // The last requests this client issued, by SerialNumber.
  issued: ReadonlyMap<number, IssuedRequest>;
  // Review: the serial of a write confirmed by the late ack of its own
  // earlier attempt. Its own ack may still be on its way, so a reply with
  // this serial is judged as if the rule were armed.
  inFlight?: number;
}

/**
 * 0.5.3: whether a reply is not the answer to this request, so the
 * request sets it aside and keeps waiting within its own time-out (never
 * reset, never extended). A late or stray reply may no longer count as the
 * confirmation of a write.
 * - A poll: the 0.5.2 rule, unchanged (isLateScheduleReply).
 * - The read by name (0.6.7), only while armed: the reply carries the
 *   SerialNumber of another recent request of this client. Also when that
 *   one asked the same: its answer is older, and the app compares this
 *   answer with what it wrote in between. A battery that sends no such
 *   number is covered by the names in the answer (earlierRead).
 * - A write (Set), shape rule: the reply holds a key or Response name that
 *   only a read answer has (a poll, DeviceManagement, the schedule list).
 * - A write, serial rule, only while armed (`serials.armed`): the reply
 *   carries the SerialNumber of another recent request of this client that
 *   asked something else. A late ack of an earlier attempt of the same
 *   write still confirms it, but only when no other write went out in
 *   between (review): otherwise a late copy of an older, identical write
 *   could confirm a lost one, while the battery does what the write in
 *   between asked.
 * - A write, serial rule, also while not armed: the reply carries
 *   `serials.inFlight` (review), judged as above.
 * - Every other request: never; it takes a reply as before.
 */
export function isStrayReply(
  payload: RequestPayload,
  reply: object,
  serials?: SerialRule
): boolean {
  if (payload.Set === undefined) {
    if (payload.Get !== CONTROL_LIST)
      return isLateScheduleReply(payload, reply);
    const serial = replySerial(reply);
    return (
      serials?.armed === true &&
      serial !== undefined &&
      serial !== payload.SerialNumber &&
      serials.issued.has(serial)
    );
  }
  if (READ_ANSWER_KEYS.some(key => key in reply)) return true;
  const response = (reply as { Response?: unknown }).Response;
  if (typeof response === 'string' && READ_ANSWER_RESPONSES.has(response)) {
    return true;
  }
  if (serials === undefined) return false;
  const serial = replySerial(reply);
  if (serial === undefined || serial === payload.SerialNumber) return false;
  if (!serials.armed && serial !== serials.inFlight) return false;
  const other = serials.issued.get(serial);
  if (other === undefined) return false;
  const own = requestSignature(payload);
  if (other.signature !== own) return true;
  // 0.5.3 (review): the same write, so an earlier attempt only if
  // no different write was sent after it. Between two attempts of one write
  // only reads go out (the session holds its write lock across them). At
  // most ISSUED_REMEMBERED entries to look at.
  for (const [issuedSerial, request] of serials.issued) {
    if (
      issuedSerial > serial &&
      issuedSerial < payload.SerialNumber &&
      request.set &&
      request.signature !== own
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 0.6.7: the earlier read by name that this reply answers, by its serial;
 * undefined when there is none. For a battery that does not repeat the
 * serial, where the names are all there is to go by: the check of a command
 * asks 5 names, the schedule read 31. Taken for the other's, the short answer
 * made a schedule look wiped, and the next good read looked like a schedule
 * that Sunpura had sent. All settings in the reply were asked by that read,
 * and for a request that is a read by name itself:
 *  - one of them was not asked now (the answer came late, or twice), or
 *  - that read ran into its time-out, and this request asked other names as
 *    well, of which the reply has none.
 * When both asked the same names nothing tells them apart. Each read is used
 * once (the caller forgets its names), so a battery that gives fewer or more
 * names than asked loses one read to this at most.
 */
export function earlierRead(
  payload: RequestPayload,
  reply: object,
  issued: ReadonlyMap<number, IssuedRequest>
): number | undefined {
  const fields = (reply as { ControlInfoField?: unknown }).ControlInfoField;
  if (typeof fields !== 'object' || fields === null) return undefined;
  const found = Object.keys(fields);
  if (found.length === 0) return undefined;
  const asked = payload.Get === CONTROL_LIST ? namesAsked(payload) : null;
  let answered: number | undefined;
  for (const [serial, { names, overdue }] of issued) {
    if (names === undefined || serial >= payload.SerialNumber) continue;
    if (!found.every(name => names.includes(name))) continue;
    if (
      asked === null ||
      found.some(name => !asked.includes(name)) ||
      (overdue === true && asked.some(name => !names.includes(name)))
    ) {
      if (overdue === true) return serial;
      answered ??= serial;
    }
  }
  return answered;
}

function namesAsked(payload: RequestPayload): readonly string[] {
  const names = payload.RegControlField;
  return Array.isArray(names) ? names.map(String) : [];
}

// 0.5.3: the Response name of a reply as a short, log-safe token.
function responseName(reply: object): string {
  const raw = (reply as { Response?: unknown }).Response;
  const name =
    typeof raw === 'string'
      ? raw.replace(/[^A-Za-z0-9_.()-]/g, '').slice(0, 40)
      : '';
  return name === '' ? 'none' : name;
}

const OPEN = 0x7b; // {
const CLOSE = 0x7d; // }
const QUOTE = 0x22;
const BACKSLASH = 0x5c;

/**
 * 0.5.2: a battery that was slow on one question answers the next one right
 * after, so both answers can arrive as one chunk: two JSON objects in a
 * row, which never parse as one. This gives the first of them, once it is
 * complete, and the bytes after it. Null when the bytes do not start with a
 * complete object. Braces inside text values are skipped, so they never end
 * the object early.
 * 0.6.7: on the bytes, so a character cut in two by the network stays
 * whole (no byte of such a character looks like a brace or a quote).
 */
export function firstAnswer(
  bytes: Buffer
): { first: object; rest: Buffer } | null {
  const start = bytes.findIndex(byte => byte > 0x20);
  if (start < 0 || bytes[start] !== OPEN) return null;
  let depth = 0;
  let inText = false;
  let escaped = false;
  for (let i = start; i < bytes.length; i++) {
    const c = bytes[i];
    if (inText) {
      if (escaped) escaped = false;
      else if (c === BACKSLASH) escaped = true;
      else if (c === QUOTE) inText = false;
      continue;
    }
    if (c === QUOTE) inText = true;
    else if (c === OPEN) depth += 1;
    else if (c === CLOSE && --depth === 0) {
      let first: unknown;
      try {
        first = JSON.parse(bytes.toString('utf-8', start, i + 1));
      } catch {
        return null;
      }
      return { first: first as object, rest: bytes.subarray(i + 1) };
    }
  }
  return null;
}

/**
 * Whether two answers in one chunk are taken apart for this request.
 * - A poll: only behind a late schedule reply, as since 0.5.2.
 * - 0.6.7: a write and the read by name: always. An answer means the same
 *   whether the network brings it alone or glued to another. Before, a
 *   write whose confirmation came glued to a late answer (or twice in one
 *   chunk) ran into its time-out and went out up to three times.
 * - Every other read: never, as before.
 */
function splitsAnswers(payload: RequestPayload, first: object): boolean {
  return (
    payload.Set !== undefined ||
    payload.Get === CONTROL_LIST ||
    isLateScheduleReply(payload, first)
  );
}

function normalizeField(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

/** 0.5.6: the counters of the serial rule, for tab Systeem. */
export interface SerialEchoStatus {
  /** Request kinds whose answer once echoed the request's own serial. */
  seen: string[];
  /** Write replies set aside as stray. */
  strays: number;
  /** Times the armed write rule lapsed. */
  lapses: number;
  /** The last answer with a serial carried its own request's. */
  echoing: boolean;
}

/**
 * TCP protocol client for one AECC device: one request in-flight at a time,
 * reconnect backoff, and every read/write resolves to null on failure.
 */
export class AeccClient {
  private readonly connection: AeccConnection;
  private readonly readTimeoutMs: number;
  private readonly deviceManagementTimeoutMs: number;
  private readonly logger: Logger;
  private readonly queue = new RequestQueue();
  private readonly outageLog = new OutageLog();

  private serial = 0;
  private readTimeoutStreak = 0;
  private stopped = false;
  // 0.5.3: for the serial rule of isStrayReply: the last
  // ISSUED_REMEMBERED requests by serial, and the request kinds
  // ("SET Energycontrolparameters") whose answer once echoed the request's
  // own SerialNumber. Plus the count of write replies set aside, for
  // thinning their log lines. Memory only: nothing is stored.
  private readonly issued = new Map<number, IssuedRequest>();
  private readonly echoSeen = new Set<string>();
  private strays = 0;
  // 0.5.3 (review): whether the last accepted answer that carried
  // a SerialNumber carried its own request's; the rule is only armed while
  // it did. Plus the count of lapses (for thinning their log lines) and
  // whether the current lapse was logged.
  private lastReplyEchoed = true;
  private echoLapses = 0;
  private lapseLogged = false;
  // 0.5.3 (review): SerialRule.inFlight, set in noteSerial. Cleared
  // once a reply with that serial is seen, and on a new socket (the socket
  // in use is kept to notice that).
  private ackInFlight: number | undefined;
  private lastSocket: SocketLike | null = null;
  private sockets = 0;

  constructor(options: AeccClientOptions) {
    this.readTimeoutMs = options.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
    this.deviceManagementTimeoutMs =
      options.deviceManagementTimeoutMs ?? DEFAULT_DEVICE_MANAGEMENT_TIMEOUT_MS;
    this.logger = options.logger ?? silentLogger;
    this.connection = new AeccConnection({
      host: options.host,
      port: options.port,
      connectTimeoutMs: options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
      closeGraceMs: options.closeGraceMs,
      backoffBaseMs: options.backoffBaseMs,
      backoffMaxMs: options.backoffMaxMs,
      socketFactory: options.socketFactory,
    });
  }

  get consecutiveFailures(): number {
    return this.connection.backoff.consecutiveFailures;
  }

  /** 0.6.7: how many connections carried a request; more = reconnected. */
  get connectionCount(): number {
    return this.sockets;
  }

  /**
   * 0.5.6: what the serial rule saw since this client was made, for
   * tab Systeem (the log of an installed app cannot be read). Read-only:
   * request kinds and counts, never a body.
   */
  get serialEchoStatus(): SerialEchoStatus {
    return {
      seen: [...this.echoSeen].sort(),
      strays: this.strays,
      lapses: this.echoLapses,
      echoing: this.lastReplyEchoed,
    };
  }

  async connect(): Promise<void> {
    await this.connection.connect();
    this.connection.backoff.noteSuccess();
  }

  // Teardown is the last word: this client never opens another socket after
  // it returns. That matters because the device serves one TCP client at a
  // time, so a socket opened after teardown is never revisited and holds that
  // single slot until the device reboots.
  //
  // Both steps are needed. Closing straight away aborts an in-flight read now
  // rather than leaving teardown to wait out its full read timeout, and the
  // error it raises is swallowed by the stopped flag instead of reconnecting.
  // Closing again through the queue catches the other race: a request already
  // inside connection.connect() when the flag flipped completes after that
  // first close and assigns its socket, and only a queued close runs late
  // enough to see it.
  //
  // An AeccClient is single-use: after disconnect() every request resolves to
  // null without dialling.
  // 0.6.9: also ends the wait before a new attempt, up to a minute while the
  // battery is away: until then a new address or a stop of the app hung on it.
  async disconnect(): Promise<void> {
    this.stopped = true;
    this.endPause?.();
    await this.connection.close();
    await this.queue.run(() => this.connection.close());
  }

  async getEnergyParameters(): Promise<Record<string, unknown> | null> {
    const payload = buildGet('EnergyParameter', this.nextSerial());
    return this.dispatch(payload, this.readTimeoutMs, 'GET', 'EnergyParameter');
  }

  // 0.6.7: `maxWaitMs` as for the read by name: shorter, never longer.
  async getControlParameters(
    registers: number[],
    maxWaitMs = this.readTimeoutMs
  ): Promise<Record<string, unknown> | null> {
    const payload = buildGet('Energycontrolparameters', this.nextSerial(), {
      RegControlAddr: registers,
    });
    return this.dispatch(
      payload,
      Math.min(maxWaitMs, this.readTimeoutMs),
      'GET',
      'Energycontrolparameters'
    );
  }

  // The named-field variant of the read above (`RegControlField`), sent by
  // Sunpura's own Home Assistant integration. A read like the other: it
  // never carries a Set. Used by the optional register watch only.
  async getControlFields(
    names: readonly string[]
  ): Promise<Record<string, unknown> | null> {
    const payload = buildGet('Energycontrolparameters', this.nextSerial(), {
      RegControlField: [...names],
    });
    return this.dispatch(
      payload,
      this.readTimeoutMs,
      'GET',
      'Energycontrolparameters(fields)'
    );
  }

  // 0.5.0: the read the maker's protocol document gives for the
  // control settings, by field name, answered under `ControlInfoField`. A read
  // like the two above: never a Set. 0.6.7: `maxWaitMs` lets the check of a
  // command wait shorter than the usual time-out, never longer.
  async getControlParametersList(
    names: readonly string[],
    maxWaitMs = this.readTimeoutMs
  ): Promise<Record<string, unknown> | null> {
    const payload = buildGet(CONTROL_LIST, this.nextSerial(), {
      RegControlField: [...names],
    });
    return this.dispatch(
      payload,
      Math.min(maxWaitMs, this.readTimeoutMs),
      'GET',
      CONTROL_LIST
    );
  }

  // 0.6.10: `maxWaitMs` as for the reads: shorter, never longer.
  async setControlParameters(
    values: Record<string, string>,
    maxWaitMs = this.readTimeoutMs
  ): Promise<Record<string, unknown> | null> {
    const payload = buildSet('Energycontrolparameters', this.nextSerial(), {
      SetControlInfo: values,
    });
    return this.dispatch(
      payload,
      Math.min(maxWaitMs, this.readTimeoutMs),
      'SET',
      'Energycontrolparameters'
    );
  }

  // Fixed safe register list only. Registers 56/57 return the WiFi SSID and
  // password in cleartext, so callers may never widen this request, and the
  // response body must never be logged anywhere in this class.
  async getDeviceIdentity(): Promise<DeviceIdentity | null> {
    const payload = buildGet('DeviceManagement', this.nextSerial(), {
      RegDeviceManagementAddr: [...DEVICE_MANAGEMENT_SAFE_REGISTERS],
    });
    const resp = await this.dispatch(
      payload,
      this.deviceManagementTimeoutMs,
      'GET',
      'DeviceManagement'
    );
    if (resp === null) return null;
    const params = unwrapContainer(resp, 'devicemanagement');
    if (params === null) return null;
    return this.parseDeviceIdentity(params);
  }

  private parseDeviceIdentity(params: Record<string, unknown>): DeviceIdentity {
    const serial = normalizeField(readRegister(params, DM_SERIAL));
    const model = normalizeField(readRegister(params, DM_MODEL));
    const firmware = normalizeField(readRegister(params, DM_FIRMWARE));
    const rssiRaw = normalizeField(readRegister(params, DM_RSSI));
    const rssiNum = rssiRaw === undefined ? NaN : Number(rssiRaw);
    return {
      serial,
      model,
      firmware,
      rssi: Number.isFinite(rssiNum) ? Math.trunc(rssiNum) : undefined,
    };
  }

  private nextSerial(): number {
    this.serial += 1;
    return this.serial;
  }

  private dispatch(
    payload: RequestPayload,
    timeoutMs: number,
    op: 'GET' | 'SET',
    command: string
  ): Promise<Record<string, unknown> | null> {
    this.rememberIssued(payload);
    return this.queue.run(() =>
      this.performRequest(payload, timeoutMs, op, command)
    );
  }

  // 0.5.3: serials are issued in call order, so the first key of
  // the map is always the oldest one.
  private rememberIssued(payload: RequestPayload): void {
    this.issued.set(payload.SerialNumber, {
      signature: requestSignature(payload),
      set: payload.Set !== undefined,
      names: payload.Get === CONTROL_LIST ? namesAsked(payload) : undefined,
    });
    if (this.issued.size <= ISSUED_REMEMBERED) return;
    const oldest = this.issued.keys().next();
    if (!oldest.done) this.issued.delete(oldest.value);
  }

  // 0.5.3: the serial rule for this request kind, or undefined when
  // it is switched off in code.
  private serialRule(op: string, command: string): SerialRule | undefined {
    return SET_SERIAL_RULE
      ? {
          armed: this.lastReplyEchoed && this.echoSeen.has(`${op} ${command}`),
          issued: this.issued,
          inFlight: this.ackInFlight,
        }
      : undefined;
  }

  // 0.5.3: what an accepted answer says about the serial echo.
  // - The first answer of a request kind that carries the request's own
  //   SerialNumber arms the serial rule for that kind, with one log line per
  //   kind per client. That line settles in normal running whether a battery
  //   echoes the serial.
  // - Review: an answer of any kind that carries another number takes the
  //   rule off (lapse), until an answer echoes its own serial again. A
  //   battery that numbers its replies with its own counter matches ours
  //   while every request is answered, so it arms by coincidence; once one
  //   request goes unanswered (the S2400 never answers the read-back) every
  //   number lags, and an armed rule would set aside each on-time write ack.
  //   An echoing battery only lapses on a late answer taken by a read, until
  //   the next answer (polls are the steady signal). Off is the shape rule
  //   alone, as with a battery that never echoes.
  // - Review: a write of an armed kind confirmed by the late ack of its
  //   own earlier attempt lapses the rule as well, but its own ack may
  //   still come. Its serial becomes SerialRule.inFlight, so the next,
  //   different write sets that ack aside even while the rule is off. On a
  //   battery with its own reply counter that costs that write one attempt
  //   at most.
  // An answer without a SerialNumber changes nothing.
  private noteSerial(
    payload: RequestPayload,
    response: Record<string, unknown>,
    op: string,
    command: string
  ): void {
    const serial = replySerial(response);
    if (serial === undefined) return;
    const echoed = serial === payload.SerialNumber;
    const kind = `${op} ${command}`;
    if (echoed && !this.echoSeen.has(kind)) {
      this.echoSeen.add(kind);
      this.logger.log(`serial echo seen: ${kind}`);
    }
    if (
      !echoed &&
      payload.Set !== undefined &&
      this.echoSeen.has(kind) &&
      this.issued.get(serial)?.signature === requestSignature(payload)
    ) {
      this.ackInFlight = payload.SerialNumber;
    }
    if (echoed === this.lastReplyEchoed) return;
    this.lastReplyEchoed = echoed;
    if (echoed) {
      if (this.lapseLogged) {
        this.logger.log(
          `serial echo back: ${kind}, write serial rule on again (lapse ${this.echoLapses})`
        );
      }
      this.lapseLogged = false;
      return;
    }
    // Only a lapse of an armed write rule is news; thinned 1, 2, 4, 8 ...
    // over the client's life. Numbers only, never the body.
    const armed = [...this.echoSeen].some(k => k.startsWith('SET '));
    if (!armed) return;
    this.echoLapses += 1;
    this.lapseLogged = (this.echoLapses & (this.echoLapses - 1)) === 0;
    if (this.lapseLogged) {
      this.logger.log(
        `serial echo lapsed: ${kind} answer carried serial ${this.serialForLog(response)} for request ${payload.SerialNumber}, write serial rule off until an answer echoes its own serial (lapse ${this.echoLapses})`
      );
    }
  }

  // 0.5.3 (review): a reply's SerialNumber for the log, only when
  // it is a counter this client issued (1 to this.serial); 'other' for any
  // other value (the battery's own number, a device serial), 'none' if it
  // has none.
  private serialForLog(reply: object): string {
    const serial = replySerial(reply);
    if (serial !== undefined && serial >= 1 && serial <= this.serial) {
      return String(serial);
    }
    return (reply as { SerialNumber?: unknown }).SerialNumber === undefined
      ? 'none'
      : 'other';
  }

  // 0.5.3: a write reply set aside, logged 1, 2, 4, 8 ... times over
  // the client's life. Never the body: this log reaches diagnostic reports.
  private noteStray(
    payload: RequestPayload,
    reply: object,
    op: string,
    command: string
  ): void {
    this.strays += 1;
    if ((this.strays & (this.strays - 1)) !== 0) return;
    this.logger.error(
      `${op} ${command}: stray reply set aside (request serial ${payload.SerialNumber}, reply serial ${this.serialForLog(reply)}, Response ${responseName(reply)}, stray ${this.strays})`
    );
  }

  private async performRequest(
    payload: RequestPayload,
    timeoutMs: number,
    op: string,
    command: string
  ): Promise<Record<string, unknown> | null> {
    // Queued behind a disconnect: dialling here would open a socket nothing
    // ever closes again.
    if (this.stopped) return null;
    try {
      const socket = await this.connection.connect();
      if (socket !== this.lastSocket) {
        // Review: no late ack of the old socket comes on this one, and
        // (0.6.7) no answer to a read by name that was sent on it.
        this.lastSocket = socket;
        this.sockets += 1;
        this.ackInFlight = undefined;
        for (const [serial, request] of this.issued) {
          if (serial < payload.SerialNumber) request.names = undefined;
        }
      }
      const response = await this.writeAndRead(
        socket,
        payload,
        timeoutMs,
        op,
        command
      );
      this.connection.backoff.noteSuccess();
      this.readTimeoutStreak = 0;
      const failedRequests = this.outageLog.noteSuccess();
      if (failedRequests > 0) {
        this.logger.log(
          `${op} ${command}: device answering again after ${failedRequests} failed request(s)`
        );
      }
      this.noteSerial(payload, response, op, command);
      return response;
    } catch (err) {
      // A teardown that lands mid-request is why this request failed, so it
      // is neither retried nor logged, and above all not reconnected. This one
      // check covers both handleReadTimeout and handleConnectionError.
      if (this.stopped) return null;
      if (err instanceof ReadTimeoutError) {
        const request = this.issued.get(payload.SerialNumber);
        if (request) request.overdue = true;
        await this.handleReadTimeout(op, command);
        return null;
      }
      if (err instanceof ProtocolError) {
        // Never the body itself: this log reaches diagnostic reports, a
        // DeviceManagement body can hold WiFi credentials and an
        // EnergyParameter body unit serials. The JSON type and size are
        // enough to tell what went wrong.
        if (this.outageLog.noteFailure()) {
          this.logger.error(
            `${op} ${command} protocol error: ${err.message} (${err.byteLength} bytes)`
          );
        }
        return null;
      }
      await this.handleConnectionError(op, command, err);
      return null;
    }
  }

  private writeAndRead(
    socket: SocketLike,
    payload: RequestPayload,
    timeoutMs: number,
    op: string,
    command: string
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const acc = new JsonAccumulator();
      let settled = false;

      const cleanup = (): void => {
        clearTimeout(timer);
        socket.off('data', onData);
        socket.off('error', onError);
        socket.off('close', onClose);
      };
      const finishResolve = (value: Record<string, unknown>): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };
      const finishReject = (err: Error): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const timer = setTimeout(() => {
        finishReject(new ReadTimeoutError(`read timeout after ${timeoutMs}ms`));
      }, timeoutMs);

      // 0.5.2: the bytes so far (as in `acc`), to take two answers apart
      // that came in one chunk (splitsAnswers); null when that never happens
      // for this request.
      let bytes: Buffer | null =
        payload.Set !== undefined ||
        payload.Get === 'EnergyParameter' ||
        payload.Get === CONTROL_LIST
          ? Buffer.alloc(0)
          : null;

      // One whole answer: this request's own, or set aside (true).
      const setAside = (answer: object): boolean => {
        // 0.5.3: for a write as well as a poll (isStrayReply).
        const rule = this.serialRule(op, command);
        let stray = isStrayReply(payload, answer, rule);
        // 0.6.7: the answer to an earlier read by name, known by its names.
        // Not when it carries this request's own number and the battery
        // repeats those.
        if (
          rule?.armed !== true ||
          replySerial(answer) !== payload.SerialNumber
        ) {
          const earlier = earlierRead(payload, answer, this.issued);
          if (earlier !== undefined) {
            this.issued.get(earlier)!.names = undefined;
            if (payload.Get === CONTROL_LIST) stray = true;
          }
        }
        // Review: the ack in flight has come, taken or set aside.
        if (
          this.ackInFlight !== undefined &&
          replySerial(answer) === this.ackInFlight
        ) {
          this.ackInFlight = undefined;
        }
        if (!stray) {
          finishResolve(answer as Record<string, unknown>);
          return false;
        }
        // Not this request's answer: drop it and keep waiting, within
        // the request's own time-out (the timer is not touched).
        if (payload.Set !== undefined) {
          this.noteStray(payload, answer, op, command);
        }
        acc.reset();
        if (bytes !== null) bytes = Buffer.alloc(0);
        return true;
      };

      const onData = (chunk: unknown): void => {
        if (!(chunk instanceof Buffer)) return;
        if (bytes !== null) bytes = Buffer.concat([bytes, chunk]);
        const parsed = acc.push(chunk);
        if (parsed === null) {
          const two = bytes === null ? null : firstAnswer(bytes);
          if (two === null || !splitsAnswers(payload, two.first)) return;
          // A late answer, then (the start of) this request's own: drop the
          // first, go on with the rest.
          if (setAside(two.first) && two.rest.length > 0) onData(two.rest);
          return;
        }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          setAside(parsed);
        } else {
          finishReject(
            new ProtocolError(
              `response was a JSON ${Array.isArray(parsed) ? 'array' : parsed === null ? 'null' : typeof parsed}, not an object`,
              acc.byteLength
            )
          );
        }
      };
      const onError = (err: unknown): void => {
        finishReject(err instanceof Error ? err : new Error(String(err)));
      };
      const onClose = (): void => {
        finishReject(new Error('connection closed before response'));
      };

      socket.on('data', onData);
      socket.on('error', onError);
      socket.on('close', onClose);

      socket.write(encodeRequest(payload), err => {
        if (err) finishReject(err);
      });
    });
  }

  // One request at a time, so one pause.
  private endPause: (() => void) | null = null;

  private pause(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise(resolve => {
      const end = (): void => {
        clearTimeout(timer);
        this.endPause = null;
        resolve();
      };
      const timer = setTimeout(end, ms);
      this.endPause = end;
    });
  }

  private async handleReadTimeout(op: string, command: string): Promise<void> {
    this.readTimeoutStreak += 1;
    if (this.outageLog.noteFailure()) {
      this.logger.error(
        `${op} ${command}: read timeout (streak ${this.readTimeoutStreak})`
      );
    }
    if (this.readTimeoutStreak >= READ_TIMEOUT_STREAK_LIMIT) {
      await this.connection.close();
      this.readTimeoutStreak = 0;
    }
  }

  private async handleConnectionError(
    op: string,
    command: string,
    err: unknown
  ): Promise<void> {
    const cooldownMs = this.connection.backoff.currentCooldownMs();
    const logThis = this.outageLog.noteFailure();
    if (logThis) {
      this.logger.error(
        `${op} ${command} connection error: ${describeError(err)}, reconnecting after ${cooldownMs}ms`
      );
    }
    this.connection.backoff.noteFailure();
    await this.pause(cooldownMs);
    if (this.stopped) return;
    try {
      await this.connection.close();
      await this.connection.connect();
    } catch (reconnectErr) {
      if (logThis) {
        this.logger.error(
          `${op} ${command} reconnect failed: ${describeError(reconnectErr)}`
        );
      }
    }
  }
}
