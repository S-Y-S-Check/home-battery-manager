import { EventEmitter } from 'node:events';
import { vi } from 'vitest';
import type { StartDid } from '../../lib/backup/inside';
import * as say from '../../lib/backup/say';
import type { SideDeps } from '../../lib/backup/side';
import type { LiveNeed } from '../../lib/ems/live-needs';
import * as steer from '../../lib/ems/steer';
import * as textLang from '../../lib/ems/text-lang';
import * as desk from '../../lib/homey/support-desk';
import * as pageChange from '../../lib/view/page-change';
import * as devices from '../../lib/webapi/devices';
import { appClass } from '../app-class';

/**
 * 0.7.2 [S]: app.ts itself around the change to a back-up (`lib/backup`), on a
 * stand-in for Homey; the change and its side are stand-ins too.
 */
interface AppParts {
  onInit(): Promise<void>;
  registerEmsFlowCards(): void;
  startBackup(): void;
  liveNeeds(): LiveNeed[] | null;
}
type Card = (args: { mode: unknown }) => Promise<unknown>;

export function start(
  o: {
    plain?: boolean;
    did?: StartDid;
    settings?: Record<string, unknown>;
    needs?: () => LiveNeed[];
    sqlite?: boolean;
  } = {}
) {
  const line: string[] = [];
  let sideDeps: SideDeps | undefined;
  let serviceDeps: Record<string, unknown> | undefined;
  const side = {
    needs: vi.fn(o.needs ?? (() => [])),
    begin: vi.fn(() => void line.push('back-up')),
    minute: vi.fn(async () => undefined),
  };
  const service = { warned: vi.fn() };
  let changeDeps: Record<string, unknown> | undefined;
  let letGo: () => void = () => undefined;
  const App = appClass<AppParts>({
    './lib/backup/change': {
      LIVE_BY_PAGE_KEY: 'liveByPage',
      startsPlain: () => o.plain !== false,
      atStart: (d: Record<string, unknown>) => {
        line.push('change');
        changeDeps = d;
        return new Promise(resolve => {
          letGo = () => resolve(o.did ?? 'changed');
        });
      },
    },
    './lib/backup/core': {
      CORE: { KEEP: ['a'] },
      makeService: (d: Record<string, unknown>) => {
        serviceDeps = d;
        return service;
      },
    },
    './lib/backup/disk': {
      folderOf: (dir: string) => (o.sqlite === false ? null : { dir }),
    },
    './lib/backup/own': {
      OwnDevices: function (d: unknown) {
        return { made: d };
      },
    },
    './lib/backup/say': say,
    './lib/backup/side': {
      BackupSide: function (d: SideDeps) {
        line.push('side');
        sideDeps = d;
        return side;
      },
    },
    './lib/diag/mem-probe': {
      memProbe: {
        onStep: () => undefined,
        run: (_: string, fn: () => unknown) => fn(),
        runAsync: async (_: string, fn: () => Promise<unknown>) => await fn(),
      },
    },
    './lib/ems/steer': steer,
    './lib/ems/text-lang': textLang,
    './lib/homey/support-desk': desk,
    './lib/view/page-change': pageChange,
    './lib/webapi/devices': devices,
  });
  const saved: Record<string, unknown> = { emsMode: 'shadow', ...o.settings };
  let heard: (key: string) => void = () => undefined;
  const cards: Record<string, Card> = {};
  const card = (id: string) => ({
    registerRunListener: (fn: Card) => void (cards[id] = fn),
    registerArgumentAutocompleteListener: () => undefined,
  });
  const every: Array<[() => void, number]> = [];
  const later: Array<[() => void, number]> = [];
  const own: Record<string, unknown[]> = { battery: [], plug: ['p'] };
  const homey = Object.assign(new EventEmitter(), {
    settings: {
      get: (k: string) => saved[k] ?? null,
      set: (k: string, v: unknown) => {
        saved[k] = v;
        heard(k);
      },
      unset: (k: string) => void delete saved[k],
      on: (_: string, fn: (key: string) => void) => void (heard = fn),
    },
    flow: { getActionCard: card, getConditionCard: card, getTriggerCard: card },
    drivers: {
      getDriver: (id: string) => ({ getDevices: () => own[id] ?? [] }),
    },
    setInterval: (fn: () => void, ms: number) => void every.push([fn, ms]),
    setTimeout: (fn: () => void, ms: number) => void later.push([fn, ms]),
    cloud: { getHomeyId: async () => 'the-homey' },
  });
  const message = vi.fn(async () => undefined);
  const status: Record<string, unknown> = {};
  const brief: Record<string, unknown> = {};
  const recorder = {
    storage: 'the database' as unknown,
    storageHandle: () => recorder.storage,
    recorderBrief: () => brief,
    noteEvent: vi.fn(),
    settingChanged: () => undefined,
  };
  /** In which mode the plan was asked to run. */
  const kick = vi.fn(() => saved.emsMode);
  const app = Object.assign(new App(), {
    homey,
    log: vi.fn(),
    error: vi.fn(),
    message,
    diag: { handleSettingSet: () => undefined },
    language: () => 'nl',
    timeZone: () => 'Europe/Amsterdam',
    appVersion: () => {
      line.push('version');
      return '0.7.2';
    },
    beginRun: () => {
      line.push('begin run');
      return null;
    },
    runSelfTest: async () => ({ line: '', ok: true, problems: [] }),
    startDatabase: async () => {
      line.push('database');
      return { report: null, failure: null };
    },
    startShadow: () => void line.push('plan'),
    startGc: () => undefined,
    startRunWatch: () => undefined,
    previousAppStart: () => null,
    recordAppStart: () => undefined,
    keepPlanDefaults: () => undefined,
    startPageLevel: () => undefined,
    getWebApi: () => ({
      getDevices: async () => ({ a: { id: 'a' }, b: { id: 'b' } }),
    }),
    recorderService: recorder,
    shadowService: {
      kick,
      liveHolds: vi.fn(() => false),
      status: () => status,
      batteryInUse: () => ({ id: null, stack: 1 }),
      liveNeeds: () => [{ code: 'mains' }],
    },
  });
  const init = app.onInit();
  init.catch(() => undefined);
  app.registerEmsFlowCards();
  return {
    app,
    line,
    saved,
    side,
    service,
    kick,
    message,
    homey,
    every,
    later,
    status,
    brief,
    recorder,
    set: (k: string, v: unknown) => homey.settings.set(k, v),
    flow: (mode: string) => cards.ems_set_mode!({ mode }),
    sideDeps: () => sideDeps!,
    serviceDeps: () => serviceDeps!,
    changeDeps: () => changeDeps!,
    letGo: async () => {
      letGo();
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}
