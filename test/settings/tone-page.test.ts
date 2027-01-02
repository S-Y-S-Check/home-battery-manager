import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { switchedText } from '../../lib/ems/live-say';
import { readTone, setTone } from '../../lib/ems/text-lang';
import {
  giveUp,
  nl,
  openSettings,
  said,
  takeBack,
  type SettingsPage,
} from './page-runner';

/**
 * 0.6.10: "Toon van de berichten" on tab Meldingen: plain, playful or short, saved
 * at once, with an example of the tone that is chosen.
 */

const read = (lang: string): Record<string, string> =>
  (
    JSON.parse(
      readFileSync(path.join(__dirname, `../../locales/${lang}.json`), 'utf8')
    ) as { settings: { notify: Record<string, string> } }
  ).settings.notify;
const t = (k: string): string => nl(`settings.notify.tone_${k}`);
const plain = (s: string): string => s.replace(/\u00a0/g, ' ');

const SETTINGS = { kinds: {}, planHours: [8], reportHour: 7 };

function open(tone?: unknown): SettingsPage {
  const s = openSettings({ nested: true });
  s.settings.emsTone = tone;
  s.api['GET /messages'] = () => ({
    settings: structuredClone(SETTINGS),
    tone: readTone(s.settings.emsTone),
    defaults: SETTINGS,
    recent: [],
    advice: [],
  });
  s.page.showTab(s.homey, 'notify');
  return s;
}
const choice = (s: SettingsPage): Array<[string, string]> =>
  s
    .byId('ntTone')
    .querySelectorAll('button')
    .map(b => [b.textContent, b.attrs['aria-pressed']!]);

describe('the tone bij Instellen, Meldingen', () => {
  it('shows what is saved, with its example and where it works', () => {
    const s = open();
    expect(choice(s)).toEqual([
      ['Gewoon', 'true'],
      ['Speels', 'false'],
      ['Kort', 'false'],
    ]);
    expect(plain(s.byId('ntToneEx').textContent)).toBe(t('ex_plain'));
    expect(s.byId('ntToneCard').textContent).toContain(t('where'));
    const f = open('fun');
    expect(choice(f)[1]).toEqual(['Speels', 'true']);
    expect(plain(f.byId('ntToneEx').textContent)).toBe(t('ex_fun'));
    const k = open('short');
    expect(choice(k)[2]).toEqual(['Kort', 'true']);
    expect(plain(k.byId('ntToneEx').textContent)).toBe(t('ex_short'));
  });

  it('short is saved as such, with a way back', () => {
    const s = open('fun');
    s.byId('ntTone').press('Kort');
    expect(s.settings.emsTone).toBe('short');
    expect(choice(s).map(c => c[1])).toEqual(['false', 'false', 'true']);
    expect(said(s)).toBe(`${t('title')}: Kort. ${t('saved')}`);
    takeBack(s);
    expect(s.settings.emsTone).toBe('fun');
    expect(choice(s)[1]).toEqual(['Speels', 'true']);
  });

  it('the short example is a message the app makes itself', () => {
    setTone('short');
    for (const lang of ['nl', 'en'] as const)
      expect(read(lang).tone_ex_short).toBe(
        switchedText(
          '04:46',
          { mode: 'homey', sp: 2400 },
          { mode: 'homey', sp: 0 },
          'Q',
          lang
        )
      );
    setTone('plain');
  });

  it('a choice is saved at once; the example goes with it', () => {
    const s = open();
    s.byId('ntTone').press('Speels');
    expect(s.settings.emsTone).toBe('fun');
    expect(choice(s)[1]).toEqual(['Speels', 'true']);
    expect(plain(s.byId('ntToneEx').textContent)).toBe(t('ex_fun'));
    expect(said(s)).toBe(`${t('title')}: Speels. ${t('saved')}`);
    // Nothing left to save, and the kinds were not touched.
    expect(s.page.dirtyTab).toBeNull();
    expect(s.settings.notifySettings).toBeUndefined();
    // Pressed again: nothing to do.
    s.asked.length = 0;
    s.byId('ntTone').press('Speels');
    expect(s.asked).toEqual([]);
    s.byId('ntTone').press('Gewoon');
    expect(s.settings.emsTone).toBe('plain');
    // 0.7.0: with a way back.
    takeBack(s);
    expect(s.settings.emsTone).toBe('fun');
    expect(choice(s)[1]).toEqual(['Speels', 'true']);
  });

  it('a failed save changes nothing and says so', () => {
    const s = open();
    delete s.api['POST /page/change'];
    s.byId('ntTone').press('Speels');
    giveUp(s);
    expect(choice(s)[0]).toEqual(['Gewoon', 'true']);
    expect(plain(s.byId('ntToneEx').textContent)).toBe(t('ex_plain'));
    expect(said(s)).toContain(nl('settings.change.why_no_answer'));
    expect(s.byId('ux3BarMsg').className).toBe('bad');
    expect(s.settings.emsTone).toBeUndefined();
  });

  it('an answer asked for before the choice does not undo it', () => {
    const s = open();
    const real = (s.homey as { api: (...a: unknown[]) => void }).api;
    const late: Array<() => void> = [];
    (s.homey as { api: unknown }).api = (
      m: string,
      p: string,
      b: unknown,
      done: (e: unknown, r: unknown) => void
    ) =>
      real.call(s.homey, m, p, b, (e: unknown, r: unknown) => {
        const was = structuredClone(r);
        if (p === '/messages') late.push(() => done(e, was));
        else done(e, r);
      });
    s.byId('ntRefresh').click();
    s.byId('ntTone').press('Speels');
    expect(late.length).toBeGreaterThan(0);
    for (const go of late) go();
    expect(choice(s)[1]).toEqual(['Speels', 'true']);
    expect(s.settings.emsTone).toBe('fun');
  });

  it('the examples start as a message does; only the playful one has an emoji', () => {
    for (const lang of ['nl', 'en']) {
      const w = read(lang);
      for (const k of ['tone_ex_plain', 'tone_ex_fun'])
        expect(w[k]).toMatch(/^08:02 – /);
      expect(w.tone_ex_plain).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(w.tone_ex_fun!.match(/\p{Extended_Pictographic}/gu)).toHaveLength(
        1
      );
    }
  });

  // 0.7.2: "wat in ’t vat zit, verzuurt niet": the example said it otherwise.
  it('the joke of the playful example is the one the app makes itself', () => {
    const real = (
      JSON.parse(
        readFileSync(
          path.join(__dirname, '../fixtures/texts-0610-plan.json'),
          'utf8'
        )
      ) as Record<string, string[][]>
    )['reason.hold_pays_little']![0]!;
    for (const [lang, text] of [
      ['nl', real[1]!],
      ['en', real[3]!],
    ] as const)
      expect(read(lang).tone_ex_fun!.toLowerCase()).toContain(
        text.split('; ')[1]!.toLowerCase()
      );
  });
});
