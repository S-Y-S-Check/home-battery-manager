import {
  copyFileSync,
  promises,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqliteStorage } from '../db/sqlite-storage';
import type { Storage } from '../db/types';
import { VOORBEELDEN } from '../../test/backup/examples';
import { FakeSide } from '../../test/backup/fakes';
import {
  App,
  CLEAN,
  house,
  live,
  NEW_BATTERY,
  OLD_BATTERY,
  Shelf,
  TICKED,
  ZONE,
} from '../../test/backup/house';
import { TEMP_NAME } from './file';
import type { OwnDevice, ServiceDeps } from './inside';
import { CORE, makeService } from './core';
import { BackupService, type ServiceExtras } from './service';
import type { BackupAsk, BackupOwn, BackupView } from './types';

const HOUR = 3600;
const MIN = 60_000;
/** Friday 4-12-2026, 00:00 in Amsterdam. */
const DEC4 = Date.parse('2026-12-03T23:00:00Z') / 1000;

let shelf: Shelf;
let worlds: World[] = [];
beforeEach(() => {
  shelf = new Shelf();
});
afterEach(async () => {
  for (const w of worlds) await w.ask({ do: 'stop' });
  worlds = [];
  shelf.clear();
});

const battery = (id: string, name = 'S2400'): OwnDevice => ({
  id,
  kind: 'battery',
  name,
  codes: ['aaaaaaaaaaaa'],
  powers: { chargeW: 2400, dischargeW: 800 },
});
const plug = (id: string, name: string): OwnDevice => ({
  id,
  kind: 'plug',
  name,
  codes: [],
});

/** The app around it, with a clock that only moves when it is told to. */
class World {
  nowMs: number;
  storage: Storage | null | undefined;
  readonly settings = new Map<string, unknown>();
  readonly side: FakeSide;
  readonly rests: number[] = [];
  readonly events: Array<{ text: string; data: unknown }> = [];
  readonly errors: string[] = [];
  readonly service: BackupService;
  homeyId: () => Promise<string | null> = () => Promise.resolve('home');
  devices: () => Promise<ReadonlySet<string>> = () =>
    Promise.resolve(new Set(['p1', 'plug']));
  zone = ZONE;
  version = '0.7.2';
  /** Called at every rest of the work. */
  onRest: (n: number) => void = () => {};
  private timers: Array<{ atMs: number; fn: () => void }> = [];

  constructor(
    storage: Storage | null | undefined,
    nowS: number,
    extras: ServiceExtras = {}
  ) {
    this.storage = storage;
    this.nowMs = nowS * 1000;
    this.side = new FakeSide(() => this.nowMs);
    const deps: ServiceDeps = {
      storage: () => this.storage,
      settings: {
        get: key => this.settings.get(key) ?? null,
        set: (key, value) => void this.settings.set(key, value),
        unset: key => void this.settings.delete(key),
      },
      dir: shelf.dir,
      now: () => this.nowMs,
      zone: () => this.zone,
      version: () => this.version,
      homeyId: () => this.homeyId(),
      deviceIds: () => this.devices(),
      side: this.side,
      later: (fn, ms) => {
        if (ms < 1000) {
          this.rests.push(ms);
          this.onRest(this.rests.length);
          setImmediate(fn);
        } else this.timers.push({ atMs: this.nowMs + ms, fn });
      },
      noteEvent: (text, data) => void this.events.push({ text, data }),
      log: () => {},
      error: (...x) => void this.errors.push(x.join(' ')),
    };
    worlds.push(this);
    this.service = new BackupService(deps, {
      free: () => Promise.resolve(1e12),
      ...extras,
    });
  }

  /** How many wait for a later moment. */
  get watches(): number {
    return this.timers.length;
  }
  /** Time goes by, and what was to happen then happens. */
  async pass(ms: number): Promise<void> {
    this.nowMs += ms;
    const due = this.timers.filter(t => t.atMs <= this.nowMs);
    this.timers = this.timers.filter(t => t.atMs > this.nowMs);
    for (const t of due) t.fn();
  }

  ask(body: BackupAsk): Promise<BackupView> {
    return this.service.ask(body);
  }
  get job(): NonNullable<BackupView['job']> {
    return this.service.view().job!;
  }
  /** Until the job is at this step and at rest, or something is wrong. */
  async until(step: string): Promise<BackupView> {
    const inner = this.service as unknown as {
      job: { running: boolean } | null;
    };
    return vi.waitFor(
      () => {
        const view = this.service.view();
        const { job } = view;
        if (job === null ? step !== 'gone' : job.step !== step && !job.fault) {
          throw new Error(`not at ${step}: ${JSON.stringify(job)}`);
        }
        if (inner.job?.running === true) throw new Error('still at work');
        return view;
      },
      { timeout: 60_000, interval: 1 }
    );
  }

  /** Makes one, and fetches it as the page does. */
  async make(): Promise<Buffer> {
    await this.ask({ do: 'make' });
    const { job } = await this.until('made');
    expect(job).toMatchObject({ kind: 'make', step: 'made' });
    const { id, file } = job!;
    const parts: Buffer[] = [];
    for (let at = 0; at < file!.size;) {
      const p = await this.service.part(id, at);
      if ('gone' in p) throw new Error('gone');
      expect([p.id, p.at, p.size]).toEqual([id, at, file!.size]);
      const bytes = Buffer.from(p.b64, 'base64');
      parts.push(bytes);
      at += bytes.length;
    }
    return Buffer.concat(parts);
  }
  take(file: Buffer): Promise<BackupView> {
    const head = file.subarray(0, 8192).toString('base64');
    return this.ask({ do: 'take', head, size: file.length });
  }
  /** Chooses a file and sends it, until it is checked. */
  async check(file: Buffer): Promise<BackupView> {
    const { job } = await this.take(file);
    if (job?.fault !== undefined) return this.service.view();
    await this.send(file);
    return this.until('checked');
  }
  async send(file: Buffer): Promise<void> {
    const { id, got } = this.job;
    for (let at = got!; at < file.length;) {
      const b64 = file.subarray(at, at + 100_000).toString('base64');
      const answer = await this.service.put({ id, at, b64 });
      expect(answer.id).toBe(id);
      at = answer.got!;
    }
  }
}

const temp = (): string[] =>
  readdirSync(shelf.dir).filter(f => TEMP_NAME.test(f));
/** Files go away behind an answer. */
const allGone = (): Promise<void> =>
  vi.waitFor(() => expect(temp()).toEqual([]), 60_000);
/** An app with some hours in it, made at 11:07. */
const MADE_S = DEC4 + 11 * HOUR + 7 * 60;
async function before(): Promise<{ w: World; s: SqliteStorage }> {
  const s = shelf.db('then');
  await live(s, house('service'), TICKED, DEC4 + 9 * HOUR, MADE_S);
  const w = new World(s, MADE_S);
  w.side.devices = [battery(OLD_BATTERY)];
  return { w, s };
}
/** The clean app, from 13:00 on, looked at at 15:20. */
const NOW_S = DEC4 + 15 * HOUR + 20 * 60;
async function clean(
  till = NOW_S
): Promise<{ w: World; s: SqliteStorage; app: App }> {
  const s = shelf.db('now');
  const app = new App(s, house('service'), CLEAN, DEC4 + 13 * HOUR, {
    pairedAt: DEC4 + 13 * HOUR,
  });
  await app.until(till);
  const w = new World(s, till);
  w.side.devices = [battery(NEW_BATTERY)];
  w.side.link = (then, now) => ({
    ids: new Map([[OLD_BATTERY, NEW_BATTERY]]),
    own: then.map(o => ({
      id: o.id,
      name: o.name,
      kind: o.kind,
      state: now.length > 0 ? 'linked' : 'missing',
      ...(now.length > 0 ? {} : { must: true as const }),
    })),
  });
  return { w, s, app };
}

/** A slow Homey: every bit of work is enough for a rest. */
function slow(): void {
  let ms = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (ms += 30));
}

/** The same fields as an answer the page is drawn and tested with. */
function like(view: BackupView, example: keyof typeof VOORBEELDEN): void {
  const names = (x: object | null | undefined): string[] =>
    Object.keys(x ?? {}).sort();
  const want = VOORBEELDEN[example]!;
  expect(names(view), example).toEqual(names(want));
  expect(names(view.job), example).toEqual(names(want.job));
  expect([view.job?.kind, view.job?.step]).toEqual([
    want.job?.kind,
    want.job?.step,
  ]);
  expect(view.job?.pct === null, `${example} pct`).toBe(want.job?.pct === null);
  expect(names(view.job?.found), example).toEqual(names(want.job?.found));
  expect(names(view.job?.fault), example).toEqual(names(want.job?.fault));
}

describe('from a back-up to a clean app that can take it', () => {
  it('making, handing over, checking, putting together', async () => {
    slow();
    const then = await before();
    const { w: a, s } = then;
    a.settings.set('weekStart', 'sun');
    a.settings.set('emsMode', 'live');
    a.settings.set('recRawRetentionDays', 30);
    a.settings.set('roles', {
      current: {
        [`battery_meter:${OLD_BATTERY}`]: [
          { deviceId: 'plug', capability: 'measure_power' },
        ],
      },
      history: [],
    });
    a.settings.set('emsGroup', { shared: true, intervene: true });
    s.writeContext(
      [3, 4].map(d => ({
        ts: DEC4 + (d - 4) * 86_400,
        source: 'energy:day',
        key: 'day',
        value: `{"v":2,"date":"2026-12-0${d}","quarters":96,"houseKwh":${d}}`,
      }))
    );
    like(a.service.view(), 'rust_nog_niets');
    like(await a.ask({ do: 'make' }), 'maken_kopie');
    // Working, not waiting: looked at while it goes on.
    a.onRest = () => {
      if (a.job.step === 'pack') like(a.service.view(), 'maken_inpakken');
    };
    const file = await a.make();
    // 0.7.3: made, and nobody looked at the file yet.
    const { made: madeAt, ...shown } = a.service.view();
    expect(madeAt).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d/);
    like(shown, 'gemaakt');
    expect(a.job.file).toEqual({
      name: 'HBM-back-up-2026-12-04.hbm',
      size: file.length,
      span: { days: 1, from: '2026-12-04', to: '2026-12-04' },
    });
    expect(a.job.untilMs).toBe(a.nowMs + 60 * MIN);
    // [S] Making it changes nothing of the app.
    expect(a.settings.get('emsMode')).toBe('live');
    expect(a.side.asked).toEqual([]);

    const { w: b, s: now, app } = await clean();
    b.settings.set('recRawRetentionDays', 14);
    like(await b.take(file), 'binnenhalen');
    expect(b.job.madeAt).toBe('2026-12-04 11:07');
    expect(b.job.size).toBe(file.length);
    let seen = 0;
    b.onRest = () => {
      if (b.job.step !== 'check') return;
      seen += 1;
      like(b.service.view(), 'nakijken');
    };
    await b.send(file);
    await b.until('checked');
    expect(seen).toBeGreaterThan(0);
    like(b.service.view(), 'goed');
    expect(b.job.found).toEqual({
      madeAt: '2026-12-04 11:07',
      version: '0.7.2',
      span: { days: 1, from: '2026-12-04', to: '2026-12-04' },
      adds: true,
      hole: { from: '2026-12-04 11:07', to: '2026-12-04 13:00' },
      own: [
        { id: OLD_BATTERY, name: 'S2400', kind: 'battery', state: 'linked' },
      ],
      waitMs: null,
      drops: null,
    });
    const last = {
      madeAt: '2026-12-04 11:07',
      span: { days: 1, from: '2026-12-04', to: '2026-12-04' },
      size: file.length,
    };
    expect(b.service.view().last).toEqual(last);
    expect(b.settings.get('backupLast')).toEqual(last);
    // Only the unpacked one is there, and nothing of now has changed.
    expect(temp().filter(f => f.endsWith('.part'))).toEqual([]);

    seen = 0;
    b.onRest = () => {
      seen += 1;
      like(b.service.view(), 'samenvoegen');
    };
    await b.ask({ do: 'merge', settings: 'backup' });
    await b.until('ready');
    expect(seen).toBeGreaterThan(0);
    like(b.service.view(), 'klaar_voor_herstart');
    expect(b.side.asked).toEqual(['ready']);
    expect(b.job.untilMs).toBe(b.nowMs + 60 * MIN);
    const ready = b.side.readyWith!;
    expect(ready).toMatchObject({
      choice: 'backup',
      intervene: true,
      live: true,
      ids: [[OLD_BATTERY, NEW_BATTERY]],
      repaired: [NEW_BATTERY],
      own: [{ id: OLD_BATTERY }],
      madeMs: MADE_S * 1000,
      zone: ZONE,
      // The longest of the two.
      rawDays: 30,
      battery: NEW_BATTERY,
      hole: { from: '2026-12-04 11:07', to: '2026-12-04 13:00' },
      // Only whole days of before the day of the back-up, from the file.
      before: '2026-12-04',
      sum: { days: 1, kwh: 3, eur: null },
      // The hour of the first quarter that was not closed.
      sinceS: DEC4 + 15 * HOUR,
    });
    expect(ready.back).toEqual({
      weekStart: 'sun',
      recRawRetentionDays: 30,
      emsGroup: { shared: true, intervene: false },
      roles: {
        current: {
          [`battery_meter:${NEW_BATTERY}`]: [
            { deviceId: 'plug', capability: 'measure_power' },
          ],
        },
        history: [],
      },
    });
    expect(ready.work).toMatch(/^hbm-[0-9a-f]{32}\.work$/);
    // Told each time what it cost.
    expect(b.events.map(e => e.text.split(';')[0])).toEqual([
      'back-up, check: done',
      'back-up, merge: done',
    ]);
    expect(b.service.view().cost).toMatchObject({ kind: 'merge', warned: 0 });
    expect(a.errors.concat(b.errors)).toEqual([]);

    // The start of the app: the last part, and what it counts is the same.
    await app.until(NOW_S + 1500);
    const work = path.join(shelf.dir, ready.work);
    const m = await CORE.merge(work, shelf.at('now'), {
      zone: ZONE,
      nowS: NOW_S + 1500,
      sinceS: ready.sinceS,
      first: ready.first,
      repaired: ready.repaired,
      rawDays: ready.rawDays,
      battery: ready.battery,
      settings: 'backup',
      safe: true,
      breathe: async () => {},
    });
    expect(m.did).toBe('merged');
    copyFileSync(work, shelf.at('whole'));
    const whole = shelf.db('whole');
    expect(CORE.sumOf(whole, ready.before)).toEqual(ready.sum);
    const minutes = (x: SqliteStorage): number => x.readMinutes(0, 1e11).length;
    expect(minutes(whole)).toBe(minutes(s) + minutes(now));
    // What is no row was only of the file.
    expect(whole.getMeta('backup')).toBeNull();
  }, 60_000);

  it('the same app has all of it already: nothing to put back', async () => {
    const { w } = await before();
    const file = await w.make();
    await w.ask({ do: 'stop' });
    const view = await w.check(file);
    like(view, 'goed_alles_al');
    expect(view.job!.found).toMatchObject({
      adds: false,
      hole: null,
      waitMs: null,
      drops: null,
    });
    await w.ask({ do: 'merge', settings: 'backup' });
    expect(w.job.step).toBe('checked');
    expect(w.side.asked).toEqual([]);
  });

  it('a later app made it: what this one does not know stays out', async () => {
    const { w } = await before();
    w.version = '0.9.0';
    const file = await w.make();
    const { w: b } = await clean();
    like(await b.check(file), 'goed_nieuwere_app');
  });
});

/** A clean app with a good file in it, that would add something. */
async function checked(): Promise<{ w: World; file: Buffer }> {
  const { w: a } = await before();
  const file = await a.make();
  await a.ask({ do: 'stop' });
  const { w } = await clean();
  await w.check(file);
  expect(w.job.step).toBe('checked');
  return { w, file };
}

describe('[S] it does not begin', () => {
  const tries = async (w: World, without?: true): Promise<string> => {
    await w.ask({
      do: 'merge',
      settings: 'backup',
      ...(without ? { without } : {}),
    });
    const { step } = w.job;
    if (step !== 'checked') await w.until('ready');
    return step;
  };
  const own = (over: Partial<BackupOwn>): World['side']['link'] => {
    return then => ({
      ids: new Map(),
      own: then.map(o => ({
        id: o.id,
        name: o.name,
        kind: o.kind,
        state: 'same' as const,
        ...over,
      })),
    });
  };
  it('while the app steers, or owes the battery something', async () => {
    const { w } = await checked();
    for (const steers of ['live', 'owed'] as const) {
      w.side.steersNow = steers;
      expect(w.service.view().steers).toBe(steers);
      expect(await tries(w)).toBe('checked');
    }
    w.side.steersNow = null;
    expect(await tries(w)).toBe('merge');
  });
  it('without a battery, or with a plug that only the user can tell', async () => {
    const { w } = await checked();
    w.side.link = own({ state: 'missing', must: true });
    expect(await tries(w, true)).toBe('checked');
    w.side.link = own({ state: 'ask', choices: [{ id: 'a', name: 'a' }] });
    expect(await tries(w, true)).toBe('checked');
    w.side.link = own({ state: 'missing' });
    expect(await tries(w)).toBe('checked');
    expect(await tries(w, true)).toBe('merge');
  });
  it('before the quarter of the back-up is over', async () => {
    const { w } = await checked();
    // The clock of the app was set back into that quarter.
    w.nowMs = (MADE_S + 100) * 1000;
    expect(w.job.found!.waitMs).toBe((8 * 60 - 100) * 1000);
    expect(await tries(w)).toBe('checked');
    w.nowMs = NOW_S * 1000;
    expect(w.job.found!.waitMs).toBeNull();
  });
  it('nor when the merge itself finds that it is not', async () => {
    const { w: a } = await before();
    const file = await a.make();
    await a.ask({ do: 'stop' });
    const s = shelf.db('now');
    await live(s, house('service'), CLEAN, MADE_S + 20, MADE_S + 90);
    const w = new World(s, MADE_S + 90);
    await w.check(file);
    // The clock was right for the question, and wrong right after it.
    w.nowMs += 10 * MIN;
    vi.spyOn(w.service as never as { nowS(): number }, 'nowS').mockReturnValue(
      MADE_S + 90
    );
    await w.ask({ do: 'merge', settings: 'backup', without: true });
    expect((await w.until('ready')).job!.fault).toEqual({
      code: 'merge_failed',
    });
    expect(w.side.asked).toEqual([]);
    await allGone();
  });
});

describe('which plug is which', () => {
  it('is what the user says, until he says otherwise', async () => {
    const { w: a } = await before();
    a.side.devices = [
      battery(OLD_BATTERY),
      plug('old-1', 'Plug'),
      plug('old-2', 'Other'),
    ];
    a.settings.set('roles', {
      current: {
        [`battery_meter:${OLD_BATTERY}`]: [
          { deviceId: 'old-1', capability: 'measure_power' },
        ],
        grid: [{ deviceId: 'p1', capability: 'measure_power' }],
        // Damaged: says nothing of any plug.
        'battery_meter:x': 5,
        'battery_meter:y': [
          null,
          { deviceId: 5, capability: 'measure_power' },
          { deviceId: 'old-2' },
        ],
      },
    });
    const file = await a.make();
    await a.ask({ do: 'stop' });
    const { w } = await clean();
    w.side.devices = [battery(NEW_BATTERY), plug('new-1', 'Plug')];
    const seen: Array<[Array<[string, string | null]>, string[]]> = [];
    w.side.link = (then, now, said, at) => {
      seen.push([[...said], [...at]]);
      return {
        ids: new Map([
          [OLD_BATTERY, NEW_BATTERY],
          ...(said.get('old-1') ? [['old-1', 'new-1'] as const] : []),
        ]),
        own: [],
      };
    };
    await w.check(file);
    const say = async (body: BackupAsk) => {
      await w.ask(body);
      return seen.at(-1)![0];
    };
    expect(await say({ do: 'look' })).toEqual([]);
    // The one that measured the battery then.
    expect(seen.at(-1)![1]).toEqual(['old-1']);
    expect(await say({ do: 'link', old: 'old-1', to: null })).toEqual([
      ['old-1', null],
    ]);
    // "None of them" is asked again; a plug that was chosen stays chosen.
    await w.ask({ do: 'link', old: 'old-2', to: 'new-1' });
    expect(await say({ do: 'look' })).toEqual([['old-2', 'new-1']]);
    expect(await say({ do: 'ask', old: 'old-2' })).toEqual([]);
    // Not a plug, not one of ours, not in Homey.
    expect(await say({ do: 'link', old: OLD_BATTERY, to: 'new-1' })).toEqual(
      []
    );
    expect(await say({ do: 'link', old: 'x', to: 'new-1' })).toEqual([]);
    expect(await say({ do: 'link', old: 'old-1', to: 'x' })).toEqual([]);
    expect(await say({ do: 'link', old: 'old-1', to: 'new-1' })).toEqual([
      ['old-1', 'new-1'],
    ]);

    // [S] That plug proves itself at the battery before the guard believes it.
    await w.ask({ do: 'merge', settings: 'backup' });
    await w.until('ready');
    copyFileSync(
      path.join(shelf.dir, w.side.readyWith!.work),
      shelf.at('look')
    );
    const s = shelf.db('look');
    expect(JSON.parse(s.getMeta('socketCheck')!)).toEqual({
      'new-1/measure_power': { battery: NEW_BATTERY },
    });
  });

  it('[S] a plug that has another job now proves itself at the battery first', async () => {
    // Never paired again, for it is of another app: only the user knows that it
    // is not at the battery any more, and he told the clean app.
    const { w: a } = await before();
    const at = (id: string, deviceId: string): unknown => ({
      current: {
        [`battery_meter:${id}`]: [{ deviceId, capability: 'measure_power' }],
        grid: [{ deviceId: 'p1', capability: 'measure_power' }],
      },
    });
    a.settings.set('roles', at(OLD_BATTERY, 'plug'));
    const file = await a.make();
    await a.ask({ do: 'stop' });
    const { w } = await clean();
    const checks = async (roles: unknown): Promise<unknown> => {
      w.settings.set('roles', roles);
      await w.check(file);
      await w.ask({ do: 'merge', settings: 'backup' });
      await w.until('ready');
      const look = `look${Math.random()}`;
      copyFileSync(
        path.join(shelf.dir, w.side.readyWith!.work),
        shelf.at(look)
      );
      await w.ask({ do: 'stop' });
      return JSON.parse(shelf.db(look).getMeta('socketCheck') || '{}');
    };
    const first = { 'plug/measure_power': { battery: NEW_BATTERY } };
    expect(await checks(at(NEW_BATTERY, 'other plug'))).toEqual(first);
    // He told nothing of it, or of another battery.
    expect(await checks(null)).toEqual(first);
    expect(await checks(at('another', 'plug'))).toEqual(first);
    // Both say the same: it is believed, as in the days before.
    expect(await checks(at(NEW_BATTERY, 'plug'))).toEqual({});
  });

  it('with the settings of now the plug at the battery is the one of now', async () => {
    const { w } = await checked();
    w.settings.set('roles', {
      current: {
        [`battery_meter:${NEW_BATTERY}`]: [
          { deviceId: NEW_BATTERY, capability: 'x' },
          { deviceId: 'plug', capability: 'measure_power' },
        ],
      },
    });
    w.settings.set('emsBatteries', {
      order: ['two', NEW_BATTERY],
      byId: { two: { use: true, stack: 1 }, [NEW_BATTERY]: { use: false } },
    });
    w.side.devices = [battery(NEW_BATTERY), battery('two')];
    await w.ask({ do: 'merge', settings: 'now' });
    await w.until('ready');
    expect(w.side.readyWith).toMatchObject({ choice: 'now', battery: 'two' });
    copyFileSync(
      path.join(shelf.dir, w.side.readyWith!.work),
      shelf.at('look')
    );
    expect(JSON.parse(shelf.db('look').getMeta('socketCheck')!)).toEqual({
      [`${NEW_BATTERY}/x`]: { battery: NEW_BATTERY },
    });
  });
});

describe('[S] which battery the app goes on with', () => {
  /** What the start gets, by who was there then, who is now, and what was saved. */
  const after = async (
    then: readonly string[],
    now: readonly string[],
    saved?: unknown
  ): Promise<{ saved: unknown; battery: string | null }> => {
    const { w: a } = await before();
    a.side.devices = then.map(id => battery(id));
    if (saved !== undefined) a.settings.set('emsBatteries', saved);
    const file = await a.make();
    await a.ask({ do: 'stop' });
    const { w } = await clean();
    w.side.devices = now.map(id => battery(id));
    w.side.link = () => ({
      ids: new Map([
        ['a', 'new-a'],
        ['b', 'new-b'],
      ]),
      own: [],
    });
    await w.check(file);
    await w.ask({ do: 'merge', settings: 'backup' });
    await w.until('ready');
    const { back, battery: of } = w.side.readyWith!;
    await w.ask({ do: 'stop' });
    await allGone();
    shelf.clear();
    shelf = new Shelf();
    return { saved: back.emsBatteries, battery: of };
  };
  const only = (id: string, more = {}): unknown => ({
    order: [id],
    byId: { [id]: { use: true, stack: 1, ...more } },
  });

  it('nobody ever chose: the one of then, not the first of the list of now', async () => {
    const a = { saved: only('new-a'), battery: 'new-a' };
    // A second one came since. Which one Homey names first is not known here:
    // the list of the side has the one of its own plan first.
    expect(await after(['a'], ['other', 'new-a'])).toEqual(a);
    expect(await after(['a'], ['new-a', 'other'])).toEqual(a);
    // Or Homey tells the same two the other way round.
    expect(await after(['a', 'b'], ['new-b', 'new-a'])).toEqual(a);
    expect(await after(['b', 'a'], ['new-a', 'new-b'])).toEqual({
      saved: only('new-b'),
      battery: 'new-b',
    });
    // It was the only one and saved with its own numbers: those stay.
    const own = {
      order: ['a'],
      byId: { a: { use: false, stack: 2, capKwh: 5 } },
    };
    expect(await after(['a'], ['other', 'new-a'], own)).toEqual({
      saved: only('new-a', { stack: 2, capKwh: 5 }),
      battery: 'new-a',
    });
  });

  it('nothing is written where the app takes the same one by itself', async () => {
    const same = { saved: undefined, battery: 'new-a' };
    expect(await after(['a'], ['new-a'])).toEqual(same);
    // The one of then is not there (any more): as in an app that never left.
    expect(await after(['b', 'a'], ['new-a'])).toEqual(same);
    const chosen = { order: ['a'], byId: { a: { use: true, stack: 1 } } };
    expect(await after(['a'], ['other', 'new-a'], chosen)).toEqual({
      saved: only('new-a'),
      battery: 'new-a',
    });
    const both = {
      order: ['b', 'a'],
      byId: { a: { use: true, stack: 1 }, b: { use: true, stack: 1 } },
    };
    expect(await after(['a', 'b'], ['new-a', 'new-b'], both)).toEqual({
      saved: {
        order: ['new-b', 'new-a'],
        byId: {
          'new-a': { use: true, stack: 1 },
          'new-b': { use: true, stack: 1 },
        },
      },
      battery: 'new-b',
    });
  });
});

describe('a file that is not good', () => {
  const refused = async (
    change: (file: Buffer) => Buffer,
    w?: World
  ): Promise<BackupView> => {
    const { w: a } = await before();
    const file = change(await a.make());
    const world = w ?? (await clean()).w;
    const view = await world.check(file);
    expect(world.job.fault).toBeDefined();
    // Another one may be chosen at once, and nothing of it is left.
    await a.ask({ do: 'stop' });
    await allGone();
    return view;
  };
  it('no back-up, an export, of a later app, not all of it', async () => {
    const text = (t: string) => () => Buffer.from(t);
    const photo = await refused(text('JFIF'));
    expect(photo.job!.fault).toEqual({ code: 'not_ours' });
    // Of such a file nothing is known, not even when it was made.
    expect(photo.job).not.toHaveProperty('madeAt');
    shelf.clear();
    shelf = new Shelf();
    expect((await refused(text('time,ts,a\n'))).job!.fault).toEqual({
      code: 'export',
    });
    shelf.clear();
    shelf = new Shelf();
    expect((await refused(text('HBM-BACK-UP 9\n'))).job!.fault).toEqual({
      code: 'newer',
      v: null,
    });
    shelf.clear();
    shelf = new Shelf();
    expect((await refused(f => f.subarray(0, -9))).job!.fault).toEqual({
      code: 'half',
      missingMb: 1,
    });
  });
  it('of another Homey, another clock, or of later than now', async () => {
    const { w } = await clean();
    w.homeyId = () => Promise.resolve('other');
    like(await refused(f => f, w), 'fout_andere_homey');
    w.homeyId = () => Promise.resolve('home');
    await w.ask({ do: 'seen' });
    expect(w.service.view().job).toBeNull();
    w.zone = 'Europe/London';
    const { w: a } = await before();
    const file = await a.make();
    like(await w.check(file), 'fout_andere_tijdzone');
    expect(w.errors.at(-1)).toContain('not taken in: other_zone');
    w.zone = ZONE;
    w.nowMs = (MADE_S - 3600) * 1000;
    like(await w.check(file), 'fout_toekomst');
  });
  it('damaged: found while it is checked', async () => {
    const bad = (f: Buffer): Buffer => {
      f[f.length >> 1]! ^= 1;
      return f;
    };
    const view = await refused(bad);
    like(view, 'fout_beschadigd');
    expect(view.cost).toMatchObject({ kind: 'check' });
    // Only a good one counts as the last one.
    expect(view.last).toBeNull();
  });
  it('the same Homey with nothing of then in it any more: it said so itself', async () => {
    const { w: a } = await before();
    const file = await a.make();
    await a.ask({ do: 'stop' });
    const { w } = await clean();
    w.devices = () => Promise.resolve(new Set());
    expect((await w.check(file)).job).toMatchObject({ step: 'checked' });
  });
  it('a Homey that does not say which it is: its other devices do', async () => {
    const { w: a } = await before();
    a.homeyId = () => Promise.reject(new Error('no cloud'));
    const file = await a.make();
    await a.ask({ do: 'stop' });
    const { w } = await clean();
    expect((await w.check(file)).job).toMatchObject({ step: 'checked' });
    await w.ask({ do: 'stop' });
    // Only our own battery, or nothing: that says nothing.
    w.devices = () => Promise.resolve(new Set([OLD_BATTERY]));
    expect((await w.check(file)).job!.fault).toEqual({ code: 'other_homey' });
    w.devices = () => Promise.reject(new Error('no answer'));
    expect((await w.check(file)).job!.fault).toEqual({ code: 'homey_busy' });
    // This Homey does not say it either.
    w.homeyId = () => Promise.resolve(null);
    w.devices = () => Promise.resolve(new Set(['p1']));
    expect((await w.check(file)).job!.step).toBe('checked');
  });
});

describe('room on the disk', () => {
  it('for the copy, the pack and Homey itself', async () => {
    const { w: a, s } = await before();
    const size = [shelf.at('then'), `${shelf.at('then')}-wal`]
      .map(f => statSync(f).size)
      .reduce((x, y) => x + y);
    void s;
    const need = size * 1.35 + 500e6;
    for (const [free, fault] of [
      [
        need - 10,
        {
          code: 'no_room',
          needMb: Math.ceil(need / 1e6),
          freeMb: Math.floor((need - 10) / 1e6),
        },
      ],
      [need + 10, undefined],
    ] as const) {
      const w = new World(a.storage, MADE_S, {
        free: () => Promise.resolve(free),
      });
      await w.ask({ do: 'make' });
      const { job } = await w.until('made');
      expect(job!.fault).toEqual(fault);
      await w.ask({ do: 'stop' });
    }
    await allGone();
  });
  it('for a file before it is sent, and again before it is unpacked', async () => {
    const { w: a } = await before();
    const file = await a.make();
    const { s } = await clean();
    let free = 400e6;
    const w = new World(s, NOW_S, { free: () => Promise.resolve(free) });
    const view = await w.take(file);
    expect(view.job).toMatchObject({
      step: 'receive',
      fault: { code: 'no_room', freeMb: 400 },
    });
    free = 1e12;
    await w.take(file);
    free = 400e6;
    await w.send(file);
    like(await w.until('checked'), 'fout_geen_ruimte');
    free = 1e12;
    await w.check(file);
    // And once more for the days of now that come beside it.
    w.side.link = () => ({ ids: new Map(), own: [] });
    free = 400e6;
    await w.ask({ do: 'merge', settings: 'backup' });
    expect((await w.until('ready')).job).toMatchObject({
      step: 'merge',
      fault: { code: 'no_room', freeMb: 400 },
    });
    await a.ask({ do: 'stop' });
    await allGone();
  });
  it('a disk that is full all the same', async () => {
    const { w } = await before();
    w.onRest = () => {
      throw Object.assign(new Error('write'), { code: 'ENOSPC' });
    };
    await w.ask({ do: 'make' });
    expect((await w.until('made')).job!.fault).toMatchObject({
      code: 'no_room',
    });
  });
  it('not known: the disk itself will say it', async () => {
    const { w: a } = await before();
    const w = new World(a.storage, MADE_S, {
      free: () => Promise.reject(new Error('no statfs')),
    });
    expect((await w.make()).length).toBeGreaterThan(1000);
  });
});

describe('[S] Homey has other work', () => {
  it('rests after every bit of work, longer after each warning', async () => {
    slow();
    const { w } = await before();
    const warnings = new Map([
      [3, 'cpu'],
      [5, 'memory'],
    ] as const);
    const rests: Array<[number, boolean | undefined]> = [];
    w.onRest = n => {
      const kind = warnings.get(n as 3);
      rests.push([w.rests.at(-1)!, w.job.slow]);
      if (kind !== undefined) w.service.warned(kind, null);
    };
    await w.make();
    expect(rests.slice(0, 6)).toEqual([
      [100, undefined],
      [100, undefined],
      [100, undefined],
      [225, true],
      [225, true],
      [475, true],
    ]);
    expect(w.service.view().cost!.warned).toBe(2);
    expect(w.job.fault).toBeUndefined();
  });
  it('stops at the third, whoever counted it', async () => {
    slow();
    const { w } = await before();
    w.onRest = () => {
      if (w.job.step !== 'pack') return;
      for (let n = 0; n < 3; n++) w.service.warned('cpu', null);
    };
    await w.ask({ do: 'make' });
    const view = await w.until('made');
    like(view, 'maken_homey_druk');
    expect(view.job!.fault).toEqual({ code: 'homey_busy' });
    expect(w.events.at(-1)!.text).toMatch(/^back-up, make: homey_busy;/);
    await allGone();

    // Homey had two before this job began.
    w.rests.length = 0;
    w.onRest = n => {
      if (n === 1) w.service.warned('memory', 3);
    };
    await w.ask({ do: 'make' });
    expect((await w.until('made')).job!.fault).toEqual({ code: 'homey_busy' });
    expect(w.rests.length).toBe(1);
  });
  it('begins again with short rests in the next part of the same job', async () => {
    slow();
    const { w: a } = await before();
    const file = await a.make();
    await a.ask({ do: 'stop' });
    const { w } = await clean();
    w.onRest = n => {
      if (n <= 2) w.service.warned('cpu', null);
    };
    await w.check(file);
    expect(w.service.view().cost!.warned).toBe(2);
    w.rests.length = 0;
    w.onRest = n => {
      if (n === 2) w.service.warned('cpu', null);
    };
    await w.ask({ do: 'merge', settings: 'backup' });
    const view = await w.until('ready');
    expect(view.job!.fault).toBeUndefined();
    expect(w.rests.slice(0, 3)).toEqual([100, 100, 225]);
    expect(view.cost!.warned).toBe(1);
  });
  it('a warning while nothing is done is not about this', async () => {
    const { w } = await before();
    w.service.warned('cpu', 4);
    await w.make();
    w.service.warned('cpu', 4);
    expect(w.job.slow).toBeUndefined();
  });
});

describe('one at a time', () => {
  it('a second screen hears that somebody is at work', async () => {
    const { w } = await before();
    await w.ask({ do: 'make' });
    for (const body of [
      { do: 'make' },
      { do: 'undo' },
      { do: 'forget' },
      { do: 'take', head: '', size: 5 },
    ] as BackupAsk[]) {
      const view = await w.ask(body);
      expect(view.no, body.do).toBe('busy');
      expect(view.job).toMatchObject({ kind: 'make' });
    }
    expect(w.side.asked).toEqual([]);
    await w.until('made');
    expect((await w.ask({ do: 'make' })).no).toBe('busy');
    // Never in the answer to a look.
    expect(w.service.view()).not.toHaveProperty('no');
  });
  it('the same file once more goes on where it was, another one does not', async () => {
    const { w: a } = await before();
    const file = await a.make();
    await a.ask({ do: 'stop' });
    a.nowMs += 1000;
    const other = await a.make();
    const { w } = await clean();
    const { job } = await w.take(file);
    const { id, got } = job!;
    await w.service.put({
      id,
      at: got,
      b64: file.subarray(got, got! + 5000).toString('base64'),
    });
    // Nonsense changes nothing.
    for (const odd of [{ b64: 5 }, { at: 'x' }, {}, { at: got! + 5000 }]) {
      expect(await w.service.put({ id, ...odd })).toEqual({
        id,
        got: got! + 5000,
      });
    }
    const again = await w.take(file);
    expect(again.no).toBeUndefined();
    expect(again.job).toMatchObject({ id, got: got! + 5000 });
    expect((await w.take(other)).no).toBe('busy');
    await w.send(file);
    await w.until('checked');
    // Its last answer got lost: the part comes once more, and changes nothing.
    const { untilMs } = w.job;
    w.nowMs += 5 * MIN;
    expect(await w.service.put({ id, at: 5, b64: '' })).toEqual({
      id,
      got: file.length,
    });
    expect(w.job.untilMs).toBe(untilMs);
    expect((await w.take(file)).job).toMatchObject({ id, step: 'checked' });
  });
  it('the file that was just made is chosen at once: that job is done then', async () => {
    const { w } = await before();
    const file = await w.make();
    const { id } = w.job;
    // Nobody pressed "Klaar"; another file is no sign that it was saved.
    expect((await w.take(Buffer.from('x'))).no).toBe('busy');
    const view = await w.take(file);
    expect(view.no).toBeUndefined();
    expect(view.job).toMatchObject({ kind: 'take', step: 'receive' });
    expect(await w.service.part(id, 0)).toEqual({ id, gone: true });
    await w.send(file);
    w.side.seenNow = {
      ...w.side.seenNow,
      previous: { kind: 'before', at: 'x', span: null, size: 5 },
    };
    // Nothing to add: then nothing has to go away for it either.
    expect((await w.until('checked')).job!.found).toMatchObject({
      adds: false,
      drops: null,
    });
  });
  it('stops when the user says so, and leaves nothing behind', async () => {
    slow();
    const { w } = await before();
    let n = 0;
    w.onRest = () => {
      if (++n === 2) void w.ask({ do: 'stop' });
    };
    await w.ask({ do: 'make' });
    await w.until('gone');
    await vi.waitFor(() => expect(w.events).toHaveLength(1), 60_000);
    await allGone();
    expect(w.events.at(-1)!.text).toMatch(/^back-up, make: stopped;/);
    expect(w.errors).toEqual([]);
    expect(w.service.view().job).toBeNull();
  });
  it('stopped while a file is checked: it goes away when that ends', async () => {
    slow();
    const { w: a } = await before();
    const file = await a.make();
    await a.ask({ do: 'stop' });
    const { w } = await clean();
    let still: string[] | null = null;
    w.onRest = () => {
      if (still !== null) return;
      still = [];
      void w.ask({ do: 'stop' }).then(() => {
        still = temp();
      });
    };
    await w.take(file);
    await w.send(file);
    await vi.waitFor(() => expect(w.events).toHaveLength(1), 60_000);
    // It was being read at that moment.
    expect(still).toHaveLength(1);
    await allGone();
  });
  /** Hears it when a file is brought to the disk. */
  const onSync = (heard: (name: string) => void | Promise<void>): void => {
    const { open } = promises;
    vi.spyOn(promises, 'open').mockImplementation(async (...args) => {
      const f = await open(...args);
      const { sync } = f;
      f.sync = async () => {
        await sync.call(f);
        await heard(path.basename(String(args[0])));
      };
      return f;
    });
  };
  it('[S] is on the disk before the start may change over', async () => {
    const { w } = await checked();
    const did: string[] = [];
    onSync(name => void did.push(name));
    const { side } = w;
    const ready = side.ready.bind(side);
    side.ready = r => {
      did.push('ready');
      return ready(r);
    };
    await w.ask({ do: 'merge', settings: 'backup' });
    await w.until('ready');
    expect(did).toEqual([side.readyWith!.work, 'ready']);
  });
  it('[S] “Toch niet” at the very last moment: nothing waits for a start', async () => {
    const { w } = await checked();
    onSync(async () => void (await w.ask({ do: 'stop' })));
    await w.ask({ do: 'merge', settings: 'backup' });
    await vi.waitFor(() => expect(w.events).toHaveLength(2), 60_000);
    expect(w.side.asked).toEqual([]);
    expect(w.events.at(-1)!.text).toMatch(/^back-up, merge: stopped;/);
    await allGone();
  });
  it('"Toch niet" when all is ready: the start changes nothing', async () => {
    const { w } = await checked();
    await w.ask({ do: 'merge', settings: 'backup' });
    await w.until('ready');
    expect(temp()).toHaveLength(1);
    const view = await w.ask({ do: 'stop' });
    expect(view.job).toBeNull();
    expect(w.side.asked).toEqual(['ready', 'drop']);
    await allGone();
  });
  it('putting together what was not checked: nothing happens', async () => {
    const { w: a } = await before();
    const merge: BackupAsk = { do: 'merge', settings: 'backup' };
    expect((await a.ask(merge)).job).toBeNull();
    const file = await a.make();
    expect((await a.ask(merge)).job).toMatchObject({ step: 'made' });
    await a.ask({ do: 'stop' });
    const { w } = await clean();
    await w.take(file);
    expect((await w.ask(merge)).job).toMatchObject({ step: 'receive' });
    expect(w.events).toEqual([]);
  });
  it('a job that is gone: the page hears that too', async () => {
    const { w: a } = await before();
    const file = await a.make();
    const { id } = a.job;
    await a.ask({ do: 'stop' });
    expect(await a.service.part(id, 0)).toEqual({ id, gone: true });
    expect(await a.service.part('x', 0)).toEqual({ id: 'x', gone: true });
    const { w } = await clean();
    const { job } = await w.take(file);
    await w.ask({ do: 'stop' });
    expect(await w.service.put({ id: job!.id, at: 0, b64: '' })).toEqual({
      id: job!.id,
      got: null,
    });
    expect(await w.service.put(null)).toEqual({ id: '', got: null });
    // The app was started again: a new service knows nothing of it.
    const next = new World(w.storage, NOW_S);
    expect(await next.service.part(id, 0)).toEqual({ id, gone: true });
    expect(next.service.view().job).toBeNull();
  });
});

it('tells how far it is while it checks and puts together', async () => {
  slow();
  const { w: a } = await before();
  const file = await a.make();
  await a.ask({ do: 'stop' });
  const { w } = await clean();
  const seen: Record<string, number[]> = { check: [], merge: [] };
  w.onRest = () => {
    const { step, pct } = w.job;
    seen[step]?.push(pct!);
  };
  await w.take(file);
  await w.send(file);
  expect(w.job).toMatchObject({ step: 'check', pct: 0 });
  await w.until('checked');
  const { job } = await w.ask({ do: 'merge', settings: 'backup' });
  expect(job).toMatchObject({ step: 'merge', pct: 0 });
  await w.until('ready');
  for (const [step, pct] of Object.entries(seen)) {
    expect(pct, step).toEqual([...pct].sort((x, y) => x - y));
    expect(new Set(pct).size, step).toBeGreaterThan(3);
    // A hundred is only said when it is done.
    expect(Math.max(...pct), step).toBeLessThan(100);
  }
});

it('the highest memory while it was at work, not only at the end', async () => {
  slow();
  const { w } = await before();
  let mb = 50;
  vi.spyOn(process.memoryUsage, 'rss').mockImplementation(() => mb * 2 ** 20);
  w.onRest = n => {
    mb = n === 2 ? 90 : 50;
  };
  await w.make();
  expect(w.service.view().cost).toMatchObject({ kind: 'make', topMb: 90 });
});

describe('an hour, and then it goes away', () => {
  it('nobody looked meanwhile: a new one can begin at once', async () => {
    const { w } = await before();
    await w.make();
    const { id } = w.job;
    w.nowMs += 61 * MIN;
    const { no, job } = await w.ask({ do: 'make' });
    expect(no).toBeUndefined();
    expect(job!.id).not.toBe(id);
    await w.until('made');
    // The file of before goes away behind the answer.
    await vi.waitFor(() => expect(temp()).toHaveLength(1), 60_000);
  });
  it('made, and nobody fetched it', async () => {
    const { w } = await before();
    await w.make();
    await w.pass(59 * MIN);
    expect(w.job.step).toBe('made');
    // Being fetched right now: not under his hands.
    await w.service.part(w.job.id, 0);
    await w.pass(4 * MIN);
    expect(w.job.step).toBe('made');
    expect(temp()).toHaveLength(1);
    await w.pass(60 * MIN);
    // Nobody has to look for that.
    await allGone();
    expect(w.service.view().job).toBeNull();
  });
  it('a file that comes in slowly: an hour from its last part', async () => {
    const { w: a } = await before();
    const file = await a.make();
    await a.ask({ do: 'stop' });
    const { w } = await clean();
    const { job } = await w.take(file);
    await w.pass(50 * MIN);
    const b64 = file.subarray(job!.got!, job!.got! + 900).toString('base64');
    await w.service.put({ id: job!.id, at: job!.got, b64 });
    await w.pass(50 * MIN);
    expect(w.job).toMatchObject({ step: 'receive', got: job!.got! + 900 });
    await w.pass(12 * MIN);
    expect(w.service.view().job).toBeNull();
  });
  it('counts from the end of the work, not from its beginning', async () => {
    slow();
    const { w } = await before();
    w.onRest = n => {
      if (n === 3) w.nowMs += 40 * MIN;
    };
    const began = w.nowMs;
    await w.make();
    expect(w.job.untilMs).toBe(began + 100 * MIN);
  });
  it('what went wrong is told for an hour from then', async () => {
    slow();
    const { w } = await before();
    w.onRest = n => {
      if (n === 3) {
        w.nowMs += 40 * MIN;
        throw new Error('broken');
      }
    };
    await w.ask({ do: 'make' });
    await w.until('made');
    await w.pass(30 * MIN);
    expect(w.job.fault).toEqual({ code: 'make_failed' });
    await w.pass(31 * MIN);
    expect(w.service.view().job).toBeNull();
  });
  it('nothing goes on looking after a job that is gone', async () => {
    const { w } = await before();
    await w.make();
    await w.ask({ do: 'stop' });
    await w.make();
    expect(w.watches).toBe(2);
    await w.pass(62 * MIN);
    await w.pass(2 * MIN);
    expect(w.watches).toBe(0);
  });
  it('a file that never came in, one that was checked, and a fault', async () => {
    const { w: a } = await before();
    const file = await a.make();
    await a.ask({ do: 'stop' });
    const { w } = await clean();
    await w.take(file);
    expect(temp()).toHaveLength(1);
    await w.pass(62 * MIN);
    await allGone();
    await w.check(file);
    await w.pass(62 * MIN);
    await allGone();
    await w.take(Buffer.from('x'));
    expect(w.job.fault).toBeDefined();
    await w.pass(62 * MIN);
    expect(w.service.view().job).toBeNull();
  });
  it('ready, and the app was not started again: that is told', async () => {
    const { w } = await checked();
    await w.ask({ do: 'merge', settings: 'backup' });
    await w.until('ready');
    await w.pass(62 * MIN);
    expect(w.side.asked).toEqual(['ready', 'late']);
    expect(w.service.view().job).toBeNull();
    await allGone();
  });
  it('looking after it never stops the app', async () => {
    const { w } = await before();
    await w.make();
    w.side.view = () => {
      throw new Error('broken');
    };
    await w.pass(62 * MIN);
    expect(w.errors.at(-1)).toContain('broken');
    w.side.view = () => w.side.seenNow;
    await w.pass(2 * MIN);
    await allGone();
  });
  it('what waits since before this start of the app', async () => {
    const { w } = await clean();
    const untilMs = w.nowMs + 5 * MIN;
    w.side.seenNow = {
      ...w.side.seenNow,
      waiting: { kind: 'take', untilMs },
    };
    expect(w.job).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{32}$/) as string,
      kind: 'take',
      step: 'ready',
      pct: 100,
      untilMs,
    });
    expect((await w.ask({ do: 'make' })).no).toBe('busy');
    w.nowMs = untilMs + 1;
    w.service.view();
    expect(w.side.asked).toEqual(['late']);
  });
});

describe('right after a start of the app', () => {
  const later = (w: World, tries: number): void => {
    const { side } = w;
    let n = 0;
    side.own = () => {
      if (++n <= tries) throw new Error('Homey has not said yet');
      return side.devices;
    };
  };
  it('waits until Homey has told which devices there are', async () => {
    const { w: a } = await before();
    a.side.devices = [battery(OLD_BATTERY)];
    later(a, 5);
    const file = await a.make();
    expect(a.rests.length).toBeGreaterThanOrEqual(5);
    const { w } = await clean();
    w.side.devices = [battery(OLD_BATTERY)];
    later(w, 5);
    const view = await w.check(file);
    expect(view.job!.found!.own.map(o => o.id)).toEqual([OLD_BATTERY]);
  });
  it('and says so when that takes too long', async () => {
    const { w: a } = await before();
    const file = await a.make();
    await a.ask({ do: 'stop' });
    later(a, 1e9);
    a.rests.length = 0;
    await a.ask({ do: 'make' });
    expect((await a.until('made')).job!.fault).toEqual({ code: 'homey_busy' });
    expect(a.rests.length).toBe(300);
    const { w } = await clean();
    later(w, 1e9);
    expect((await w.check(file)).job!.fault).toEqual({ code: 'homey_busy' });
    await allGone();
  });
});

describe('something goes wrong', () => {
  it('stopped before it began: nothing is left behind', async () => {
    const { w: a } = await before();
    const file = await a.make();
    await a.ask({ do: 'stop' });
    const { s } = await clean();
    const w: World = new World(s, NOW_S, {
      free: async () => {
        await w.ask({ do: 'stop' });
        return 1e12;
      },
    });
    w.homeyId = a.homeyId;
    await w.take(file);
    expect(w.service.view().job).toBeNull();
    expect(temp()).toEqual([]);
  });
  it('its file is taken away while it is fetched', async () => {
    const { w } = await before();
    await w.make();
    for (const f of temp()) unlinkSync(path.join(shelf.dir, f));
    const { id } = w.job;
    expect(await w.service.part(id, 0)).toEqual({ id, gone: true });
    expect(w.errors.at(-1)).toContain('no part');
  });
  it('no room, as the disk itself says it', async () => {
    const { s } = await before();
    const w = new World(s, MADE_S, { free: undefined });
    vi.spyOn(promises, 'statfs').mockResolvedValue({
      bavail: 1000,
      bsize: 4096,
    } as never);
    await w.ask({ do: 'make' });
    expect((await w.until('made')).job!.fault).toMatchObject({
      code: 'no_room',
      freeMb: 4,
    });
  });
  it('while it is checked, in a way nobody thought of: the file is no good', async () => {
    slow();
    const { w: a } = await before();
    const file = await a.make();
    await a.ask({ do: 'stop' });
    const { w } = await clean();
    w.onRest = () => {
      throw new Error('something');
    };
    const view = await w.check(file);
    expect(view.job!.fault).toEqual({ code: 'damaged' });
    await allGone();
  });
  it('also when it cannot be written down, nothing is left behind', async () => {
    slow();
    const { w } = await before();
    w.events.push = () => {
      throw new Error('the database is full');
    };
    w.onRest = n => {
      if (n === 2) throw new Error('broken');
    };
    await w.ask({ do: 'make' });
    await w.until('made');
    await allGone();
    await vi.waitFor(
      () => expect(w.errors.at(-1)).toContain('the database is full'),
      60_000
    );
  });
  it('while it is made', async () => {
    slow();
    const { w } = await before();
    w.onRest = () => {
      if (w.job.step === 'pack') throw new Error('broken');
    };
    await w.ask({ do: 'make' });
    like(await w.until('made'), 'maken_mislukt');
    expect(w.job.fault).toEqual({ code: 'make_failed' });
    expect(w.errors[0]).toContain('broken');
    await allGone();
    // The user has read it, and it can be done again at once.
    w.onRest = () => {};
    await w.ask({ do: 'make' });
    expect((await w.until('made')).job!.fault).toBeUndefined();
  });
  it('of a file that is damaged: that is said, and why is in the log', async () => {
    const { w: a } = await before();
    const file = Buffer.from(await a.make());
    await a.ask({ do: 'stop' });
    file[file.length - 9]! ^= 1;
    const { w } = await clean();
    const view = await w.check(file);
    expect(view.job!.fault).toEqual({ code: 'damaged' });
    expect(w.errors.at(-1)).toContain('damaged: sum');
  });
  it('of a database that is damaged itself: there is no file to blame', async () => {
    const { w, s } = await before();
    // A time that no version of the app ever wrote.
    s.connection().exec(
      "INSERT INTO event VALUES (1600000000.5, 'a', 'b', NULL)"
    );
    await w.ask({ do: 'make' });
    await w.until('made');
    expect(w.job.fault).toEqual({ code: 'make_failed' });
  });
  it('while it is put together, or written down: nothing has changed', async () => {
    const { w, file } = await checked();
    const was = readFileSync(shelf.at('now'));
    w.side.ready = () => {
      throw new Error('cannot be written');
    };
    await w.ask({ do: 'merge', settings: 'backup' });
    const view = await w.until('ready');
    like(view, 'fout_samenvoegen');
    expect(view.job!.fault).toEqual({ code: 'merge_failed' });
    await allGone();
    expect(readFileSync(shelf.at('now')).equals(was)).toBe(true);
    // The way out is the same file once more.
    expect((await w.check(file)).job!.step).toBe('checked');
  });
});

describe('the rest is for the other side', () => {
  it('the way back, the list, the battery', async () => {
    const { w } = await clean();
    w.side.seenNow = {
      ...w.side.seenNow,
      previous: { kind: 'before', at: 'x', span: null, size: 5 },
    };
    for (const body of [
      { do: 'self' },
      { do: 'limits' },
      { do: 'done', k: 'limits' },
      { do: 'seen' },
      { do: 'forget' },
      { do: 'undo' },
    ] as BackupAsk[]) {
      await w.ask(body);
    }
    expect(w.side.asked).toEqual([
      'self',
      'limits',
      'done limits',
      'seen',
      'forget',
      'undo',
    ]);
    // It was thrown away just before: there is no way back any more.
    expect(w.service.view().job).toBeNull();
    w.side.seenNow = {
      ...w.side.seenNow,
      previous: { kind: 'before', at: 'x', span: null, size: 5 },
    };
    like(await w.ask({ do: 'undo' }), 'vorige_klaar_voor_herstart');
    expect(w.service.line()).toEqual({
      k: 'restart',
      of: 'undo',
      untilMs: w.nowMs + 60 * MIN,
    });
    expect((await w.ask({ do: 'stop' })).job).toBeNull();
    expect(w.side.asked.at(-1)).toBe('drop');
  });
  it('the way back after something went wrong: that is over then', async () => {
    const { w } = await clean();
    w.side.seenNow = {
      ...w.side.seenNow,
      previous: { kind: 'before', at: 'x', span: null, size: 5 },
    };
    await w.take(Buffer.from('x'));
    expect(w.job.fault).toBeDefined();
    const { job } = await w.ask({ do: 'undo' });
    expect(job).toMatchObject({ kind: 'undo', step: 'ready' });
  });
  it('the set of an earlier time goes away with a new one: told beforehand', async () => {
    const { w } = await checked();
    w.side.seenNow = {
      ...w.side.seenNow,
      previous: { kind: 'before', at: '2026-12-01 20:10', span: null, size: 5 },
    };
    expect(w.job.found!.drops).toBe('2026-12-01 20:10');
  });
  it('nonsense changes nothing', async () => {
    const { w } = await before();
    for (const body of [
      null,
      5,
      {},
      { do: 'x' },
      { do: 'take' },
      { do: 'merge' },
      { do: 'merge', settings: 'x' },
      { do: 'link', old: 5 },
      { do: 'ask' },
      { do: 'done' },
    ]) {
      expect((await w.service.ask(body)).job).toBeNull();
    }
    expect(w.side.asked).toEqual([]);
  });
});

it('app.ts gets all of it from one place', () => {
  expect(CORE.KEEP).toContain('planSettings');
  expect(CORE.RUN).toContain('emsNoOther');
  expect(CORE.daysLeft({ getMeta: () => null }, '2026-12-29')).toBe(0);
  const back = { emsMode: 'live' };
  const at = { madeMs: 0, joinMs: 0, nowMs: 0, zone: ZONE };
  expect(
    CORE.settingsAfter({ choice: 'backup', back, now: {}, ...at }).set
  ).toMatchObject({ emsMode: 'shadow', liveByPage: true });
  const { side } = new World(undefined, MADE_S);
  const service = makeService({
    storage: () => undefined,
    side,
    now: () => 0,
    settings: new Map() as never,
  } as unknown as ServiceDeps);
  expect(service.view().can).toBe('starting');
});

describe('what this Homey can', () => {
  it('starting, no copy in its SQLite, a database that did not open', async () => {
    const { s } = await before();
    const can = (
      storage: Storage | null | undefined,
      canCopy = true
    ): BackupView => {
      const w = new World(storage, MADE_S, { canCopy: () => canCopy });
      return w.service.view();
    };
    like(can(undefined), 'app_start_nog_op');
    expect(can(undefined).can).toBe('starting');
    expect(can(s, false).can).toBe('old_homey');
    expect(can(null).can).toBe('no_data');
    expect(can({ kind: 'files' } as Storage).can).toBe('no_data');
    expect(can(s)).toMatchObject({
      can: 'yes',
      now: { days: 1, from: '2026-12-04', to: '2026-12-04' },
    });
  });
  it('nothing measured yet: there is nothing to keep', async () => {
    const w = new World(shelf.db('empty'), MADE_S);
    like(w.service.view(), 'rust_leeg');
    expect((await w.ask({ do: 'make' })).job).toBeNull();
  });
  it('a setting that is damaged tells nothing', () => {
    const w = new World(shelf.db('app'), MADE_S);
    for (const last of ['x', 5, ['y']]) {
      w.settings.set('backupLast', last);
      expect(w.service.view().last).toBeNull();
    }
  });
  it('asks nothing of an app that is still starting', async () => {
    const w = new World(undefined, MADE_S);
    w.side.view = () => {
      throw new Error('no database yet');
    };
    like(await w.ask({ do: 'self' }), 'app_start_nog_op');
    expect(w.side.asked).toEqual([]);
    w.side.view = () => w.side.seenNow;
  });
});
