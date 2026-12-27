import { globSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decimalText, euroText, intText } from '../lib/ems/amount';
import { WORDINGS } from '../lib/ems/wordings';
import { EXAMPLE_AT, widgetExamples } from '../lib/widgets/examples';
import { AMS, ID, NOW, world } from './set-world';
import {
  FakeEl,
  openSettings,
  type SettingsPage,
} from './settings/page-runner';
import { looseNumbers, signedNumbers } from './thousands';
import { pageHtml, runPage, textsOf } from './widgets/page-runner';

/**
 * 0.7.0 (PB105): every number of a thousand or more that people read has a
 * sign between the thousands, a point in Dutch and a comma in English: the
 * fixed texts, the messages, every sheet of the page and the widgets.
 */

type Lang = 'nl' | 'en';
const LANGS: readonly Lang[] = ['nl', 'en'];
const readJson = (f: string): unknown => JSON.parse(readFileSync(f, 'utf8'));

/** Every text in `x` with its language, from the name of its field. */
function* texts(x: unknown, lang: Lang | null): Generator<[string, Lang]> {
  if (typeof x === 'string') {
    if (lang !== null) yield [x, lang];
    return;
  }
  if (typeof x !== 'object' || x === null) return;
  // A row of the lists of messages: nl, nlFun, en, enFun.
  const four = Array.isArray(x) && x.length === 4 && typeof x[0] === 'string';
  for (const [k, v] of Object.entries(x)) {
    const own = four
      ? Number(k) < 2
        ? 'nl'
        : 'en'
      : /^nl(Fun)?$/.test(k)
        ? 'nl'
        : /^en(Fun)?$/.test(k)
          ? 'en'
          : lang;
    yield* texts(v, own);
  }
}
const loose = (list: Iterable<[string, Lang]>): string[] =>
  [...list].flatMap(([s, lang]) => looseNumbers(s, lang));

describe('the test itself', () => {
  it.each([
    ['laden met 2286 W', 'nl', 1],
    ['laden met 2 286 W', 'nl', 1],
    ['± 1\u00a0121,5 kWh', 'nl', 1],
    ['€ 1277,50', 'nl', 1],
    ['laden met 2,286 W', 'nl', 1],
    ['charging at 2.286 W', 'en', 1],
    ['laden met 2.286 W, ± 1.121,5 kWh, € 1.277,50', 'nl', 0],
    ['charging at 2,286 W, ± 1,121.5 kWh, € 1,277.50', 'en', 0],
    ['S2400 in 2026, poort 8080, 0,349 per kWh, 12:00 180 W', 'nl', 0],
  ] as const)('%s (%s): %d', (text, lang, n) => {
    expect(looseNumbers(text, lang)).toHaveLength(n);
  });
});

describe('the numbers the app writes', () => {
  it('whole, with decimals, and in euros', () => {
    expect(LANGS.map(l => intText(2286.4, l))).toEqual(['2.286', '2,286']);
    expect(LANGS.map(l => intText(999.5, l))).toEqual(['1.000', '1,000']);
    expect(LANGS.map(l => intText(-1234567, l))).toEqual([
      '-1.234.567',
      '-1,234,567',
    ]);
    expect(LANGS.map(l => decimalText(1121.5, 1, l))).toEqual([
      '1.121,5',
      '1,121.5',
    ]);
    expect(LANGS.map(l => euroText(-1277.5, 2, l))).toEqual([
      '−€ 1.277,50',
      '−€ 1,277.50',
    ]);
    // Under a thousand nothing changes.
    expect(decimalText(0.349, 3, 'nl')).toBe('0,349');
    expect(intText(780, 'nl')).toBe('780');
  });
});

describe('the fixed texts and the messages', () => {
  it.each(LANGS)('locales/%s.json', lang => {
    expect(loose(texts(readJson(`locales/${lang}.json`), lang))).toEqual([]);
  });

  it('the hints of flow cards, devices and widgets', () => {
    const files = globSync([
      '.homeycompose/**/*.json',
      'drivers/**/*.compose.json',
      'widgets/**/*.compose.json',
    ]);
    expect(files.length).toBeGreaterThan(40);
    for (const f of files) {
      expect([f, ...loose(texts(readJson(f), null))]).toEqual([f]);
    }
  });

  it('the READMEs', () => {
    expect(looseNumbers(readFileSync('README.md', 'utf8'), 'en')).toEqual([]);
    expect(looseNumbers(readFileSync('README.nl.md', 'utf8'), 'nl')).toEqual(
      []
    );
  });

  it('every message the owner decided, as the app makes it', () => {
    // The tests beside these lists let the app make each of them.
    const files = globSync('test/fixtures/texts-*.json');
    expect(files).toHaveLength(4);
    let signed = 0;
    for (const f of files) {
      const all = [...texts(readJson(f), null)];
      expect([f, ...loose(all)]).toEqual([f]);
      signed += all.reduce((n, [s]) => n + signedNumbers(s), 0);
    }
    expect(signed).toBeGreaterThan(200);
    expect(loose(texts(WORDINGS, null))).toEqual([]);
  });
});

// --- the page and the widgets ------------------------------------------------

type Handler = (args: object) => Promise<unknown>;
let api: Record<string, Handler>;
let Recorder: { prototype: object };
beforeEach(async () => {
  vi.resetModules();
  const file = 'api';
  const m = (await import(`../${file}.ts`)) as { default?: typeof api };
  api = m.default ?? (m as unknown as typeof api);
  Recorder = (await import('../lib/recorder/service.js')).RecorderService;
});
afterEach(() => vi.useRealTimers());

/** Every text people see or hear in an element, each on its own. */
function shown(e: FakeEl): string[] {
  if (/^(script|style|pre)$/.test(e.tag)) return [];
  const own = e.children.filter(c => typeof c === 'string').join('');
  return [
    own,
    ...['aria-label', 'title', 'aria-valuetext'].map(a => e.attrs[a] ?? ''),
    ...e.children.flatMap(c => (typeof c === 'string' ? [] : shown(c))),
  ].filter(s => /\d/.test(s));
}

/** The app of one battery that charges at 2.4 kW in a house of 5 kW. */
async function busy(lang: Lang): Promise<SettingsPage> {
  const x = world({
    mode: 'live',
    language: lang,
    history1W: 1450,
    plan: { capKwh: 7.2, chargeW: 2400, dischargeW: 1100, reservePct: 20 },
    group: { shared: true, amps: 16, plugs: [ID.pv], intervene: true },
  });
  const noon = NOW + 2 * 3_600_000;
  vi.useFakeTimers({ now: noon, toFake: ['Date'] });
  x.w.now = noon;
  Object.assign(x.w, { p1W: 5012 });
  Object.assign(x.w.a, { sockW: 2286 });
  for (const [k, v] of Object.entries({
    emsShave: true,
    emsShaveW: 4000,
    lamps: { devices: { hal: { w: 1000 } } },
    emsSchedule: {
      base: 'ems',
      blocks: [
        {
          days: ['ma', 'zo'],
          from: '02:00',
          to: '05:00',
          action: { kind: 'charge', w: 2400 },
        },
      ],
    },
  }))
    x.settings.set(k, v);
  for (let i = 0; i < 4; i++) await x.run(1);
  const homey = {
    app: {
      shadowService: x.service,
      solarService: null,
      recorderService: Object.assign(Object.create(Recorder.prototype), {
        storageHandle: () => x.s,
        backfillBrief: () => null,
        recorderBrief: () => null,
      }) as object,
    },
    settings: { get: (k: string) => x.settings.get(k) ?? null, set: vi.fn() },
    clock: { getTimezone: () => AMS },
    i18n: { getLanguage: () => lang },
    drivers: {
      getDriver: () => ({
        getDevices: () => [{ getCapabilityValue: () => null }],
      }),
    },
    manifest: { version: '0.7.0' },
  };
  const routes = (
    readJson('.homeycompose/app.json') as {
      api: Record<string, { method: string; path: string }>;
    }
  ).api;
  const answers: Record<string, unknown> = {};
  for (const [name, { method, path }] of Object.entries(routes)) {
    if (method !== 'GET' || path.includes(':')) continue;
    try {
      answers[`GET ${path}`] = await api[name]!({
        homey,
        params: {},
        query: {},
        body: {},
      });
    } catch {
      // This world has no such part: the page says so.
    }
  }
  const locale = readJson(`locales/${lang}.json`) as object;
  return openSettings({
    nowMs: x.w.now,
    nested: true,
    first: s => {
      Object.assign(s.homey, {
        __: (key: string) =>
          key
            .split('.')
            .reduce<unknown>(
              (o, k) => (o as Record<string, unknown>)?.[k],
              locale
            ) ?? key,
      });
      for (const [k, v] of x.settings) s.settings[k] = v;
      s.settings.pageLevel = 'full';
      for (const [k, v] of Object.entries(answers)) s.api[k] = () => v;
    },
  });
}

describe('the page', () => {
  it.each(LANGS)('every sheet, everything unfolded (%s)', async lang => {
    const s = await busy(lang);
    const body = (s.page.document as { body: FakeEl }).body;
    const sheets = (s.page.HbmShell as { TABS: Array<[string, string[]]> })
      .TABS;
    const count: Record<string, number> = {};
    for (const sheet of sheets.flatMap(([, list]) => list)) {
      s.page.showTab(s.homey, sheet);
      s.timeouts();
      for (let i = 0; i < 4; i++) {
        for (const d of body.all()) {
          if (d.tag !== 'details' || d.open) continue;
          d.open = true;
          d.fire('toggle');
        }
      }
      const all = shown(body);
      expect([sheet, ...all.flatMap(t => looseNumbers(t, lang))]).toEqual([
        sheet,
      ]);
      count[sheet] = all.reduce((n, t) => n + signedNumbers(t), 0);
    }
    // Not for nothing: this day and the texts are full of such numbers.
    expect(count.settings).toBeGreaterThan(15);
    expect(count.help).toBeGreaterThan(40);
    const all = shown(body)
      .join('\n')
      .replace(/\u00a0/g, ' ');
    for (const n of lang === 'nl'
      ? ['5.012 W', '2.400 W', '4.000 W', '1.100 W', '3.680 W']
      : ['5,012 W', '2,400 W', '4,000 W', '1,100 W', '3,680 W'])
      expect(all).toContain(n);
  });
});

/** The example of a widget with a thousand times the energy and the money. */
const large = (x: unknown, key = ''): unknown =>
  typeof x === 'number'
    ? /kwh|eur|cost/i.test(key)
      ? x * 1000
      : /W$/.test(key)
        ? x * 1.6
        : x
    : Array.isArray(x)
      ? x.map(y => large(y, key))
      : typeof x === 'object' && x !== null
        ? Object.fromEntries(
            Object.entries(x).map(([k, v]) => [k, large(v, k)])
          )
        : x;

describe('the widgets', () => {
  it.each(LANGS)('all nine, also with large numbers (%s)', async lang => {
    let signed = 0;
    for (const x of widgetExamples(lang)) {
      for (const data of [x.data, large(x.data)]) {
        const run = await runPage(
          pageHtml(x.kind),
          {
            __: key => (key as Record<string, string>)[lang],
            api: () => Promise.resolve(JSON.parse(JSON.stringify(data))),
            getSettings: () => x.settings,
          },
          { nowMs: EXAMPLE_AT }
        );
        const all = textsOf(run.root);
        const bad = all.flatMap(s => looseNumbers(s, lang));
        expect([x.kind, ...bad]).toEqual([x.kind]);
        signed += all.reduce((n, s) => n + signedNumbers(s), 0);
      }
    }
    expect(signed).toBeGreaterThan(5);
  });
});
