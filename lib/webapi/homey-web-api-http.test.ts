import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { httpClient } from '../http-client';
import {
  HomeyWebApi,
  WebApiError,
  type FetchLike,
  type HomeyWebApiDeps,
} from './homey-web-api';

/**
 * 0.6.3: the Homey Web API over a real connection, with the app's own HTTP
 * client and with Node's `fetch`, which it replaces: the same answers.
 */

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});

async function homey(
  handler: http.RequestListener,
  deps: Partial<HomeyWebApiDeps> = {}
) {
  const sockets = new Set<Socket>();
  const tokens: unknown[] = [];
  const server = http.createServer((req, res) => {
    tokens.push(req.headers.authorization);
    handler(req, res);
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  let nth = 0;
  const api = new HomeyWebApi({
    getLocalUrl: async () =>
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    getOwnerApiToken: async () => `token-${++nth}`,
    getHomeyId: async () => 'homey-id',
    ...deps,
  });
  return { api, sockets, tokens };
}

const failed = async (p: Promise<unknown>): Promise<WebApiError> => {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error).toBeInstanceOf(WebApiError);
  return error as WebApiError;
};

const DEVICES = {
  a: { id: 'a', name: 'Zoë – wasmachine ☀', capabilitiesObj: { x: 1.5 } },
};

describe.each([
  ['the own client', undefined],
  ['fetch', globalThis.fetch as unknown as FetchLike],
])('over a real connection: %s', (_name, fetch) => {
  const deps = fetch ? { fetch } : {};

  it('reads the devices', async () => {
    const { api, tokens } = await homey(
      (_req, res) => res.end(JSON.stringify(DEVICES)),
      deps
    );
    expect(await api.getDevices()).toEqual(DEVICES);
    expect(tokens).toEqual(['Bearer token-1']);
  });

  it('401, then 200 with a fresh token', async () => {
    const { api, tokens, sockets } = await homey((req, res) => {
      if (req.headers.authorization === 'Bearer token-1') {
        // Its page never ends: nobody waits for it.
        res.writeHead(401, { 'content-length': 50 }).write('{');
      } else res.end('[1]');
    }, deps);
    expect(await api.getZones()).toEqual([1]);
    expect(tokens).toEqual(['Bearer token-1', 'Bearer token-2']);
    // The refused one is closed; only the other may be kept. (The fetch of
    // Node 22, which Homey runs, keeps it for a while; so below.)
    if (!fetch) await vi.waitFor(() => expect(sockets.size).toBeLessThan(2));
    expect(await api.getZones()).toEqual([1]);
    expect(tokens[2]).toBe('Bearer token-2');
  });

  it('401 twice: the status, and Homey’s reason without the token', async () => {
    const { api, tokens } = await homey((req, res) => {
      res.statusCode = 401;
      res.end(JSON.stringify({ error: `no ${req.headers.authorization}` }));
    }, deps);
    const error = await failed(api.getZones());
    expect(error.status).toBe(401);
    expect(error.message).toBe(
      'GET /api/manager/zones/zone: HTTP 401 (no Bearer ***)'
    );
    expect(tokens).toHaveLength(2);
  });

  it.each([
    ['no answer', () => undefined],
    [
      'an answer that stops halfway',
      (_req: unknown, res: http.ServerResponse) => {
        res.write('{"a":{"id":');
      },
    ],
  ])('%s: the time limit, and the connection closed', async (_n, handler) => {
    const { api, sockets } = await homey(handler, { ...deps, timeoutMs: 80 });
    const started = Date.now();
    const error = await failed(api.getDevices());
    expect(error.status).toBeNull();
    expect(error.message).toBe('request failed: This operation was aborted');
    expect(Date.now() - started).toBeLessThan(5_000);
    if (!fetch) await vi.waitFor(() => expect(sockets.size).toBe(0));
  });

  it('an error page that stops halfway: still its status', async () => {
    const { api } = await homey(
      (_req, res) => res.writeHead(500).write('{"error":'),
      { ...deps, timeoutMs: 80 }
    );
    const error = await failed(api.getDevices());
    expect(error.status).toBe(500);
    expect(error.message).toBe('GET /api/manager/devices/device: HTTP 500');
  });

  it('cut off, or no JSON: an error, no half answer', async () => {
    let requests = 0;
    const { api } = await homey((_req, res) => {
      requests += 1;
      if (requests > 1) res.end('{"a":');
      else {
        res.writeHead(200, { 'content-length': 50 }).write('{"a":1}');
        setTimeout(() => res.destroy(), 20);
      }
    }, deps);
    expect((await failed(api.getDevices())).message).toBe(
      'request failed: terminated'
    );
    await expect(api.getDevices()).rejects.toThrow(SyntaxError);
  });

  it('Homey gone: no address and no token in the error', async () => {
    const { api } = await homey(() => undefined, {
      ...deps,
      getLocalUrl: async () => 'http://127.0.0.1:1/',
    });
    const error = await failed(api.getDevices());
    expect(error.message).toBe('request failed: fetch failed');
  });
});

it('none of this needed the safety net', () => {
  expect(httpClient.status()).toEqual({
    fallbacks: 0,
    solved: 0,
    lastAt: null,
    lastReason: null,
  });
});
