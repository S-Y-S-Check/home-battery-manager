import { describe, expect, it } from 'vitest';
import type { ShaveView } from '../../lib/ems/peak-shave-run';
import { SHAVE_MAX_W, SHAVE_MIN_W, SHAVE_W } from '../../lib/ems/peak-shave';
import { nl, openSettings, type SettingsPage } from './page-runner';

/**
 * Peak shaving on the page: the choice and its limit on tab Sturing en
 * schema, and what it did on tab Systeem.
 */
const plain = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/[\u2060]/g, '');
const T = (k: string): string => nl(`settings.shave.${k}`);
const AT = Date.parse('2026-12-10T10:00:00Z');

const VIEW: ShaveView = {
  on: true,
  limitW: 3000,
  help: true,
  blocked: false,
  paper: false,
  cap: null,
  helpMs: null,
  usualW: 330,
  fullW: 2400,
  giveW: 1100,
  rows: [
    {
      k: 'help',
      on: AT,
      off: null,
      top: 4330,
      lag: 60_000,
      wh: 230,
      o0: 332,
      o1: 57,
      why: null,
      p: 1,
    },
    {
      k: 'less',
      on: AT - 7_200_000,
      off: AT - 6_600_000,
      top: 2310,
      lag: 40_000,
      wh: 325,
      o0: 120,
      o1: 28,
      why: 'room',
    },
  ],
  days: [
    {
      date: '2026-12-10',
      n: 3,
      less: 1420,
      cut: 460,
      give: 230,
      cutHelp: 275,
      sw: 2,
    },
  ],
  months: [{ month: '2026-12', w: 4022, w0: 4769, wh: 3290 }],
};
const status = (shave?: Partial<ShaveView>): object => ({
  lastRunAt: AT,
  last: { a0: 'G2400', soc: 52, soc0: 52, res: 30, min: 10 },
  steer: {
    mode: 'live',
    selfMode: 'self',
    live: { active: true, interlock: { ok: true, reasons: [] } },
    ...(shave ? { shave: { ...VIEW, ...shave } } : {}),
  },
});
const shown = (s: SettingsPage, id: string): string => {
  const line = s.byId(id);
  return line.hidden ? '' : plain(line.textContent);
};
function open(saved: Record<string, unknown> = {}) {
  const s = openSettings();
  Object.assign(s.settings, saved);
  s.page.loadShave(s.homey);
  s.page.wireSteer(s.homey);
  const field = s.byId('emsShaveW');
  return {
    s,
    field,
    type(text: string) {
      field.value = text;
      field.dispatchEvent({ type: 'input' });
      field.dispatchEvent({ type: 'change' });
    },
    tick(id: string, on: boolean) {
      const box = s.byId(id);
      box.checked = on;
      box.dispatchEvent({ type: 'change' });
    },
  };
}

describe('the choice and its limit', () => {
  it('off, with the limit folded away, until it is ticked', () => {
    const p = open();
    expect(p.s.byId('emsShave').checked).toBe(false);
    expect(p.s.byId('shaveLimit').hidden).toBe(true);
    expect(p.s.byId('shaveHelp').hidden).toBe(true);
    expect(p.field.value).toBe(String(SHAVE_W));
    p.tick('emsShave', true);
    expect(p.s.byId('shaveLimit').hidden).toBe(false);
    expect(p.s.byId('shaveHelp').hidden).toBe(false);
    expect(p.s.settings.emsShave).toBe(true);
    // Only what was changed is saved.
    expect('emsShaveW' in p.s.settings).toBe(false);
    expect('emsShaveHelp' in p.s.settings).toBe(false);
  });

  it('an old open page does not put the limit back', () => {
    const p = open({ emsShave: true, emsShaveW: 3000 });
    // Meanwhile a flow set another limit, and switched the help on.
    p.s.settings.emsShaveW = 2500;
    p.s.settings.emsShaveHelp = true;
    p.tick('emsShave', false);
    p.tick('emsShave', true);
    expect(p.s.settings).toMatchObject({
      emsShave: true,
      emsShaveW: 2500,
      emsShaveHelp: true,
    });
    p.tick('emsShaveHelp', false);
    expect(p.s.settings.emsShaveW).toBe(2500);
    // Looked at again, the page shows it.
    p.s.page.loadShave(p.s.homey);
    expect(p.field.value).toBe('2500');
  });

  it('not under the hands of who is typing', () => {
    const p = open({ emsShave: true, emsShaveW: 3000 });
    const doc = p.s.page.document as { activeElement: unknown };
    p.field.value = '25';
    doc.activeElement = p.field;
    p.s.page.loadShave(p.s.homey);
    expect(p.field.value).toBe('25');
  });

  it('whole steps within the range; anything else is said, not saved', () => {
    const p = open({ emsShave: true, emsShaveW: 3000 });
    p.type('2580');
    expect(p.s.settings.emsShaveW).toBe(2500);
    expect(p.field.value).toBe('2500');
    for (const bad of ['', '900', '17100', 'x']) {
      p.type(bad);
      expect(shown(p.s, 'shaveLow')).toMatch(
        /^Niet opgeslagen: kies 1.?500 tot en met 17.?000 W\.$/
      );
      expect(p.s.settings.emsShaveW).toBe(2500);
    }
    // The field and the app agree on the range.
    p.type(String(SHAVE_MIN_W));
    expect(p.s.settings.emsShaveW).toBe(SHAVE_MIN_W);
    p.type(String(SHAVE_MAX_W));
    expect(p.s.settings.emsShaveW).toBe(SHAVE_MAX_W);
  });

  it('says what a low limit costs, while it is being chosen', () => {
    const p = open({ emsShave: true, emsShaveW: 3000 });
    p.s.page.renderSteer(p.s.homey, status({}));
    expect(shown(p.s, 'shaveLow')).toBe('');
    p.type('2500');
    expect(shown(p.s, 'shaveLow')).toBe(
      'Met deze grens laadt je accu bij gewoon verbruik van je huis met ± 1.950 W. Laden duurt dan langer.'
    );
    p.s.page.renderSteer(p.s.homey, status({ usualW: 1200 }));
    p.type('1500');
    expect(shown(p.s, 'shaveLow')).toBe(T('low_none'));
  });
});

describe('what it does now', () => {
  const now = (shave?: Partial<ShaveView>): string => {
    const p = open();
    p.s.page.renderSteer(p.s.homey, status(shave));
    return shown(p.s, 'shaveNow');
  };
  it('only while it does something', () => {
    expect(now()).toBe('');
    expect(now({})).toBe('');
    const cap = { w: 450, sinceMs: AT, topW: 2310 };
    expect(now({ cap })).toMatch(
      /^Nu: de accu laadt met hooguit 450 W, want de rest van het huis vroeg tot 2\.310 W en jouw grens is 3\.000 W \(sinds \d\d:00\)\.$/
    );
    expect(now({ cap: { ...cap, w: 0 } })).toMatch(/laadt even niet/);
    expect(now({ cap, paper: true })).toMatch(/^Op papier \(Schaduw\)/);
    expect(now({ helpMs: AT })).toMatch(/^Op papier: de accu zou nu bijspr/);
    expect(now({ cap, on: false })).toBe('');
  });
  it('not what was so before the app started again', () => {
    const p = open();
    const cap = { w: 450, sinceMs: AT, topW: 2310 };
    const st = status({ cap }) as { steer: object };
    const starting = {
      ...st,
      lastRunAt: null,
      steer: {
        ...st.steer,
        live: { active: false, interlock: { ok: false, reasons: [] } },
      },
    };
    p.s.page.renderSteer(p.s.homey, starting);
    expect(shown(p.s, 'shaveNow')).toBe('');
  });
  it('how much the battery could help, or why not', () => {
    const p = open();
    p.s.page.renderSteer(p.s.homey, status({}));
    expect(shown(p.s, 'shaveHelpNote')).toContain('1.100 W');
    p.s.page.renderSteer(p.s.homey, status({ blocked: true }));
    expect(shown(p.s, 'shaveHelpNote')).toBe(T('blocked'));
  });
});

describe('the log bij Hulp, Systeem', () => {
  const log = (shave: unknown) => {
    const s = openSettings();
    s.page.renderShaveLog(s.homey, shave);
    return {
      hidden: s.byId('sysShaveSec').hidden,
      text: plain(s.byId('sysShave').textContent),
      v: plain(s.byId('sysShaveV').textContent),
    };
  };
  it('is not there while it was never used', () => {
    expect(log(null).hidden).toBe(true);
    expect(log(undefined).hidden).toBe(true);
  });
  it('per time, per day and per month', () => {
    const r = log(VIEW);
    expect(r.hidden).toBe(false);
    expect(r.v).toBe('2 keer in de lijst');
    for (const part of [
      'bijgesprongen (op papier)',
      'minder geladen',
      '4.330 W',
      '0,23 kWh',
      '0,12 kWh → 0,03 kWh',
      T('end_room'),
      T('busy'),
      T('under_minute'),
      '1 min',
      '1,42 kWh',
      'december 2026',
      '4.022 W',
      '4.769 W',
      '3.290 W',
      T('counted'),
    ]) {
      expect(r.text).toContain(part);
    }
    expect(r.text).not.toMatch(/settings\.shave|undefined|NaN/);
  });
  it('the figure without it is called an estimate', () => {
    const r = log(VIEW);
    expect(r.text).toContain('Zonder deze functie (schatting)');
    expect(r.text).toContain('honderden watts te hoog of te laag');
    expect(r.text).toContain('links ongeveer hoeveel');
    expect(r.text).toContain('telt elke keer mee');
  });
  it('without the help on paper no columns of it', () => {
    const r = log({
      ...VIEW,
      days: [{ ...VIEW.days[0], give: 0, cutHelp: 0, sw: 0 }],
      months: [{ month: '2026-12', w: 4022, w0: 4769, wh: 4022 }],
    });
    expect(r.text).toContain(T('col_cut'));
    for (const k of ['col_give', 'col_cut_help', 'col_sw', 'col_with_help']) {
      expect(r.text).not.toContain(T(k));
      expect(log(VIEW).text).toContain(T(k));
    }
  });
  it('empty: says so', () => {
    const r = log({ ...VIEW, rows: [], days: [], months: [] });
    expect(r.v).toBe(T('none'));
    expect(r.text).not.toContain(T('counted'));
  });
  it('every reason to stop has its words', () => {
    for (const why of [
      'room',
      'plan',
      'reserve',
      'group',
      'data',
      'off',
      'live',
      'restart',
    ]) {
      const r = log({ ...VIEW, rows: [{ ...VIEW.rows[1], why }] });
      expect(r.text).toContain(T(`end_${why}`));
    }
  });
});

describe('Overzicht and the plan while the limit holds the charging back', () => {
  const NOW = Date.now();
  const card = (
    shave: Partial<ShaveView> | undefined,
    socketW: number,
    last: object = {}
  ): string => {
    const s = openSettings();
    const st = status(shave) as Record<string, unknown>;
    const d = new Date(NOW);
    const p2 = (n: number): string => String(n).padStart(2, '0');
    const day = `${p2(d.getDate())}-${p2(d.getMonth() + 1)}`;
    Object.assign(st, {
      lastRunAt: NOW,
      meters: { at: NOW, p1W: 2310 + socketW, socketW },
      last: {
        ...(st.last as object),
        blocks: `${day} 00:00-00:00 G2400 80%`,
        ...last,
      },
    });
    return plain(s.page.nowCard(s.homey, { status: st }).textContent);
  };
  const cap = { w: 450, sinceMs: NOW, topW: 2347 };
  const less = nl('settings.overview.shave_less');

  it('says why, and that the battery does as it was told', () => {
    const live = card({ cap }, 487);
    expect(live).toContain('begrenst het laden nu op 450 W');
    expect(live).toContain('jouw grens van 3.000 W');
    expect(live).toContain(less);
    expect(live).not.toContain('2.400 W');
    const stop = card({ cap: { ...cap, w: 0 } }, 37);
    expect(stop).toContain('nu even niet laden');
    expect(stop).toContain(less);
    expect(stop).not.toContain(nl('settings.overview.why_title'));
  });
  it('a battery that delivers meanwhile is still something else', () => {
    const text = card({ cap }, -400);
    expect(text).not.toContain(less);
    expect(text).toContain(nl('settings.overview.why_title'));
  });
  it('on paper it says so; without a ceiling nothing', () => {
    expect(card({ cap, paper: true }, 2437)).toContain('Op papier zou de accu');
    for (const none of [undefined, {}, { cap, on: false }]) {
      const text = card(none, 2437);
      expect(text).not.toContain('Pieken afvlakken');
      expect(text).toContain('2.400 W');
    }
  });
  it('a plan that reckons with the limit gives the power it charges with', () => {
    expect(card({}, 1487, { p0: 1450 })).toContain(
      '1.450 W (door jouw grens, Pieken afvlakken)'
    );
    const { page, homey } = openSettings();
    const note = (b: string): string =>
      plain(page.blockInfo(homey, b, 20, 10, 41).note);
    expect(note('15-12 19:00-21:00 G2400 71% p1450x8')).toBe(
      '2.400 W, 2 u lang minder: op zijn laagst 1.450 W (door jouw grens, Pieken afvlakken)'
    );
    expect(note('15-12 19:00-21:00 G2400 71% c1100x4 p1450x4')).toContain(
      'op zijn laagst 1.450 W (door jouw grens'
    );
    expect(note('15-12 19:00-21:00 G2400 71%')).toBe('2.400 W');
  });
});
