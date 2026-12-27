import { afterEach, describe, expect, it } from 'vitest';
import { chargePowerText } from './live-say';
import { setTone } from './text-lang';

afterEach(() => void setTone('plain'));

/** 0.6.10: a limit next to "charges faster" and "charges more slowly". */
describe('another charge power under a limit', () => {
  it('faster never says that the battery charges less', () => {
    expect(chargePowerText('02:15', 2050, 1200, 'K', 'nl')).toBe(
      '02:15 – De accu laadt nu sneller: met 2.050 W uit het net in plaats van 1.200 W. Meer kan nu niet: de groep van de accu in de meterkast zit aan zijn grens.'
    );
    for (const tone of ['plain', 'fun']) {
      setTone(tone);
      for (const why of ['K', 'P', 'O'] as const) {
        const nl = chargePowerText('02:15', 2050, 1200, why, 'nl');
        const en = chargePowerText('02:15', 2050, 1200, why, 'en');
        expect(nl).not.toMatch(/minder|kleinere|rustiger|kalm/);
        expect(en).not.toMatch(/less|smaller|slow|easy/);
        expect(nl.match(/🔋/g)?.length ?? 0).toBe(tone === 'fun' ? 1 : 0);
      }
    }
  });

  it('slower keeps the reason as it was', () => {
    expect(chargePowerText('02:15', 1200, 2050, 'K', 'nl')).toContain(
      'zit aan zijn grens, dus de accu laadt minder.'
    );
  });
});
