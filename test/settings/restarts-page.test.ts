import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pageScript } from '../widgets/page-runner';
import { nl, openSettings } from './page-runner';

/**
 * 0.7.2: tab Systeem shows how the app stopped and what Homey warned for
 * (lib/diag/restarts.ts): the only place where that can be seen afterwards.
 */
const NOW = Date.parse('2026-12-28T12:00:00Z');
const plain = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');
const T = (k: string): string => plain(nl(`settings.restarts.${k}`));

function system(restarts: unknown) {
  const s = openSettings({ nowMs: NOW, nested: true });
  s.page.renderStops(s.homey, restarts);
  return {
    hidden: s.byId('sysStopSec').hidden,
    text: plain(s.byId('sysStop').textContent),
    verdict: plain(s.byId('sysStopV').textContent),
  };
}
const end = (hoursAgo: number, how: string) => ({
  atMs: NOW - hoursAgo * 3_600_000,
  how,
  live: true,
});

describe('how the app stopped, on tab Systeem', () => {
  it('is drawn from the answer of the app', () => {
    const file = path.join(__dirname, '../../settings/index.html');
    expect(pageScript(readFileSync(file, 'utf8'))).toContain(
      'renderStops(Homey, result.restarts);'
    );
  });

  it('nothing known: no line', () => {
    expect(system(null).hidden).toBe(true);
    expect(system({ ends: [], warnings: [] }).hidden).toBe(true);
  });

  it('counts what nobody asked for, of the last 24 hours', () => {
    const x = system({
      ends: [
        end(1, 'memory'),
        end(3, 'asked'),
        end(5, 'crash'),
        end(30, 'gone'),
        end(40, 'update'),
      ],
      warnings: [],
    });
    expect(x.verdict).toBe(T('verdict').replace('{n}', '2'));
    for (const how of ['memory', 'asked', 'crash', 'gone', 'update']) {
      expect(x.text).toContain(T(`how_${how}`));
    }
    expect(system({ ends: [end(2, 'homey')], warnings: [] }).verdict).toBe(
      T('verdict_none')
    );
  });

  it('the warnings of Homey, with how far they were', () => {
    const x = system({
      ends: [],
      warnings: [
        { kind: 'memory', atMs: NOW - 60_000, count: 3, limit: 5, n: 3 },
        { kind: 'cpu', atMs: NOW - 60_000, count: null, limit: null, n: 1 },
      ],
    });
    expect(x.hidden).toBe(false);
    expect(x.text).toContain('3 keer voor te veel geheugen');
    expect(x.text).toContain('(waarschuwing 3 van 5)');
    expect(x.text).toContain('(waarschuwing ? van ?)');
  });
});
