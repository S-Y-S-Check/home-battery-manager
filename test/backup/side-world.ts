import { fileOf, type Note } from '../../lib/backup/change';
import type { Ready, StartDid, TrialSeen } from '../../lib/backup/inside';
import {
  ADDED_AT,
  OwnDevices,
  type PairedBattery,
  type PairedPlug,
} from '../../lib/backup/own';
import { BackupSide } from '../../lib/backup/side';
import type { BackupPowers } from '../../lib/backup/types';
import type { Storage } from '../../lib/db/types';
import { deviceDiagKey } from '../../lib/diag/diag-store';
import type { LiveCommand } from '../../lib/ems/steer';
import type { TextLang } from '../../lib/ems/text-lang';
import { MIN, StartWorld } from './change-world';

/**
 * 0.7.2 [S]: the app that runs after such a start (`change-world.ts`), with
 * devices of this app that can be added and taken away, and a battery that
 * writes down every order it gets.
 */
export class FakeBattery {
  tile: unknown = 'self';
  watts: unknown = 0;
  settings: Record<string, unknown> = {
    brand: 'sunpura',
    max_charge_power: 2400,
    max_discharge_power: 800,
  };
  store: Record<string, unknown> = {};
  orders: LiveCommand[] = [];
  answers: 'yes' | 'no' | 'never' = 'yes';
  /** What it says itself of the order it is on. */
  period: string | null = null;
  constructor(
    readonly dataId: string,
    readonly id: string,
    readonly name = 'Battery'
  ) {}

  paired(): PairedBattery {
    return {
      getData: () => ({ id: this.dataId }),
      getName: () => this.name,
      getSettings: () => this.settings,
      getStoreValue: k => this.store[k] ?? null,
      setStoreValue: async (k, v) => void (this.store[k] = v),
      getCapabilityValue: k =>
        k === 'target_power_mode' ? this.tile : this.watts,
      applyLiveCommand: async cmd => {
        this.orders.push(cmd);
        if (this.answers === 'never') throw new Error('no answer');
        if (this.answers === 'no') return { ok: false };
        this.tile = cmd.kind === 'self' ? cmd.mode : 'homey';
        this.watts = cmd.kind === 'self' ? 0 : cmd.watts;
        return { ok: true };
      },
      setPowers: async p => {
        if (this.answers === 'never') throw new Error('Homey says no');
        if (this.answers === 'no') return;
        this.settings.max_charge_power = Math.min(p.chargeW, this.most);
        this.settings.max_discharge_power = p.dischargeW;
      },
    };
  }
  /** What it can charge at most, whatever is asked. */
  most = Infinity;
  /** Added to Homey just now, with an empty tile. */
  added(atMs: number): this {
    this.tile = null;
    this.store[ADDED_AT] = atMs;
    return this;
  }
}

export class SideWorld {
  batteries = [new FakeBattery('SN1', 'n-bat')];
  others: Array<{ kind: 'pv' | 'p1meter' | 'plug'; id: string; name: string }> =
    [];
  side!: BackupSide;
  said: string[] = [];
  gone: Array<{ name: string; hidden?: true }> = [];
  holds = false;
  other = false;
  layer: 1 | 3 = 1;
  open = true;
  days = 0;
  lang: TextLang = 'nl';
  runs: Omit<TrialSeen, 'nowMs' | 'sqlite'> = {
    minuteMs: null,
    recording: true,
    ranMs: null,
    plan: false,
    code: null,
    off: false,
  };
  /** Writing the note goes wrong, or it is not what was written. */
  fullDb = false;
  garbled = false;
  /** How often something was written into the database. */
  writes = 0;
  /** How often Homey was asked for its devices, and whether it answers. */
  asked = 0;
  deaf = false;
  /** Which settings were read. */
  reads: string[] = [];

  constructor(readonly w: StartWorld) {}

  private storage(): Storage | null {
    if (!this.open) return null;
    const db = this.w.names.get(fileOf(this.w.name()))!;
    return {
      layer: this.layer,
      getMeta: (k: string) => db.meta.get(k) ?? null,
      setMeta: (k: string, v: string) => {
        if (this.fullDb) throw new Error('database or disk is full');
        this.writes++;
        db.meta.set(k, this.garbled ? v.slice(1) : v);
      },
      listSignals: () => [
        { deviceId: 'wash', deviceName: 'Washer' },
        { deviceId: 'dry', deviceName: 'Dryer' },
      ],
    } as unknown as Storage;
  }

  /** The app is up after a start that did this. */
  up(did: StartDid): BackupSide {
    const raw = (): unknown =>
      Object.fromEntries(
        [
          ...this.batteries.map(b => ({
            id: b.id,
            driverId: 'homey:app:nl.syscheck.ems:battery',
            name: b.name,
            data: { id: b.dataId },
          })),
          ...this.others.map(o => ({
            id: o.id,
            driverId: `homey:app:nl.syscheck.ems:${o.kind}`,
            name: o.name,
            data: { id: o.id },
          })),
        ].map(d => [d.id, d])
      );
    this.runs = { ...this.runs, minuteMs: null, ranMs: null };
    this.side = new BackupSide({
      storage: () => this.storage(),
      disk: this.w.disk(),
      settings: {
        get: k => {
          this.reads.push(k);
          return k === 'diagControlWatch' ? this.watched() : this.w.get(k);
        },
        set: (k, v) => this.w.set(k, v),
        unset: k => void this.w.live.delete(k),
      },
      now: () => this.w.now,
      zone: () => 'Europe/Amsterdam',
      lang: () => this.lang,
      core: { daysLeft: () => this.days },
      did,
      own: new OwnDevices({
        devices: kind =>
          kind === 'battery'
            ? this.batteries.map(b => b.paired())
            : this.others
                .filter(o => o.kind === kind)
                .map((o): PairedPlug => ({
                  getData: () => ({ id: o.id }),
                  getName: () => o.name,
                  getSettings: () => ({}),
                  getStoreValue: () => null,
                  backupCodes: [],
                })),
        listed: async () => {
          this.asked++;
          if (this.deaf) throw new Error('no answer');
          return raw();
        },
        inUse: () => null,
        now: () => this.w.now,
        error: () => undefined,
      }),
      holds: () => this.holds,
      other: () => this.other,
      runs: () => this.runs,
      gone: () => this.gone,
      message: async (kind, text) => void this.said.push(`${kind}: ${text}`),
      log: () => undefined,
      error: (...a) => void this.w.errors.push(a.map(String).join(' ')),
    });
    this.side.begin();
    return this.side;
  }

  /** What each battery said of itself, as the app keeps it. */
  private watched(): unknown {
    return Object.fromEntries(
      this.batteries
        .filter(b => b.period !== null)
        .map(b => [
          deviceDiagKey(b.dataId),
          {
            lastAnswerAt: new Date(this.w.now).toISOString(),
            lastFields: {
              EnergyManagement: 1,
              PowerControlPeriod1: b.period,
            },
          },
        ])
    );
  }

  /** Minutes of the running app. `well`: it records and has a plan. */
  async minutes(n: number, well = true): Promise<void> {
    for (let i = 0; i < n; i++) {
      this.w.now += MIN;
      this.runs = {
        ...this.runs,
        minuteMs: well ? this.w.now - 1000 : null,
        ranMs: this.w.now - 500,
        plan: well,
      };
      await this.side.minute();
    }
  }

  /** Stopped and started again. */
  async again(): Promise<StartDid | null> {
    this.w.now += 1000;
    const did = await this.w.start();
    if (did !== null) this.up(did);
    return did;
  }
}

/** The app after the change, still on trial. */
export async function changed(
  more: Partial<Ready> = {},
  w = new StartWorld(),
  note: Partial<Note> = {}
): Promise<SideWorld> {
  const s = new SideWorld(w.stand(more, note));
  const did = await w.start();
  if (did !== 'changed') throw new Error(`it did not change: ${did}`);
  s.up(did);
  await Promise.resolve(); // Homey tells the numbers of the devices
  await Promise.resolve();
  return s;
}

/** The lines of "Doe dit nog". */
export const kinds = (s: SideWorld): string[] =>
  s.side.view().result?.todo.map(x => x.k) ?? [];

export const powers = (chargeW: number, dischargeW: number): BackupPowers => ({
  chargeW,
  dischargeW,
});
/** Two devices of the back-up. */
export const BATTERY = {
  id: 'o-bat',
  kind: 'battery' as const,
  name: 'Home battery',
  codes: [],
  powers: powers(2400, 1100),
};
export const PLUG = {
  id: 'o-plug',
  kind: 'plug' as const,
  name: 'Kettle',
  codes: [],
};
