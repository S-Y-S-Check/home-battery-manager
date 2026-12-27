import { afterEach, describe, expect, it } from 'vitest';
import {
  fuseOpen,
  groupAnswered,
  liveNeeds,
  needsRefusalText,
  needsToldText,
  trialNeed,
  type NeedFacts,
} from './live-needs';
import { setTone, type TextLang } from './text-lang';

afterEach(() => void setTone('plain'));

/** A house in which all is known. */
const GOOD: NeedFacts = {
  group: { shared: false, amps: 16, plugs: [], intervene: false },
  mains: '1x25',
  grid: { state: 'moves', w: null },
  money: null,
  platform: 2,
};
const codes = (over: Partial<NeedFacts>, lang: TextLang = 'nl') =>
  liveNeeds({ ...GOOD, ...over }, lang).map(n => n.code);

describe('an answer about the fuse box is missing', () => {
  const open = (emsGroup: unknown, emsMains: unknown): boolean =>
    fuseOpen(key => ({ emsGroup, emsMains })[key]);
  it('goes by what is stored alone', () => {
    expect(open({ shared: false }, '3x25')).toBe(false);
    expect(open({ shared: true, plugs: ['a'] }, 'unknown')).toBe(false);
    expect(open({ shared: true, plugs: [] }, '1x25')).toBe(true);
    expect(open(null, '1x25')).toBe(true);
    expect(open({ shared: false }, null)).toBe(true);
  });
});

describe('what is open before Live', () => {
  it('nothing, when all of it is known', () => {
    expect(codes({})).toEqual([]);
    expect(codes({ group: { shared: true, amps: 16, plugs: ['a'] } })).toEqual(
      []
    );
    expect(codes({ mains: 'unknown' })).toEqual([]);
  });

  it.each([[null], [undefined], ['x'], [{}], [{ amps: 16, plugs: ['a'] }]])(
    'the group was never filled in: %j',
    group => {
      expect(groupAnswered(group)).toBe(false);
      expect(codes({ group })).toEqual(['group']);
    }
  );

  it('"own group" is an answer; shared with nothing is half of one', () => {
    expect(codes({ group: { shared: false } })).toEqual([]);
    expect(codes({ group: { shared: true, plugs: [] } })).toEqual([
      'group_plugs',
    ]);
  });

  it('shared with devices that are no longer there is nothing as well', () => {
    const group = { shared: true, amps: 16, plugs: ['a', 'b'] };
    expect(codes({ group, groupSeen: true })).toEqual([]);
    const [gone] = liveNeeds({ ...GOOD, group, groupSeen: false }, 'nl');
    expect(gone).toMatchObject({ code: 'group_plugs', go: 'fuse', soon: true });
    expect(gone!.text).toContain('ziet geen van de aangevinkte apparaten meer');
    // A group of its own has none to see.
    expect(codes({ group: { shared: false }, groupSeen: false })).toEqual([]);
  });

  it('the connection of the house', () => {
    for (const mains of [null, undefined, '', '2x25', 35]) {
      expect(codes({ mains })).toEqual(['mains']);
    }
  });

  it('a grid meter that does not measure', () => {
    expect(codes({ grid: { state: 'none', w: null } })).toEqual(['grid']);
    for (const state of ['new', 'still'] as const) {
      expect(codes({ grid: { state, w: 0 } })).toEqual(['grid']);
    }
    const [still] = liveNeeds(
      { ...GOOD, grid: { state: 'still', w: 0 } },
      'nl'
    );
    expect(still!.text).toContain('staat al langer dan een uur stil op 0 W');
    expect(still!.todo).toContain('Instellen, Meters en zon');
    expect(still!.go).toBe('sources');
    // One that moves, but has just begun, is told how to show it.
    const [fresh] = liveNeeds({ ...GOOD, grid: { state: 'new', w: 7 } }, 'en');
    expect(fresh!.text).toContain('stands at 7 W');
    expect(fresh!.todo).toContain('kettle');
    // One that gives nothing now, whatever it did before.
    const [gone] = liveNeeds({ ...GOOD, grid: { state: 'gone', w: 7 } }, 'nl');
    expect(gone!.text).toContain('er komt geen nieuwe waarde binnen');
    expect(gone!.todo).toContain('of die meter in Homey nog werkt');
    // One the user does not share with the app (Homey 13.7.1): done in Homey.
    const [hidden] = liveNeeds(
      { ...GOOD, grid: { state: 'hidden', w: null } },
      'nl'
    );
    expect(hidden!.text).toContain('want je deelt hem niet met deze app');
    expect(hidden!.todo).toContain('onder Apprechten');
    // These may be over in a moment: only for who switches Live on.
    expect([still, fresh, gone, hidden].map(n => n!.soon)).toEqual([
      undefined,
      true,
      true,
      true,
    ]);
  });

  it('a currency other than the euro, and a Homey Pro of 2016 to 2019', () => {
    expect(codes({ money: 'NOK' })).toEqual(['currency']);
    expect(liveNeeds({ ...GOOD, money: 'NOK' }, 'nl')[0]!.text).toContain(
      'in NOK'
    );
    // The SDK: absent on older versions, "assume platformVersion equals 1".
    for (const platform of [1, undefined, null]) {
      expect(codes({ platform })).toEqual(['homey']);
    }
    // A Homey that is still to come is no old one.
    expect(codes({ platform: 3 })).toEqual([]);
  });

  it('all at once, what nobody can change first', () => {
    expect(
      codes({
        group: null,
        mains: null,
        grid: { state: 'none', w: null },
        money: 'SEK',
        platform: 1,
      })
    ).toEqual(['homey', 'currency', 'group', 'mains', 'grid']);
  });
});

describe('the words', () => {
  const NEW_USER = { ...GOOD, group: null, mains: null };

  it('Live asked for by a flow: what is missing, and where to go', () => {
    expect(needsRefusalText(liveNeeds(NEW_USER, 'nl'), 'nl')).toBe(
      'Live staat nog niet aan. De app weet nog niet of de accu een eigen groep in de meterkast heeft en welke hoofdaansluiting je huis heeft. Zet Live één keer aan in de app (tab Sturing): daar vraagt hij het, en lees je waarom. Uit en Schaduw werken gewoon.'
    );
    const grid = { state: 'still' as const, w: 0 };
    expect(needsRefusalText(liveNeeds({ ...GOOD, grid }, 'nl'), 'nl')).toMatch(
      /^Live staat nog niet aan\. De netmeting staat al langer dan een uur stil op 0 W\..*Instellen, Meters en zon.*Uit en Schaduw werken gewoon\.$/
    );
    expect(
      needsRefusalText(liveNeeds({ ...NEW_USER, platform: 1 }, 'en'), 'en')
    ).toMatch(/^Live is not on yet\. This is a Homey Pro from 2016 to 2019\./);
  });

  it('Live that was on already: it stays on, and what to fill in', () => {
    expect(needsToldText(liveNeeds({ ...GOOD, mains: null }, 'nl'), 'nl')).toBe(
      'Welke hoofdaansluiting heeft je huis? Kies hem bij Instellen, Meterkast. Tot dan rekent de app met 1 x 35 A, zoals hij al deed. Live blijft gewoon aan.'
    );
  });

  it('every text: both languages, one emoji in the playful tone', () => {
    const cases: Array<Partial<NeedFacts>> = [
      { group: null },
      { group: { shared: true, plugs: [] } },
      { mains: null },
      { group: null, mains: null },
      { grid: { state: 'none', w: null } },
      { grid: { state: 'new', w: null } },
      { grid: { state: 'new', w: 7 } },
      { grid: { state: 'still', w: 0 } },
      { grid: { state: 'gone', w: null } },
      { grid: { state: 'hidden', w: null } },
      { money: 'NOK' },
      { platform: 1 },
    ];
    for (const over of cases) {
      for (const tone of ['plain', 'fun']) {
        setTone(tone);
        const both = (['nl', 'en'] as const).map(lang => {
          const needs = liveNeeds({ ...GOOD, ...over }, lang);
          return [needsRefusalText(needs, lang), needsToldText(needs, lang)];
        });
        for (const i of [0, 1]) {
          expect(both[0]![i]).not.toBe(both[1]![i]);
          for (const lang of [0, 1]) {
            const text = both[lang]![i]!;
            const emoji = text.match(/\p{Extended_Pictographic}/gu) ?? [];
            expect(emoji.length, text).toBe(tone === 'fun' ? 1 : 0);
            expect(text).not.toMatch(/undefined|null|\s{2}|\.\./);
          }
        }
      }
    }
  });
});

describe('[S] after a back-up was put back', () => {
  it('Live waits until the trial is over, and says until when', () => {
    const need = trialNeed('14:32', 'nl');
    expect(need).toEqual({
      code: 'trial',
      text: 'De app kijkt nog tot 14:32 of alles goed gaat na het terugzetten van je back-up. Daarna kan Live aan.',
      todo: null,
      go: null,
      // No line and no message for who is in Live already.
      soon: true,
    });
    expect(trialNeed('14:32', 'en').text).toBe(
      'The app is checking until 14:32 whether all goes well after restoring your backup. Then you can switch Live on.'
    );
    // It comes before what the user could answer: that is no use now.
    const text = needsRefusalText(
      [need, ...liveNeeds({ ...GOOD, group: null }, 'nl')],
      'nl'
    );
    expect(text).toContain(need.text);
    expect(text).toContain('Uit en Schaduw werken gewoon.');
    expect(text).not.toContain('meterkast');
  });

  it('no plan with it: first the way back', () => {
    expect(trialNeed(null, 'nl').text).toBe(
      'De app krijgt met je teruggezette back-up geen plan gemaakt. Ga eerst terug naar hoe het was: Instellen, Back-up.'
    );
    expect(trialNeed(null, 'en').text).toBe(
      'The app cannot make a plan with your restored backup. First go back to how it was: Set up, Backup.'
    );
    expect(trialNeed(null, 'nl').go).toBe('backup');
  });
});
