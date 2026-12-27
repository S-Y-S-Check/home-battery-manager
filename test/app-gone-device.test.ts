import { describe, expect, it, vi } from 'vitest';
import type { ShadowDeps } from '../lib/ems/shadow';
import * as houseSide from '../lib/roles/house-side';
import { parseDevice, parseDevices } from '../lib/webapi/devices';
import { HomeyWebApi } from '../lib/webapi/homey-web-api';
import { appClass } from './app-class';

/**
 * 0.7.1: what app.ts gives the plan service for a device that Homey no longer
 * has for the app. Until 0.7.0 the answer (404 or 403) went through as an
 * error, and that broke off the whole check of every minute.
 */
interface AppParts {
  startShadow(): void;
}

function deviceOf(status: number | Error): ShadowDeps['device'] {
  let deps: ShadowDeps | null = null;
  class ShadowService {
    constructor(d: ShadowDeps) {
      deps = d;
    }
    start(): void {}
  }
  const { prototype } = appClass<AppParts>({
    './lib/ems/shadow': { ShadowService },
    './lib/webapi/devices': { parseDevice, parseDevices },
    './lib/roles/house-side': houseSide,
  });
  const webApi = new HomeyWebApi({
    getLocalUrl: async () => 'http://homey.test',
    getOwnerApiToken: async () => 'token',
    getHomeyId: async () => null,
    fetch: async () => {
      if (status instanceof Error) throw status;
      return {
        status,
        ok: status === 200,
        json: async () =>
          status === 200
            ? {
                id: 'plug',
                name: 'Plug',
                capabilitiesObj: {
                  measure_power: { type: 'number', value: 2438 },
                },
              }
            : { error: 'x' },
      };
    },
  });
  const self = Object.assign(Object.create(prototype) as AppParts, {
    log: vi.fn(),
    error: vi.fn(),
    webApi,
  });
  self.startShadow();
  return deps!.device;
}

describe('app.ts: one device for the checks of every minute', () => {
  it('as Homey has it', async () => {
    const d = await deviceOf(200)!('plug');
    expect(d?.capabilities.measure_power?.value).toBe(2438);
  });

  it.each([404, 403])('HTTP %i: no device, and no error', async status => {
    await expect(deviceOf(status)!('plug')).resolves.toBeNull();
  });

  it('no answer of Homey: an error, as before', async () => {
    await expect(deviceOf(503)!('plug')).rejects.toThrow('503');
    await expect(deviceOf(new Error('timeout'))!('plug')).rejects.toThrow(
      'timeout'
    );
  });
});
