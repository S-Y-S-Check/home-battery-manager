import { describe, expect, it, vi } from 'vitest';
import {
  HomeyWebApi,
  isAllowedPath,
  WebApiError,
  type FetchInitLike,
  type FetchLike,
} from './homey-web-api';

function setup(
  responses: { status: number; body?: unknown }[] = [{ status: 200, body: {} }]
) {
  const calls: { url: string; init: FetchInitLike }[] = [];
  let i = 0;
  const fetch: FetchLike = vi.fn(async (url, init) => {
    calls.push({ url, init });
    const r = responses[Math.min(i++, responses.length - 1)] ?? { status: 200 };
    return {
      status: r.status,
      ok: r.status >= 200 && r.status < 300,
      json: async () => r.body,
    };
  });
  const getOwnerApiToken = vi
    .fn<() => Promise<string>>()
    .mockResolvedValueOnce('token-1')
    .mockResolvedValue('token-2');
  const api = new HomeyWebApi({
    getLocalUrl: async () => 'http://127.0.0.1:4859/',
    getOwnerApiToken,
    getHomeyId: async () => 'homey-id',
    fetch,
  });
  return { api, calls, fetch, getOwnerApiToken };
}

describe('HomeyWebApi', () => {
  it('sends GET with the owner token and the Homey id', async () => {
    const { api, calls } = setup([{ status: 200, body: { a: { id: 'a' } } }]);
    await expect(api.getDevices()).resolves.toEqual({ a: { id: 'a' } });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      'http://127.0.0.1:4859/api/manager/devices/device'
    );
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.headers).toEqual({
      Authorization: 'Bearer token-1',
      'X-Homey-ID': 'homey-id',
    });
  });

  it('builds the device, zone and insights paths', async () => {
    const { api, calls } = setup();
    await api.getDevice('55555555-5555-4555-8555-555555555555');
    await api.getZones();
    await api.getInsightLogs();
    await api.getInsightEntries(
      'homey:device:55555555-5555-4555-8555-555555555555',
      'meter_power.consumed',
      'last31Days'
    );
    expect(calls.map(c => c.url.replace('http://127.0.0.1:4859', ''))).toEqual([
      '/api/manager/devices/device/55555555-5555-4555-8555-555555555555',
      '/api/manager/zones/zone',
      '/api/manager/insights/log',
      '/api/manager/insights/log/homey:device:55555555-5555-4555-8555-555555555555/meter_power.consumed/entry?resolution=last31Days',
    ]);
  });

  it('only ever sends GET, whatever it is asked', async () => {
    const { api, fetch } = setup();
    await api.getDevices();
    await api.getDevice('abc');
    await api.getZones();
    for (const call of (
      fetch as unknown as { mock: { calls: [string, FetchInitLike][] } }
    ).mock.calls) {
      expect(call[1].method).toBe('GET');
    }
    // No other verb exists on the client (0.3.2: the data-card run of
    // 0.2.9–0.3.1 is gone).
    const proto = Object.getOwnPropertyNames(HomeyWebApi.prototype);
    expect(
      proto.filter(n =>
        /put|post|delete|patch|set|update|create|run|trigger/i.test(n)
      )
    ).toEqual([]);
  });

  it('refuses paths outside the read-only list before any request', async () => {
    const { api, fetch } = setup();
    for (const path of [
      '/api/manager/devices/device/abc/capability/onoff',
      '/api/manager/flow/flow',
      '/api/manager/devices/device/../flow',
      '/api/manager/insights/log/a/b/entry/x',
      '/api/manager/insights/log/a b/c/entry',
      '/api/app/nl.syscheck.ems/x',
    ]) {
      await expect(api.get(path)).rejects.toThrow(/not allowed/);
    }
    await expect(api.getDevice('abc/capability/onoff')).rejects.toThrow(
      /not allowed/
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('retries once with a fresh token on 401', async () => {
    const { api, calls, getOwnerApiToken } = setup([
      { status: 401 },
      { status: 200, body: [] },
    ]);
    await expect(api.getZones()).resolves.toEqual([]);
    expect(getOwnerApiToken).toHaveBeenCalledTimes(2);
    expect(calls[1]?.init.headers.Authorization).toBe('Bearer token-2');
  });

  it('reports the HTTP status of a failed request', async () => {
    const { api } = setup([{ status: 404 }]);
    const error = (await api
      .getDevice('gone')
      .catch((e: unknown) => e)) as WebApiError;
    expect(error).toBeInstanceOf(WebApiError);
    expect(error.status).toBe(404);
    expect(String(error.message)).not.toContain('token');
  });

  it('0.7.1: null for a device Homey does not have for this app, and only then', async () => {
    const found = { id: 'here' };
    await expect(
      setup([{ status: 200, body: found }]).api.findDevice('here')
    ).resolves.toEqual(found);
    // Removed, or not one of the devices the user lets the app see.
    for (const status of [404, 403]) {
      const body = { error: 'Device Not Allowed' };
      await expect(
        setup([{ status, body }]).api.findDevice('gone')
      ).resolves.toBeNull();
      // Who asks for the device itself still hears why.
      await expect(
        setup([{ status, body }]).api.getDevice('gone')
      ).rejects.toMatchObject({ status });
    }
    // About Homey, not about the device.
    for (const status of [401, 429, 500, 502, 503]) {
      await expect(
        setup([{ status }]).api.findDevice('x')
      ).rejects.toMatchObject({ status });
    }
    const away = new HomeyWebApi({
      getLocalUrl: async () => 'http://x',
      getOwnerApiToken: async () => 't',
      getHomeyId: async () => null,
      fetch: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    await expect(away.findDevice('x')).rejects.toThrow('request failed');
  });

  it('never puts the token in an error', async () => {
    const api = new HomeyWebApi({
      getLocalUrl: async () => 'http://x',
      getOwnerApiToken: async () => 'secret-token',
      getHomeyId: async () => null,
      fetch: async (_url, init) => {
        // A fetch error that quotes the request headers.
        throw new Error(`boom ${JSON.stringify(init.headers)}`);
      },
    });
    const error = (await api
      .getZones()
      .catch((e: unknown) => e)) as WebApiError;
    expect(error).toBeInstanceOf(WebApiError);
    expect(String(error.message)).toMatch(/^request failed: boom/);
    expect(String(error.message)).not.toContain('secret-token');
  });

  it('asks again for a token after getting one failed', async () => {
    const getOwnerApiToken = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('Missing permission homey:manager:api'))
      .mockResolvedValue('t');
    const api = new HomeyWebApi({
      getLocalUrl: async () => 'http://x',
      getOwnerApiToken,
      getHomeyId: async () => null,
      fetch: async () => ({ status: 200, ok: true, json: async () => ({}) }),
    });
    await expect(api.getZones()).rejects.toThrow(/permission/);
    await expect(api.getZones()).resolves.toEqual({});
  });
});

describe("Homey's reason for a refused GET (0.2.12)", () => {
  it('names it, without the token, cut short', async () => {
    const { api } = setup([
      {
        status: 403,
        body: {
          error: 'Missing Scopes',
          error_description: 'token-1   needs\nhomey.zones',
        },
      },
    ]);
    const error = (await api
      .getZones()
      .catch((e: unknown) => e)) as WebApiError;
    expect(error.status).toBe(403);
    expect(error.message).toBe(
      'GET /api/manager/zones/zone: HTTP 403 (Missing Scopes: *** needs homey.zones)'
    );
    // An answer that is not JSON: just the status.
    const html = new HomeyWebApi({
      getLocalUrl: async () => 'http://x',
      getOwnerApiToken: async () => 't',
      getHomeyId: async () => null,
      fetch: async () => ({
        status: 502,
        ok: false,
        json: async () => {
          throw new SyntaxError('Unexpected token <');
        },
      }),
    });
    await expect(html.getZones()).rejects.toThrow(
      /^GET \/api\/manager\/zones\/zone: HTTP 502$/
    );
    const long = setup([{ status: 500, body: { message: 'x'.repeat(300) } }]);
    const cut = (await long.api
      .getZones()
      .catch((e: unknown) => e)) as WebApiError;
    expect(cut.message).toMatch(/\(x{160}…\)$/);
  });
});

describe('Homey Energie (0.3.0): read only', () => {
  it('builds the GET paths', async () => {
    const { api, calls } = setup();
    await api.getDynamicElectricityPrices('2026-12-06');
    await api.getDynamicElectricityUserCosts();
    await api.getDynamicElectricityExportedUserCosts();
    expect(calls.map(c => c.url.replace('http://127.0.0.1:4859', ''))).toEqual([
      '/api/manager/energy/price/electricity/dynamic?date=2026-12-06',
      '/api/manager/energy/price/electricity/dynamic/user-costs',
      '/api/manager/energy/price/electricity/dynamic/exported-user-costs',
    ]);
    expect(calls.every(c => c.init.method === 'GET')).toBe(true);
  });

  it('refuses a date that is not a date', async () => {
    const { api, fetch } = setup();
    await expect(
      api.getDynamicElectricityPrices('2026-12-06&x=1')
    ).rejects.toBeInstanceOf(WebApiError);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('isAllowedPath', () => {
  it('admits the read endpoints only', () => {
    expect(isAllowedPath('/api/manager/devices/device')).toBe(true);
    expect(isAllowedPath('/api/manager/devices/device/')).toBe(true);
    expect(isAllowedPath('/api/manager/zones/zone')).toBe(true);
    expect(isAllowedPath('/api/manager/devices/device/x/capability/y')).toBe(
      false
    );
    expect(isAllowedPath('/api/manager/apps/app')).toBe(false);
    // 0.6.3: the app's memory in Insights needs no path of its own.
    expect(
      isAllowedPath(
        '/api/manager/insights/log/homey:manager:apps/homey:manager:apps:nl.syscheck.ems-mem/entry'
      )
    ).toBe(true);
    expect(isAllowedPath('/api/manager/energy/price/electricity/type')).toBe(
      true
    );
    expect(isAllowedPath('/api/manager/energy/price/electricity/dynamic')).toBe(
      true
    );
    expect(
      isAllowedPath(
        '/api/manager/energy/price/electricity/dynamic/exported-user-costs'
      )
    ).toBe(true);
    expect(isAllowedPath('/api/manager/energy/reports')).toBe(false);
    expect(isAllowedPath('/api/manager/energy/report/day')).toBe(false);
    expect(
      isAllowedPath('/api/manager/energy/price/electricity/dynamic/x')
    ).toBe(false);
    // 0.3.2: Homey's weather (404 on HSS) and the flow cards are gone.
    expect(isAllowedPath('/api/manager/weather/forecast/hourly')).toBe(false);
    expect(
      isAllowedPath(
        '/api/manager/flow/flowcardaction/homey:device:x/homey:device:x:prices_json/run'
      )
    ).toBe(false);
  });
});

describe('a Homey that does not answer, or moved (0.6.9)', () => {
  const never = <T>(): Promise<T> => new Promise<T>(() => undefined);
  const ok = async () => ({ status: 200, ok: true, json: async () => ({}) });

  it('a token, address or id that never comes does not hold up what follows', async () => {
    let hang = true;
    const make = (which: 'token' | 'url' | 'id') =>
      new HomeyWebApi({
        getLocalUrl: () =>
          hang && which === 'url' ? never() : Promise.resolve('http://x'),
        getOwnerApiToken: () =>
          hang && which === 'token' ? never() : Promise.resolve('t'),
        getHomeyId: () =>
          hang && which === 'id' ? never() : Promise.resolve('h'),
        fetch: ok,
        timeoutMs: 20,
      });
    for (const which of ['token', 'url'] as const) {
      hang = true;
      const api = make(which);
      await expect(api.getZones(), which).rejects.toThrow(/no answer within/);
      hang = false;
      await expect(api.getZones(), which).resolves.toEqual({});
    }
    // The id is only a header: the request goes on without it.
    hang = true;
    await expect(make('id').getZones()).resolves.toEqual({});
  });

  it('asks the address and the token again after a network failure, not for each device', async () => {
    vi.useFakeTimers();
    try {
      let home = 'http://old';
      let up = true;
      const getLocalUrl = vi.fn(async () => home);
      const getOwnerApiToken = vi.fn(async () => 't');
      const api = new HomeyWebApi({
        getLocalUrl,
        getOwnerApiToken,
        getHomeyId: async () => 'h',
        fetch: async url => {
          if (!up || !url.startsWith(home)) throw new TypeError('fetch failed');
          return ok();
        },
      });
      await api.getZones();
      home = 'http://new';
      await expect(api.getZones()).rejects.toThrow(/request failed/);
      await expect(api.getZones()).resolves.toEqual({});
      expect(getLocalUrl).toHaveBeenCalledTimes(2);
      // Homey is away: fifty devices, not fifty sessions.
      up = false;
      for (let i = 0; i < 50; i++) {
        await expect(api.getZones()).rejects.toThrow();
      }
      expect(getOwnerApiToken).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(31_000);
      for (let i = 0; i < 50; i++) {
        await expect(api.getZones()).rejects.toThrow();
      }
      expect(getOwnerApiToken).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an HTTP error says nothing about the address', async () => {
    const { api, getOwnerApiToken } = setup([{ status: 500 }, { status: 200 }]);
    await expect(api.getZones()).rejects.toThrow(/HTTP 500/);
    await api.getZones();
    expect(getOwnerApiToken).toHaveBeenCalledTimes(1);
  });
});
