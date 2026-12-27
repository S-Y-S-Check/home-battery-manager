import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import * as text from '../lib/diag/restart-text';
import * as restarts from '../lib/diag/restarts';
import type { Begun, Warning } from '../lib/diag/restarts';
import * as needs from '../lib/ems/live-needs';
import * as steer from '../lib/ems/steer';
import * as textLang from '../lib/ems/text-lang';
import * as desk from '../lib/homey/support-desk';
import * as pageChange from '../lib/view/page-change';
import { appClass } from './app-class';

/**
 * 0.7.2: app.ts itself, on a stand-in for Homey: three stops in a day that
 * nobody asked for switch Live off before anything runs, with one message; and
 * what Homey says before it stops an app is written down and told, without a
 * word to the battery.
 */

interface AppParts {
  onInit(): Promise<void>;
  onUninit(): Promise<void>;
}

function start(o: {
  mode: string;
  begun?: Partial<Begun> | null | Error;
  /** More settings, and the version that ran before this start. */
  saved?: Record<string, unknown>;
  previous?: string;
}) {
  const watch = {
    begin: vi.fn(() => {
      if (o.begun instanceof Error) throw o.begun;
      return o.begun === undefined || o.begun === null
        ? null
        : { last: null, how: 'gone', count: 1, stopLive: false, ...o.begun };
    }),
    mode: vi.fn(),
    listen: vi.fn(),
    stopping: vi.fn(),
    warning: vi.fn((kind: string, args: unknown[]) => {
      const { count, limit } = args[0] as { count: number; limit: number };
      warned?.(
        { atMs: 0, kind: kind as Warning['kind'], count, limit },
        count >= limit - 1
      );
    }),
    tell: vi.fn(() => true),
    end: vi.fn(),
    view: () => null,
  };
  let warned: ((w: Warning, last: boolean) => void) | undefined;
  const App = appClass<AppParts>({
    './lib/ems/live-needs': needs,
    './lib/ems/steer': steer,
    './lib/ems/text-lang': textLang,
    './lib/homey/support-desk': desk,
    './lib/view/page-change': pageChange,
    './lib/diag/restart-text': text,
    './lib/diag/restarts': restarts,
    './lib/diag/mem-probe': {
      memProbe: {
        run: (_: string, fn: () => unknown) => fn(),
        runAsync: (_: string, fn: () => unknown) => fn(),
        onStep: () => undefined,
      },
    },
    './lib/homey/restart-watch': {
      RestartWatch: function (deps: { warned: typeof warned }) {
        warned = deps.warned;
        return watch;
      },
    },
  });
  const saved: Record<string, unknown> = { ...o.saved, emsMode: o.mode };
  let changed: (key: string) => void = () => undefined;
  const sets: string[] = [];
  const fired: unknown[] = [];
  const homey = Object.assign(new EventEmitter(), {
    manifest: { version: '0.7.2' },
    i18n: { getLanguage: () => 'nl' },
    settings: {
      get: (k: string) => saved[k] ?? null,
      set: (k: string, v: unknown) => {
        saved[k] = v;
        sets.push(k);
        changed(k);
      },
      on: (_: string, fn: (key: string) => void) => void (changed = fn),
    },
    flow: {
      getTriggerCard: (id: string) => ({
        trigger: async (tokens: unknown) => void fired.push([id, tokens]),
      }),
    },
  });
  const message = vi.fn(async () => undefined);
  const kick = vi.fn();
  const handBackSoon = vi.fn();
  const app = Object.assign(new App(), {
    homey,
    log: vi.fn(),
    error: vi.fn(),
    message,
    diag: { handleSettingSet: () => undefined },
    appVersion: () => '0.7.2',
    previousAppStart: () =>
      o.previous === undefined ? null : { at: '', appVersion: o.previous },
    recordAppStart: () => undefined,
    keepReserve: () => undefined,
    keepPlanDefaults: () => undefined,
    startPageLevel: () => undefined,
    shadowService: { kick, handBackSoon, stop: () => undefined },
    sessions: { stopAll: async () => undefined },
    runSelfTest: async () => ({ line: '', ok: true, problems: [] }),
    startDatabase: async () => ({ report: null, failure: null }),
    startShadow: () => undefined,
    startGc: () => undefined,
    startRunWatch: () => undefined,
    registerEmsFlowCards: () => undefined,
    liveBatteries: () => [],
  });
  const started = app.onInit();
  const said = message.mock.calls.slice();
  return {
    app,
    homey,
    saved,
    sets,
    fired,
    message,
    /** Before anything of the plan or the battery is there. */
    said,
    kick,
    handBackSoon,
    started,
    watch,
  };
}

describe('three stops in a day that nobody asked for', () => {
  it('Live goes off before anything runs, with one message', () => {
    const x = start({
      mode: 'live',
      begun: { stopLive: true, count: 3, how: 'memory' },
    });
    expect(x.watch.begin).toHaveBeenCalledWith('0.7.2', true);
    expect(x.saved.emsMode).toBe('shadow');
    expect(x.said).toEqual([
      ['problem', expect.stringMatching(/^Live staat uit\. .*drie keer/)],
    ]);
    // And the flow card of a fallback, as when the guard ends Live.
    expect(x.fired).toEqual([
      [
        'ems_fell_back',
        { reason: 'de app stopte drie keer in 24 uur onverwacht' },
      ],
    ]);
    // Switching it on again is a start of Live: the gate asks as ever.
    const gate = (x.app as unknown as { liveGate: desk.LiveGate }).liveGate;
    expect(gate.refusal('live', () => 'asks')).toBe('asks');
  });

  it.each([[null], [{ count: 2 }], [new Error('broken')]])(
    'else Live goes on as it was: %j',
    begun => {
      const x = start({ mode: 'live', begun });
      expect(x.saved.emsMode).toBe('live');
      expect(x.sets).toEqual([]);
      expect(x.message).not.toHaveBeenCalled();
    }
  );

  it('the battery goes back at the start, only after such a stop', async () => {
    for (const [how, times] of [
      ['crash', 1],
      ['memory', 1],
      ['asked', 0],
      ['update', 0],
      ['homey', 0],
      ['unknown', 0],
    ] as const) {
      const x = start({ mode: 'shadow', begun: { how } });
      await x.started;
      expect(x.handBackSoon, how).toHaveBeenCalledTimes(times);
    }
    const none = start({ mode: 'live' });
    await none.started;
    expect(none.handBackSoon).not.toHaveBeenCalled();
  });

  it('the end of the app is written down', async () => {
    const x = start({ mode: 'live', begun: {} });
    x.homey.emit('unload');
    expect(x.watch.stopping).toHaveBeenCalledTimes(1);
    await x.app.onUninit();
    expect(x.watch.end).toHaveBeenCalledTimes(1);
  });
});

describe('Live switched on while the app did not run', () => {
  // An old page that was open during the update, or a script.
  const last = {
    atMs: 1,
    version: '0.7.2',
    pid: 1,
    ppid: 1,
    bootMs: null,
    live: false,
  };
  const FUSE = { emsGroup: { shared: false }, emsMains: '1x25' };

  it('is asked for as ever, while a question of it is open', () => {
    const open: Array<Record<string, unknown>> = [
      {},
      { ...FUSE, emsMains: null },
      { ...FUSE, emsGroup: { shared: true, plugs: [] } },
    ];
    for (const saved of open) {
      const x = start({
        mode: 'live',
        begun: { last, how: 'asked' },
        previous: '0.7.2',
        saved,
      });
      expect(x.saved.emsMode).toBe('shadow');
      expect(x.said).toEqual([
        ['steer', expect.stringContaining('Live staat nog niet aan')],
      ]);
      expect(x.watch.mode.mock.calls).toEqual([[false]]);
    }
  });

  const kept: Array<{
    why: string;
    begun: Partial<Begun> | null;
    saved?: Record<string, unknown>;
    previous?: string;
  }> = [
    { why: 'on in the run before', begun: { last: { ...last, live: true } } },
    { why: 'nothing is known of that run', begun: { last: null } },
    { why: 'the start could not be looked at', begun: null },
    { why: 'all was answered', begun: { last }, saved: FUSE },
    {
      why: 'an older version ran since',
      begun: { last },
      previous: '0.7.1',
    },
  ];
  it.each(kept)('Live that was on stays on: $why', o => {
    const x = start({ mode: 'live', previous: '0.7.2', ...o });
    expect(x.saved.emsMode).toBe('live');
    expect(x.sets).toEqual([]);
    expect(x.said).toEqual([]);
  });

  it('every change of the mode is kept for the next start', () => {
    const x = start({ mode: 'live', begun: {} });
    x.homey.settings.set('emsMode', 'shadow');
    expect(x.watch.mode.mock.calls).toEqual([[false]]);
    // Refused: it is back in Schaduw, and that is what is kept.
    x.homey.settings.set('emsMode', 'live');
    expect(x.saved.emsMode).toBe('shadow');
    expect(x.watch.mode.mock.calls.at(-1)).toEqual([false]);
    expect(x.watch.mode.mock.calls).not.toContainEqual([true]);
  });
});

describe('Homey warns before it stops an app', () => {
  it('is told when it is about to, and the battery hears nothing', () => {
    const x = start({ mode: 'live', begun: {} });
    x.homey.emit('memwarn', { count: 1, limit: 5 });
    x.homey.emit('cpuwarn', { count: 2, limit: 5 });
    expect(x.message).not.toHaveBeenCalled();
    x.homey.emit('memwarn', { count: 4, limit: 5 });
    expect(x.message.mock.calls).toEqual([
      ['problem', expect.stringContaining('te veel geheugen gebruikt')],
    ]);
    expect(x.saved.emsMode).toBe('live');
    expect(x.sets).toEqual([]);
    expect(x.kick).not.toHaveBeenCalled();
    // Once a day (`RestartWatch.tell`).
    x.watch.tell.mockReturnValue(false);
    x.homey.emit('memwarn', { count: 5, limit: 5 });
    expect(x.message).toHaveBeenCalledTimes(1);
  });

  it('not in Schaduw: then nothing goes on by itself', () => {
    const x = start({ mode: 'shadow', begun: {} });
    x.homey.emit('memwarn', { count: 5, limit: 5 });
    expect(x.message).not.toHaveBeenCalled();
  });
});
