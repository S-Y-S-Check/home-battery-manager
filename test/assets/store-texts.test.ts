import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_NAME } from '../../lib/app-name';
import { BATTERY_MODELS } from '../../lib/ems/battery-models';
import { listedSupport } from '../../lib/ems/battery-support';
import { MESSAGE_START } from '../message-start';

/**
 * Store texts (0.5.6): what Athom asks of the name, the description, the
 * readme, the tags and the brand colour, and what `homey app validate` does
 * not check. Plus: the name of the app is written in one place in the code.
 *
 * Reads `.homeycompose/app.json` (the source), not the generated `app.json`.
 */

const ROOT = process.cwd();
const read = (rel: string): string =>
  fs.readFileSync(path.join(ROOT, rel), 'utf8');

interface Manifest {
  name: Record<string, string>;
  description: Record<string, string>;
  brandColor: string;
  category: string | string[];
  tags: Record<string, string[]>;
  contributors?: { developers?: Array<{ name: string }> };
}
const manifest = JSON.parse(read('.homeycompose/app.json')) as Manifest;
const LANGS = Object.keys(manifest.name);
const NAMES: string[] = Object.values(APP_NAME);

/** README.txt is the English one; other languages are README.<lang>.txt. */
const readmeFile = (lang: string): string =>
  lang === 'en' ? 'README.txt' : `README.${lang}.txt`;

const paragraphs = (text: string): string[] =>
  text
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map(p => p.trim())
    .filter(p => p.length > 0);

const wholeWord = (text: string, word: string): boolean =>
  new RegExp(`(^|[^\\p{L}\\p{N}])${word}([^\\p{L}\\p{N}]|$)`, 'iu').test(text);

/** Brands of the AECC device layer that nobody confirmed for this planner. */
const UNCONFIRMED_BRANDS = [
  'Lunergy',
  'Voltdeer',
  'AEG',
  'Solarcube',
  'AFERIY',
  'AccuMate',
  'JET',
  'Oscal',
  'Fossibot',
  'TSUN',
];

describe('store name', () => {
  it('has Dutch and English', () => {
    expect(LANGS.sort()).toEqual(['en', 'nl']);
  });

  it.each(LANGS)('%s: at most four words (guideline 1.1)', lang => {
    const words = manifest.name[lang]!.trim().split(/\s+/);
    expect(words.length).toBeGreaterThan(0);
    expect(words.length).toBeLessThanOrEqual(4);
  });

  it.each(LANGS)('%s: no Homey, Athom or protocol name', lang => {
    const name = manifest.name[lang]!;
    for (const word of [
      'Homey',
      'Athom',
      'Zigbee',
      'Z-Wave',
      'Zwave',
      '433 ?MHz',
      'Infrared',
      'Infrarood',
      'BLE',
      'Bluetooth',
      'Thread',
      'Matter',
    ])
      expect(wholeWord(name, word), `${word} in "${name}"`).toBe(false);
  });

  it.each(LANGS)('%s: contains the name the messages use', lang => {
    expect(manifest.name[lang]).toContain(
      APP_NAME[lang as keyof typeof APP_NAME]
    );
  });
});

describe('store description', () => {
  it('exists in the languages of the name', () => {
    expect(Object.keys(manifest.description).sort()).toEqual(LANGS.sort());
  });

  it.each(LANGS)('%s: one line without the name of the app', lang => {
    const d = manifest.description[lang]!;
    expect(d.trim()).toBe(d);
    expect(d).not.toMatch(/[\r\n]/);
    expect(d.length).toBeGreaterThan(20);
    expect(d.length).toBeLessThanOrEqual(100);
    for (const name of [...NAMES, ...Object.values(manifest.name)])
      expect(d.toLowerCase()).not.toContain(name.toLowerCase());
  });

  it.each(LANGS)('%s: not the "adds support for" style, no jargon', lang => {
    const d = manifest.description[lang]!;
    expect(d).not.toMatch(/^(adds? support|voegt|ondersteuning)/i);
    expect(wholeWord(d, 'EMS')).toBe(false);
    expect(wholeWord(d, 'Homey')).toBe(false);
  });
});

// 0.7.8 (owner, 02-01-2027): the list of Homey where a device is added, and the
// page in the store, say which brand each of them is for.
describe('the devices of the app', () => {
  it.each([
    ['battery', 'Sunpura home battery', 'Sunpura-thuisaccu'],
    ['pv', 'Sunpura battery PV input', 'PV-ingang Sunpura-accu'],
    ['plug', 'Sunpura Smart Socket', 'Sunpura Smart Socket'],
    ['p1meter', 'Sunpura P1 meter', 'Sunpura P1-meter'],
  ])('%s: the brand is in its name, as in both READMEs', (id, en, nl) => {
    const { name } = JSON.parse(read(`drivers/${id}/driver.compose.json`)) as {
      name: unknown;
    };
    expect(name).toEqual({ en, nl });
    expect(read('README.md')).toContain(`| **${en}**`);
    expect(read('README.nl.md')).toContain(`| **${nl}**`);
  });
});

describe('brand colour', () => {
  it('is six hex digits and not the colour of the AECC app', () => {
    expect(manifest.brandColor).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(manifest.brandColor.toLowerCase()).not.toBe('#00b0e7');
  });

  it('is not too bright (the validator allows at most 184)', () => {
    const hex = manifest.brandColor.slice(1);
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    expect((r * 299 + g * 587 + b * 114) / 1000).toBeLessThanOrEqual(184);
  });

  it('is the accent colour of the settings page', () => {
    const page = read('settings/index.html');
    const accent = /--accent:\s*(#[0-9a-fA-F]{6})/.exec(page)?.[1];
    expect(accent?.toLowerCase()).toBe(manifest.brandColor.toLowerCase());
  });
});

describe('tags and category', () => {
  it('keeps the category energy', () => {
    expect([manifest.category].flat()).toEqual(['energy']);
  });

  it.each(LANGS)('%s: tested models only, no unconfirmed brand', lang => {
    const tags = manifest.tags[lang]!;
    expect(tags.length).toBeGreaterThan(0);
    expect(new Set(tags.map(t => t.toLowerCase())).size).toBe(tags.length);
    for (const keep of ['Sunpura', 'S2400']) expect(tags).toContain(keep);
    // 0.7.2: a model nobody tested with this app is no label of it.
    for (const m of BATTERY_MODELS) {
      if (listedSupport('sunpura', m.id).status === 'tested') continue;
      expect(tags).not.toContain(m.name);
    }
    for (const tag of tags) {
      expect(tag.trim()).toBe(tag);
      for (const brand of UNCONFIRMED_BRANDS)
        expect(wholeWord(tag, brand), `${brand} in tag "${tag}"`).toBe(false);
    }
  });
});

describe('readme', () => {
  it.each(LANGS)('%s: the file exists', lang => {
    expect(fs.existsSync(path.join(ROOT, readmeFile(lang)))).toBe(true);
  });

  it.each(LANGS)('%s: one or two paragraphs of plain text', lang => {
    const text = read(readmeFile(lang));
    const parts = paragraphs(text);
    expect(parts.length).toBeGreaterThanOrEqual(1);
    expect(parts.length).toBeLessThanOrEqual(2);
    // No URL, no Markdown, no list, no header.
    expect(text).not.toMatch(/https?:|www\./i);
    expect(text).not.toMatch(/^\s*([#*>-]|\d+[.)])\s/m);
    expect(text).not.toMatch(/\*\*|__|`|\]\(/);
    // A paragraph is one line: the store shows the text as it is.
    for (const p of parts) expect(p).not.toMatch(/\n/);
  });

  it.each(LANGS)('%s: names no brand that was not tested', lang => {
    const text = read(readmeFile(lang));
    for (const brand of UNCONFIRMED_BRANDS)
      expect(wholeWord(text, brand), brand).toBe(false);
  });

  // 0.7.2: before anybody installs it: what was tested, and what he needs.
  it.each(LANGS)('%s: says what was tested and what is needed', lang => {
    const text = read(readmeFile(lang));
    const nl = lang === 'nl';
    expect(text).toMatch(
      nl
        ? /experimentele versie, getest op één Sunpura S2400 van de eerste uitvoering/
        : /experimental release, tested on one Sunpura S2400 of the first version/
    );
    expect(text).toMatch(nl ? /op eigen risico/ : /at your own risk/);
    expect(text).toMatch(
      nl
        ? /contract met dynamische stroomprijzen nodig/
        : /need a contract with dynamic electricity prices/
    );
    expect(text).toMatch(nl ? /zoals een P1-meter/ : /such as a P1 meter/);
    expect(text).toMatch(/Schaduw|Shadow/);
    // The sentence about other brands is for the app only.
    expect(text).not.toMatch(/ander(e)? merk|other brand/i);
    for (const m of BATTERY_MODELS) {
      if (m.id !== 'S2400') expect(text).not.toContain(m.name);
    }
  });

  it.each(LANGS)('%s: does not pose as an app of Sunpura', lang => {
    const text = read(readmeFile(lang));
    expect(text).toMatch(
      lang === 'nl' ? /niet gemaakt door Sunpura/ : /not made by Sunpura/
    );
    expect(text).not.toMatch(/offici/i);
  });

  it.each(LANGS)('%s: the credit is in the manifest, not here', lang => {
    expect(read(readmeFile(lang))).not.toMatch(/StekkerDeal|AECC/i);
    expect(
      manifest.contributors?.developers?.some(d => /StekkerDeal/.test(d.name))
    ).toBe(true);
  });

  it.each(LANGS)('%s: does not repeat the description', lang => {
    expect(read(readmeFile(lang))).not.toContain(manifest.description[lang]!);
  });
});

/** Every text file of the repo that can carry the name. */
function textFiles(): string[] {
  const skipDirs = new Set([
    'node_modules',
    '.git',
    '.homeybuild',
    'coverage',
    'fixtures',
  ]);
  // app.json is generated from .homeycompose; the changelog is history.
  const skipFiles = new Set([
    'app.json',
    '.homeychangelog.json',
    'package-lock.json',
  ]);
  const ext = /\.(ts|mts|js|cjs|mjs|json|html|css|txt|md|yml|yaml|svg)$/;
  const out: string[] = [];
  const walk = (dir: string, rel: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (skipDirs.has(e.name)) continue;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (e.isFile() && !(rel === '' && skipFiles.has(e.name))) {
        if (ext.test(e.name) || e.name === 'LICENSE') out.push(r);
      }
    }
  };
  walk(ROOT, '');
  return out.sort();
}

describe('the name is written in one place', () => {
  const withName = textFiles().filter(f => {
    const text = read(f);
    return NAMES.some(n => text.includes(n));
  });

  it('code: only lib/app-name.ts and its test', () => {
    expect(withName.filter(f => /\.(ts|mts)$/.test(f))).toEqual([
      'lib/app-name.test.ts',
      'lib/app-name.ts',
    ]);
  });

  // The whole list of files a change of name has to touch. A file that is
  // not in this list and names the app makes this test fail: use appName() or
  // messageHead() there, or add the file here on purpose.
  it('texts: a known list of files, nothing else', () => {
    expect(withName.filter(f => !/\.(ts|mts)$/.test(f))).toEqual(
      [
        // Store and Homey: the name of the app.
        '.homeycompose/app.json',
        // Texts of the settings page (four keys per language).
        'locales/en.json',
        'locales/nl.json',
        // For developers only: not shown in Homey or the store.
        '.github/ISSUE_TEMPLATE/bug_report.yml',
        'LICENSE',
        'README.md',
        // 0.6.0: the Dutch readme for GitHub, next to README.md.
        'README.nl.md',
        // 0.6.0: rewritten for this project (licence, how to run the checks).
        'CHANGELOG.md',
        'CHANGELOG.nl.md',
        'CONTRIBUTING.md',
        // A guide to this repository for AI assistants and helpers.
        'AGENTS.md',
        // 0.6.0: one line on top saying which parts describe upstream.
        'docs/protocol.md',
        'package.json',
      ].sort()
    );
  });

  it('the readmes describe the app without naming it', () => {
    for (const lang of LANGS)
      for (const n of NAMES) expect(read(readmeFile(lang))).not.toContain(n);
  });

  it('the page title is the name, per language', () => {
    for (const lang of LANGS) {
      const locale = JSON.parse(read(`locales/${lang}.json`)) as {
        settings: { title: string };
      };
      expect(locale.settings.title).toBe(
        APP_NAME[lang as keyof typeof APP_NAME]
      );
    }
  });

  it('a locale file uses the name of its own language only', () => {
    if ((APP_NAME.nl as string) === APP_NAME.en) return;
    expect(read('locales/en.json')).not.toContain(APP_NAME.nl);
    expect(read('locales/nl.json')).not.toContain(APP_NAME.en);
  });

  it('flow examples of a message start as a real message does', () => {
    // 0.7.0 (owner): with its time or its sentence, never with a name: no app
    // in Homey names itself in a notification.
    for (const card of [
      'appliance_done',
      'appliance_good',
      'away_ended',
      'away_started',
      'ems_message',
      'group_overload',
      'report_ready',
    ]) {
      const json = JSON.parse(
        read(`.homeycompose/flow/triggers/${card}.json`)
      ) as {
        tokens: Array<{ name: string; example?: Record<string, string> }>;
      };
      const examples = json.tokens
        .filter(t => t.name === 'text')
        .flatMap(t => Object.values(t.example ?? {}));
      expect(examples, card).toHaveLength(LANGS.length);
      for (const e of examples) expect(e).toMatch(MESSAGE_START);
    }
  });
});
