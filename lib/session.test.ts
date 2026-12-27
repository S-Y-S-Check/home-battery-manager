import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AeccSession,
  STALE_IS_BACK_MS,
  systemScheduler,
  type AeccSessionOptions,
  type SessionEvent,
} from './session';
import type { SocketFactory, SocketLike } from './transport/connection';
import { ResponseShapeError } from './protocol/frames';

// 'bare' answers a control read with the envelope only, no register map.
type Hook = (
  req: Record<string, unknown>
) => 'respond' | 'drop' | 'silent' | 'bare' | undefined;

// Minimal in-process stand-in for the AECC wire protocol: enough to drive
// AeccSession through AeccClient/AeccConnection without a real socket, so
// tests can use fake timers safely (no real I/O to race against).
class FakeDeviceSocket extends EventEmitter implements SocketLike {
  destroyed = false;
  registers = new Map<string, string>([
    ['3000', '1'],
    ['3003', '0,00:00,00:00,0,0,0,0,0,0,100,10'],
    ['3020', '3'],
    ['3021', '1'],
    ['3022', '1'],
    ['3023', '10'],
    ['3024', '100'],
    ['3030', '0'],
  ]);
  frame: Record<string, unknown> = {
    Storage_list: [
      {
        DevAddr: 1,
        StorageSN: 'SN1',
        BatterySoc: 50,
        AcChargingPower: 0,
        BatteryDischargingPower: 0,
        AcInActivePower: 0,
      },
    ],
    SSumInfoList: {
      AverageBatteryAverageSOC: 50,
      TotalACChargePower: 0,
      TotalBatteryOutputPower: 0,
      TotalPVPower: 0,
      TotalGridOutputPower: 0,
    },
  };
  responseDelayMs = 0;
  hook: Hook | null = null;
  requests: Record<string, unknown>[] = [];
  /** 0.7.1: when each reading was asked, and the settings by name, if any. */
  pollsAt: number[] = [];
  named: Record<string, string> | null = null;

  write(
    data: string | Buffer,
    callback?: (err?: Error | null) => void
  ): boolean {
    callback?.();
    const text = Buffer.isBuffer(data) ? data.toString('utf-8') : data;
    const req = JSON.parse(text.trimEnd()) as Record<string, unknown>;
    this.requests.push(req);
    this.handle(req);
    return true;
  }

  end(callback?: () => void): void {
    callback?.();
    this.destroyed = true;
    this.emit('close');
  }

  destroy(): void {
    this.destroyed = true;
    this.emit('close');
  }

  connect(): void {
    this.destroyed = false;
    this.emit('connect');
  }

  private handle(req: Record<string, unknown>): void {
    const serial = req.SerialNumber;
    const target = req.CommandSource;
    const mode = this.hook?.(req) ?? 'respond';

    if (req.Get === 'EnergycontrolparametersList' && this.named !== null) {
      this.reply({
        Response: 'EnergycontrolparametersList',
        SerialNumber: serial,
        Target: target,
        ControlInfoField: this.named,
      });
      return;
    }
    if (req.Get === 'EnergyParameter') {
      this.pollsAt.push(Date.now());
      if (mode === 'silent') return;
      this.reply({
        Response: 'EnergyParameter',
        SerialNumber: serial,
        Target: target,
        ...this.frame,
      });
      return;
    }
    if (req.Get === 'Energycontrolparameters') {
      if (mode === 'silent') return;
      if (mode === 'bare') {
        this.reply({
          Response: 'Energycontrolparameters',
          SerialNumber: serial,
          Target: target,
        });
        return;
      }
      const addrs = (req.RegControlAddr as number[] | undefined) ?? [];
      const info: Record<string, string> = {};
      for (const a of addrs) {
        const v = this.registers.get(String(a));
        if (v !== undefined) info[String(a)] = v;
      }
      this.reply({
        Response: 'Energycontrolparameters',
        SerialNumber: serial,
        Target: target,
        ControlInfo: info,
      });
      return;
    }
    if (req.Set === 'Energycontrolparameters') {
      const values =
        (req.SetControlInfo as Record<string, unknown> | undefined) ?? {};
      for (const [k, v] of Object.entries(values)) {
        this.registers.set(k, String(v));
      }
      if (mode === 'drop' || mode === 'silent') return;
      this.reply({
        Response: 'Energycontrolparameters',
        SerialNumber: serial,
        Target: target,
        ControlState: 'success',
      });
      return;
    }
    if (req.Get === 'DeviceManagement') {
      if (mode === 'silent') return;
      const addrs = (req.RegDeviceManagementAddr as number[] | undefined) ?? [];
      const info: Record<string, string> = {};
      for (const a of addrs) {
        if (a === 56 || a === 57) continue;
        const v = this.registers.get(String(a));
        if (v !== undefined) info[String(a)] = v;
      }
      this.reply({
        Response: 'DeviceManagement',
        SerialNumber: serial,
        Target: target,
        ControlInfo: info,
      });
    }
  }

  private reply(body: unknown): void {
    setTimeout(() => {
      if (!this.destroyed) {
        this.emit('data', Buffer.from(JSON.stringify(body)));
      }
    }, this.responseDelayMs);
  }
}

function factoryFor(socket: FakeDeviceSocket): SocketFactory {
  return () => {
    setTimeout(() => socket.connect(), 0);
    return socket;
  };
}

const sessions: AeccSession[] = [];

function makeSession(overrides: Partial<AeccSessionOptions> = {}): {
  session: AeccSession;
  socket: FakeDeviceSocket;
} {
  const socket = new FakeDeviceSocket();
  const session = new AeccSession({
    host: '127.0.0.1',
    port: 1,
    brand: 'jet',
    limits: { maxChargeW: 800, maxDischargeW: 800 },
    scheduler: systemScheduler,
    pollIntervalMs: 2000,
    verifyIntervalMs: 0,
    startDelayMs: 0,
    connectTimeoutMs: 200,
    readTimeoutMs: 200,
    deviceManagementTimeoutMs: 200,
    backoffBaseMs: 50,
    backoffMaxMs: 400,
    closeGraceMs: 10,
    socketFactory: factoryFor(socket),
    ...overrides,
  });
  sessions.push(session);
  return { session, socket };
}

async function settle(): Promise<void> {
  await vi.runAllTimersAsync();
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(async () => {
  vi.useRealTimers();
  for (const session of sessions.splice(0)) {
    vi.useFakeTimers();
    await session.stop();
    vi.useRealTimers();
  }
});

describe('AeccSession snapshot / subscribe', () => {
  it('starts with sane defaults before any poll', () => {
    const { session } = makeSession();
    const snap = session.snapshot;
    expect(snap.telemetry).toBeNull();
    expect(snap.identity).toBeNull();
    expect(snap.workMode).toBeNull();
    expect(snap.commandedTargetPowerW).toBe(0);
    expect(snap.minSoc).toBe(10);
    expect(snap.maxSoc).toBe(100);
    expect(snap.hasStorageList).toBe(false);
    expect(snap.available).toBe(true);
  });

  it('delivers events to subscribers and stops after unsubscribe', async () => {
    const { session } = makeSession();
    const events: SessionEvent[] = [];
    const unsubscribe = session.subscribe(e => events.push(e));

    const pending = session.setMinSoc(20);
    await settle();
    await pending;
    expect(events.some(e => e.type === 'write')).toBe(true);
    expect(events.some(e => e.type === 'snapshot')).toBe(true);

    unsubscribe();
    events.length = 0;
    const pending2 = session.setMinSoc(30);
    await settle();
    await pending2;
    expect(events.length).toBe(0);
  });
});

describe('AeccSession.readInitialState', () => {
  it('parses min/max soc, decoded slot direction and work mode', async () => {
    const { session, socket } = makeSession();
    socket.registers.set('3023', '15');
    socket.registers.set('3024', '90');
    socket.registers.set('3021', '0');
    socket.registers.set('3022', '0');
    socket.registers.set('3003', '1,00:00,23:59,-400,0,6,5,0,0,90,15');

    const pending = session.readInitialState();
    await settle();
    await pending;

    const snap = session.snapshot;
    expect(snap.minSoc).toBe(15);
    expect(snap.maxSoc).toBe(90);
    expect(snap.commandedTargetPowerW).toBe(400);
    expect(snap.workMode).toBe('custom');
  });

  it('reads a discharge slot as a negative commanded power', async () => {
    const { session, socket } = makeSession();
    socket.registers.set('3003', '1,00:00,23:59,300,0,6,5,0,0,90,15');

    const pending = session.readInitialState();
    await settle();
    await pending;

    expect(session.snapshot.commandedTargetPowerW).toBe(-300);
  });

  it('reports self_consumption when AI smart charge/discharge is on', async () => {
    const { session, socket } = makeSession();
    socket.registers.set('3021', '1');
    socket.registers.set('3022', '1');

    const pending = session.readInitialState();
    await settle();
    await pending;

    expect(session.snapshot.workMode).toBe('self_consumption');
  });

  it('leaves state untouched when the device never responds', async () => {
    const { session, socket } = makeSession();
    socket.hook = () => 'silent';

    const pending = session.readInitialState();
    await settle();
    await pending;

    expect(session.snapshot.workMode).toBeNull();
  });
});

describe('AeccSession.probeIdentity', () => {
  it('populates identity from the safe register set', async () => {
    const { session, socket } = makeSession();
    socket.registers.set('8', 'SN1');
    socket.registers.set('20', 'MODEL');
    socket.registers.set('21', '1.0');
    socket.registers.set('76', '-40');

    const pending = session.probeIdentity();
    await settle();
    await pending;

    expect(session.snapshot.identity).toEqual({
      serial: 'SN1',
      model: 'MODEL',
      firmware: '1.0',
      rssi: -40,
    });
  });
});

describe('AeccSession setters', () => {
  it('setTargetPower writes a charge slot and marks work mode custom', async () => {
    const { session, socket } = makeSession();
    const pending = session.setTargetPower(400);
    await settle();
    const ok = await pending;

    expect(ok).toBe(true);
    expect(session.snapshot.workMode).toBe('custom');
    expect(session.snapshot.commandedTargetPowerW).toBe(400);
    // No poll has run yet, so hasStorageList is still false (field7=4).
    expect(socket.registers.get('3003')).toBe(
      '1,00:00,23:59,-400,0,6,4,0,0,100,10'
    );
  });

  it('setWorkMode(self_consumption) clears register 3003', async () => {
    const { session, socket } = makeSession();
    const setPending = session.setTargetPower(400);
    await settle();
    await setPending;

    const pending = session.setWorkMode('self_consumption');
    await settle();
    const ok = await pending;

    expect(ok).toBe(true);
    expect(session.snapshot.workMode).toBe('self_consumption');
    expect(socket.registers.get('3003')).toBe(
      '0,00:00,00:00,0,0,0,0,0,0,100,10'
    );
  });

  it('setWorkMode(self_consumption_local) writes AI off, meter feedback on', async () => {
    const { session, socket } = makeSession();
    const setPending = session.setTargetPower(400);
    await settle();
    await setPending;

    const pending = session.setWorkMode('self_consumption_local');
    await settle();
    const ok = await pending;

    expect(ok).toBe(true);
    expect(session.snapshot.workMode).toBe('self_consumption_local');
    expect(socket.registers.get('3000')).toBe('1');
    expect(socket.registers.get('3020')).toBe('3');
    expect(socket.registers.get('3021')).toBe('0');
    expect(socket.registers.get('3022')).toBe('1');
    expect(socket.registers.get('3030')).toBe('0');
    expect(socket.registers.get('3003')).toBe(
      '0,00:00,00:00,0,0,0,0,0,0,100,10'
    );
  });

  it('setWorkMode(custom) re-applies the last commanded setpoint', async () => {
    const { session, socket } = makeSession();
    const setPending = session.setTargetPower(400);
    await settle();
    await setPending;

    // Simulate the vendor app (or self_consumption) having cleared the slot.
    socket.registers.set('3003', '0,00:00,00:00,0,0,0,0,0,0,100,10');

    const events: SessionEvent[] = [];
    session.subscribe(e => events.push(e));
    const pending = session.setWorkMode('custom');
    await settle();
    const ok = await pending;

    expect(ok).toBe(true);
    expect(socket.registers.get('3003')).toBe(
      '1,00:00,23:59,-400,0,6,4,0,0,100,10'
    );
    const writeOps = events
      .filter(
        (e): e is Extract<SessionEvent, { type: 'write' }> => e.type === 'write'
      )
      .map(e => e.operation);
    expect(writeOps).toEqual([
      'work_mode(custom)',
      'battery_control(charge, 400W)',
    ]);
  });

  it('setMinSoc and setMaxSoc write their registers', async () => {
    const { session, socket } = makeSession();
    const p1 = session.setMinSoc(15);
    await settle();
    await p1;
    const p2 = session.setMaxSoc(95);
    await settle();
    await p2;

    expect(socket.registers.get('3023')).toBe('15');
    expect(socket.registers.get('3024')).toBe('95');
    expect(session.snapshot.minSoc).toBe(15);
    expect(session.snapshot.maxSoc).toBe(95);
  });

  it('reapplySetpoint clamps to the configured limit', async () => {
    const { session, socket } = makeSession({
      limits: { maxChargeW: 500, maxDischargeW: 500 },
    });
    const p1 = session.setTargetPower(800);
    await settle();
    await p1;

    expect(socket.registers.get('3003')).toBe(
      '1,00:00,23:59,-500,0,6,4,0,0,100,10'
    );
  });
});

describe('AeccSession write retry / failure', () => {
  it('records a write event with the compareVerify result on success', async () => {
    const { session } = makeSession();
    const events: SessionEvent[] = [];
    session.subscribe(e => events.push(e));

    const pending = session.setMinSoc(20);
    await settle();
    await pending;

    const writeEvent = events.find(
      (e): e is Extract<SessionEvent, { type: 'write' }> => e.type === 'write'
    );
    expect(writeEvent).toBeDefined();
    expect(writeEvent?.ok).toBe(true);
    expect(writeEvent?.attempts).toBe(1);
    expect(writeEvent?.verify).not.toBeNull();
    expect(session.writeHistory).toHaveLength(1);
    expect(session.writeHistory[0]?.operation).toBe('min_soc(20%)');
  });

  // On a battery that never answers control reads, the caller waited for
  // the read-back's timeout and Homey's 10 s cut the listener off although
  // the write had arrived. The write's own result now returns first.
  it('answers the caller before the read-back check, which still runs', async () => {
    const { session, socket } = makeSession({ readTimeoutMs: 5000 });
    socket.hook = req =>
      req.Get === 'Energycontrolparameters' ? 'silent' : 'respond';
    const events: SessionEvent[] = [];
    session.subscribe(e => events.push(e));

    let resolvedAt: number | null = null;
    const pending = session.setMinSoc(20).then(ok => {
      resolvedAt = Date.now();
      return ok;
    });
    const start = Date.now();
    await vi.advanceTimersByTimeAsync(100);
    expect(resolvedAt).not.toBeNull();
    expect(await pending).toBe(true);
    expect((resolvedAt ?? 0) - start).toBeLessThan(100);
    // No write event yet: it carries the read-back result.
    expect(events.some(e => e.type === 'write')).toBe(false);

    await settle();
    const writeEvent = events.find(
      (e): e is Extract<SessionEvent, { type: 'write' }> => e.type === 'write'
    );
    expect(writeEvent?.ok).toBe(true);
    expect(writeEvent?.verify).toBeNull();
    expect(session.writeHistory).toHaveLength(1);
  });

  it('reports how long a write waited and took', async () => {
    const { session, socket } = makeSession();
    socket.responseDelayMs = 30;
    const events: SessionEvent[] = [];
    session.subscribe(e => events.push(e));

    const pending = session.setMinSoc(20);
    await settle();
    await pending;

    const writeEvent = events.find(
      (e): e is Extract<SessionEvent, { type: 'write' }> => e.type === 'write'
    );
    expect(writeEvent?.writeMs).toBeGreaterThanOrEqual(30);
    expect(writeEvent?.waitMs).toBeGreaterThanOrEqual(0);
    expect(session.writeHistory[0]?.writeMs).toBe(writeEvent?.writeMs);
  });

  it('succeeds on retry after one dropped ack', async () => {
    const { session, socket } = makeSession();
    let drops = 1;
    socket.hook = req => {
      if (req.Set === 'Energycontrolparameters' && drops > 0) {
        drops -= 1;
        return 'drop';
      }
      return 'respond';
    };

    const pending = session.setMinSoc(25);
    await settle();
    const ok = await pending;

    expect(ok).toBe(true);
    expect(session.writeHistory[0]?.attempts).toBe(2);
  });

  it('reports ok:false after exhausting all retry attempts', async () => {
    const { session, socket } = makeSession();
    socket.hook = req =>
      req.Set === 'Energycontrolparameters' ? 'drop' : 'respond';

    const pending = session.setMinSoc(25);
    await settle();
    const ok = await pending;

    expect(ok).toBe(false);
    expect(session.writeHistory[0]?.attempts).toBe(3);
    expect(session.writeHistory[0]?.verify).toBeNull();
  });

  // 0.5.3: a late schedule answer that lands while a write waits for
  // its ack is no confirmation. The fake never answers that read, and every
  // write ack stays silent, so the write fails after 3 attempts (until 0.5.2:
  // ok after 1). Registers are not asserted: the fake applies a Set even
  // when it stays silent.
  it('a late schedule answer during a write is no confirmation (0.5.3)', async () => {
    const { session, socket } = makeSession();
    socket.hook = req => (req.Set ? 'silent' : 'respond');

    const read = session.readControlList(['EnergyManagement']);
    const pending = session.setMinSoc(42);
    await vi.advanceTimersByTimeAsync(200);
    expect(await read).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(socket.requests.at(-1)).toMatchObject({
      Set: 'Energycontrolparameters',
      SerialNumber: 2,
    });
    socket.emit(
      'data',
      Buffer.from(
        JSON.stringify({
          Response: 'EnergycontrolparametersList',
          SerialNumber: 1,
          ControlInfoField: {},
        })
      )
    );
    await settle();

    expect(await pending).toBe(false);
    expect(session.writeHistory[0]?.ok).toBe(false);
    expect(session.writeHistory[0]?.attempts).toBe(3);
  });

  it('keeps only the last 20 write history entries', async () => {
    const { session } = makeSession();
    for (let i = 0; i < 22; i += 1) {
      const pending = session.setMinSoc(i);
      await settle();
      await pending;
    }
    expect(session.writeHistory).toHaveLength(20);
    expect(session.writeHistory[19]?.operation).toBe('min_soc(21%)');
  });
});

describe('AeccSession.updateOptions', () => {
  it('clamps a live pollIntervalMs update to the 2000ms floor', async () => {
    const { session, socket } = makeSession({ pollIntervalMs: 2000 });
    session.updateOptions({ pollIntervalMs: 200 });

    const startPending = session.start();
    // A small advance is enough for start() to resolve: poll #1, then the
    // initial-state and identity reads, all zero-delay in this fake device.
    await vi.advanceTimersByTimeAsync(50);
    await startPending;

    const countAfterStart = socket.requests.filter(
      r => r.Get === 'EnergyParameter'
    ).length;
    expect(countAfterStart).toBe(1);

    await vi.advanceTimersByTimeAsync(1500);
    expect(
      socket.requests.filter(r => r.Get === 'EnergyParameter').length
    ).toBe(1);

    await vi.advanceTimersByTimeAsync(700);
    expect(
      socket.requests.filter(r => r.Get === 'EnergyParameter').length
    ).toBeGreaterThanOrEqual(2);
  });

  it('applies updated limits to the next reapplySetpoint', async () => {
    const { session, socket } = makeSession({
      limits: { maxChargeW: 800, maxDischargeW: 800 },
    });
    const p1 = session.setTargetPower(700);
    await settle();
    await p1;

    session.updateOptions({ limits: { maxChargeW: 300, maxDischargeW: 300 } });
    const p2 = session.reapplySetpoint();
    await settle();
    await p2;

    expect(socket.registers.get('3003')).toBe(
      '1,00:00,23:59,-300,0,6,4,0,0,100,10'
    );
  });
});

describe('AeccSession lifecycle and failure tolerance', () => {
  it('start() populates a first snapshot and stop() disconnects', async () => {
    const { session, socket } = makeSession();
    const pending = session.start();
    await vi.advanceTimersByTimeAsync(2000);
    await pending;

    expect(session.snapshot.telemetry?.socPct).toBe(50);
    expect(session.snapshot.available).toBe(true);

    await session.stop();
    expect(socket.destroyed).toBe(true);
  });

  // The device serves one TCP client at a time, so a socket opened after
  // teardown is never revisited and holds that single slot forever. stop()
  // tearing down mid-request must therefore be the last word: the request it
  // interrupts rejects with a plain connection error, and that error path
  // reconnects.
  it('does not dial again when stop() lands during an in-flight poll', async () => {
    const dialled: FakeDeviceSocket[] = [];
    const socketFactory: SocketFactory = () => {
      const socket = new FakeDeviceSocket();
      // Accepts the connection and then answers nothing, so the first poll is
      // still awaiting its response when stop() arrives.
      socket.hook = req =>
        req.Get === 'EnergyParameter' ? 'silent' : 'respond';
      dialled.push(socket);
      setTimeout(() => socket.connect(), 0);
      return socket;
    };
    const { session } = makeSession({ socketFactory });

    const starting = session.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(dialled.length).toBe(1);
    expect(dialled[0]?.requests.length).toBe(1);

    await session.stop();
    await vi.runAllTimersAsync();
    await starting;

    expect(dialled.length).toBe(1);
    expect(dialled[0]?.destroyed).toBe(true);
  });

  it('emits unavailable exactly once after 5 consecutive failed polls, and available once on recovery', async () => {
    const { session, socket } = makeSession({
      pollIntervalMs: 2000,
      readTimeoutMs: 100,
    });
    const events: SessionEvent[] = [];
    session.subscribe(e => events.push(e));

    const startPending = session.start();
    await vi.advanceTimersByTimeAsync(2000);
    await startPending;

    socket.hook = req => (req.Get === 'EnergyParameter' ? 'silent' : 'respond');
    for (let i = 0; i < 5; i += 1) {
      await vi.advanceTimersByTimeAsync(2600);
    }

    const unavailableCount = events.filter(
      e => e.type === 'unavailable'
    ).length;
    expect(unavailableCount).toBe(1);
    expect(session.snapshot.available).toBe(false);

    socket.hook = null;
    await vi.advanceTimersByTimeAsync(2600);

    const availableCount = events.filter(e => e.type === 'available').length;
    expect(availableCount).toBe(1);
    expect(session.snapshot.available).toBe(true);

    await session.stop();
  });
});

describe('AeccSession: away by time (0.6.9)', () => {
  const world = (over: Partial<AeccSessionOptions> = {}) => {
    let up = false;
    const live = new FakeDeviceSocket();
    const t0 = Date.now();
    const { session } = makeSession({
      brand: 'sunpura',
      pollIntervalMs: 10_000,
      connectTimeoutMs: 5000,
      readTimeoutMs: 10_000,
      deviceManagementTimeoutMs: 10_000,
      backoffBaseMs: 2000,
      backoffMaxMs: 60_000,
      // An address nobody answers on, until it is up.
      socketFactory: () => {
        const socket = up ? live : new FakeDeviceSocket();
        if (up) setTimeout(() => live.connect(), 0);
        return socket;
      },
      ...over,
    });
    const said: string[] = [];
    session.subscribe(e => {
      const s = Math.round((Date.now() - t0) / 1000);
      if (e.type === 'available') said.push(`${s} back`);
      if (e.type !== 'unavailable') return;
      said.push(`${s} away ${Math.round(e.silentMs / 1000)}`);
    });
    return { session, said, live, set: (v: boolean) => void (up = v) };
  };

  it('a battery without an address is away after 100 s, not after minutes', async () => {
    const { session, said } = world();
    void session.start();
    await vi.advanceTimersByTimeAsync(99_000);
    expect(said).toEqual([]);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(said).toEqual(['100 away 100']);
  });

  it('counts from the last answer, and an answer ends the count', async () => {
    const { session, said, set, live } = world();
    set(true);
    void session.start();
    await vi.advanceTimersByTimeAsync(60_000);
    // Silent for a minute, then answers again, then gone for good.
    live.hook = () => 'silent';
    await vi.advanceTimersByTimeAsync(60_000);
    live.hook = null;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(said).toEqual([]);
    set(false);
    live.destroy();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/ away \d+$/);
    expect(Number(said[0]!.split(' ').at(-1))).toBeLessThanOrEqual(100);
  });

  it('polls that are far apart get 2.5 of them', async () => {
    const { session, said, set, live } = world({ pollIntervalMs: 120_000 });
    set(true);
    void session.start();
    await vi.advanceTimersByTimeAsync(1000);
    live.hook = () => 'silent';
    await vi.advanceTimersByTimeAsync(290_000);
    expect(said).toEqual([]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(said).toHaveLength(1);
  });

  it('stop() does not wait for the next attempt, nor makes one', async () => {
    const { session } = world();
    void session.start();
    // In the wait of 60 s before a new attempt.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    let stopped = false;
    const t0 = Date.now();
    void session.stop().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(6000);
    expect(stopped).toBe(true);
    expect(Date.now() - t0).toBeLessThanOrEqual(6000);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
  });
});

describe('AeccSession: limits and orders behind each other (0.6.9)', () => {
  it('an order that waits behind a new limit takes it along', async () => {
    const { session, socket } = makeSession();
    const both = Promise.all([
      session.setMaxSoc(80),
      session.setTargetPower(500),
    ]);
    await settle();
    expect(await both).toEqual([true, true]);
    expect(socket.registers.get('3003')).toMatch(/,80,10$/);
  });

  it('only a Sunpura battery is given its order again', async () => {
    for (const [brand, lost] of [
      ['sunpura', true],
      ['jet', false],
    ] as const) {
      const { session, socket } = makeSession({ brand });
      const sum = socket.frame.SSumInfoList as Record<string, unknown>;
      sum.ControlEnableStatus = 0;
      const pending = session.start();
      await vi.advanceTimersByTimeAsync(10_000);
      await pending;
      expect([session.controlOff, session.orderLost], brand).toEqual([
        lost,
        lost,
      ]);
      await session.stop();
    }
  });
});

// 0.6.7: DataStale / DataUnavailable at the top of the poll answer.
describe('AeccSession: answers the battery itself calls stale', () => {
  const soc = (pct: number): Record<string, unknown> => ({
    Storage_list: [{ DevAddr: 1, StorageSN: 'SN1', BatterySoc: pct }],
    SSumInfoList: { AverageBatteryAverageSOC: pct, TotalGridOutputPower: -500 },
  });

  async function started(overrides: Partial<AeccSessionOptions> = {}) {
    const made = makeSession(overrides);
    const events: SessionEvent[] = [];
    made.session.subscribe(e => events.push(e));
    const pending = made.session.start();
    await vi.advanceTimersByTimeAsync(1500);
    await pending;
    return { ...made, events };
  }

  it('one such answer changes no value, only the count', async () => {
    const { session, socket, events } = await started();
    const before = session.snapshot;
    const raw = session.diagnosticsState.lastRawFrame;

    socket.frame = { ...soc(3), DataStale: true };
    await vi.advanceTimersByTimeAsync(2000);
    const during = session.snapshot;
    expect(during.lastPollAtMs).toBeGreaterThan(before.lastPollAtMs!);
    expect({
      ...during,
      lastPollAtMs: before.lastPollAtMs,
      ownStale: before.ownStale,
    }).toEqual(before);
    expect(during.ownStale).toMatchObject({ streak: 1, total: 1 });
    expect(session.diagnosticsState.lastRawFrame).toBe(raw);

    // Fresh data again: as ever.
    expect(during.telemetry?.measurePowerW).toBe(0);
    socket.frame = { ...soc(50), DataStale: false, DataAgeMs: 0 };
    await vi.advanceTimersByTimeAsync(2000);
    expect(session.snapshot.telemetry?.measurePowerW).toBe(500);
    expect(session.snapshot.lastGoodPollAtMs).toBe(
      session.snapshot.lastPollAtMs
    );
    expect(session.snapshot.ownStale).toMatchObject({ streak: 0, total: 1 });
    expect(events.map(e => e.type)).not.toContain('unavailable');
  });

  it('for minutes: the data grows old, the battery stays available and nothing reconnects', async () => {
    let dials = 0;
    const socket = new FakeDeviceSocket();
    const { session, events } = await started({
      socketFactory: () => {
        dials += 1;
        setTimeout(() => socket.connect(), 0);
        return socket;
      },
    });
    const goodAt = session.snapshot.lastGoodPollAtMs!;
    const asked = socket.requests.length;

    socket.frame = { ...soc(3), DataUnavailable: true, DataStale: true };
    await vi.advanceTimersByTimeAsync(180_000);
    const snap = session.snapshot;
    expect(snap.lastGoodPollAtMs).toBe(goodAt);
    expect(Date.now() - goodAt).toBeGreaterThan(120_000);
    expect(snap.telemetry?.socPct).toBe(50);
    expect(snap.consecutiveFailedPolls).toBe(0);
    expect(snap.available).toBe(true);
    expect(snap.ownStale?.streak).toBeGreaterThan(80);
    expect(events.map(e => e.type)).not.toContain('unavailable');
    expect(dials).toBe(1);
    // The rhythm of the polls is what it was.
    expect(socket.requests.length - asked).toBe(snap.ownStale?.streak);
  });

  it('a battery that was away is back only with fresh data', async () => {
    const { session, socket, events } = await started({ readTimeoutMs: 100 });
    const count = (type: string): number =>
      events.filter(e => e.type === type).length;
    socket.hook = req => (req.Get === 'EnergyParameter' ? 'silent' : 'respond');
    await vi.advanceTimersByTimeAsync(13_000);
    expect(count('unavailable')).toBe(1);

    // It starts again and first has nothing of its own to tell.
    socket.hook = null;
    socket.frame = { ...soc(48), DataUnavailable: true };
    await vi.advanceTimersByTimeAsync(5_000);
    expect(session.snapshot.ownStale?.streak).toBeGreaterThan(0);
    expect(session.snapshot.available).toBe(false);
    expect(count('available')).toBe(0);

    socket.frame = { ...soc(48), DataUnavailable: false };
    await vi.advanceTimersByTimeAsync(3_000);
    expect(count('available')).toBe(1);
    expect(session.snapshot.telemetry?.socPct).toBe(48);
  });

  // Without this the steering has no battery to hand back, and a charge that
  // was running goes on for as long as the answers stay stale.
  it('away and then stale for minutes: back after two of them, its data still old', async () => {
    const { session, socket, events } = await started({ readTimeoutMs: 100 });
    const count = (type: string): number =>
      events.filter(e => e.type === type).length;
    const goodAt = session.snapshot.lastGoodPollAtMs;
    socket.hook = req => (req.Get === 'EnergyParameter' ? 'silent' : 'respond');
    await vi.advanceTimersByTimeAsync(13_000);
    expect(session.snapshot.available).toBe(false);

    socket.hook = null;
    socket.frame = { ...soc(48), DataStale: true };
    await vi.advanceTimersByTimeAsync(STALE_IS_BACK_MS);
    expect(session.snapshot.available).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(session.snapshot.available).toBe(true);
    expect(count('available')).toBe(1);
    expect(session.snapshot.lastGoodPollAtMs).toBe(goodAt);
    expect(session.snapshot.telemetry?.socPct).toBe(50);

    // A fresh answer in between starts the two minutes again.
    socket.frame = soc(48);
    await vi.advanceTimersByTimeAsync(2_500);
    socket.hook = req => (req.Get === 'EnergyParameter' ? 'silent' : 'respond');
    await vi.advanceTimersByTimeAsync(13_000);
    socket.hook = null;
    socket.frame = { ...soc(48), DataStale: true };
    await vi.advanceTimersByTimeAsync(60_000);
    expect(session.snapshot.available).toBe(false);
  });

  // Seen in a simulation: the two minutes ran from the stale answers before
  // the outage, so a battery that had only just started was judged at once.
  it('stale answers from before it went away do not count for its return', async () => {
    const { session, socket } = await started({ readTimeoutMs: 100 });
    socket.frame = { ...soc(48), DataStale: true };
    await vi.advanceTimersByTimeAsync(12_000);
    expect(session.snapshot.available).toBe(true);
    socket.hook = req => (req.Get === 'EnergyParameter' ? 'silent' : 'respond');
    await vi.advanceTimersByTimeAsync(180_000);
    expect(session.snapshot.available).toBe(false);
    socket.hook = null;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(session.snapshot.ownStale?.streak).toBeGreaterThan(0);
    expect(session.snapshot.available).toBe(false);
    socket.frame = soc(48);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(session.snapshot.available).toBe(true);
  });

  it('an answer without any list stays a failed poll, flagged or not', async () => {
    const { session, socket, events } = await started();
    socket.frame = { DataUnavailable: true };
    await vi.advanceTimersByTimeAsync(2000);
    expect(session.snapshot.consecutiveFailedPolls).toBe(1);
    await vi.advanceTimersByTimeAsync(8_500);
    expect(events.filter(e => e.type === 'unavailable')).toHaveLength(1);
    expect(session.snapshot.ownStale?.total).toBeGreaterThanOrEqual(5);
  });

  it('knows the shape of the answer from the first one on, also a stale one', async () => {
    const { session, socket } = makeSession();
    socket.frame = { ...soc(40), DataStale: true };
    const pending = session.start();
    await vi.advanceTimersByTimeAsync(1500);
    await pending;
    expect(session.snapshot.telemetry).toBeNull();
    expect(session.snapshot.lastGoodPollAtMs).toBeNull();
    // Field 7 of the control slot depends on it (control.ts).
    expect(session.snapshot.hasStorageList).toBe(true);
  });

  it('goes on checking the command while the data is stale', async () => {
    const { session, socket, events } = await started({
      verifyIntervalMs: 2000,
    });
    const write = session.setTargetPower(400);
    await vi.advanceTimersByTimeAsync(1500);
    await write;
    socket.frame = { ...soc(3), DataStale: true };
    socket.registers.set('3003', '0,00:00,00:00,0,0,0,0,0,0,100,10');
    await vi.advanceTimersByTimeAsync(5000);
    expect(events.filter(e => e.type === 'drift').length).toBeGreaterThan(0);
    expect(socket.registers.get('3003')).toContain(',-400,');
  });
});

// A glitched SOC sample must not flicker the capability to unknown: the
// brand profile's holdLastValueSeconds is how long the last accepted value
// stands in for it. The JET profile holds 120s.
describe('AeccSession SOC hold window', () => {
  // SOC 0 while the wall side shows active flow above the brand threshold is
  // the rejection the Lunergy lockups motivated.
  function glitchSoc(socket: FakeDeviceSocket): void {
    socket.frame = {
      Storage_list: [
        {
          DevAddr: 1,
          StorageSN: 'SN1',
          BatterySoc: 0,
          AcChargingPower: 8000,
          BatteryDischargingPower: 0,
          AcInActivePower: 0,
        },
      ],
      SSumInfoList: {
        AverageBatteryAverageSOC: 0,
        TotalACChargePower: 800,
        TotalBatteryOutputPower: 0,
      },
    };
  }

  it('holds the last accepted SOC while a rejected sample is inside the window', async () => {
    const { session, socket } = makeSession();
    const pending = session.start();
    await vi.advanceTimersByTimeAsync(2000);
    await pending;
    expect(session.snapshot.telemetry?.socPct).toBe(50);

    glitchSoc(socket);
    await vi.advanceTimersByTimeAsync(2600);

    expect(session.snapshot.telemetry?.socPct).toBe(50);
    await session.stop();
  });

  it('gives up and reports unknown once the hold window has expired', async () => {
    const { session, socket } = makeSession();
    const pending = session.start();
    await vi.advanceTimersByTimeAsync(2000);
    await pending;

    glitchSoc(socket);
    // Well past the 120s profile window, so the held value is stale enough
    // that unknown is the honest answer.
    await vi.advanceTimersByTimeAsync(130_000);

    expect(session.snapshot.telemetry?.socPct).toBeNull();
    await session.stop();
  });

  it('does not advance the anchor during a hold, so recovery compares against the last trusted value', async () => {
    const { session, socket } = makeSession();
    const pending = session.start();
    await vi.advanceTimersByTimeAsync(2000);
    await pending;

    glitchSoc(socket);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(session.snapshot.telemetry?.socPct).toBe(50);

    // 5% about 63s after the last real sample is roughly 4.8%/min, inside the
    // JET's 10%/min limit, so it is accepted. Had the hold advanced the anchor
    // to each glitch poll, the same step would measure from 2.6s ago at about
    // 115%/min and be rejected, leaving 50 here.
    socket.frame = {
      Storage_list: [
        {
          DevAddr: 1,
          StorageSN: 'SN1',
          BatterySoc: 55,
          AcChargingPower: 0,
          BatteryDischargingPower: 0,
          AcInActivePower: 0,
        },
      ],
      SSumInfoList: {
        AverageBatteryAverageSOC: 55,
        TotalACChargePower: 0,
        TotalBatteryOutputPower: 0,
      },
    };
    await vi.advanceTimersByTimeAsync(2600);

    expect(session.snapshot.telemetry?.socPct).toBe(55);
    await session.stop();
  });
});

describe('AeccSession drift check', () => {
  it('re-applies the commanded setpoint when the device slot has drifted', async () => {
    const { session, socket } = makeSession({
      verifyIntervalMs: 2000,
      pollIntervalMs: 2000,
    });
    const setPending = session.setTargetPower(400);
    await settle();
    await setPending;
    expect(socket.registers.get('3003')).toBe(
      '1,00:00,23:59,-400,0,6,4,0,0,100,10'
    );

    // The vendor app (or a dropped write) changed the slot underneath us.
    socket.registers.set('3003', '0,00:00,00:00,0,0,0,0,0,0,100,10');

    const events: SessionEvent[] = [];
    session.subscribe(e => events.push(e));
    const startPending = session.start();
    await vi.advanceTimersByTimeAsync(4000);
    await startPending;

    expect(socket.registers.get('3003')).toBe(
      '1,00:00,23:59,-400,0,6,5,0,0,100,10'
    );
    expect(
      events.some(
        e =>
          e.type === 'write' && e.operation === 'battery_control(charge, 400W)'
      )
    ).toBe(true);

    await session.stop();
  });

  it('does nothing when verifyIntervalMs is 0', async () => {
    const { session, socket } = makeSession({
      verifyIntervalMs: 0,
      pollIntervalMs: 2000,
    });
    const setPending = session.setTargetPower(400);
    await settle();
    await setPending;
    socket.registers.set('3003', '0,00:00,00:00,0,0,0,0,0,0,100,10');

    const startPending = session.start();
    await vi.advanceTimersByTimeAsync(2000);
    await startPending;

    expect(socket.registers.get('3003')).toBe(
      '0,00:00,00:00,0,0,0,0,0,0,100,10'
    );
    await session.stop();
  });
});

describe('AeccSession diagnostics state', () => {
  it('keeps the last parsed frame exactly as sent, and keeps it through a failed poll', async () => {
    const { session, socket } = makeSession();
    const pending = session.start();
    await vi.advanceTimersByTimeAsync(2000);
    await pending;

    const first = session.diagnosticsState.lastRawFrame;
    expect(first?.Response).toBe('EnergyParameter');
    expect(first?.Storage_list).toEqual(socket.frame.Storage_list);

    socket.hook = () => 'silent';
    await vi.advanceTimersByTimeAsync(2500);

    expect(session.diagnosticsState.lastRawFrame).toBe(first);
  });

  // HA's last_poll is the frame after the suspect-frame hold, so a frame the
  // guard holds back must not replace the one the app is still using.
  it('keeps the last accepted frame while the frame guard holds a suspect one', async () => {
    const { session, socket } = makeSession();
    const pending = session.start();
    await vi.advanceTimersByTimeAsync(2000);
    await pending;
    const accepted = session.diagnosticsState.lastRawFrame;

    socket.frame = {
      ...socket.frame,
      Storage_list: [
        {
          DevAddr: 1,
          StorageSN: 'SN1',
          BatterySoc: 0,
          AcChargingPower: 0,
          BatteryDischargingPower: 0,
          AcInActivePower: 0,
        },
      ],
    };
    await vi.advanceTimersByTimeAsync(2500);

    // Held, not yet past the guard's tolerance of 3.
    expect(session.snapshot.frameGuard.suspectStreak).toBeGreaterThan(0);
    expect(session.diagnosticsState.lastRawFrame).toBe(accepted);
  });

  it('records the initial device state once and keeps it through later writes', async () => {
    const { session, socket } = makeSession();
    socket.registers.set('3023', '15');
    socket.registers.set('3024', '90');
    socket.registers.set('3021', '0');
    socket.registers.set('3022', '0');
    socket.registers.set('3003', '1,00:00,23:59,-400,0,6,5,0,0,90,15');

    const read = session.readInitialState();
    await settle();
    await read;
    const write = session.setMinSoc(20);
    await settle();
    await write;
    const reread = session.readInitialState();
    await settle();
    await reread;

    expect(session.snapshot.minSoc).toBe(20);
    expect(session.diagnosticsState.initial).toEqual({
      minSoc: 15,
      maxSoc: 90,
      workMode: 'custom',
      targetPowerW: 400,
    });
  });

  it('records the first successful read when an earlier one got no answer', async () => {
    const { session, socket } = makeSession();
    socket.hook = () => 'silent';
    const failed = session.readInitialState();
    await settle();
    await failed;
    expect(session.diagnosticsState.initial).toBeNull();

    socket.hook = null;
    socket.registers.set('3023', '15');
    const read = session.readInitialState();
    await settle();
    await read;

    expect(session.diagnosticsState.initial?.minSoc).toBe(15);
  });

  // HA sets initial_power only from an enabled slot 1; a disabled slot, the
  // usual state in self-consumption, is no setpoint at all.
  it('records no initial power when slot 1 is disabled', async () => {
    const { session, socket } = makeSession();
    socket.registers.set('3003', '0,00:00,23:59,-400,0,6,5,0,0,90,15');

    const read = session.readInitialState();
    await settle();
    await read;

    expect(session.diagnosticsState.initial?.targetPowerW).toBeNull();
    expect(session.snapshot.commandedTargetPowerW).toBe(0);
  });

  it('exposes limits, poll interval and the cleaner anchors', async () => {
    const { session } = makeSession();
    const pending = session.start();
    await vi.advanceTimersByTimeAsync(2000);
    await pending;

    const state = session.diagnosticsState;
    expect(state.limits).toEqual({ maxChargeW: 800, maxDischargeW: 800 });
    expect(state.pollIntervalMs).toBe(2000);
    expect(state.cleanerLastAccepted).toEqual({ battery_soc: 50 });
    expect(typeof state.cleanerLastAcceptedAtMs.battery_soc).toBe('number');
  });
});

describe('AeccSession plugs (0.5.0)', () => {
  const plugEntry = {
    DevAddr: 101,
    PlugSN: 'PLUGSERIAL1',
    PlugStatus: 1,
    PlugActvePower: 35,
  };

  it('has no plug list before the first frame', () => {
    const { session } = makeSession();
    expect(session.snapshot.plugs).toBeUndefined();
  });

  it('reads the plugs of each frame, serial hashed', async () => {
    const { session, socket } = makeSession();
    socket.frame = { ...socket.frame, PlugInfoList: [plugEntry] };
    const pending = session.start();
    await vi.advanceTimersByTimeAsync(2000);
    await pending;

    const plugs = session.snapshot.plugs;
    expect(plugs).toHaveLength(1);
    expect(plugs?.[0]).toMatchObject({ devAddr: 101, on: true, powerW: 35 });
    expect(JSON.stringify(plugs)).not.toContain('PLUGSERIAL1');
  });

  it('gives an empty list for a frame without plugs', async () => {
    const { session } = makeSession();
    const pending = session.start();
    await vi.advanceTimersByTimeAsync(2000);
    await pending;
    expect(session.snapshot.plugs).toEqual([]);
  });

  it('keeps the plugs of the accepted frame while the guard holds one', async () => {
    const { session, socket } = makeSession();
    socket.frame = { ...socket.frame, PlugInfoList: [plugEntry] };
    const pending = session.start();
    await vi.advanceTimersByTimeAsync(2000);
    await pending;

    socket.frame = {
      ...socket.frame,
      Storage_list: [
        {
          DevAddr: 1,
          StorageSN: 'SN1',
          BatterySoc: 0,
          AcChargingPower: 0,
          BatteryDischargingPower: 0,
          AcInActivePower: 0,
        },
      ],
      PlugInfoList: [{ ...plugEntry, PlugActvePower: 99 }],
    };
    await vi.advanceTimersByTimeAsync(2500);

    expect(session.snapshot.frameGuard.suspectStreak).toBeGreaterThan(0);
    expect(session.snapshot.plugs?.[0]?.powerW).toBe(35);
  });
});

describe('AeccSession.readControlRegisters', () => {
  it('returns the unwrapped register map for the requested addresses', async () => {
    const { session } = makeSession();

    const pending = session.readControlRegisters([3000, 3023, 3024]);
    await settle();

    expect(await pending).toEqual({ '3000': '1', '3023': '10', '3024': '100' });
  });

  it('returns null when the device does not answer', async () => {
    const { session, socket } = makeSession();
    socket.hook = () => 'silent';

    const pending = session.readControlRegisters([3000]);
    await settle();

    expect(await pending).toBeNull();
  });

  it('throws ResponseShapeError naming the keys when the answer holds no register map', async () => {
    const { session, socket } = makeSession();
    socket.hook = () => 'bare';

    const pending = session.readControlRegisters([3000]);
    const outcome = pending.catch((err: unknown) => err);
    await settle();

    const err = await outcome;
    expect(err).toBeInstanceOf(ResponseShapeError);
    expect((err as ResponseShapeError).keys).toEqual([
      'Response',
      'SerialNumber',
      'Target',
    ]);
  });
});

describe('an odd answer of the battery (0.6.9)', () => {
  const UNIT = { DevAddr: 1, StorageSN: 'S1', BatterySoc: 50 };
  const GOOD = {
    Storage_list: [UNIT],
    SSumInfoList: { TotalGridOutputPower: 100, AverageBatteryAverageSOC: 50 },
  };
  const ODD = ['text', 7, true, { a: 1 }, [null], [1]];

  it('counts as one failed poll, and the reading goes on', async () => {
    for (const odd of ODD) {
      const { session, socket } = makeSession();
      const log: string[] = [];
      session.subscribe(e => log.push(e.type));
      socket.frame = GOOD;
      const started = session.start();
      await vi.advanceTimersByTimeAsync(3_000);
      await started;
      expect(session.snapshot.consecutiveFailedPolls).toBe(0);
      const polls = (): number =>
        socket.requests.filter(r => r.Get === 'EnergyParameter').length;

      socket.frame = { ...GOOD, Storage_list: odd };
      const before = polls();
      while (polls() === before) await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(300);
      const name = JSON.stringify(odd);
      expect(session.snapshot.consecutiveFailedPolls, name).toBe(1);
      expect(session.snapshot.available, name).toBe(true);
      expect(session.snapshot.telemetry?.socPct, name).toBe(50);

      socket.frame = GOOD;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(polls(), name).toBeGreaterThan(before + 1);
      expect(session.snapshot.consecutiveFailedPolls, name).toBe(0);
      expect(log).not.toContain('unavailable');
    }
  });

  it('an error anywhere in a reading does the same, and says so when it lasts', async () => {
    const error = vi.fn();
    const { session, socket } = makeSession({ logger: { log() {}, error } });
    socket.frame = GOOD;
    const types: string[] = [];
    session.subscribe(e => types.push(e.type));
    // What `session.ts` cannot foresee.
    const broken = vi
      .spyOn(session as unknown as { applyFrame(): void }, 'applyFrame')
      .mockImplementation(() => {
        throw new TypeError('x is not iterable');
      });
    const started = session.start();
    await vi.advanceTimersByTimeAsync(15_000);
    await started;
    expect(session.snapshot.consecutiveFailedPolls).toBeGreaterThan(4);
    expect(types.filter(t => t === 'unavailable')).toHaveLength(1);
    expect(types).not.toContain('available');
    expect(error).toHaveBeenCalledWith(
      'A reading of the battery failed:',
      'x is not iterable'
    );
    broken.mockRestore();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(session.snapshot).toMatchObject({
      available: true,
      consecutiveFailedPolls: 0,
    });
    expect(types.filter(t => t === 'available')).toHaveLength(1);
  });

  it('an error in what follows on a good reading is no failed poll', async () => {
    const { session, socket } = makeSession();
    socket.frame = GOOD;
    vi.spyOn(
      session as unknown as { maybeCheckDrift(): Promise<void> },
      'maybeCheckDrift'
    ).mockRejectedValue(new Error('x'));
    const started = session.start();
    await vi.advanceTimersByTimeAsync(10_000);
    await started;
    expect(session.snapshot.consecutiveFailedPolls).toBe(0);
    expect(session.snapshot.available).toBe(true);
    expect(
      socket.requests.filter(r => r.Get === 'EnergyParameter').length
    ).toBeGreaterThan(2);
  });

  it('a power with decimals is kept and written in whole watts', async () => {
    const { session, socket } = makeSession();
    const pending = session.setTargetPower(-123.5);
    await settle();
    await pending;
    expect(session.snapshot.commandedTargetPowerW).toBe(-124);
    expect(socket.registers.get('3003')).toContain(',124,');
  });
});

describe('the look on self-consumption (0.7.1)', () => {
  // The plan goes by the reading of that moment: an extra question that moves
  // the next one would now and then give another power than before.
  it.each([200, 1500, 9000])(
    'moves no reading of the battery (an answer in %i ms)',
    async nameMs => {
      const moments = async (verifyIntervalMs: number) => {
        const { session, socket } = makeSession({
          brand: 'sunpura',
          pollIntervalMs: 5000,
          verifyIntervalMs,
          readTimeoutMs: 10_000,
        });
        const names = (): number =>
          socket.requests.filter(r => r.Get === 'EnergycontrolparametersList')
            .length;
        socket.responseDelayMs = 200;
        socket.named = {
          EnergyManagement: '1',
          PowerControlPeriod1: '0,0:0,0:0,0,0,0,100,10',
          AIEnabled: '0',
          MeterEnabled: '1',
          ScheduledModeEnabled: '0',
        };
        socket.hook = req => {
          const named = req.Get === 'EnergycontrolparametersList';
          socket.responseDelayMs = named && names() > 2 ? nameMs : 200;
          return req.Get === 'Energycontrolparameters' ? 'silent' : undefined;
        };
        const from = Date.now();
        void session.start();
        await vi.advanceTimersByTimeAsync(30_000);
        void session.readControlList(['AIEnabled']);
        await vi.advanceTimersByTimeAsync(1000);
        void session.setWorkMode('self_consumption_local');
        await vi.advanceTimersByTimeAsync(10_000);
        const n = names();
        await vi.advanceTimersByTimeAsync(35 * 60_000);
        await session.stop();
        return {
          polls: socket.pollsAt.map(t => t - from),
          looks: names() - n,
        };
      };
      const without = await moments(0);
      const withLooks = await moments(60_000);
      expect([without.looks, withLooks.looks]).toEqual([0, 3]);
      if (nameMs < 5000) expect(withLooks.polls).toEqual(without.polls);
      // No answer within 5 s: the look ends, and the reading comes at once.
      else {
        const polls = withLooks.polls.filter(t => t > 60_000);
        const steps = polls.slice(1).map((t, i) => t - polls[i]!);
        expect(Math.max(...steps)).toBeLessThanOrEqual(5201);
      }
    }
  );
});
