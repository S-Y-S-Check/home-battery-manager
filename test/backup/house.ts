import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SqliteStorage, type SqliteModule } from '../../lib/db/sqlite-storage';
import { Recorder } from '../../lib/recorder/recorder';
import type { Selection } from '../../lib/recorder/selection';
import { Summarizer } from '../../lib/recorder/summarizer';
import type {
  CapabilitySnapshot,
  DeviceSnapshot,
} from '../../lib/webapi/devices';

/**
 * A made-up house, minute by minute, recorded and summarised by the app's own
 * recorder and summarizer: what a back-up is made of and put back into. The
 * same seed gives the same house, whoever looks and however often.
 */

export const ZONE = 'Europe/Amsterdam';
export const sqlite = process.getBuiltinModule(
  'node:sqlite'
) as unknown as SqliteModule;

/** 0..1, the same for the same words. */
export function chance(...words: Array<string | number>): number {
  let h = 2166136261;
  for (const c of words.join('|')) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** The meters of the house count from here on. */
const BEGIN = 1_790_000_000;
/** The battery of the app before and after it was paired again. */
export const OLD_BATTERY = 'own-bat';
export const NEW_BATTERY = 'new-bat';

type Look = (id: string, t: number, pairedAt: number) => DeviceSnapshot | null;

export function house(seed: number | string): Look {
  const R = (...a: Array<string | number>): number => chance(seed, ...a);
  const kwh = (s: number, rate: number): number =>
    Math.round((s / 3600) * rate * 1000) / 1000;
  type Cap = [string, unknown, string | null];
  const device = (
    id: string,
    name: string,
    t: number,
    caps: Cap[]
  ): DeviceSnapshot => ({
    id,
    name,
    zoneId: null,
    className: 'other',
    driverId: 'driver',
    // Now and then it cannot be reached for two hours.
    available:
      R('away', id.replace('new-', 'own-'), Math.floor(t / 7200)) >= 0.05,
    capabilities: Object.fromEntries(
      caps.map(([cap, value, units]) => [
        cap,
        {
          id: cap,
          type: typeof value as CapabilitySnapshot['type'],
          title: cap,
          units,
          value,
          getable: true,
          lastUpdated: null,
        },
      ])
    ),
  });
  return (id, t, pairedAt) => {
    const m = Math.floor(t / 60);
    switch (id) {
      case 'p1':
        return device(id, 'P1', t, [
          ['measure_power', Math.round(3000 * R('p', m) - 800), 'W'],
          ['meter_power.imported', kwh(t - BEGIN, 0.5 + 0.2 * R('r')), 'kWh'],
        ]);
      case OLD_BATTERY:
      case NEW_BATTERY:
        return device(id, 'S2400', t, [
          [
            'measure_power',
            Math.round(1000 * R('b', Math.floor(m / 7))) - 500,
            'W',
          ],
          ['measure_battery', Math.round(50 + 40 * Math.sin(t / 20_000)), '%'],
          // Paired again: it counts from 0.
          ['meter_power.charged', kwh(t - (pairedAt || BEGIN), 0.3), 'kWh'],
          [
            'target_power_mode',
            R('mode', Math.floor(m / 50)) < 0.5 ? 'self' : 'homey',
            null,
          ],
        ]);
      case 'plug':
        return device(id, 'Washing machine', t, [
          ['measure_power', R('w', Math.floor(m / 30)) < 0.2 ? 1900 : 0.6, 'W'],
          ['onoff', R('o', Math.floor(m / 90)) < 0.5, null],
        ]);
      case 'other-meter':
        return device(id, 'Another meter', t, [
          ['measure_power', Math.round(2000 * R('q', m)), 'W'],
        ]);
      default:
        return null;
    }
  };
}

export type Ticks = Record<string, string[]>;
const BATTERY = [
  'measure_power',
  'measure_battery',
  'meter_power.charged',
  'target_power_mode',
];
export const TICKED: Ticks = {
  p1: ['measure_power', 'meter_power.imported'],
  [OLD_BATTERY]: BATTERY,
  plug: ['measure_power', 'onoff'],
};
/** The clean installation: the same, in another order, the battery anew. */
export const CLEAN: Ticks = {
  plug: TICKED.plug!,
  [NEW_BATTERY]: BATTERY,
  p1: TICKED.p1!,
};
/** The user chose another meter there. */
export const OTHER: Ticks = {
  'other-meter': ['measure_power'],
  [NEW_BATTERY]: BATTERY.slice(0, 2),
};
const chosen = (ticks: Ticks): Selection => ({
  devices: Object.fromEntries(
    Object.entries(ticks).map(([id, caps]) => [id, { name: id, caps }])
  ),
});

export interface LiveOpts {
  /** When the battery was paired again (epoch s); 0: never. */
  pairedAt?: number;
  /** Without the app's own values: how the very first databases can be. */
  bare?: boolean;
}

/** The app from its start on, a minute at a time, 5 s after it. */
export class App {
  private at: number;
  /** The minute that comes next. */
  private next: number;
  private begun = false;
  private readonly recorder: Recorder;
  private readonly summarizer: Summarizer;

  constructor(
    storage: SqliteStorage,
    look: Look,
    ticks: Ticks,
    /** When it is started (epoch s). */
    from: number,
    { pairedAt = 0, bare = false }: LiveOpts = {}
  ) {
    this.at = from;
    this.next = Math.ceil(from / 60) * 60;
    const selection = chosen(ticks);
    this.recorder = new Recorder({
      storage,
      readDevice: async id => look(id, this.at, pairedAt),
      selection: () => selection,
      enabled: () => true,
      internal: () =>
        bare
          ? []
          : [{ name: 'heap_used_mb', title: 'Heap', units: 'MB', value: 40 }],
      scheduler: {
        now: () => this.at * 1000,
        setTimeout: () => 0,
        clearTimeout: () => {},
      },
      log: () => {},
      error: (...x) => {
        throw new Error(`recorder: ${x.join(' ')}`);
      },
    });
    this.summarizer = new Summarizer(storage, () => ZONE);
  }

  /** Goes on until `to` (epoch s). */
  async until(to: number): Promise<void> {
    for (; this.next + 5 <= to; this.next += 60) {
      this.at = this.next + 5;
      await this.recorder.tick();
      // The app asks every minute; there is only something new after a quarter.
      if (this.begun && this.next % 900 !== 0) continue;
      this.begun = true;
      this.summarizer.run(this.at);
    }
  }
}

/** The app started at `from` and gone at `to` (epoch s). */
export const live = (
  storage: SqliteStorage,
  look: Look,
  ticks: Ticks,
  from: number,
  to: number,
  opts: LiveOpts = {}
): Promise<void> => new App(storage, look, ticks, from, opts).until(to);

/** A folder of its own for every case, gone after it. */
export class Shelf {
  readonly dir = mkdtempSync(path.join(tmpdir(), 'hbm-back-'));
  private readonly open: SqliteStorage[] = [];

  at(name: string): string {
    return path.join(this.dir, `${name}.sqlite`);
  }
  db(name: string): SqliteStorage {
    const storage = new SqliteStorage(sqlite, this.at(name));
    storage.connection().exec('PRAGMA synchronous=OFF');
    this.open.push(storage);
    return storage;
  }
  /** By its file, for one that was closed. */
  reopen(file: string): SqliteStorage {
    return this.db(path.basename(file, '.sqlite'));
  }
  /** The file as it is now, also of a database that is open. */
  copy(storage: SqliteStorage, name: string): string {
    const db = storage.connection();
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    copyFileSync(
      this.at(storage.location.replace('.sqlite', '')),
      this.at(name)
    );
    return this.at(name);
  }
  clear(): void {
    for (const storage of this.open) {
      try {
        storage.close();
      } catch {
        // closed already
      }
    }
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/**
 * The tables as 0.2.0 made them (30-11-2026): without Homey's own history, and
 * without the index that came with 0.6.9. The app adds both when it opens it.
 */
export function oldShape(file: string): void {
  const all =
    'ts INTEGER NOT NULL, signal_id INTEGER NOT NULL, n INTEGER NOT NULL, ' +
    'mean REAL, min REAL, max REAL, first REAL, last REAL, delta REAL, rise REAL, ' +
    'PRIMARY KEY (ts, signal_id)';
  const db = new sqlite.DatabaseSync(file);
  db.exec(`
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS signal (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  device_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  device_name TEXT NOT NULL,
  title TEXT NOT NULL,
  units TEXT,
  kind TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS minute (ts INTEGER PRIMARY KEY, ok INTEGER NOT NULL, failed INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS raw (
  ts INTEGER NOT NULL, signal_id INTEGER NOT NULL, value REAL,
  PRIMARY KEY (ts, signal_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS quarter (${all}) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS hour (${all}) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS day (${all}) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS context (ts INTEGER NOT NULL, source TEXT NOT NULL, key TEXT NOT NULL, value TEXT);
CREATE INDEX IF NOT EXISTS context_ts ON context (ts);
CREATE TABLE IF NOT EXISTS event (ts INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, data TEXT);
CREATE INDEX IF NOT EXISTS event_ts ON event (ts);
INSERT INTO meta VALUES ('schema_version', '1');
`);
  db.close();
}
