import http from 'node:http';
import https from 'node:https';
import type { Socket } from 'node:net';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

/**
 * 0.6.3: GET over `node:http` and `node:https`, for the three places that
 * read over the network: the Homey Web API, the P1 meter and Open-Meteo.
 * They used Node's `fetch`, which costs 7 to 9 MB of memory from the
 * first call on (measured on a pc, the whole app for two days).
 *
 * It gives the same answers as `fetch`, and fails the same way: an abort
 * rejects with the reason of the signal, anything on the network with a
 * TypeError ("fetch failed", or "terminated" in the body) whose `cause` has
 * a code. `http-client.test.ts` holds the two next to each other.
 *
 * Different on purpose:
 *  - the whole answer is read at once, at most `maxBytes` of it;
 *  - a kept connection that the server had just closed is no failure: the
 *    GET goes once more, over a new one;
 *  - an error never holds an address, a header or a part of the answer.
 *
 * Safety net: when this client itself fails (no time limit, no network, no
 * HTTP status: `isOwnFault`), that one request is done by `fetch` after all.
 * `status()` counts it, for tab Systeem.
 */

export interface HttpInit {
  method?: 'GET';
  headers?: Record<string, string>;
  /** The caller's time limit; it covers the connection up to the last byte. */
  signal?: AbortSignal;
  /** Most bytes of the answer, packed and unpacked. */
  maxBytes?: number;
}

/** The part of a fetch Response that the app uses. */
export interface HttpResponse {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export interface HttpStatus {
  /** Requests that `fetch` did after all, since the start. */
  fallbacks: number;
  /** How many of those `fetch` did get an answer to. */
  solved: number;
  /** The last one: when (epoch ms), and the code of what went wrong. */
  lastAt: number | null;
  lastReason: string | null;
}

export interface HttpClientDeps {
  now?: () => number;
  /** Stand-in for Node's `fetch` (the safety net). */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Both only shorter in the tests. */
  idleMs?: number;
  lastResortMs?: number;
}

/** A device list is 0.1 to 6 MB; more than this does not fit on a Homey. */
export const MAX_BODY_BYTES = 32 * 1024 * 1024;
/** Per server; more wait for their turn, within their own time limit. */
export const MAX_CONNECTIONS = 10;
/** An idle connection is kept this long, as `fetch` does. */
const IDLE_MS = 4_000;
/** Every caller has a limit of its own (5 to 20 s); this is for a mistake. */
const LAST_RESORT_MS = 60_000;
const MAX_REDIRECTS = 20;

/**
 * What `fetch` sends (without `br`: unpacking that takes megabytes), so a
 * meter or a Homey sees the same request as before.
 */
const HEADERS: Record<string, string> = {
  accept: '*/*',
  'accept-language': '*',
  'sec-fetch-mode': 'cors',
  'user-agent': 'node',
  'accept-encoding': 'gzip, deflate',
};

/** The answer is larger than `maxBytes`; reading stopped there. */
export class BodyTooLargeError extends Error {
  constructor() {
    super('answer too large');
    this.name = 'BodyTooLargeError';
  }
}

/** A failure on the network, in the form `fetch` gives it. */
class NetworkError extends TypeError {
  constructor(message: 'fetch failed' | 'terminated', code: string) {
    super(message, { cause: Object.assign(new Error(code), { code }) });
    this.name = 'TypeError';
  }
}

/** A kept connection was closed before one byte of the answer came. */
class StaleConnection extends Error {}

/**
 * Cut off where no length was promised, on a connection that would close
 * anyway: that may be how this server ends. The `fetch` of Node 24 and 26
 * calls it a failure; the one of Homey's Node 22 is not checked. So let
 * `fetch` say.
 */
const NO_END = 'NO_END_OF_BODY';

const codeOf = (error: unknown): string | null => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,60}$/.test(code)
    ? code
    : null;
};

// Node's own words for "the network" (ECONNREFUSED, ENOTFOUND, EAI_AGAIN),
// for TLS, and for a certificate that is not trusted (OpenSSL's names).
const NETWORK_CODE =
  /^(?:E(?!RR_)[A-Z0-9_]+|ERR_(?:TLS|SSL|SOCKET)_\w+|(?:UNABLE_TO|CERT|CRL|DEPTH_ZERO|SELF_SIGNED|INVALID_CA|INVALID_PURPOSE|PATH_LENGTH|HOSTNAME)\w*)$/;

/**
 * Whether the client itself is at fault: not the network, not a limit. An
 * answer that Node's parser refuses (HPE_…) counts as well: `fetch` has a
 * parser of its own.
 */
export function isOwnFault(error: unknown): boolean {
  if (error instanceof NetworkError || error instanceof BodyTooLargeError) {
    return false;
  }
  const code = codeOf(error);
  return code === null || !NETWORK_CODE.test(code);
}

/** An error as the caller gets it: no text of Node's, which has addresses. */
function asFetch(
  error: unknown,
  message: 'fetch failed' | 'terminated'
): unknown {
  return error instanceof NetworkError || error instanceof BodyTooLargeError
    ? error
    : new NetworkError(message, codeOf(error) ?? 'ECONNRESET');
}

/** An http(s) address without a name and password in it, or an error. */
function parseUrl(address: string, base?: URL): URL {
  let url: URL | null = null;
  try {
    url = new URL(address, base);
  } catch {
    // Not an address.
  }
  if (
    url === null ||
    !/^https?:$/.test(url.protocol) ||
    url.username !== '' ||
    url.password !== ''
  ) {
    throw new NetworkError('fetch failed', 'BAD_URL');
  }
  return url;
}

/** One answer: the head at once, the body when its last byte is in. */
interface Exchange {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Promise<Buffer>;
  /** Not interested in the body: closes the connection. */
  drop(): void;
}

function headerOf(headers: http.IncomingHttpHeaders, name: string) {
  const value = headers[name.toLowerCase()];
  return Array.isArray(value) ? value.join(', ') : (value ?? null);
}

/** Whether the server closes after this answer, and gave no length. */
function endsByClosing(res: http.IncomingMessage): boolean {
  if (res.headers['content-length'] !== undefined) return false;
  const connection = res.headers.connection ?? '';
  return res.httpVersion === '1.0'
    ? !/keep-alive/i.test(connection)
    : /\bclose\b/i.test(connection);
}

const SYNC = { finishFlush: zlib.constants.Z_SYNC_FLUSH };
const gunzip = promisify<Buffer, zlib.ZlibOptions, Buffer>(zlib.gunzip);
const inflate = promisify<Buffer, zlib.ZlibOptions, Buffer>(zlib.inflate);
const inflateRaw = promisify<Buffer, zlib.ZlibOptions, Buffer>(zlib.inflateRaw);
const unbrotli = promisify<Buffer, zlib.BrotliOptions, Buffer>(
  zlib.brotliDecompress
);

/** Undoes Content-Encoding; an unknown one is left as it is, as fetch does. */
async function unpack(
  packed: Buffer,
  encoding: string | null,
  maxOutputLength: number
): Promise<Buffer> {
  const codings = (encoding ?? '')
    .toLowerCase()
    .split(',')
    .map(c => c.trim())
    .filter(c => c !== '');
  if (!codings.every(c => /^(?:(?:x-)?gzip|deflate|br)$/.test(c))) {
    return packed;
  }
  let bytes = packed;
  try {
    for (const coding of codings.reverse()) {
      if (bytes.length === 0) return bytes;
      if (coding === 'br') {
        bytes = await unbrotli(bytes, { maxOutputLength });
      } else if (coding === 'deflate') {
        // With the zlib head, or without: both are called "deflate".
        const headed = ((bytes[0] ?? 0) & 0x0f) === 8;
        bytes = await (headed ? inflate : inflateRaw)(bytes, {
          ...SYNC,
          maxOutputLength,
        });
      } else {
        bytes = await gunzip(bytes, { ...SYNC, maxOutputLength });
      }
    }
  } catch (error) {
    if (codeOf(error) === 'ERR_BUFFER_TOO_LARGE') throw new BodyTooLargeError();
    throw error;
  }
  return bytes;
}

/** UTF-8, without a leading byte order mark, as text() of a Response. */
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** The part of a web stream reader that the bounded read uses. */
export interface ByteReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(): Promise<void>;
}

/**
 * The body of a fetch Response as text, read chunk by chunk and stopped as
 * soon as it passes the limit; null when it is too large. Throws when the
 * read fails (an abort after the time limit included).
 */
export async function readBounded(
  body: { getReader(): ByteReader },
  limit: number
): Promise<string | null> {
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value === undefined) continue;
    size += value.byteLength;
    if (size > limit) {
      release(() => reader.cancel());
      return null;
    }
    parts.push(value);
  }
  return decode(Buffer.concat(parts));
}

/** Lets go of a body that is not read to the end, without waiting for it. */
export function release(cancel: () => Promise<void>): void {
  try {
    cancel().catch(() => undefined);
  } catch {
    // Nothing to release, or already released.
  }
}

export class HttpClient {
  private agents: Map<string, http.Agent> | null = null;
  private readonly counted: HttpStatus = {
    fallbacks: 0,
    solved: 0,
    lastAt: null,
    lastReason: null,
  };

  constructor(private readonly deps: HttpClientDeps = {}) {}

  status(): HttpStatus {
    return { ...this.counted };
  }

  /** As the global `fetch`, for a GET. An arrow: it is handed on as it is. */
  readonly fetch = async (
    url: string,
    init: HttpInit = {}
  ): Promise<HttpResponse> => {
    let exchange: Exchange;
    try {
      init.signal?.throwIfAborted();
      exchange = await this.follow(url, init);
    } catch (error) {
      if (init.signal?.aborted) throw init.signal.reason;
      if (isOwnFault(error)) return this.byFetch(error, url, init);
      throw asFetch(error, 'fetch failed');
    }
    const { status, headers } = exchange;
    const text = () => this.textOf(exchange, url, init);
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: { get: name => headerOf(headers, name) },
      text,
      json: async () => JSON.parse(await text()) as unknown,
    };
  };

  /** Closes the kept connections (for the tests). */
  close(): void {
    for (const agent of this.agents?.values() ?? []) agent.destroy();
    this.agents = null;
  }

  private async textOf(
    exchange: Exchange,
    url: string,
    init: HttpInit
  ): Promise<string> {
    const limit = init.maxBytes ?? MAX_BODY_BYTES;
    try {
      const bytes = await unpack(
        await exchange.body,
        headerOf(exchange.headers, 'content-encoding'),
        limit
      );
      init.signal?.throwIfAborted();
      return decode(bytes);
    } catch (error) {
      if (init.signal?.aborted) throw init.signal.reason;
      if (!isOwnFault(error)) throw asFetch(error, 'terminated');
      const again = await this.byFetch(error, url, init);
      // Another answer than the caller was told about.
      if (again.status !== exchange.status) {
        release(async () => again.body?.cancel());
        throw new NetworkError('terminated', 'ECONNRESET');
      }
      if (again.body === null) return '';
      try {
        const text = await readBounded(again.body, limit);
        if (text !== null) return text;
      } catch (late) {
        if (init.signal?.aborted) throw init.signal.reason;
        throw asFetch(late, 'terminated');
      }
      throw new BodyTooLargeError();
    }
  }

  /** The safety net. What it throws never quotes the request. */
  private async byFetch(
    why: unknown,
    url: string,
    init: HttpInit
  ): Promise<Response> {
    const reason = codeOf(why) ?? (why instanceof Error ? why.name : 'unknown');
    this.counted.fallbacks += 1;
    this.counted.lastAt = (this.deps.now ?? Date.now)();
    this.counted.lastReason = reason.slice(0, 60);
    try {
      const response = await (this.deps.fetch ?? globalThis.fetch)(url, {
        method: 'GET',
        headers: init.headers,
        signal: init.signal,
      });
      this.counted.solved += 1;
      return response;
    } catch (error) {
      if (init.signal?.aborted) throw init.signal.reason;
      const cause = (error as { cause?: unknown } | null)?.cause;
      throw new NetworkError(
        'fetch failed',
        codeOf(cause) ?? this.counted.lastReason
      );
    }
  }

  /** GET, and on to where the server points, as fetch does. */
  private async follow(address: string, init: HttpInit): Promise<Exchange> {
    const headers: Record<string, string> = { ...HEADERS };
    for (const [name, value] of Object.entries(init.headers ?? {})) {
      headers[name.toLowerCase()] = value;
    }
    let url = parseUrl(address);
    for (let hops = 0; ; hops += 1) {
      const exchange = await this.exchange(url, headers, init);
      const to = headerOf(exchange.headers, 'location');
      if (![301, 302, 303, 307, 308].includes(exchange.status) || !to) {
        return exchange;
      }
      exchange.drop();
      if (hops === MAX_REDIRECTS) {
        throw new NetworkError('fetch failed', 'TOO_MANY_REDIRECTS');
      }
      const next = parseUrl(to, url);
      if (next.origin !== url.origin) {
        // Credentials are for the server they were meant for.
        delete headers.authorization;
        delete headers.cookie;
        delete headers['proxy-authorization'];
      }
      url = next;
    }
  }

  private async exchange(
    url: URL,
    headers: Record<string, string>,
    init: HttpInit
  ): Promise<Exchange> {
    try {
      return await this.send(url, headers, init, 'kept');
    } catch (error) {
      if (!(error instanceof StaleConnection)) throw error;
      init.signal?.throwIfAborted();
      return this.send(url, headers, init, 'new');
    }
  }

  private agent(protocol: string, kind: 'kept' | 'new'): http.Agent {
    this.agents ??= new Map();
    const key = `${protocol}${kind}`;
    let agent = this.agents.get(key);
    if (agent === undefined) {
      const options: http.AgentOptions =
        kind === 'new'
          ? { keepAlive: false, maxSockets: MAX_CONNECTIONS }
          : {
              keepAlive: true,
              maxSockets: MAX_CONNECTIONS,
              maxFreeSockets: 4,
              scheduling: 'lifo',
              // Only while nobody uses it; `timeout` in the request below
              // is for a connection in use.
              timeout: this.deps.idleMs ?? IDLE_MS,
            };
      agent =
        protocol === 'https:'
          ? new https.Agent(options)
          : new http.Agent(options);
      this.agents.set(key, agent);
    }
    return agent;
  }

  /**
   * One request over one connection. Whatever happens it ends once
   * (`finish`), and the connection is then kept for the next request or
   * closed, never left open.
   */
  private send(
    url: URL,
    headers: Record<string, string>,
    init: HttpInit,
    kind: 'kept' | 'new'
  ): Promise<Exchange> {
    const { signal } = init;
    const limit = init.maxBytes ?? MAX_BODY_BYTES;
    const lastResortMs = this.deps.lastResortMs ?? LAST_RESORT_MS;
    return new Promise<Exchange>((resolve, reject) => {
      // Throws on a header that cannot be sent; nothing to clean up yet.
      const req = (url.protocol === 'https:' ? https : http).request(url, {
        method: 'GET',
        headers,
        agent: this.agent(url.protocol, kind),
        timeout: lastResortMs,
      });
      const chunks: Buffer[] = [];
      let size = 0;
      let socket: Socket | null = null;
      let answered = false; // a byte of the answer came
      let failure: Error | null = null; // of the connection, after the head
      let over = false;
      let giveBody: (bytes: Buffer) => void = () => undefined;
      let failBody: ((error: unknown) => void) | null = null;

      const onByte = () => {
        answered = true;
      };
      const onAbort = () => finish(signal?.reason ?? new Error('aborted'));
      const lastResort = setTimeout(
        () => finish(new NetworkError('fetch failed', 'ETIMEDOUT')),
        lastResortMs
      );
      lastResort.unref?.();

      const finish = (error: unknown) => {
        if (over) return;
        over = true;
        clearTimeout(lastResort);
        signal?.removeEventListener('abort', onAbort);
        socket?.removeListener('data', onByte);
        if (error === null) {
          giveBody(Buffer.concat(chunks, size));
          return;
        }
        chunks.length = 0;
        req.destroy();
        (failBody ?? reject)(error);
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      req.on('socket', given => {
        if (over) return;
        socket = given;
        given.once('data', onByte);
      });
      // Stays on for good: a connection can fail after its answer.
      req.on('error', error => {
        // With the head in, the answer itself tells how it ended: a reset
        // after the last byte is no failure.
        if (failBody !== null) {
          failure = error;
          return;
        }
        const stale =
          req.reusedSocket &&
          !answered &&
          /^(?:ECONNRESET|EPIPE)$/.test(codeOf(error) ?? '');
        finish(stale ? new StaleConnection() : error);
      });
      req.on('close', () => {
        if (failBody === null) finish(connectionLost());
      });
      req.on('response', res => {
        const body = new Promise<Buffer>((give, fail) => {
          giveBody = give;
          failBody = fail;
        });
        // Nobody may ask for it (an error page): then it fails unseen.
        body.catch(() => undefined);
        const cut = () => {
          const own = failure !== null && isOwnFault(failure);
          if (own) finish(failure);
          else if (endsByClosing(res)) {
            finish(Object.assign(new Error(NO_END), { code: NO_END }));
          } else finish(connectionLost());
        };
        res.on('data', (chunk: Buffer) => {
          if (over) return;
          size += chunk.length;
          if (size > limit) finish(new BodyTooLargeError());
          else chunks.push(chunk);
        });
        res.on('end', () => (res.complete ? finish(null) : cut()));
        res.on('error', cut);
        res.on('close', cut);
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body,
          drop: () => finish(connectionLost()),
        });
        // A page that says it is too big is not read.
        if (Number(res.headers['content-length']) > limit) {
          finish(new BodyTooLargeError());
        }
      });
      req.end();
    });
  }
}

const connectionLost = (): Error =>
  Object.assign(new Error('connection lost'), { code: 'ECONNRESET' });

/** The one client of the app, so that connections and `status()` are shared. */
export const httpClient = new HttpClient();
