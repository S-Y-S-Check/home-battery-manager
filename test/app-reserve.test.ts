import { describe, expect, it } from 'vitest';
import { DIAG_KEYS } from '../lib/diag/diag-store';
import * as startNotice from '../lib/diag/start-notice';
import * as planSettings from '../lib/ems/plan-settings';
import * as reserve from '../lib/ems/reserve';
import { readPlanSettings } from '../lib/ems/plan-settings';
import * as ranBefore from '../lib/ran-before';
import { appClass } from './app-class';

/**
 * 0.7.2 (owner, 26-12-2026: a new user begins with 0 %, who has the app keeps
 * his 30 %): what app.ts stores at its start, and when. The start is played up
 * to the first thing without a library; `last` stops it in the middle.
 */

interface AppParts {
  onInit(): Promise<void>;
}
type Store = Map<string, unknown>;

/** One start of the app on what is stored; every write in its order. */
function start(store: Store, o: { failAt?: number } = {}): string[] {
  const App = appClass<AppParts>({
    './lib/diag/start-notice': startNotice,
    './lib/ems/plan-settings': planSettings,
    './lib/ems/reserve': reserve,
    './lib/ran-before': ranBefore,
  });
  const writes: string[] = [];
  const set = (k: string, v: unknown): void => {
    if (writes.length + 1 === o.failAt) throw new Error('Homey is gone');
    writes.push(k);
    store.set(k, JSON.parse(JSON.stringify(v)));
  };
  const app = Object.assign(new App(), {
    homey: {
      i18n: { getLanguage: () => 'nl' },
      settings: { get: (k: string) => store.get(k) ?? null, set, on: () => {} },
    },
    log: () => undefined,
    error: () => undefined,
    appVersion: () => '0.7.2',
    diag: {
      appStartRaw: () => store.get(DIAG_KEYS.appStart),
      setAppStart: (x: unknown) => set(DIAG_KEYS.appStart, x),
    },
  });
  void app.onInit().catch(() => undefined);
  return writes;
}
const pct = (s: Store): unknown =>
  readPlanSettings(s.get('planSettings')).values.reservePct;
const view = (s: Store) =>
  reserve.reserveView(s.get('planSettings'), s.get('emsReserve'));

/** What 0.7.1 leaves behind: a start, and what else somebody saved. */
const earlier = (more: Record<string, unknown> = {}): Store =>
  new Map(
    Object.entries({
      [DIAG_KEYS.appStart]: {
        at: '2026-12-26T10:20:00.000Z',
        appVersion: '0.7.1',
      },
      planDefaultsV: 2,
      ...more,
    })
  );

describe('the backup reserve at the start of the app', () => {
  it('before anything else is written, so before the first plan', () => {
    for (const s of [new Map<string, unknown>(), earlier()])
      expect(start(s).slice(0, 2)).toEqual(['emsReserve', 'planSettings']);
    const known = earlier({ planSettings: { capKwh: 7.2, dischargeW: 1100 } });
    expect(start(known)[0]).toBe('planSettings');
  });

  it('who had the app: 30 % written down, once, and no question', () => {
    const s = earlier({ planSettings: { capKwh: 7.2, dischargeW: 1100 } });
    start(s);
    expect(s.get('planSettings')).toEqual({
      capKwh: 7.2,
      dischargeW: 1100,
      reservePct: 30,
    });
    expect(s.has('emsReserve')).toBe(false);
    // A restart right after it, and every one that follows: not again.
    for (let i = 0; i < 3; i++) {
      const w = start(s);
      expect(w).not.toContain('planSettings');
      expect(w).not.toContain('emsReserve');
    }
    expect(view(s)).toEqual({ pct: 30, was: null });
  });

  it('who never had a plan, or saved nothing, had the app as well', () => {
    for (const s of [
      earlier(),
      // Its start was not written down (that once failed): another trace.
      new Map<string, unknown>([['dbName', 'ems-x']]),
      new Map<string, unknown>([['emsMode', 'live']]),
    ]) {
      start(s);
      expect(view(s)).toEqual({ pct: 30, was: null });
      expect(
        reserve.savedPlanSettings(k => (s.get(k) ?? null) as unknown)
      ).toBeNull();
    }
  });

  it('a new installation: 0 % and the question, also after a restart', () => {
    const s: Store = new Map();
    for (let i = 0; i < 3; i++) {
      start(s);
      expect(view(s)).toEqual({ pct: 0, was: null, ask: 'open' });
    }
  });

  it('stopped at any moment of the first start after the update: 30 %', () => {
    const plan = { capKwh: 7.2, dischargeW: 1100 };
    for (let failAt = 1; failAt <= 4; failAt++)
      for (const more of [{ planSettings: plan }, {}]) {
        const s = earlier(more);
        start(s, { failAt });
        expect(pct(s)).toBe(30); // now
        start(s);
        expect(view(s)).toEqual({ pct: 30, was: null }); // and after it
        expect(s.get('planSettings')).toMatchObject({ reservePct: 30 });
      }
  });

  it('stopped in a new installation: never less than what is stored', () => {
    for (let failAt = 1; failAt <= 4; failAt++) {
      const s: Store = new Map();
      start(s, { failAt });
      const there = (s.get('planSettings') ?? null) !== null;
      expect(pct(s)).toBe(there ? 0 : 30);
      start(s);
      // 0 % only together with its question.
      const v = view(s);
      expect(v.ask).toBe(v.pct === 0 ? 'open' : undefined);
    }
  });

  it('back to 0.7.1 and forward again: what counted keeps counting', () => {
    const s = earlier({ planSettings: { capKwh: 7.2 } });
    start(s);
    // 0.7.1 reads the number as its own default, and throws it away when
    // somebody chooses 30 % there.
    expect(pct(s)).toBe(30);
    s.set('planSettings', { capKwh: 7.2 });
    s.set('emsReserve', { prev: 50, set: 30, atMs: 2, fixed: 1 });
    start(s);
    expect(view(s)).toEqual({ pct: 30, was: null });
    // And another choice there is kept.
    s.set('planSettings', { capKwh: 7.2, reservePct: 45 });
    start(s);
    expect(pct(s)).toBe(45);
  });

  it('a backup put back over a new installation brings its own number', () => {
    const old = earlier({ planSettings: { capKwh: 7.2 } });
    start(old); // the version that can make a backup wrote the 30 % down
    for (const clean of [true, false]) {
      const s: Store = new Map();
      start(s);
      expect(view(s).ask).toBe('open');
      // One side whole (ontwerp-backup-2.md § 3); `clean`: what the backup
      // does not have is taken away as well.
      s.set('planSettings', old.get('planSettings'));
      if (clean) s.delete('emsReserve');
      start(s);
      expect(view(s)).toEqual({ pct: 30, was: null });
      expect(s.get('planSettings')).toEqual({ capKwh: 7.2, reservePct: 30 });
    }
    // Even one without a number, over a new installation: 30 %.
    const s: Store = new Map();
    start(s);
    s.delete('planSettings');
    start(s);
    expect(view(s)).toEqual({ pct: 30, was: null });
  });
});
