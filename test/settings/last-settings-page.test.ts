import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import {
  nl,
  openSettings,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, last round: what a beginner and an advanced user still tripped over
 * on Sturing and Instellen. The lines of Uitgebreid: sheet-page.test.ts; a
 * slow Homey: round2-joined-page.test.ts; Meterkast: overview-start.test.ts.
 */
const html = readFileSync('settings/index.html', 'utf8');
const flat = (x: string): string => x.replace(/\u00a0/g, ' ');

/** On its way: typed, and the field not left yet. */
const typing = (field: FakeEl, value: string): void => {
  field.value = value;
  field.fire('input');
};

describe('a number that is being typed', () => {
  const note = (s: SettingsPage): FakeEl | null =>
    s.byId('tab-schedule').querySelector('.chg-open');
  let s: SettingsPage;
  beforeEach(() => {
    s = openSettings({ nested: true });
    s.page.showTab(s.homey, 'schedule');
  });

  it('is not saved yet, and the page says so until it is', () => {
    const field = s.byId('emsShaveW');
    expect(note(s)).toBeNull();
    typing(field, '3500');
    expect(note(s)!.textContent).toBe(nl('settings.words.not_saved_yet'));
    typing(field, '3600');
    expect(s.byId('tab-schedule').querySelectorAll('.chg-open')).toHaveLength(
      1
    );
    expect(s.settings.emsShaveW).toBeUndefined();
    field.fire('change');
    expect(s.settings.emsShaveW).toBe(3600);
    expect(note(s)).toBeNull();
  });

  it('the page closes: what was typed is saved, and one that is not whole is not', () => {
    typing(s.byId('emsShaveW'), '3500');
    s.window('pagehide');
    expect(s.settings.emsShaveW).toBe(3500);
    // On the way to 3500: not a limit the app takes.
    typing(s.byId('emsShaveW'), '35');
    s.window('pagehide');
    expect(s.settings.emsShaveW).toBe(3500);
  });
});

describe('Accu: the line of a group after a save', () => {
  it('says the new number at once, and "aangepast" under the field', () => {
    const s = openSettings({ nested: true });
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      ...readPlanSettings(s.settings.planSettings),
      device: { minSocPct: 10, maxSocPct: 100 },
    });
    s.page.showTab(s.homey, 'settings');
    const line = (): string =>
      flat(s.byId('psFold-plan').querySelector('summary')!.textContent);
    const field = s
      .byId('psFold-plan')
      .querySelectorAll('input')
      .find(x => x.id === 'ps-minProfitEur')!;
    const was = line();
    // Whatever draws the sheet anew later does not come now.
    const now = Number(field.value.replace(',', '.')) + 0.01;
    typeIn(field, now.toFixed(2).replace('.', ','));
    expect(line()).not.toBe(was);
    expect(line()).toContain(now.toFixed(2).replace('.', ','));
    expect(s.byId(field.id.replace('ps-', 'psDef-')).textContent).toContain(
      nl('settings.plan_settings.changed')
    );
  });
});

describe('a button "Naar ...", and back', () => {
  /** The page 900 px down; gives where it is put after that. */
  const at = (y: number) => {
    const s = openSettings({ nested: true });
    const went: number[] = [];
    s.page.scrollY = y;
    s.page.scrollTo = (_x: number, to: number) => {
      went.push(to);
      s.page.scrollY = to;
    };
    return { s, went };
  };
  const jump = (s: SettingsPage, from: string, to: string): void => {
    s.page.showTab(s.homey, from);
    const make = s.page.ovGo as (h: unknown, t: string) => FakeEl;
    const b = make(s.homey, to);
    s.byId(`tab-${from}`).appendChild(b);
    s.page.scrollY = 900;
    b.click();
  };

  it('straight back: where he was, with the same folds open', () => {
    const { s, went } = at(0);
    jump(s, 'schedule', 'fuse');
    expect(s.page.activeTab).toBe('fuse');
    expect(went.at(-1)).toBe(0);
    s.page.showTab(s.homey, 'schedule');
    expect(went.at(-1)).toBe(900);
  });

  it('a fold he had opened is still open; after a third sheet it is not', () => {
    const { s, went } = at(0);
    s.page.showTab(s.homey, 'schedule');
    const fold = s.byId('steerMore');
    fold.open = true;
    jump(s, 'schedule', 'fuse');
    s.page.showTab(s.homey, 'schedule');
    expect(fold.open).toBe(true);
    jump(s, 'schedule', 'fuse');
    s.page.showTab(s.homey, 'help');
    expect(fold.open).toBe(false);
    s.page.showTab(s.homey, 'schedule');
    expect(went.at(-1)).toBe(0);
  });

  it('by a tab it begins at the top, as always', () => {
    const { s, went } = at(0);
    s.page.showTab(s.homey, 'schedule');
    s.page.scrollY = 900;
    s.page.showTab(s.homey, 'fuse');
    s.page.showTab(s.homey, 'schedule');
    s.timeouts();
    expect(went.at(-1)).toBe(0);
  });
});

describe('Sturing: the jumps at the top', () => {
  it('what you use stands before the technical choices, in the page itself', () => {
    const tab = html.slice(
      html.indexOf('<section id="tab-schedule"'),
      html.indexOf('<section id="tab-appliances"')
    );
    const order = [
      'steerModes',
      'steerStatus',
      'schBase',
      'rsvCard',
      'schBlocks',
      'awayFold',
      'steerFineTitle',
      'steerSelf',
      'emsNoOther',
      'emsSunHold',
      'emsEmptyCharge',
      'emsShave',
      'steerMore',
    ].map(id => tab.indexOf(`id="${id}"`));
    expect(order.every(i => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('Live waits for one of those: a button goes there', () => {
    const s = openSettings({ nested: true });
    const draw = (mode: string, codes: string[]): FakeEl => {
      s.page.renderSteer(
        s.homey,
        {
          steer: {
            mode,
            selfMode: 'self',
            noOtherEms: false,
            live: {
              active: false,
              interlock: { ok: false, reasons: codes.map(() => 'x'), codes },
            },
          },
        },
        { mode }
      );
      return s.byId('steerStatus');
    };
    s.page.showTab(s.homey, 'schedule');
    for (const mode of ['shadow', 'live']) {
      const go = draw(mode, ['other_unset']).querySelectorAll('#steerToOther');
      expect(go, mode).toHaveLength(1);
      const sheet = s.page.activeTab;
      go[0]!.click();
      expect(s.page.activeTab).toBe(sheet);
      // The part is open, and has the keyboard.
      const part = s.byId('emsNoOther').closest('.sh-part')!;
      expect(part.open).toBe(true);
      expect(part.querySelector('summary')!.focused).toBe(true);
      expect(
        draw(mode, ['no_battery']).querySelectorAll('#steerToOther')
      ).toEqual([]);
    }
  });

  it('each part, and last Laad vannacht, that says it is on Vandaag', () => {
    const s = openSettings({ nested: true });
    s.page.showTab(s.homey, 'schedule');
    const jumps = s.byId('schJumps').querySelectorAll('button');
    expect(jumps.map(x => x.getAttribute('data-ux4-go'))).toEqual([
      'schBaseTitle',
      'rsvTitle',
      'schTitle',
      'awayTitle',
      'steerFineTitle',
      'ovQuickCard',
    ]);
    for (const x of jumps.slice(0, -1))
      expect(html).toContain(`id="${x.getAttribute('data-ux4-go')}"`);
    const night = jumps.at(-1)!;
    const key = 'settings.today_more.jump_night';
    expect(night.getAttribute('data-i18n')).toBe(key);
    expect(nl(key)).toContain(nl('settings.shell.tab_today'));
    night.click();
    expect(s.page.activeTab).toBe('overview');
  });

  it('a new block comes in sight', () => {
    const s = openSettings({ nested: true });
    s.page.showTab(s.homey, 'schedule');
    const seen: FakeEl[] = [];
    const proto = Object.getPrototypeOf(s.byId('schBlocks')) as {
      scrollIntoView?: () => void;
    };
    const old = proto.scrollIntoView;
    proto.scrollIntoView = function (this: FakeEl) {
      seen.push(this);
    };
    try {
      s.byId('schAdd').click();
    } finally {
      if (old) proto.scrollIntoView = old;
      else delete proto.scrollIntoView;
    }
    const blocks = s
      .byId('schBlocks')
      .children.filter(x => typeof x !== 'string');
    expect(seen.at(-1)).toBe(blocks.at(-1));
  });
});

describe('ticks, and words', () => {
  it('a tick stands at its own words, whatever label it is in', () => {
    expect(html).toMatch(/\.sheet label \{\s*position: relative;\s*\}/);
    expect(html).toMatch(/\.aw-form > label,/);
  });

  it('Meters en zon: the proposal above what is missing, with what it fills in', () => {
    const order = ['srcFills', 'srcSuggest', 'srcCan', 'srcRoles'].map(x =>
      html.indexOf(`id="${x}"`)
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const s = openSettings({ nested: true });
    const p1 = { deviceId: 'p1', capability: 'measure_power' };
    const sun = { deviceId: 'pv', capability: 'measure_power' };
    s.api['GET /roles'] = () => ({
      current: { grid: [p1] },
      suggested: { grid: [p1], pv_ac: [sun] },
      candidates: {
        grid: [{ ...p1, name: 'P1 meter', value: 5 }],
        pv_ac: [{ ...sun, name: 'Dak', value: 5 }],
      },
      meters: {},
      batteries: [],
    });
    s.page.showTab(s.homey, 'sources');
    const go = s.byId('srcSuggest');
    expect(s.byId('srcFills').textContent).toBe(
      `${nl('settings.words.src_fills')}${nl('settings.sources.pv_ac')}: Dak`
    );
    expect(go.classList.contains('btn-go')).toBe(true);
    s.page.srcCurrent = { grid: [p1], pv_ac: [sun] };
    s.page.renderCan(s.homey);
    expect(s.byId('srcFills').textContent).toBe(nl('settings.words.src_same'));
    expect(go.classList.contains('btn-go')).toBe(false);
  });

  it('one name for the reserve, with the word of the trade behind it', () => {
    const name = 'Reserve voor stroomuitval';
    expect(nl('settings.plan_settings.reservePct')).toBe(
      `${name} (noodstroomreserve)`
    );
    expect(nl('settings.quick.rs_btn')).toBe(name);
    expect(nl('settings.words.jump_reserve')).toBe(name);
    const all = readFileSync('locales/nl.json', 'utf8');
    expect(all).not.toMatch(/"rs_\w+": "[^"]*achter de hand/);
    // Who types the words of before finds it.
    expect(nl('settings.find.same.outage')).toMatch(/achter de hand/);
  });

  it('a block that is not kept: the button says what it does', () => {
    expect(html).toContain("no: 'settings.words.not_kept'");
    expect(nl('settings.change.open_q')).not.toContain('Annuleren');
  });
});
