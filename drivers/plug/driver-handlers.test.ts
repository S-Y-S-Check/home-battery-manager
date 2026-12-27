import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadHomeyClass } from '../../test/plug-device';
import { SessionRegistry } from '../../lib/session-registry';
import type { AeccSession, SessionSnapshot } from '../../lib/session';
import { parsePlugs } from '../../lib/protocol/plugs';
import { PLUG_ID_PREFIX, shortHash } from './driver-pairing';

/**
 * 0.5.0: the pair handlers of the real drivers/plug/driver.ts on a
 * stand-in for Homey, with the battery's session in a real registry.
 */

type Handler = (data?: unknown) => Promise<unknown>;

class FakeDriver {
  homey!: unknown;
  devices: unknown[] = [];
  lines: string[] = [];
  log = (...args: unknown[]): void => void this.lines.push(args.join(' '));
  error = (...args: unknown[]): void => void this.lines.push(args.join(' '));
  getDevices = (): unknown[] => this.devices;
}

interface TestDriver extends FakeDriver {
  onPair(session: {
    setHandler(name: string, fn: Handler): void;
  }): Promise<void>;
}

const BATTERY = {
  getName: (): string => 'Thuisaccu',
  getData: (): { id: string } => ({ id: 'BATTERYSERIAL1' }),
  getSettings: (): Record<string, unknown> => ({
    host: '192.168.1.40',
    port: 8080,
  }),
};

const FRAME = {
  PlugInfoList: [
    { DevAddr: 101, PlugSN: 'PLUGSERIAL1', PlugStatus: 1, PlugActvePower: 35 },
    { DevAddr: 120, PlugSN: 'PLUGSERIAL2', PlugStatus: 0, PlugActvePower: 0 },
  ],
};

let registry: SessionRegistry;
let driver: TestDriver;
let handlers: Record<string, Handler>;

function holdSession(plugs: SessionSnapshot['plugs']): void {
  const session = {
    snapshot: { plugs } as SessionSnapshot,
    stop: vi.fn().mockResolvedValue(undefined),
  } as unknown as AeccSession;
  registry.acquire('192.168.1.40:8080', () => session);
}

function pairedPlug(name: string, devAddr: number): unknown {
  return {
    getName: () => name,
    getStore: () => ({ batteryDeviceId: 'BATTERYSERIAL1', devAddr }),
    getData: () => ({ id: `plug:x:${devAddr}` }),
  };
}

beforeEach(async () => {
  registry = new SessionRegistry();
  const Driver = await loadHomeyClass<TestDriver>('drivers/plug/driver.ts', {
    Driver: FakeDriver,
  });
  driver = new Driver();
  driver.homey = {
    app: { sessions: registry },
    drivers: { getDriver: () => ({ getDevices: () => [BATTERY] }) },
    __: (text: { nl: string }, tags?: Record<string, string>): string =>
      text.nl.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => tags?.[key] ?? ''),
  };
  handlers = {};
  await driver.onPair({
    setHandler: (name, fn) => void (handlers[name] = fn),
  });
});

describe('plug driver pairing', () => {
  it('lists the batteries', async () => {
    expect(await handlers.list_batteries!()).toEqual([
      { id: 'BATTERYSERIAL1', name: 'Thuisaccu' },
    ]);
  });

  it("lists the plugs in the battery's last frame, marking one already added", async () => {
    holdSession(parsePlugs(FRAME));
    driver.devices = [pairedPlug('Lamp keuken', 120)];

    expect(await handlers.list_plugs!({ id: 'BATTERYSERIAL1' })).toEqual({
      options: [
        {
          devAddr: 101,
          label: 'Smart Socket 1 · nu 35 W · aan',
          disabled: false,
        },
        {
          devAddr: 120,
          label: 'Smart Socket 2 · al toegevoegd als “Lamp keuken”',
          disabled: true,
        },
      ],
      message: null,
    });
    // Reading the list took no reference on the session.
    expect(registry.size).toBe(1);
  });

  it('says so when no session runs for the battery', async () => {
    const reply = (await handlers.list_plugs!({ id: 'BATTERYSERIAL1' })) as {
      options: unknown[];
      message: string;
    };
    expect(reply.options).toEqual([]);
    expect(reply.message).toContain('nog geen gegevens');
    // Pairing never starts a session of its own.
    expect(registry.size).toBe(0);
  });

  it('says so when the session has no frame yet', async () => {
    holdSession(undefined);
    const reply = (await handlers.list_plugs!({ id: 'BATTERYSERIAL1' })) as {
      message: string;
    };
    expect(reply.message).toContain('nog geen gegevens');
  });

  it('says so when the battery reports no plug', async () => {
    holdSession([]);
    const reply = (await handlers.list_plugs!({ id: 'BATTERYSERIAL1' })) as {
      options: unknown[];
      message: string;
    };
    expect(reply.options).toEqual([]);
    expect(reply.message).toContain('meldt geen stekker');
    // 0.5.1: says where to couple it and which communication it needs.
    // 0.6.0 (owner, 20-12): "de app van de fabrikant", not the brand's
    // name for its app (that name changes).
    expect(reply.message).toContain('de app van de fabrikant');
    expect(reply.message).not.toContain('Sunpura');
    expect(reply.message).toContain('“tcp”');
  });

  it('says so when every plug was already added', async () => {
    holdSession(parsePlugs(FRAME));
    driver.devices = [pairedPlug('A', 101), pairedPlug('B', 120)];
    const reply = (await handlers.list_plugs!({ id: 'BATTERYSERIAL1' })) as {
      message: string;
    };
    expect(reply.message).toContain('al toegevoegd');
  });

  it('refuses a battery it does not know', async () => {
    await expect(handlers.list_plugs!({ id: 'OTHER' })).rejects.toThrow(
      'niet meer beschikbaar'
    );
  });

  it('builds the chosen plug, numbered because the battery has two', async () => {
    holdSession(parsePlugs(FRAME));
    expect(
      await handlers.plug_selected!({ id: 'BATTERYSERIAL1', devAddr: '101' })
    ).toEqual({
      name: 'Smart Socket 1',
      data: { id: `${PLUG_ID_PREFIX}${shortHash('BATTERYSERIAL1')}:101` },
      store: {
        batteryDeviceId: 'BATTERYSERIAL1',
        devAddr: 101,
        plugSnHash: parsePlugs(FRAME)[0]!.snHash,
      },
    });
  });

  // Review fix: a battery that kept its default name carries its serial.
  // 0.5.1: its name is only in front when there are several batteries.
  it('keeps the serial of a default-named battery out of the plug name', async () => {
    const named = { ...BATTERY, getName: () => 'Home battery BATTERYSERIAL1' };
    const other = {
      ...BATTERY,
      getName: () => 'Garage',
      getData: () => ({ id: 'BATTERYSERIAL2' }),
    };
    driver.homey = {
      ...(driver.homey as object),
      drivers: { getDriver: () => ({ getDevices: () => [named, other] }) },
    };
    holdSession(parsePlugs(FRAME));
    const device = (await handlers.plug_selected!({
      id: 'BATTERYSERIAL1',
      devAddr: 120,
    })) as { name: string };
    expect(device.name).toBe('Home battery Smart Socket 2');
    expect(device.name).not.toContain('BATTERYSERIAL1');
  });

  it('refuses a plug that was already added', async () => {
    holdSession(parsePlugs(FRAME));
    driver.devices = [pairedPlug('Lamp keuken', 101)];
    await expect(
      handlers.plug_selected!({ id: 'BATTERYSERIAL1', devAddr: 101 })
    ).rejects.toThrow('al toegevoegd, als “Lamp keuken”');
  });

  it('refuses a plug the battery no longer reports', async () => {
    holdSession(parsePlugs(FRAME));
    await expect(
      handlers.plug_selected!({ id: 'BATTERYSERIAL1', devAddr: 130 })
    ).rejects.toThrow('meldt deze stekker niet meer');
  });

  it('logs neither the battery id nor a serial', async () => {
    holdSession(parsePlugs(FRAME));
    await handlers.list_plugs!({ id: 'BATTERYSERIAL1' });
    await handlers.plug_selected!({ id: 'BATTERYSERIAL1', devAddr: 101 });
    const text = driver.lines.join('\n');
    expect(text).not.toContain('BATTERYSERIAL1');
    expect(text).not.toContain('PLUGSERIAL');
    expect(text).toContain('2 plug(s)');
  });
});
