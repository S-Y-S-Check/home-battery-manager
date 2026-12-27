import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CheckDiffers } from '../diag/command-check';
import {
  commandDiffersText,
  differsText,
  selfDiffersText,
} from './command-text';
import { inPlain, setTone } from './text-lang';

/** 0.6.7: the message about a command that is not in the battery. */

const power = (asked: number, found: number): CheckDiffers => ({
  what: 'power',
  register: '3003',
  asked,
  found,
});
const meter: CheckDiffers = {
  what: 'meter',
  register: '3022',
  asked: '0',
  found: '1',
};
const plain = (text: string): string => text.replace(/\u00a0|\u202f/g, ' ');

describe('commandDiffersText', () => {
  it('says what differs and that the app keeps steering', () => {
    const differs = [power(2000, 0), meter];
    expect(plain(commandDiffersText('21:18', '21:17', differs))).toBe(
      `21:18 – De opdracht van 21:17 staat niet goed in de accu. De app vroeg om te laden met 2.000 W, maar in de accu staat geen vermogen; bij “meter volgen” vroeg de app uit, maar in de accu staat aan. De app heeft dit meer dan één keer nagelezen en blijft gewoon sturen. Gebeurt dit vaker? Kijk dan of een andere app de accu ook bedient.`
    );
    expect(plain(commandDiffersText('21:18', '21:17', differs, 'en'))).toBe(
      `21:18 – The command of 21:17 is not in the battery the way the app gave it. The app asked it to charge at 2,000 W, but the battery shows no power; for “follow the meter” the app asked for “off”, but the battery shows “on”. The app has checked this more than once and simply keeps steering. Does this happen more often? Then check whether another app is also controlling the battery.`
    );
  });
});

describe('the order went out again (0.7.1)', () => {
  const said = (lang: 'nl' | 'en', again: number): string =>
    plain(commandDiffersText('14:05', '14:00', [meter], lang, { again }));

  it('says how often, and that it did not help', () => {
    expect(said('nl', 2)).toBe(
      '14:05 – De opdracht van 14:00 staat niet goed in de accu. Bij “meter volgen” vroeg de app uit, maar in de accu staat aan. De accu bevestigde de opdracht, en de app gaf hem nog twee keer, maar dat hielp niet. De app blijft gewoon sturen. Gebeurt dit vaker? Kijk dan of een andere app de accu ook bedient.'
    );
    expect(said('nl', 1)).toContain('en de app gaf hem nog één keer, maar');
    expect(said('en', 2)).toBe(
      '14:05 – The command of 14:00 is not in the battery the way the app gave it. For “follow the meter” the app asked for “off”, but the battery shows “on”. The battery confirmed the command, and the app gave it twice more, but that did not help. The app simply keeps steering. Does this happen more often? Then check whether another app is also controlling the battery.'
    );
    expect(said('en', 1)).toContain('and the app gave it once more, but');
  });

  it('the playful tone says the same', () => {
    setTone('fun');
    try {
      expect(said('nl', 2)).toContain('nog twee keer');
      expect(said('en', 2)).toContain('twice more');
      expect(said('nl', 2)).not.toBe(inPlain(() => said('nl', 2)));
    } finally {
      setTone('plain');
    }
  });
});

describe('on self-consumption something changed (0.7.1)', () => {
  const off: CheckDiffers = { ...meter, asked: '1', found: '0' };
  const ai: CheckDiffers = {
    what: 'ai',
    register: '3021',
    asked: '0',
    found: '1',
  };

  it('says what stands otherwise, and that the app leaves it', () => {
    expect(selfDiffersText('13:10', [off])).toBe(
      '13:10 – De accu staat anders dan zijn tegel zegt (Zelfconsumptie). Bij “meter volgen” vroeg de app aan, maar in de accu staat uit. Iets of iemand anders kan dat veranderd hebben, bijvoorbeeld in de app van de fabrikant. Deze app zet het niet terug; bij zijn volgende opdracht zet hij alles weer goed.'
    );
    expect(selfDiffersText('13:10', [off], 'en')).toBe(
      '13:10 – The battery is not set the way its tile says (Self-consumption). For “follow the meter” the app asked for “on”, but the battery shows “off”. Something or somebody else may have changed that, for instance in the manufacturer’s app. This app does not put it back; its next command puts everything right again.'
    );
  });

  it('with the AI on: the advice of the page', () => {
    for (const lang of ['nl', 'en'] as const) {
      const { tell } = (
        JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
          settings: { tell: Record<string, string> };
        }
      ).settings;
      expect(selfDiffersText('13:10', [ai], lang)).toContain(tell.cmd_ai);
      expect(selfDiffersText('13:10', [off], lang)).not.toContain(tell.cmd_ai);
    }
  });

  it('the playful tone says the same', () => {
    setTone('fun');
    try {
      for (const lang of ['nl', 'en'] as const) {
        const fun = selfDiffersText('13:10', [ai], lang);
        expect(fun).toContain('Sunpura AI');
        expect(fun).not.toBe(
          inPlain(() => selfDiffersText('13:10', [ai], lang))
        );
      }
    } finally {
      setTone('plain');
    }
  });
});

describe('differsText', () => {
  it('discharging, hours, and a value that is no switch', () => {
    expect(plain(differsText(power(-800, 2400)))).toBe(
      'de app vroeg om te ontladen met 800 W, maar in de accu staat laden met 2.400 W'
    );
    expect(
      differsText(
        {
          what: 'times',
          register: '3003',
          asked: '00:00-23:59',
          found: '00:00-12:00',
        },
        'en'
      )
    ).toBe(
      'for “hours of period 1” the app asked for 00:00-23:59, but the battery shows 00:00-12:00'
    );
    const limit = { register: '3003', asked: 100, found: 90 };
    expect(plain(differsText({ ...limit, what: 'charge_to' }))).toBe(
      'bij “laden tot” vroeg de app 100 %, maar in de accu staat 90 %'
    );
    expect(plain(differsText({ ...limit, what: 'discharge_to' }, 'en'))).toBe(
      'for “discharge down to” the app asked for 100 %, but the battery shows 90 %'
    );
    expect(
      differsText({
        what: 'register',
        register: '3020',
        asked: '6',
        found: '3',
      })
    ).toBe('bij “register 3020” vroeg de app 6, maar in de accu staat 3');
    expect(differsText({ ...meter, found: '7' })).toContain(
      'in de accu staat 7'
    );
  });

  it('uses the words of the page', () => {
    for (const lang of ['nl', 'en'] as const) {
      const words = (
        JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
          settings: { command: Record<string, string> };
        }
      ).settings.command;
      for (const what of [
        'slot',
        'times',
        'charge_to',
        'discharge_to',
        'ems',
        'ai',
        'meter',
        'schedule',
      ] as const) {
        const text = differsText(
          { what, register: '', asked: '1', found: '0' },
          lang
        );
        expect(/“(.*?)”/.exec(text)![1]!.toLowerCase()).toBe(
          words[what]!.toLowerCase()
        );
      }
    }
  });
});
