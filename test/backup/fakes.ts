/**
 * Stand-ins for the other side, until both are there: KERN-A tests its service
 * with `FakeSide`, KERN-S its start with `fakeCore`. Becomes
 * test/backup/fakes.ts. Nothing here is real: no Homey, no battery, no file.
 */
import type {
  AtStart,
  ChangeSide,
  CoreSide,
  OwnDevice,
  Ready,
  Service,
} from '../../lib/backup/inside';
import type { BackupTodo } from '../../lib/backup/types';

/** What was asked of the side, in order; the answers can be set from a test. */
export class FakeSide implements ChangeSide {
  readonly asked: string[] = [];
  steersNow: ReturnType<ChangeSide['steers']> = null;
  devices: OwnDevice[] = [];
  readyWith: Ready | null = null;
  seenNow: ReturnType<ChangeSide['view']> = {
    waiting: null,
    result: null,
    previous: null,
  };
  link: ChangeSide['link'] = (then, now) => ({
    ids: new Map(),
    own: then.map(o => ({
      id: o.id,
      name: o.name,
      kind: o.kind,
      state: now.some(n => n.id === o.id) ? 'same' : 'missing',
    })),
  });

  constructor(private readonly now: () => number) {}

  steers(): ReturnType<ChangeSide['steers']> {
    return this.steersNow;
  }
  own(): OwnDevice[] {
    return this.devices;
  }
  ready(r: Ready): number {
    this.asked.push('ready');
    this.readyWith = r;
    const untilMs = this.now() + 3_600_000;
    this.seenNow = { ...this.seenNow, waiting: { kind: 'take', untilMs } };
    return untilMs;
  }
  undo(): number | null {
    this.asked.push('undo');
    if (this.seenNow.previous === null || this.steersNow !== null) return null;
    const untilMs = this.now() + 3_600_000;
    this.seenNow = { ...this.seenNow, waiting: { kind: 'undo', untilMs } };
    return untilMs;
  }
  drop(late: boolean): void {
    this.asked.push(late ? 'late' : 'drop');
    this.seenNow = { ...this.seenNow, waiting: null };
  }
  forget(): void {
    this.asked.push('forget');
    this.seenNow = { ...this.seenNow, previous: null };
  }
  view(): ReturnType<ChangeSide['view']> {
    return this.seenNow;
  }
  line(): ReturnType<ChangeSide['line']> {
    const { waiting } = this.seenNow;
    return waiting === null
      ? null
      : { k: 'restart', of: waiting.kind, untilMs: waiting.untilMs };
  }
  self(): Promise<boolean> {
    this.asked.push('self');
    return Promise.resolve(this.steersNow === null);
  }
  limits(): Promise<boolean> {
    this.asked.push('limits');
    return Promise.resolve(this.steersNow === null);
  }
  done(k: BackupTodo['k']): void {
    this.asked.push(`done ${k}`);
  }
  seen(): void {
    this.asked.push('seen');
    this.seenNow = { ...this.seenNow, result: null };
  }
}

/** A merge that does nothing and settings that change nothing. */
export const fakeCore: CoreSide = {
  merge: () =>
    Promise.resolve({
      did: 'merged',
      first: { joinS: null, oldRows: 0, backTo: null },
      firstDay: null,
      hole: null,
    }),
  settingsAfter: i => ({
    set: { ...(i.choice === 'backup' ? i.back : {}), liveByPage: true },
    unset: [],
    unrecorded: [],
    planned: null,
  }),
  sumOf: () => ({ days: 0, kwh: 0, eur: null }),
  daysLeft: () => 0,
  KEEP: [],
  RUN: [],
};

/** app.ts without a back-up: the start changes nothing. */
export const noStart: AtStart = () => Promise.resolve('nothing');
/** api.ts of an app that is still starting. */
export const startingService: Pick<Service, 'view'> = {
  view: () => ({
    can: 'starting',
    now: null,
    last: null,
    steers: null,
    job: null,
    result: null,
    previous: null,
    cost: null,
  }),
};
