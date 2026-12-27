import net, { type AddressInfo, type Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import sample from '../../test/fixtures/p1meter-smeter.json';
import { httpClient } from '../http-client';
import {
  fetchP1Json,
  nodeFetch,
  P1_MAX_BODY_CHARS,
  probeP1Meter,
  type P1Fetch,
} from './client';

/**
 * 0.6.3: a P1 meter over a real connection, with the app's own HTTP client
 * (`nodeFetch`) and with Node's `fetch`: the same outcome for each.
 */

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});

async function meter(answer: (socket: Socket) => void) {
  const sockets: Socket[] = [];
  const server = net.createServer(socket => {
    sockets.push(socket);
    socket.on('error', () => undefined);
    socket.on('data', () => answer(socket));
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return {
    address: { host: '127.0.0.1', port },
    sockets,
    open: () => sockets.filter(s => !s.destroyed).length,
  };
}

const page = (body: string, head = 'HTTP/1.1 200 OK') =>
  `${head}\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
const METER = JSON.stringify(sample);
const KB = ' '.repeat(1024);
const endless = (socket: Socket) => {
  socket.write('HTTP/1.1 200 OK\r\n\r\n');
  const more = () => {
    while (!socket.destroyed && socket.write(KB));
  };
  socket.on('drain', more);
  more();
};

const CASES: [string, (socket: Socket) => void, unknown][] = [
  ['a meter', s => s.write(page(METER)), { ok: true, body: sample }],
  [
    'a meter that closes after its page',
    s => s.end(`HTTP/1.0 200 OK\r\n\r\n${METER}`),
    { ok: true, body: sample },
  ],
  [
    'an error page that never ends',
    s => s.write('HTTP/1.1 500 Oops\r\nContent-Length: 999\r\n\r\n<html>'),
    { ok: false, reason: 'http' },
  ],
  [
    'another web page',
    s => s.write(page('<html>login</html>')),
    { ok: false, reason: 'not_json' },
  ],
  [
    'exactly the limit',
    s => s.write(page(`"${'x'.repeat(P1_MAX_BODY_CHARS - 2)}"`)),
    { ok: true, body: 'x'.repeat(P1_MAX_BODY_CHARS - 2) },
  ],
  [
    'one byte more, in fewer characters',
    s => s.write(page(`"${'x'.repeat(P1_MAX_BODY_CHARS - 3)}é"`)),
    { ok: false, reason: 'too_large' },
  ],
  [
    'a page that says it is too big',
    s => s.write('HTTP/1.1 200 OK\r\nContent-Length: 31457280\r\n\r\n'),
    { ok: false, reason: 'too_large' },
  ],
  ['a page without an end', endless, { ok: false, reason: 'too_large' }],
  ['no answer', () => undefined, { ok: false, reason: 'timeout' }],
  [
    'a page that stops halfway',
    s => s.write('HTTP/1.1 200 OK\r\nContent-Length: 999\r\n\r\n{"a'),
    { ok: false, reason: 'timeout' },
  ],
  [
    'a page cut off',
    s => s.end('HTTP/1.1 200 OK\r\nContent-Length: 999\r\n\r\n{"a'),
    { ok: false, reason: 'network' },
  ],
  ['a closed door', s => s.resetAndDestroy(), { ok: false, reason: 'network' }],
];

describe.each<[string, P1Fetch]>([
  ['the own client', nodeFetch],
  ['fetch', globalThis.fetch as unknown as P1Fetch],
])('over a real connection: %s', (_name, get) => {
  it.each(CASES)('%s', async (_n, answer, outcome) => {
    const m = await meter(answer);
    expect(await fetchP1Json(get, m.address, { timeoutMs: 150 })).toEqual(
      outcome
    );
    if ((outcome as { ok: boolean }).ok) return;
    if ((outcome as { reason: string }).reason === 'not_json') return;
    // Not read to the end: the meter has its connection back. (The fetch of
    // Node 22, which Homey runs, keeps it for a while.)
    if (get === nodeFetch) await vi.waitFor(() => expect(m.open()).toBe(0));
  });
});

describe('the own client on a meter', () => {
  it('reads every second over one connection', async () => {
    const m = await meter(s => s.write(page(METER)));
    for (let i = 0; i < 4; i++) {
      expect((await probeP1Meter(nodeFetch, m.address)).ok).toBe(true);
    }
    expect(m.sockets).toHaveLength(1);
  });

  it('stops reading a page without an end near the limit', async () => {
    const m = await meter(endless);
    expect(await fetchP1Json(nodeFetch, m.address)).toEqual({
      ok: false,
      reason: 'too_large',
    });
    // Written, so with what was still under way.
    expect(m.sockets[0]!.bytesWritten).toBeLessThan(12_000_000);
  });

  it('needed no safety net so far; a strange head does, and is read', async () => {
    expect(httpClient.status().fallbacks).toBe(0);
    const m = await meter(s =>
      s.end(`HTTP/1.1 200 OK\r\nMeter Name: x\r\n\r\n${METER}`)
    );
    const stand = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response(METER));
    const options = { timeoutMs: 1_000 };
    expect(await fetchP1Json(nodeFetch, m.address, options)).toEqual({
      ok: true,
      body: sample,
    });
    // Also then the limit of the meter counts.
    stand.mockImplementation(async () => new Response(KB.repeat(65)));
    expect(await fetchP1Json(nodeFetch, m.address, options)).toEqual({
      ok: false,
      reason: 'too_large',
    });
    expect(httpClient.status()).toMatchObject({ fallbacks: 2, solved: 2 });
  });
});
