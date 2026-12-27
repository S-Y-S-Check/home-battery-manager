import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  capacityStored,
  readPlanSettings,
  SETTING_DEFS,
} from '../../lib/ems/plan-settings';
import { SAVE_EFFECT, SAVE_WORDS } from '../../lib/view/save-effect';
import { steerNow, type SteerNow } from '../../lib/view/steer-now';
import { pageScript } from '../widgets/page-runner';
import {
  choose,
  nl,
  openSettings,
  said,
  takeBack,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.6.9: a save says whether the battery notices anything of it. The table
 * is lib/view/save-effect.ts; this file holds the page to it: every save goes
 * through saveKey/saveApi, every key and route is in the table, and a save of
 * class 'live' really says it, where it was tapped, and long enough to read.
 * 0.7.0: a tap goes through chgSend, that names the setting it changes; what
 * it says stands in the line at the bottom, that is always in sight.
 */

const root = path.join(__dirname, '../..');
const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
const plain = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');

// --- the source of the page -------------------------------------------------

const script = pageScript(html);
const file = ts.createSourceFile('page.js', script, ts.ScriptTarget.Latest);
const wide = script.indexOf('wide.js: end of the copy');

interface Call {
  name: string;
  args: string[];
  at: number;
}
const calls: Call[] = [];
const visit = (n: ts.Node): void => {
  if (ts.isCallExpression(n)) {
    const args = n.arguments.map(a => a.getText(file));
    calls.push({
      name: n.expression.getText(file),
      args,
      at: n.getStart(file),
    });
  }
  n.forEachChild(visit);
};
visit(file);

/** `'emsMode'`, `KEYS.enabled` or `PLANES_KEY` → the key itself. */
function keyOf(raw: string): string {
  const literal = /^'([^']+)'$/.exec(raw);
  if (literal) return literal[1]!;
  const member = /^KEYS\.(\w+)$/.exec(raw);
  const own = script.slice(wide);
  const found = member
    ? new RegExp(`\\b${member[1]}: '(\\w+)'`).exec(own)
    : new RegExp(`var ${raw} = '(\\w+)'`).exec(own);
  return found?.[1] ?? raw;
}

describe('every save of the page goes through the table', () => {
  it('the copy on the page is the table', () => {
    const { page } = openSettings();
    expect({ ...page.SAVE_EFFECT }).toEqual(SAVE_EFFECT);
    expect({ ...page.SAVE_WORDS }).toEqual(SAVE_WORDS);
  });

  it('no Homey.set, POST or PUT outside saveKey and saveApi', () => {
    expect(wide).toBeGreaterThan(0);
    const raw = calls.filter(
      c =>
        c.at > wide &&
        (c.name === 'Homey.set' ||
          c.name === 'Homey.unset' ||
          (c.name === 'Homey.api' && c.args[0] !== "'GET'"))
    );
    // The two in the wrappers themselves, and nothing else.
    expect(raw.map(c => `${c.name}(${c.args.slice(0, 2).join(', ')})`)).toEqual(
      ['Homey.set(key, value)', 'Homey.api(method, path)']
    );
  });

  it('every key and every route it saves is in the table', () => {
    const names = new Set<string>();
    for (const c of calls) {
      if (c.name === 'saveKey') names.add(keyOf(c.args[1]!));
      // chgSteer sends what its callers name.
      if (c.name === 'chgSend' && c.args[1] !== 'key') {
        const as = /\bas: '([^']+)'/.exec(c.args[3]!)?.[1];
        names.add(as ?? keyOf(c.args[1]!));
      }
      if (c.name === 'chgSteer' && c.args[1] !== 'key')
        names.add(keyOf(c.args[1]!));
      if (c.name === 'saveApi' && c.args[2] !== 'path')
        names.add(`${keyOf(c.args[1]!)} ${keyOf(c.args[2]!)}`);
      if (c.name === 'swapPost') names.add(`POST ${keyOf(c.args[1]!)}`);
    }
    // The ticks of the card, wired in one go.
    for (const id of Object.keys(openSettings().page.STEER_TICKS))
      names.add(id);
    expect(names.size).toBeGreaterThan(30);
    expect([...names].filter(n => !(n in SAVE_EFFECT))).toEqual([]);
    // And nothing stands in the table that the page does not save: only the
    // route of the quick actions on tab Overview (part QUICK) may be missing.
    expect(
      Object.keys(SAVE_EFFECT).filter(n => !names.has(n) && !/quick/.test(n))
    ).toEqual([]);
  });

  it('a save that needs Live passes the sentence on', () => {
    const live = calls.filter(
      c =>
        c.name === 'saveApi' &&
        SAVE_EFFECT[`${keyOf(c.args[1]!)} ${keyOf(c.args[2]!)}`] === 'live'
    );
    expect(live.length).toBeGreaterThan(1);
    for (const c of live) {
      const quiet = c.args[5] === 'true';
      const done = c.args[4]!;
      expect(quiet || /^function \([^)]*\btail\b/.test(done), done).toBe(true);
      if (!quiet)
        expect(done.match(/\btail\b/g)!.length, done).toBeGreaterThan(1);
    }
    // Nothing of that class goes by saveKey any more.
    expect(
      calls.filter(
        c => c.name === 'saveKey' && SAVE_EFFECT[keyOf(c.args[1]!)] === 'live'
      )
    ).toEqual([]);
  });

  // 0.7.0: what a page changes at a tap is one place of a setting, and the
  // app says how it is now. Writing a whole setting is left for the mode and
  // for how much the page shows.
  it('a whole setting is written only for the mode and the level', () => {
    expect(
      calls
        .filter(c => c.name === 'saveKey')
        .map(c => keyOf(c.args[1]!))
        .sort()
    ).toEqual(['emsMode', 'pageLevel', 'pageShut']);
  });
});

// --- what the user sees -----------------------------------------------------

const SINCE = new Date(2026, 11, 23, 14, 5).getTime();
const at = (mode: 'off' | 'shadow' | 'live', live?: object, run = 1) =>
  steerNow(mode, {
    lastRunAt: run || null,
    steer: { live: live as never },
  });
const LOCK = 'de schakelaar van de andere sturing staat aan';
const NOW: Record<string, SteerNow> = {
  shadow: at('shadow'),
  off: at('off'),
  steers: at('live', { active: true }),
  start: at('live', { active: false }, 0),
  battery: at('live', { active: true, awaySince: SINCE }),
  lock: at('live', {
    active: false,
    interlock: { ok: false, reasons: [LOCK], codes: ['other_on'] },
  }),
  no_plan: steerNow('live', {
    lastRunAt: 1,
    lastError: 'x',
    steer: { live: { active: true } },
  }),
};

/** What each state adds, by the words of the save. */
const says = (state: string, words?: string): string | null =>
  state === 'steers'
    ? null
    : plain(
        nl(
          'settings.saved.' +
            (state === 'shadow' && words
              ? 'shadow_' + words
              : state === 'off' && words === 'self'
                ? 'off_self'
                : state)
        )
          .replace('{hm}', '14:05')
          .replace('{why}', LOCK)
      );

interface Played {
  s: SettingsPage;
  /** The timers the page set, with their time. */
  timers: Array<{ f: () => void; ms: number }>;
}
function open(state: string): Played {
  const s = openSettings({ nested: true });
  s.api['GET /ems/steer'] = () => NOW[state];
  s.api['GET /ems/shadow'] = () => ({
    mode: NOW[state]!.mode,
    // With a plan: before the first one the line is about that (0.7.2).
    status: {
      lastRunAt: 1,
      last: { at: 1 },
      steer: { mode: NOW[state]!.mode, live: {} },
    },
  });
  const timers: Played['timers'] = [];
  s.page.setTimeout = (f: () => void, ms = 0) => timers.push({ f, ms });
  return { s, timers };
}
/** Everything the page put off for less than `ms`, in the right order. */
const pass = (p: Played, ms: number): void => {
  for (let round = 0; round < 5; round++) {
    const due = p.timers.filter(t => t.ms <= ms).sort((a, b) => a.ms - b.ms);
    if (!due.length) return;
    due.forEach(t => p.timers.splice(p.timers.indexOf(t), 1));
    due.forEach(t => t.f());
  }
};
const tick = (s: SettingsPage, id: string): void => {
  s.byId(id).checked = true;
  s.byId(id).fire('change');
};
/** The line at the mode itself; the rest says it at the bottom. */
const saidMode = (s: SettingsPage): string => {
  const el = s.byId('said-emsMode');
  return el.hidden ? '' : plain(el.textContent);
};
const line = (s: SettingsPage): string => plain(said(s));

const PLAN_ANSWER = (s: SettingsPage) => () => ({
  defs: SETTING_DEFS,
  ...readPlanSettings(s.settings.planSettings),
  capStored: capacityStored(s.settings.planSettings),
  device: { minSocPct: 10, maxSocPct: 100 },
  models: [],
});

/** Per 'live' save: do it as the user does, and read what it says. */
const PLAY: Record<string, (p: Played) => string> = {
  emsSunHold: p => {
    tick(p.s, 'emsSunHold');
    return line(p.s);
  },
  emsEmptyCharge: p => {
    tick(p.s, 'emsEmptyCharge');
    return line(p.s);
  },
  emsShave: p => {
    tick(p.s, 'emsShave');
    return line(p.s);
  },
  emsShaveW: p => {
    typeIn(p.s.byId('emsShaveW'), '4000');
    return line(p.s);
  },
  emsSelfMode: p => {
    const device = (
      p.s.page.document.querySelectorAll(
        'input[name="emsSelfMode"]'
      ) as FakeEl[]
    ).find(i => i.value === 'device')!;
    choose(device, true);
    return line(p.s);
  },
  emsMains: p => {
    p.s.api['GET /group'] = () => ({
      settings: { shared: false, amps: 16, plugs: [], intervene: false },
      plugs: [],
      view: null,
      mains: p.s.settings.emsMains ?? null,
    });
    p.s.page.showTab(p.s.homey, 'fuse');
    choose(p.s.byId('mainsPick'), '1x25');
    expect(p.s.settings.emsMains).toBe('1x25');
    return line(p.s);
  },
  emsSchedule: p => {
    p.s.page.showTab(p.s.homey, 'schedule');
    choose(p.s.byId('schBase'), 'self');
    expect(p.s.settings.emsSchedule).toMatchObject({ base: 'self' });
    return line(p.s);
  },
  planSettings: p => {
    const { s } = p;
    s.settings.planSettings = { capKwh: 7.2 };
    s.api['GET /plan/settings'] = PLAN_ANSWER(s);
    s.page.showTab(s.homey, 'settings');
    typeIn(s.byId('ps-ownW'), '40');
    expect(s.settings.planSettings).toMatchObject({ ownW: 40 });
    return line(s);
  },
  emsPlanned: p => {
    const v = { id: 'dw', name: 'Vaatwasser' };
    p.s.page.applView = { planned: [], views: [] };
    p.s.page.savePlanned(p.s.homey, v, { id: 'dw', startMs: SINCE });
    const card = p.s.page.el('div') as FakeEl;
    p.s.page.applPlanned(p.s.homey, card, v);
    return plain(card.querySelector('p')!.textContent);
  },
  'POST /away': p => {
    p.s.api['POST /away'] = () => ({ ready: false });
    p.s.page.awayPost(p.s.homey, { do: 'on' }, () =>
      nl('settings.away.done_on')
    );
    return plain(p.s.page.awayNote.text);
  },
};
/** What the app does with it, while it steers. */
const BASE: Record<string, string> = {
  emsMains: nl('settings.group.saved'),
  planSettings: nl('settings.change.plan_next'),
  emsPlanned: nl('settings.appl.plan_set').replace('{hm}', '14:05'),
  'POST /away': nl('settings.away.done_on'),
};

describe('a save that needs Live says what the battery notices of it', () => {
  it('every one of them is played here', () => {
    const live = Object.keys(SAVE_EFFECT).filter(
      k => SAVE_EFFECT[k] === 'live'
    );
    // PUT /batteries is in test/settings/batteries-page.test.ts; the quick
    // actions (part QUICK) say their own words.
    expect(live.filter(k => !/^PUT \/batteries|quick/.test(k)).sort()).toEqual(
      Object.keys(PLAY).sort()
    );
  });

  for (const key of Object.keys(PLAY)) {
    for (const state of Object.keys(NOW)) {
      it(`${key}: ${state}`, () => {
        const text = PLAY[key]!(open(state));
        const more = says(state, SAVE_WORDS[key]);
        const base = plain(BASE[key] ?? nl('settings.change.plan'));
        if (more === null) {
          expect(text.endsWith(base), text).toBe(true);
          return;
        }
        expect(text.endsWith(' ' + more), text).toBe(true);
        // On Uit and while Live waits the promise of before is gone.
        if (state !== 'shadow') expect(text).not.toContain(base);
      });
    }
  }

  it('no answer, or a slow one: no sentence, never a guess', () => {
    const p = open('shadow');
    delete p.s.api['GET /ems/steer'];
    expect(PLAY.emsShave!(p)).toBe(
      `${nl('settings.shave.label')}: aan. ${nl('settings.change.plan')}`
    );
    // An answer that never comes: the confirmation comes without it.
    const q = open('shadow');
    const { api } = q.s.homey as { api: (...a: unknown[]) => void };
    (q.s.homey as { api: unknown }).api = (...a: unknown[]) => {
      if (a[1] !== '/ems/steer') api(...a);
    };
    q.s.api['POST /away'] = () => ({ ready: false });
    q.s.page.awayPost(q.s.homey, { do: 'on' }, () =>
      nl('settings.away.done_on')
    );
    expect(q.s.page.awayNote).toBeNull();
    pass(q, 2500);
    expect(plain(q.s.page.awayNote.text)).toBe(nl('settings.away.done_on'));
  });

  it('the rest says nothing about the battery', () => {
    const p = open('shadow');
    p.s.page.grpData = { settings: {}, view: {}, plugs: [] };
    tick(p.s, 'emsNoOther');
    expect(line(p.s)).toBe(
      `${nl('settings.other_q.name')}: nee. ${nl('settings.change.plan')}`
    );
    tick(p.s, 'emsShaveHelp');
    // Only on paper, in Live too: its own words.
    expect(line(p.s).endsWith(nl('settings.shave.saved_help'))).toBe(true);
    expect(p.s.asked).not.toContain('GET /ems/steer');
  });

  it('the tariff is in the same setting, and is no save for the battery', () => {
    const p = open('shadow');
    p.s.api['GET /plan/settings'] = PLAN_ANSWER(p.s);
    p.s.page.showTab(p.s.homey, 'contract');
    typeIn(p.s.byId('tar-exportEur'), '0,07');
    expect(p.s.settings.planSettings).toEqual({ exportEur: 0.07 });
    expect(line(p.s).endsWith(nl('settings.change.plan_next'))).toBe(true);
  });
});

describe('the confirmation is seen', () => {
  it('of the mode: right after what was tapped', () => {
    const { s } = open('shadow');
    const card = s.byId('steerCard').all();
    const last = card.indexOf(
      card.filter(x => x.tag === 'input' && x.name === 'emsMode').at(-1)!
    );
    const between = card.slice(last + 1, card.indexOf(s.byId('said-emsMode')));
    expect(between.map(x => x.tag).join()).toMatch(/^(span,?)*$/);
  });

  it('of the mode: still there after the next looks, then it goes', () => {
    const p = open('shadow');
    p.s.page.activeTab = 'schedule';
    p.s.page.setSteer(p.s.homey, 'off');
    const text = saidMode(p.s);
    expect(text).toBe(nl('settings.steer.saved'));
    pass(p, 15_000);
    expect(p.s.asked).toContain('GET /ems/shadow');
    expect(saidMode(p.s)).toBe(text);
    pass(p, 60_000);
    expect(saidMode(p.s)).toBe('');
  });

  it('of the rest: at the bottom, eight seconds or longer, and through every look', () => {
    const p = open('shadow');
    p.s.page.activeTab = 'schedule';
    const text = PLAY.emsShave!(p);
    pass(p, 7900);
    expect(p.s.asked).toContain('GET /ems/shadow');
    expect(line(p.s)).toBe(text);
    expect(p.s.byId('ux3BarBack').hidden).toBe(false);
    // Another tap: one confirmation at a time, and "Terug" is about that one.
    tick(p.s, 'emsSunHold');
    expect(line(p.s)).toContain(nl('settings.sunhold.label'));
    takeBack(p.s);
    expect(p.s.settings.emsSunHold).toBeUndefined();
    expect(p.s.settings.emsShave).toBe(true);
    pass(p, 15_000);
    expect(line(p.s)).toBe('');
  });

  it('bij Instellen, Accu: also while the sheet is read again', () => {
    const p = open('shadow');
    const text = PLAY.planSettings!(p);
    p.s.page.loadPlanSettings(p.s.homey);
    expect(line(p.s)).toBe(text);
    pass(p, 7900);
    expect(line(p.s)).toBe(text);
    pass(p, 15_000);
    expect(p.s.byId('ux3Bar').hidden).toBe(true);
  });

  it('a sentence about the mode goes when the mode changes, and after a minute', () => {
    const texts = (s: SettingsPage): string =>
      line(s) + (s.page.awayNote?.text ?? '');
    const play = (state: string): Played => {
      const p = open(state);
      p.s.page.activeTab = 'schedule';
      p.s.page.load(p.s.homey);
      PLAY['POST /away']!(p);
      return p;
    };
    const p = play('shadow');
    expect(texts(p.s)).toContain('Schaduw');
    // The next look finds the same mode: it stays.
    p.s.page.load(p.s.homey);
    expect(texts(p.s)).toContain('Schaduw');
    // Live, switched on on this page or elsewhere: gone.
    p.s.api['GET /ems/shadow'] = () => ({ mode: 'live', status: null });
    p.s.page.load(p.s.homey);
    expect(texts(p.s)).toBe('');
    // 0.7.0: also what stood at the bottom of the page.
    const q = play('off');
    expect(PLAY.emsSchedule!(q)).toContain('Uit');
    q.s.page.setSteer(q.s.homey, 'shadow');
    expect(texts(q.s)).toBe('');
    const r = play('start');
    pass(r, 60_000);
    expect(texts(r.s)).toBe('');
    // What holds in Live is no such sentence: it stays, as before.
    const live = play('steers');
    pass(live, 60_000);
    expect(texts(live.s)).toContain(nl('settings.away.done_on'));
  });

  it('"Alles terug naar standaard" says it as well', () => {
    const p = open('off');
    p.s.settings.planSettings = { ownW: 40 };
    p.s.api['GET /plan/settings'] = PLAN_ANSWER(p.s);
    p.s.page.showTab(p.s.homey, 'settings');
    p.s.page.resetPlanSettingsNow(p.s.homey);
    expect(line(p.s)).toBe(
      nl('settings.plan_settings.reset_short') + ' ' + says('off')
    );
  });

  it('a mode that was not saved: why, at the same place, and it stays', () => {
    const p = open('shadow');
    p.s.page.activeTab = 'schedule';
    (p.s.homey as { set: unknown }).set = (
      _k: string,
      _v: unknown,
      done: (e: string) => void
    ) => done('stuk');
    p.s.page.setSteer(p.s.homey, 'off');
    expect(saidMode(p.s)).toBe(nl('settings.data.error') + ': stuk');
    expect(p.s.byId('said-emsMode').classList.contains('bad')).toBe(true);
    pass(p, 60_000);
    expect(saidMode(p.s)).toContain('stuk');
  });
});

describe('the flow cards say it in their hint', () => {
  it.each([
    'ems_set_strategy',
    'shave_limit',
    'shave_on',
    'sun_hold_on',
    'away_on',
    'away_on_for',
  ])('%s: in Live, and what Schaduw does', id => {
    const card = JSON.parse(
      readFileSync(
        path.join(root, '.homeycompose/flow/actions', id + '.json'),
        'utf8'
      )
    ) as { hint: { nl: string; en: string } };
    expect(card.hint.nl).toMatch(/in Live; in Schaduw/i);
    expect(card.hint.en).toMatch(/in Live; in Shadow/i);
    const app = JSON.parse(
      readFileSync(path.join(root, 'app.json'), 'utf8')
    ) as {
      flow: { actions: Array<{ id: string; hint?: { nl: string } }> };
    };
    expect(app.flow.actions.find(a => a.id === id)?.hint).toEqual(card.hint);
  });
});
