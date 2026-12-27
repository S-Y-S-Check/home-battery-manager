import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Review: no text may promise that a sale to the grid never
 * goes below the backup reserve. What is true: the app stops selling just
 * above the reserve and checks every minute; in rare cases (a restart at
 * that moment, a charge reading that hangs) the battery can end slightly
 * below it. `settings.trade.*` is checked by the trade texts' own tests.
 */

type Tree = { [k: string]: string | Tree };
const load = (lang: string): Tree =>
  JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as Tree;
const strings = (o: Tree, path = ''): Array<[string, string]> =>
  Object.entries(o).flatMap(([k, v]) => {
    const p = path ? `${path}.${k}` : k;
    return typeof v === 'string' ? [[p, v] as [string, string]] : strings(v, p);
  });
const get = (o: Tree, path: string): string =>
  path.split('.').reduce<unknown>((x, k) => (x as Tree)?.[k], o) as string;

// Also with a verb in between: "Hij verkoopt nooit onder de …", "It never
// sells below the …" (the wording of settings.trade.reserve in 0.5.0).
const PROMISE: Record<string, RegExp> = {
  nl: /nooit\s+(?:\S+\s+){0,2}onder\s+(?:de|je)\s+(?:noodstroom)?reserve/i,
  en: /never\s+(?:\S+\s+){0,2}(?:below|under)\s+(?:the|your)\s+(?:backup\s+)?reserve/i,
};
/** Other places a user reads texts (not the locales). */
const PLACES = [
  'settings/index.html',
  'README.md',
  'README.txt',
  'README.nl.txt',
  // The changelog is shown in Homey with each update.
  '.homeychangelog.json',
  ...readdirSync('widgets').map(w => `widgets/${w}/public/index.html`),
  ...readdirSync('.homeycompose/flow', { recursive: true })
    .map(String)
    .filter(f => f.endsWith('.json'))
    .map(f => `.homeycompose/flow/${f}`),
].filter(f => existsSync(f));
const TRUE: Record<string, string[]> = {
  nl: [
    'net boven de reserve voor stroomuitval (noodstroomreserve)',
    'elke minuut',
    'iets onder de reserve',
  ],
  en: [
    'just above the backup reserve',
    'every minute',
    'slightly below the reserve',
  ],
};

describe('texts about selling and the reserve', () => {
  it('the check itself knows the usual ways to say it', () => {
    for (const s of [
      'Hij verkoopt nooit onder de noodstroomreserve',
      'de accu komt nooit onder je reserve',
      'nooit onder de reserve',
    ]) {
      expect(PROMISE.nl!.test(s), s).toBe(true);
    }
    for (const s of [
      'It never sells below the backup reserve',
      'the battery never goes under the reserve',
      'never below your reserve',
    ]) {
      expect(PROMISE.en!.test(s), s).toBe(true);
    }
  });

  it('no promise in the page, the READMEs, the widgets or the flow cards', () => {
    expect(PLACES).toContain('settings/index.html');
    const hits = PLACES.filter(f => {
      const s = readFileSync(f, 'utf8');
      return PROMISE.nl!.test(s) || PROMISE.en!.test(s);
    });
    expect(hits).toEqual([]);
  });

  for (const lang of ['nl', 'en']) {
    it(`${lang}: no promise "never below the reserve" outside settings.trade`, () => {
      const hits = strings(load(lang)).filter(
        ([p, v]) => !p.startsWith('settings.trade.') && PROMISE[lang]!.test(v)
      );
      expect(hits).toEqual([]);
    });

    it(`${lang}: the help and the strategy text say what is true`, () => {
      const t = load(lang);
      for (const key of [
        'settings.help.schedule_2',
        'settings.schedule.sd_trade',
      ]) {
        const text = get(t, key);
        for (const part of TRUE[lang]!) expect(text, key).toContain(part);
      }
      // The rest of the strategy text as before (tab Sturing en schema).
      expect(get(t, 'settings.schedule.sd_trade')).toContain(
        lang === 'nl'
          ? 'Hij verkoopt met het Vermogen bij handelen (Instellen, Accu, standaard 800 W)'
          : 'It sells at the Power when trading (Set up, Battery, default 800 W)'
      );
      expect(get(t, 'settings.schedule.sd_trade')).not.toMatch(
        /reserve blijft staan|reserve stays/
      );
    });
  }
});
