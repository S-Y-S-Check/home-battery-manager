import * as net from 'node:net';
import type { EnergyFrame, StorageUnit } from '../../lib/types';
import { summaryPvPowerW, systemValue } from '../../lib/protocol/telemetry';
import { DEVICE_MANAGEMENT_SAFE_REGISTERS } from '../../lib/protocol/registers';

const SAFE_DM_REGISTERS = new Set<number>(DEVICE_MANAGEMENT_SAFE_REGISTERS);

// 0.6.7: the names the S2400 answers to, and their registers.
const NAMED_REGISTERS: Readonly<Record<string, string>> = {
  EnergyManagement: '3000',
  PowerControlPeriod1: '3003',
  AIEnabled: '3021',
  MeterEnabled: '3022',
  ScheduledModeEnabled: '3030',
};

/**
 * 0.6.10: firmware on which the mode (3030) changes the switches 3021 (AI)
 * and 3022 (meter) with it, as the maker's page of 21-12-2026 says for
 * 1.4.9.10.1, 1.9.3.10.5 and 1.4.9.9.9.4.0: 0 puts both on, 1 both off. In
 * which order such firmware does the values of one message is not known:
 *  - `text`: in the order they stand in the message;
 *  - `modeFirst`: the mode, then the rest, whatever the order;
 *  - `modeLast`: the mode after the rest, whatever the order.
 */
export type Linkage = 'text' | 'modeFirst' | 'modeLast';

export interface ScenarioFrame {
  Response?: string;
  SerialNumber?: number;
  Target?: string;
  Storage_list?: StorageUnit[];
  SSumInfoList?: Record<string, number | string>;
  // 0.5.0: smart plugs coupled to the battery, sent as given.
  PlugInfoList?: unknown[];
}

// Matches the output of extract-from-diagnostics.mjs: a captured or hand
// built poll plus the flat register map (control + device management
// registers share one number-keyed namespace, as on the real device).
export interface Scenario {
  last_poll: ScenarioFrame;
  registers: Record<string, string>;
}

export interface SimulatorOptions {
  scenario: Scenario;
  /** 0.7.1: the clock for `requests[].at`; absent: the one of the computer. */
  now?: () => number;
  port?: number;
  dropWriteRate?: number;
  resetEveryNRequests?: number;
  responseDelayMs?: number;
  splitResponseInto?: number;
  omitStorageList?: boolean;
  deviceManagementTimeout?: boolean;
  refuseSecondConnection?: boolean;
  // Reply to the named-field read (`RegControlField`). The real reply shape
  // is not documented: this models one plausible shape (the requested names
  // under ControlInfo) for tests only, never as a statement about firmware.
  // Names absent from the map are left out of the reply.
  controlFields?: Record<string, string>;
  // 0.5.0: reply to the documented named read (`Get:
  // "EnergycontrolparametersList"`), in the documented shape: everything here
  // under ControlInfoField, asked for or not (the documented reply may hold
  // more fields than were asked). Without it that read gets no answer at
  // all, as some batteries never answer the register reads.
  controlList?: Record<string, string>;
  // 0.6.7: that answer from the registers as they are now, as the S2400
  // gives it (measured 22-12-2026): the names asked for, with the time slot
  // in 8 values instead of 11. Goes before `controlList`.
  namedRegisters?: boolean;
  // 0.6.7: false: the read by register number gets no answer at all, as on
  // the S2400. The write is still confirmed.
  registerReads?: boolean;
  // 0.6.10: see Linkage. Without it every value is kept as written, as on
  // the S2400 with 1.4.9.9.9.3.8.
  linkage?: Linkage;
  // 0.5.2: how long that answer takes, on top of responseDelayMs: a slow
  // battery (under the client's read time-out) or a late one (over it, so
  // the answer lands after the client stopped waiting).
  controlListDelayMs?: number;
  // 0.5.2: that answer waits for the next request and then goes out in one
  // write with that request's answer: a battery that was slow on the read
  // and answers the poll queued behind it right after.
  controlListWithNext?: boolean;
  // 0.5.3, test-only: asked once per request (the parsed request and
  // its index in `requests`); what happens to that request's reply. Return
  // undefined, or leave the option out, for the usual reply: every run
  // without a plan is byte-identical to 0.5.2.
  replyPlan?: (
    req: Record<string, unknown>,
    index: number
  ) => ReplyPlan | undefined;
}

// 0.5.3: one reply, made late, doubled, dropped or re-numbered.
export interface ReplyPlan {
  // Extra delay on top of responseDelayMs (and controlListDelayMs).
  delayMs?: number;
  // How often the reply goes out (default 1), gapMs apart (default 0).
  copies?: number;
  gapMs?: number;
  // No reply at all. A Set is still applied (as with dropWriteRate).
  drop?: boolean;
  // The SerialNumber the reply carries instead of the request's own, or
  // null to leave it out (a battery that does not echo it).
  serial?: number | null;
}

export interface RecordedRequest {
  raw: string;
  parsed: unknown;
  at: number;
}

// 0.5.3: a reply as it went out on the socket. A held schedule
// answer (controlListWithNext) goes out with the next one and is recorded
// with it.
export interface SentReply {
  // Index in `requests` of the request this reply answers.
  request: number;
  sentAt: number;
  json: string;
}

interface SimFrame {
  Storage_list?: StorageUnit[];
  SSumInfoList?: Record<string, number | string>;
  PlugInfoList?: unknown[];
}

function addressPort(address: net.AddressInfo | string | null): number {
  return address && typeof address === 'object' ? address.port : 0;
}

// 0.5.3: a reply with the SerialNumber a plan asks for; the reply
// itself (same object) when the plan does not touch it.
function withSerial(
  body: Record<string, unknown>,
  plan: ReplyPlan | undefined
): Record<string, unknown> {
  if (plan?.serial === undefined) return body;
  const out = { ...body };
  if (plan.serial === null) delete out.SerialNumber;
  else out.SerialNumber = plan.serial;
  return out;
}

// 0.6.10: the registers of a Set in the order this firmware does them. From
// the text: an object made of it always has its numbers in rising order.
function orderOf(raw: string, linkage: Linkage): string[] {
  const text = raw.slice(raw.indexOf('"SetControlInfo"'));
  const keys = [...text.matchAll(/"(\d+)"\s*:/g)].map(m => m[1]!);
  if (linkage === 'text') return keys;
  const mode = keys.filter(k => k === '3030');
  const rest = keys.filter(k => k !== '3030');
  return linkage === 'modeFirst' ? [...mode, ...rest] : [...rest, ...mode];
}

export class AeccSimulator {
  readonly port: number;
  readonly registers: Map<string, string>;
  readonly requests: RecordedRequest[] = [];
  // 0.5.3: every reply written to a socket, with when.
  readonly sentReplies: SentReply[] = [];
  // Every connection attempt this device end saw, accepted or refused. A
  // client that orphans a socket shows up here as an extra connection with no
  // request behind it, which `requests` alone cannot reveal.
  connections = 0;
  // 0.4.27: what happens to control writes from now on, to be changed while a
  // test runs: done and confirmed; done but not confirmed (a lost answer, as
  // dropWriteRate 1); or neither (a lost write).
  writes: 'ok' | 'unanswered' | 'lost' = 'ok';
  // 0.7.1: registers that stay as they are although the write is confirmed: a
  // battery that says yes and does not do it, or not all of it. To be changed
  // while a test runs.
  ignores: 'all' | readonly string[] = [];
  // 0.6.7: changes an answer by name (namedRegisters) on its way out, for a
  // battery that holds something else than was written. To be changed while a
  // test runs; null takes a name out of the answer.
  namedOverride: Record<string, string | null> = {};
  // 0.6.9: SSumInfoList.ControlEnableStatus follows register 3000, as on the
  // S2400 (23-12-2026). Off: the poll says what the scenario says.
  controlStatus = false;
  // 0.5.2: second connections refused while one was open (never expected
  // from this app: one client per battery).
  refusedConnections = 0;
  private offline = false;
  private heldReply: string | null = null;

  private readonly options: SimulatorOptions;
  private readonly server: net.Server;
  private readonly sockets = new Set<net.Socket>();
  private activeSocket: net.Socket | null = null;
  private readonly frame: SimFrame;
  private pendingRawFrame: unknown = null;
  private dropAccumulator = 0;
  private requestCounter = 0;

  private constructor(
    options: SimulatorOptions,
    server: net.Server,
    port: number
  ) {
    this.options = options;
    this.server = server;
    this.port = port;
    this.registers = new Map(Object.entries(options.scenario.registers));
    this.frame = {
      Storage_list: options.scenario.last_poll.Storage_list?.map(unit => ({
        ...unit,
      })),
      SSumInfoList: options.scenario.last_poll.SSumInfoList
        ? { ...options.scenario.last_poll.SSumInfoList }
        : undefined,
      PlugInfoList: options.scenario.last_poll.PlugInfoList,
    };
  }

  static async start(o: SimulatorOptions): Promise<AeccSimulator> {
    return new Promise((resolve, reject) => {
      const server = net.createServer();
      const onError = (err: Error): void => reject(err);
      server.once('error', onError);
      server.listen(o.port ?? 0, '127.0.0.1', () => {
        server.off('error', onError);
        server.on('error', () => {
          // Swallow post-listen server errors so an accept-time failure
          // never crashes the test process; tests observe behaviour via
          // their own sockets, not via this server's error event.
        });
        const sim = new AeccSimulator(o, server, addressPort(server.address()));
        sim.attach();
        resolve(sim);
      });
    });
  }

  setSoc(pct: number): void {
    for (const unit of this.frame.Storage_list ?? []) unit.BatterySoc = pct;
    if (!this.frame.SSumInfoList) this.frame.SSumInfoList = {};
    this.frame.SSumInfoList.AverageBatteryAverageSOC = pct;
  }

  // Battery power: positive charges, negative discharges. Storage fields
  // are deciwatts (x10) and SSumInfoList fields are watts (x1), the same
  // mixed scaling the real device uses, so the two stay consistent.
  setPower(signedWallW: number): void {
    const magnitudeW = Math.round(Math.abs(signedWallW));
    const magnitudeDw = magnitudeW * 10;
    if (!this.frame.SSumInfoList) this.frame.SSumInfoList = {};
    const summary = this.frame.SSumInfoList;
    // Socket output = PV minus the backup load minus battery power, so the
    // energy balance the app derives equals the power just set, whatever PV
    // or backup load the scenario carries.
    const frame = this.frame as EnergyFrame;
    const pvW = summaryPvPowerW(frame) ?? 0;
    const backupW = systemValue(frame, 'backup_power') ?? 0;
    const socketW = pvW - backupW - Math.sign(signedWallW) * magnitudeW;

    const units = this.frame.Storage_list ?? [];
    for (const unit of units) {
      unit.AcChargingPower = 0;
      unit.BatteryDischargingPower = 0;
      unit.AcInActivePower = 0;
    }
    const primary = units[0];
    if (primary) {
      if (signedWallW > 0) primary.AcChargingPower = magnitudeDw;
      else if (signedWallW < 0) primary.BatteryDischargingPower = magnitudeDw;
      primary.AcInActivePower = socketW * 10;
    }
    summary.TotalACChargePower = signedWallW > 0 ? magnitudeW : 0;
    summary.TotalBatteryOutputPower = signedWallW < 0 ? magnitudeW : 0;
    summary.TotalGridOutputPower = socketW;
  }

  // 0.5.6: change fields of one unit of the poll; a unit that is
  // not there yet starts as a copy of the first one. For a device that
  // lists more than one unit (hand built: what a Master reports locally is
  // not known).
  setUnit(index: number, values: Partial<StorageUnit>): void {
    const units = (this.frame.Storage_list ??= []);
    while (units.length <= index) units.push({ ...(units[0] ?? {}) });
    units[index] = { ...units[index], ...values };
  }

  // 0.5.0: the plugs every following poll reports; undefined leaves the
  // list out of the reply.
  setPlugs(list: unknown[] | undefined): void {
    this.frame.PlugInfoList = list;
  }

  // 0.6.7: what the battery says of its own data at the top of every
  // following poll answer (DataStale, DataUnavailable, DataAgeMs); {} says
  // nothing, as before.
  ownData: Record<string, unknown> = {};

  // Overrides exactly the next EnergyParameter poll body, then reverts.
  injectRawFrame(frame: unknown): void {
    this.pendingRawFrame = frame;
  }

  // 0.5.2: a battery that drops off the network: the open connection is
  // closed and every new one is closed at once, until it is set back.
  setOffline(offline: boolean): void {
    this.offline = offline;
    if (!offline) return;
    for (const socket of [...this.sockets]) socket.destroy();
  }

  // 0.6.9: as an S2400 is back after a power cut: a new connection, its own
  // control off and no order any more.
  powerCut(): void {
    const off = '0,00:00,00:00,0,0,0,0,0,0,100,10';
    const back = { 3000: '0', 3003: off, 3021: '0', 3022: '1', 3030: '0' };
    this.applySet(back);
    this.controlStatus = true;
    for (const socket of [...this.sockets]) socket.destroy();
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await new Promise<void>((resolve, reject) => {
      this.server.close(err => (err ? reject(err) : resolve()));
    });
  }

  private attach(): void {
    this.server.on('connection', socket => this.onConnection(socket));
  }

  private onConnection(socket: net.Socket): void {
    this.connections += 1;
    if (this.offline) {
      socket.on('error', () => undefined);
      socket.destroy();
      return;
    }
    const refuse = this.options.refuseSecondConnection ?? true;
    if (refuse && this.activeSocket && !this.activeSocket.destroyed) {
      // Real behaviour of a second connect attempt is unverified; this
      // models the strictest plausible single-session enforcement.
      this.refusedConnections += 1;
      socket.destroy();
      return;
    }
    this.activeSocket = socket;
    this.sockets.add(socket);
    socket.setNoDelay(true);

    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk.toString('utf-8');
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (line.trim().length === 0) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }
        this.handleRequest(socket, line, parsed);
      }
    });
    socket.on('error', () => {
      // A destroyed/refused second connection raises ECONNRESET locally;
      // it is expected and must not fail the test process.
    });
    socket.on('close', () => {
      this.sockets.delete(socket);
      if (this.activeSocket === socket) this.activeSocket = null;
    });
  }

  private handleRequest(
    socket: net.Socket,
    raw: string,
    parsed: unknown
  ): void {
    const at = (this.options.now ?? Date.now)();
    this.requests.push({ raw, parsed, at });
    this.requestCounter += 1;

    if (parsed && typeof parsed === 'object') {
      const req = parsed as Record<string, unknown>;
      const serial =
        typeof req.SerialNumber === 'number' ? req.SerialNumber : 0;
      const target =
        typeof req.CommandSource === 'string' ? req.CommandSource : '';
      // 0.5.3: undefined unless a test planned this reply.
      const index = this.requests.length - 1;
      const plan = this.options.replyPlan?.(req, index);
      const reply = (body: Record<string, unknown>, extraDelayMs = 0): void =>
        this.respond(socket, body, extraDelayMs, plan, index);

      if (req.Get === 'EnergyParameter') {
        reply(this.buildEnergyParameterResponse(serial, target));
      } else if (req.Get === 'EnergycontrolparametersList') {
        const list = this.options.namedRegisters
          ? this.namedAnswer(req.RegControlField)
          : this.options.controlList;
        if (list !== undefined) {
          const body = {
            Response: 'EnergycontrolparametersList',
            SerialNumber: serial,
            Target: target,
            ControlInfoField: { ...list },
          };
          if (this.options.controlListWithNext) {
            if (!plan?.drop) {
              this.heldReply = JSON.stringify(withSerial(body, plan));
            }
          } else {
            reply(body, this.options.controlListDelayMs ?? 0);
          }
        }
      } else if (
        req.Get === 'Energycontrolparameters' &&
        Array.isArray(req.RegControlField)
      ) {
        const controlInfo: Record<string, string> = {};
        for (const name of req.RegControlField as unknown[]) {
          const value = this.options.controlFields?.[String(name)];
          if (value !== undefined) controlInfo[String(name)] = value;
        }
        reply({
          Response: 'Energycontrolparameters',
          SerialNumber: serial,
          Target: target,
          ControlInfo: controlInfo,
        });
      } else if (
        req.Get === 'Energycontrolparameters' &&
        this.options.registerReads === false
      ) {
        // No answer at all.
      } else if (req.Get === 'Energycontrolparameters') {
        const addrs = Array.isArray(req.RegControlAddr)
          ? (req.RegControlAddr as number[])
          : [];
        reply(this.buildControlInfoResponse(serial, target, addrs));
      } else if (req.Set === 'Energycontrolparameters') {
        if (this.writes !== 'lost') {
          const before = new Map(this.registers);
          this.applySet(req.SetControlInfo, raw);
          const kept =
            this.ignores === 'all' ? [...this.registers.keys()] : this.ignores;
          for (const reg of kept) {
            const was = before.get(reg);
            if (was === undefined) this.registers.delete(reg);
            else this.registers.set(reg, was);
          }
        }
        if (this.writes === 'ok' && !this.shouldDropWrite()) {
          reply(this.buildSetAckResponse(serial, target));
        }
      } else if (req.Get === 'DeviceManagement') {
        if (!this.options.deviceManagementTimeout) {
          const addrs = Array.isArray(req.RegDeviceManagementAddr)
            ? (req.RegDeviceManagementAddr as number[])
            : [];
          reply(this.buildDeviceManagementResponse(serial, target, addrs));
        }
      }
    }

    this.maybeResetConnection(socket);
  }

  private namedAnswer(names: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    for (const name of Array.isArray(names) ? names.map(String) : []) {
      const forced = this.namedOverride[name];
      if (forced === null) continue;
      const register = NAMED_REGISTERS[name];
      const raw =
        register === undefined ? undefined : this.registers.get(register);
      if (forced !== undefined) out[name] = forced;
      else if (raw === undefined) continue;
      else if (name !== 'PowerControlPeriod1') out[name] = raw;
      else {
        // "1,00:00,23:59,-2000,0,6,4,0,0,100,10" comes back as
        // "1,0:0,23:59,-2000,0,6,100,10".
        const v = raw.split(',');
        out[name] = [...v.slice(0, 6), ...v.slice(9)]
          .map(part => part.replace(/\b0(\d)/g, '$1'))
          .join(',');
      }
    }
    return out;
  }

  private applySet(setControlInfo: unknown, raw?: string): void {
    if (!setControlInfo || typeof setControlInfo !== 'object') return;
    const values = setControlInfo as Record<string, unknown>;
    // The power cut (no `raw`) is no message.
    const linkage = raw === undefined ? undefined : this.options.linkage;
    for (const reg of linkage ? orderOf(raw!, linkage) : Object.keys(values)) {
      const value = String(values[reg]);
      this.registers.set(reg, value);
      if (linkage && reg === '3030' && (value === '0' || value === '1')) {
        const on = value === '0' ? '1' : '0';
        this.registers.set('3021', on);
        this.registers.set('3022', on);
      }
    }
  }

  // Deterministic drop schedule: an accumulator crosses 1.0 on a fixed
  // cadence instead of a random draw, so dropWriteRate is reproducible.
  private shouldDropWrite(): boolean {
    const rate = this.options.dropWriteRate ?? 0;
    if (rate <= 0) return false;
    this.dropAccumulator += rate;
    if (this.dropAccumulator >= 1) {
      this.dropAccumulator -= 1;
      return true;
    }
    return false;
  }

  // Models a device that drops the TCP session after N requests. Unverified
  // against real hardware; exists so reconnect logic can be exercised.
  private maybeResetConnection(socket: net.Socket): void {
    const n = this.options.resetEveryNRequests;
    if (!n || n <= 0) return;
    if (this.requestCounter % n === 0 && !socket.destroyed) {
      socket.destroy();
    }
  }

  private buildEnergyParameterResponse(
    serial: number,
    target: string
  ): Record<string, unknown> {
    if (this.pendingRawFrame !== null) {
      const injected = this.pendingRawFrame;
      this.pendingRawFrame = null;
      const body =
        injected && typeof injected === 'object'
          ? (injected as Record<string, unknown>)
          : {};
      return {
        Response: 'EnergyParameter',
        SerialNumber: serial,
        Target: target,
        ...body,
      };
    }
    const body: Record<string, unknown> = {
      Response: 'EnergyParameter',
      SerialNumber: serial,
      Target: target,
    };
    if (!this.options.omitStorageList && this.frame.Storage_list) {
      body.Storage_list = this.frame.Storage_list;
    }
    if (this.frame.SSumInfoList) {
      body.SSumInfoList = this.controlStatus
        ? {
            ...this.frame.SSumInfoList,
            ControlEnableStatus: Number(this.registers.get('3000') ?? 1),
          }
        : this.frame.SSumInfoList;
    }
    if (this.frame.PlugInfoList) {
      body.PlugInfoList = this.frame.PlugInfoList;
    }
    return { ...body, ...this.ownData };
  }

  private buildControlInfoResponse(
    serial: number,
    target: string,
    addrs: number[]
  ): Record<string, unknown> {
    const controlInfo: Record<string, string> = {};
    for (const addr of addrs) {
      const value = this.registers.get(String(addr));
      if (value !== undefined) controlInfo[String(addr)] = value;
    }
    return {
      Response: 'Energycontrolparameters',
      SerialNumber: serial,
      Target: target,
      ControlInfo: controlInfo,
    };
  }

  // The real ACK envelope is undocumented: the client only checks for a
  // non-null response, so no client may depend on this exact shape.
  private buildSetAckResponse(
    serial: number,
    target: string
  ): Record<string, unknown> {
    return {
      Response: 'Energycontrolparameters',
      SerialNumber: serial,
      Target: target,
      ControlState: 'success',
    };
  }

  private buildDeviceManagementResponse(
    serial: number,
    target: string,
    addrs: number[]
  ): Record<string, unknown> {
    const controlInfo: Record<string, string> = {};
    for (const addr of addrs) {
      // Registers 56/57 hold WiFi credentials on real hardware; the safe
      // whitelist excludes them, so they can never reach this response.
      if (!SAFE_DM_REGISTERS.has(addr)) continue;
      const value = this.registers.get(String(addr));
      if (value !== undefined) controlInfo[String(addr)] = value;
    }
    return {
      Response: 'DeviceManagement',
      SerialNumber: serial,
      Target: target,
      ControlInfo: controlInfo,
    };
  }

  private respond(
    socket: net.Socket,
    body: Record<string, unknown>,
    extraDelayMs = 0,
    plan?: ReplyPlan,
    index = -1
  ): void {
    // 0.5.3: a dropped reply leaves a held one for the next reply.
    if (plan?.drop) return;
    const own = JSON.stringify(withSerial(body, plan));
    const json = (this.heldReply ?? '') + own;
    this.heldReply = null;
    const send = (text: string): void => {
      if (socket.destroyed) return;
      this.sentReplies.push({ request: index, sentAt: Date.now(), json: text });
      const n = Math.max(1, this.options.splitResponseInto ?? 1);
      if (n <= 1) {
        socket.write(text);
      } else {
        void this.writeSplit(socket, text, n);
      }
    };
    const delay =
      (this.options.responseDelayMs ?? 0) + extraDelayMs + (plan?.delayMs ?? 0);
    const copies = Math.max(1, plan?.copies ?? 1);
    for (let i = 0; i < copies; i += 1) {
      // A copy repeats this reply only, not a held one sent with it.
      const text = i === 0 ? json : own;
      const at = delay + i * (plan?.gapMs ?? 0);
      if (at > 0) setTimeout(() => send(text), at);
      else send(text);
    }
  }

  // Writes the response across N socket.write calls, waiting for each to
  // flush before the next, so a client must accumulate to reparse it.
  private async writeSplit(
    socket: net.Socket,
    json: string,
    n: number
  ): Promise<void> {
    const size = Math.max(1, Math.ceil(json.length / n));
    for (let i = 0; i < json.length; i += size) {
      if (socket.destroyed) return;
      const chunk = json.slice(i, i + size);
      await new Promise<void>(resolve => {
        socket.write(chunk, () => resolve());
      });
    }
  }
}
