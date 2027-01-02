import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PAGE_THEMES } from '../../lib/view/page-level';
import { nl, openSettings, type SettingsPage } from './page-runner';

/**
 * 0.7.7 (owner, 02-01-2027): light, dark or as the phone, at Instellen,
 * Weergave. The dark colours stand under one condition; chosen by hand, that
 * condition itself is changed. So this test keeps watch that every dark
 * colour stands under just that condition.
 */

const PAGE = readFileSync('settings/index.html', 'utf8');
const MQ = '(prefers-color-scheme: dark)';
const t = (k: string): string => nl(`settings.theme_pick.${k}`);

/** What the browser keeps of a style sheet: its conditions. */
interface Media {
  mediaText: string;
}
const media = (mediaText: string): { media: Media } => ({
  media: { mediaText },
});
/** The page with style sheets, and the choice as it was stored. */
function open(saved?: string) {
  const s = openSettings({ nested: true });
  const dark = [media(MQ), media(MQ)];
  const narrow = media('(max-width: 400px)');
  const doc = (s.page as unknown as { document: Record<string, unknown> })
    .document;
  const sheets: unknown[] = [
    { cssRules: [{}, dark[0], narrow] },
    {
      // A sheet of another site may not be read.
      get cssRules(): never {
        throw new Error('SecurityError');
      },
    },
    { cssRules: [dark[1]] },
  ];
  doc.styleSheets = sheets;
  if (saved !== undefined) s.settings.pageTheme = saved;
  s.page.showTab(s.homey, 'view');
  return { s, dark, narrow, sheets };
}
const picks = (s: SettingsPage): Array<[string, string]> =>
  s
    .byId('themePick')
    .querySelectorAll('button')
    .map(b => [b.textContent, b.attrs['aria-pressed']!]);
const texts = (x: Array<{ media: Media }>): string[] =>
  x.map(r => r.media.mediaText);

describe('the card Licht of donker', () => {
  it('follows the phone until something is chosen', () => {
    const { s, dark } = open();
    expect(picks(s)).toEqual([
      [t('auto'), 'true'],
      [t('light'), 'false'],
      [t('dark'), 'false'],
    ]);
    expect(texts(dark)).toEqual([MQ, MQ]);
  });

  it('works at once, in every sheet, and is stored', () => {
    const { s, dark, narrow } = open();
    s.byId('themePick').press(t('dark'));
    expect(s.settings.pageTheme).toBe('dark');
    // On paper it stays light.
    expect(texts(dark)).toEqual(['screen', 'screen']);
    expect(s.byId('themeMsg').textContent).toBe(
      nl('settings.shell.level_saved')
    );
    s.byId('themePick').press(t('light'));
    expect(s.settings.pageTheme).toBe('light');
    expect(texts(dark)).toEqual(['not all', 'not all']);
    expect(picks(s)[1]).toEqual([t('light'), 'true']);
    s.byId('themePick').press(t('auto'));
    expect(s.settings.pageTheme).toBe('auto');
    expect(texts(dark)).toEqual([MQ, MQ]);
    // And again, from there.
    s.byId('themePick').press(t('dark'));
    expect(texts(dark)).toEqual(['screen', 'screen']);
    expect(narrow.media.mediaText).toBe('(max-width: 400px)');
    // Nothing of the plan: nothing left to save.
    expect(s.page.dirtyTab).toBeNull();
  });

  it('a choice of before, or of another phone, is taken over', () => {
    expect(texts(open('dark').dark)).toEqual(['screen', 'screen']);
    expect(texts(open('light').dark)).toEqual(['not all', 'not all']);
    const odd = open('blue');
    expect(texts(odd.dark)).toEqual([MQ, MQ]);
    expect(picks(odd.s)[0]).toEqual([t('auto'), 'true']);
  });

  it('offers just what the app accepts', () => {
    const { s } = open();
    expect(s.byId('themePick').querySelectorAll('button')).toHaveLength(
      PAGE_THEMES.length
    );
    expect(PAGE).toContain("['auto', 'light', 'dark'].forEach");
  });
});

describe('no dark colour escapes the choice', () => {
  it('every condition on the theme is that one condition, alone', () => {
    const all = PAGE.match(/@media[^{]*prefers-color-scheme[^{]*\{/g)!;
    expect(all.length).toBeGreaterThan(10);
    for (const x of all)
      expect(x.replace(/\s/g, '')).toBe(`@media${MQ}{`.replace(/\s/g, ''));
  });

  it('the page asks for the theme in one place', () => {
    expect(PAGE.match(/matchMedia\(\s*'\(prefers-color/g)).toHaveLength(1);
  });
});

describe('the page waits a moment for the choice', () => {
  // The frame of my.homey.app keeps nothing (review of 02-01-2027).
  it('asks the app first, and is shown anyway when it does not answer', () => {
    expect(PAGE).toContain('if (themeKnown) Homey.ready();');
    expect(PAGE).toMatch(/var THEME_WAIT_MS = 400;/);
    expect(PAGE).toMatch(/setTimeout\(themeShow, THEME_WAIT_MS\)/);
  });
});

describe('the examples of flows in Hulp', () => {
  it('every example has a picture for each of its cards', () => {
    const { page } = openSettings({ nested: true });
    const p = page as unknown as {
      FLOW_PICS: Record<string, string>;
      FLOW_ART: Record<string, string>;
    };
    const help = (k: string): string => nl(`settings.help.${k}`);
    for (const [key, pics] of Object.entries(p.FLOW_PICS)) {
      const cards = help(key)
        .split('\n')
        .slice(1)
        .filter(l => /^(Als|En|Dan): /.test(l));
      expect(pics.split(' ').length - 1, key).toBe(cards.length);
      for (const x of pics.split(' ')) expect(p.FLOW_ART[x], x).toBeTruthy();
    }
  });
});

describe('the search on Hulp finds the examples', () => {
  it.each(['storm', 'dure dag', 'laadpaal', 'tweede flow', 'droger'])(
    '%s: a list, and no fault',
    q => {
      const s = openSettings({ nested: true });
      const page = s.page as unknown as { i18nStrings: unknown };
      page.i18nStrings = JSON.parse(readFileSync('locales/nl.json', 'utf8'));
      s.page.showTab(s.homey, 'help');
      const box = s.byId('fiText');
      box.value = q;
      box.fire('input');
      s.timeouts();
      expect(
        s.byId('fiHits').querySelectorAll('button').length
      ).toBeGreaterThan(0);
    }
  );
});
