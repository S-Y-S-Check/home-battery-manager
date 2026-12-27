import http from 'node:http';
import https from 'node:https';
import net, { type AddressInfo, type Socket } from 'node:net';
import tls from 'node:tls';
import { inspect } from 'node:util';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { selfSigned } from '../test/self-signed';
import {
  BodyTooLargeError,
  HttpClient,
  isOwnFault,
  MAX_CONNECTIONS,
  type HttpClientDeps,
  type HttpInit,
  type HttpResponse,
} from './http-client';

/**
 * 0.6.3: the app's own HTTP client against a server that misbehaves, and
 * next to Node's `fetch`, which it replaces. Every server is on 127.0.0.1.
 */

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});

function client(deps: HttpClientDeps = {}): HttpClient {
  const made = new HttpClient({
    // Nothing may reach the safety net unless a test is about it.
    fetch: async () => {
      throw new Error('the safety net was used');
    },
    ...deps,
  });
  cleanups.push(() => made.close());
  return made;
}

interface Running {
  url: string;
  port: number;
  /** Every connection so far. */
  sockets: Socket[];
  open(): number;
}

async function listen(server: net.Server, scheme = 'http'): Promise<Running> {
  const sockets: Socket[] = [];
  server.on('connection', (socket: Socket) => {
    sockets.push(socket);
    socket.on('error', () => undefined);
  });
  await new Promise<void>(resolve =>
    server.listen(0, '127.0.0.1', () => resolve())
  );
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `${scheme}://127.0.0.1:${port}/`,
    port,
    sockets,
    open: () => sockets.filter(s => !s.destroyed).length,
  };
}

/** An HTTP server of Node. */
const serve = (handler: http.RequestListener, options = {}) =>
  listen(http.createServer(options, handler));

/** Bytes as they are: `answer` gets the socket for every request on it. */
const raw = (answer: (socket: Socket, nth: number, request: string) => void) =>
  listen(
    net.createServer(socket => {
      let nth = 0;
      socket.on('data', data => answer(socket, nth++, String(data)));
    })
  );

const JSON_TEXT = '{"a":1}';
const page = (body: string | Buffer, head = '') =>
  Buffer.concat([
    Buffer.from(
      `HTTP/1.1 200 OK\r\nContent-Length: ${Buffer.byteLength(body)}\r\n${head}\r\n`
    ),
    Buffer.from(body),
  ]);
const later = (ms: number) => new Promise(r => setTimeout(r, ms));
const caught = (p: Promise<unknown>): Promise<Error & { cause?: unknown }> =>
  p.then(
    () => {
      throw new Error('did not fail');
    },
    (error: Error) => error
  );
const causeCode = (error: { cause?: unknown }) =>
  (error.cause as { code?: string } | undefined)?.code;

// ---------------------------------------------------------------- equality

type AnyFetch = (url: string, init?: HttpInit) => Promise<HttpResponse>;

/** What a caller of the app can see of an answer or a failure. */
async function outcome(get: AnyFetch, url: string, init?: HttpInit) {
  let head: { status: number; ok: boolean; type: string | null } | null = null;
  try {
    const response = await get(url, init);
    head = {
      status: response.status,
      ok: response.ok,
      type: response.headers.get('Content-Type'),
    };
    const text = await response.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (error) {
      json = (error as Error).message;
    }
    return { head, text, json };
  } catch (error) {
    const { name, message } = error as Error;
    // The code of the cause differs (UND_ERR_SOCKET or ECONNRESET); that
    // there is one is what the solar service looks at.
    return {
      head,
      failed: { name, message, type: error instanceof TypeError },
    };
  }
}

const SPLIT = Buffer.from('{"naam":"Zoë – 20 °C ☀ 🔋"}');
const slow = async (socket: Socket, parts: (string | Buffer)[]) => {
  for (const part of parts) {
    socket.write(part);
    await later(5);
  }
};
const chunk = (data: Buffer) => [
  `${data.length.toString(16)}\r\n`,
  data,
  '\r\n',
];
const text = (s: string) => (socket: Socket) => socket.end(s);

const SAME: [string, (socket: Socket) => unknown][] = [
  ['a plain answer', s => s.write(page(JSON_TEXT, 'Content-Type: a/b\r\n'))],
  ['an empty answer', s => s.write(page(''))],
  ['no body at all (204)', text('HTTP/1.1 204 No Content\r\n\r\n')],
  ['a status without words', text(`HTTP/1.1 200\r\n\r\n${JSON_TEXT}`)],
  ['404 with a page', text(`HTTP/1.1 404 Not Found\r\n\r\n<html>`)],
  ['500 with JSON', text(`HTTP/1.1 500 X\r\n\r\n{"error":"x"}`)],
  [
    'a word in advance (103)',
    text(
      `HTTP/1.1 103 Early Hints\r\nLink: x\r\n\r\nHTTP/1.1 200 OK\r\n\r\n${JSON_TEXT}`
    ),
  ],
  [
    'another protocol (101)',
    text('HTTP/1.1 101 X\r\nConnection: Upgrade\r\nUpgrade: y\r\n\r\n'),
  ],
  ['HTTP/1.0 up to the close', text(`HTTP/1.0 200 OK\r\n\r\n${JSON_TEXT}`)],
  [
    'every byte of a character in its own packet',
    s =>
      slow(s, [
        page('').toString().replace('0\r\n', `${SPLIT.length}\r\n`),
        ...[...SPLIT].map(b => Buffer.from([b])),
      ]),
  ],
  [
    'chunks that cut characters in two',
    s =>
      slow(s, [
        'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n',
        ...[...SPLIT].flatMap((_, i) =>
          i % 3 === 0 ? chunk(SPLIT.subarray(i, i + 3)) : []
        ),
        '0\r\n\r\n',
      ]),
  ],
  [
    'a byte order mark',
    s =>
      s.write(
        page(
          Buffer.concat([
            Buffer.from([0xef, 0xbb, 0xbf]),
            Buffer.from(JSON_TEXT),
          ])
        )
      ),
  ],
  [
    'bytes that are no UTF-8',
    s => s.write(page(Buffer.from([0x22, 0xe9, 0xff, 0x22]))),
  ],
  ['text that is no JSON', s => s.write(page('{"a":'))],
  [
    'gzip',
    s => s.write(page(zlib.gzipSync(SPLIT), 'Content-Encoding: gzip\r\n')),
  ],
  [
    'gzip without its last bytes',
    s =>
      s.write(
        page(
          zlib.gzipSync(SPLIT).subarray(0, -8),
          'Content-Encoding: x-gzip\r\n'
        )
      ),
  ],
  [
    'deflate',
    s =>
      s.write(page(zlib.deflateSync(SPLIT), 'Content-Encoding: deflate\r\n')),
  ],
  [
    'deflate without a head',
    s =>
      s.write(
        page(zlib.deflateRawSync(SPLIT), 'Content-Encoding: deflate\r\n')
      ),
  ],
  [
    'br',
    s =>
      s.write(page(zlib.brotliCompressSync(SPLIT), 'Content-Encoding: br\r\n')),
  ],
  [
    'two codings',
    s =>
      s.write(
        page(
          zlib.brotliCompressSync(zlib.gzipSync(SPLIT)),
          'Content-Encoding: gzip, br\r\n'
        )
      ),
  ],
  [
    'a coding nobody knows',
    s => s.write(page(JSON_TEXT, 'Content-Encoding: identity\r\n')),
  ],
  [
    'an empty answer that says gzip',
    s => s.write(page('', 'Content-Encoding: gzip\r\n')),
  ],
  [
    'a length that is too long: cut off',
    text(`HTTP/1.1 200 OK\r\nContent-Length: 99\r\n\r\n${JSON_TEXT}`),
  ],
  [
    'the same on a connection that closes',
    text(
      `HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 99\r\n\r\n${JSON_TEXT}`
    ),
  ],
  [
    'a length that is too short',
    s => s.write(`HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\n1${JSON_TEXT}`),
  ],
  [
    'chunks without an end',
    text(
      `HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n7\r\n${JSON_TEXT}\r\n`
    ),
  ],
  [
    'a reset in the middle of the body',
    async s => {
      s.write(
        `HTTP/1.1 200 OK\r\nContent-Length: 99\r\nContent-Type: x\r\n\r\n${JSON_TEXT}`
      );
      await later(30);
      s.resetAndDestroy();
    },
  ],
  [
    'a reset after a body without a length',
    async s => {
      s.write(`HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n${JSON_TEXT}`);
      await later(30);
      s.resetAndDestroy();
    },
  ],
  ['a reset before any answer', s => s.resetAndDestroy()],
  ['closed before any answer', s => s.end()],
  ['closed in the head', text('HTTP/1.1 200 OK\r\nContent-')],
];

describe('the same answers as fetch', () => {
  it.each(SAME)('%s', async (_name, answer) => {
    const server = await raw(socket => void answer(socket));
    const own = client();
    const theirs = await outcome(
      globalThis.fetch as unknown as AnyFetch,
      server.url
    );
    expect(await outcome(own.fetch, server.url)).toEqual(theirs);
    expect(own.status().fallbacks).toBe(0);
  });

  it('nobody listens, no such address', async () => {
    const gone = net.createServer();
    await new Promise<void>(r => gone.listen(0, '127.0.0.1', () => r()));
    const { port } = gone.address() as AddressInfo;
    await new Promise<void>(r => gone.close(() => r()));
    for (const [url, code] of [
      [`http://127.0.0.1:${port}/`, 'ECONNREFUSED'],
      ['ftp://127.0.0.1/', 'BAD_URL'],
      [`http://`, 'BAD_URL'],
      [`http://name:word@127.0.0.1:${port}/`, 'BAD_URL'],
    ] as const) {
      const theirs = await caught(fetch(url));
      const mine = await caught(client().fetch(url));
      expect(theirs).toBeInstanceOf(TypeError);
      expect(mine).toBeInstanceOf(TypeError);
      expect(mine.message).toBe('fetch failed');
      if (code !== 'BAD_URL') expect(theirs.message).toBe(mine.message);
      expect(causeCode(mine)).toBe(code);
    }
  });

  it('no such host', async () => {
    // EAI_AGAIN where there is no DNS at all.
    const url = 'http://no-such-host.invalid/';
    const theirs = await caught(fetch(url));
    const mine = await caught(client().fetch(url));
    expect(mine.message).toBe(theirs.message);
    expect(causeCode(mine)).toBe(causeCode(theirs));
    expect(causeCode(mine)).toMatch(/^(?:ENOTFOUND|EAI_AGAIN)$/);
  });

  it('sends the same request', async () => {
    const server = await serve((req, res) => {
      res.end(JSON.stringify([req.method, req.url, req.headers]));
    });
    const url = `${server.url}api/x?date=2026-12-22&q=a%20b#part`;
    const init: HttpInit = {
      method: 'GET',
      headers: { Authorization: 'Bearer t', 'X-Homey-ID': 'h' },
    };
    const theirs = await (await fetch(url, init)).json();
    expect(await (await client().fetch(url, init)).json()).toEqual(theirs);
  });

  it('follows a redirect as fetch does', async () => {
    const other = await serve((req, res) => res.end(inspect(req.headers)));
    const server = await serve((req, res) => {
      if (req.url === '/there') {
        res.end(`${req.headers.authorization} ${req.headers.cookie}`);
        return;
      }
      const [, status, to] = /^\/(\d+)\/(.*)$/.exec(req.url ?? '') ?? [];
      res.writeHead(Number(status), to ? { location: unescape(to) } : {});
      res.end('moved');
    });
    const init = { headers: { Authorization: 'Bearer secret', Cookie: 'c=1' } };
    for (const path of [
      ...[300, 301, 302, 303, 304, 307, 308].map(s => `${s}//there`),
      '302/../there',
      '302/',
      `302/${escape('ftp://127.0.0.1/')}`,
      `302/${escape('http://')}`,
      '302//302//302//there',
    ]) {
      const url = server.url + path;
      expect([path, await outcome(client().fetch, url, init)]).toEqual([
        path,
        await outcome(fetch as unknown as AnyFetch, url, init),
      ]);
    }
    // To another server: without the credentials.
    const away = `${server.url}302/${escape(other.url)}`;
    const seen = await (await client().fetch(away, init)).text();
    expect(seen).toContain('user-agent');
    expect(seen).not.toMatch(/secret|c=1/);
  });

  it('gives up on a redirect in a circle', async () => {
    let asked = 0;
    const server = await serve((_req, res) => {
      asked += 1;
      res.writeHead(302, { location: '/' }).end();
    });
    expect((await caught(fetch(server.url))).message).toBe('fetch failed');
    const theirs = asked;
    asked = 0;
    const error = await caught(client().fetch(server.url));
    expect(error.message).toBe('fetch failed');
    expect(causeCode(error)).toBe('TOO_MANY_REDIRECTS');
    expect(asked).toBe(theirs);
  });
});

// ------------------------------------------------------------- time limits

describe('the time limit covers everything', () => {
  const hanging: [string, (socket: Socket) => unknown][] = [
    ['no answer at all', () => undefined],
    ['a head that stops', s => s.write('HTTP/1.1 200 OK\r\nContent-')],
    [
      'a head that comes byte by byte',
      s => slow(s, [...`HTTP/1.1 200 OK\r\nX: ${'y'.repeat(500)}`]),
    ],
    [
      'a body that stops',
      s => s.write(`HTTP/1.1 200 OK\r\nContent-Length: 99\r\n\r\n{"a"`),
    ],
    [
      'a body that comes byte by byte',
      s =>
        slow(s, [
          'HTTP/1.1 200 OK\r\nContent-Length: 500\r\n\r\n',
          ...'x'.repeat(499),
        ]),
    ],
  ];

  it.each(hanging)('%s', async (_name, answer) => {
    const server = await raw(socket => void answer(socket));
    const own = client();
    for (const get of [
      own.fetch,
      globalThis.fetch as unknown as AnyFetch,
    ] as const) {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 100);
      const started = Date.now();
      const error = await caught(
        get(server.url, { signal: controller.signal }).then(r => r.text())
      );
      expect(error.name).toBe('AbortError');
      expect(error.message).toBe('This operation was aborted');
      expect(Date.now() - started).toBeLessThan(2_000);
      // And the connection is gone, not left open. The fetch of Node 22 (which
      // Homey runs) keeps such a connection for a while; ours must not.
      if (get === own.fetch)
        await vi.waitFor(() => expect(server.open()).toBe(0));
    }
    expect(own.status().fallbacks).toBe(0);
  });

  it('a limit that is over before it starts: no request', async () => {
    const server = await raw(socket => socket.write(page('1')));
    const error = await caught(
      client().fetch(server.url, { signal: AbortSignal.abort() })
    );
    expect(error.name).toBe('AbortError');
    expect(server.sockets).toHaveLength(0);
  });

  it('also while waiting for a turn', async () => {
    const server = await raw(() => undefined);
    // Node opens a connection for the one that waited, unused, then idle.
    const own = client({ idleMs: 50 });
    const controller = new AbortController();
    const busy = Array.from({ length: MAX_CONNECTIONS }, () =>
      caught(own.fetch(server.url, { signal: controller.signal }))
    );
    // The others still wait when this one gives up.
    const waiting = await caught(
      own.fetch(server.url, { signal: AbortSignal.timeout(50) })
    );
    expect(waiting.name).toBe('TimeoutError');
    controller.abort();
    await Promise.all(busy);
    await vi.waitFor(() => expect(server.open()).toBe(0));
  });

  it('an abort after the answer changes nothing', async () => {
    const server = await raw(socket => socket.write(page(JSON_TEXT)));
    const own = client();
    const controller = new AbortController();
    const { signal } = controller;
    const first = await own.fetch(server.url, { signal });
    expect(await first.text()).toBe(JSON_TEXT);
    controller.abort();
    await (await own.fetch(server.url)).text();
    expect(server.sockets).toHaveLength(1);
  });

  it('an abort closes the connection of an answer nobody read', async () => {
    const server = await raw(socket =>
      socket.write('HTTP/1.1 401 No\r\nContent-Length: 9\r\n\r\n')
    );
    const controller = new AbortController();
    const response = await client().fetch(server.url, {
      signal: controller.signal,
    });
    expect(response.status).toBe(401);
    expect(server.open()).toBe(1);
    controller.abort();
    await vi.waitFor(() => expect(server.open()).toBe(0));
  });

  it('a caller without a limit does not wait forever', async () => {
    const server = await raw(() => undefined);
    const error = await caught(client({ lastResortMs: 80 }).fetch(server.url));
    expect(error).toBeInstanceOf(TypeError);
    expect(causeCode(error)).toBe('ETIMEDOUT');
    await vi.waitFor(() => expect(server.open()).toBe(0));
  });

  it('an answer that takes longer than an idle connection is kept', async () => {
    const server = await serve((_req, res) => {
      setTimeout(() => res.write('{"a"'), 150);
      setTimeout(() => res.end(':1}'), 350);
    });
    const response = await client({ idleMs: 40 }).fetch(server.url);
    expect(await response.json()).toEqual({ a: 1 });
  });
});

// ------------------------------------------------------------------- sizes

describe('the size limit', () => {
  const endless = (socket: Socket) => {
    socket.write('HTTP/1.1 200 OK\r\n\r\n');
    const more = () => {
      while (!socket.destroyed && socket.write(Buffer.alloc(16_384, 32)));
    };
    socket.on('drain', more);
    more();
  };

  it('stops an endless answer at the limit', async () => {
    const server = await raw(endless);
    const response = await client().fetch(server.url, { maxBytes: 100_000 });
    expect(response.status).toBe(200);
    expect(await caught(response.text())).toBeInstanceOf(BodyTooLargeError);
    await vi.waitFor(() => expect(server.open()).toBe(0));
    expect(server.sockets[0]!.bytesWritten).toBeLessThan(20_000_000);
  });

  it('does not read what says it is too big, the head still counts', async () => {
    const server = await raw(socket =>
      socket.write('HTTP/1.1 200 OK\r\nContent-Length: 101\r\n\r\n')
    );
    const response = await client().fetch(server.url, { maxBytes: 100 });
    expect(response.headers.get('content-length')).toBe('101');
    expect(await caught(response.json())).toBeInstanceOf(BodyTooLargeError);
    await vi.waitFor(() => expect(server.open()).toBe(0));
  });

  it('exactly the limit fits', async () => {
    const server = await raw(socket => socket.write(page('x'.repeat(100))));
    const response = await client().fetch(server.url, { maxBytes: 100 });
    expect(await response.text()).toHaveLength(100);
  });

  it.each([
    ['gzip', zlib.gzipSync],
    ['deflate', zlib.deflateSync],
    ['br', zlib.brotliCompressSync],
  ])('counts what it is unpacked (%s)', async (coding, pack) => {
    const small = pack(Buffer.alloc(5_000_000, 32));
    expect(small.length).toBeLessThan(10_000);
    const server = await raw(socket =>
      socket.write(page(small, `Content-Encoding: ${coding}\r\n`))
    );
    const response = await client().fetch(server.url, { maxBytes: 100_000 });
    expect(await caught(response.text())).toBeInstanceOf(BodyTooLargeError);
  });

  it('a big device list of 6 MB arrives whole', async () => {
    const list = Array.from({ length: 300 }, (_, i) => ({
      id: i,
      name: `Zoë ${i}`,
      rest: 'ü'.repeat(10_000),
    }));
    const server = await serve((_req, res) => res.end(JSON.stringify(list)));
    expect(await (await client().fetch(server.url)).json()).toEqual(list);
  });
});

// ------------------------------------------------------------- connections

describe('connections', () => {
  it('uses one connection again, and lets it go when idle', async () => {
    const server = await serve((_req, res) => res.end(JSON_TEXT));
    const own = client({ idleMs: 100 });
    for (let i = 0; i < 5; i++) await (await own.fetch(server.url)).json();
    expect(server.sockets).toHaveLength(1);
    await vi.waitFor(() => expect(server.open()).toBe(0));
    await (await own.fetch(server.url)).json();
    expect(server.sockets).toHaveLength(2);
  });

  it.each([
    ['closed', (s: Socket) => s.end()],
    ['reset', (s: Socket) => s.resetAndDestroy()],
  ])(
    'a kept connection %s on the next request: once more',
    async (_n, shut) => {
      const server = await raw((socket, nth) =>
        nth === 0 ? socket.write(page(JSON_TEXT)) : shut(socket)
      );
      const own = client();
      for (let i = 0; i < 3; i++) {
        expect(await (await own.fetch(server.url)).json()).toEqual({ a: 1 });
      }
      expect(own.status().fallbacks).toBe(0);
    }
  );

  it('not when a byte had come, not on a new connection, not twice', async () => {
    let requests = 0;
    const partly = await raw((socket, nth) => {
      requests += 1;
      if (nth === 0) socket.write(page(JSON_TEXT));
      else socket.end('HTTP/1.1 2');
    });
    const own = client();
    await (await own.fetch(partly.url)).json();
    expect((await caught(own.fetch(partly.url))).message).toBe('fetch failed');
    expect(requests).toBe(2);

    requests = 0;
    const never = await raw(socket => {
      requests += 1;
      socket.resetAndDestroy();
    });
    expect(causeCode(await caught(own.fetch(never.url)))).toBe('ECONNRESET');
    expect(requests).toBe(1);

    // The first answers, every connection after it is reset.
    requests = 0;
    const once = await raw(socket => {
      requests += 1;
      if (requests === 1) socket.write(page(JSON_TEXT));
      else socket.resetAndDestroy();
    });
    await (await own.fetch(once.url)).json();
    expect(causeCode(await caught(own.fetch(once.url)))).toBe('ECONNRESET');
    expect(requests).toBe(3);
  });

  it('a server that closes idle connections, asked right at that moment', async () => {
    const server = await serve((_req, res) => res.end(JSON_TEXT), {
      keepAliveTimeout: 20,
    });
    const own = client();
    for (let i = 0; i < 25; i++) {
      expect(await (await own.fetch(server.url)).json()).toEqual({ a: 1 });
      await later(18 + (i % 6));
    }
    expect(own.status().fallbacks).toBe(0);
  });

  it('an idle connection that is reset hurts nobody', async () => {
    const server = await raw(socket => {
      socket.write(page(JSON_TEXT));
      setTimeout(() => socket.resetAndDestroy(), 20);
    });
    const own = client();
    await (await own.fetch(server.url)).json();
    await later(60);
    expect(await (await own.fetch(server.url)).json()).toEqual({ a: 1 });
  });

  it('many at the same time: every answer its own, few connections', async () => {
    let now = 0;
    let most = 0;
    const server = await serve((req, res) => {
      now += 1;
      most = Math.max(most, now);
      setTimeout(
        () => {
          now -= 1;
          res.end(JSON.stringify({ path: req.url }));
        },
        1 + (Number(req.url?.slice(1)) % 7)
      );
    });
    const own = client();
    const answers = await Promise.all(
      Array.from({ length: 200 }, async (_, i) =>
        (await own.fetch(server.url + i)).json()
      )
    );
    expect(answers).toEqual(
      Array.from({ length: 200 }, (_, i) => ({ path: `/${i}` }))
    );
    expect(most).toBe(MAX_CONNECTIONS);
    expect(server.sockets.length).toBeLessThanOrEqual(MAX_CONNECTIONS);
  });

  it('one slow server does not hold up another', async () => {
    const stuck = await raw(() => undefined);
    const quick = await serve((_req, res) => res.end(JSON_TEXT));
    const own = client();
    const controller = new AbortController();
    const waiting = Array.from({ length: MAX_CONNECTIONS + 5 }, () =>
      caught(own.fetch(stuck.url, { signal: controller.signal }))
    );
    expect(await (await own.fetch(quick.url)).json()).toEqual({ a: 1 });
    controller.abort();
    await Promise.all(waiting);
  });
});

// ------------------------------------------------------------------- https

describe('https', () => {
  const pair = selfSigned();
  const secure = (handler: http.RequestListener, own = pair) =>
    listen(https.createServer(own, handler), 'https');
  // From Node 24.5 and 22.19.
  const trusting = it.skipIf(tls.setDefaultCACertificates === undefined);

  function trust(pair: { cert: string }) {
    const before = tls.getCACertificates('default');
    tls.setDefaultCACertificates([...before, pair.cert]);
    cleanups.push(() => tls.setDefaultCACertificates(before));
  }

  it('refuses a certificate nobody vouches for', async () => {
    const asked = vi.fn();
    const server = await secure((_req, res) => {
      asked();
      res.end(JSON_TEXT);
    });
    const own = client();
    const theirs = await caught(fetch(server.url));
    const mine = await caught(own.fetch(server.url));
    expect(mine.message).toBe(theirs.message);
    expect(causeCode(mine)).toBe(causeCode(theirs));
    expect(causeCode(mine)).toBe('DEPTH_ZERO_SELF_SIGNED_CERT');
    expect(asked).not.toHaveBeenCalled();
    expect(own.status().fallbacks).toBe(0);
  });

  trusting('reads from a trusted one, over one connection', async () => {
    trust(pair);
    const server = await secure((req, res) => {
      res.setHeader('content-encoding', 'gzip');
      res.end(zlib.gzipSync(JSON.stringify([req.url, 'Zoë'])));
    });
    const own = client();
    for (const path of ['a', 'b']) {
      const got = await (await own.fetch(server.url + path)).json();
      expect(got).toEqual([`/${path}`, 'Zoë']);
      expect(await (await fetch(server.url + path)).json()).toEqual(got);
    }
    expect(server.sockets).toHaveLength(2); // one each
  });

  trusting('refuses a trusted certificate of another address', async () => {
    const other = selfSigned('10.0.0.1');
    trust(other);
    const server = await secure((_req, res) => res.end(JSON_TEXT), other);
    const code = 'ERR_TLS_CERT_ALTNAME_INVALID';
    expect(causeCode(await caught(fetch(server.url)))).toBe(code);
    expect(causeCode(await caught(client().fetch(server.url)))).toBe(code);
  });

  trusting('a kept connection the server just closed: again', async () => {
    trust(pair);
    let requests = 0;
    const server = await secure((req, res) => {
      requests += 1;
      if (requests === 2) req.socket.end();
      else res.end(JSON_TEXT);
    });
    const own = client();
    await (await own.fetch(server.url)).json();
    expect(await (await own.fetch(server.url)).json()).toEqual({ a: 1 });
    expect(requests).toBe(3);
  });
});

// -------------------------------------------------------------- safety net

describe('the safety net', () => {
  const real = () => vi.fn(globalThis.fetch);

  it('an answer that only fetch can read: that one by fetch, and counted', async () => {
    const odd = 'HTTP/1.1 200 OK\r\nBad Name: x\r\n\r\n';
    const server = await raw(socket => socket.end(odd));
    const stand = vi.fn(async () => new Response(JSON_TEXT));
    const own = client({ now: () => 1234, fetch: stand });
    const signal = new AbortController().signal;
    const headers = { 'X-Homey-ID': 'h' };
    const response = await own.fetch(server.url, { headers, signal });
    expect(await response.json()).toEqual({ a: 1 });
    expect(stand.mock.calls).toEqual([
      [server.url, { method: 'GET', headers, signal }],
    ]);
    expect(own.status()).toEqual({
      fallbacks: 1,
      solved: 1,
      lastAt: 1234,
      lastReason: 'HPE_INVALID_HEADER_TOKEN',
    });
    // The next request tries its own way first again.
    const good = await serve((_req, res) => res.end('2'));
    expect(await (await own.fetch(good.url)).json()).toBe(2);
    expect(stand).toHaveBeenCalledTimes(1);
  });

  it('a mistake in node:http itself', async () => {
    const server = await serve((_req, res) => res.end(JSON_TEXT));
    const own = client({ fetch: real() });
    vi.spyOn(http, 'request').mockImplementation(() => {
      throw new TypeError(`cannot read x of undefined at ${server.url}`);
    });
    expect(await (await own.fetch(server.url)).json()).toEqual({ a: 1 });
    expect(own.status()).toMatchObject({
      fallbacks: 1,
      solved: 1,
      lastReason: 'TypeError',
    });
  });

  it('a body that cannot be read or unpacked: the whole answer again', async () => {
    let requests = 0;
    const server = await raw(socket => {
      requests += 1;
      if (requests % 2 === 0) socket.write(page(JSON_TEXT));
      else if (requests === 1) {
        socket.end(
          `HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n${JSON_TEXT}`
        );
      } else {
        socket.end(page('not gzip at all', 'Content-Encoding: gzip\r\n'));
      }
    });
    const own = client({ fetch: real() });
    expect(await (await own.fetch(server.url)).json()).toEqual({ a: 1 });
    expect(own.status().lastReason).toBe('HPE_INVALID_CHUNK_SIZE');
    expect(await (await own.fetch(server.url)).json()).toEqual({ a: 1 });
    expect(own.status().lastReason).toBe('Z_DATA_ERROR');
    expect(own.status()).toMatchObject({ fallbacks: 2, solved: 2 });
  });

  it('cut off without a length on a closing connection: as fetch says', async () => {
    const server = await raw(socket =>
      socket.end(
        `HTTP/1.1 200 OK\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n7\r\n${JSON_TEXT}\r\n`
      )
    );
    const own = client({ fetch: real() });
    expect(await outcome(own.fetch, server.url)).toEqual(
      await outcome(fetch as unknown as AnyFetch, server.url)
    );
    expect(own.status().lastReason).toBe('NO_END_OF_BODY');
  });

  it('another answer the second time is not passed off as the first', async () => {
    const server = await raw(socket =>
      socket.end(page('no gzip', 'Content-Encoding: gzip\r\n'))
    );
    const own = client({
      fetch: async () => new Response('{"error":"x"}', { status: 500 }),
    });
    const response = await own.fetch(server.url);
    const error = await caught(response.json());
    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toBe('terminated');
  });

  it('keeps to the size limit in the second reading too', async () => {
    const server = await raw(socket =>
      socket.end(page('no gzip', 'Content-Encoding: gzip\r\n'))
    );
    const own = client({ fetch: async () => new Response('x'.repeat(101)) });
    const response = await own.fetch(server.url, { maxBytes: 100 });
    expect(await caught(response.text())).toBeInstanceOf(BodyTooLargeError);
  });

  it('keeps to the time limit of the caller', async () => {
    const server = await raw(socket => socket.end('nonsense\r\n\r\n'));
    const own = client({
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason)
          );
        }),
    });
    const error = await caught(
      own.fetch(server.url, { signal: AbortSignal.timeout(60) })
    );
    expect(error.name).toBe('TimeoutError');
    expect(own.status()).toMatchObject({ fallbacks: 1, solved: 0 });
  });

  it('not for the network, a limit or a status', async () => {
    const stand = vi.fn();
    const own = client({ fetch: stand });
    const server = await raw((socket, _nth, request) => {
      if (request.includes('/500')) socket.end('HTTP/1.1 500 X\r\n\r\n');
      if (request.includes('/reset')) socket.resetAndDestroy();
      if (request.includes('/big')) socket.write(page('x'.repeat(50)));
    });
    expect((await own.fetch(`${server.url}500`)).status).toBe(500);
    await caught(own.fetch(`${server.url}reset`));
    const big = await own.fetch(`${server.url}big`, { maxBytes: 10 });
    await caught(big.text());
    await caught(own.fetch(server.url, { signal: AbortSignal.timeout(30) }));
    expect(stand).not.toHaveBeenCalled();
    expect(own.status().fallbacks).toBe(0);
  });

  it('sorts the errors', () => {
    const coded = (code: string) => Object.assign(new Error(), { code });
    for (const code of [
      'ECONNREFUSED',
      'ECONNRESET',
      'EAI_AGAIN',
      'ENOTFOUND',
      'EHOSTUNREACH',
      'EPIPE',
      'EPROTO',
      'ERR_TLS_CERT_ALTNAME_INVALID',
      'ERR_SSL_WRONG_VERSION_NUMBER',
      'CERT_HAS_EXPIRED',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    ]) {
      expect([code, isOwnFault(coded(code))]).toEqual([code, false]);
    }
    for (const code of [
      'HPE_INVALID_CONSTANT',
      'ERR_INVALID_CHAR',
      'ERR_STREAM_DESTROYED',
      'Z_DATA_ERROR',
    ]) {
      expect([code, isOwnFault(coded(code))]).toEqual([code, true]);
    }
    expect(isOwnFault(new TypeError('x is undefined'))).toBe(true);
    expect(isOwnFault('?')).toBe(true);
  });
});

describe('no address, token or answer in an error', () => {
  it('whatever goes wrong', async () => {
    const own = client({
      // As fetch does with a header it does not accept: it quotes it.
      fetch: async (url, init) => {
        throw new TypeError(`${url} ${JSON.stringify(init.headers)}`);
      },
    });
    const server = await raw((socket, _nth, request) => {
      if (request.includes('/cut')) {
        socket.end('HTTP/1.1 200 OK\r\nContent-Length: 99\r\n\r\nsecret-page');
      } else socket.end('secret-page\r\n\r\n');
    });
    const headers = { Authorization: 'Bearer secret-token' };
    const refused = net.createServer();
    await new Promise<void>(r => refused.listen(0, '127.0.0.1', () => r()));
    const { port } = refused.address() as AddressInfo;
    await new Promise<void>(r => refused.close(() => r()));
    const errors = [
      await caught(own.fetch(`http://127.0.0.1:${port}/`, { headers })),
      await caught(own.fetch(server.url, { headers })),
      await caught(
        own.fetch(`${server.url}cut`, { headers }).then(r => r.text())
      ),
      await caught(
        own.fetch(server.url, {
          headers: { Authorization: 'Bearer secret-token\n' },
        })
      ),
    ];
    for (const error of errors) {
      const all = inspect(error, { depth: 9, showHidden: true });
      expect(all).not.toMatch(/secret|127\.0\.0\.1/);
    }
    expect(JSON.stringify(own.status())).not.toMatch(/secret|127\.0\.0\.1/);
  });
});
