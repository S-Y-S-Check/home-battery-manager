import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { quickDo, quickView, type QuickFacts } from '../../lib/ems/quick';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import type { PlanResult } from '../../lib/ems/planner';
import { reserveAlone } from '../../lib/ems/reserve';
import {
  choose,
  giveUp,
  nl,
  openSettings,
  said,
  takeBack,
  today,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.6.9: the card "Direct regelen" on tab Overzicht, and its parts on tab
 * Sturing (the block of tonight, the reserve). The answers come from the
 * app's own lib/ems/quick.ts, on a plan service that stands still.
 */

const plain = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');
const T = (k: string, map: Record<string, string | number> = {}): string =>
  Object.entries(map).reduce(
    (s, [a, b]) => s.replaceAll(`{${a}}`, String(b)),
    nl(`settings.quick.${k}`)
  );
const Q = 900_000;
// Wednesday 23-12-2026 15:00 local.
const NOW = Date.parse('2026-12-23T14:00:00Z');

function plan(charges = false): PlanResult {
  const rows = Array.from({ length: 130 }, (_, i) => {
    const t = NOW + i * Q;
    const h = new Date(t + 3_600_000).getUTCHours();
    const g = charges && (h === 3 || h === 4);
    return {
      t,
      a: (g ? 'G2400' : 'SELF') as never,
      x: g ? 2400 : 0,
      soc: g ? 82 : 40,
      p: h < 7 ? 0.2 : 0.35,
      rw: 0,
      dw: 0,
    };
  });
  return {
    safe: false,
    reason: null,
    start: NOW,
    n: rows.length,
    rows,
    blocks: [],
    plan: null,
    ref: null,
    inp: { soc: 40, socAgeS: 5, houseNow: 400 },
  };
}

interface World {
  s: SettingsPage;
  facts: Partial<QuickFacts>;
  now: { ms: number };
  /** What the page sent, without its looks ('state'). */
  sent: unknown[];
  /** Answers held back until this is called; set `hold` first. */
  hold: { on: boolean; go: () => void };
  /** The next questions fail like this. */
  fail: { with: string | null };
  settle: () => Promise<void>;
}

function world(
  settings: Record<string, unknown> = {},
  facts: Partial<QuickFacts> = {},
  tab?: number,
  status: Record<string, unknown> = {}
): World {
  const s = openSettings({
    nowMs: NOW,
    ...(tab === undefined ? {} : { tab }),
  });
  Object.assign(s.settings, { emsMode: 'live', ...settings });
  const now = { ms: NOW };
  const deps = {
    settings: {
      get: (k: string) => s.settings[k],
      set: (k: string, v: unknown) => void (s.settings[k] = v),
      unset: (k: string) => void delete s.settings[k],
    },
    host: {
      quickFacts: (): QuickFacts => ({
        plan: plan(),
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
    status: {
      lastRunAt: NOW,
      last: { a0: 'SELF', soc: 40, soc0: 40, res: 30, min: 10, blocks: '' },
      steer: {
        mode: s.settings.emsMode,
        selfMode: 'self',
        live: { active: true, interlock: { ok: true, reasons: [] } },
      },
      ...status,
    },
    report: null,
  });
  s.api['GET /ems/now'] = () => null;
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
    device: { minSocPct: 10, maxSocPct: 100 },
    solarAdvice: null,
    cold: null,
  });
  const sent: unknown[] = [];
  const hold = { on: false, go: () => undefined };
  const fail = { with: null as string | null };
  const { api } = s.homey as { api: (...a: unknown[]) => void };
  Object.assign(s.homey, {
    api: (m: string, uri: string, body: unknown, done: unknown) => {
      if (uri !== '/ems/quick') return api(m, uri, body, done);
      const back = done as (err: unknown, r?: unknown) => void;
      if ((body as { do: string }).do !== 'state') sent.push(body);
      if (fail.with !== null) return back(fail.with);
      void quickDo(deps, body).then(r => {
        const go = () => back(null, JSON.parse(JSON.stringify(r)));
        if (hold.on) hold.go = go as () => undefined;
        else go();
      });
    },
  });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
  };
  return { s, facts, now, sent, hold, fail, settle };
}
const card = (w: World): FakeEl => w.s.byId('ovQuickCard');
const words = (w: World): string => plain(card(w).textContent);
/** The words on tab Vandaag that are in sight: not those of closed folds. */
function inSight(w: World): string {
  const read = (x: FakeEl): string =>
    x.children
      .map(c =>
        typeof c === 'string'
          ? c
          : c.hidden
            ? ''
            : c.tag === 'details' && !c.open
              ? (c.querySelector('summary')?.textContent ?? '')
              : read(c)
      )
      .join(' ');
  return plain(read(today(w.s)));
}
const tile = (w: World, what: string): FakeEl =>
  card(w).querySelector(`[data-quick="${what}"]`)!;
/** Open a panel, and wait until "yes" may be pressed. */
async function open(w: World, what: string): Promise<string> {
  tile(w, what).click();
  await w.settle();
  const text = plain(w.s.byId('qkPanel').textContent);
  expect(w.s.page.qk.ready).not.toBe(what);
  w.s.page.qk.ready = what; // the 0.4 s before "yes" may be pressed
  w.s.page.qkDraw(w.s.homey);
  return text;
}
/** Another level of the reserve, and "yes" may be pressed. */
function level(w: World, pct: number): void {
  w.s.byId(`qkPick${pct}`).click();
  w.s.page.qk.ready = 'reserve';
  w.s.page.qkDraw(w.s.homey);
}
async function yes(w: World): Promise<void> {
  w.s.byId('qkYes').click();
  await w.settle();
}
const start = (...a: Parameters<typeof world>): World => {
  const w = world(...a);
  w.s.page.showTab(w.s.homey, 'overview');
  return w;
};

describe('Overzicht: the card “Direct regelen”', () => {
  it('stands after the day so far, with three buttons and a line under each', () => {
    const w = start();
    // 0.7.0 (the owner, 25-12): at the very end, after what it brings.
    const all = today(w.s).all();
    const at = (id: string) => all.findIndex(x => x.id === id);
    expect(at('ovNowCard')).toBeGreaterThanOrEqual(0);
    expect(at('ovQuickCard')).toBeGreaterThan(at('ovNowCard'));
    expect(at('ovQuickCard')).toBeGreaterThan(at('planMore'));
    expect(w.s.byId('quickBox').contains(card(w))).toBe(true);
    expect(card(w).buttons().map(plain)).toEqual([
      T('ch_btn') + T('ch_sub'),
      T('rs_btn') + T('rs_sub', { pct: 30 }),
      T('st_btn') + T('st_sub'),
    ]);
    // Homey's own button style stays off, as for every button of ours.
    for (const b of card(w).querySelectorAll('button')) {
      expect(b.className).toMatch(/\bbtn\b.*\bhy-nostyle\b/);
    }
  });

  it('is not there before the first plan, nor from an app that knows no such card', () => {
    for (const [facts, drop] of [
      [{ plan: null }, false],
      [{}, true],
    ] as const) {
      const w = world({ emsMode: 'shadow' }, facts);
      if (drop) {
        const old = w.s.api['GET /ems/shadow']!;
        w.s.api['GET /ems/shadow'] = b => ({
          ...(old(b) as object),
          quick: null,
        });
      }
      w.s.page.showTab(w.s.homey, 'overview');
      expect(() => card(w)).toThrow();
    }
  });

  it('modeOf: the stored mode, or null when the app does not say', () => {
    const { modeOf } = start().s.page as { modeOf: (r: unknown) => unknown };
    expect(modeOf({ mode: 'live' })).toBe('live');
    expect(modeOf({ mode: 'off' })).toBe('off');
    for (const r of [null, undefined, {}, { mode: 'x' }, { status: {} }]) {
      expect(modeOf(r)).toBeNull();
    }
  });
});

describe('Laad vannacht', () => {
  it('a tap only tells; "Ja" does it; then the times and the way back', async () => {
    const w = start();
    const text = await open(w, 'charge');
    expect(text).toMatch(
      /^De accu laadt van \d\d:\d\d tot 07:00 met hooguit 2\.400 W, van ongeveer 40 % naar ongeveer 100 %\./
    );
    expect(text).toMatch(/Dat kost ongeveer € \d,\d\d \(voor \d,\d kWh\)\./);
    expect(text).toContain(T('ch_first'));
    expect(w.sent).toEqual([{ do: 'charge_preview' }]);
    expect(w.s.settings.emsTonight).toBeUndefined();
    await yes(w);
    const set = w.s.settings.emsTonight as {
      id: string;
      block: { date: string; from: string; to: string };
      endSoc: number;
    };
    // With the hours that stood in the panel.
    const { date, from, to } = set.block;
    expect(w.sent.slice(1)).toEqual([{ do: 'charge', date, from, to }]);
    expect(plain(w.s.byId('qkSay').textContent)).toBe(T('ch_done'));
    expect(words(w)).toContain(
      `Vannacht laden staat klaar: ${set.block.from}–${set.block.to}, tot ± ${set.endSoc} %`
    );
    card(w).press(T('ch_undo'));
    await w.settle();
    expect(w.sent.at(-1)).toEqual({ do: 'charge_undo', id: set.id });
    expect(w.s.settings.emsTonight).toBeUndefined();
    expect(words(w)).toContain(T('ch_undone'));
  });

  it('Annuleren changes nothing', async () => {
    const w = start();
    await open(w, 'charge');
    w.s.byId('qkNo').click();
    expect(() => w.s.byId('qkPanel')).toThrow();
    expect(w.sent).toEqual([{ do: 'charge_preview' }]);
    expect(w.s.settings.emsTonight).toBeUndefined();
  });

  it('"Ja" waits a moment, and a second tap does nothing more', async () => {
    const w = start();
    tile(w, 'charge').click();
    await w.settle();
    expect(w.s.byId('qkYes').disabled).toBe(true);
    w.s.byId('qkYes').click();
    expect(w.sent).toHaveLength(1);
    w.s.timeouts(); // 0.4 s later
    const b = w.s.byId('qkYes');
    expect(b.disabled).toBe(false);
    b.click();
    b.click();
    await w.settle();
    expect(
      w.sent.filter(x => (x as { do: string }).do === 'charge')
    ).toHaveLength(1);
  });

  it('the plan charges already: that comes first', async () => {
    const w = start({}, { plan: plan(true) });
    const text = await open(w, 'charge');
    expect(
      text.startsWith(T('ch_plan', { from: '03:00', to: '05:00', pct: 82 }))
    ).toBe(true);
  });

  it('0.7.0: says that the plan does not charge itself, and how much dearer', async () => {
    const rows = plan().rows.map(({ t, p }) => ({ t, p, a: 'SELF', soc: 40 }));
    const ask = async (status: object, facts = {}): Promise<string> =>
      open(start({}, facts, undefined, { lastOkAt: NOW, ...status }), 'charge');
    const no = {
      until: '2026-12-24',
      low: 0.3,
      loss: 0.36,
      min: null,
      high: 0.35,
    };
    // 40 to 100 % of 7,2 kWh takes 4,9 kWh; ÷ 1,2 comes out again.
    const text = await ask({ plan: { rows }, noCharge: no });
    const [, eur, kwh] = /ongeveer € (\d,\d\d) \(voor (\d,\d) kWh\)/.exec(
      text
    )!;
    const num = (x: string): number => Number(x.replace(',', '.'));
    expect(text).toMatch(/loont tot en met do 24.12 niet/);
    // It costs less than it brings here, so no amount is named.
    expect(num(eur!)).toBeLessThan((num(kwh!) / 1.2) * 0.35);
    expect(text).not.toContain('meer dan het oplevert');
    // Power is no dearer after the night: what it costs at least.
    const cheap = rows.map(x => ({ ...x, p: 0.2 }));
    const dear = await ask({ plan: { rows: cheap }, noCharge: no });
    const more = num(eur!) - (num(kwh!) / 1.2) * 0.2;
    expect(num(/algauw € (\d,\d\d) meer/.exec(dear)![1]!)).toBeCloseTo(more, 1);
    // A guessed price is no ground for an amount.
    const guess = cheap.map(x => ({ ...x, g: 1 }));
    expect(await ask({ plan: { rows: guess }, noCharge: no })).not.toContain(
      'meer dan het oplevert'
    );
    // The plan has no proof that it does not pay: only what it does.
    const TELL = plain(nl('settings.tell.plan_not'));
    expect(await ask({ plan: { rows } })).toContain(TELL);
    // It charges itself, does not reach that far, or there is none: nothing.
    for (const x of [
      await ask({ plan: { rows }, noCharge: no }, { plan: plan(true) }),
      await ask({ plan: { rows: rows.slice(0, 40) }, noCharge: no }),
      await ask({ noCharge: no }),
      await ask({ plan: { rows }, noCharge: no, lastError: 'x' }),
    ]) {
      expect(x).not.toContain('loont tot en met');
      expect(x).not.toContain(TELL);
    }
  });

  it('names the block it goes before, and the group', async () => {
    const w = start(
      {
        emsSchedule: {
          base: 'ems',
          blocks: [
            {
              days: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'],
              from: '00:00',
              to: '07:00',
              action: { kind: 'strategy', strategy: 'hold' },
            },
          ],
        },
      },
      { groupShared: true }
    );
    const text = await open(w, 'charge');
    expect(text).toContain(
      'vóór blok 1 (00:00–07:00, bewaren) van je weekschema'
    );
    expect(text).toContain(T('ch_group'));
  });

  it('in Schaduw and Uit it says that it would do nothing, asks nothing and points to Sturing', async () => {
    for (const mode of ['shadow', 'off']) {
      const w = start({ emsMode: mode });
      expect(words(w)).toContain(T(`off_${mode}`));
      tile(w, 'charge').click();
      await w.settle();
      expect(plain(w.s.byId('qkPanel').textContent)).toContain(T('ch_off'));
      expect(() => w.s.byId('qkYes')).toThrow();
      expect(w.sent).toEqual([]);
      const go = w.s.byId('qkPanel').querySelector('[data-go="schedule"]')!;
      go.click();
      expect(w.s.page.activeTab).toBe('schedule');
    }
  });

  it('set, but the app stopped steering: it says so, with why', () => {
    const emsTonight = {
      id: 'n1',
      atMs: NOW - 3_600_000,
      w: 2400,
      endSoc: 99,
      block: {
        days: [],
        date: '2026-12-24',
        from: '04:45',
        to: '07:00',
        action: { kind: 'charge', w: 2400 },
      },
    };
    const off = words(start({ emsMode: 'shadow', emsTonight }));
    expect(off).toContain(T('ch_not'));
    expect(off).toContain(
      'Zet je Live op tijd aan, dan laadt hij alsnog: 04:45–07:00'
    );
    expect(off).not.toContain('staat klaar');
    const gone = words(start({ emsTonight }, { away: true }));
    expect(gone).toContain(T('ch_not'));
    expect(gone).toContain('De accu is nu niet verbonden.');
    const fine = words(start({ emsTonight }));
    expect(fine).toContain(
      'Vannacht laden staat klaar: 04:45–07:00, tot ± 99 %'
    );
    // Before 07:00 its end is an estimate: it goes on until it is full.
    const early = {
      ...emsTonight,
      block: { ...emsTonight.block, from: '02:00', to: '05:30' },
    };
    expect(words(start({ emsTonight: early }))).toContain(
      'Vannacht laden staat klaar: 02:00 tot hij vol is (± 05:30), uiterlijk 07:00'
    );
  });
});

describe('Reserve voor stroomuitval', () => {
  it('0.7.0: what it is now is dark blue, with "nu"; "Ja" only after another one', async () => {
    const more = (k: string, map: Record<string, string | number>): string =>
      Object.entries(map).reduce(
        (s, [a, b]) => s.replaceAll(`{${a}}`, String(b)),
        nl(`settings.today_more.${k}`)
      );
    const w = start({ planSettings: { reservePct: 30, capKwh: 7.2 } });
    const panel = (): FakeEl => w.s.byId('qkPanel');
    const picks = (): FakeEl[] => panel().querySelectorAll('.qk-pick');
    const told = (cls: string): string[] =>
      picks()
        .filter(b => b.classList.contains(cls))
        .map(b => plain(b.textContent));
    const first = await open(w, 'reserve');
    expect(told('on')).toEqual(['nu 30 %2,2 kWh']);
    expect(told('sel')).toEqual([]);
    expect(first).toContain(plain(more('rs_pick', { pct: 30 })));
    // Nothing to say yes to yet; "Sluiten", not "Annuleren".
    expect(panel().buttons().map(plain).at(-1)).toBe(T('close'));
    expect(() => w.s.byId('qkYes')).toThrow();
    // What can really be taken out of it, and what nobody knows.
    expect(first).toContain(
      '30 % is 2,2 kWh, waarvan 1,4 kWh bruikbaar tot de ondergrens van 10 %.'
    );
    expect(first).toContain(plain(more('rs_outlet_min', {})));
    w.s.page.qk.ready = null; // as when it was just opened
    w.s.byId('qkPick50').click();
    expect(told('on')).toEqual(['nu 30 %2,2 kWh']); // it still is what it is
    expect(told('sel')).toEqual(['50 %3,6 kWh']);
    expect(plain(panel().textContent)).toContain(
      '50 % is 3,6 kWh, waarvan 2,9 kWh bruikbaar tot de ondergrens van 10 %.'
    );
    // As at every question "Ja" waits a moment.
    expect(plain(w.s.byId('qkYes').textContent)).toBe(T('rs_yes', { pct: 50 }));
    expect(w.s.byId('qkYes').disabled).toBe(true);
    // The one of now again: nothing to change.
    w.s.byId('qkPick30').click();
    expect(told('sel')).toEqual([]);
    expect(() => w.s.byId('qkYes')).toThrow();
    expect(w.sent).toEqual([]);
    level(w, 80);
    await yes(w);
    expect(w.sent).toEqual([{ do: 'reserve', pct: 80 }]);
  });

  it('0.7.0: 30 % kept is four taps at most, counted from the top of Vandaag', async () => {
    const w = start({ planSettings: { reservePct: 0, capKwh: 7.2 } });
    let taps = 0;
    const tap = (b: FakeEl): void => {
      taps++;
      b.click();
    };
    tap(
      w.s
        .byId('tdJumps')
        .querySelectorAll('button')
        .find(b => b.textContent === T('title'))!
    );
    tap(w.s.byId('qkBtn-reserve'));
    tap(w.s.byId('qkPick30'));
    w.s.timeouts();
    tap(w.s.byId('qkYes'));
    await w.settle();
    expect(taps).toBe(4);
    expect(w.sent).toEqual([{ do: 'reserve', pct: 30 }]);
  });

  it('0.7.0: a level at or under the lower limit gives nothing: said', async () => {
    const w = start({ planSettings: { reservePct: 10, capKwh: 7.2 } });
    const text = await open(w, 'reserve');
    expect(text).toContain(T('rs_low', { min: 10 }));
    expect(text).not.toContain('bruikbaar tot');
  });

  it('four choices with kWh, the first above what counts now; and back', async () => {
    const w = start({ planSettings: { reservePct: 0, capKwh: 7.2 } });
    expect(plain(tile(w, 'reserve').textContent)).toContain(T('rs_sub_zero'));
    const text = await open(w, 'reserve');
    for (const k of ['rs_what', 'rs_fill', 'rs_outlet']) {
      expect(text).toContain(T(k));
    }
    const picks = () => w.s.byId('qkPanel').querySelectorAll('.qk-pick');
    expect(picks().map(b => plain(b.textContent))).toEqual([
      'nu 0 %0,0 kWh',
      '30 %2,2 kWh',
      '50 %3,6 kWh',
      '80 %5,8 kWh',
      '100 %7,2 kWh',
    ]);
    // 0.7.0: none is chosen yet (30 % was, before anybody had tapped it).
    const on = (): Array<string | null> =>
      picks()
        .filter(b => b.getAttribute('aria-pressed') === 'true')
        .map(b => b.getAttribute('data-pct'));
    expect(on()).toEqual([]);
    level(w, 50);
    expect(on()).toEqual(['50']);
    expect(plain(w.s.byId('qkYes').textContent)).toBe(T('rs_yes', { pct: 50 }));
    expect(w.sent).toEqual([]);
    await yes(w);
    expect(w.sent).toEqual([{ do: 'reserve', pct: 50 }]);
    expect(w.s.settings.planSettings).toEqual({ reservePct: 50, capKwh: 7.2 });
    expect(words(w)).toContain(T('rs_set', { pct: 50, was: 0 }));
    card(w).press(T('rs_undo', { was: 0 }).replace(' %', '\u00a0%'));
    await w.settle();
    expect(w.s.settings.planSettings).toEqual({ reservePct: 0, capKwh: 7.2 });
  });

  it('says it when the strategy leaves the reserve out', async () => {
    const w = start({ emsSchedule: { base: 'self', blocks: [] } });
    const text = await open(w, 'reserve');
    expect(text).toContain(
      T('rs_ign', { name: nl('settings.schedule.st_self') })
    );
    expect(text).not.toContain(T('rs_what'));
    expect(text).not.toContain(T('rs_fill'));
    expect(
      w.s.byId('qkPanel').querySelector('[data-go="schedule"]')
    ).not.toBeNull();
    const h = start({ emsSchedule: { base: 'no_grid_charge', blocks: [] } });
    const holds = await open(h, 'reserve');
    expect(holds).toContain(
      T('rs_holds', { name: nl('settings.schedule.st_no_grid_charge') })
    );
    expect(holds).not.toContain(T('rs_fill'));
  });

  it('may be saved in Schaduw, with the honest line', async () => {
    const w = start({ emsMode: 'shadow' });
    // The words every other setting has: the plan does count with it.
    expect(await open(w, 'reserve')).toContain(nl('settings.saved.shadow'));
    level(w, 50);
    await yes(w);
    expect(w.s.settings.planSettings).toEqual({ reservePct: 50 });
    expect(words(w)).toContain(T('rs_off_shadow'));
    const off = start({ emsMode: 'off', planSettings: { reservePct: 40 } });
    expect(await open(off, 'reserve')).toContain(nl('settings.saved.off'));
    // With a strategy that leaves it out it does not count there either.
    const s = start({
      emsMode: 'shadow',
      emsSchedule: { base: 'self', blocks: [] },
    });
    expect(words(s)).toContain(T('rs_sub_not', { pct: 30 }));
    expect(await open(s, 'reserve')).not.toContain('telt mee in het plan');
  });

  it('less in the battery than the reserve: said, with when the plan has it', async () => {
    const w = start({ planSettings: { reservePct: 60 } });
    expect(plain(tile(w, 'reserve').textContent)).toContain(
      T('rs_sub_short', { pct: 60, soc: 40 })
    );
    expect(words(w)).not.toContain(T('rs_sub', { pct: 60 }));
    expect(await open(w, 'reserve')).toContain(T('rs_have', { soc: 40 }));
    level(w, 80);
    await yes(w);
    expect(words(w)).toContain(T('rs_short_new', { soc: 40 }));
    // A new plan: 82 % at 03:15 tomorrow.
    const charges = plan(true);
    Object.assign(w.facts, { plan: charges, planAt: w.now.ms + 1000 });
    w.s.page.load(w.s.homey);
    expect(words(w)).toContain(
      T('rs_short_at', { soc: 40, pct: 80, at: 'morgen 03:15' })
    );
    Object.assign(w.facts, { plan: plan() });
    w.s.page.load(w.s.homey);
    expect(words(w)).toContain(T('rs_short', { soc: 40, pct: 80 }));
  });

  it('back only to the number on the button', async () => {
    const w = start({ planSettings: { reservePct: 20 } });
    await open(w, 'reserve');
    level(w, 30);
    await yes(w);
    // On another page: 40 for good, then 60 for a while.
    w.s.settings.emsReserve = { prev: 40, set: 60, atMs: 1 };
    w.s.settings.planSettings = { reservePct: 60 };
    card(w).press(T('rs_undo', { was: 20 }).replace(' %', '\u00a0%'));
    await w.settle();
    expect(w.sent.at(-1)).toEqual({ do: 'reserve_undo', was: 20 });
    expect(w.s.settings.planSettings).toEqual({ reservePct: 60 });
    expect(words(w)).toContain('intussen veranderd');
    expect(words(w)).toContain(T('rs_undo', { was: 40 }));
  });
});

describe('while the app has no plan', () => {
  const LOST = {
    lastError: 'prijzen: GET /api/manager/energy: HTTP 500',
    errorCode: 'no_prices',
  } as const;
  const lost = (settings = {}, facts = {}, tab?: number): World =>
    start(settings, { ...LOST, ...facts }, tab, {
      ...LOST,
      lastOkAt: NOW - 3_600_000,
      last: {
        a0: 'SELF',
        soc: 40,
        soc0: 40,
        res: 30,
        min: 10,
        blocks: '23-12 14:00-23:45 SELF 40%',
      },
    });

  it('the card claims nothing: no reserve in hand, and why in plain words', async () => {
    const w = lost({ planSettings: { reservePct: 50 } });
    const text = words(w);
    expect(text).toContain('Er zijn nu geen stroomprijzen.');
    expect(text).toContain('Tot dan regelt de accu het zelf.');
    expect(text).toContain(T('rs_sub_not', { pct: 50 }));
    expect(text).not.toContain('achter de hand.');
    expect(text).not.toMatch(/api|HTTP/);
    expect(await open(w, 'reserve')).toContain(T('rs_not_now'));
    level(w, 80);
    await yes(w);
    expect(words(w)).toContain(T('rs_set', { pct: 80, was: 50 }));
    expect(words(w)).toContain(T('rs_not_now'));
  });

  it('“Laad vannacht” says it before the yes', async () => {
    const w = lost();
    const text = await open(w, 'charge');
    expect(text).toMatch(/^Let op: Er zijn nu geen stroomprijzen\./);
    expect(text).toContain('dan laadt de accu alsnog');
    expect(text).not.toMatch(/api|HTTP/);
    await yes(w);
    expect(w.s.settings.emsTonight).toBeDefined();
    // Kept, but not "staat klaar" next to "zo laadt de accu vannacht niet".
    expect(words(w)).toContain(T('ch_kept'));
    expect(words(w)).not.toContain(T('ch_done'));
    Object.assign(w.facts, { lastError: null, errorCode: null });
    w.s.page.load(w.s.homey);
    expect(words(w)).not.toContain(T('ch_kept'));
    expect(await open(start(), 'charge')).not.toContain('Let op');
  });

  it('0.6.9: says why on top and where the question is, not in every card', () => {
    const w = lost();
    const real = w.s.api['GET /ems/shadow']!;
    w.s.api['GET /ems/shadow'] = b => ({
      ...(real(b) as object),
      faults: [{ code: 'prices', bad: false, sinceMs: NOW - 1, text: null }],
    });
    w.s.page.load(w.s.homey);
    // 0.7.0: at the question; a second time only behind "Waarom doet hij
    // dit?".
    expect(inSight(w).split('Er zijn nu geen stroomprijzen')).toHaveLength(2);
    expect(words(w)).not.toContain('stroomprijzen');
    expect(words(w)).toContain(T('off_live', { why: '' }).trim());
    // Tab Plan: no "plan now", and nothing of "horizon 1 < 8".
    expect(plain(w.s.byId('ovStartCard').textContent)).toContain(
      nl('settings.firststeps.att_prices')
    );
  });

  it('0.6.9: right after a start one sentence on what the battery does, everywhere', () => {
    for (const [heldW, words] of [
      [null, 'Tot dan regelt de accu het zelf.'],
      [2400, 'Tot dan volgt de accu nog zijn laatste opdracht.'],
    ] as const) {
      const w = start({}, { plan: null, active: false, heldW }, undefined, {
        lastRunAt: null,
        last: null,
        steer: null,
      });
      expect(plain(card(w).textContent)).toContain(words);
      expect(plain(w.s.byId('planMode').textContent)).toContain(words);
      const why = w.s.page.ovModeLine(w.s.homey, null, {
        mode: 'live',
        status: { lastRunAt: null, last: null },
        quick: w.s.page.lastShadow.quick,
      }) as FakeEl;
      expect(plain(why.textContent)).toContain(words);
    }
  });

  it('the rest of the page does not tell the old plan either', () => {
    const w = lost();
    expect(w.s.byId('shMode').textContent).toBe(
      nl('settings.overview.steer_live_no_plan')
    );
    const now = w.s.byId('ovNowCard');
    expect(now.querySelector('.act')).toBeNull();
    expect(plain(now.textContent)).toContain(nl('settings.overview.now_self'));
    // The plan that is still shown is called what it is.
    const at = new Date(NOW - 3_600_000);
    const hm = [at.getHours(), at.getMinutes()]
      .map(n => String(n).padStart(2, '0'))
      .join(':');
    expect(plain(w.s.byId('shadow').textContent)).toMatch(
      new RegExp(`Dit is het laatste plan, van [^.]*${hm}\\. Het wordt nu niet`)
    );
    // Why is not said in the first lines too.
    const lines = now.children.filter(x => (x as FakeEl).tag !== 'details');
    expect(lines.map(x => plain((x as FakeEl).textContent)).join())
      .not //
      .toContain('stroomprijzen');
    w.s.page.showTab(w.s.homey, 'schedule');
    const line = w.s.byId('steerNow');
    expect(line.classList.contains('ok')).toBe(false);
    expect(plain(line.textContent)).toMatch(
      /^Live · geen plan, stuurt nu niet\. Er zijn nu geen stroomprijzen\./
    );
    // With a plan it is as it was.
    const ok = start();
    expect(ok.s.byId('ovNowCard').querySelector('.act')).not.toBeNull();
    ok.s.page.showTab(ok.s.homey, 'schedule');
    expect(ok.s.byId('steerNow').textContent).toContain(
      nl('settings.steer.now_live')
    );
  });

  it('right after a start in Live: the card is there, to stop and to undo with', async () => {
    const emsTonight = {
      id: 'n1',
      atMs: NOW - 3_600_000,
      w: 2400,
      endSoc: 99,
      begun: 1,
      block: {
        days: [],
        date: '2026-12-23',
        from: '14:45',
        to: '17:00',
        action: { kind: 'charge', w: 2400 },
      },
    };
    const w = start(
      { emsTonight },
      { ...LOST, plan: null, active: false, heldW: 2400 },
      undefined,
      {
        ...LOST,
        last: null,
        steer: {
          mode: 'live',
          selfMode: 'self',
          live: { active: false, interlock: { ok: false, reasons: [] } },
        },
      }
    );
    // No steps of a first use for someone who has it running for weeks.
    w.s.api['GET /ems/shadow'] = (old => b => ({
      ...(old(b) as object),
      start: null,
    }))(w.s.api['GET /ems/shadow']!);
    w.s.page.load(w.s.homey);
    expect(plain(today(w.s).textContent)).not.toContain(
      'zet je dynamische contract aan'
    );
    const text = words(w);
    expect(text).toContain('Tot dan volgt de accu nog zijn laatste opdracht.');
    // It charges on by its last order: not "zo laadt de accu vannacht niet".
    expect(text).toContain(T('ch_still'));
    expect(text).toContain(T('ch_still_why', { why: '' }).trim());
    expect(text).not.toContain(T('ch_not'));
    w.s.page.showTab(w.s.homey, 'schedule');
    expect(plain(w.s.byId('schTonight').textContent)).toContain(T('ch_still'));
    expect(w.s.byId('steerNow').textContent).not.toContain(
      nl('settings.steer.now_live')
    );
    w.s.page.showTab(w.s.homey, 'overview');
    // Handed back since: begun, and not going on now.
    Object.assign(w.facts, { heldW: null });
    w.s.page.load(w.s.homey);
    expect(words(w)).toContain(T('ch_broken'));
    expect(words(w)).toContain(
      'Komt er op tijd weer een plan, dan laadt hij verder:'
    );
    expect(words(w)).toContain('Tot dan regelt de accu het zelf.');
    await open(w, 'stop');
    await yes(w);
    expect(w.s.settings.emsMode).toBe('shadow');
    expect(w.s.settings.emsTonight).toBeUndefined();
  });

  it('a battery that is away is not said a third time at the top of the card', () => {
    const away = (facts: object): string =>
      words(start({}, { away: true, ...facts }));
    expect(away({})).not.toContain('Live staat aan, maar de app stuurt');
    expect(
      away({ away: false, lock: { ok: false, reasons: ['x'] } })
    ).toContain('Live staat aan, maar de app stuurt');
  });
});

describe('a press is seen and heard', () => {
  const seen: string[] = [];
  const proto = Object.getPrototypeOf(
    openSettings().byId('overview')
  ) as Record<string, unknown>;
  beforeEach(() => {
    seen.length = 0;
    proto.scrollIntoView = function (this: FakeEl): void {
      seen.push(this.id);
    };
  });
  afterEach(() => delete proto.scrollIntoView);
  // 0.7.0: what stands on the card, in order: the three, and under the one
  // that was pressed what it asks or says.
  const spots = (w: World): string[] =>
    card(w)
      .querySelector('.qk-three')!
      .children.filter((x): x is FakeEl => typeof x !== 'string')
      .map(x => x.getAttribute('data-spot') ?? x.id)
      .filter(x => x !== 'qkAsk');
  const under = (what: string, id: string): string[] =>
    ['charge', 'reserve', 'stop'].flatMap(x => (x === what ? [x, id] : [x]));

  it('the panel comes into sight, has a name, and the keyboard is on Cancel', async () => {
    for (const [what, name] of [
      ['charge', 'ch_btn'],
      ['reserve', 'rs_btn'],
      ['stop', 'st_btn'],
    ] as const) {
      const w = start();
      seen.length = 0;
      tile(w, what).click();
      await w.settle();
      // 0.7.0: the panel, and last of all the card it is of.
      expect(seen.at(-2)).toBe('qkPanel');
      expect(seen.at(-1)).toBe(`qkBtn-${what}`);
      expect(spots(w)).toEqual(under(what, 'qkPanel'));
      expect(w.s.byId('qkNo').focused).toBe(true);
      expect(w.s.byId('qkPanel').getAttribute('aria-label')).toBe(T(name));
      if (what === 'reserve') {
        // 0.7.0: "Ja" comes with another level, and in sight.
        level(w, 50);
        expect(seen.at(-1)).toBe('qkYes');
      }
      w.s.page.qk.ready = what;
      w.s.page.qkDraw(w.s.homey);
      await yes(w);
      // How it ended: in the line a screen reader reads.
      expect(seen.at(-2)).toBe('qkSay');
      expect(spots(w)).toEqual(under(what, 'qkSay'));
      expect(w.s.byId('qkSay').focused).toBe(true);
      expect(w.s.byId('qkSay').textContent).not.toBe('');
    }
  });
});

describe('0.7.0: what is set stands at the top of Vandaag, with the way back', () => {
  const NIGHT = {
    id: 'n1',
    atMs: NOW - 3_600_000,
    w: 2400,
    endSoc: 99,
    block: {
      days: [],
      date: '2026-12-24',
      from: '04:45',
      to: '07:00',
      action: { kind: 'charge', w: 2400 },
    },
  };
  const line = (w: World): FakeEl => w.s.byId('tdSet');
  const says = (w: World): string => plain(line(w).textContent);

  it('nothing set: nothing there', () => {
    expect(() => line(start())).toThrow();
  });

  it('“Laad vannacht”: right under what the battery does; Terug is the same question', async () => {
    const w = start({ emsTonight: NIGHT });
    const box = w.s.byId('overview').children as FakeEl[];
    expect(box.indexOf(line(w))).toBe(box.indexOf(w.s.byId('ovNowCard')) + 1);
    expect(says(w)).toBe(
      `Vannacht laden staat klaar: 04:45–07:00, tot ± 99 %${T('ch_undo')}`
    );
    const gone: string[] = [];
    Object.assign(w.s.byId('ovQuickCard'), {
      scrollIntoView: () => gone.push('card'),
    });
    w.hold.on = true;
    line(w).querySelector('button')!.click();
    // Heard at once, there; and no second press.
    expect(says(w)).toContain(T('busy'));
    expect(line(w).querySelector('button')!.disabled).toBe(true);
    await w.settle();
    w.hold.go();
    await w.settle();
    // Exactly what the button of the card sends.
    expect(w.sent).toEqual([{ do: 'charge_undo', id: 'n1' }]);
    expect(w.s.settings.emsTonight).toBeUndefined();
    expect(says(w)).toBe(T('ch_undone'));
    expect(line(w).focused).toBe(true);
    // The page stays where it is, not at the card four screens down.
    expect(gone).toEqual([]);
    expect(w.s.byId('qkSay').focused).toBe(false);
  });

  it('it would not charge now: that is what it says', () => {
    const w = start({ emsTonight: NIGHT, emsMode: 'shadow' });
    expect(says(w)).toBe(T('ch_not') + T('ch_undo'));
    expect(line(w).querySelector('.td-set-1')!.className).toContain('qk-not');
  });

  it('another reserve for a while: back to the number on the button', async () => {
    const w = start({
      planSettings: { reservePct: 50 },
      emsReserve: { prev: 20, set: 50, atMs: NOW - 1000 },
    });
    expect(says(w)).toBe(
      T('rs_set', { pct: 50, was: 20 }) + T('rs_undo', { was: 20 })
    );
    line(w).querySelector('button')!.click();
    await w.settle();
    expect(w.sent).toEqual([{ do: 'reserve_undo', was: 20 }]);
    expect(w.s.settings.planSettings).toEqual({ reservePct: 20 });
    expect(says(w)).toBe(T('rs_done', { pct: 20 }));
    // Pressed in the card after that: it answers there, and no longer here.
    await open(w, 'reserve');
    expect(() => line(w)).toThrow();
  });

  it('both: two lines; it could not be done: said there, and it still stands', async () => {
    const w = start({
      emsTonight: NIGHT,
      planSettings: { reservePct: 50 },
      emsReserve: { prev: 20, set: 50, atMs: NOW - 1000 },
    });
    expect(line(w).querySelectorAll('.td-set-1')).toHaveLength(2);
    w.fail.with = 'no connection';
    line(w).querySelector('button')!.click();
    await w.settle();
    expect(says(w)).toContain(T('no_answer', { error: 'no connection' }));
    expect(says(w)).toContain(T('rs_undo', { was: 20 }));
    expect(w.s.settings.emsTonight).toBeDefined();
  });
});

describe('between the panel and the yes', () => {
  it('other hours now: asked again, not set', async () => {
    const w = start();
    await open(w, 'charge');
    Object.assign(w.facts, { chargeW: 1200 }); // it needs longer now
    await yes(w);
    expect(w.s.settings.emsTonight).toBeUndefined();
    const text = plain(w.s.byId('qkPanel').textContent);
    expect(text).toMatch(/^De tijden zijn intussen veranderd\./);
    expect(text).toContain('met hooguit 1.200 W');
    expect(w.s.byId('qkYes').disabled).toBe(true); // it waits again
    w.s.timeouts();
    await yes(w);
    expect(w.s.settings.emsTonight).toMatchObject({ w: 1200 });
  });

  it('a price below zero brings money in', async () => {
    const p = plan();
    p.rows.forEach(r => (r.p = -0.05));
    const text = await open(start({}, { plan: p }), 'charge');
    expect(text).toMatch(/Dat levert ongeveer € 0,\d\d op/);
    expect(text).not.toContain('€ -');
  });

  it('"Toch niet laden" while the plan itself charges: until when', async () => {
    const w = start({}, { plan: plan(true) });
    await open(w, 'charge');
    await yes(w);
    card(w).press(T('ch_undo'));
    await w.settle();
    expect(words(w)).toContain(T('ch_undone'));
    // The new plan is there, and it charges at this moment.
    const now = plan();
    now.rows.slice(0, 5).forEach(r => (r.a = 'G2400' as never));
    Object.assign(w.facts, { plan: now, planAt: w.now.ms + 1000 });
    w.s.page.load(w.s.homey);
    expect(words(w)).toContain(T('ch_undone_plan', { to: '16:15' }));
  });
});

describe('Stop de app', () => {
  it('says what the battery really does then', async () => {
    expect(await open(start(), 'stop')).toContain(T('st_what'));
    const ai = await open(start({ emsSelfMode: 'device' }), 'stop');
    expect(ai).toContain(T('st_what_ai'));
    expect(ai).not.toContain(T('st_what'));
    // Out of reach: no promise of a minute.
    const away = await open(start({}, { away: true }), 'stop');
    expect(away).toContain(T('st_what_away'));
    expect(away).not.toContain('minuut');
    // 0.7.2: just added, and the app told it nothing yet: nor does "Stop".
    const fresh = { active: false, unknown: true };
    const untold = await open(start({}, fresh), 'stop');
    expect(untold).toContain(T('st_what_untold'));
    expect(untold).not.toContain(T('st_what'));
    // Its first order got no answer: that one is ended.
    const due = await open(start({}, { ...fresh, due: true }), 'stop');
    expect(due).toContain(T('st_what'));
  });

  const stopped = async (facts: Partial<QuickFacts>): Promise<World> => {
    const w = start({}, facts);
    await open(w, 'stop');
    Object.assign(w.facts, { active: true }); // until the run hands back
    await yes(w);
    return w;
  };

  it('honest progress: handing back, then stopped, then the way to Live', async () => {
    const w = await stopped({});
    expect(w.sent).toEqual([{ do: 'stop' }]);
    expect(w.s.settings.emsMode).toBe('shadow');
    expect(words(w)).toContain(T('st_busy'));
    expect(words(w)).not.toContain(T('st_done'));
    // Not "er valt niets te stoppen" while it is at it.
    expect(words(w)).toContain(T('st_none_busy'));
    expect(words(w)).not.toContain(T('st_none_sub'));
    w.s.timeouts(); // it looks again
    await w.settle();
    expect(words(w)).toContain(T('st_busy'));
    Object.assign(w.facts, { active: false });
    w.s.timeouts();
    await w.settle();
    expect(words(w)).toContain(T('st_done'));
    expect(words(w)).not.toContain(T('st_busy'));
    expect(card(w).buttons()).toContain(T('st_live'));
    expect(words(w)).toContain(T('st_none'));
  });

  it('with the battery away it does not say that it is done', async () => {
    const w = await stopped({});
    Object.assign(w.facts, { active: false, due: true, away: true });
    w.s.timeouts();
    await w.settle();
    expect(words(w)).toContain(T('st_away'));
    expect(words(w)).not.toContain(T('st_done'));
  });

  it('opened while the battery still has to go back: says so, and what comes of it', async () => {
    const w = start({ emsMode: 'shadow' }, { due: true });
    expect(words(w)).toContain(T('st_busy'));
    w.s.page.qk.stopAt -= 130_000; // two minutes later
    w.s.page.qkDraw(w.s.homey);
    expect(words(w)).toContain(T('st_slow'));
    Object.assign(w.facts, { due: false });
    w.s.timeouts();
    await w.settle();
    expect(words(w)).toContain(T('st_done'));
  });

  it('tells what goes with it: tonight, and the group', async () => {
    const w = start({}, { groupMayAct: true });
    await open(w, 'charge');
    await yes(w);
    const text = await open(w, 'stop');
    expect(text).toContain(T('st_tonight'));
    expect(text).toContain(plain(nl('settings.steer.now_group')));
    await yes(w);
    expect(w.s.settings.emsTonight).toBeUndefined();
  });

  it('can be pressed while another question takes long', async () => {
    const w = start();
    w.hold.on = true;
    tile(w, 'charge').click();
    await w.settle();
    expect(tile(w, 'reserve').disabled).toBe(true);
    expect(tile(w, 'stop').disabled).toBe(false);
    const { go } = w.hold;
    tile(w, 'stop').click();
    go(); // the late answer of the other question
    await w.settle();
    expect(plain(w.s.byId('qkPanel').textContent)).toContain(T('st_what'));
  });

  it('a late "yes" that did set the block is told, whatever was pressed since', async () => {
    const w = start();
    await open(w, 'charge');
    w.hold.on = true;
    w.s.byId('qkYes').click();
    await w.settle();
    const { go } = w.hold;
    w.hold.on = false;
    tile(w, 'stop').click();
    w.s.byId('qkNo').click();
    expect(words(w)).toContain(T('ch_sub'));
    go();
    await w.settle();
    expect(words(w)).toContain('Vannacht laden staat klaar');
    // Nothing of it is said about the stop, which was not pressed.
    expect(w.s.settings.emsMode).toBe('live');
  });

  it('the late answer of one press does not end the next one', async () => {
    const w = start();
    await open(w, 'charge');
    w.hold.on = true;
    w.s.byId('qkYes').click();
    await w.settle();
    const first = w.hold.go;
    await open(w, 'stop');
    await yes(w);
    const second = w.hold.go;
    expect(second).not.toBe(first);
    first();
    await w.settle();
    // Still waiting for the stop, and nothing is said about it yet.
    expect(words(w)).toContain(T('busy'));
    expect(words(w)).not.toContain(T('ch_done'));
    second();
    await w.settle();
    expect(words(w)).not.toContain(T('busy'));
    expect(w.s.settings.emsMode).toBe('shadow');
    expect(words(w)).toContain(T('st_none_busy').slice(0, 7));
  });

  it('the late answer of before a stop does not bring the block back', async () => {
    const w = start();
    await open(w, 'charge');
    w.hold.on = true;
    w.s.byId('qkYes').click();
    await w.settle();
    const { go } = w.hold;
    w.hold.on = false;
    await open(w, 'stop');
    await yes(w);
    go();
    await w.settle();
    expect(words(w)).not.toContain('Vannacht laden staat klaar');
    expect(words(w)).toContain(T('st_none').slice(0, 7));
  });
});

describe('when it takes long, or fails', () => {
  it('busy at once, then longer than usual, then no answer; nothing is claimed', async () => {
    const w = start();
    await open(w, 'reserve');
    level(w, 50);
    w.hold.on = true;
    w.s.byId('qkYes').click();
    expect(words(w)).toContain(T('busy'));
    await w.settle();
    w.s.page.qk.long = true;
    w.s.page.qkDraw(w.s.homey);
    expect(words(w)).toContain(T('busy_long'));
    w.s.timeouts(); // 45 s without an answer
    expect(words(w)).toContain(T('no_answer', { error: T('too_long') }));
    expect(words(w)).not.toContain(T('rs_done', { pct: 50 }));
    // The next look tells how it is: no doubt any more.
    w.s.page.load(w.s.homey);
    expect(words(w)).not.toContain(T('no_answer', { error: T('too_long') }));
  });

  it('a look that fails leaves no doubt: nothing was set', async () => {
    const w = start();
    w.fail.with = 'HTTP 503';
    tile(w, 'charge').click();
    await w.settle();
    expect(words(w)).toContain(T('no_look', { error: 'HTTP 503' }));
    expect(words(w)).not.toContain('niet zeker');
  });

  it('an error is said in words', async () => {
    const w = start();
    await open(w, 'stop');
    w.fail.with = 'Not Found';
    await yes(w);
    expect(words(w)).toContain(T('no_answer', { error: 'Not Found' }));
    expect(words(w)).not.toContain(T('st_done'));
    expect(w.s.settings.emsMode).toBe('live');
  });

  it('an answer of before the press does not put the old state back', async () => {
    const w = start();
    const old = w.s.api['GET /ems/shadow']!(null);
    await open(w, 'reserve');
    level(w, 50);
    await yes(w);
    const now = w.s.api['GET /ems/shadow']!;
    w.s.api['GET /ems/shadow'] = () => old;
    w.s.page.load(w.s.homey);
    expect(words(w)).toContain(T('rs_set', { pct: 50, was: 30 }));
    w.s.api['GET /ems/shadow'] = now;
  });

  it('the page is drawn anew every minute: the open panel stays', async () => {
    const w = start();
    await open(w, 'reserve');
    w.s.byId('qkPanel').querySelectorAll('.qk-pick').at(-1)!.click();
    w.s.page.load(w.s.homey);
    expect(plain(w.s.byId('qkYes').textContent)).toBe(
      T('rs_yes', { pct: 100 })
    );
  });
});

describe('tab Sturing', () => {
  const steer = (...a: Parameters<typeof world>): World => {
    const w = world(...a);
    w.s.page.showTab(w.s.homey, 'schedule');
    return w;
  };
  const tonight = {
    id: 'n1',
    atMs: NOW - 3_600_000,
    w: 2400,
    endSoc: 99,
    block: {
      days: [],
      date: '2026-12-24',
      from: '04:45',
      to: '07:00',
      action: { kind: 'charge', w: 2400 },
    },
  };

  it('the block of tonight stands above the week and in its picture; saving the week keeps it apart', async () => {
    const block = {
      days: ['ma'],
      from: '17:00',
      to: '20:00',
      action: { kind: 'charge', w: 1000 },
    };
    const w = steer({
      emsTonight: tonight,
      emsSchedule: { base: 'ems', blocks: [block] },
    });
    const row = w.s.byId('schTonight');
    expect(plain(row.textContent)).toContain(
      'Laad vannacht (jouw knop): 04:45–07:00, tot ± 99 %'
    );
    expect(row.querySelectorAll('input')).toHaveLength(0);
    const runs = w.s
      .byId('schWeek')
      .all()
      .filter(x => x.attrs.class === 'sch-week-run');
    expect(runs.map(r => r.attrs['data-block'])).toEqual(['1', 'tonight']);
    choose(w.s.byId('schBase'), 'self');
    expect(w.s.settings.emsSchedule).toEqual({ base: 'self', blocks: [block] });
    expect(w.s.settings.emsTonight).toEqual(tonight);
    row.press(T('ch_undo'));
    await w.settle();
    expect(w.s.settings.emsTonight).toBeUndefined();
    expect(plain(w.s.byId('schTonight').textContent)).toBe(T('ch_undone'));
    expect(
      w.s
        .byId('schWeek')
        .all()
        .filter(x => x.attrs['data-block'] === 'tonight')
    ).toEqual([]);
  });

  it('the reserve has its own card there, and changes only itself', async () => {
    const w = steer({ planSettings: { chargeW: 2000, reservePct: 10 } });
    const field = w.s.byId('rsvPct');
    expect(field.value).toBe('10');
    expect(plain(w.s.byId('rsvKwh').textContent)).toMatch(/^= 0,7 kWh, maar/);
    field.value = '45';
    field.fire('input');
    // Drawn anew meanwhile: what is typed stays, and nothing is kept yet.
    w.s.page.load(w.s.homey);
    expect(w.s.byId('rsvPct').value).toBe('45');
    expect(w.s.settings.planSettings).toEqual({
      chargeW: 2000,
      reservePct: 10,
    });
    // 0.7.0: kept when the field is left; not by the route of "Vandaag".
    field.fire('change');
    expect(w.sent).toEqual([]);
    expect(w.s.settings.planSettings).toEqual({
      chargeW: 2000,
      reservePct: 45,
    });
    expect(said(w.s)).toBe(
      'Reserve voor stroomuitval: 45 % (was 10 %). De app maakt zo een nieuw plan.'
    );
    // As it is from now on: no "back" on Overzicht.
    w.s.page.showTab(w.s.homey, 'overview');
    expect(words(w)).toContain(T('rs_sub_short', { pct: 45, soc: 40 }));
    // Another one chosen there: the card here does not go on about 45 %.
    await open(w, 'reserve');
    level(w, 50);
    await yes(w);
    w.s.page.showTab(w.s.homey, 'schedule');
    expect(w.s.byId('rsvPct').value).toBe('50');
  });

  it('0.7.0: "Terug" puts the reserve of before back, as if it was never changed', () => {
    const w = steer({ planSettings: { chargeW: 2000, reservePct: 10 } });
    typeIn(w.s.byId('rsvPct'), '45');
    takeBack(w.s);
    expect(w.s.settings.planSettings).toEqual({
      chargeW: 2000,
      reservePct: 10,
    });
    expect(w.s.settings.emsReserve).toBeUndefined();
    expect(w.s.byId('rsvPct').value).toBe('10');
    expect(said(w.s)).toBe('Teruggezet. Reserve voor stroomuitval: 10 %.');
  });

  it('0.7.0: Homey does not answer: the reserve of before is on the screen', () => {
    const w = steer({ planSettings: { reservePct: 30 } });
    delete w.s.api['POST /page/change'];
    typeIn(w.s.byId('rsvPct'), '60');
    giveUp(w.s);
    expect(w.s.byId('rsvPct').value).toBe('30');
    expect(said(w.s)).toContain(nl('settings.change.why_no_answer'));
    expect(w.s.settings.planSettings).toEqual({ reservePct: 30 });
  });

  it('0.7.0: a second number before Homey answered the first', () => {
    const w = steer({ planSettings: { reservePct: 20 } });
    const homey = w.s.homey as {
      api: (
        m: string,
        u: string,
        b: unknown,
        d: (...a: unknown[]) => void
      ) => void;
    };
    const real = homey.api;
    const late: Array<() => void> = [];
    homey.api = (m, u, b, done) => {
      if (u !== '/page/change') return real(m, u, b, done);
      real(m, u, b, (...a) => void late.push(() => done(...a)));
    };
    typeIn(w.s.byId('rsvPct'), '30');
    typeIn(w.s.byId('rsvPct'), '20'); // back to what it was: a choice too
    while (late.length) late.shift()!();
    expect(w.s.settings.planSettings).toEqual({ reservePct: 20 });
    expect(w.s.byId('rsvPct').value).toBe('20');
  });

  it('0.7.0: changed on Vandaag of another phone: what is typed here counts', () => {
    const w = steer({ planSettings: { reservePct: 45 } });
    w.s.settings.planSettings = { reservePct: 15 }; // this page still shows 45
    typeIn(w.s.byId('rsvPct'), '45');
    expect(w.s.settings.planSettings).toEqual({ reservePct: 45 });
    expect(said(w.s)).toContain('45 % (was 15 %)');
    // And once more the same: nothing new, no plan promised.
    typeIn(w.s.byId('rsvPct'), '45');
    expect(said(w.s)).toBe('Reserve voor stroomuitval: 45 %. Dat stond al zo.');
  });

  // Until 0.6.11 it had a button, and leaving the tab asked about it.
  it('leaving the tab while it is typed in keeps it, or says it does not', () => {
    const w = steer({ planSettings: { reservePct: 30 } });
    const asked: string[] = [];
    Object.assign(w.s.homey, {
      confirm: (q: string, _i: string, done: (...a: unknown[]) => void) => {
        asked.push(q);
        done(null, false);
      },
    });
    const type = (v: string): void => {
      w.s.byId('rsvPct').value = v;
      w.s.byId('rsvPct').fire('input');
    };
    /** To another tab, and back again: the field, and what was said. */
    const away = (): string[] => {
      w.s.page.showTab(w.s.homey, 'overview');
      expect(w.s.page.activeTab).toBe('overview');
      const text = said(w.s);
      w.s.page.showTab(w.s.homey, 'schedule');
      return [String(w.s.byId('rsvPct').value), text];
    };
    type('80');
    expect(away()).toEqual([
      '80',
      'Reserve voor stroomuitval: 80 % (was 30 %). De app maakt zo een nieuw plan.',
    ]);
    expect(w.s.settings.planSettings).toEqual({ reservePct: 80 });
    // No number: not kept, that is said, and the field shows what holds.
    type('');
    const [shown, text] = away();
    expect(shown).toBe('80');
    expect(text).toContain('Niet opgeslagen: Reserve voor stroomuitval.');
    expect(w.s.settings.planSettings).toEqual({ reservePct: 80 });
    // Typed back to what is saved: nothing to keep.
    w.s.asked = [];
    type('45');
    type('80');
    away();
    expect(w.s.asked).not.toContain('POST /page/change');
    expect(asked).toEqual([]);
  });

  it('also when the window goes, or the phone shows another app', () => {
    const w = steer({ planSettings: { reservePct: 30 } });
    const type = (v: string): void => {
      w.s.byId('rsvPct').value = v;
      w.s.byId('rsvPct').fire('input');
    };
    type('55');
    w.s.window('pagehide');
    expect(w.s.settings.planSettings).toEqual({ reservePct: 55 });
    type('60');
    const doc = w.s.page.document as { hidden?: boolean };
    w.s.window('visibilitychange'); // in sight: not yet
    expect(w.s.settings.planSettings).toEqual({ reservePct: 55 });
    doc.hidden = true;
    w.s.window('visibilitychange');
    expect(w.s.settings.planSettings).toEqual({ reservePct: 60 });
    // Half a number stays there for who comes back.
    type('');
    w.s.window('visibilitychange');
    expect(w.s.byId('rsvPct').value).toBe('');
    expect(w.s.settings.planSettings).toEqual({ reservePct: 60 });
  });

  it('0.6.9: no question for a reserve that is being saved', () => {
    const w = steer({ planSettings: { reservePct: 30 } });
    const asked: string[] = [];
    Object.assign(w.s.homey, {
      confirm: (q: string, _i: string, done: (...a: unknown[]) => void) => {
        asked.push(q);
        done(null, false);
      },
    });
    const change = w.s.api['POST /page/change']!;
    delete w.s.api['POST /page/change'];
    typeIn(w.s.byId('rsvPct'), '60');
    w.s.page.showTab(w.s.homey, 'overview');
    expect(asked).toEqual([]);
    expect(w.s.page.activeTab).toBe('overview');
    w.s.api['POST /page/change'] = change;
    w.s.timeouts(); // asked again
    expect(w.s.settings.planSettings).toEqual({ reservePct: 60 });
    w.s.page.showTab(w.s.homey, 'schedule');
    expect(w.s.byId('rsvPct').value).toBe('60');
  });

  it('in Schaduw it is said once that the battery notices nothing', () => {
    const w = steer({ emsMode: 'off' });
    typeIn(w.s.byId('rsvPct'), '45');
    const all = plain(w.s.byId('rsvCard').textContent) + said(w.s);
    expect(all.split('merkt').length - 1).toBe(1);
    // On Uit there is no plan to make.
    expect(said(w.s)).toBe(
      'Reserve voor stroomuitval: 45 % (was 30 %). Opgeslagen.'
    );
  });

  it('the kWh go on with a plan that came after the first look', () => {
    const w = steer({}, { plan: null });
    const field = w.s.byId('rsvPct');
    const kwh = (): string => plain(w.s.byId('rsvKwh').textContent);
    expect(kwh()).toBe('');
    Object.assign(w.facts, { plan: plan() });
    w.s.page.load(w.s.homey);
    const use = 'bruikbaar tot de ondergrens van 10 %';
    expect(kwh()).toBe(`= 2,2 kWh, waarvan 1,4 kWh ${use}`);
    field.value = '50';
    field.fire('input');
    expect(kwh()).toBe(`= 3,6 kWh, waarvan 2,9 kWh ${use}`);
    // At or under the limit there is nothing to take out.
    field.value = '10';
    field.fire('input');
    expect(kwh()).toBe(
      '= 0,7 kWh, maar daar haal je niets uit: de ondergrens is 10 %'
    );
    field.value = '0';
    field.fire('input');
    expect(kwh()).toBe('= 0,0 kWh');
    field.value = 'x';
    field.fire('input');
    expect(kwh()).toBe('');
    expect(plain(w.s.byId('rsvCard').textContent)).toContain(
      plain(nl('settings.today_more.rs_outlet_min'))
    );
  });

  it('a mode that is not saved: the pills go back, and the next tap counts', () => {
    const w = steer();
    const pill = (v: string): FakeEl =>
      w.s.page.document
        .querySelectorAll('input[name="emsMode"]')
        .find((i: FakeEl) => i.value === v) as FakeEl;
    const tap = (v: string): void => {
      ['off', 'shadow', 'live'].forEach(m => (pill(m).checked = m === v));
      pill(v).fire('change');
    };
    const h = w.s.homey as unknown as {
      set: (k: string, v: unknown, done: (e: unknown) => void) => void;
    };
    const { set } = h;
    h.set = (_k, _v, done) => done('Homey is busy');
    tap('shadow');
    expect(w.s.settings.emsMode).toBe('live');
    expect(pill('shadow').checked).toBe(false);
    expect(pill('live').checked).toBe(true);
    h.set = set;
    tap('shadow');
    expect(w.s.settings.emsMode).toBe('shadow');
    // At once, not only at the next look of 3 seconds later.
    expect(pill('shadow').checked).toBe(true);
    expect(w.s.byId('steerNow').textContent).toContain(
      nl('settings.steer.now_shadow')
    );
  });

  it('a save of Instellen, Accu after the reserve counts as one', () => {
    const w = world({
      planSettings: { reservePct: 50 },
      emsReserve: { prev: null, set: 50, atMs: 1, bare: 1 },
    });
    const alone = (): boolean =>
      reserveAlone(w.s.settings.planSettings, w.s.settings.emsReserve);
    expect(alone()).toBe(true);
    w.s.page.showTab(w.s.homey, 'settings');
    typeIn(w.s.byId('ps-ownW'), '40');
    expect(w.s.settings.planSettings).toEqual({ reservePct: 50, ownW: 40 });
    expect(alone()).toBe(false);
    expect(w.s.settings.emsReserve).toMatchObject({ prev: null, set: 50 });
    // Taken back: as if nothing of that sheet was ever saved.
    takeBack(w.s);
    expect(w.s.settings.planSettings).toEqual({ reservePct: 50 });
    expect(alone()).toBe(true);
    typeIn(w.s.byId('ps-ownW'), '40');
    w.s.page.resetPlanSettingsNow(w.s.homey);
    expect(w.s.settings.planSettings).toEqual({ reservePct: 50 });
    expect(alone()).toBe(false);
  });

  it('refuses an empty or a wrong number, in words', () => {
    const w = steer();
    for (const [v, words] of [
      ['', 'Vul een getal in bij: Reserve voor stroomuitval.'],
      ['150', '0 tot en met 100'],
      ['12.5', '0 tot en met 100'],
      ['-1', '0 tot en met 100'],
      ['x', 'Dit getal kan de app niet lezen: Reserve voor stroomuitval.'],
    ] as const) {
      typeIn(w.s.byId('rsvPct'), v);
      expect(said(w.s)).toContain('Niet opgeslagen.');
      expect(said(w.s)).toContain(words);
      expect(w.s.byId('rsvPct').value).toBe(v);
      expect(w.s.settings.planSettings).toBeUndefined();
    }
    // "Ongedaan maken" in that line puts back what is stored.
    expect(w.s.byId('ux3BarUndo').hidden).toBe(false);
    w.s.byId('ux3BarUndo').click();
    expect(w.s.byId('rsvPct').value).toBe('30');
    expect(said(w.s)).toBe('');
  });

  it('tells it when the reserve does not count', () => {
    expect(
      plain(steer({ emsMode: 'shadow' }).s.byId('rsvNote').textContent)
    ).toBe(nl('settings.saved.shadow'));
    const w = steer({ emsSchedule: { base: 'self_charge', blocks: [] } });
    expect(plain(w.s.byId('rsvNote').textContent)).toContain(
      'telt de reserve niet'
    );
    expect(steer().s.byId('rsvNote').hidden).toBe(true);
  });

  it('Instellen, Accu has no field for it, but shows it and leads there', () => {
    const w = world({ planSettings: { reservePct: 50, ownW: 33 } });
    w.s.page.showTab(w.s.homey, 'settings');
    expect(() => w.s.byId('ps-reservePct')).toThrow();
    const line = w.s.byId('psReserveMoved');
    expect(plain(line.textContent)).toContain(T('moved', { pct: 50 }));
    // Saving another number there leaves the reserve as it is stored now.
    w.s.settings.planSettings = { reservePct: 80, ownW: 33 };
    typeIn(w.s.byId('ps-ownW'), '35');
    expect(w.s.settings.planSettings).toEqual({ reservePct: 80, ownW: 35 });
    line.querySelector('button')!.click();
    expect(w.s.page.activeTab).toBe('schedule');
  });
});

describe('the wide window', () => {
  it('0.7.0: the card stands under both columns, as on a phone at the end', () => {
    const phone = start();
    const wide = start({}, {}, 1400);
    for (const w of [phone, wide])
      expect(card(w).parentNode!.id).toBe('quickBox');
  });
});

describe('Sturing: the jump to “Direct regelen” on Vandaag', () => {
  const jump = (w: World): FakeEl =>
    w.s.page.document.querySelector('[data-ux4-go="ovQuickCard"]') as FakeEl;

  it('is only there when that card is', () => {
    // A new user: no plan yet, so no card on Vandaag to go to.
    const w = world({ emsMode: 'shadow' }, { plan: null, planAt: null });
    expect(jump(w).hidden).toBe(false); // not known yet
    w.s.page.showTab(w.s.homey, 'overview');
    expect(w.s.page.document.getElementById('ovQuickCard')).toBeNull();
    w.s.page.showTab(w.s.homey, 'schedule');
    expect(jump(w).hidden).toBe(true);
    // The first plan is there.
    w.now.ms += 60_000;
    Object.assign(w.facts, { plan: plan(), planAt: NOW });
    w.s.page.load(w.s.homey);
    expect(jump(w).hidden).toBe(false);
    w.s.page.showTab(w.s.homey, 'overview');
    expect(card(w)).toBeTruthy();
  });
});
