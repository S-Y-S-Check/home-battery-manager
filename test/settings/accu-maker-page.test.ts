import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAKER_STEP_EFF,
  withFlow,
  type BalanceDay,
} from '../../lib/roles/battery-balance';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.5.5 (the maker, 18-12). Tab Accu: the rest of a day is
 * "verlies en meetverschil", with a fold "Wat zit in deze rest?" and the
 * maker's 94 % per step (◐); the efficiency with the maker's reference;
 * "Laatst helemaal vol" with the maker's advice. Tab Systeem: the card
 * "Weergave (donker thema)" is gone.
 */

const root = path.join(__dirname, '../..');
const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const text = (x: FakeEl): string => read(x.textContent);
const fill = (key: string, map: Record<string, string | number> = {}) =>
  read(
    Object.entries(map).reduce(
      (s, [k, v]) => s.split(`{${k}}`).join(String(v)),
      nl(key)
    )
  );
const foldOf = (c: FakeEl, key: string): FakeEl | undefined =>
  c
    .querySelectorAll('details')
    .find(x => text(x.querySelector('summary')!) === read(nl(key)));

const NOW = Date.parse('2026-12-18T18:05:00Z');
const CAP = 7.2;

const day = (
  date: string,
  meterInKwh: number,
  meterOutKwh: number,
  socStart: number | null,
  socEnd: number | null,
  over: Partial<BalanceDay> = {}
): BalanceDay => ({
  date,
  quarters: 96,
  meterInKwh,
  meterOutKwh,
  batteryInKwh: meterInKwh * 0.9,
  batteryOutKwh: meterOutKwh / 0.9,
  pvDcKwh: 0.2,
  standbyW: 35.6,
  socStart,
  socEnd,
  efficiency: 0.51,
  effWhy: null,
  ...over,
});

function balance(days: BalanceDay[]) {
  const s = openSettings({ nowMs: NOW });
  s.page.renderBalance(s.homey, [
    {
      name: 'S2400',
      meterName: 'stekker',
      days: days.map(d => withFlow(d, CAP, 36)),
      periods: [],
    },
  ]);
  const cards = s
    .byId('balance')
    .all()
    .filter(x => x.className === 'card');
  return { s, cards };
}

describe('Inzicht, Accu: what is in the rest (0.5.5)', () => {
  it('the rest against what the maker expects, folded away', () => {
    // do 10-12: rest 0,30 kWh; 6 % × (2,15 + 0,04 + 0,20) = 0,14 kWh.
    const { s, cards } = balance([day('2026-12-10', 2.15, 0.04, 30, 46)]);
    const card = cards[0]!;
    expect(text(card)).toContain('verlies en meetverschil ± 0,30');
    const fold = foldOf(card, 'settings.balance.flow_rest_q')!;
    expect(fold.open).toBe(false);
    const t = text(fold);
    expect(t).toContain(
      fill('settings.balance.flow_rest_ref', { kwh: '0,14', rest: '0,30' })
    );
    // 1 % of 7,2 kWh.
    expect(t).toContain(
      fill('settings.balance.flow_rest_what', { step: '0,07' })
    );
    expect(t).toContain(
      fill('settings.balance.flow_rest_basis', { eff: 94, loss: 6 })
    );
    // Right under the bars, before "Alle meetwaarden".
    const folds = card.querySelectorAll('details');
    expect(folds.indexOf(fold)).toBe(0);
    expect(foldOf(card, 'settings.balance.flow_all')).toBe(folds[1]);
    // Open stays open when the page refreshes.
    fold.open = true;
    fold.fire('toggle');
    s.page.renderBalance(s.homey, [
      {
        name: 'S2400',
        meterName: 'stekker',
        days: [withFlow(day('2026-12-10', 2.15, 0.04, 30, 46), CAP, 36)],
        periods: [],
      },
    ]);
    const again = s
      .byId('balance')
      .all()
      .filter(x => x.className === 'card')[0]!;
    expect(foldOf(again, 'settings.balance.flow_rest_q')!.open).toBe(true);
  });

  it('a rest smaller than the stand-by: the meters differ a little', () => {
    // 2 in, 1,5 out, 50 → 50 %: rest 0,50 < stand-by 0,85.
    const { cards } = balance([
      day('2026-12-12', 2, 1.5, 50, 50, { pvDcKwh: 0 }),
    ]);
    expect(text(cards[0]!)).toContain(
      fill('settings.balance.flow_both', { kwh: '0,50' })
    );
    const fold = foldOf(cards[0]!, 'settings.balance.flow_rest_q')!;
    // 6 % × (2 + 1,5).
    expect(text(fold)).toContain(
      fill('settings.balance.flow_rest_ref_both', { kwh: '0,21', rest: '0,50' })
    );
    // 0.6.0: the two sentences begin alike since "volgens de fabrikant"
    // (and the old check held a raw placeholder, so it could not fail):
    // the end of the other sentence is not there.
    expect(read(nl('settings.balance.flow_rest_ref'))).toContain(
      'deze rest is'
    );
    expect(text(fold)).not.toContain('deze rest is');
  });

  it('no rest, no fold: more out than in, or no charge known', () => {
    const { cards } = balance([
      day('2026-12-14', 1, 1.6, 50, 50, { pvDcKwh: 0 }),
      day('2026-12-13', 2, 1, null, 40),
    ]);
    for (const c of cards) {
      expect(foldOf(c, 'settings.balance.flow_rest_q')).toBeUndefined();
      expect(foldOf(c, 'settings.balance.flow_all')).toBeDefined();
    }
  });

  it('the page keeps the same 94 % as the app', () => {
    const s = openSettings({ nowMs: NOW });
    expect(s.page.MAKER_STEP_PCT).toBe(Math.round(MAKER_STEP_EFF * 100));
  });
});

const EFF = {
  plan: { etaCPct: 91, etaDPct: 91, rtePct: 82.8, ownW: 36 },
  measured: { by: 'trips', etaPct: 91.1, rtePct: 83, n: 3 },
  trips: [],
  skipped: 0,
  restW: null,
};

function eff(lastFull: unknown, e: object = EFF) {
  const s = openSettings({ nowMs: NOW });
  s.page.renderEfficiency(s.homey, [
    { batteryId: 'bat', name: 'S2400', eff: e, lastFull },
  ]);
  return { s, box: s.byId('battEff') };
}

describe('Inzicht, Accu: the efficiency next to the maker (0.5.5)', () => {
  it('94 % per step, ± 88 % there and back; with or without a measurement', () => {
    const maker = fill('settings.eff.maker', { eff: 94, rt: 88 });
    const { box } = eff(null);
    expect(text(box)).toContain('83 %');
    expect(text(box)).toContain(maker);
    const card = box.querySelector('.ov-card')!;
    expect(text(card)).toContain(maker);
    const none = eff(null, { ...EFF, measured: null }).box;
    expect(text(none)).toContain(nl('settings.eff.none'));
    expect(text(none)).toContain(maker);
  });
});

describe('Inzicht, Accu: last completely full (0.5.5)', () => {
  const line = (lastFull: unknown): string => text(eff(lastFull).box);

  it('today, yesterday or so many days ago, with the date', () => {
    const since = '2026-01-01';
    expect(line({ date: '2026-12-18', daysAgo: 0, since })).toContain(
      fill('settings.eff.full_last', { when: nl('settings.eff.full_today') })
    );
    const s = openSettings({ nowMs: NOW });
    const dn = (d: string): string => read(s.page.dayNl(d));
    expect(line({ date: '2026-12-17', daysAgo: 1, since })).toContain(
      fill('settings.eff.full_last', {
        when: fill('settings.eff.full_yesterday', { date: dn('2026-12-17') }),
      })
    );
    expect(line({ date: '2026-11-26', daysAgo: 22, since })).toContain(
      fill('settings.eff.full_last', {
        when: fill('settings.eff.full_days', {
          n: 22,
          date: dn('2026-11-26'),
        }),
      })
    );
    expect(line({ date: '2026-11-26', daysAgo: 22, since })).toContain(
      '22 dagen geleden (do 26-11)'
    );
  });

  it('not full since the app looks back; nothing without a charge', () => {
    const s = openSettings({ nowMs: NOW });
    expect(line({ date: null, daysAgo: null, since: '2026-10-03' })).toContain(
      fill('settings.eff.full_never', {
        date: read(s.page.dayNl('2026-10-03')),
      })
    );
    for (const x of [null, undefined, {}]) {
      const t = line(x);
      expect(t).not.toContain(read(nl('settings.eff.full_q')));
      expect(t).not.toContain('99 % of meer');
    }
  });

  it("the maker's advice folded away, no alarm; it remembers being open", () => {
    const lf = { date: '2026-11-26', daysAgo: 22, since: '2026-01-01' };
    const { s, box } = eff(lf);
    const fold = foldOf(box, 'settings.eff.full_q')!;
    expect(fold.open).toBe(false);
    expect(text(fold)).toContain(read(nl('settings.eff.full_advice')));
    expect(box.querySelector('.bad')).toBeNull();
    expect(box.querySelector('.warn')).toBeNull();
    fold.open = true;
    fold.fire('toggle');
    s.page.renderEfficiency(s.homey, [
      { batteryId: 'bat', name: 'S2400', eff: EFF, lastFull: lf },
    ]);
    expect(foldOf(s.byId('battEff'), 'settings.eff.full_q')!.open).toBe(true);
  });
});

describe('Hulp, Systeem: no card "Weergave (donker thema)" (0.5.5)', () => {
  const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');

  it('the card and its probe are gone, the lamps and the dark CSS stay', () => {
    expect(html).not.toContain('settings.theme.title');
    expect(html).not.toContain('themeProbe');
    expect(html).toContain('<div id="lampProbe"></div>');
    expect(html).toContain('@media (prefers-color-scheme: dark)');
    const s = openSettings({ nowMs: NOW });
    expect(s.page.renderThemeProbe).toBeUndefined();
    expect(typeof s.page.renderLampProbe).toBe('function');
  });
});

describe('the new texts in English (0.5.5)', () => {
  const nlT = JSON.parse(
    readFileSync(path.join(root, 'locales/nl.json'), 'utf8')
  ) as { settings: Record<string, Record<string, string>> };
  const enT = JSON.parse(
    readFileSync(path.join(root, 'locales/en.json'), 'utf8')
  ) as { settings: Record<string, Record<string, string>> };
  const holes = (s: string): string[] => (s.match(/\{\w+\}/g) ?? []).sort();
  const keys = [
    'balance.flow_heat',
    'balance.flow_both',
    'balance.flow_left',
    'balance.flow_how',
    'balance.flow_rest_q',
    'balance.flow_rest_ref',
    'balance.flow_rest_ref_both',
    'balance.flow_rest_what',
    'balance.flow_rest_basis',
    'eff.maker',
    'eff.full_last',
    'eff.full_today',
    'eff.full_yesterday',
    'eff.full_days',
    'eff.full_never',
    'eff.full_q',
    'eff.full_advice',
  ];

  it('each in both languages, with the same blanks; no "heat" alone', () => {
    for (const key of keys) {
      const [sec, k] = key.split('.') as [string, string];
      const n = nlT.settings[sec]![k]!;
      const e = enT.settings[sec]![k]!;
      expect(typeof e, key).toBe('string');
      expect(holes(e), key).toEqual(holes(n));
      expect(e, key).not.toMatch(/[ëéï]|\b(de|het|een|accu)\b/);
    }
    expect(enT.settings.balance!.flow_heat).toBe(
      'losses and measuring difference ± {kwh}'
    );
    expect(nlT.settings.balance!.flow_heat).toBe(
      'verlies en meetverschil ± {kwh}'
    );
  });
});
