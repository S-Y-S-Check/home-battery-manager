import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  coldView,
  emptyCold,
  type ColdLearned,
  type ColdManual,
  type ColdSeen,
} from '../../lib/ems/cold';
import { openSettings, type FakeEl } from './page-runner';

/**
 * 0.5.5: the card "Hoe snel laadt je accu in de kou?" with Sunpura's
 * data of the cells: in words what the battery does, never the table.
 */

const plain = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2011/g, '-')
    .replace(/\u2060/g, '');

const M: ColdManual = {
  coldC: 10,
  coldW: 1600,
  chargeW: 2400,
  capKwh: 7.2,
  etaC: 0.91,
  etaD: 0.91,
  dischargeW: 800,
};

const SEEN: ColdSeen = {
  at: 0,
  cellC: 15,
  socPct: 37,
  low: { cellC: 8, hm: '05:00', i: 20, socPct: 60 },
};

/** The owner's measurements: ± 1,590 W at 5–10 °C, 900 W at 0–5 °C, full above. */
function learned(): ColdLearned {
  const l = emptyCold();
  l.bands[1]!.lim = [[900, 60, '2026-12-03']];
  l.bands[2]!.lim = [
    [1590, 60, '2026-12-01'],
    [1590, 40, '2026-12-02'],
  ];
  l.bands[3]!.fol = [[2400, 60, '2026-12-01']];
  return l;
}

function card(
  m: ColdManual = M,
  seen: ColdSeen | null = SEEN,
  l: ColdLearned | null = learned()
): { el: FakeEl; text: string; s: ReturnType<typeof openSettings> } {
  const s = openSettings();
  const v = coldView(l, m, { sensor: true, ambient: true }, seen);
  const el = s.page.coldCard(s.homey, v) as FakeEl;
  return { el, text: plain(el.textContent), s };
}

/** The text outside the fold-out "Wat de app zelf mat". */
function outside(el: FakeEl): string {
  return plain(
    el.children
      .filter(c => typeof c === 'string' || c.tag !== 'details')
      .map(c => (typeof c === 'string' ? c : c.textContent))
      .join(' ')
  );
}

describe('the cold card bij Instellen, Accu', () => {
  it('says in words what Sunpura gave and what it means now and tonight', () => {
    const { text } = card();
    // 0.6.0 (owner, 20-12): "de fabrikant", not the brand; and the
    // sentence on 48 V per pack and the charging efficiency is gone.
    expect(text).toContain('De fabrikant van je accu gaf de app');
    expect(text).not.toContain('Sunpura');
    expect(text).not.toMatch(/48 V|per pakket|laadrendement/);
    expect(text).toContain(
      'Je accu: 3 pakketten van 2,4 kWh ◐ (uit de capaciteit van 7,2 kWh op deze pagina)'
    );
    expect(text).toContain(
      'Nu: cel 15 °C, laadstand 37 % → laden tot 2.400 W (de omvormer is de grens).'
    );
    expect(text).toContain(
      'Koudste moment de komende 24 uur, volgens het plan: ± 8 °C rond 05:00, bij ± 60 % geladen. Laden kan dan tot ± 1.582 W (de kou is de grens).'
    );
    expect(text).toContain('Kou remt het ontladen bij jouw accu niet');
    expect(text).toContain('koude cellen nemen minder stroom op');
    // 0.6.0 (owner, 20-12): the sentence on the conversion is gone (the
    // absence is checked at the top of this test); the why ends the card.
    expect(text).not.toContain('laadrendement van 91');
  });

  it('never shows the table: no C-rate, one table only, folded away', () => {
    const { el, text } = card();
    expect(text).not.toMatch(/\d\s?C\b/); // "0,2C", "0.2 C", "1C"
    expect(text).not.toMatch(/C-rate|stroomsterkte/i);
    const tables = el.querySelectorAll('table');
    expect(tables).toHaveLength(1);
    expect(tables[0]!.closest('details')).not.toBeNull();
    // Outside the fold-out: one temperature with a limit now, one ahead.
    const out = outside(el);
    expect(out.match(/\d W\b/g)).toHaveLength(2);
    // None of the table's other numbers (cells or socket side).
    for (const w of ['1,440', '720', '2,160', '2,374', '3,600', '3,956']) {
      expect(text).not.toContain(w);
    }
  });

  it('the old measurements as a check: ✓ or wijkt af, never the plan', () => {
    const { el } = card();
    const det = el.querySelector('details')!;
    expect(det.open).toBe(false);
    expect(plain(det.querySelector('summary')!.textContent)).toBe(
      'Wat de app zelf mat'
    );
    const rows = det
      .querySelectorAll('tr')
      .map(r => r.querySelectorAll('td').map(c => plain(c.textContent)));
    expect(rows.slice(1).map(r => r[2])).toEqual([
      '—',
      'wijkt af',
      '✓',
      '✓',
      '—',
    ]);
    expect(rows[2]![1]).toContain('hooguit 900 W');
    expect(rows[3]![1]).toContain('hooguit 1.590 W');
    expect(plain(det.textContent)).not.toContain('Plan rekent met');
  });

  it('remembers the fold-out when the card is made again', () => {
    const { el, s } = card();
    const det = el.querySelector('details')!;
    det.open = true;
    det.fire('toggle');
    const again = s.page.coldCard(
      s.homey,
      coldView(learned(), M, { sensor: true, ambient: true }, SEEN)
    ) as FakeEl;
    expect(again.querySelector('details')!.open).toBe(true);
  });

  it('the coldest is now; no forecast; no reading yet', () => {
    expect(card(M, { ...SEEN, low: { ...SEEN.low!, i: 0 } }).text).toContain(
      'De komende 24 uur worden de cellen volgens het plan niet kouder dan nu.'
    );
    const none = card(M, { ...SEEN, low: null }).text;
    expect(none).toContain('Hoe koud de accu de komende uren wordt');
    const unknown = card(M, null).text;
    expect(unknown).toContain('Nu: nog geen temperatuur van de accu');
    expect(unknown).not.toContain('Koudste');
    expect(unknown).not.toContain('Hoe koud de accu de komende uren wordt');
  });

  it('cold now, the own lower limit, and colder than the data go', () => {
    const cold = card(M, { ...SEEN, cellC: 7, socPct: 50 }).text;
    expect(cold).toContain(
      'Nu: cel 7 °C, laadstand 50 % → laden tot 1.582 W (de kou is de grens).'
    );
    const own = card({ ...M, coldW: 1200 }, { ...SEEN, cellC: 7 }).text;
    expect(own).toContain('laden tot 1.200 W (jouw instelling hieronder');
    const frost = card(M, { ...SEEN, cellC: -22.5 }).text;
    expect(frost).toContain(
      'Nu: cel −22,5 °C, laadstand 37 % → laden tot 0 W (de gegevens van de fabrikant gaan niet zo ver: ◐ voor de zekerheid niet laden).'
    );
  });

  it('one pack: the cold can slow discharging too', () => {
    const { text } = card({ ...M, capKwh: 2.4, dischargeW: 1200 });
    expect(text).toContain('Je accu: 1 pakket van 2,4 kWh ◐');
    expect(text).toContain('kan de kou ook het ontladen afremmen');
  });

  it('without a sensor on the battery: what to choose, nothing more', () => {
    const s = openSettings();
    const v = coldView(null, M, { sensor: false, ambient: false }, SEEN);
    const el = s.page.coldCard(s.homey, v) as FakeEl;
    const text = plain(el.textContent);
    expect(text).toContain('Temperatuur bij de accu');
    expect(text).not.toContain('Nu:');
    expect(el.querySelectorAll('table')).toHaveLength(0);
  });

  it('says the same in English', () => {
    const en = JSON.parse(readFileSync('locales/en.json', 'utf8')) as {
      settings: { plan_settings: Record<string, string> };
    };
    const nl = JSON.parse(readFileSync('locales/nl.json', 'utf8')) as {
      settings: { plan_settings: Record<string, string> };
    };
    const keys = (o: Record<string, string>): string[] =>
      Object.keys(o).filter(k => k.startsWith('cold'));
    expect(keys(en.settings.plan_settings)).toEqual(
      keys(nl.settings.plan_settings)
    );
    for (const k of keys(en.settings.plan_settings)) {
      const a = en.settings.plan_settings[k]!.match(/\{\w+\}/g) ?? [];
      const b = nl.settings.plan_settings[k]!.match(/\{\w+\}/g) ?? [];
      expect([k, ...a.sort()]).toEqual([k, ...b.sort()]);
    }
  });
});
