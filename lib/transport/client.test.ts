import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AeccClient,
  earlierRead,
  isStrayReply,
  OutageLog,
  replySerial,
  requestSignature,
  type IssuedRequest,
  type SerialRule,
} from './client';
import { buildGet, buildSet } from '../protocol/frames';
import type { SocketFactory, SocketLike } from './connection';

// Auto-connects and auto-closes via real fake-timer setTimeout(0) calls
// rather than queueMicrotask, so vi.advanceTimersByTimeAsync can drive them.
class FakeSocket extends EventEmitter implements SocketLike {
  destroyed = false;
  writes: Buffer[] = [];

  write(data: string | Buffer, callback?: (err?: Error) => void): boolean {
    this.writes.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
    callback?.();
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
    this.emit('connect');
  }

  reply(body: unknown): void {
    this.emit('data', Buffer.from(JSON.stringify(body)));
  }

  replySplit(body: unknown, parts: number): void {
    const json = JSON.stringify(body);
    const size = Math.ceil(json.length / parts);
    for (let i = 0; i < json.length; i += size) {
      this.emit('data', Buffer.from(json.slice(i, i + size)));
    }
  }

  lastRequest(): Record<string, unknown> {
    const raw = this.writes[this.writes.length - 1];
    if (!raw) throw new Error('no request written');
    return JSON.parse(raw.toString('utf-8').trimEnd()) as Record<
      string,
      unknown
    >;
  }
}

function autoConnectFactory(sockets: FakeSocket[]): SocketFactory {
  let i = 0;
  return () => {
    const socket = sockets[i];
    i += 1;
    if (!socket) throw new Error('factory ran out of fake sockets');
    setTimeout(() => socket.connect(), 0);
    return socket;
  };
}

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('AeccClient basic requests', () => {
  it('sends EnergyParameter and resolves the parsed response', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
    });

    const pending = client.getEnergyParameters();
    await flush();
    expect(socket.writes.length).toBe(1);
    expect(socket.lastRequest()).toMatchObject({
      Get: 'EnergyParameter',
      SerialNumber: 1,
      CommandSource: 'Homey',
    });
    socket.reply({ Response: 'EnergyParameter', SerialNumber: 1 });

    const result = await pending;
    expect(result).toEqual({ Response: 'EnergyParameter', SerialNumber: 1 });
  });

  it('increments SerialNumber across requests', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
    });

    const p1 = client.getEnergyParameters();
    await flush();
    socket.reply({ SerialNumber: 1 });
    await p1;

    const p2 = client.getEnergyParameters();
    await flush();
    expect(socket.lastRequest().SerialNumber).toBe(2);
    socket.reply({ SerialNumber: 2 });
    await p2;
  });

  it('reassembles a response split across multiple data events', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
    });

    const pending = client.getEnergyParameters();
    await flush();
    socket.replySplit({ Storage_list: [], SSumInfoList: { a: 1 } }, 3);

    const result = await pending;
    expect(result).toEqual({ Storage_list: [], SSumInfoList: { a: 1 } });
  });

  it('serialises requests one at a time (one in-flight)', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
    });

    const p1 = client.getEnergyParameters();
    const p2 = client.getEnergyParameters();
    await flush();
    // The second request must not have been written yet.
    expect(socket.writes.length).toBe(1);

    socket.reply({ SerialNumber: 1 });
    await p1;
    await flush();
    expect(socket.writes.length).toBe(2);
    socket.reply({ SerialNumber: 2 });
    await p2;
  });

  it('getControlParameters sends RegControlAddr', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
    });

    const pending = client.getControlParameters([3000, 3039]);
    await flush();
    expect(socket.lastRequest()).toMatchObject({
      Get: 'Energycontrolparameters',
      RegControlAddr: [3000, 3039],
    });
    socket.reply({ ControlInfo: { '3000': '1', '3039': '2400' } });
    expect(await pending).toEqual({
      ControlInfo: { '3000': '1', '3039': '2400' },
    });
  });

  it('setControlParameters sends SetControlInfo', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
    });

    const pending = client.setControlParameters({ '3023': '15' });
    await flush();
    expect(socket.lastRequest()).toMatchObject({
      Set: 'Energycontrolparameters',
      SetControlInfo: { '3023': '15' },
    });
    socket.reply({ ControlState: 'success' });
    expect(await pending).toEqual({ ControlState: 'success' });
  });

  it('resolves null when the response is not a JSON object', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
    });

    const pending = client.getEnergyParameters();
    await flush();
    socket.reply([1, 2, 3]);

    expect(await pending).toBeNull();
    expect(client.consecutiveFailures).toBe(0);
  });

  it('logs the JSON type and size of a malformed body, never the body', async () => {
    const socket = new FakeSocket();
    const errors: string[] = [];
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
      logger: {
        log: () => {},
        error: (...args) => errors.push(args.join(' ')),
      },
    });

    const pending = client.getEnergyParameters();
    await flush();
    socket.reply([1, 2, 3]);
    await pending;

    expect(errors).toEqual([
      'GET EnergyParameter protocol error: response was a JSON array, not an object (7 bytes)',
    ]);
  });

  it('thins out repeated protocol errors like any other outage', async () => {
    const socket = new FakeSocket();
    const errors: string[] = [];
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
      logger: {
        log: () => {},
        error: (...args) => errors.push(args.join(' ')),
      },
    });

    for (let i = 0; i < 5; i += 1) {
      const pending = client.getEnergyParameters();
      await flush();
      socket.reply([i]);
      expect(await pending).toBeNull();
    }

    // Failures 1, 2 and 4 of 5.
    expect(errors).toHaveLength(3);
  });

  // The safe register list already keeps WiFi credentials out of a
  // DeviceManagement response, but the body must stay out of the log
  // regardless so widening that list can never leak them.
  it('never logs a DeviceManagement body', async () => {
    const socket = new FakeSocket();
    const errors: string[] = [];
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
      logger: {
        log: () => {},
        error: (...args) => errors.push(args.join(' ')),
      },
    });

    const pending = client.getDeviceIdentity();
    await flush();
    socket.reply(['SomeHomeWifi', 'hunter2']);
    await pending;

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('DeviceManagement protocol error');
    expect(errors[0]).not.toContain('SomeHomeWifi');
    expect(errors[0]).not.toContain('hunter2');
  });
});

describe('AeccClient.getDeviceIdentity', () => {
  it('requests only the safe register list', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
    });

    const pending = client.getDeviceIdentity();
    await flush();
    const req = socket.lastRequest();
    expect(req.Get).toBe('DeviceManagement');
    expect(req.RegDeviceManagementAddr).toEqual([2, 8, 9, 20, 21, 76]);

    socket.reply({
      ControlInfo: { '8': ' SN1 ', '20': 'MODEL', '21': '1.2.3', '76': '-40' },
    });
    expect(await pending).toEqual({
      serial: 'SN1',
      model: 'MODEL',
      firmware: '1.2.3',
      rssi: -40,
    });
  });

  it('parses identity from the DeviceManagementInfo container', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
    });

    const pending = client.getDeviceIdentity();
    await flush();
    socket.reply({
      DeviceManagementInfo: { '8': 'SN2', '20': '', '21': '', '76': '' },
    });
    expect(await pending).toEqual({
      serial: 'SN2',
      model: undefined,
      firmware: undefined,
      rssi: undefined,
    });
  });

  it('returns null when the container is missing', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
    });

    const pending = client.getDeviceIdentity();
    await flush();
    socket.reply({ Response: 'DeviceManagement' });
    expect(await pending).toBeNull();
  });

  it('never includes registers 56 or 57 in the request', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
    });

    const pending = client.getDeviceIdentity();
    await flush();
    const req = socket.lastRequest().RegDeviceManagementAddr as number[];
    expect(req).not.toContain(56);
    expect(req).not.toContain(57);
    socket.reply({ ControlInfo: {} });
    await pending;
  });
});

describe('AeccClient read timeout handling', () => {
  it('resolves null on a read timeout without touching the backoff', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      readTimeoutMs: 100,
      socketFactory: autoConnectFactory([socket]),
    });

    const pending = client.getEnergyParameters();
    await flush();
    await vi.advanceTimersByTimeAsync(100);

    expect(await pending).toBeNull();
    expect(client.consecutiveFailures).toBe(0);
  });

  it('recycles the socket after 3 consecutive read timeouts', async () => {
    const s1 = new FakeSocket();
    const s2 = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      readTimeoutMs: 100,
      socketFactory: autoConnectFactory([s1, s2]),
    });

    for (let i = 0; i < 3; i += 1) {
      const pending = client.getEnergyParameters();
      await flush();
      expect(s1.writes.length).toBe(i + 1);
      await vi.advanceTimersByTimeAsync(100);
      expect(await pending).toBeNull();
    }

    // The recycled socket forces a fresh dial on the next request.
    const pending = client.getEnergyParameters();
    await flush();
    expect(s2.writes.length).toBe(1);
    s2.reply({ ok: true });
    expect(await pending).toEqual({ ok: true });
  });

  it('resets the read timeout streak after a successful read', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      readTimeoutMs: 100,
      socketFactory: autoConnectFactory([socket, socket]),
    });

    const p1 = client.getEnergyParameters();
    await flush();
    await vi.advanceTimersByTimeAsync(100);
    expect(await p1).toBeNull();

    const p2 = client.getEnergyParameters();
    await flush();
    socket.reply({ ok: true });
    expect(await p2).toEqual({ ok: true });

    // Two more timeouts (not 3) must not recycle the socket, proving the
    // streak reset after the successful read above.
    for (let i = 0; i < 2; i += 1) {
      const pending = client.getEnergyParameters();
      await flush();
      await vi.advanceTimersByTimeAsync(100);
      expect(await pending).toBeNull();
    }
    expect(socket.destroyed).toBe(false);
  });
});

describe('OutageLog', () => {
  it('logs failures 1, 2, 4 and 8 of an outage and nothing in between', () => {
    const log = new OutageLog();
    const logged: number[] = [];
    for (let n = 1; n <= 10; n += 1) {
      if (log.noteFailure()) logged.push(n);
    }
    expect(logged).toEqual([1, 2, 4, 8]);
  });

  it('reports the outage length on success and starts counting afresh', () => {
    const log = new OutageLog();
    log.noteFailure();
    log.noteFailure();
    log.noteFailure();
    expect(log.noteSuccess()).toBe(3);
    expect(log.noteSuccess()).toBe(0);
    expect(log.noteFailure()).toBe(true);
  });
});

describe('AeccClient outage logging', () => {
  it('thins out repeated read timeouts and logs the recovery once', async () => {
    const s1 = new FakeSocket();
    const s2 = new FakeSocket();
    const errors: string[] = [];
    const logs: string[] = [];
    const client = new AeccClient({
      host: 'h',
      port: 1,
      readTimeoutMs: 100,
      socketFactory: autoConnectFactory([s1, s2]),
      logger: {
        log: (...args) => logs.push(args.join(' ')),
        error: (...args) => errors.push(args.join(' ')),
      },
    });

    for (let i = 0; i < 5; i += 1) {
      const pending = client.getEnergyParameters();
      await flush();
      await vi.advanceTimersByTimeAsync(100);
      expect(await pending).toBeNull();
    }
    // Failures 1, 2 and 4 of 5.
    expect(errors).toHaveLength(3);

    const pending = client.getEnergyParameters();
    await flush();
    s2.reply({ ok: true });
    expect(await pending).toEqual({ ok: true });
    expect(logs).toEqual([
      'GET EnergyParameter: device answering again after 5 failed request(s)',
    ]);
  });

  it('thins out connection errors and their reconnect lines together', async () => {
    // Every dial after the first fails, so each failed request logs a
    // connection error and a failed reconnect when it is a logged failure.
    const first = new FakeSocket();
    let dials = 0;
    const factory: SocketFactory = () => {
      dials += 1;
      if (dials === 1) {
        setTimeout(() => first.connect(), 0);
        return first;
      }
      throw new Error('EHOSTUNREACH');
    };
    const errors: string[] = [];
    const client = new AeccClient({
      host: 'h',
      port: 1,
      backoffBaseMs: 10,
      backoffMaxMs: 10,
      socketFactory: factory,
      logger: {
        log: () => {},
        error: (...args) => errors.push(args.join(' ')),
      },
    });

    const opening = client.getEnergyParameters();
    await flush();
    first.emit('error', new Error('ECONNRESET'));
    await vi.runAllTimersAsync();
    expect(await opening).toBeNull();

    for (let i = 0; i < 4; i += 1) {
      const pending = client.getEnergyParameters();
      await vi.runAllTimersAsync();
      expect(await pending).toBeNull();
    }

    // Five failures, of which 1, 2 and 4 are logged, each as a pair.
    const connection = errors.filter(e => e.includes('connection error'));
    const reconnect = errors.filter(e => e.includes('reconnect failed'));
    expect(connection).toHaveLength(3);
    expect(reconnect).toHaveLength(3);
  });

  it('logs nothing on success when there was no outage', async () => {
    const socket = new FakeSocket();
    const logs: string[] = [];
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
      logger: { log: (...args) => logs.push(args.join(' ')), error: () => {} },
    });

    const pending = client.getEnergyParameters();
    await flush();
    socket.reply({ ok: true });
    await pending;

    expect(logs).toEqual([]);
  });
});

describe('AeccClient connection error handling', () => {
  it('notes a backoff failure and reconnects after the cooldown', async () => {
    const s1 = new FakeSocket();
    const s2 = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      backoffBaseMs: 50,
      socketFactory: autoConnectFactory([s1, s2]),
    });

    const pending = client.getEnergyParameters();
    await flush();
    s1.emit('error', new Error('ECONNRESET'));
    await vi.runAllTimersAsync();

    expect(await pending).toBeNull();
    expect(client.consecutiveFailures).toBe(1);

    // Reconnect already happened as part of the failed call; the next
    // request reuses that fresh socket without dialing a third time.
    const p2 = client.getEnergyParameters();
    await flush();
    expect(s2.writes.length).toBe(1);
    s2.reply({ ok: true });
    expect(await p2).toEqual({ ok: true });
    expect(client.consecutiveFailures).toBe(0);
  });

  it('escalates the cooldown across repeated connection errors', async () => {
    const sockets = [new FakeSocket(), new FakeSocket(), new FakeSocket()];
    const client = new AeccClient({
      host: 'h',
      port: 1,
      backoffBaseMs: 10,
      socketFactory: autoConnectFactory(sockets),
    });

    for (let i = 0; i < 2; i += 1) {
      const socket = sockets[i];
      if (!socket) throw new Error('setup');
      const pending = client.getEnergyParameters();
      await flush();
      expect(socket.writes.length).toBe(1);
      socket.emit('error', new Error('reset'));
      await vi.runAllTimersAsync();
      expect(await pending).toBeNull();
    }
    expect(client.consecutiveFailures).toBe(2);
  });
});

describe('AeccClient.connect / disconnect', () => {
  it('connect() notes a backoff success', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
    });
    const pending = client.connect();
    await flush();
    await pending;
    expect(client.consecutiveFailures).toBe(0);
  });

  it('connect() propagates a dial failure', async () => {
    const factory: SocketFactory = () => {
      const socket = new FakeSocket();
      setTimeout(() => socket.emit('error', new Error('refused')), 0);
      return socket;
    };
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: factory,
    });
    const pending = client.connect();
    const assertion = expect(pending).rejects.toThrow('refused');
    await flush();
    await assertion;
  });

  it('disconnect() closes the underlying socket', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      socketFactory: autoConnectFactory([socket]),
    });
    const connectPending = client.connect();
    await flush();
    await connectPending;

    const closePromise = client.disconnect();
    await flush();
    await closePromise;
    expect(socket.destroyed).toBe(true);
  });
});

describe('0.5.2: a late answer to the schedule read during a poll', () => {
  const LATE = {
    Response: 'EnergycontrolparametersList',
    SerialNumber: 1,
    ControlInfoField: { EnergyManagement: '1' },
  };

  it('a poll sets it aside and takes its own answer, within its time-out', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      readTimeoutMs: 100,
      socketFactory: autoConnectFactory([socket]),
    });
    const pending = client.getEnergyParameters();
    await flush();
    socket.reply(LATE);
    await vi.advanceTimersByTimeAsync(40);
    socket.reply({ Response: 'EnergyParameter', SSumInfoList: { a: 1 } });
    expect(await pending).toEqual({
      Response: 'EnergyParameter',
      SSumInfoList: { a: 1 },
    });
  });

  it('a poll that only gets the late answer times out as before', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      readTimeoutMs: 100,
      socketFactory: autoConnectFactory([socket]),
    });
    const pending = client.getEnergyParameters();
    await flush();
    socket.reply(LATE);
    await vi.advanceTimersByTimeAsync(150);
    expect(await pending).toBeNull();
  });

  // 0.5.3: the write half changed on purpose. Until 0.5.2 a write
  // took this reply as its confirmation; now it sets it aside and, with no
  // answer of its own, times out (null) like a write that got no answer.
  it('a read takes a reply as it did; a write sets a late schedule reply aside (0.5.3)', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      readTimeoutMs: 100,
      socketFactory: autoConnectFactory([socket]),
    });
    const list = client.getControlParametersList(['EnergyManagement']);
    await flush();
    socket.reply(LATE);
    expect(await list).toEqual(LATE);

    const write = client.setControlParameters({ '3000': '1' });
    await flush();
    socket.reply(LATE);
    await vi.advanceTimersByTimeAsync(100);
    expect(await write).toBeNull();
  });

  // A battery that was slow on the read answers the poll queued behind it
  // right after: both answers can come in as one chunk.
  const POLL = { Response: 'EnergyParameter', SSumInfoList: { a: 1 } };

  it('the late answer and the poll answer in one chunk: the poll gets its own', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      readTimeoutMs: 100,
      socketFactory: autoConnectFactory([socket]),
    });
    const pending = client.getEnergyParameters();
    await flush();
    socket.emit(
      'data',
      Buffer.from(JSON.stringify(LATE) + '\n' + JSON.stringify(POLL))
    );
    await vi.advanceTimersByTimeAsync(150);
    expect(await pending).toEqual(POLL);
  });

  it('cut anywhere into chunks, also with a brace inside a text value', async () => {
    const late = {
      ...LATE,
      ControlInfoField: { Note: 'a } and a { and a \\" quote' },
    };
    const text = JSON.stringify(late) + JSON.stringify(POLL);
    for (const cut of [5, JSON.stringify(late).length - 3, text.length - 4]) {
      const socket = new FakeSocket();
      const client = new AeccClient({
        host: 'h',
        port: 1,
        readTimeoutMs: 100,
        socketFactory: autoConnectFactory([socket]),
      });
      const pending = client.getEnergyParameters();
      await flush();
      socket.emit('data', Buffer.from(text.slice(0, cut)));
      await vi.advanceTimersByTimeAsync(10);
      socket.emit('data', Buffer.from(text.slice(cut)));
      await vi.advanceTimersByTimeAsync(150);
      expect(await pending).toEqual(POLL);
    }
  });

  it('two poll answers in one chunk, or garbage after the late answer: as before (time-out)', async () => {
    for (const text of [
      JSON.stringify(POLL) + JSON.stringify(POLL),
      JSON.stringify(LATE) + '{"Response":',
      JSON.stringify(LATE) + 'not json',
    ]) {
      const socket = new FakeSocket();
      const client = new AeccClient({
        host: 'h',
        port: 1,
        readTimeoutMs: 100,
        socketFactory: autoConnectFactory([socket]),
      });
      const pending = client.getEnergyParameters();
      await flush();
      socket.emit('data', Buffer.from(text));
      await vi.advanceTimersByTimeAsync(150);
      expect(await pending).toBeNull();
    }
  });

  // 0.6.7: changed on purpose. Until 0.6.6 a write never took two answers
  // apart ("a write never splits"), so a confirmation glued to a late answer
  // was not recognised: the write timed out and went out up to three times,
  // each time carried out by the battery.
  const ACK = {
    Response: 'Energycontrolparameters',
    SerialNumber: 1,
    ControlState: 'success',
  };

  async function writeGets(
    ...chunks: Array<string | Buffer>
  ): Promise<{ answer: unknown; strays: number }> {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      readTimeoutMs: 100,
      socketFactory: autoConnectFactory([socket]),
    });
    const write = client.setControlParameters({ '3000': '1' });
    await flush();
    for (const chunk of chunks) {
      socket.emit('data', Buffer.from(chunk as string));
      await vi.advanceTimersByTimeAsync(10);
    }
    await vi.advanceTimersByTimeAsync(150);
    return {
      answer: await write,
      strays: client.serialEchoStatus.strays,
    };
  }

  it('0.6.7: the confirmation of a write behind a late answer in one chunk is recognised', async () => {
    const late = JSON.stringify(LATE);
    const ack = JSON.stringify(ACK);
    for (const between of ['', '\n', ' \r\n']) {
      expect(await writeGets(late + between + ack)).toEqual({
        answer: ACK,
        strays: 1,
      });
    }
    // A late poll answer in between is set aside too.
    const poll = JSON.stringify({ ...POLL, SerialNumber: 7 });
    expect((await writeGets(late + poll + ack)).answer).toEqual(ACK);
  });

  it('0.6.7: also cut anywhere, through a character of two bytes too', async () => {
    const late = JSON.stringify({
      ...LATE,
      ControlInfoField: { Note: 'é } "{' },
    });
    const all = Buffer.from(late + JSON.stringify(ACK));
    for (let cut = 1; cut < all.length; cut += 1) {
      const got = await writeGets(all.subarray(0, cut), all.subarray(cut));
      expect(got.answer, `cut at ${cut}`).toEqual(ACK);
    }
  });

  it('0.6.7: a confirmation that comes twice in one chunk confirms once', async () => {
    const ack = JSON.stringify(ACK);
    expect(await writeGets(ack + ack)).toEqual({ answer: ACK, strays: 0 });
  });

  it('0.6.7: a late answer alone, or with something that is no answer behind it, confirms nothing', async () => {
    const late = JSON.stringify(LATE);
    for (const text of [late, late + '{"Response":', late + 'x', 'x' + late]) {
      expect((await writeGets(text)).answer).toBeNull();
    }
  });
});

describe('0.5.3: isStrayReply', () => {
  const SET = buildSet('Energycontrolparameters', 5, {
    SetControlInfo: { '3023': '42' },
  });
  const OTHER = requestSignature(buildGet('EnergyParameter', 4));
  const SAME = requestSignature({ ...SET, SerialNumber: 3 });
  const OTHER_SET = requestSignature(
    buildSet('Energycontrolparameters', 4, { SetControlInfo: { '3023': '41' } })
  );

  function rule(armed: boolean): SerialRule {
    return {
      armed,
      issued: new Map([
        [3, { signature: SAME, set: true }],
        [4, { signature: OTHER, set: false }],
      ]),
    };
  }

  it.each<object>([
    { ControlState: 'success' },
    {
      Response: 'Energycontrolparameters',
      SerialNumber: 5,
      Target: 'Homey',
      ControlState: 'success',
    },
    // The maker's own Set has this name, so it is never on the list.
    {
      Response: 'EnergycontrolparametersList',
      SerialNumber: 5,
      ControlState: 'success',
    },
    {
      Response: 'Energycontrolparameters',
      SerialNumber: '5',
      ControlInfo: { '3023': '42' },
    },
    {},
  ])('a write ack on time is never a stray, armed or not: %j', ack => {
    expect(isStrayReply(SET, ack)).toBe(false);
    expect(isStrayReply(SET, ack, rule(false))).toBe(false);
    expect(isStrayReply(SET, ack, rule(true))).toBe(false);
  });

  it.each<object>([
    { ControlInfoField: {} },
    { Storage_list: [] },
    { SSumInfoList: {} },
    { DeviceManagementInfo: {} },
    { Response: 'EnergyParameter' },
    { Response: 'DeviceManagement', ControlInfo: {} },
  ])('a write sets aside a reply only a read gives: %j', reply => {
    expect(isStrayReply(SET, reply)).toBe(true);
  });

  // 0.6.7: the read by name (EnergycontrolparametersList) is no longer in
  // this list: it has a rule of its own, below.
  it('reads take any reply as before, apart from the 0.5.2 poll rule and the read by name', () => {
    const late = {
      Response: 'EnergycontrolparametersList',
      SerialNumber: 4,
      ControlInfoField: {},
    };
    const poll = { SerialNumber: 4, SSumInfoList: {} };
    expect(isStrayReply(buildGet('EnergyParameter', 6), late, rule(true))).toBe(
      true
    );
    expect(isStrayReply(buildGet('EnergyParameter', 6), poll, rule(true))).toBe(
      false
    );
    for (const command of ['Energycontrolparameters', 'DeviceManagement']) {
      const read = buildGet(command, 6);
      expect(isStrayReply(read, late, rule(true))).toBe(false);
      expect(isStrayReply(read, poll, rule(true))).toBe(false);
    }
  });

  it('0.6.7: the read by name sets aside the answer to another request, once armed', () => {
    const read = buildGet('EnergycontrolparametersList', 6, {
      RegControlField: ['AIEnabled'],
    });
    const answer = (serial: unknown): object => ({
      Response: 'EnergycontrolparametersList',
      SerialNumber: serial,
      ControlInfoField: { AIEnabled: '0' },
    });
    const armed = rule(true);
    expect(isStrayReply(read, answer(4), armed)).toBe(true);
    expect(isStrayReply(read, answer('3'), armed)).toBe(true);
    // The same question asked earlier: its answer is from before a command.
    const earlier: SerialRule = {
      armed: true,
      issued: new Map([[5, { signature: requestSignature(read), set: false }]]),
    };
    expect(isStrayReply(read, answer(5), earlier)).toBe(true);
    // Its own, a number this client never gave out, or none: taken.
    for (const serial of [6, 65540, undefined, 'x']) {
      expect(isStrayReply(read, answer(serial), armed)).toBe(false);
    }
    // Not armed, or switched off: any reply, as before.
    expect(isStrayReply(read, answer(4), rule(false))).toBe(false);
    expect(isStrayReply(read, answer(4))).toBe(false);
    expect(isStrayReply(read, answer(4), { ...rule(false), inFlight: 4 })).toBe(
      false
    );
  });

  it('the serial rule: only once armed, only for a recent request that asked something else', () => {
    const ack = (serial: unknown): object => ({
      Response: 'Energycontrolparameters',
      SerialNumber: serial,
      ControlState: 'success',
    });
    expect(isStrayReply(SET, ack(4), rule(true))).toBe(true);
    expect(isStrayReply(SET, ack('4'), rule(true))).toBe(true);
    // Not armed, or switched off in code: as 0.5.2.
    expect(isStrayReply(SET, ack(4), rule(false))).toBe(false);
    expect(isStrayReply(SET, ack(4))).toBe(false);
    // An earlier attempt of the same write still confirms it.
    expect(isStrayReply(SET, ack(3), rule(true))).toBe(false);
    // Its own serial; one outside the window (a wrapped counter); none.
    expect(isStrayReply(SET, ack(5), rule(true))).toBe(false);
    expect(isStrayReply(SET, ack(65540), rule(true))).toBe(false);
    expect(isStrayReply(SET, ack(undefined), rule(true))).toBe(false);
    expect(isStrayReply(SET, ack('x4'), rule(true))).toBe(false);
  });

  it('review: an earlier identical write confirms only when no different write went out since', () => {
    const ack = (serial: number): object => ({
      Response: 'Energycontrolparameters',
      SerialNumber: serial,
      ControlState: 'success',
    });
    // [serial, signature, is a write]; SET itself has serial 5.
    const after = (entries: Array<[number, string, boolean]>): SerialRule => ({
      armed: true,
      issued: new Map<number, IssuedRequest>(
        entries.map(([serial, signature, set]) => [serial, { signature, set }])
      ),
    });
    // Hand-back, other write, hand-back again: the late copy of the first
    // ack may not confirm the third (the battery does the second).
    expect(
      isStrayReply(
        SET,
        ack(2),
        after([
          [2, SAME, true],
          [3, OTHER_SET, true],
        ])
      )
    ).toBe(true);
    expect(
      isStrayReply(
        SET,
        ack(2),
        after([
          [2, SAME, true],
          [3, OTHER, false],
          [4, OTHER_SET, true],
        ])
      )
    ).toBe(true);
    // Only reads, or the same write again, in between: still confirms.
    expect(
      isStrayReply(
        SET,
        ack(2),
        after([
          [2, SAME, true],
          [3, OTHER, false],
          [4, OTHER, false],
        ])
      )
    ).toBe(false);
    expect(
      isStrayReply(
        SET,
        ack(2),
        after([
          [2, SAME, true],
          [3, SAME, true],
        ])
      )
    ).toBe(false);
    // A different write before the earlier attempt does not count.
    expect(
      isStrayReply(
        SET,
        ack(2),
        after([
          [1, OTHER_SET, true],
          [2, SAME, true],
          [4, OTHER, false],
        ])
      )
    ).toBe(false);
  });

  it('review: while not armed, only the ack in flight is judged by the serial rule', () => {
    const ack = (serial: number): object => ({
      Response: 'Energycontrolparameters',
      SerialNumber: serial,
      ControlState: 'success',
    });
    const inFlight = (serial: number): SerialRule => ({
      ...rule(false),
      inFlight: serial,
    });
    // The ack in flight of a request that asked something else.
    expect(isStrayReply(SET, ack(4), inFlight(4))).toBe(true);
    // Any other serial while not armed is taken, as before.
    expect(isStrayReply(SET, ack(3), inFlight(4))).toBe(false);
    // The ack in flight of an earlier attempt of the same write confirms it.
    expect(isStrayReply(SET, ack(3), inFlight(3))).toBe(false);
    // A read is never judged by it.
    expect(
      isStrayReply(buildGet('Energycontrolparameters', 6), ack(4), inFlight(4))
    ).toBe(false);
  });

  it('reads a reply serial from a number or a numeric text only', () => {
    expect(replySerial({ SerialNumber: 7 })).toBe(7);
    expect(replySerial({ SerialNumber: ' 7 ' })).toBe(7);
    for (const raw of [-1, 1.5, '7a', '', null, true, undefined]) {
      expect(replySerial({ SerialNumber: raw })).toBeUndefined();
    }
    expect(replySerial({})).toBeUndefined();
  });

  it('two attempts of one write share a signature, other requests do not', () => {
    expect(SAME).toBe(requestSignature(SET));
    expect(OTHER).not.toBe(requestSignature(SET));
    expect(requestSignature(SET)).not.toContain('SerialNumber');
  });
});

describe('0.6.7: a read by name does not take the answer to an earlier one', () => {
  const CHECK = ['EnergyManagement', 'PowerControlPeriod1', 'AIEnabled'];
  const WATCH = [
    'EnergyManagement',
    'PowerControlPeriod1',
    'PowerControlPeriod2',
    'PeriodValidTimestamp',
  ];
  const answerTo = (names: readonly string[], extra: object = {}): object => ({
    Response: 'EnergycontrolparametersList',
    ControlInfoField: Object.fromEntries(names.map(name => [name, '1'])),
    ...extra,
  });
  const ask = (names: readonly string[], serial = 9) =>
    buildGet('EnergycontrolparametersList', serial, {
      RegControlField: [...names],
    });
  const earlier = (
    names: readonly string[],
    overdue = true
  ): ReadonlyMap<number, IssuedRequest> =>
    new Map([[3, { signature: 'x', set: false, names, overdue }]]);

  it('tells them apart by the names in the answer', () => {
    // The check timed out; its answer lands in the schedule read, and back.
    expect(earlierRead(ask(WATCH), answerTo(CHECK), earlier(CHECK))).toBe(3);
    expect(earlierRead(ask(CHECK), answerTo(WATCH), earlier(WATCH))).toBe(3);
    // Firmware that leaves out a name it does not know.
    const less = answerTo(CHECK.slice(0, 2));
    expect(earlierRead(ask(WATCH), less, earlier(CHECK))).toBe(3);
    // The same without a time-out: an answer that came twice is seen by a
    // name that was not asked. A battery that knows few names keeps its read.
    const twice = earlier(CHECK, false);
    expect(earlierRead(ask(WATCH), answerTo(CHECK), twice)).toBe(3);
    expect(earlierRead(ask(WATCH), less, twice)).toBeUndefined();
  });

  it('its own answer, or one that nothing tells apart, is taken', () => {
    for (const [asked, reply] of [
      [WATCH, answerTo(WATCH)],
      [CHECK, answerTo(CHECK)],
      // A battery that always gives more than was asked.
      [CHECK, answerTo([...CHECK, 'Other'])],
      [WATCH, { Response: 'EnergycontrolparametersList' }],
      [WATCH, { ControlInfoField: {} }],
      [WATCH, { ControlInfoField: null }],
    ] as const) {
      expect(earlierRead(ask(asked), reply, earlier(CHECK))).toBeUndefined();
    }
    // Used once: its names are gone. And a later read is no earlier one.
    const used = new Map([
      [3, { signature: 'x', set: false, overdue: true }],
      [12, { signature: 'x', set: false, names: CHECK, overdue: true }],
    ]);
    expect(earlierRead(ask(WATCH), answerTo(CHECK), used)).toBeUndefined();
  });

  function connected(sockets: FakeSocket[]): AeccClient {
    return new AeccClient({
      host: 'h',
      port: 1,
      readTimeoutMs: 100,
      backoffBaseMs: 5,
      backoffMaxMs: 5,
      closeGraceMs: 1,
      socketFactory: autoConnectFactory(sockets),
    });
  }

  it.each([
    ['no number', {}],
    ['a number of the battery itself', { SerialNumber: 1001 }],
  ])(
    'a check that timed out: the schedule read waits for its own answer (%s)',
    async (_what, extra) => {
      const socket = new FakeSocket();
      const client = connected([socket]);
      const check = client.getControlParametersList(CHECK, 50);
      const watch = client.getControlParametersList(WATCH);
      await vi.advanceTimersByTimeAsync(60);
      expect(await check).toBeNull();
      socket.reply(answerTo(CHECK, extra));
      await vi.advanceTimersByTimeAsync(40);
      socket.reply(answerTo(WATCH, extra));
      expect(await watch).toEqual(answerTo(WATCH, extra));
      // The other way around, and both in one chunk.
      const slow = client.getControlParametersList(WATCH, 50);
      const next = client.getControlParametersList(CHECK);
      await vi.advanceTimersByTimeAsync(60);
      expect(await slow).toBeNull();
      socket.emit(
        'data',
        Buffer.from(
          JSON.stringify(answerTo(WATCH, extra)) +
            JSON.stringify(answerTo(CHECK, extra))
        )
      );
      expect(await next).toEqual(answerTo(CHECK, extra));
    }
  );

  it('a late answer that a poll set aside is used up, and so is one of an old connection', async () => {
    // Firmware that knows only names of the check: its short answer to the
    // schedule read is its own, once the late one has come.
    const short = answerTo(['EnergyManagement']);
    const sockets = [new FakeSocket(), new FakeSocket()];
    const client = connected(sockets);
    const check = client.getControlParametersList(CHECK, 50);
    const poll = client.getEnergyParameters();
    await vi.advanceTimersByTimeAsync(60);
    expect(await check).toBeNull();
    sockets[0]!.reply(short);
    sockets[0]!.reply({ Response: 'EnergyParameter', SSumInfoList: {} });
    expect(await poll).not.toBeNull();
    const watch = client.getControlParametersList(WATCH);
    await flush();
    sockets[0]!.reply(short);
    expect(await watch).toEqual(short);

    const again = client.getControlParametersList(CHECK, 50);
    await vi.advanceTimersByTimeAsync(60);
    expect(await again).toBeNull();
    expect(client.connectionCount).toBe(1);
    const lost = client.getEnergyParameters();
    await flush();
    sockets[0]!.destroy();
    await vi.advanceTimersByTimeAsync(50);
    expect(await lost).toBeNull();
    const fresh = client.getControlParametersList(WATCH);
    await flush();
    expect(client.connectionCount).toBe(2);
    sockets[1]!.reply(short);
    expect(await fresh).toEqual(short);
  });

  it('an answer with its own number on a battery that repeats them is never set aside', async () => {
    const socket = new FakeSocket();
    const client = connected([socket]);
    const first = client.getControlParametersList(WATCH);
    await flush();
    socket.reply(answerTo(WATCH, { SerialNumber: 1 }));
    await first;
    const check = client.getControlParametersList(CHECK, 50);
    await vi.advanceTimersByTimeAsync(60);
    expect(await check).toBeNull();
    const watch = client.getControlParametersList(WATCH);
    await flush();
    const own = answerTo(['EnergyManagement'], { SerialNumber: 3 });
    socket.reply(own);
    expect(await watch).toEqual(own);
  });
});

describe('0.5.3: a late or stray reply never confirms a write', () => {
  const ACK = (serial: number | string): Record<string, unknown> => ({
    Response: 'Energycontrolparameters',
    SerialNumber: serial,
    Target: 'Homey',
    ControlState: 'success',
  });
  const POLL = {
    Response: 'EnergyParameter',
    SerialNumber: 99,
    SSumInfoList: {},
  };

  function setup(next: FakeSocket[] = []): {
    socket: FakeSocket;
    client: AeccClient;
    logs: string[];
    strays: () => string[];
  } {
    const socket = new FakeSocket();
    const logs: string[] = [];
    const errors: string[] = [];
    const client = new AeccClient({
      host: 'h',
      port: 1,
      readTimeoutMs: 100,
      deviceManagementTimeoutMs: 100,
      socketFactory: autoConnectFactory([socket, ...next]),
      logger: {
        log: (...args) => logs.push(args.join(' ')),
        error: (...args) => errors.push(args.join(' ')),
      },
    });
    const strays = (): string[] => errors.filter(e => e.includes('stray'));
    return { socket, client, logs, strays };
  }

  function lastSerial(socket: FakeSocket): number {
    return socket.lastRequest().SerialNumber as number;
  }

  // Sends a request and lets it time out, so its reply can come late.
  async function letTimeOut(
    pending: Promise<unknown>,
    socket: FakeSocket
  ): Promise<number> {
    await flush();
    const serial = lastSerial(socket);
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toBeNull();
    return serial;
  }

  // Arms the serial rule: a write answered on time with its own serial.
  async function arm(client: AeccClient, socket: FakeSocket): Promise<void> {
    const write = client.setControlParameters({ '3023': '40' });
    await flush();
    const serial = lastSerial(socket);
    socket.reply(ACK(serial));
    expect(await write).toEqual(ACK(serial));
  }

  // A write that gets `reply` in its wait and nothing else.
  async function writeWith(
    client: AeccClient,
    socket: FakeSocket,
    reply: object
  ): Promise<Record<string, unknown> | null> {
    const write = client.setControlParameters({ '3000': '1' });
    await flush();
    socket.reply(reply);
    await vi.advanceTimersByTimeAsync(100);
    return write;
  }

  type Request = (c: AeccClient) => Promise<unknown>;
  type Late = (serial: number) => object;

  it.each<[string, Request, Late]>([
    [
      'a late poll answer',
      c => c.getEnergyParameters(),
      s => ({
        Response: 'EnergyParameter',
        SerialNumber: s,
        Target: 'Homey',
        Storage_list: [],
        SSumInfoList: { a: 1 },
      }),
    ],
    [
      'a late DeviceManagement answer',
      c => c.getDeviceIdentity(),
      s => ({
        Response: 'DeviceManagement',
        SerialNumber: s,
        ControlInfo: { '20': 'X' },
      }),
    ],
    [
      'a DeviceManagement answer under DeviceManagementInfo, no envelope',
      c => c.getDeviceIdentity(),
      () => ({ DeviceManagementInfo: { '20': 'X' } }),
    ],
    [
      'a late schedule answer',
      c => c.getControlParametersList(['EnergyManagement']),
      s => ({
        Response: 'EnergycontrolparametersList',
        SerialNumber: s,
        ControlInfoField: { EnergyManagement: '1' },
      }),
    ],
  ])(
    '%s: the write times out instead (shape rule, no echo needed)',
    async (_name, earlier, late) => {
      const { socket, client, logs, strays } = setup();
      const serial = await letTimeOut(earlier(client), socket);
      expect(await writeWith(client, socket, late(serial))).toBeNull();
      expect(strays()).toHaveLength(1);
      // Nothing echoed its own serial, so nothing armed.
      expect(logs).toEqual([]);
    }
  );

  it.each<[string, Request, Late]>([
    [
      'a late control read (read-back or drift check)',
      c => c.getControlParameters([3023]),
      s => ({
        Response: 'Energycontrolparameters',
        SerialNumber: s,
        Target: 'Homey',
        ControlInfo: { '3023': '10' },
      }),
    ],
    [
      'a late named-field read',
      c => c.getControlFields(['MinSoc']),
      s => ({
        Response: 'Energycontrolparameters',
        SerialNumber: s,
        ControlInfo: {},
      }),
    ],
    [
      'a late ack of a different write',
      c => c.setControlParameters({ '3023': '41' }),
      s => ACK(s),
    ],
    [
      'a late ack of a different write, serial as text',
      c => c.setControlParameters({ '3023': '41' }),
      s => ACK(String(s)),
    ],
  ])(
    '%s: the write times out instead once the serial rule is armed',
    async (_name, earlier, late) => {
      const { socket, client, strays } = setup();
      await arm(client, socket);
      const serial = await letTimeOut(earlier(client), socket);
      expect(await writeWith(client, socket, late(serial))).toBeNull();
      expect(strays()).toHaveLength(1);
    }
  );

  it('not armed (no echo seen yet): a late ack of a different write still confirms, as in 0.5.2', async () => {
    const { socket, client, logs, strays } = setup();
    const serial = await letTimeOut(
      client.setControlParameters({ '3023': '41' }),
      socket
    );
    expect(await writeWith(client, socket, ACK(serial))).toEqual(ACK(serial));
    expect(strays()).toEqual([]);
    expect(logs.filter(line => line.includes('serial echo'))).toEqual([]);
  });

  it('a late ack of an earlier attempt of the same write still confirms it', async () => {
    const { socket, client, strays } = setup();
    await arm(client, socket);
    const first = await letTimeOut(
      client.setControlParameters({ '3023': '42' }),
      socket
    );
    const retry = client.setControlParameters({ '3023': '42' });
    await flush();
    expect(lastSerial(socket)).toBe(first + 1);
    socket.reply(ACK(first));
    expect(await retry).toEqual(ACK(first));
    expect(strays()).toEqual([]);
  });

  // Review: a retry confirmed by its first attempt's late ack; the
  // returned serial is the retry's own, whose ack may still come.
  async function retryConfirmedLate(
    client: AeccClient,
    socket: FakeSocket
  ): Promise<number> {
    const first = await letTimeOut(
      client.setControlParameters({ '3023': '42' }),
      socket
    );
    const retry = client.setControlParameters({ '3023': '42' });
    await flush();
    const own = lastSerial(socket);
    socket.reply(ACK(first));
    expect(await retry).toEqual(ACK(first));
    return own;
  }

  it("review: a retry's own late ack does not confirm the next, different write, though the rule lapsed", async () => {
    const { socket, client, logs, strays } = setup();
    await arm(client, socket);
    const own = await retryConfirmedLate(client, socket);
    // The next write (lost on the battery) gets the retry's own ack.
    expect(await writeWith(client, socket, ACK(own))).toBeNull();
    expect(strays()).toEqual([
      `SET Energycontrolparameters: stray reply set aside (request serial ${own + 1}, reply serial ${own}, Response Energycontrolparameters, stray 1)`,
    ]);
    expect(
      logs.filter(line => line.startsWith('serial echo lapsed'))
    ).toHaveLength(1);
  });

  it('review: a new socket clears the ack in flight', async () => {
    const next = new FakeSocket();
    const { socket, client, strays } = setup([next]);
    await arm(client, socket);
    const own = await retryConfirmedLate(client, socket);
    socket.destroy();
    // On the new socket that number is no late ack of the old one.
    expect(await writeWith(client, next, ACK(own))).toEqual(ACK(own));
    expect(strays()).toEqual([]);
  });

  it('review: a late copy of an older identical ack does not confirm a write once a different write went out between', async () => {
    const { socket, client, strays } = setup();
    const handBack = { '3023': '42' };
    const w1 = client.setControlParameters(handBack);
    await flush();
    const first = lastSerial(socket);
    socket.reply(ACK(first));
    expect(await w1).toEqual(ACK(first));
    const w2 = client.setControlParameters({ '3023': '41' });
    await flush();
    socket.reply(ACK(lastSerial(socket)));
    expect(await w2).not.toBeNull();
    // The same write again, lost on the battery; a copy of w1's ack comes.
    const w3 = client.setControlParameters(handBack);
    await flush();
    socket.reply(ACK(first));
    await vi.advanceTimersByTimeAsync(100);
    expect(await w3).toBeNull();
    expect(strays()).toHaveLength(1);
  });

  it('review: a battery with its own reply counter arms by coincidence, lapses on the first lagging answer, and its writes confirm again', async () => {
    const { socket, client, logs, strays } = setup();
    // Counter and serial match while every request is answered.
    await arm(client, socket);
    // The read-back goes unanswered: the counter lags by one from now on.
    await letTimeOut(client.getControlParameters([3023]), socket);
    const poll = client.getEnergyParameters();
    await flush();
    socket.reply({ ...POLL, SerialNumber: lastSerial(socket) - 1 });
    expect(await poll).toMatchObject({ SSumInfoList: {} });
    // An on-time ack numbered by the battery: the poll's serial, not its own.
    const ack = ACK(lastSerial(socket));
    expect(await writeWith(client, socket, ack)).toEqual(ack);
    expect(strays()).toEqual([]);
    expect(logs.filter(line => line.startsWith('serial echo'))).toEqual([
      'serial echo seen: SET Energycontrolparameters',
      'serial echo lapsed: GET EnergyParameter answer carried serial 2 for request 3, write serial rule off until an answer echoes its own serial (lapse 1)',
    ]);
  });

  it('review: on an echoing battery a late answer taken by a read lapses the rule only until the next echo', async () => {
    const { socket, client, logs, strays } = setup();
    await arm(client, socket);
    const late = await letTimeOut(client.getEnergyParameters(), socket);
    const p1 = client.getEnergyParameters();
    await flush();
    socket.reply({ ...POLL, SerialNumber: late });
    await p1;
    const p2 = client.getEnergyParameters();
    await flush();
    socket.reply({ ...POLL, SerialNumber: lastSerial(socket) });
    await p2;
    // Armed again: a late ack of a different write is set aside once more.
    const serial = await letTimeOut(
      client.setControlParameters({ '3023': '41' }),
      socket
    );
    expect(await writeWith(client, socket, ACK(serial))).toBeNull();
    expect(strays()).toHaveLength(1);
    expect(logs.filter(line => line.startsWith('serial echo'))).toEqual([
      'serial echo seen: SET Energycontrolparameters',
      'serial echo lapsed: GET EnergyParameter answer carried serial 2 for request 3, write serial rule off until an answer echoes its own serial (lapse 1)',
      'serial echo seen: GET EnergyParameter',
      'serial echo back: GET EnergyParameter, write serial rule on again (lapse 1)',
    ]);
  });

  it('0.6.7: a late answer by name is not taken by the next question by name, and the write rule stays on', async () => {
    const socket = new FakeSocket();
    const client = new AeccClient({
      host: 'h',
      port: 1,
      readTimeoutMs: 100,
      socketFactory: autoConnectFactory([socket]),
    });
    const answer = (serial: number, ai: string) => ({
      Response: 'EnergycontrolparametersList',
      SerialNumber: serial,
      ControlInfoField: { AIEnabled: ai },
    });
    const ask = () => client.getControlParametersList(['AIEnabled']);

    const first = ask();
    await flush();
    socket.reply(answer(1, '1'));
    expect(await first).toEqual(answer(1, '1'));
    const second = ask();
    await flush();
    await vi.advanceTimersByTimeAsync(100);
    expect(await second).toBeNull();

    const third = ask();
    await flush();
    socket.reply(answer(2, '1'));
    await vi.advanceTimersByTimeAsync(20);
    socket.reply(answer(3, '0'));
    expect(await third).toEqual(answer(3, '0'));
    // Glued together: the same.
    const fourth = ask();
    await flush();
    socket.emit(
      'data',
      Buffer.from(
        JSON.stringify(answer(2, '1')) + JSON.stringify(answer(4, '0'))
      )
    );
    expect(await fourth).toEqual(answer(4, '0'));
    expect(client.serialEchoStatus).toMatchObject({ echoing: true, lapses: 0 });
  });

  it('0.6.7: the read by name can wait shorter than the usual time-out, never longer', async () => {
    for (const [ask, waits] of [
      [40, 40],
      [500, 100],
    ] as const) {
      const socket = new FakeSocket();
      const client = new AeccClient({
        host: 'h',
        port: 1,
        readTimeoutMs: 100,
        socketFactory: autoConnectFactory([socket]),
      });
      let done = false;
      const read = client
        .getControlParametersList(['AIEnabled'], ask)
        .finally(() => (done = true));
      await flush();
      await vi.advanceTimersByTimeAsync(waits - 5);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(10);
      expect(done).toBe(true);
      expect(await read).toBeNull();
    }
  });

  it('0.5.6: the counters of the serial rule can be read, and reading changes nothing', async () => {
    const { socket, client, strays } = setup();
    expect(client.serialEchoStatus).toEqual({
      seen: [],
      strays: 0,
      lapses: 0,
      echoing: true,
    });
    await arm(client, socket);
    expect(client.serialEchoStatus.seen).toEqual([
      'SET Energycontrolparameters',
    ]);
    // The same steps as the test above: one lapse, one echo back, one stray.
    const late = await letTimeOut(client.getEnergyParameters(), socket);
    const p1 = client.getEnergyParameters();
    await flush();
    socket.reply({ ...POLL, SerialNumber: late });
    await p1;
    expect(client.serialEchoStatus).toMatchObject({
      lapses: 1,
      echoing: false,
    });
    const p2 = client.getEnergyParameters();
    await flush();
    socket.reply({ ...POLL, SerialNumber: lastSerial(socket) });
    await p2;
    const serial = await letTimeOut(
      client.setControlParameters({ '3023': '41' }),
      socket
    );
    expect(await writeWith(client, socket, ACK(serial))).toBeNull();
    expect(strays()).toHaveLength(1);
    const status = client.serialEchoStatus;
    expect(status).toEqual({
      seen: ['GET EnergyParameter', 'SET Energycontrolparameters'],
      strays: 1,
      lapses: 1,
      echoing: true,
    });
    // A copy: changing what was read does not touch the client.
    status.seen.push('x');
    expect(client.serialEchoStatus.seen).toHaveLength(2);
  });

  it('review: lapse and back lines are thinned 1, 2, 4, 8', async () => {
    const { socket, client, logs } = setup();
    await arm(client, socket);
    for (let i = 0; i < 9; i += 1) {
      for (const lag of [1, 0]) {
        const p = client.getEnergyParameters();
        await flush();
        socket.reply({ ...POLL, SerialNumber: lastSerial(socket) - lag });
        await p;
      }
    }
    const numbered = (prefix: string): string[] =>
      logs
        .filter(line => line.startsWith(prefix))
        .map(line => /\(lapse (\d+)\)$/.exec(line)?.[1] ?? '?');
    expect(numbered('serial echo lapsed')).toEqual(['1', '2', '4', '8']);
    expect(numbered('serial echo back')).toEqual(['1', '2', '4', '8']);
  });

  it('a stray never moves the time-out: the own answer 5 ms after it is too late', async () => {
    const { socket, client, strays } = setup();
    let result: unknown = 'waiting';
    const write = client.setControlParameters({ '3000': '1' }).then(r => {
      result = r;
    });
    await flush();
    const serial = lastSerial(socket);
    await vi.advanceTimersByTimeAsync(90);
    socket.reply(POLL);
    await vi.advanceTimersByTimeAsync(10);
    await flush();
    expect(result).toBeNull();
    await vi.advanceTimersByTimeAsync(5);
    socket.reply(ACK(serial));
    await write;
    expect(result).toBeNull();
    expect(strays()).toHaveLength(1);
  });

  it('after a stray the own answer within the time-out still confirms the write', async () => {
    const { socket, client, strays } = setup();
    const write = client.setControlParameters({ '3000': '1' });
    await flush();
    const serial = lastSerial(socket);
    await vi.advanceTimersByTimeAsync(30);
    socket.reply(POLL);
    await vi.advanceTimersByTimeAsync(30);
    socket.reply(ACK(serial));
    expect(await write).toEqual(ACK(serial));
    expect(strays()).toHaveLength(1);
  });

  it('logs one arming line per request kind per client, and only on an echo', async () => {
    const { socket, client, logs, strays } = setup();
    // No serial, or the one before (a battery with its own counter): the
    // rule does not arm, and that reply is taken as in 0.5.2.
    const p0 = client.getEnergyParameters();
    await flush();
    socket.reply({ Response: 'EnergyParameter', SSumInfoList: {} });
    await p0;
    const w0 = client.setControlParameters({ '3000': '0' });
    await flush();
    const wrong = ACK(lastSerial(socket) - 1);
    socket.reply(wrong);
    expect(await w0).toEqual(wrong);
    expect(logs).toEqual([]);

    for (let i = 1; i <= 2; i += 1) {
      const p = client.getEnergyParameters();
      await flush();
      socket.reply({ ...POLL, SerialNumber: lastSerial(socket) });
      await p;
      const w = client.setControlParameters({ '3000': String(i) });
      await flush();
      socket.reply(ACK(lastSerial(socket)));
      await w;
    }
    expect(logs).toEqual([
      'serial echo seen: GET EnergyParameter',
      'serial echo seen: SET Energycontrolparameters',
    ]);
    expect(strays()).toEqual([]);
  });

  it('logs a stray without its body, thinned 1, 2, 4, 8', async () => {
    const { socket, client, strays } = setup();
    const write = client.setControlParameters({ '3000': '1' });
    await flush();
    for (let i = 0; i < 10; i += 1) {
      socket.reply({
        Response: 'EnergycontrolparametersList',
        SerialNumber: 7,
        ControlInfoField: { WifiName: 'SECRET' },
      });
    }
    socket.reply({ SSumInfoList: { Serial: 'SECRET' } });
    await vi.advanceTimersByTimeAsync(100);
    expect(await write).toBeNull();
    expect(strays()).toEqual(
      [1, 2, 4, 8].map(
        n =>
          // 7 was never issued by this client (review).
          `SET Energycontrolparameters: stray reply set aside (request serial 1, reply serial other, Response EnergycontrolparametersList, stray ${n})`
      )
    );
    expect(strays().join('\n')).not.toContain('SECRET');
  });

  it('review: logs a reply serial only when it is a counter this client issued', async () => {
    const { socket, client, logs, strays } = setup();
    await arm(client, socket);
    const poll = client.getEnergyParameters();
    await flush();
    socket.reply({ ...POLL, SerialNumber: '240812345678901' });
    await poll;
    expect(
      await writeWith(client, socket, {
        Response: 'EnergyParameter',
        SerialNumber: 987654321012345,
        Storage_list: [],
      })
    ).toBeNull();
    expect(logs.filter(line => line.startsWith('serial echo lapsed'))).toEqual([
      'serial echo lapsed: GET EnergyParameter answer carried serial other for request 2, write serial rule off until an answer echoes its own serial (lapse 1)',
    ]);
    expect(strays()).toEqual([
      'SET Energycontrolparameters: stray reply set aside (request serial 3, reply serial other, Response EnergyParameter, stray 1)',
    ]);
    expect([...logs, ...strays()].join('\n')).not.toMatch(/2408|98765/);
  });

  it('names a reply without envelope as such', async () => {
    const { socket, client, strays } = setup();
    expect(
      await writeWith(client, socket, { SSumInfoList: { a: 1 } })
    ).toBeNull();
    expect(strays()).toEqual([
      'SET Energycontrolparameters: stray reply set aside (request serial 1, reply serial none, Response none, stray 1)',
    ]);
  });

  it.each([
    [62, false],
    [63, true],
  ])(
    'remembers the last 64 requests: %i polls after the armed write, a reply with its serial confirms: %s',
    async (polls, confirms) => {
      const { socket, client } = setup();
      await arm(client, socket);
      for (let i = 0; i < polls; i += 1) {
        const p = client.getEnergyParameters();
        await flush();
        socket.reply({ Response: 'EnergyParameter', SSumInfoList: {} });
        await p;
      }
      const reply = ACK(1);
      expect(await writeWith(client, socket, reply)).toEqual(
        confirms ? reply : null
      );
    }
  );
});
