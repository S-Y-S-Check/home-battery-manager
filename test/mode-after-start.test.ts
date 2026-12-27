import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShadowService } from '../lib/ems/shadow';
import { batteryWidget, energyWidget } from '../lib/widgets/view';
import { AMS, world } from './set-world';
import { nl, openSettings, today, type FakeEl } from './settings/page-runner';

/**
 * 0.6.9 (owner, 23-12-2026, on his own Homey): right after a start or an
 * update the page said "Schaduw" while Live was on, brought back "Begin
 * hier", and a tap on Schaduw saved nothing (the pill was filled already).
 * Played here with the real plan service, the real answer of api.ts and the
 * real script of the page.
 */

type World = ReturnType<typeof world>;
type Answer = Record<string, unknown> & {
  mode: string;
  status: { steer?: { mode: string }; lastRunAt: number | null } | null;
  start: unknown;
};
type Handler = (args: { homey: unknown }) => Promise<unknown>;

const plain = (x: string): string => x.replace(/\u00a0/g, ' ');

/** Loaded anew per test: api.ts keeps an answer for some minutes. */
let api: Record<string, Handler>;
beforeEach(async () => {
  vi.resetModules();
  const file = 'api';
  const m = (await import(`../${file}.ts`)) as { default?: typeof api };
  api = m.default ?? (m as unknown as typeof api);
});

/** The app around that world, as api.ts sees it. */
function appOf(x: World) {
  const app = {
    shadowService: null as ShadowService | null,
    solarService: null,
    recorderService: {
      storageHandle: () => x.s,
      backfillBrief: () => null,
      recorderBrief: () => ({
        startedAt: Date.now(),
        storageError: null,
        enabled: true,
        offMs: null,
        lastTs: null,
        lastGoodTs: null,
      }),
    },
  };
  const homey = {
    app,
    settings: { get: (k: string) => x.settings.get(k) },
    clock: { getTimezone: () => AMS },
    drivers: { getDriver: () => ({ getDevices: () => [{}] }) },
  };
  return {
    app,
    ask: async () => (await api.getEmsShadow!({ homey })) as Answer,
    steer: async () => api.getEmsSteer!({ homey }),
  };
}

/** Live has steered for a while; then the app starts again. */
async function restarted(): Promise<World> {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const x = world({ mode: 'live', plan: { capKwh: 4.8 }, timers });
  for (let i = 0; i < 3; i++) await x.run();
  expect(x.w.a.mode).toBe('homey');
  x.restart();
  x.service.start();
  // The first plan run is minutes away.
  expect(timers.at(-1)!.ms).toBeGreaterThan(1000);
  return x;
}

/** The page with that answer, and what a save on it does in the app. */
function pageOf(x: World, first: Answer) {
  const s = openSettings({ nested: true });
  let now: unknown = first;
  s.api['GET /ems/shadow'] = () => now;
  const pill = (mode: string): FakeEl =>
    (
      s.page.document.querySelectorAll('input[name="emsMode"]') as FakeEl[]
    ).find(i => i.value === mode)!;
  return {
    s,
    next: (r: unknown) => void (now = r),
    filled: () =>
      ['off', 'shadow', 'live'].filter(m => pill(m).checked).join() || null,
    /** As a browser does: no "change" when it is the filled one already. */
    tap: (mode: string): void => {
      const was = pill(mode).checked;
      for (const m of ['off', 'shadow', 'live']) pill(m).checked = m === mode;
      pill(mode).fire('click');
      if (!was) pill(mode).fire('change');
      const saved = s.settings.emsMode;
      if (saved === undefined || saved === x.settings.get('emsMode')) return;
      // app.ts: the setting is kept and the plan service hears it.
      x.settings.set('emsMode', saved);
      x.service.kick();
    },
  };
}

describe('Live is on and the app has just started', () => {
  it('the answer says Live, before any plan run', async () => {
    const x = await restarted();
    const a = appOf(x);
    a.app.shadowService = x.service;
    const r = await a.ask();
    expect(r.status!.lastRunAt).toBeNull();
    expect(r.mode).toBe('live');
    expect(r.status!.steer!.mode).toBe('live');
    // A known user: no "Begin hier" with steps that were done long ago.
    expect(r.start).toBeNull();
    expect(await a.steer()).toMatchObject({
      mode: 'live',
      steers: false,
      waits: 'start',
    });
  });

  it('every tab says that it starts, none says Schaduw', async () => {
    const x = await restarted();
    const a = appOf(x);
    a.app.shadowService = x.service;
    const { s, filled } = pageOf(x, await a.ask());
    s.settings.emsNoOther = true;
    s.page.showTab(s.homey, 'overview');
    // 0.7.0: the mode stands above every sheet.
    expect(s.byId('shMode').textContent).toBe(
      nl('settings.overview.steer_live_start')
    );
    // Not the paper: how it works in Schaduw belongs to it.
    const parts = today(s).children.filter(x => x !== s.byId('planMore'));
    const overview = (parts as FakeEl[])
      .map(x => x.textContent)
      .join()
      // Nor what it is after "Stop de app" (0.7.0: said at that button).
      .replace(nl('settings.quick.st_sub'), '');
    expect(overview).not.toContain('Schaduw');
    expect(overview).not.toContain(nl('settings.firststeps.title_begin'));
    s.page.showTab(s.homey, 'plan');
    // 0.6.9: with what the battery does until then, from the app itself.
    const { waits } = (await a.ask()).quick as unknown as { waits: string };
    expect(waits).toContain(
      'Until then the battery still follows its last command.'
    );
    expect(plain(s.byId('planMode').textContent)).toBe(waits);
    // And behind "Waarom doet hij dit?", once there is a reading.
    s.page.ovNow = { at: Date.now(), socPct: 40, socketW: 0, p1W: 300 };
    s.page.showTab(s.homey, 'overview');
    expect(plain(s.byId('ovNowCard').textContent)).toContain(
      `${nl('settings.firststeps.att_live_wait')} ${waits}`
    );
    expect(s.byId('shadow').textContent).toContain('Nog geen plan.');
    expect(s.byId('shadow').textContent).not.toContain('schaduwrun');
    s.page.showTab(s.homey, 'schedule');
    expect(filled()).toBe('live');
    expect(s.byId('emsNoOther').checked).toBe(true);
    const steer = s.byId('steerStatus').textContent;
    expect(steer).toContain(
      'Live · de app start op; het eerste plan komt binnen enkele minuten.'
    );
    // Not "Live: de app stuurt de accu zelf" either.
    expect(steer).not.toContain(nl('settings.steer.now_live'));
  });

  it('the widgets say it too, also while the database still opens', async () => {
    const x = await restarted();
    const input = {
      nowMs: x.w.now,
      timeZone: AMS,
      mode: 'live' as const,
      now: null,
      measured: [],
      evaluation: [],
      solar: null,
      solarMeasuredKwh: null,
    };
    for (const status of [null, x.service.status()]) {
      const w = batteryWidget({ ...input, status });
      expect(w.modeText).toBe('Live · de app start op');
      expect(w.mode).toBe('live');
      expect(w.steering).toBe(false);
      expect(energyWidget({ ...input, status, lang: 'en' }).modeText).toBe(
        'Live · the app is starting'
      );
    }
    // Nothing known: nothing said, never Schaduw.
    const { mode: _mode, ...without } = input;
    expect(batteryWidget({ ...without, status: null }).modeText).toBe('');
  });

  it('a tap on Schaduw switches, stays, and the battery is handed back', async () => {
    const x = await restarted();
    const a = appOf(x);
    a.app.shadowService = x.service;
    const p = pageOf(x, await a.ask());
    p.s.page.showTab(p.s.homey, 'schedule');
    p.tap('shadow');
    expect(p.s.settings.emsMode).toBe('shadow');
    expect(x.settings.get('emsMode')).toBe('shadow');
    // 3 seconds later the page looks again; no plan run has finished yet.
    p.next(await a.ask());
    p.s.timeouts();
    expect(x.service.status().lastRunAt).toBeNull();
    expect(p.filled()).toBe('shadow');
    const before = x.w.a.writes.length;
    await x.run();
    expect(x.w.a.writes.slice(before)).toEqual([
      { kind: 'self', mode: 'self' },
    ]);
    expect(x.w.a.mode).toBe('self');
  });

  it('the same from Live that steers: the pill does not jump back', async () => {
    const x = world({ mode: 'live', plan: { capKwh: 4.8 } });
    x.service.start();
    for (let i = 0; i < 2; i++) await x.run();
    const a = appOf(x);
    a.app.shadowService = x.service;
    const p = pageOf(x, await a.ask());
    p.s.page.showTab(p.s.homey, 'schedule');
    expect(p.filled()).toBe('live');
    p.tap('shadow');
    p.next(await a.ask());
    p.s.timeouts();
    expect(p.filled()).toBe('shadow');
    // The other choices of that card are not old either.
    x.settings.set('emsSelfMode', 'device');
    x.service.kick();
    const r = await a.ask();
    expect(r.status!.steer).toMatchObject({
      mode: 'shadow',
      selfMode: 'device',
    });
  });

  it('a page of a minute ago: a tap on the filled pill still counts', async () => {
    const x = world({ mode: 'live', plan: { capKwh: 4.8 } });
    const a = appOf(x);
    a.app.shadowService = x.service;
    x.service.start();
    const p = pageOf(x, { ...(await a.ask()), mode: 'shadow' });
    p.s.settings.emsMode = 'live'; // a flow switched Live on meanwhile
    p.s.page.showTab(p.s.homey, 'schedule');
    expect(p.filled()).toBe('shadow');
    p.tap('shadow');
    expect(p.s.settings.emsMode).toBe('shadow');
    // And one that is right already saves nothing.
    const { asked } = p.s;
    const n = asked.length;
    p.tap('shadow');
    expect(asked).toHaveLength(n);
  });
});

describe('before the plan service is there', () => {
  it('the mode is known, and its first answer is not kept for minutes', async () => {
    const x = await restarted();
    const a = appOf(x);
    const r = await a.ask();
    expect(r.status).toBeNull();
    expect(r.mode).toBe('live');
    expect(r.start).toBeNull();
    const { s, filled } = pageOf(x, r);
    s.settings.emsSelfMode = 'device';
    s.settings.emsNoOther = true;
    s.page.showTab(s.homey, 'overview');
    expect(s.byId('shMode').textContent).toBe(
      nl('settings.overview.steer_live_start')
    );
    s.page.showTab(s.homey, 'schedule');
    expect(filled()).toBe('live');
    // The two choices as they are saved, not as an empty form.
    expect(s.byId('emsNoOther').checked).toBe(true);
    const self = s.page.document.querySelectorAll(
      'input[name="emsSelfMode"]'
    ) as FakeEl[];
    expect(self.find(i => i.checked)!.value).toBe('device');
    a.app.shadowService = x.service;
    expect((await a.ask()).status).not.toBeNull();
  });

  it('an answer without any mode fills no pill', () => {
    const s = openSettings({ nested: true });
    s.page.renderSteer(s.homey, null);
    const on = (
      s.page.document.querySelectorAll('input[name="emsMode"]') as FakeEl[]
    ).filter(i => i.checked);
    expect(on).toEqual([]);
    expect(s.page.modeOf(null)).toBeNull();
    expect(s.page.modeOf({ mode: 'constructor' })).toBeNull();
    expect(s.page.modeOf({ mode: 'off', status: null })).toBe('off');
    // The saved mode goes before that of the last look.
    expect(
      s.page.modeOf({ mode: 'live', status: { steer: { mode: 'shadow' } } })
    ).toBe('live');
  });
});

describe('Schaduw, Uit and a new user', () => {
  it.each([
    ['shadow', 'shadow'],
    [undefined, 'shadow'],
    ['off', 'off'],
  ])('saved %s: the answer says %s from the start', async (saved, mode) => {
    const x = world({ plan: { capKwh: 4.8 } });
    x.settings.set('emsMode', saved);
    const a = appOf(x);
    a.app.shadowService = x.service;
    x.service.start();
    const r = await a.ask();
    expect(r.mode).toBe(mode);
    expect(r.status!.steer!.mode).toBe(mode);
    const { s, filled } = pageOf(x, r);
    s.page.showTab(s.homey, 'schedule');
    expect(filled()).toBe(mode);
    // Whether Live is possible is only known after a plan (scout-contra 1).
    expect(s.byId('steerStatus').textContent).toContain(
      nl(
        mode === 'off'
          ? 'settings.steer.lock_wait_off'
          : 'settings.steer.lock_wait'
      )
    );
  });

  it('who has not saved the numbers yet keeps “Begin hier”', async () => {
    const x = world();
    const a = appOf(x);
    a.app.shadowService = x.service;
    x.service.start();
    const r = await a.ask();
    expect(r.start).not.toBeNull();
    const { s } = pageOf(x, r);
    s.page.showTab(s.homey, 'overview');
    expect(s.byId('overview').textContent).toContain(
      nl('settings.firststeps.title_begin')
    );
  });
});
