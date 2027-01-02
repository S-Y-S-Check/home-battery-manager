import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appClass } from '../../test/app-class';
import * as emsFlows from '../homey/ems-flows';
import { SUN_HOLD_KEY } from './sun-hold';
import { sunFailText, sunOkText, sunPlugText } from './sun-hold-text';

/** 0.6.7 (M8): the two flow cards and the two messages. */
const root = path.join(__dirname, '../..');
const read = (file: string): string =>
  readFileSync(path.join(root, file), 'utf8');

describe('store the sun while holding: cards and messages', () => {
  it.each([
    ['sun_hold_on', 'aan', 'on'],
    ['sun_hold_off', 'uit', 'off'],
  ])('the card %s', (id, nl, en) => {
    const card = JSON.parse(
      read(`.homeycompose/flow/actions/${id}.json`)
    ) as Record<'title' | 'hint', { nl: string; en: string }>;
    expect(card.title).toEqual({
      nl: `Zet Zon opslaan tijdens wachten ${nl}`,
      en: `Switch ${en} Store the sun while holding`,
    });
    expect(card.hint.nl).toBeTruthy();
    expect(card.hint.en).toBeTruthy();
    expect(read('app.ts')).toContain(`'${id}'`);
  });

  it('they switch the setting, and nothing else', async () => {
    const run = new Map<string, () => Promise<unknown>>();
    const saved: unknown[] = [];
    const card = (id: string) => ({
      registerRunListener(fn: () => Promise<unknown>) {
        run.set(id, fn);
        return this;
      },
      registerArgumentAutocompleteListener: () => undefined,
    });
    const App = appClass<{ registerEmsFlowCards(): void }>({
      './lib/ems/sun-hold': { SUN_HOLD_KEY },
      './lib/homey/ems-flows': emsFlows,
    });
    const errors: unknown[] = [];
    const self = Object.assign(Object.create(App.prototype), {
      log: () => undefined,
      error: (...a: unknown[]) => void errors.push(a),
      homey: {
        settings: { set: (...a: unknown[]) => void saved.push(a) },
        flow: {
          getTriggerCard: card,
          getActionCard: card,
          getConditionCard: card,
        },
      },
    }) as { registerEmsFlowCards(): void };
    self.registerEmsFlowCards();
    expect(errors).toEqual([]);
    expect(await run.get('sun_hold_on')!()).toBe(true);
    expect(await run.get('sun_hold_off')!()).toBe(true);
    expect(saved).toEqual([
      ['emsSunHold', true],
      ['emsSunHold', false],
    ]);
  });

  it('the setting starts a plan run and is known to the page', () => {
    expect(SUN_HOLD_KEY).toBe('emsSunHold');
    expect(read('app.ts')).toContain('key === SUN_HOLD_KEY');
  });

  it('the messages in both languages, with the time', () => {
    const plug = (lang: 'nl' | 'en', hm: string): string =>
      sunPlugText(lang, hm, 1536.4, '13:45');
    for (const [say, nl, en] of [
      [plug, /geeft nog steeds 1\.536 W aan.* 13:45/, /shows 1,536 W.* 13:45/],
      [
        sunFailText,
        /moet zijn lading weer bewaren, maar bevestigt dat niet/,
        /does not confirm/,
      ],
      [sunOkText, /bewaart zijn lading weer/, /holding its charge again/],
    ] as const) {
      expect(say('nl', '14:05')).toMatch(nl);
      expect(say('nl', '14:05')).toContain('14:05 –');
      expect(say('en', '14:05')).toMatch(en);
      expect(say('en', '14:05')).toContain('14:05 –');
    }
  });
});
