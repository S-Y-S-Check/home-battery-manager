import net, { type AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PlugSimulator,
  PLUG_SERIAL,
  homeNetwork,
} from '../../test/sim/plug-simulator';
import { answerTo, plainWords, PlugClient } from './client';
import { sendToPlug } from './http';
import { serialHashes } from './reading';

/** The real sender and client against the stand-in plug. */

const HOME = { host: '192.168.1.20', port: 80 };
const PAIRED = serialHashes(PLUG_SERIAL)[0]!;

let sim: PlugSimulator;
let client: PlugClient;

beforeEach(async () => {
  sim = await PlugSimulator.start();
  client = new PlugClient(homeNetwork({ [HOME.host]: sim }));
});
afterEach(() => sim.close());

describe('reading', () => {
  it('asks what the document says, with only the headers it needs', async () => {
    expect(await client.read(HOME, PAIRED)).toMatchObject({
      ok: true,
      reading: { on: true, powerW: 1200 },
    });
    expect(sim.requests).toHaveLength(1);
    const [request] = sim.requests;
    expect(request).toMatchObject({ method: 'GET', url: '/aecc/splug/data' });
    expect(request!.headers.map(h => h.toLowerCase()).sort()).toEqual([
      'connection',
      'content-type',
      'host',
    ]);
  });

  it('the content-type says nothing: a real plug sends text/html', async () => {
    const types: (string | undefined)[] = [];
    for (const like of ['real', 'document'] as const) {
      sim.like = like;
      const res = await fetch(`http://127.0.0.1:${sim.port}/aecc/splug/data`);
      types.push(res.headers.get('content-type') ?? undefined);
      expect(await client.read(HOME, PAIRED)).toMatchObject({
        ok: true,
        reading: { on: true, powerW: 1200 },
      });
    }
    expect(types).toEqual(['text/html', 'application/json']);
  });

  it('refused (the "tcp" mode) is not the same as no answer', async () => {
    await sim.setMode('tcp');
    expect(await client.read(HOME, PAIRED)).toMatchObject({
      ok: false,
      reason: 'refused',
    });
    expect(
      await client.read({ host: '192.168.1.99', port: 80 }, PAIRED)
    ).toMatchObject({ ok: false, reason: 'no_answer' });
  });

  it('a slow plug is given up after the time limit', async () => {
    sim.faults = { delayMs: 2_000 };
    const start = Date.now();
    expect(await client.read(HOME, PAIRED, 100)).toMatchObject({
      reason: 'no_answer',
    });
    expect(Date.now() - start).toBeLessThan(1_500);
  });

  it('404: this firmware does not know the address', async () => {
    sim.faults = { noInterface: true };
    expect(await client.read(HOME, PAIRED)).toEqual({
      ok: false,
      reason: 'not_found',
      status: 404,
      detail: 'HTTP 404 (This URI does not exist)',
    });
  });

  it('another error keeps its status', async () => {
    sim.faults = { status: 500 };
    expect(await client.read(HOME, PAIRED)).toMatchObject({
      reason: 'http',
      status: 500,
    });
  });

  it('a redirect is not followed', async () => {
    const other = await PlugSimulator.start();
    try {
      sim.faults = {
        redirect: `http://127.0.0.1:${other.port}/aecc/splug/data`,
      };
      expect(await client.read(HOME, PAIRED)).toMatchObject({
        reason: 'http',
        status: 302,
      });
      expect(other.requests).toHaveLength(0);
    } finally {
      await other.close();
    }
  });

  it('a big answer is not read to the end', async () => {
    sim.faults = { hugeBytes: 1_000_000 };
    expect(await client.read(HOME, PAIRED)).toMatchObject({
      reason: 'not_a_plug',
      detail: 'answer too large',
    });
  });

  it('something else on that address is not a plug', async () => {
    sim.faults = { data: { hello: 'world' } };
    expect(await client.read(HOME, PAIRED)).toMatchObject({
      reason: 'not_a_plug',
      detail: 'no device in the answer',
    });
  });

  it('an answer that is not http is not a plug either', async () => {
    const server = net.createServer(socket => {
      socket.on('error', () => undefined);
      socket.on('data', () => socket.end('hello\r\n\r\n'));
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;
    const odd = new PlugClient((_address, request) =>
      sendToPlug({ host: '127.0.0.1', port }, request)
    );
    expect(await odd.read(HOME, PAIRED)).toMatchObject({
      reason: 'not_a_plug',
    });
    await new Promise<void>(r => server.close(() => r()));
  });

  it.each([
    // The limit is on the whole answer, not on its first byte.
    ['never ends', 'HTTP/1.1 200 OK\r\n\r\n{"device"', false],
    ['is cut off', 'HTTP/1.1 200 OK\r\nContent-Length: 90\r\n\r\n{}', true],
  ])('an answer that %s is no answer', async (_name, text, close) => {
    const server = net.createServer(socket => {
      socket.on('error', () => undefined);
      socket.on('data', () => (close ? socket.end(text) : socket.write(text)));
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;
    const odd = new PlugClient((_address, request) =>
      sendToPlug({ host: '127.0.0.1', port }, request)
    );
    expect(await odd.read(HOME, PAIRED, 200)).toMatchObject({
      reason: 'no_answer',
    });
    await new Promise<void>(r => server.close(() => r()));
  });

  it('another plug on that address is never shown', async () => {
    sim.serial = 'TESTPLUG02';
    const outcome = await client.read(HOME, PAIRED);
    expect(outcome).toEqual({
      ok: false,
      reason: 'other_plug',
      status: 200,
      detail: 'another serial number',
    });
  });

  it('never leaves the home network, whatever address it is given', async () => {
    const asked: unknown[] = [];
    const watched = new PlugClient(async address => {
      asked.push(address);
      return { ok: false, reason: 'network' };
    });
    for (const host of ['8.8.8.8', 'example.com', '127.0.0.1']) {
      expect(await watched.read({ host, port: 80 }, null)).toMatchObject({
        reason: 'bad_address',
      });
      expect(await watched.commandNow({ host, port: 80 }, 1, true, 100)).toBe(
        'no_answer'
      );
    }
    expect(asked).toEqual([]);
  });

  it('one request at a time', async () => {
    sim.faults = { delayMs: 20 };
    await Promise.all([1, 2, 3].map(() => client.read(HOME, PAIRED)));
    expect(sim.requests).toHaveLength(3);
    expect(sim.mostAtOnce).toBe(1);
  });
});

describe('answerTo: only our own number, and "succeed"', () => {
  it.each([
    ['{"serial_number":"7","result":"succeed"}', 'succeed'],
    ['{"serial_number":7,"result":"succeed"}', 'succeed'],
    ['{"serial_number":"7","result":"fail"}', 'fail'],
    ['{"serial_number":"6","result":"succeed"}', 'other_number'],
    ['{"serial_number":"07","result":"succeed"}', 'other_number'],
    ['{"serial_number":"7","result":"ok"}', 'bad_answer'],
    ['{"serial_number":"7"}', 'bad_answer'],
    ['{"result":"succeed"}', 'bad_answer'],
    ['{"serial_number":["7"],"result":"succeed"}', 'bad_answer'],
    ['null', 'bad_answer'],
    ['OK', 'bad_answer'],
  ])('%s', (text, answer) => {
    expect(answerTo(text, 7)).toBe(answer);
  });
});

it('the log gets plain words of an error page, no address and no serial', () => {
  expect(plainWords('This URI does not exist')).toBe('This URI does not exist');
  expect(
    plainWords('Plug TESTPLUG01 at 192.168.1.20 /aecc/splug/data says no.')
  ).toBe('Plug at says no.');
});
