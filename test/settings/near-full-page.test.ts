import { describe, expect, it } from 'vitest';
import { nl, openSettings } from './page-runner';

/** 0.6.9: the card Nu while a battery that is nearly full pauses its charge. */
const plain = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/[\u2060]/g, '');

describe('the card Nu: charging, nearly full', () => {
  const NOW = Date.now();
  const card = (soc: number, socketW: number, mode = 'live'): string => {
    const s = openSettings();
    const d = new Date(NOW);
    const p2 = (n: number): string => String(n).padStart(2, '0');
    const day = `${p2(d.getDate())}-${p2(d.getMonth() + 1)}`;
    const st = {
      lastRunAt: NOW,
      meters: { at: NOW, p1W: 400 + socketW, socketW },
      last: {
        a0: 'G2400',
        soc,
        soc0: soc,
        res: 0,
        min: 10,
        blocks: `${day} 00:00-00:00 G2400 100%`,
      },
      steer: {
        mode,
        selfMode: 'self',
        live: {
          active: mode === 'live',
          interlock: { ok: true, reasons: [] },
        },
      },
    };
    return plain(s.page.nowCard(s.homey, { status: st }).textContent);
  };
  const full = plain(nl('settings.overview.full_wait'));
  const why = nl('settings.overview.why_title');

  it('it pauses: as planned, and it says why', () => {
    for (const soc of [90, 95, 99]) {
      expect(card(soc, 36)).toContain(full);
      expect(card(soc, 36)).not.toContain(why);
    }
    expect(card(95, 590)).not.toContain(full); // it charges: as planned
  });

  it('below 90 %, delivering, or in Shadow: something else, as before', () => {
    for (const text of [card(89, 36), card(95, -400), card(95, 36, 'shadow')]) {
      expect(text).not.toContain(full);
      expect(text).toContain(why);
    }
  });
});
