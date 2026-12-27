import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 0.5.6: the flow cards and the page route of Not at home exist in
 * the sources Homey builds from (`.homeycompose`), with a Dutch and an
 * English title, and the app has a listener or a trigger for each.
 */

const root = path.join(__dirname, '../..');
const read = (file: string): string =>
  readFileSync(path.join(root, file), 'utf8');
interface Card {
  title: { en: string; nl: string };
  titleFormatted?: { en: string; nl: string };
  hint?: { en: string; nl: string };
  args?: Array<{
    name: string;
    type: string;
    min?: number;
    max?: number;
    values?: Array<{ id: string }>;
  }>;
  tokens?: Array<{ name: string; type: string }>;
}
const card = (kind: string, id: string): Card =>
  JSON.parse(read(`.homeycompose/flow/${kind}/${id}.json`)) as Card;

describe('the flow cards of Not at home', () => {
  it.each([
    ['actions', 'away_on', 'Zet Niet thuis aan', 'Switch Not at home on'],
    [
      'actions',
      'away_on_for',
      'Zet Niet thuis aan voor een tijd',
      'Switch Not at home on for a while',
    ],
    ['actions', 'away_off', 'Zet Niet thuis uit', 'Switch Not at home off'],
    [
      'conditions',
      'away_is_on',
      'Niet thuis !{{staat aan|staat uit}}',
      'Not at home !{{is on|is off}}',
    ],
    [
      'triggers',
      'away_started',
      'Niet thuis ging aan',
      'Not at home was switched on',
    ],
    [
      'triggers',
      'away_ended',
      'Niet thuis ging uit',
      'Not at home was switched off',
    ],
  ])('%s/%s', (kind, id, nl, en) => {
    const c = card(kind, id);
    expect(c.title).toEqual({ en, nl });
    expect(c.hint?.nl).toBeTruthy();
    expect(c.hint?.en).toBeTruthy();
    // The app registers a listener, or fires the trigger.
    expect(read('app.ts')).toContain(`'${id}'`);
  });

  it('"for a while": a number from 1 to 365 and hours or days', () => {
    const c = card('actions', 'away_on_for');
    expect(c.titleFormatted).toEqual({
      en: 'Switch Not at home on for [[amount]] [[unit]]',
      nl: 'Zet Niet thuis aan voor [[amount]] [[unit]]',
    });
    expect(c.args).toMatchObject([
      { name: 'amount', type: 'number', min: 1, max: 365 },
      { name: 'unit', type: 'dropdown' },
    ]);
    expect(c.args![1]!.values!.map(v => v.id)).toEqual(['hours', 'days']);
  });

  it('the tags of the triggers are the ones the app gives', () => {
    expect(card('triggers', 'away_started').tokens).toMatchObject([
      { name: 'until', type: 'string' },
      { name: 'text', type: 'string' },
    ]);
    expect(card('triggers', 'away_ended').tokens).toMatchObject([
      { name: 'hours', type: 'number' },
      { name: 'text', type: 'string' },
    ]);
  });

  it('the page route: GET and POST /away', () => {
    const api = (
      JSON.parse(read('.homeycompose/app.json')) as {
        api: Record<string, { method: string; path: string }>;
      }
    ).api;
    expect(api.getAway).toEqual({ method: 'GET', path: '/away' });
    expect(api.postAway).toEqual({ method: 'POST', path: '/away' });
    expect(read('api.ts')).toContain('async getAway(');
    expect(read('api.ts')).toContain('async postAway(');
  });

  it('the texts of the card exist in both languages, with the same keys', () => {
    const keys = (file: string): string[] => {
      const all = JSON.parse(read(file)) as {
        settings: {
          away: Record<string, string>;
          notify: Record<string, string>;
        };
      };
      expect(all.settings.notify.kind_away).toBeTruthy();
      expect(all.settings.notify.kind_away_note).toBeTruthy();
      return Object.keys(all.settings.away);
    };
    expect(keys('locales/nl.json')).toEqual(keys('locales/en.json'));
    expect(keys('locales/nl.json')).toContain('now_on_until');
  });
});
