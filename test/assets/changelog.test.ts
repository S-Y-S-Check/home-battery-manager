import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 0.6.5: CHANGELOG.md and CHANGELOG.nl.md (for GitHub) name every version of
 * .homeychangelog.json (for the Homey App Store), newest first, and both say
 * the same number of things about it.
 */

const file = (name: string): string =>
  readFileSync(path.join(__dirname, '../..', name), 'utf8').replace(
    /\r\n/g,
    '\n'
  );
const versions = Object.keys(
  JSON.parse(file('.homeychangelog.json')) as Record<string, unknown>
).reverse();

/** Per version, in the order of the file, how many points it has. */
function points(name: string): [string, number][] {
  return file(name)
    .split(/^### /m)
    .slice(1)
    .map(part => [part.split(' ')[0]!, (part.match(/^- /gm) ?? []).length]);
}

describe('the changelog on GitHub', () => {
  it('starts with the version of the app', () => {
    const { version } = JSON.parse(file('package.json')) as {
      version: string;
    };
    expect(versions[0]).toBe(version);
  });

  it.each(['CHANGELOG.md', 'CHANGELOG.nl.md'])(
    '%s has every version, newest first, none empty',
    name => {
      const all = points(name);
      expect(all.map(([v]) => v)).toEqual(versions);
      expect(all.filter(([, n]) => n === 0)).toEqual([]);
    }
  );

  it('says as much in Dutch as in English', () => {
    expect(points('CHANGELOG.nl.md')).toEqual(points('CHANGELOG.md'));
  });
});
