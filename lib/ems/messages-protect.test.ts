import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { foreignScheduleText, protectText, validWords } from './messages';

/** 0.5.5 (the maker, 18-12): the two new timeline texts, in plain Dutch. */

describe('protectText', () => {
  it('what, at which charge, and that it is no fault', () => {
    expect(protectText('06:10', 7.4, 1452.6)).toBe(
      '06:10 – De accu staat op 7 % en laadt zelf met 1.453 W uit het net. Dat is zijn eigen beveiliging: onder de 8 % laadt hij zichzelf bij, ook als de app om 0 W vraagt. Het is geen fout, en er stuurt geen andere app.'
    );
  });
});

describe('foreignScheduleText', () => {
  it('when read, until when, why it matters and what to do', () => {
    expect(foreignScheduleText('00:15', '00:10', '2026-12-20 00:00:00')).toBe(
      // 0.6.0 (owner, 20-12): "de app van de fabrikant", not the brand's
      // name for its app; "Sunpura AI" stays, it is the name of the mode.
      '00:15 – Let op: ook de app van de fabrikant stuurt een plan naar de accu (gelezen om 00:10, geldig tot zondag 20-12 om 00:00). De accu volgt het plan dat het laatst binnenkwam. Zet Sunpura AI uit in de app van de fabrikant, dan stuurt alleen deze app.'
    );
  });

  it('Live hands back to Sunpura AI: also the setting to change', () => {
    expect(foreignScheduleText('00:15', '00:10', null, true)).toMatch(
      /stuurt alleen deze app\. Zet ook op tab Sturing de keuze “Als de accu alleen je huis volgt” op Zelfconsumptie \(zonder AI\)\.$/
    );
  });

  it('names that setting as the page does', () => {
    for (const [lang, q] of [
      ['nl', ['“', '”']],
      ['en', ['“', '”']],
    ] as const) {
      const { steer, words } = (
        JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
          settings: Record<string, Record<string, string>>;
        }
      ).settings;
      const name = words!.self_name!;
      const text = foreignScheduleText('00:15', '00:10', null, true, lang);
      expect(text).toContain(`“${name}”`);
      expect(text).toContain(steer!.self_self);
      expect(steer!.sched_foreign_ai).toContain(`${q[0]}${name}${q[1]}`);
    }
  });

  it('without a readable validity: without "geldig tot"', () => {
    expect(foreignScheduleText('00:15', '00:10', null)).toContain(
      '(gelezen om 00:10). De accu volgt'
    );
    expect(validWords('garbage')).toBeNull();
    expect(validWords('2026-12-19 7:05')).toBe('zaterdag 19-12 om 07:05');
  });
});
