import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { quickDo, quickView, type QuickFacts } from '../../lib/ems/quick';
import type { PlanResult } from '../../lib/ems/planner';
import { pageScript } from '../widgets/page-runner';
import {
  nl,
  openSettings,
  said,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, round 2 (three reviewers, 25-12-2026): after "Stop de app" the button
 * "Live weer aanzetten" switched nothing on: it went to tab Sturing, where Live
 * and "Ja, Live aan" were still to be pressed. Now the question of Live comes
 * at the button itself: the very same one, from one function. Also hours later,
 * and in the line at the bottom after Uit or Schaduw on tab Sturing.
 */

const plain = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');
const Q = (k: string): string => plain(nl(`settings.quick.${k}`));
const N = (k: string): string => plain(nl(`settings.notice.${k}`));
// No other steering is on (0.7.0): the question does not name its switch.
const CONFIRM = plain(nl('settings.tell.live_alone'));
const CONFIRM_OTHER = plain(nl('settings.steer.confirm_live'));
const YES = nl('settings.ask.yes_live');
const NO = nl('settings.ask.cancel');
// Wednesday 23-12-2026 15:00 local.
const NOW = Date.parse('2026-12-23T14:00:00Z');

const PLAN = {
  safe: false,
  reason: null,
  start: NOW,
  n: 8,
  rows: Array.from({ length: 8 }, (_, i) => ({
    t: NOW + i * 900_000,
    a: 'SELF',
    x: 0,
    soc: 40,
    p: 0.3,
    rw: 0,
    dw: 0,
  })),
  blocks: [],
  plan: null,
  ref: null,
  inp: { soc: 40, socAgeS: 5, houseNow: 400 },
} as unknown as PlanResult;

interface World {
  s: SettingsPage;
  /** What the app knows; may be changed on the way. */
  facts: Partial<QuickFacts>;
  live: Record<string, unknown>;
  support: { v: object | null };
  settle: () => Promise<void>;
}

/** The page on the app's own quick.ts, with the settings of before. */
function world(
  settings: Record<string, unknown> = {},
  { tab }: { tab?: number } = {}
): World {
  const s = openSettings({
    nowMs: NOW,
    nested: true,
    askOpen: true,
    ...(tab === undefined ? {} : { tab }),
  });
  Object.assign(s.settings, { emsMode: 'live', ...settings });
  const facts: Partial<QuickFacts> = {};
  const live: Record<string, unknown> = {
    interlock: { ok: true, reasons: [] },
  };
  const support = { v: null as object | null };
  const now = { ms: NOW };
  const deps = {
    settings: {
      get: (k: string) => s.settings[k],
      set: (k: string, v: unknown) => void (s.settings[k] = v),
      unset: (k: string) => void delete s.settings[k],
    },
    host: {
      quickFacts: (): QuickFacts => ({
        plan: PLAN,
        planAt: NOW,
        lastError: null,
        errorCode: null,
        prices: null,
        capKwh: 7.2,
        minSocPct: 10,
        maxSocPct: 100,
        etaC: 0.91,
        chargeW: 2400,
        room: null,
        lock: { ok: true, reasons: [] },
        active: s.settings.emsMode === 'live',
        due: false,
        away: false,
        heldW: null,
        groupMayAct: false,
        groupShared: false,
        ...facts,
      }),
      nowReading: async () => ({ at: now.ms, socPct: 40 }),
      kick: () => undefined,
    },
    zone: 'Europe/Amsterdam',
    lang: 'nl' as const,
    now: () => (now.ms += 10),
  };
  s.api['GET /ems/shadow'] = () => ({
    mode: s.settings.emsMode,
    quick: quickView(deps),
    support: support.v,
    status: {
      lastRunAt: NOW,
      lastOkAt: NOW,
      last: { a0: 'SELF', soc: 40, soc0: 40, res: 0, min: 10, blocks: '' },
      steer: {
        mode: s.settings.emsMode,
        selfMode: 'self',
        live: { active: s.settings.emsMode === 'live', ...live },
      },
    },
    report: null,
  });
  s.api['GET /ems/now'] = () => null;
  const { api } = s.homey as { api: (...a: unknown[]) => void };
  Object.assign(s.homey, {
    api: (m: string, uri: string, body: unknown, done: unknown) => {
      if (uri !== '/ems/quick') return api(m, uri, body, done);
      void quickDo(deps, body).then(r =>
        (done as (err: unknown, r?: unknown) => void)(
          null,
          JSON.parse(JSON.stringify(r))
        )
      );
    },
  });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
  };
  return { s, facts, live, support, settle };
}
const card = (w: World): FakeEl => w.s.byId('ovQuickCard');
const boxes = (w: World): FakeEl[] =>
  w.s.page.document.querySelectorAll('.ask-box') as FakeEl[];
const box = (w: World): FakeEl => {
  expect(boxes(w)).toHaveLength(1);
  return boxes(w)[0]!;
};
const pills = (w: World): FakeEl[] =>
  w.s.page.document.querySelectorAll('input[name="emsMode"]') as FakeEl[];
const filled = (w: World): string[] =>
  pills(w)
    .filter(i => i.checked)
    .map(i => i.value);
/** A tap on one of the three modes, as a browser does it. */
function tap(w: World, mode: string): void {
  pills(w).forEach(i => (i.checked = i.value === mode));
  pills(w)
    .find(i => i.value === mode)!
    .fire('change');
}
const open = async (w: World, tab: string): Promise<World> => {
  w.s.page.showTab(w.s.homey, tab);
  await w.settle();
  return w;
};
/** "Stop de app", with "yes". */
async function stop(w: World): Promise<World> {
  await open(w, 'overview');
  card(w).querySelector('[data-quick="stop"]')!.click();
  w.s.page.qk.ready = 'stop'; // the 0.4 s before "yes" may be pressed
  w.s.page.qkDraw(w.s.homey);
  w.s.byId('qkYes').click();
  await w.settle();
  expect(w.s.settings.emsMode).toBe('shadow');
  return w;
}
const again = (w: World): void => card(w).press(Q('st_live'));
/** The 0.4 s before "yes" may be pressed. */
const wait = (w: World): void => w.s.timeouts();
const RISK = {
  ask: true,
  status: 'untested',
  reason: 'model',
  title: 'Een S4800 is niet getest met deze app',
  known: 'Dit weten we.',
  unknown: 'Dit weten we niet.',
  advice: 'Kijk de eerste dagen mee.',
  tick: 'Ik accepteer het risico',
  subject: 'model:S4800',
  badge: 'niet getest',
};

describe('Vandaag, after “Stop de app”', () => {
  it('"Live weer aanzetten" asks there and then, and changes nothing by itself', async () => {
    const w = await stop(world());
    again(w);
    expect(w.s.page.activeTab).toBe('overview');
    expect(card(w).contains(box(w))).toBe(true);
    expect(plain(box(w).textContent)).toContain(CONFIRM);
    expect(box(w).buttons()).toEqual([YES, NO]);
    expect(w.s.settings.emsMode).toBe('shadow');
    box(w).press(NO);
    await w.settle();
    expect(boxes(w)).toHaveLength(0);
    expect(w.s.settings.emsMode).toBe('shadow');
    // And again, now with yes.
    again(w);
    wait(w);
    box(w).press(YES);
    await w.settle();
    expect(w.s.settings.emsMode).toBe('live');
    expect(boxes(w)).toHaveLength(0);
  });

  it('0.7.0: the switch of another steering is only named while it is on', async () => {
    const asks = async (interlock: object | undefined): Promise<string> => {
      const w = world();
      w.live.interlock = interlock;
      await stop(w);
      again(w);
      return plain(box(w).textContent);
    };
    expect(CONFIRM).not.toContain('andere sturing');
    expect(CONFIRM_OTHER).toContain('andere sturing');
    const lock = (...codes: string[]): object => ({
      ok: codes.length === 0,
      reasons: codes,
      codes,
    });
    expect(await asks(lock())).toContain(CONFIRM);
    expect(await asks(lock('no_battery'))).toContain(CONFIRM);
    for (const code of ['other_on', 'other_unread', 'other_unset'])
      expect(await asks(lock(code))).toContain(CONFIRM_OTHER);
    // Not looked at yet: named, to be on the safe side.
    expect(await asks(undefined)).toContain(CONFIRM_OTHER);
  });

  it('0.7.0: after “Ja, Live aan” it says that the app steers again', async () => {
    const w = await stop(world());
    again(w);
    wait(w);
    box(w).press(YES);
    await w.settle();
    w.s.timeouts();
    await open(w, 'overview');
    expect(plain(w.s.byId('qkSay').textContent)).toBe(
      plain(nl('settings.tell.live_done'))
    );
    // Not while it does not steer yet.
    w.facts.active = false;
    await open(w, 'overview');
    expect(plain(w.s.byId('qkSay').textContent)).toBe(N('live_on'));
  });

  it('it is the question of tab Sturing, word for word, with the same tick', async () => {
    for (const risk of [null, RISK]) {
      const a = world({ emsMode: 'shadow' });
      a.support.v = risk;
      await open(a, 'schedule');
      tap(a, 'live');
      const b = await stop(world());
      b.support.v = risk;
      await open(b, 'overview');
      again(b);
      expect(box(b).textContent).toBe(box(a).textContent);
      if (!risk) continue;
      // Without the tick "yes" does nothing, on neither of the two.
      for (const w of [a, b]) {
        wait(w);
        const yes = box(w).querySelector('.ask-yes')!;
        expect(yes.disabled).toBe(true);
        yes.click();
        expect(w.s.settings.emsMode).toBe('shadow');
        w.s.api['POST /battery/support'] = () => ({ ok: true });
        w.s.byId('askRisk').checked = true;
        w.s.byId('askRisk').fire('change');
        yes.click();
        expect(w.s.asked).toContain('POST /battery/support');
        expect(w.s.settings.emsMode).toBe('live');
      }
    }
  });

  it('the tick is not kept: Live stays off, and that is said there', async () => {
    const w = await stop(world());
    w.support.v = RISK;
    await open(w, 'overview');
    again(w);
    wait(w);
    w.s.api['POST /battery/support'] = () => ({ ok: false, error: 'changed' });
    w.s.byId('askRisk').checked = true;
    w.s.byId('askRisk').fire('change');
    box(w).press(YES);
    await w.settle();
    expect(w.s.settings.emsMode).toBe('shadow');
    expect(plain(card(w).textContent)).toContain(
      plain(nl('settings.plan_settings.risk_changed'))
    );
  });

  it('Homey does not save it: said there, and it is not Live', async () => {
    const w = await stop(world());
    again(w);
    wait(w);
    Object.assign(w.s.homey, {
      set: (_k: string, _v: unknown, done: (err: string) => void) =>
        done('Homey is busy'),
    });
    box(w).press(YES);
    await w.settle();
    expect(w.s.settings.emsMode).toBe('shadow');
    expect(plain(card(w).textContent)).toContain('Homey is busy');
  });

  it('Live is not possible now: the question says why, as tab Sturing does', async () => {
    const w = await stop(world());
    w.live.interlock = {
      ok: false,
      reasons: ['de andere sturing staat aan'],
      codes: ['other_on'],
    };
    await open(w, 'overview');
    again(w);
    const why = `${nl('settings.steer.lock_no')}: de andere sturing staat aan`;
    expect(plain(box(w).textContent)).toContain(why);
    // On tab Sturing it stands under the modes already: not once more.
    box(w).press(NO);
    await open(w, 'schedule');
    tap(w, 'live');
    expect(plain(box(w).textContent)).not.toContain(why);
    expect(plain(w.s.byId('steerStatus').textContent)).toContain(why);
  });

  it('a schedule of Sunpura AI is named in both', async () => {
    const w = await stop(world());
    const old = w.s.api['GET /ems/shadow']!;
    w.s.api['GET /ems/shadow'] = b => {
      const r = old(b) as { status: { steer: object } };
      Object.assign(r.status.steer, { schedule: { sunpura: true, n: 3 } });
      return r;
    };
    await open(w, 'overview');
    again(w);
    expect(plain(box(w).textContent)).toContain(
      plain(nl('settings.steer.confirm_live_ai'))
    );
  });

  it('the card is drawn anew while it asks: the question stays, with its tick', async () => {
    const w = await stop(world());
    w.support.v = RISK;
    await open(w, 'overview');
    again(w);
    const asked = box(w);
    const tick = w.s.byId('askRisk');
    tick.checked = true;
    w.s.page.document.activeElement = tick;
    tick.focused = false;
    w.s.page.load(w.s.homey); // the look of every minute
    await w.settle();
    expect(box(w)).toBe(asked);
    expect(card(w).contains(asked)).toBe(true);
    expect(w.s.byId('askRisk').checked).toBe(true);
    // The keyboard stays where it was.
    expect(tick.focused).toBe(true);
    // To another tab: gone, as every question, and Live is not on.
    await open(w, 'schedule');
    expect(w.s.page.document.querySelector('.ask-box')).toBeNull();
    expect(w.s.settings.emsMode).not.toBe('live');
  });

  it('after "yes" the card says that it begins, not that something is wrong', async () => {
    const w = await stop(world());
    w.facts.active = false; // until its first run
    again(w);
    wait(w);
    box(w).press(YES);
    await w.settle();
    const text = plain(card(w).textContent);
    expect(text).toContain(N('live_on'));
    expect(text).not.toContain(Q('off_live').replace(' {why}', ''));
    expect(text).not.toContain(Q('st_live'));
    // Nothing more to say once it steers.
    w.facts.active = true;
    await open(w, 'overview');
    expect(plain(card(w).textContent)).not.toContain(N('live_on'));
  });

  it('later that day, on another phone, after a restart: the button is still there', async () => {
    const first = await stop(world());
    const kept = { ...first.s.settings };
    const w = await open(world(kept), 'overview');
    expect(w.s.page.qk.stopAt).toBeNull();
    expect(card(w).buttons()).toContain(Q('st_live'));
    expect(plain(card(w).textContent)).toContain(N('stopped_shadow'));
    expect(plain(card(w).textContent)).not.toContain(Q('st_none_sub'));
    again(w);
    expect(plain(box(w).textContent)).toContain(CONFIRM);
    // Chosen Uit since: the same.
    const off = await open(world({ ...kept, emsMode: 'off' }), 'overview');
    expect(plain(card(off).textContent)).toContain(N('stopped_off'));
    expect(card(off).buttons()).toContain(Q('st_live'));
    // Live again: nothing of it is left on the card.
    const on = await open(world({ ...kept, emsMode: 'live' }), 'overview');
    expect(card(on).buttons()).not.toContain(Q('st_live'));
  });

  it('left Live another way since the app started: the way back is there too', async () => {
    const w = world({ emsMode: 'shadow' });
    w.live.last = { q: 1, a: 'SELF', m: 'D', sp: 0, why: 'Q', lv: 1 };
    await open(w, 'overview');
    expect(card(w).buttons()).toContain(Q('st_live'));
  });

  it('never Live before: as it was, with the way to tab Sturing', async () => {
    const w = await open(world({ emsMode: 'shadow' }), 'overview');
    expect(plain(card(w).textContent)).toContain(Q('st_none_sub'));
    expect(card(w).buttons()).not.toContain(Q('st_live'));
    expect(card(w).querySelector('[data-go="schedule"]')).not.toBeNull();
  });

  it('while the battery is still being handed back there is nothing to press', async () => {
    const w = world();
    w.facts.active = true;
    await stop(w);
    expect(plain(card(w).textContent)).toContain(Q('st_busy'));
    expect(card(w).buttons()).not.toContain(Q('st_live'));
  });
});

describe('what Stop does is said beforehand', () => {
  it('the app only watches after it: on the button, and once it is done', async () => {
    const w = await open(world(), 'overview');
    const button = card(w).querySelector('[data-quick="stop"]')!;
    expect(plain(button.textContent)).toContain('Schaduw');
    await stop(w);
    expect(plain(w.s.byId('qkSay').textContent)).toBe(Q('st_done'));
    expect(Q('st_done')).toContain('Schaduw');
  });
});

describe('tab Sturing: Uit or Schaduw while it was Live', () => {
  const bar = (w: World): FakeEl => w.s.byId('ux3BarBack');

  it.each(['off', 'shadow'])(
    '%s: works at once; at the bottom the way back',
    async mode => {
      const w = await open(world(), 'schedule');
      expect(filled(w)).toEqual(['live']);
      tap(w, mode);
      expect(w.s.settings.emsMode).toBe(mode);
      expect(boxes(w)).toHaveLength(0);
      expect(said(w.s)).toBe(N(`off_${mode}`));
      expect(bar(w).hidden).toBe(false);
      expect(bar(w).textContent).toBe(N('again'));
      // The button asks the question of Live; it does not switch by itself.
      bar(w).click();
      expect(w.s.settings.emsMode).toBe(mode);
      expect(plain(box(w).textContent)).toContain(CONFIRM);
      expect(w.s.byId('steerCard').contains(box(w))).toBe(true);
      wait(w);
      box(w).press(YES);
      expect(w.s.settings.emsMode).toBe('live');
      expect(filled(w)).toEqual(['live']);
    }
  );

  it('the next tap has its own "Terug" again, with its own word', async () => {
    const w = await open(world(), 'schedule');
    tap(w, 'shadow');
    w.s.byId('emsSunHold').checked = true;
    w.s.byId('emsSunHold').fire('change');
    expect(bar(w).textContent).toBe(nl('settings.change.back'));
    expect(w.s.settings.emsMode).toBe('shadow');
  });

  it('it was not Live: no such line', async () => {
    const w = await open(world({ emsMode: 'shadow' }), 'schedule');
    tap(w, 'off');
    expect(w.s.settings.emsMode).toBe('off');
    expect(said(w.s)).toBe('');
    tap(w, 'shadow');
    expect(said(w.s)).toBe('');
  });

  it('not saved: it says so, and offers nothing', async () => {
    const w = await open(world(), 'schedule');
    Object.assign(w.s.homey, {
      set: (_k: string, _v: unknown, done: (err: string) => void) =>
        done('Homey is busy'),
    });
    tap(w, 'off');
    expect(said(w.s)).toBe('');
    expect(w.s.settings.emsMode).toBe('live');
  });

  it('asked on another tab, and it fails: said there, not on a sheet out of sight', async () => {
    const seen = (w: World): string => {
      const line = w.s.byId('said-emsMode');
      return `${said(w.s)}|${line && w.s.page.activeTab === 'schedule' ? plain(line.textContent) : ''}`;
    };
    for (const how of ['not saved', 'no tick']) {
      const w = world();
      w.support.v = how === 'no tick' ? RISK : null;
      await open(w, 'schedule');
      tap(w, 'off');
      await open(w, 'overview');
      bar(w).click();
      wait(w);
      Object.assign(w.s.homey, {
        set: (_k: string, _v: unknown, done: (err: string) => void) =>
          done('Homey is busy'),
      });
      w.s.api['POST /battery/support'] = () => ({
        ok: false,
        error: 'changed',
      });
      if (how === 'no tick') {
        w.s.byId('askRisk').checked = true;
        w.s.byId('askRisk').fire('change');
      }
      box(w).press(YES);
      await w.settle();
      expect(w.s.settings.emsMode).toBe('off');
      expect(seen(w)).toContain(
        how === 'not saved'
          ? 'Homey is busy'
          : plain(nl('settings.plan_settings.risk_changed'))
      );
    }
  });

  it('the line above the choices says that Live asks first', () => {
    const line = plain(nl('settings.steer.direct'));
    expect(line).toMatch(/Uit en Schaduw/);
    expect(line).toMatch(/Live vraagt/);
  });

  it('the line at the top is not empty while Live is being switched on', async () => {
    const w = await open(world({ emsMode: 'shadow' }), 'schedule');
    tap(w, 'live');
    wait(w);
    box(w).press(YES);
    expect(w.s.byId('shMode').hidden).toBe(false);
    expect(plain(w.s.byId('shMode').textContent)).toBe(N('mode_soon'));
  });
});

describe('the app has not answered yet: nobody knows whether the battery asks for the tick', () => {
  // An app that starts with Live on does not ask for the tick any more
  // (LiveGate), so the page may not switch it on blind.
  const silent = (w: World): World => {
    const { api } = w.s.homey as { api: (...a: unknown[]) => void };
    Object.assign(w.s.homey, {
      api: (m: string, uri: string, body: unknown, done: unknown) =>
        uri === '/ems/shadow'
          ? (done as (err: string) => void)('timeout')
          : api(m, uri, body, done),
    });
    return w;
  };

  it('Live is not asked, let alone switched on; why stands at the switch', async () => {
    const w = await open(silent(world({ emsMode: 'shadow' })), 'schedule');
    // The switch shows the stored mode, so that Uit can always be chosen.
    expect(filled(w)).toEqual(['shadow']);
    tap(w, 'live');
    expect(boxes(w)).toHaveLength(0);
    expect(w.s.settings.emsMode).toBe('shadow');
    expect(filled(w)).toEqual(['shadow']);
    expect(plain(w.s.byId('said-emsMode').textContent)).toBe(N('live_blind'));
    tap(w, 'off');
    expect(w.s.settings.emsMode).toBe('off');
  });

  it('once it answers the question comes, with the tick', async () => {
    const w = world({ emsMode: 'shadow' });
    w.support.v = RISK;
    const { api } = w.s.homey as { api: unknown };
    await open(silent(w), 'schedule');
    tap(w, 'live');
    expect(w.s.byId('said-emsMode').hidden).toBe(false);
    Object.assign(w.s.homey, { api });
    await open(w, 'schedule');
    tap(w, 'live');
    expect(w.s.byId('said-emsMode').hidden).toBe(true);
    expect(box(w).querySelector('.ask-yes')!.disabled).toBe(true);
    expect(w.s.byId('askRisk')).toBeTruthy();
  });
});

describe('there is one way to Live on the page', () => {
  const script = pageScript(
    readFileSync(path.join(__dirname, '../../settings/index.html'), 'utf8')
  );
  /** The body of a function of the page. */
  const body = (name: string): string => {
    const from = script.indexOf(`function ${name}(`);
    expect(from).toBeGreaterThan(0);
    return script.slice(from, script.indexOf('\n      }\n', from));
  };

  it('the mode is saved in one function, and that one gets "live" from one', () => {
    const save = /(saveKey|chgSend|\.set)\(\s*(Homey,\s*)?'emsMode'/g;
    expect(script.match(save)).toHaveLength(1);
    expect(body('setSteer').match(save)).toHaveLength(1);
    const live = /setSteer\([^)]*'live'/g;
    expect(script.match(live)!.length).toBe(
      body('steerLive').match(live)!.length
    );
    expect(body('steerLive')).toContain('askInPage(');
    // And the question itself stands in one place.
    expect(script.match(/'settings\.steer\.confirm_live'/g)).toHaveLength(1);
    expect(script.match(/'yes_live'/g)).toHaveLength(1);
  });

  it('no button of tab Vandaag or Sturing leads to it without "Ja, Live aan"', async () => {
    for (const tab of ['overview', 'schedule']) {
      const w = await stop(world());
      await open(w, tab);
      const seen = new Set<string>();
      // Each press may draw the others anew, so they are looked up again.
      const next = (): FakeEl | undefined =>
        (w.s.page.document.querySelectorAll('button') as FakeEl[]).find(
          b =>
            !b.classList.contains('ask-yes') &&
            !b.closest('.tabs') &&
            !b.disabled &&
            !seen.has(b.id + b.textContent)
        );
      for (let b = next(); b; b = next()) {
        const what = b.id + b.textContent;
        seen.add(what);
        b.click();
        await w.settle();
        expect(w.s.settings.emsMode, what).not.toBe('live');
        // "Naar het weekrapport" leads to another sheet and draws a report
        // there: this stand-in for a page would walk through all of it at
        // every next look for a button.
        for (const id of ['repOut', 'repKinds', 'repTicks'])
          w.s.byId(id).textContent = '';
        if (w.s.page.activeTab !== tab) await open(w, tab);
      }
      expect(seen.size).toBeGreaterThan(30);
      if (tab === 'overview') expect(seen).toContain(Q('st_live'));
    }
    // Some 45 s by itself, twice that beside the other tests.
  }, 300_000);
});
