import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { AeccSession, systemScheduler } from './session';
import type { SocketFactory, SocketLike } from './transport/connection';
import { unwrapContainer } from './protocol/frames';
import { CONTROL_SETTING_FIELDS } from './diag/control-settings';

/**
 * 0.5.0: the documented named read of the control settings, from the
 * session down to the bytes on the wire. A fake device answers each request
 * the way the test asks: with a reply object, or not at all.
 */

type Answer = (req: Record<string, unknown>) => unknown;

class FakeSocket extends EventEmitter implements SocketLike {
  destroyed = false;
  requests: Record<string, unknown>[] = [];
  constructor(private readonly answer: Answer) {
    super();
  }

  write(data: string | Buffer, callback?: (err?: Error) => void): boolean {
    callback?.();
    const text = Buffer.isBuffer(data) ? data.toString('utf-8') : data;
    const req = JSON.parse(text.trimEnd()) as Record<string, unknown>;
    this.requests.push(req);
    const body = this.answer(req);
    if (body !== undefined) {
      setTimeout(() => {
        if (!this.destroyed)
          this.emit('data', Buffer.from(JSON.stringify(body)));
      }, 0);
    }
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
}

const sessions: AeccSession[] = [];

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
});

function makeSession(answer: Answer): {
  session: AeccSession;
  socket: FakeSocket;
} {
  const socket = new FakeSocket(answer);
  const factory: SocketFactory = () => {
    setTimeout(() => socket.emit('connect'), 0);
    return socket;
  };
  const session = new AeccSession({
    host: '127.0.0.1',
    port: 1,
    brand: 'sunpura',
    limits: { maxChargeW: 800, maxDischargeW: 800 },
    scheduler: systemScheduler,
    verifyIntervalMs: 0,
    connectTimeoutMs: 200,
    readTimeoutMs: 120,
    deviceManagementTimeoutMs: 120,
    backoffBaseMs: 10,
    backoffMaxMs: 40,
    closeGraceMs: 10,
    socketFactory: factory,
  });
  sessions.push(session);
  return { session, socket };
}

const vendorReply = (req: Record<string, unknown>) => ({
  Response: 'EnergycontrolparametersList',
  SerialNumber: req.SerialNumber,
  Target: 'Web',
  ControlInfoField: {
    EnergyManagement: '0',
    MeterSelector: '1',
    SystemMaxPowerLimit: '2400,2400,0,0',
  },
});

describe('AeccSession.readControlList', () => {
  it('sends one Get EnergycontrolparametersList with the names, never a Set', async () => {
    const { session, socket } = makeSession(vendorReply);
    await session.readControlList(CONTROL_SETTING_FIELDS);
    expect(socket.requests).toHaveLength(1);
    const req = socket.requests[0]!;
    expect(req).toEqual({
      Get: 'EnergycontrolparametersList',
      SerialNumber: 1,
      CommandSource: 'Homey',
      RegControlField: [...CONTROL_SETTING_FIELDS],
    });
    expect(req.Set).toBeUndefined();
    expect(req.SetControlInfo).toBeUndefined();
    expect(req.SetControlInfoField).toBeUndefined();
    expect(req.RegControlAddr).toBeUndefined();
  });

  it('unwraps ControlInfoField and keeps the reply name and key names', async () => {
    const { session } = makeSession(vendorReply);
    expect(await session.readControlList(['MeterSelector'])).toEqual({
      response: 'EnergycontrolparametersList',
      fields: {
        EnergyManagement: '0',
        MeterSelector: '1',
        SystemMaxPowerLimit: '2400,2400,0,0',
      },
      responseKeys: ['ControlInfoField'],
    });
  });

  it('does not take ControlInfo, the key of the other reads, for this one', async () => {
    const { session } = makeSession(req => ({
      Response: 'EnergycontrolparametersList',
      SerialNumber: req.SerialNumber,
      ControlInfo: { MeterSelector: '1' },
    }));
    expect(await session.readControlList(['MeterSelector'])).toEqual({
      response: 'EnergycontrolparametersList',
      fields: null,
      responseKeys: ['ControlInfo'],
    });
  });

  it('is null when the battery does not answer within the read timeout', async () => {
    const { session, socket } = makeSession(() => undefined);
    expect(await session.readControlList(['MeterSelector'])).toBeNull();
    // One attempt: no retry of the read.
    expect(socket.requests).toHaveLength(1);
  });

  it('is null for an answer that is no JSON object', async () => {
    const { session } = makeSession(() => [1, 2]);
    expect(await session.readControlList(['MeterSelector'])).toBeNull();
  });
});

describe('unwrapContainer for the named read', () => {
  it('looks under ControlInfoField only, and the other reads never do', () => {
    const fields = { MeterSelector: '1' };
    expect(
      unwrapContainer({ ControlInfoField: fields }, 'controlList')
    ).toEqual(fields);
    expect(unwrapContainer({ ControlInfo: fields }, 'controlList')).toBeNull();
    expect(
      unwrapContainer({ ControlInfoField: ['x'] }, 'controlList')
    ).toBeNull();
    expect(unwrapContainer({ ControlInfoField: fields }, 'control')).toBeNull();
    expect(
      unwrapContainer({ ControlInfoField: fields }, 'devicemanagement')
    ).toBeNull();
    expect(unwrapContainer(null, 'controlList')).toBeNull();
  });
});
