import { describe, expect, it } from 'vitest';
import { baseText } from './base-text';
import { inPlain, setTone, type TextLang } from './text-lang';

/** 0.7.1: the message about an order that is only followed with another 3020. */

const said = (
  lang: TextLang,
  what: 'day' | 'stays',
  watts = 1500,
  battery: string | null = null
): string =>
  baseText('22:10', what, watts, '3', lang, battery).replace(
    /\u00a0|\u202f/g,
    ' '
  );

describe('baseText', () => {
  it('the first time: for a day', () => {
    expect(said('nl', 'day')).toBe(
      '22:10 – De accu deed niet wat de app vroeg (laden uit het net met 1.500 W). Met register 3020 op 6 in plaats van 3 deed hij het wel. De app gebruikt daarom 24 uur lang 6 en probeert daarna 3 weer. Je hoeft niets te doen.'
    );
    expect(said('en', 'day')).toBe(
      '22:10 – The battery did not do what the app asked (charging from the grid at 1,500 W). With register 3020 at 6 instead of 3 it did. So the app uses 6 for 24 hours and then tries 3 again. You need not do anything.'
    );
  });

  it('on a second day: from now on', () => {
    expect(said('nl', 'stays', 0)).toBe(
      '22:10 – Op een tweede dag deed de accu niet wat de app vroeg (zijn lading bewaren) met register 3020 op 3, en wel met 6. De app blijft nu 6 gebruiken, tot er andere firmware in de accu staat. Je hoeft niets te doen.'
    );
    expect(said('en', 'stays', -800)).toBe(
      '22:10 – On a second day the battery did not do what the app asked (supplying 800 W) with register 3020 at 3, and did with 6. The app keeps using 6 now, until the battery has other firmware. You need not do anything.'
    );
  });

  it('the other way round when 6 was chosen, and which battery of more', () => {
    const text = baseText('22:10', 'day', 0, '6', 'nl', 'Schuur');
    expect(text).toContain('De accu “Schuur” deed niet');
    expect(text).toContain('op 3 in plaats van 6');
    expect(baseText('22:10', 'stays', 0, '6', 'en', 'Shed')).toContain(
      'the battery “Shed” did not do'
    );
  });

  it('the playful tone says the same', () => {
    setTone('fun');
    try {
      for (const lang of ['nl', 'en'] as const) {
        for (const what of ['day', 'stays'] as const) {
          const fun = said(lang, what);
          expect(fun).not.toBe(inPlain(() => said(lang, what)));
          for (const part of ['3020', ' 3', ' 6']) expect(fun).toContain(part);
        }
      }
    } finally {
      setTone('plain');
    }
  });
});
