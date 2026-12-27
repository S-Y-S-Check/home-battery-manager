import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as appliances from '../lib/ems/appliances';
import * as away from '../lib/ems/away';
import * as batteries from '../lib/ems/battery-set-read';
import * as emptyCharge from '../lib/ems/empty-charge';
import * as feedIn from '../lib/ems/feed-in';
import * as lamps from '../lib/ems/lamps';
import * as peakNames from '../lib/ems/peak-names';
import * as shave from '../lib/ems/peak-shave';
import * as planned from '../lib/ems/planned-runs';
import * as profile from '../lib/ems/profile-options';
import * as schedule from '../lib/ems/schedule';
import * as steer from '../lib/ems/steer';
import * as sunHold from '../lib/ems/sun-hold';
import * as textLang from '../lib/ems/text-lang';
import * as selection from '../lib/recorder/selection';
import * as roles from '../lib/roles/roles';
import * as pageChange from '../lib/view/page-change';
import { appClass } from './app-class';

/**
 * 0.7.0: one tap on the page saves, so a tap may not be a plan run: the
 * battery would swing along with somebody who looks what each choice says.
 * app.ts itself, on a stand-in for Homey and for the plan service.
 */

const PLUG = '11111111-1111-4111-8111-111111111111';
const FRONT = '22222222-2222-4222-8222-222222222222';

function start(saved: Record<string, unknown> = {}) {
  const App = appClass<{ onInit(): Promise<void> }>({
    './lib/ems/appliances': appliances,
    './lib/ems/away': away,
    './lib/ems/battery-set-read': batteries,
    './lib/ems/empty-charge': emptyCharge,
    './lib/ems/feed-in': feedIn,
    './lib/ems/lamps': lamps,
    './lib/ems/peak-names': peakNames,
    './lib/ems/peak-shave': shave,
    './lib/ems/planned-runs': planned,
    './lib/ems/profile-options': profile,
    './lib/ems/schedule': schedule,
    './lib/ems/steer': steer,
    './lib/ems/sun-hold': sunHold,
    './lib/ems/text-lang': textLang,
    './lib/recorder/selection': selection,
    './lib/roles/roles': roles,
    './lib/view/page-change': pageChange,
  });
  let heard: (key: string) => void = () => undefined;
  const settings = {
    get: (k: string) => saved[k] ?? null,
    // Homey tells of it after it is stored, not in the same breath.
    set: (k: string, v: unknown) => {
      saved[k] = v;
      setTimeout(() => heard(k), 5);
    },
    on: (_: string, f: (key: string) => void) => void (heard = f),
  };
  /** What the plan service was asked, with the second it was. */
  const asked: string[] = [];
  const t0 = Date.now();
  const ask = (what: string) => (): void =>
    void asked.push(`${((Date.now() - t0) / 1000).toFixed(1)} ${what}`);
  const events: unknown[] = [];
  const app = Object.assign(new App(), {
    homey: { settings, setTimeout, clearTimeout },
    log: () => undefined,
    error: () => undefined,
    diag: { handleSettingSet: () => undefined },
    appVersion: () => '0.7.0',
    previousAppStart: () => null,
    recordAppStart: () => undefined,
    keepReserve: () => undefined,
    keepPlanDefaults: () => undefined,
    startPageLevel: () => undefined,
    liveRefused: () => false,
    shadowService: {
      kick: ask('run'),
      settingShown: ask('shown'),
      resetAppliances: ask('learn'),
      peakNamesChanged: ask('run'),
      plannedChanged: ask('run'),
      awayChanged: ask('run'),
      toneChanged: ask('tone'),
    },
    recorderService: {
      settingChanged: () => undefined,
      backfillAgain: ask('history'),
      noteEvent: (...a: unknown[]) => events.push(a),
    },
  });
  void app.onInit();
  asked.length = 0;
  let n = 0;
  const { pageChanges } = app as unknown as {
    pageChanges: pageChange.PageChanges;
  };
  return {
    saved,
    asked,
    events,
    set: settings.set,
    tap: (key: string, path: string[], value: unknown, more: object = {}) =>
      pageChanges.do({
        id: `page-${++n}`,
        key,
        changes: [{ path, value, ...more }],
      }),
    undo: (id: string | null) =>
      pageChanges.do({ id: `page-${++n}`, undo: id }),
    runs: () => asked.filter(x => / run$/.test(x)),
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('taps on the page and the plan', () => {
  it('ten taps after each other are one plan run, after the last', () => {
    for (const gap of [200, 1500, 3000, 7000]) {
      const a = start();
      for (let i = 0; i < 10; i++) {
        a.tap('emsSchedule', ['base'], ['self', 'trade', 'ems'][i % 3]);
        vi.advanceTimersByTime(gap);
      }
      vi.advanceTimersByTime(60_000);
      expect(a.runs(), `${gap} ms`).toEqual([
        `${((9 * gap + 8005) / 1000).toFixed(1)} run`,
      ]);
      expect((a.saved.emsSchedule as { base: string }).base).toBe('self');
    }
  });

  it('what was chosen shows at once, or the switch jumps back', () => {
    const a = start();
    a.tap('emsSunHold', [], true);
    vi.advanceTimersByTime(10);
    expect(a.asked).toEqual(['0.0 shown']);
  });

  it('a tap that is taken back in time: one run, with what it was', () => {
    const a = start({ emsSchedule: { base: 'ems', blocks: [] } });
    const t = a.tap('emsSchedule', ['base'], 'trade');
    vi.advanceTimersByTime(6000);
    expect(a.undo(t.id).ok).toBe(true);
    expect(a.saved.emsSchedule).toEqual({ base: 'ems', blocks: [] });
    vi.advanceTimersByTime(60_000);
    expect(a.runs()).toEqual(['14.0 run']);
  });

  it('many places together: one run, and the plugs learned once', () => {
    const a = start();
    a.tap('appliances', ['devices', PLUG, 'role'], 'shift');
    vi.advanceTimersByTime(2000);
    a.tap('appliances', ['devices', PLUG, 'parent'], FRONT);
    vi.advanceTimersByTime(2000);
    a.tap('emsShave', [], true);
    vi.advanceTimersByTime(60_000);
    // The two run at the same moment: `kick` makes one of them.
    expect(a.asked.filter(x => !/shown/.test(x))).toEqual([
      '12.0 learn',
      '12.0 run',
      '12.0 run',
    ]);
  });

  it.each([
    ['emsSelfMode', [], 'device'],
    ['emsSunHold', [], true],
    ['emsEmptyCharge', [], false],
    ['emsShave', [], true],
    ['emsShaveW', [], 4000],
    ['emsShaveHelp', [], true],
    ['emsSchedule', ['base'], 'self'],
    ['feedIn', [], { supplier: '' }],
    ['appliances', ['devices', PLUG, 'role'], 'shift'],
    ['lamps', ['devices', PLUG, 'w'], 9],
    ['peakNames', [], { name: 'Oven', w: 2400, minutes: 20 }],
    ['emsPlanned', [PLUG], { id: PLUG, startMs: 9e12, setAtMs: 1 }],
    ['profileOptions', ['smart'], false],
    ['roles', ['current', 'grid'], { deviceId: PLUG, capability: 'x' }],
    ['reserve', [], 45],
  ] as Array<[string, string[], unknown]>)(
    '%s asks for a plan, as in 0.6.11',
    (key, path, value) => {
      const a = start();
      expect(a.tap(key, path, value).ok).toBe(true);
      vi.advanceTimersByTime(7900);
      expect(a.runs()).toEqual([]);
      vi.advanceTimersByTime(60_000);
      expect(a.runs()).toHaveLength(1);
    }
  );

  it.each([
    ['planSettings', ['chargeW'], 1800],
    ['batteryModel', [], 'other'],
    ['emsGroup', ['shared'], true],
    ['solarPlanes', [], { name: 'Dak', kwp: 2, tilt: 30, compass: 180 }],
    ['recSelection', ['devices', PLUG, 'x'], true],
    ['recEnabled', [], false],
    ['recRawRetentionDays', [], 365],
    ['notifySettings', ['staleAll'], true],
    ['emsTone', [], 'fun'],
    ['emsSteering', [], { from: '2026-12-20 12:30', label: 'x' }],
    ['weekStart', [], 'sun'],
    ['reportSettings', ['week'], true],
  ] as Array<[string, string[], unknown]>)(
    '%s asks for none, as in 0.6.11, and does not put another off',
    (key, path, value) => {
      const a = start();
      a.tap('emsShave', [], true);
      vi.advanceTimersByTime(5000);
      expect(a.tap(key, path, value).ok).toBe(true);
      vi.advanceTimersByTime(60_000);
      expect(a.runs()).toEqual(['8.0 run']);
      textLang.setTone('plain');
    }
  );

  it('other ticks: the history of the new values, as before', () => {
    const a = start();
    a.tap('recSelection', ['devices', PLUG, 'x'], true, { name: 'TV' });
    vi.advanceTimersByTime(10);
    expect(a.asked).toEqual(['0.0 history']);
  });

  it('no other steering: the plan looks at once, it may have to stop', () => {
    const a = start({ emsNoOther: true });
    a.tap('emsNoOther', [], false);
    vi.advanceTimersByTime(10);
    expect(a.asked).toEqual(['0.0 run']);
  });

  it('a flow card and a page of 0.6.11 do not wait', () => {
    const a = start();
    a.set('emsSchedule', { base: 'self', blocks: [] });
    a.set('emsMode', 'shadow');
    a.set('emsBatteries', {});
    vi.advanceTimersByTime(10);
    expect(a.runs()).toHaveLength(3);
    // Nor right after a tap on something else.
    a.tap('emsShave', [], true);
    a.set('emsSchedule', { base: 'ems', blocks: [] });
    vi.advanceTimersByTime(10);
    expect(a.runs()).toHaveLength(4);
  });

  it('other meters are told among the events', () => {
    const a = start();
    const grid = { deviceId: PLUG, capability: 'measure_power' };
    a.tap('roles', ['current', 'grid'], grid);
    expect(a.events).toEqual([
      ['roles', 'sources with roles saved', { grid: [grid] }],
    ]);
  });
});

describe('POST /page/change', () => {
  type Handler = (args: { homey: unknown; body?: unknown }) => Promise<unknown>;
  const api = async (): Promise<Record<string, Handler>> => {
    const file = 'api';
    const mod = (await import(`../${file}.ts`)) as unknown as {
      default?: Record<string, Handler>;
    } & Record<string, Handler>;
    return mod.default ?? mod;
  };

  it('is a route of the app, for who is logged in only', () => {
    for (const file of ['.homeycompose/app.json', 'app.json']) {
      const app = JSON.parse(readFileSync(file, 'utf8')) as {
        api: Record<string, object>;
      };
      expect(app.api.postPageChange).toEqual({
        method: 'POST',
        path: pageChange.PAGE_CHANGE_ROUTE,
      });
    }
  });

  it('changes the place, and says whether the app steers now', async () => {
    const h = await api();
    const saved: Record<string, unknown> = { emsMode: 'shadow' };
    const settings = {
      get: (k: string) => saved[k] ?? null,
      set: (k: string, v: unknown) => void (saved[k] = v),
    };
    const homey = {
      settings,
      app: {
        pageChanges: new pageChange.PageChanges({
          settings: () => settings,
          now: () => Date.now(),
        }),
      },
    };
    const body = {
      id: 'page-1',
      key: 'emsShaveW',
      changes: [{ path: [], value: 4000 }],
    };
    expect(await h.postPageChange!({ homey, body })).toMatchObject({
      ok: true,
      value: 4000,
      steer: { steers: false, mode: 'shadow' },
    });
    expect(saved.emsShaveW).toBe(4000);
    // The app is only just starting.
    expect(
      await h.postPageChange!({ homey: { settings, app: {} }, body })
    ).toEqual({ ok: false, error: 'starting' });
  });
});
