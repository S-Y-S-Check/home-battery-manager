import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { actWords } from '../lib/widgets/view';

/**
 * 0.6.10: one Dutch word for keeping the charge: "bewaren". Before, the
 * page and the widgets said "vasthouden" in one place and "bewaren" in the
 * other. English stays "hold". These words are the same in both tones.
 */

type Tree = { [key: string]: string | Tree };
const load = (lang: string): Tree =>
  JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as Tree;
const NL = load('nl');
const EN = load('en');
const at = (tree: Tree, key: string): unknown =>
  `settings.${key}`
    .split('.')
    .reduce<unknown>((o, k) => (o as Tree | undefined)?.[k], tree);

/** "vasthouden", "houdt vast" and "houdt zijn lading vast". */
const OLD = /vast\s?(ge)?(houd|hield)|\b(houdt?|hield)\b[^.;|]{0,60}\bvast\b/i;

const files = (dir: string, ext: RegExp): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter(f => ext.test(f))
    .map(f => `${dir}/${f}`);

describe('one word for keeping the charge', () => {
  it.each([
    ['shadow.act_hold', 'Bewaren', 'Hold'],
    [
      'shadow.act_res_note',
      'bewaren, accu levert niet (reserve',
      'hold, battery delivers nothing (reserve',
    ],
    ['overview.plan_res', '{pct} % bewaren', 'hold at {pct} %'],
    ['overview.would_hold', 'bewaren', 'hold'],
    ['overview.would_res', 'de reserve bewaren', 'keep the reserve'],
    ['schedule.st_hold', 'Bewaren', 'Hold'],
    [
      'planview.sent_hold',
      'De accu bewaart zijn lading',
      'The battery holds its charge',
    ],
    [
      'planview.sent_res',
      'De accu bewaart de reserve voor stroomuitval (noodstroomreserve)',
      'The battery holds the backup reserve',
    ],
    [
      'planview.then_hold',
      'daarna bewaart hij zijn lading',
      'then it holds its charge',
    ],
    [
      'planview.then_res',
      'daarna bewaart hij de reserve voor stroomuitval (noodstroomreserve)',
      'then it holds the backup reserve',
    ],
    ['day.note_hold_head', '{pct} % bewaren:', 'hold {pct} %:'],
    [
      'day.note_hold',
      'vanaf {at} kost stroom {eur}',
      'from {at} power costs {eur}',
    ],
  ])('%s', (key, nl, en) => {
    expect(at(NL, key)).toBe(nl);
    expect(at(EN, key)).toBe(en);
  });

  it('the words of the widgets', () => {
    expect(actWords('HOLD', 60, 30, 'nl')).toBe('bewaren');
    expect(actWords('HOLD', 60, 30, 'en')).toBe('hold');
    expect(actWords('HOLD', 30, 30, 'nl')).toBe(
      'noodstroomreserve bewaren (30 %)'
    );
    expect(actWords('HOLD', 30, 30, 'en')).toBe(
      'keeping the backup reserve (30 %)'
    );
  });

  it('the check knows the old wordings', () => {
    for (const s of [
      'overdag vasthouden',
      'levert of houdt vast',
      'De accu houdt zijn lading vast',
      'vastgehouden',
    ]) {
      expect(OLD.test(s), s).toBe(true);
    }
    expect(OLD.test('ontladen met een vast vermogen')).toBe(false);
  });

  it('the old word is nowhere on the page, in the widgets, cards or readme', () => {
    const all = [
      'locales/nl.json',
      'README.nl.md',
      'README.nl.txt',
      'app.json',
      ...files('settings', /\.(html|js)$/),
      ...files('widgets', /\.(html|js|json)$/),
      ...files('.homeycompose', /\.json$/),
      ...files('drivers', /\.json$/),
      ...files('lib/widgets', /(?<!\.test)\.ts$/),
    ];
    const left = all.flatMap(f =>
      readFileSync(f, 'utf8')
        .split('\n')
        .flatMap((line, i) => (OLD.test(line) ? [`${f}:${i + 1}`] : []))
    );
    expect(left).toEqual([]);
  });
});
