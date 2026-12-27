/**
 * 0.7.2: what the app asks of Homey before it is installed: the permissions,
 * and (`apiScopes`, since Homey 13.7.1) which part of Homey's Web API it may
 * use. The four read scopes must be enough for every question the app has, or
 * it answers 403 on a new Homey, and no more than that. Which question needs
 * which scope comes from Athom's own specification (homey-api).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { HomeyWebApi, isAllowedPath } from '../../lib/webapi/homey-web-api';

const ROOT = process.cwd();
const read = (...parts: string[]): string =>
  readFileSync(path.join(ROOT, ...parts), 'utf8');

interface Operation {
  method: string;
  path: string;
  scopes: string[];
}
const spec = JSON.parse(
  read('node_modules/homey-api/assets/specifications/HomeyAPIV3Local.json')
) as {
  managers: Record<
    string,
    { id: string; operations: Record<string, Operation> }
  >;
};

/** The scopes Athom names for a GET on this path; null: not in the list. */
function scopesOf(pathname: string): string[] | null {
  const m = /^\/api\/manager\/([a-z]+)(\/.*)$/.exec(pathname);
  if (m === null) throw new Error(`no manager in ${pathname}`);
  const manager = Object.values(spec.managers).find(x => x.id === m[1]);
  const fits = (o: Operation): boolean =>
    o.method.toLowerCase() === 'get' &&
    new RegExp(`^${o.path.replace(/:[a-z]+/gi, '[^/]+')}$`).test(m[2]!);
  return (
    Object.values(manager?.operations ?? {})
      .find(fits)
      ?.scopes.slice() ?? null
  );
}

/** Every path the client can ask for, by really calling each of its questions. */
async function asked(): Promise<string[]> {
  const urls: string[] = [];
  const api = new HomeyWebApi({
    getLocalUrl: async () => 'http://homey',
    getOwnerApiToken: async () => 'token',
    getHomeyId: async () => 'id',
    fetch: async url => {
      urls.push(url);
      return { status: 200, ok: true, json: async () => ({}) };
    },
  });
  const args: Record<string, string[]> = {
    getDevice: ['abc'],
    findDevice: ['abc'],
    getInsightEntries: ['homey:device:abc', 'measure_power', 'lastHour'],
    getDynamicElectricityPrices: ['2026-12-26'],
  };
  const ask = api as unknown as Record<
    string,
    (...a: string[]) => Promise<unknown>
  >;
  for (const name of Object.getOwnPropertyNames(HomeyWebApi.prototype)) {
    if (/^(get|find|sight).+/.test(name))
      await ask[name]!(...(args[name] ?? []));
  }
  return [...new Set(urls.map(u => new URL(u).pathname))];
}

describe.each([
  ['.homeycompose/app.json', JSON.parse(read('.homeycompose/app.json'))],
  ['app.json', JSON.parse(read('app.json'))],
] as Array<[string, { permissions: string[]; apiScopes?: string[] }]>)(
  'permissions in %s',
  (_name, manifest) => {
    it('asks for the Web API and the location, and for no other app', () => {
      expect(manifest.permissions).toEqual([
        'homey:manager:api',
        'homey:manager:geolocation',
      ]);
    });

    it('may only read: devices, zones, Insights and Homey Energy', () => {
      expect(manifest.apiScopes).toEqual([
        'homey.device.readonly',
        'homey.zone.readonly',
        'homey.insights.readonly',
        'homey.energy.readonly',
      ]);
    });

    it('may read all it asks for, and nothing it does not', async () => {
      const scopes = new Set(manifest.apiScopes);
      const paths = await asked();
      expect(paths.length).toBeGreaterThan(6);
      const used = new Set<string>();
      for (const p of paths) {
        expect(isAllowedPath(p)).toBe(true);
        // The feed-in formula answers on a real Homey, and is not in Athom's
        // list: it lies beside the purchase formula, which is.
        const needs = scopesOf(
          p.replace('/exported-user-costs', '/user-costs')
        );
        expect([p, needs !== null]).toEqual([p, true]);
        const has = needs!.filter(s => scopes.has(s));
        expect([p, has.length > 0]).toEqual([p, true]);
        has.forEach(s => used.add(s));
      }
      expect([...used].sort()).toEqual([...scopes].sort());
    });
  }
);

describe('the app', () => {
  it('asks no other app for anything', () => {
    const files: string[] = ['app.ts', 'api.ts'];
    const walk = (dir: string): void => {
      for (const name of readdirSync(path.join(ROOT, dir))) {
        const rel = `${dir}/${name}`;
        if (statSync(path.join(ROOT, rel)).isDirectory()) walk(rel);
        else if (rel.endsWith('.ts') && !rel.endsWith('.test.ts'))
          files.push(rel);
      }
    };
    walk('lib');
    walk('drivers');
    expect(files.filter(f => read(f).includes('getApiApp'))).toEqual([]);
  });
});
