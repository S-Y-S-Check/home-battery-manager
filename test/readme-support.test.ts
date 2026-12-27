import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BATTERY_MODELS,
  capacityOptions,
  OTHER_MODEL,
} from '../lib/ems/battery-models';
import {
  listedSupport,
  supportBadge,
  TESTED_FIRMWARES,
  type SupportStatus,
} from '../lib/ems/battery-support';
import { BRAND_LABELS } from '../lib/protocol/brands';
import type { BrandId } from '../lib/types';

/**
 * 0.6.7: what the README and the issue form say about tested, untested and
 * unsupported batteries is what the app itself says
 * (lib/ems/battery-support.ts), in both languages.
 */

const FILES = [
  {
    file: 'README.nl.md',
    lang: 'nl',
    rows: {
      tested: 'Getest',
      untested: 'Niet getest',
      unsupported: 'Niet ondersteund',
    },
    other: 'Ander merk',
  },
  {
    file: 'README.md',
    lang: 'en',
    rows: {
      tested: 'Tested',
      untested: 'Not tested',
      unsupported: 'Not supported',
    },
    other: 'Another brand',
  },
] as const;

const cells = (line: string): string[] =>
  line
    .split('|')
    .slice(1, -1)
    .map(c => c.trim());

describe.each(FILES)('$file', ({ file, lang, rows, other }) => {
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n').filter(l => l.startsWith('|'));
  /** The second cell of the row of this status: which batteries. */
  const which = (status: SupportStatus): string => {
    const row = lines.map(cells).filter(c => c[0] === `**${rows[status]}**`);
    expect(row, rows[status]).toHaveLength(1);
    return row[0]![1]!;
  };

  it('uses the words of the app', () => {
    for (const status of ['tested', 'untested', 'unsupported'] as const) {
      expect(rows[status].toLowerCase()).toBe(supportBadge(status, lang));
    }
  });

  it('every model stands in the row of its status, and in the table', () => {
    for (const m of BATTERY_MODELS) {
      const { status } = listedSupport('sunpura', m.id);
      expect(which(status), m.name).toContain(m.name);
      const row = lines.map(cells).find(c => c[0] === m.name);
      expect(row?.[1], m.name).toBe(rows[status]);
    }
    for (const f of TESTED_FIRMWARES) expect(which('tested')).toContain(f);
    // 0.7.1: which S2400, and what the app cannot see.
    expect(which('tested')).toMatch(/eerste uitvoering|first version/);
    expect(which('untested')).toContain('6.31-1.20');
    expect(which('untested')).toContain('Master');
  });

  // 0.7.2: "niet opgegeven" stood behind the S2400 AC, that takes four.
  it('the largest system of each model is the one the app counts with', () => {
    const say = (kwh: number): string =>
      `${kwh.toLocaleString(lang, { maximumFractionDigits: 1 })} kWh`;
    for (const m of BATTERY_MODELS) {
      const row = lines.map(cells).find(c => c[0] === m.name);
      expect(row?.[3], m.name).toBe(
        m.maxUnits !== null
          ? `${m.maxUnits} units, ${say(capacityOptions(m).at(-1)!.kwh)}`
          : m.maxKwh !== null
            ? say(m.maxKwh)
            : lang === 'nl'
              ? 'niet opgegeven'
              : 'not stated'
      );
    }
  });

  // 0.7.2: by the word of the pairing; no name that nobody tested with this app.
  it('another brand stands in the row "not supported"', () => {
    for (const [id, label] of Object.entries(BRAND_LABELS)) {
      if (id === 'sunpura') continue;
      const { status } = listedSupport(id as BrandId, OTHER_MODEL);
      expect(status, id).toBe('unsupported');
      if (id !== 'other')
        expect(text, id).not.toMatch(new RegExp(`\\b${label}\\b`));
    }
    expect(which('unsupported')).toContain(other);
    expect(text).toContain(
      '](https://github.com/StekkerDeal/aecc-battery-homey)'
    );
  });

  it('the link in "Status" goes to the part that explains it', () => {
    const links = [...text.matchAll(/\]\(#([^)]+)\)/g)].map(m => m[1]);
    const heads = [...text.matchAll(/^#+ (.+)$/gm)].map(m =>
      m[1]!
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, '')
        .replace(/\s/g, '-')
    );
    expect(links.some(l => /tested|getest/.test(l!))).toBe(true);
    // 0.7.2: and every other link inside this file goes somewhere.
    for (const l of links) expect(heads).toContain(l);
  });
});

// 0.7.1: the same facts in the help and at the pairing, word for word
// what the app itself holds.
describe.each(['nl', 'en'] as const)('the texts of the app (%s)', lang => {
  const t = JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
    pair: { brand: Record<string, string> };
    settings: { help: Record<string, string> };
  };
  const later =
    lang === 'nl'
      ? /andere merken op hetzelfde platform worden pas overwogen als de(ze)? app voor Sunpura zo goed mogelijk is afgesteld/i
      : /other brands on the same platform will only be considered once th(e|is) app is tuned as well as possible for Sunpura/i;
  const risk = lang === 'nl' ? 'op eigen risico' : 'at your own risk';

  it('help: which one was tested, the rest at your own risk', () => {
    const { help } = t.settings;
    for (const f of TESTED_FIRMWARES) expect(help.support_1).toContain(f);
    expect(help.support_1).toContain('6.31-1.20');
    expect(help.support_1).toMatch(/eerste uitvoering|first version/);
    expect(help.support_2).toContain(risk);
    for (const m of BATTERY_MODELS) {
      if (listedSupport('sunpura', m.id).status === 'tested') continue;
      expect(help.support_2).toContain(m.name);
    }
    expect(help.support_3).toMatch(later);
  });

  it('pairing: before the brand and the model are chosen', () => {
    expect(t.pair.brand.intro).toMatch(/S2400 (is echt|was really) (ge)?test/);
    expect(t.pair.brand.intro).toContain(risk);
    // 0.7.2: only for who chooses another brand.
    expect(t.pair.brand.other_hint).toMatch(later);
  });
});

describe('the issue form', () => {
  const form = readFileSync('.github/ISSUE_TEMPLATE/bug_report.yml', 'utf8');

  it('names the battery that was tested', () => {
    for (const f of TESTED_FIRMWARES) expect(form).toContain(f);
  });

  it('offers the two choices of the app and asks what it says', () => {
    for (const label of ['Sunpura', 'Another brand']) {
      expect(form).toContain(`        - ${label}\n`);
    }
    for (const word of ['Tested', 'Not tested', 'Not supported']) {
      expect(form).toContain(`        - ${word}\n`);
    }
  });
});
