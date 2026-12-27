import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { atStart } from '../../lib/backup/change';
import { CORE, makeService } from '../../lib/backup/core';
import { folderOf } from '../../lib/backup/disk';
import type { Kept, Service, StartDid } from '../../lib/backup/inside';
import { OwnDevices } from '../../lib/backup/own';
import { BackupSide } from '../../lib/backup/side';
import type { BackupView } from '../../lib/backup/types';
import type { SqliteStorage } from '../../lib/db/sqlite-storage';
import {
  App,
  CLEAN,
  house,
  NEW_BATTERY,
  OLD_BATTERY,
  Shelf,
  TICKED,
  type Ticks,
  ZONE,
} from './house';
import { FakeBattery } from './side-world';

/**
 * The whole way with nothing made up but the house, Homey's settings and its
 * list of devices: a back-up of one installation, taken in by a clean one,
 * put together, the start that changes over, the app that goes on with it, and
 * the way back. `merge-random` holds the database itself to the last row.
 */

const HOUR = 3600;
const DAY = 86_400;
/** Friday 4 December 2026, 00:00 in the Netherlands. */
const DEC4 = 1_796_338_800;
const look = house('whole way');
const THEN = `ems-${'a'.repeat(32)}`;
const NOW = `ems-${'b'.repeat(32)}`;

/** One installation of the app on a Homey: started, stopped, started again. */
class Home {
  readonly settings = new Map<string, unknown>();
  readonly errors: string[] = [];
  readonly messages: string[] = [];
  storage!: SqliteStorage;
  service!: Service;
  side!: BackupSide;
  did!: StartDid;
  /** The same battery, whatever number Homey gives it. */
  private readonly device = new FakeBattery('serial-1', 'any', 'S2400');
  private app!: App;

  constructor(
    private readonly shelf: Shelf,
    name: string,
    private readonly battery: string,
    private readonly ticks: Ticks,
    private readonly pairedAt: number,
    public atS: number,
    settings: Kept
  ) {
    for (const [k, v] of Object.entries({ dbName: name, ...settings })) {
      this.settings.set(k, v);
    }
  }

  private readonly store = {
    get: (k: string): unknown => structuredClone(this.settings.get(k) ?? null),
    set: (k: string, v: unknown): void =>
      void this.settings.set(k, structuredClone(v)),
    unset: (k: string): void => void this.settings.delete(k),
  };
  private readonly error = (...x: unknown[]): void =>
    void this.errors.push(x.map(String).join(' '));

  async start(): Promise<StartDid> {
    const now = (): number => this.atS * 1000;
    const log = (): void => {};
    const { store: settings, error } = this;
    const { dir } = this.shelf;
    const d = { settings, dir, now, core: CORE, log, error };
    this.did = await atStart(d);
    this.storage = this.shelf.db(String(this.settings.get('dbName')));
    const device = this.device.paired();
    const own = new OwnDevices({
      devices: kind => (kind === 'battery' ? [device] : []),
      listed: async () => ({
        x: {
          id: this.battery,
          driverId: 'homey:app:nl.syscheck.ems:battery',
          name: 'S2400',
          data: { id: 'serial-1' },
        },
      }),
      inUse: () => 'serial-1',
      now,
      error,
    });
    this.side = new BackupSide({
      storage: () => this.storage,
      disk: folderOf(dir),
      settings,
      now,
      zone: () => ZONE,
      lang: () => 'nl',
      core: CORE,
      did: this.did,
      own,
      holds: () => false,
      other: () => false,
      runs: () => ({
        minuteMs: now(),
        recording: true,
        ranMs: now(),
        plan: true,
        code: null,
        off: false,
      }),
      gone: () => [],
      message: async (_, text) => void this.messages.push(text),
      log,
      error,
    });
    this.side.begin();
    this.service = makeService({
      storage: () => this.storage,
      settings,
      dir,
      now,
      zone: () => ZONE,
      version: () => '0.7.2',
      homeyId: async () => 'this-homey',
      deviceIds: async () => new Set([this.battery, 'p1', 'plug']),
      side: this.side,
      later: (fn, ms) => setTimeout(fn, Math.min(ms, 1)),
      noteEvent: (text, data) =>
        this.storage.writeEvent({
          ts: this.atS,
          kind: 'backup',
          text,
          data: JSON.stringify(data),
        }),
      log,
      error,
    });
    this.app = new App(this.storage, look, this.ticks, this.atS, {
      pairedAt: this.pairedAt,
    });
    await new Promise(r => setTimeout(r, 5));
    return this.did;
  }
  /** The app goes on until then, a minute at a time. */
  async until(toS: number): Promise<void> {
    while (this.atS < toS) {
      this.atS = Math.min(toS, this.atS + 60);
      await this.app.until(this.atS);
      await this.side.minute();
    }
  }
  stop(): void {
    this.storage.close();
  }

  ask(what: unknown): Promise<BackupView> {
    return this.service.ask(what);
  }
  async step(step: string): Promise<BackupView> {
    for (let i = 0; i < 4000; i++) {
      const v = this.service.view();
      if (v.job?.fault) throw new Error(JSON.stringify([v.job, this.errors]));
      if (v.job?.step === step) return v;
      await new Promise(r => setTimeout(r, 5));
    }
    throw new Error(`never ${step}: ${JSON.stringify(this.service.view())}`);
  }
  async make(): Promise<Buffer> {
    await this.ask({ do: 'make' });
    const { job } = await this.step('made');
    const parts: Buffer[] = [];
    for (let at = 0; at < job!.file!.size;) {
      const p = await this.service.part(job!.id, at);
      if ('gone' in p) throw new Error('gone');
      parts.push(Buffer.from(p.b64, 'base64'));
      at += parts.at(-1)!.length;
    }
    await this.ask({ do: 'stop' });
    return Buffer.concat(parts);
  }
  async take(file: Buffer): Promise<BackupView> {
    const { job } = await this.ask({
      do: 'take',
      head: file.subarray(0, 8192).toString('base64'),
      size: file.length,
    });
    for (let at = job!.got!; at < file.length;) {
      const b64 = file.subarray(at, at + 100_000).toString('base64');
      at = (await this.service.put({ id: job!.id, at, b64 })).got!;
    }
    return this.step('checked');
  }
}

const rows = (s: SqliteStorage, table: string, tillS: number): string[] =>
  (
    s
      .connection()
      .prepare(
        table === 'minute'
          ? 'SELECT ts, ok, failed FROM minute WHERE ts < ? ORDER BY ts'
          : `SELECT s.key AS k, x.* FROM ${table} x JOIN signal s ON s.id = x.signal_id WHERE x.ts < ? ORDER BY x.ts, s.key`
      )
      .all(tillS) as Array<Record<string, unknown>>
  ).map(({ signal_id: _, ...r }) =>
    JSON.stringify(r).replaceAll(NEW_BATTERY, OLD_BATTERY)
  );
const TABLES = ['minute', 'raw', 'quarter', 'hour', 'day'];
const signals = (s: SqliteStorage): string[] =>
  s
    .listSignals()
    .map(x => x.key)
    .sort();

let a: Shelf;
let b: Shelf;
beforeEach(() => {
  a = new Shelf();
  b = new Shelf();
});
afterEach(() => {
  a.clear();
  b.clear();
});

const MADE = DEC4 + DAY + 14 * HOUR + 22 * 60;
const BACK = DEC4 + DAY + 17 * HOUR + 7 * 60;
const TAP = DEC4 + 3 * DAY + 9 * HOUR + 40 * 60;

/** The app of then and its back-up; the clean app of two days, not started. */
async function both(): Promise<{ then: Home; now: Home; file: Buffer }> {
  const then = new Home(
    a,
    THEN,
    OLD_BATTERY,
    TICKED,
    0,
    DEC4 + 8 * HOUR + 7 * 60,
    {
      emsMode: 'live',
      emsTone: 'fun',
      emsNoOther: true,
      emsBatteries: {
        order: [OLD_BATTERY],
        byId: { [OLD_BATTERY]: { use: true } },
      },
      roles: { grid: 'p1' },
    }
  );
  expect(await then.start()).toBe('nothing');
  await then.until(MADE);
  const file = await then.make();
  const now = new Home(b, NOW, NEW_BATTERY, CLEAN, BACK, BACK, {
    emsMode: 'off',
    emsTone: 'plain',
    weekStart: 'sun',
    recRetentionDays: 30,
  });
  return { then, now, file };
}

describe('a back-up, from the first tap to the way back', () => {
  it.each(['backup', 'now'] as const)(
    'put back with the settings of %s',
    async settings => {
      const { then, now, file } = await both();
      expect(await now.start()).toBe('nothing');
      await now.until(TAP);
      const checked = await now.take(file);
      expect(checked.job!.found).toMatchObject({
        adds: true,
        hole: { from: '2026-12-05 14:22', to: '2026-12-05 17:07' },
        waitMs: null,
        own: [{ id: OLD_BATTERY, state: 'linked' }],
      });
      await now.ask({ do: 'merge', settings, without: false });
      await now.step('ready');
      const mine = new Map(now.settings);

      // It goes on for some minutes, is stopped, and started again.
      await now.until(TAP + 4 * 60);
      now.stop();
      now.atS += 30;
      expect(await now.start()).toBe('changed');
      expect(now.errors).toEqual([]);
      const name = String(now.settings.get('dbName'));
      expect([THEN, NOW]).not.toContain(name);

      // Never Live by itself, and the settings that were chosen.
      expect(now.settings.get('emsMode')).toBe(
        settings === 'backup' ? 'shadow' : 'off'
      );
      expect(now.settings.get('liveByPage')).toBe(true);
      expect(now.settings.get('emsTone')).toBe(
        settings === 'backup' ? 'fun' : 'plain'
      );
      if (settings === 'backup') {
        expect(now.settings.get('emsBatteries')).toEqual({
          order: [NEW_BATTERY],
          byId: { [NEW_BATTERY]: { use: true } },
        });
      } else {
        expect(now.settings.get('weekStart')).toBe('sun');
      }
      const { result, previous, job } = now.service.view();
      expect(job).toBeNull();
      expect(result).toMatchObject({ did: 'changed' });
      expect(previous).not.toBeNull();

      // Ten minutes on trial, and it goes on.
      await now.until(TAP + 7 * HOUR);
      expect(now.errors).toEqual([]);
      expect(now.service.view().result?.trial?.step ?? 'done').toBe('done');
      expect(signals(now.storage)).toEqual(
        [...signals(then.storage)]
          .map(k => k.replace(OLD_BATTERY, NEW_BATTERY))
          .sort()
      );

      // The app that never left (but for the hole and the restart).
      const whole = a.db(THEN);
      const app = new App(whole, look, TICKED, BACK);
      await app.until(TAP + 7 * HOUR);
      for (const t of ['minute', 'raw']) {
        const mineOf = rows(now.storage, t, 1e11).filter(
          r => !r.includes('meter_power.charged')
        );
        expect(mineOf.length).toBeGreaterThan(3000);
        const theirs = new Set(rows(whole, t, 1e11));
        expect(mineOf.filter(r => !theirs.has(r))).toEqual([]);
      }
      const sums = (s: SqliteStorage): string[] =>
        ['quarter', 'hour', 'day'].flatMap(t =>
          rows(s, t, 1e11).filter(r => !r.includes('meter_power.charged'))
        );
      // Of the quarter of the restart one minute can be missing.
      const other = sums(whole).filter(
        (
          r => (x: string) =>
            !r.has(x)
        )(new Set(sums(now.storage)))
      );
      const near = (r: string): boolean => {
        const { ts, n } = JSON.parse(r) as { ts: number; n: number };
        return ts <= TAP + 5 * 60 && ts > TAP - DAY - HOUR && n > 0;
      };
      expect(other.filter(r => !near(r))).toEqual([]);

      // And back: the clean app as it was left, with its own settings.
      const left = TABLES.map(t => rows(b.db(NOW), t, 1e11).length);
      expect((await now.ask({ do: 'undo' })).job).toMatchObject({
        kind: 'undo',
        step: 'ready',
      });
      now.stop();
      now.atS += 30;
      expect(await now.start()).toBe('undone');
      expect(now.settings.get('dbName')).toBe(NOW);
      for (const key of ['emsTone', 'weekStart', 'recRetentionDays']) {
        expect(now.settings.get(key), key).toEqual(mine.get(key));
      }
      expect(TABLES.map(t => rows(now.storage, t, 1e11).length)).toEqual(left);
      expect(now.errors).toEqual([]);
      // Nothing of it is left on the disk but the two databases.
      const files = folderOf(b.dir)!
        .list()
        .filter(f => !/-(wal|shm)$/.test(f))
        .sort();
      expect(files).toEqual([`${NOW}.sqlite`, `${name}.sqlite`].sort());
      expect(path.basename(now.storage.location)).toBe(`${NOW}.sqlite`);
    },
    120_000
  );
});
