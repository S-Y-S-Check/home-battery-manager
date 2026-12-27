import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStorage } from '../db/file-storage';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { SignalDef, Storage } from '../db/types';
import {
  DEVICE_ALIASES_META,
  DEVICE_MERGES_META_KEY,
  GOOD_META,
  readDeviceAliases,
  REPLACE_METAS,
  STALE_META,
  type ReplaceTarget,
} from '../ems/device-replace';
import { GRID_FAILOVER_META } from '../ems/grid-failover';
import { SOCKET_CHECK_META } from '../ems/socket-check';
import { ENERGY_META, ENERGY_VERSION } from '../ems/year-energy';
import { SIGNAL_ALIASES_META } from '../report/alias';
import { cutOf, signalMoves, stopOf } from './merge-devices';
import {
  openJournal,
  readJournal,
  RECHECK_S,
  REPLACE_META,
  resumeReplace,
  runReplace,
  settingSet,
  type ReplaceJournal,
} from './replace';
import { META } from './summarizer';

/**
 * 0.6.4: a stop at every step of a replacement. The app dies at the first,
 * the second, … call that writes something (nothing gets through after it),
 * starts again, and must end where a replacement without a stop ends.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const KINDS: Array<[string, () => Storage]> = [
  ['SQLite', () => new SqliteStorage(sqlite, null)],
  [
    'files',
    () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-rep-'));
      dirs.push(dir);
      return new FileStorage(path.join(dir, 'db'));
    },
  ],
];

const AMS = 'Europe/Amsterdam';
const DAY = Date.parse('2026-12-13T23:00:00Z') / 1000;
const H = 3600;
const NOW = DAY + 30 * H;
const BAT = 'bat-1';
const OLD = 'old-1';
const NEW = 'new-1';
const RUN = { nowS: NOW, timeZone: AMS };

const TARGET: ReplaceTarget = {
  id: NEW,
  name: 'Nieuw',
  className: 'socket',
  driverId: 'homey:app:other:plug',
  caps: ['measure_power', 'meter_power', 'onoff'],
};

const def = (device: string, capability: string): SignalDef => ({
  key: `${device}/${capability}`,
  deviceId: device,
  capability,
  deviceName: device,
  title: capability,
  units: 'W',
  kind: capability === 'meter_power' ? 'counter' : 'gauge',
});

/** Thirty hours of an old plug, the last four with the new one beside it. */
function fill(s: Storage): void {
  const ids = [
    s.ensureSignal(def(OLD, 'measure_power'), DAY),
    s.ensureSignal(def(OLD, 'meter_power'), DAY),
    s.ensureSignal(def(OLD, 'measure_voltage'), DAY),
  ];
  const next = s.ensureSignal(def(NEW, 'measure_power'), DAY + 26 * H);
  const row = (id: number, ts: number, n: number, mean: number) => ({
    signalId: id,
    ts,
    n,
    mean,
    min: mean - 1,
    max: mean,
    first: mean,
    last: mean,
    delta: id === ids[1] ? 0.1 : null,
    rise: id === ids[1] ? 0.1 : null,
  });
  const add = (
    level: 'quarter' | 'hour' | 'day',
    step: number,
    until: number
  ): void => {
    const rows = [];
    for (let t = DAY; t < DAY + until; t += step) {
      for (const [k, id] of ids.entries()) {
        rows.push(row(id, t, step / 60, 800 + k));
      }
      if (t >= DAY + 26 * H) rows.push(row(next, t, step / 60, 10));
    }
    s.writeAggregates(level, rows);
  };
  add('quarter', 900, 30 * H);
  add('hour', H, 30 * H);
  add('day', 24 * H, 24 * H);
  s.writeMinute({ ts: NOW - 60, ok: 1, failed: 0 }, [
    { signalId: ids[0]!, ts: NOW - 60, value: 800 },
    { signalId: next, ts: NOW - 60, value: 10 },
  ]);
  s.writeContext([
    { ts: DAY, source: `device:${OLD}`, key: 'mode', value: 'aan' },
  ]);
  s.setMeta(META.quarterNext, String(NOW));
  s.setMeta(META.hourNext, String(NOW));
  s.setMeta(META.dayNext, String(DAY + 24 * H));
  s.setMeta(GOOD_META, JSON.stringify({ [OLD]: '2026-12-14' }));
  s.setMeta(STALE_META, JSON.stringify({ [OLD]: 5 }));
  s.setMeta(
    GRID_FAILOVER_META,
    JSON.stringify({
      active: 'p2/measure_power',
      sinceMs: 1,
      reason: 'stale',
      from: `${OLD}/measure_power`,
      problemSinceMs: 1,
    })
  );
}

const ref = (deviceId: string) => ({ deviceId, capability: 'measure_power' });
const settingsNow = (): Map<string, unknown> =>
  new Map<string, unknown>([
    [
      'appliances',
      { devices: { [OLD]: { role: 'shift' }, kid: { parent: OLD } } },
    ],
    [
      'emsGroup',
      { shared: true, amps: 16, plugs: ['kid', OLD], intervene: false },
    ],
    [
      'roles',
      {
        current: { grid: [ref(OLD)], [`battery_meter:${BAT}`]: [ref(OLD)] },
        history: [],
      },
    ],
    [
      'recSelection',
      { devices: { [OLD]: { name: 'x', caps: ['measure_power'] } } },
    ],
    ['emsAway', { periods: [], keepOn: [OLD] }],
  ]);

const bag = (m: Map<string, unknown>) => ({
  get: (k: string) => m.get(k),
  set: (k: string, v: unknown) => {
    m.set(k, structuredClone(v));
  },
});

function begin(s: Storage): ReplaceJournal {
  const cutS = cutOf(s, OLD, NEW, null, NOW);
  const j: ReplaceJournal = {
    v: 1,
    from: OLD,
    to: NEW,
    fromName: 'Oud',
    toName: 'Nieuw',
    atS: NOW,
    cutS,
    target: TARGET,
    signals: signalMoves(
      s,
      OLD,
      { ...TARGET, zoneId: null, available: true, capabilities: {} },
      [],
      { stopS: stopOf(s, OLD, null, NOW), nowS: NOW }
    ),
    paired: true,
    role: 'shift',
    step: 'ready',
  };
  s.setMeta(REPLACE_META, JSON.stringify(j));
  return j;
}

/** All that is kept, but for the events and the journal. */
function dump(s: Storage, m: Map<string, unknown>): unknown {
  const all = (level: 'quarter' | 'hour' | 'day') =>
    s
      .readAggregates(level, 0, NOW * 2)
      .map(r => ({ ...r, mean: Math.round(r.mean! * 1e6) / 1e6 }));
  return {
    signals: s.listSignals(),
    raw: s.readRaw(0, NOW * 2),
    quarter: all('quarter'),
    hour: all('hour'),
    day: all('day'),
    context: s.readContext(0, NOW * 2),
    metas: [
      ...REPLACE_METAS,
      SIGNAL_ALIASES_META,
      SOCKET_CHECK_META,
      'signal_breaks',
    ].map(k => [k, s.getMeta(k)]),
    settings: Object.fromEntries([...m].sort(([a], [b]) => (a < b ? -1 : 1))),
  };
}

const WRITES: ReadonlySet<string> = new Set([
  'mergeSignal',
  'cutSignal',
  'moveContext',
  'writeAggregates',
  'writeEvent',
  'setMeta',
]);

/** Everything works up to write number `at`; from there on nothing does. */
function dying(
  s: Storage,
  settings: ReturnType<typeof bag>,
  at: number
): { s: Storage; settings: ReturnType<typeof bag>; died: () => boolean } {
  let n = 0;
  let dead = false;
  const tick = (): void => {
    n++;
    if (n >= at) dead = true;
    if (dead) throw new Error('killed');
  };
  return {
    died: () => dead,
    s: new Proxy(s, {
      get(t, k) {
        const v: unknown = Reflect.get(t, k, t);
        if (typeof v !== 'function') return v;
        return (...args: unknown[]): unknown => {
          if (WRITES.has(String(k))) tick();
          else if (dead) throw new Error('killed');
          return (v as (...a: unknown[]) => unknown).apply(t, args);
        };
      },
    }),
    settings: {
      get: settings.get,
      set: (k, v) => {
        tick();
        settings.set(k, v);
      },
    },
  };
}

describe.each(KINDS)('a replacement that is cut short, %s', (kind, make) => {
  const world = () => {
    const s = make();
    fill(s);
    const m = settingsNow();
    return { s, m, settings: bag(m) };
  };
  const whole = (): unknown => {
    const w = world();
    const out = runReplace(w.s, w.settings, begin(w.s), RUN);
    expect(out).toMatchObject({ state: 'done', error: null });
    return dump(w.s, w.m);
  };

  it('moves everything, in one go', () => {
    const w = world();
    const j = begin(w.s);
    expect(j.signals.map(x => x.from)).toEqual([
      `${OLD}/measure_power`,
      `${OLD}/meter_power`,
      `${OLD}/measure_voltage`,
    ]);
    const out = runReplace(w.s, w.settings, j, RUN);
    expect(out).toEqual({
      state: 'done',
      error: null,
      settings: ['appliances', 'emsGroup', 'roles', 'recSelection', 'emsAway'],
    });
    expect(openJournal(w.s)).toBeNull();
    // No setting names the old one, but where it is hidden and in the past.
    const left = structuredClone(Object.fromEntries(w.m)) as {
      appliances: { devices: Record<string, unknown> };
      roles: { history: unknown[] };
    };
    expect(left.appliances.devices[OLD]).toEqual({ hidden: true });
    delete left.appliances.devices[OLD];
    left.roles.history = [];
    expect(JSON.stringify(left)).not.toContain(OLD);
    // Nor does any small state, but where it points on to the new one.
    const metas = Object.fromEntries(
      REPLACE_METAS.map(k => [k, w.s.getMeta(k)])
    );
    expect(readDeviceAliases(metas[DEVICE_ALIASES_META]!)).toEqual({
      [OLD]: NEW,
    });
    expect(JSON.parse(metas[DEVICE_MERGES_META_KEY]!)).toEqual([
      { from: OLD, to: NEW },
    ]);
    delete metas[DEVICE_ALIASES_META];
    delete metas[DEVICE_MERGES_META_KEY];
    expect(JSON.stringify(metas)).not.toContain(OLD);
    expect(w.s.listSignals().some(x => x.deviceId === OLD)).toBe(false);
    expect(w.s.readContext(0, NOW)[0]!.source).toBe(`device:${NEW}`);
    // The plug of the battery has to prove itself.
    expect(JSON.parse(w.s.getMeta(SOCKET_CHECK_META)!)).toEqual({
      [`${NEW}/measure_power`]: { battery: BAT },
    });
    // What the settings were stays to be read.
    const event = w.s.readEvents(0, NOW + 1).find(e => e.kind === 'replace')!;
    expect(event.text).toBe('Oud replaced by Nieuw');
    expect(
      (JSON.parse(event.data!) as { before: Record<string, unknown> }).before
    ).toEqual(Object.fromEntries(settingsNow()));
  });

  // 0.7.2: the days since the old one stopped had been worked out without a
  // meter, and stayed so for ever.
  it('the energy per day is worked out again from the cut on, for a meter', () => {
    const range = (from: string, to: string): string =>
      JSON.stringify({ v: ENERGY_VERSION, from, to });
    const after = (kept: string, roles?: object): string | null => {
      const w = world();
      if (roles) w.m.set('roles', { current: roles, history: [] });
      w.s.setMeta(ENERGY_META, kept);
      const j = begin(w.s);
      // Quarters of the old one until 02:00 of the 15th: the cut.
      expect(j.signals[0]!.cutS).toBe(DAY + 26 * H);
      runReplace(w.s, w.settings, j, RUN);
      // Once more, as after a stop: the same.
      runReplace(w.s, w.settings, { ...j, step: 'data', settled: true }, RUN);
      return w.s.getMeta(ENERGY_META);
    };
    expect(after(range('2026-11-01', '2026-12-18'))).toBe(
      range('2026-11-01', '2026-12-14')
    );
    // Nothing of those days was worked out yet, or all of them were.
    expect(after(range('2026-11-01', '2026-12-14'))).toBe(
      range('2026-11-01', '2026-12-14')
    );
    expect(after(range('2026-12-15', '2026-12-18'))).toBe('');
    // The plug of the washing machine is in none of those numbers.
    expect(after(range('2026-11-01', '2026-12-18'), {})).toBe(
      range('2026-11-01', '2026-12-18')
    );
  });

  it('ends the same after a stop at any write', () => {
    const want = whole();
    let stops = 0;
    for (let at = 1; ; at++) {
      const w = world();
      const j = begin(w.s);
      const d = dying(w.s, w.settings, at);
      const out = runReplace(d.s, d.settings, j, RUN);
      if (!d.died()) {
        expect(out.state).toBe('done');
        break;
      }
      stops++;
      expect(out.state, `stop ${at}`).not.toBe('done');
      // The next start, a few minutes later.
      const again = resumeReplace(w.s, w.settings, {
        ...RUN,
        nowS: NOW + 300,
      });
      expect(again?.error, `stop ${at}`).toBeNull();
      expect(openJournal(w.s)).toBeNull();
      expect(sameButTime(dump(w.s, w.m)), `stop ${at}`).toEqual(
        sameButTime(want)
      );
      // The one after that has nothing left to do.
      expect(
        resumeReplace(w.s, w.settings, { ...RUN, nowS: NOW + 9000 })
      ).toBeNull();
      expect(w.s.getMeta(REPLACE_META)).toBe('');
      if (w.s.kind === 'sqlite') w.s.close();
    }
    // The three values, the text values, the settings, the small state.
    expect(stops).toBeGreaterThan(20);
  }, 60_000);

  it('ends the same after two stops', () => {
    const want = sameButTime(whole());
    for (const [a, b] of [
      [2, 1],
      [4, 3],
      [6, 9],
      [12, 2],
      [17, 5],
    ] as const) {
      const w = world();
      const first = dying(w.s, w.settings, a);
      runReplace(first.s, first.settings, begin(w.s), RUN);
      const second = dying(w.s, w.settings, b);
      resumeReplace(second.s, second.settings, RUN);
      expect(second.died()).toBe(true);
      resumeReplace(w.s, w.settings, RUN);
      expect(sameButTime(dump(w.s, w.m)), `${a}, ${b}`).toEqual(want);
    }
  }, 60_000);

  it('the very first value fails: nothing has changed', () => {
    const w = world();
    const before = dump(w.s, w.m);
    const j = begin(w.s);
    const s = new Proxy(w.s, {
      get(t, k) {
        const v: unknown = Reflect.get(t, k, t);
        if (k === 'mergeSignal') {
          return () => {
            throw new Error('disk full');
          };
        }
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    expect(runReplace(s, w.settings, j, RUN)).toEqual({
      state: 'none',
      error: 'disk full',
      settings: [],
    });
    // Also not what goes along with the move: the days before would count for
    // the new plug in the report.
    expect(dump(w.s, w.m)).toEqual(before);
    // The database undid it. Files have no way back: tried at the next start.
    expect(openJournal(w.s) === null).toBe(kind === 'SQLite');
    const again = resumeReplace(w.s, w.settings, RUN);
    expect(again?.state ?? null).toBe(kind === 'SQLite' ? null : 'done');
  });

  it('a later value fails: the settings follow, the rest at the next start', () => {
    const want = sameButTime(whole());
    const w = world();
    const j = begin(w.s);
    let n = 0;
    const s = new Proxy(w.s, {
      get(t, k) {
        const v: unknown = Reflect.get(t, k, t);
        if (typeof v !== 'function') return v;
        return (...args: unknown[]): unknown => {
          if (k === 'mergeSignal' && ++n === 2) throw new Error('locked');
          return (v as (...a: unknown[]) => unknown).apply(t, args);
        };
      },
    });
    const out = runReplace(s, w.settings, j, RUN);
    expect(out).toMatchObject({ state: 'part', error: 'locked' });
    expect(out.settings).toContain('roles');
    expect(openJournal(w.s)).toMatchObject({ step: 'data', settled: true });
    expect(w.s.listSignals().map(x => x.key)).toContain(`${OLD}/meter_power`);
    // Meanwhile the user chose another kind of device: that stays.
    w.m.set('appliances', { devices: { [NEW]: { role: 'fixed' } } });
    const again = resumeReplace(w.s, w.settings, RUN);
    expect(again).toMatchObject({ state: 'done', settings: [] });
    expect(w.m.get('appliances')).toEqual({
      devices: { [NEW]: { role: 'fixed' } },
    });
    const got = sameButTime(dump(w.s, w.m)) as Record<string, unknown>;
    expect({ ...got, settings: null }).toEqual({
      ...(want as Record<string, unknown>),
      settings: null,
    });
  });

  it('settings Homey had not stored yet are set again at a start right after', () => {
    const want = whole();
    const w = world();
    runReplace(w.s, w.settings, begin(w.s), RUN);
    const lost = settingsNow();
    const soon = resumeReplace(w.s, bag(lost), {
      ...RUN,
      nowS: NOW + RECHECK_S - 1,
    });
    expect(soon?.settings).toContain('roles');
    expect(sameButTime(dump(w.s, lost))).toEqual(sameButTime(want));
    // Later the user may have put the old plug to use again: left alone.
    const v = world();
    runReplace(v.s, v.settings, begin(v.s), RUN);
    const used = settingsNow();
    expect(
      resumeReplace(v.s, bag(used), { ...RUN, nowS: NOW + RECHECK_S })
    ).toBeNull();
    expect(Object.fromEntries(used)).toEqual(Object.fromEntries(settingsNow()));
  });

  it('what was put back by hand stays so at a start right after', () => {
    const w = world();
    runReplace(w.s, w.settings, begin(w.s), RUN);
    // As app.ts does for every setting that is set; the replacement's own
    // ones are told of as well.
    const by = (key: string, value: unknown): void => {
      w.m.set(key, value);
      settingSet(w.s, key, value);
    };
    for (const [key, value] of w.m) settingSet(w.s, key, value);
    // It was the wrong plug: the task and the place in the group go back to
    // the old one. The group is then exactly what it was before.
    const before = settingsNow();
    const roles = {
      current: (before.get('roles') as { current: unknown }).current,
      history: [{ role: 'grid', ...ref(OLD), from: NOW + 180, to: null }],
    };
    by('roles', roles);
    by('emsGroup', before.get('emsGroup'));
    // And Homey lost one that nobody touched.
    w.m.set('emsAway', before.get('emsAway'));
    const soon = resumeReplace(w.s, w.settings, { ...RUN, nowS: NOW + 300 });
    expect(soon?.settings).toEqual(['emsAway']);
    expect(w.m.get('roles')).toEqual(roles);
    expect(w.m.get('emsGroup')).toEqual(before.get('emsGroup'));
    expect(w.m.get('emsAway')).toEqual({ periods: [], keepOn: [NEW] });
  });

  it('the plug of another battery goes on being checked', () => {
    const w = world();
    const other = 'other-new/measure_power';
    w.s.setMeta(
      SOCKET_CHECK_META,
      JSON.stringify({
        [other]: { battery: 'bat-2', told: true },
        [`${OLD}/measure_power`]: { battery: BAT },
      })
    );
    runReplace(w.s, w.settings, begin(w.s), RUN);
    expect(JSON.parse(w.s.getMeta(SOCKET_CHECK_META)!)).toEqual({
      [other]: { battery: 'bat-2', told: true },
      [`${NEW}/measure_power`]: { battery: BAT },
    });
  });
});

/** The moment in the history of a task is that of the start that did it. */
function sameButTime(d: unknown): unknown {
  return JSON.parse(
    JSON.stringify(d, (k, v: unknown) => (k === 'history' ? 'x' : v))
  ) as unknown;
}

describe('the journal', () => {
  it('is only read when it is one', () => {
    const s = new SqliteStorage(sqlite, null);
    for (const raw of ['', 'x', '5', '{}', '{"v":2}', '{"v":1,"from":"a"}']) {
      s.setMeta(REPLACE_META, raw);
      expect(readJournal(s)).toBeNull();
      expect(resumeReplace(s, bag(new Map()), RUN)).toBeNull();
    }
    fill(s);
    begin(s);
    expect(readJournal(s)).toMatchObject({ from: OLD, step: 'ready' });
  });
});
