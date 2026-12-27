import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PAGE_SETTINGS_ALONE,
  PAGE_SETTINGS_KEYS,
  PAGE_SETTINGS_ROUTE,
  readPageSettings,
} from '../../lib/view/page-settings';

/**
 * 0.6.6: the route with the settings of the page: exactly what the page
 * reads by itself, nothing that is a secret, and always as it is now.
 */

const root = path.join(__dirname, '../..');
const read = (f: string): string => readFileSync(path.join(root, f), 'utf8');

/** The keys behind every Homey.get(...) of the page, names looked up. */
function pageKeys(): string[] {
  const page = read('settings/index.html');
  const from = page.indexOf('wide.js: end of the copy');
  const own = page.slice(from);
  const keys = new Set<string>();
  for (const [, raw] of own.matchAll(/Homey\.get\(\s*([^,)]+)\s*[,)]/g)) {
    const name = raw!.trim();
    const literal = /^'([A-Za-z]+)'$/.exec(name);
    const member = /^KEYS\.([A-Za-z]+)$/.exec(name);
    const found = literal
      ? literal[1]
      : member
        ? new RegExp(`\\b${member[1]}: '([A-Za-z]+)'`).exec(own)?.[1]
        : new RegExp(`var ${name} = '([A-Za-z]+)'`).exec(own)?.[1];
    expect(found, name).toBeDefined();
    keys.add(found!);
  }
  return [...keys].sort();
}

describe('the settings of the page in one', () => {
  it('are the settings the page reads, no more and no less', () => {
    expect(pageKeys()).toEqual(
      [...PAGE_SETTINGS_KEYS, ...PAGE_SETTINGS_ALONE].sort()
    );
  });

  it('hold no location, key or password', () => {
    for (const key of PAGE_SETTINGS_KEYS)
      expect(key).not.toMatch(/location|key|token|secret|pass|url/i);
  });

  it('come from the store at that moment, null when not set', () => {
    const store: Record<string, unknown> = { weekStart: 'mon', dbName: 'x' };
    const settings = { get: (key: string) => store[key] };
    expect(readPageSettings(settings).weekStart).toBe('mon');
    store.weekStart = 'sun';
    const all = readPageSettings(settings);
    expect(all.weekStart).toBe('sun');
    expect(all.recSelection).toBeNull();
    expect(Object.keys(all).sort()).toEqual([...PAGE_SETTINGS_KEYS].sort());
  });

  it('have one address, for who is logged in', () => {
    const api = JSON.parse(read('.homeycompose/app.json')).api as Record<
      string,
      { method: string; path: string; public?: boolean }
    >;
    expect(api.getPageSettings).toEqual({
      method: 'GET',
      path: PAGE_SETTINGS_ROUTE,
    });
    expect(read('settings/wide.js')).toContain(`'${PAGE_SETTINGS_ROUTE}'`);
    expect(Object.values(api).filter(r => r.public)).toEqual([]);
  });
});
