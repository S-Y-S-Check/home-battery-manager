import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { startSteps } from '../../lib/view/start-steps';
import {
  choose,
  nl,
  openSettings,
  today as wholeTab,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.2: four new users that got stuck when the first day was walked through
 * for real: without a meter of the grid, with a fixed contract, with the meters
 * just chosen, and with a device that is not in the lists.
 */

const NOW = Date.parse('2026-12-14T09:07:00Z');
const plain = (s: string): string => s.replace(/[\u00a0\u2060]/g, ' ');
const says = (k: string): string => plain(nl('settings.' + k));
const P1 = { deviceId: 'p1', capability: 'measure_power' };
const OWN = { deviceId: 'bat', capability: 'measure_power.grid' };
const seen = (x: FakeEl): string => plain(x.textContent);
/** A text in one language, by its key. */
const text = (lang: string, key: string): string =>
  key
    .split('.')
    .reduce<unknown>(
      (o, k) => (o as Record<string, unknown>)[k],
      JSON.parse(
        readFileSync(path.join(__dirname, `../../locales/${lang}.json`), 'utf8')
      )
    ) as string;

interface Case {
  roles?: Record<string, object[]> | null;
  code?: string | null;
  hasFormula?: boolean;
  /** As api.ts says it: chosen after the last run. */
  since?: boolean;
  /** What Homey has a device for (`fitOf`). */
  fit?: string[];
}
function today(c: Case): { s: SettingsPage; card: FakeEl; box: FakeEl } {
  const s = openSettings({ nowMs: NOW });
  const roles = c.roles === undefined ? { grid: [P1] } : c.roles;
  if (roles) s.settings.roles = { current: roles, history: [] };
  const code = c.code ?? null;
  s.api['GET /ems/shadow'] = () => ({
    mode: 'shadow',
    status: {
      lastRunAt: NOW - 60_000,
      lastError: code === null ? null : 'x',
      errorCode: code,
      hasFormula: c.hasFormula === true,
      ...(c.since ? { metersSince: true } : {}),
      last: null,
      prices: null,
      steer: { mode: 'shadow' },
    },
    report: null,
    start: startSteps({
      batteries: 1,
      roles,
      rolesFit: c.fit ?? null,
      planSaved: false,
      priceFormula: c.hasFormula ? '[[price]] * 1.21' : null,
      pricesRead: code === 'no_prices' ? false : null,
      planesSet: 0,
      profileWait: false,
      firstPlan: false,
      groupSaved: false,
      mode: 'shadow',
      periods: [],
    }),
  });
  s.page.load(s.homey);
  return { s, card: s.byId('ovStartCard'), box: wholeTab(s) };
}
const step = (card: FakeEl, id: string): string =>
  seen(
    card
      .querySelectorAll('.ux1-step')
      .find(x => x.getAttribute('data-step') === id)!
  );

function meters(
  o: {
    current?: Record<string, object[]> | null;
    suggested?: Record<string, object[]>;
    grid?: object[];
  } = {}
): SettingsPage {
  const s = openSettings({ nowMs: NOW });
  if (o.current) s.settings.roles = { current: o.current, history: [] };
  const own = { ...OWN, name: 'Thuisaccu', value: 0, units: 'W' };
  s.api['GET /roles'] = () => ({
    current:
      (s.settings.roles as { current: object } | undefined)?.current ?? null,
    suggested: o.suggested ?? { grid: [OWN] },
    candidates: { grid: o.grid ?? [own, { ...P1, name: 'P1', value: 480 }] },
    meters: {},
    gone: {},
    hidden: [],
    batteries: [{ id: 'bat', name: 'Thuisaccu' }],
  });
  s.page.showTab(s.homey, 'sources');
  return s;
}
const note = (s: SettingsPage): string | null =>
  s.byId('srcGridNote').hidden ? null : seen(s.byId('srcGridNote'));

describe('what the app needs stands before the work', () => {
  it('until the meters and the prices are there', () => {
    expect(seen(today({ roles: null }).card)).toContain(says('begin.need'));
    expect(seen(today({ hasFormula: false }).card)).toContain(
      says('begin.need')
    );
    expect(seen(today({ hasFormula: true }).card)).not.toContain(
      says('begin.need')
    );
  });

  it('and in the store text: the same two things', () => {
    for (const [lang, words] of [
      ['nl', ['dynamische stroomprijzen', 'meter van het net', 'P1-meter']],
      ['en', ['dynamic electricity prices', 'meter for the grid', 'P1 meter']],
    ] as const) {
      const need = text(lang, 'settings.begin.need');
      for (const w of words) expect(need).toContain(w);
    }
  });
});

describe('the meters were chosen a moment ago, the last run had none', () => {
  it('the app follows them; not "no meters chosen yet" beside the tick, nor "a new plan"', () => {
    const before = today({ roles: null, code: 'no_sources' });
    expect(seen(before.box)).toContain(says('firstuse.no_sources_why'));
    for (const code of ['no_sources', 'no_grid']) {
      const { box } = today({ code, since: true });
      expect(seen(box)).toContain(says('firstuse.meters_since'));
      expect(seen(box)).not.toContain(says(`firstuse.${code}_why`));
    }
    // Another meter chosen, but none of the grid: that is still the reason.
    const { box } = today({ roles: { pv_ac: [P1] }, code: 'no_grid' });
    expect(seen(box)).toContain(says('firstuse.no_grid_why'));
  });
});

describe('a fixed contract', () => {
  it('no prices at all: first those, and that a fixed contract gives no plan', () => {
    const { card, box } = today({ code: 'no_prices' });
    expect(step(card, 'price')).toContain(says('firststeps.price_none'));
    expect(step(card, 'price')).toContain(says('firststeps.price_none_sub'));
    expect(seen(box)).toContain(says('firstuse.no_prices_todo'));
    for (const k of ['firststeps.price_none_sub', 'firstuse.no_prices_todo']) {
      expect(says(k)).toContain('vast contract');
      expect(text('en', 'settings.' + k)).toMatch(/fixed contract/i);
    }
  });

  it('prices, and no formula yet: not "are the dynamic prices on there?"', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.feedIn = { presets: [], choice: null, unclear: [], checked: '' };
    const draw = (p: object | null): string => {
      s.page.renderPriceHelp(s.homey, p, true);
      return seen(s.byId('priceHelp'));
    };
    expect(draw({ formula: null, days: [] })).toContain(
      says('pricehelp.now_bare')
    );
    expect(draw(null)).toContain(says('pricehelp.now_none'));
    const own = draw({ formula: '{{ ([[price]] + 0.1) * 1.21 }}', days: [] });
    expect(own).not.toContain(says('pricehelp.now_bare'));
  });

  // 0.7.7: "([[price]]+ 0.1045) * 1.21" was said to be wrong (01-01-2027).
  it('the same formula written another way is the same', () => {
    const s = openSettings({ nowMs: Date.parse('2027-01-01T22:27:00+01:00') });
    s.page.feedIn = { presets: [], choice: null, unclear: [], checked: '' };
    const draw = (p: object | null): FakeEl => {
      s.page.renderPriceHelp(s.homey, p, true);
      return s.byId('priceHelp');
    };
    const code = draw(null).querySelector('.ph-code')!.textContent;
    const [, fix, times] = /\(([0-9.]+) \+ .*\* ([0-9.]+)/.exec(code)!;
    const formula = `([[price]]+ ${fix}) * ${times}`;
    const says2 = (line: object | null): string =>
      seen(draw({ formula, line, days: [] }));
    const start = says('pricehelp.now_diff').split('{')[0]!;
    const same = says('pricehelp.now_same').split('{')[0]!;
    const line = { fix: Number(fix), times: Number(times) };
    expect(says2(line)).toContain(same);
    expect(says2(line)).not.toContain('pas Homey Energie aan');
    for (const other of [
      { ...line, fix: line.fix + 0.0036 },
      { ...line, times: 1.09 },
      null,
    ])
      expect(says2(other), JSON.stringify(other)).toContain(start);
  });

  it('a formula, and no prices for a while: no word about the contract', () => {
    const { card } = today({ code: 'no_prices', hasFormula: true });
    expect(step(card, 'price')).toContain(says('firststeps.price'));
    expect(step(card, 'price')).toContain(says('firststeps.price_wait_sub'));
    expect(step(card, 'price')).not.toContain('vast contract');
  });
});

describe('no meter of the grid, only what the battery passes on', () => {
  it('Vandaag: how to see whether that is anything', () => {
    const { card } = today({ roles: { grid: [OWN] } });
    expect(step(card, 'sources')).toContain(says('firststeps.sources_own'));
    // With a meter beside it nothing is said of it.
    const both = today({ roles: { grid: [P1, OWN] } });
    expect(step(both.card, 'sources')).not.toContain(
      says('firststeps.sources_own')
    );
  });

  // He bought a P1 meter, as he was told, or shared it with the app later.
  it('a real meter came later: which one, on both', () => {
    const { card } = today({
      roles: { grid: [OWN] },
      fit: ['grid', 'grid_meter'],
    });
    expect(step(card, 'sources')).toContain(says('firststeps.sources_better'));
    expect(step(card, 'sources')).not.toContain(says('firststeps.sources_own'));
    const s = meters({
      current: { grid: [OWN] },
      suggested: { grid: [P1, OWN] },
    });
    expect(note(s)).toBe(says('sources.grid_better').replace('{name}', 'P1'));
  });

  it('Meters en zon: above “Zo klopt het”, and with what is chosen', () => {
    const s = meters();
    expect(note(s)).toBe(says('sources.grid_own'));
    expect(seen(s.byId('srcCan'))).toContain(says('sources.grid_ok_own'));
    const list = s
      .byId('srcRoles')
      .querySelectorAll('select')
      .find(x => x.attrs['data-role'] === 'grid')!;
    choose(list, 'p1|measure_power');
    expect(note(s)).toBe(null);
    expect(seen(s.byId('srcCan'))).toContain(says('sources.grid_ok'));
    choose(list, '');
    expect(note(s)).toBe(says('sources.grid_none'));
  });

  it('nothing to choose from: that, and where to get one', () => {
    const s = meters({ suggested: {}, grid: [] });
    expect(note(s)).toBe(says('sources.grid_none'));
  });
});

describe('Meters en zon for who begins', () => {
  it('the choice first: what the app can do now is folded', () => {
    const s = meters();
    const fold = s.byId('srcCan').querySelector('details')!;
    expect(fold.open).toBe(false);
    // Once chosen the list stands open while something important is missing
    // that this Homey has; what it has nothing for stays behind the line.
    const later = meters({
      current: { grid: [P1] },
      suggested: { grid: [P1], pv_ac: [{ ...P1, deviceId: 'roof' }] },
    });
    expect(later.byId('srcCan').querySelectorAll('details')).toEqual([]);
    expect(seen(later.byId('srcCan'))).toContain(says('sources.pv_ac_missing'));
    const bare = meters({ current: { grid: [P1] } });
    expect(bare.byId('srcCan').querySelector('details')!.open).toBe(false);
    expect(seen(bare.byId('srcCan'))).toContain(says('sources.pv_ac_missing'));
  });

  it('a device that is not there: how to get it in; "replaced" comes later', () => {
    const s = meters();
    expect(s.byId('srcNotThere').attrs['data-i18n']).toBe(
      'settings.sources.not_there'
    );
    expect(says('sources.not_there')).toContain('onder Apprechten');
    expect(s.byId('srcSwap').hidden).toBe(true);
    expect(meters({ current: { grid: [P1] } }).byId('srcSwap').hidden).toBe(
      false
    );
  });
});
