import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FAST_W } from '../lib/ems/exec';

/**
 * 0.6.9: what README, help and the group card promise about the main fuse, a
 * missing plan and what the app needs. 0.7.2: the limit is that of the
 * connection the user chose (`mains.ts`), so nobody may read that it is for
 * 1 x 35 A only; without an answer it is (`FAST_W`), and that is said as well.
 */

const root = path.join(__dirname, '..');
const read = (file: string): string =>
  readFileSync(path.join(root, file), 'utf8').replace(/\s+/g, ' ');
const text = (lang: string, key: string): string =>
  key
    .split('.')
    .reduce<unknown>(
      (o, k) => (o as Record<string, unknown>)[k],
      JSON.parse(readFileSync(path.join(root, `locales/${lang}.json`), 'utf8'))
    ) as string;

describe('what the app promises', () => {
  it('the main fuse: of the connection the user chose, and where', () => {
    expect(FAST_W).toBe(31.5 * 230);
    for (const [lang, main, sheet] of [
      ['nl', 'hoofdaansluiting', 'Instellen, Meterkast'],
      ['en', 'main connection', 'Set up, Fuse box'],
    ] as const) {
      for (const key of ['settings.group.off', 'settings.help.modes_2']) {
        expect(text(lang, key), `${lang} ${key}`).not.toContain('1 x 35 A');
      }
      expect(text(lang, 'settings.help.modes_2')).toContain(main);
      expect(text(lang, 'settings.help.modes_2')).toContain(sheet);
      // Until it is chosen, and for who does not know.
      expect(text(lang, 'settings.mains.none')).toContain('1 x 35 A');
      expect(text(lang, 'settings.mains.dont_know')).toContain('1 x 25 A');
      const file = lang === 'nl' ? 'README.nl.md' : 'README.md';
      expect(read(file), file).toContain(sheet);
      expect(read(file), file).toContain('1 x 35 A');
      expect(read(file), file).toContain('1 x 25 A');
      expect(read(file), file).not.toMatch(/nergens instellen|check nowhere/);
    }
  });

  // 0.7.2: measured on 20-12-2026: it goes on with its last order.
  it('the app or Homey goes down: said in the question of Live', () => {
    for (const [lang, words] of [
      ['nl', 'gaat de accu door met zijn laatste opdracht'],
      ['en', 'the battery goes on with its last command'],
    ] as const) {
      for (const key of [
        'settings.steer.confirm_live',
        'settings.tell.live_alone',
        'settings.help.modes_4', // 0.7.7: with what to do then
      ]) {
        expect(text(lang, key), `${lang} ${key}`).toContain(words);
      }
    }
    // 0.7.7: and what to do when it takes long (owner, 01-01-2027).
    for (const key of ['settings.help.modes_4', 'settings.restarts.intro']) {
      expect(text('nl', key)).toContain('in de app van de fabrikant op zelf');
      expect(text('en', key)).toContain('self-consumption in the app of its');
    }
  });

  it('no plan: self-consumption, and Live stays on', () => {
    expect(read('README.md')).toMatch(/No plan\.\*\*.{0,140}Live stays on/);
    expect(read('README.nl.md')).toMatch(
      /Geen plan\.\*\*.{0,140}Live blijft aan/
    );
    // Prices that run out end nothing either (M160).
    for (const file of ['README.md', 'README.nl.md']) {
      expect(read(file), file).not.toMatch(/2 hours of prices|2 uur prijzen/);
      expect(read(file), file).not.toMatch(
        /plan is missing or older|plan ontbreekt of ouder|plan was missing|plan ontbrak/
      );
    }
  });

  // 0.7.1: on 23-12-2026 a battery stood at 0 % for hours and did nothing.
  it('below 8 % the battery should charge itself; not: always does', () => {
    const at = 'settings.plan_settings.minSoc_protect';
    expect(text('nl', at)).toContain('hoort de accu zichzelf bij te laden');
    expect(text('nl', at)).toContain('bij een storing kan dat uitblijven');
    expect(text('en', at)).toContain('the battery should charge itself');
    expect(text('en', at)).toContain('with a fault it may not happen');
    for (const lang of ['nl', 'en']) {
      expect(text(lang, at)).not.toMatch(/altijd|always/);
    }
  });

  it('every 5 minutes a decision; only a change goes to the battery', () => {
    const nl = text('nl', 'settings.paper_live.intro');
    expect(nl).toMatch(/^De app neemt elke 5 minuten een besluit; alleen een/);
    expect(nl).toContain('alleen een wijziging gaat naar de accu');
    const en = text('en', 'settings.paper_live.intro');
    expect(en).toContain('only a change goes to the battery');
    // Nor in Shadow: "what the app would write every 5 minutes".
    for (const lang of ['nl', 'en']) {
      expect(text(lang, 'settings.paper.intro')).not.toMatch(
        /elke 5 minuten naar de accu|to the battery every 5 minutes/
      );
    }
  });

  it('storing the sun while holding: it holds again after 1 %', () => {
    expect(read('README.nl.md')).toContain(
      'Zakt de lading 1 %, dan wacht hij weer.'
    );
    expect(read('README.md')).toContain(
      'When the charge drops 1 %, it holds again.'
    );
  });

  it('docs/protocol.md: what the maker says and what was measured', () => {
    const doc = read('docs/protocol.md');
    // 3039 limits charging only, and is 4200 W by default (25-12-2026).
    expect(doc).toMatch(/\*\*Sunpura\.\*\* 3039 .{0,80}4200 by default/);
    expect(doc).toContain('it does not limit discharging');
    expect(doc).not.toMatch(/3039 defaults to an effective 800W/);
    // The lower limit of the battery did not stop it (measured).
    expect(doc).not.toMatch(/stops discharging at this SOC regardless/);
  });

  it('a meter of the grid is a requirement', () => {
    for (const file of ['README.md', 'README.txt'])
      expect(read(file), file).toMatch(/a meter for the grid in Homey/i);
    for (const file of ['README.nl.md', 'README.nl.txt'])
      expect(read(file), file).toMatch(/een meter van het net in Homey/i);
  });
});

describe('a battery with solar panels of its own', () => {
  // 0.7.2: the app takes the sun on those panels off the battery's own power
  // (`lib/roles/house-side.ts`). In 0.7.1 this text said that the amounts were
  // not right without a meter and that Live could stop when the sun shines.
  it('no meter at the battery: what the app does, and what stays unseen', () => {
    const nl = text('nl', 'settings.sources.battery_meter_missing');
    expect(nl).toContain('zonnepanelen op de accu zelf');
    expect(nl).toContain('haalt de app die zon er eerst af');
    expect(nl).toContain('tellen mee als verbruik van het huis');
    const en = text('en', 'settings.sources.battery_meter_missing');
    expect(en).toContain('solar panels on the battery itself');
    expect(en).toContain('takes that sun off first');
    expect(en).toContain('count as use of the house');
    for (const lang of ['nl', 'en'] as const) {
      const hint = text(lang, 'settings.sources.battery_meter_hint');
      expect(hint).toMatch(/^Option/);
      expect(`${nl} ${en} ${hint}`).not.toMatch(
        /kloppen dan niet|not right then|Live (kan|may)|aan te raden|advised/
      );
    }
  });
});

// 0.7.2: Homey kills the process of an app that is removed (Athom, guide on
// Homey Cloud, "Cleanup"), so nothing can be handed back then.
describe('removing the battery, and removing the app', () => {
  it('Hulp says which of the two the app can still do something about', () => {
    const nl = text('nl', 'settings.help.modes_3');
    expect(nl).toContain('Haal je de accu uit Homey terwijl de app stuurt');
    expect(nl).toContain('Zet Live dus eerst uit');
    const en = text('en', 'settings.help.modes_3');
    expect(en).toContain('If you remove the battery from Homey');
    expect(en).toContain('So switch Live off first');
    // And who reads only the README knows it as well.
    expect(read('README.nl.md')).toContain('Zet eerst Live uit');
    expect(read('README.md')).toContain('Switch Live off first');
  });

  // 0.7.2: a flow cannot answer what Live asks for the first time.
  it('README and the flow card: where to look when Live does not go on', () => {
    const app = JSON.parse(read('app.json')) as {
      flow: { actions: Array<{ id: string; hint: Record<string, string> }> };
    };
    const { hint } = app.flow.actions.find(c => c.id === 'ems_set_mode')!;
    expect(hint.nl).toContain('de eerste keer aan in de app zelf');
    expect(hint.en).toContain('The first time, switch Live on in the app');
    for (const [lang, file] of [
      ['nl', 'README.nl.md'],
      ['en', 'README.md'],
    ] as const) {
      for (const key of ['settings.needs.stop', 'settings.needs.never']) {
        const said = text(lang, key).replace(/\.$/, '');
        expect(read(file), `${file} ${key}`).toContain(`“${said}”`);
      }
    }
  });

  // 0.7.2 (owner, 26-12): it goes on, and the message is what counts.
  it('README says what Live does without a grid reading', () => {
    expect(read('README.nl.md')).toMatch(
      /Valt de meter van het net weg terwijl Live stuurt, dan gaat de app door/
    );
    expect(read('README.md')).toMatch(
      /drops out while Live steers, the app goes on with the plan/
    );
  });
});
