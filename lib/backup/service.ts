import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { SqliteStorage } from '../db/sqlite-storage';
import { localDate, localTimestamp, QUARTER_S, quarterStart } from '../db/time';
import type { Storage } from '../db/types';
import { inUse, readBatterySettings } from '../ems/battery-set-read';
import { describeError } from '../logger';
import { withTimeLimit } from '../time-limit';
import { clampRetentionDays } from '../recorder/summarizer';
import { asked } from './ask';
import { metersOf, plugChecks } from './care';
import {
  BackupError,
  checkFile,
  checkHere,
  type Checked,
  fileName,
  type Head,
  HEAD_BYTES,
  homeyCode,
  Intake,
  type Made,
  makeBackup,
  partOf,
  prepare,
  readHead,
  removeTemp,
  spanOf,
  toDisk,
  translated,
} from './file';
import type {
  FileLabel,
  Kept,
  OwnDevice,
  Service,
  ServiceDeps,
} from './inside';
import { daySums, totalOf } from './lists';
import { type Look, lookAt, merge, sinceOf, sqliteModule } from './merge';
import { Meter } from './meter';
import type {
  BackupAsk,
  BackupCost,
  BackupFault,
  BackupFound,
  BackupGot,
  BackupJob,
  BackupLine,
  BackupOwn,
  BackupPart,
  BackupSpan,
  BackupView,
} from './types';

/**
 * 0.7.2: the jobs of the back-up: making one, handing it over in parts, taking
 * one in, checking it, and putting its days together with those of now. One job
 * at a time; every question is answered at once and the work goes on behind it.
 *
 * All of it happens in the app that may be steering a battery meanwhile, so it
 * rests far more than it works, and longer after every warning of Homey. At the
 * third it stops: a Homey that ends the app leaves the battery on its last
 * order. Until the user starts the app again nothing of it has changed.
 */

const MIN_MS = 60_000;
/** So often Homey is asked for the numbers of the devices: half a minute. */
const OWN_TRIES = 300;
/** Made, checked or ready: it stays so long (ms). */
const STAYS_MS = 60 * MIN_MS;
/** A rest after WORK_MS of work (ms): at first, and after each warning. */
const RESTS_MS = [100, 225, 475] as const;
/** Homey keeps this much for itself (bytes). */
const SPARE_BYTES = 500_000_000;
/** One answer with a part of the file (bytes). */
const PART_BYTES = 512 * 1024;
/** The pack is a quarter of the database; a little more to be sure. */
const PACKED = 0.35;
/** So long the app waits for an answer of Homey (ms). */
const ANSWER_MS = 5000;
/** The last back-up that was found good (setting). */
const LAST_KEY = 'backupLast';

type Row = Record<string, unknown>;
const isObj = (x: unknown): x is Row =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/** The job was stopped by the user: no fault. */
class Stopped extends Error {}

interface Job {
  readonly id: string;
  readonly kind: 'make' | 'take';
  step: BackupJob['step'];
  pct: number | null;
  /** Stopped: what still runs ends at its next breath. */
  gone: boolean;
  running: boolean;
  meter?: Meter;
  /** Warnings of Homey since it began, and as far as Homey counted. */
  warned: number;
  level: number;
  fault?: BackupFault;
  /** After this it goes away (ms). */
  untilMs: number;
  made?: Made;
  /** Of the file that was chosen, as soon as it can be read. */
  label?: FileLabel;
  intake?: Intake;
  /** Live was on when the file was chosen. */
  live: boolean;
  /** What the user said of a plug of then; null: none of them. */
  said: Map<string, string | null>;
  checked?: Checked;
  look?: Look;
}

export interface ServiceExtras {
  /** Free on the disk (bytes); null: not known. */
  free?: () => Promise<number | null>;
  /** SQLite can copy an open database here. */
  canCopy?: () => boolean;
}

/** Without a database that is open there is nothing to tell. */
const NOTHING: Omit<BackupView, 'can'> = {
  now: null,
  last: null,
  steers: null,
  job: null,
  result: null,
  previous: null,
  cost: null,
};

export class BackupService implements Service {
  private job: Job | null = null;
  private cost: BackupCost | null = null;
  /** When the last one was made; until its file was found good. */
  private made: string | null = null;
  /** The days of now, worked out at most once a minute. */
  private span: { atMs: number; value: BackupSpan | null } | null = null;

  constructor(
    private readonly d: ServiceDeps,
    private readonly x: ServiceExtras = {}
  ) {}

  // ------------------------------------------------------------ what there is

  private can(): BackupView['can'] {
    const storage = this.d.storage();
    if (storage === undefined) return 'starting';
    let copies = false;
    try {
      copies =
        this.x.canCopy?.() ?? typeof sqliteModule().backup === 'function';
    } catch {
      // no SQLite at all
    }
    if (!copies) return 'old_homey';
    return storage?.kind === 'sqlite' ? 'yes' : 'no_data';
  }

  /** The database of the app; only when `can` says yes. */
  private sqlite(): SqliteStorage {
    return this.d.storage() as Storage as SqliteStorage;
  }

  private nowS(): number {
    return Math.floor(this.d.now() / 1000);
  }

  private clock(ms: number): string {
    return localTimestamp(Math.floor(ms / 1000), this.d.zone()).slice(0, 16);
  }

  private days(): BackupSpan | null {
    const atMs = this.d.now();
    if (this.span === null || Math.abs(atMs - this.span.atMs) >= MIN_MS) {
      const db = this.sqlite().connection();
      this.span = { atMs, value: spanOf(db, this.d.zone(), this.nowS()) };
    }
    return this.span.value;
  }

  view(): BackupView {
    const can = this.can();
    if (can !== 'yes') return { ...NOTHING, can };
    this.expire();
    const { side } = this.d;
    const { waiting, result, previous } = side.view();
    const last = this.d.settings.get(LAST_KEY);
    return {
      can,
      now: this.days(),
      last: isObj(last) ? (last as unknown as BackupView['last']) : null,
      steers: side.steers(),
      job: this.jobNow(waiting),
      result,
      previous,
      cost: this.cost,
      ...(this.made === null ? {} : { made: this.made }),
    };
  }

  line(): BackupLine | null {
    return this.d.side.line();
  }

  private jobNow(
    waiting: ReturnType<ServiceDeps['side']['view']>['waiting']
  ): BackupJob | null {
    const { job } = this;
    if (job === null) {
      // The app was started again and has not changed over yet, or the way back
      // is ready.
      return waiting === null
        ? null
        : {
            id: `${waiting.untilMs}`.padStart(32, '0'),
            kind: waiting.kind,
            step: 'ready',
            pct: 100,
            untilMs: waiting.untilMs,
          };
    }
    const { id, kind, step, made, label, intake, fault } = job;
    const madeAt =
      label === undefined ? {} : { madeAt: this.clock(label.madeMs) };
    if (fault !== undefined)
      return { id, kind, step, pct: null, ...madeAt, fault };
    const comes = step === 'receive' && intake !== undefined;
    const pct = comes ? Math.floor((100 * intake.got) / intake.size) : job.pct;
    const found = this.foundIn(job);
    const stays = ['made', 'checked', 'ready'].includes(step);
    return {
      id,
      kind,
      step,
      pct,
      ...(job.level > 0 ? { slow: true as const } : {}),
      ...(made === undefined
        ? {}
        : {
            file: {
              name: fileName(made.label),
              size: made.size,
              span: made.label.span,
            },
          }),
      ...(comes ? { got: intake.got, size: intake.size } : {}),
      ...madeAt,
      ...(found === undefined ? {} : { found }),
      ...(stays ? { untilMs: job.untilMs } : {}),
    };
  }

  private foundIn(job: Job): BackupFound | undefined {
    if (job.checked === undefined || job.look === undefined) return undefined;
    const { label } = job.checked.inside;
    const { adds, hole } = job.look;
    const madeS = Math.floor(label.madeMs / 1000);
    const waitMs = (quarterStart(madeS) + QUARTER_S) * 1000 - this.d.now();
    return {
      madeAt: this.clock(label.madeMs),
      version: label.v,
      span: label.span,
      ...(job.intake?.head.later === true ? { later: true as const } : {}),
      adds,
      hole,
      own: this.linked(job).own,
      waitMs: adds && waitMs > 0 ? waitMs : null,
      drops: adds ? (this.d.side.view().previous?.at ?? null) : null,
    };
  }

  /** Which device of then is which one of now, as Homey has them now. */
  private linked(job: Job): { ids: Map<string, string>; own: BackupOwn[] } {
    const { inside } = job.checked!;
    const { side } = this.d;
    const at = new Set(metersOf(inside.settings).map(m => m.meter.deviceId));
    return side.link(inside.own, side.own(), job.said, at);
  }

  // ---------------------------------------------------------- the one question

  async ask(body: unknown): Promise<BackupView> {
    const a = asked(body);
    if (a === null || this.can() !== 'yes') return this.view();
    this.expire();
    const { side } = this.d;
    const { job } = this;
    switch (a.do) {
      case 'make':
        if (this.busy()) return { ...this.view(), no: 'busy' };
        if (this.days() !== null) this.make();
        break;
      case 'take':
        return this.take(a);
      case 'look':
        // "None of them" is asked again: the right one may be there now.
        for (const [old, to] of job?.said ?? []) {
          if (to === null) job!.said.delete(old);
        }
        break;
      case 'link':
      case 'ask':
        if (job?.step === 'checked' && this.isPlug(job, a.old)) {
          if (a.do === 'ask') job.said.delete(a.old);
          else if (a.to === null || side.own().some(d => d.id === a.to)) {
            job.said.set(a.old, a.to);
          }
        }
        break;
      case 'merge':
        if (job?.step === 'checked') {
          const may = this.may(this.foundIn(job)!, a.without === true);
          if (may) this.bring(job, a.settings);
        }
        break;
      case 'undo':
        if (this.busy()) return { ...this.view(), no: 'busy' };
        await this.stop();
        side.undo();
        break;
      case 'stop':
        await this.stop();
        break;
      case 'forget':
        if (this.busy()) return { ...this.view(), no: 'busy' };
        side.forget();
        break;
      case 'self':
        await side.self();
        break;
      case 'limits':
        await side.limits();
        break;
      case 'done':
        side.done(a.k);
        break;
      case 'seen':
        if (job?.fault !== undefined) await this.stop();
        else side.seen();
        break;
    }
    return this.view();
  }

  /** Somebody is at work with it, on this screen or on another one. */
  private busy(): boolean {
    return (
      (this.job !== null && this.job.fault === undefined) ||
      this.d.side.view().waiting !== null
    );
  }

  private isPlug(job: Job, old: string): boolean {
    return (
      job.checked?.inside.own.some(o => o.id === old && o.kind === 'plug') ??
      false
    );
  }

  /** [S] May it begin? The page shows the same things, one by one. */
  private may(found: BackupFound, without: boolean): boolean {
    return (
      found.adds &&
      found.waitMs === null &&
      this.d.side.steers() === null &&
      found.own.every(
        o =>
          o.must !== true &&
          o.state !== 'ask' &&
          (o.state !== 'missing' || without)
      )
    );
  }

  // --------------------------------------------------------------- one at a time

  private begin(kind: Job['kind'], step: Job['step']): Job {
    const job: Job = {
      id: randomBytes(16).toString('hex'),
      kind,
      step,
      pct: null,
      gone: false,
      running: false,
      warned: 0,
      level: 0,
      untilMs: this.d.now() + STAYS_MS,
      live: this.d.settings.get('emsMode') === 'live',
      said: new Map(),
    };
    this.job = job;
    this.watch(job);
    return job;
  }

  /** It stays for an hour from now on. */
  private stays(job: Job, step: Job['step'], untilMs?: number): void {
    job.step = step;
    job.pct = step === 'checked' ? null : 100;
    job.untilMs = untilMs ?? this.d.now() + STAYS_MS;
  }

  /** What nobody looks at any more goes away in time as well. */
  private watch(job: Job): void {
    this.d.later(
      () => {
        try {
          this.expire();
        } catch (error) {
          this.d.error('Back-up:', describeError(error));
        }
        if (this.job === job) this.watch(job);
      },
      Math.max(MIN_MS, job.untilMs - this.d.now() + 1000)
    );
  }

  /** What was not used in time goes away. */
  private expire(): void {
    const nowMs = this.d.now();
    const { job } = this;
    if (job !== null && !job.running && nowMs > job.untilMs) {
      this.job = null;
      void this.drop(job);
    }
    const { waiting } = this.d.side.view();
    if (waiting !== null && nowMs > waiting.untilMs) this.d.side.drop(true);
  }

  private async drop(job: Job): Promise<void> {
    job.gone = true;
    // What still runs has the files open: they go away when it ends.
    if (job.running) return;
    await job.intake?.drop();
    if (job.made !== undefined) {
      await removeTemp(job.made.file.replace(/\.pack$/, ''));
    }
  }

  /** Away with it, and with what waits for a start of the app. */
  private async stop(): Promise<void> {
    const { job } = this;
    this.job = null;
    if (this.d.side.view().waiting !== null) this.d.side.drop(false);
    if (job !== null) await this.drop(job);
  }

  /** app.ts: Homey says that the app uses too much, of either kind. */
  warned(_kind: 'memory' | 'cpu', count: number | null): void {
    const { job } = this;
    if (job === null || !job.running) return;
    job.warned += 1;
    job.level = Math.max(job.level, job.warned, count ?? 0);
  }

  private readonly breathe = async (job: Job): Promise<void> => {
    job.meter?.look();
    await new Promise<void>(resolve => {
      this.d.later(resolve, RESTS_MS[Math.min(job.level, 2)]!);
    });
    if (job.gone) throw new Stopped();
    if (job.level >= 3) throw new BackupError({ code: 'homey_busy' });
  };

  /**
   * The work behind an answer. Whatever goes wrong becomes a fault of the job,
   * and its files go away: nothing of the app has changed.
   */
  private run(
    job: Job,
    kind: BackupCost['kind'],
    work: () => Promise<void>
  ): void {
    job.running = true;
    job.warned = 0;
    job.level = 0;
    const meter = new Meter();
    job.meter = meter;
    let end = 'done';
    void work()
      .catch((error: unknown) => {
        if (error instanceof Stopped || job.gone) {
          end = 'stopped';
          return;
        }
        this.wrong(job, this.faultOf(error, kind));
        end = job.fault!.code;
        this.d.error(`Back-up (${kind}) failed:`, describeError(error));
      })
      .then(async () => {
        job.running = false;
        const cost = meter.stop(kind, job.warned);
        this.cost = cost;
        // Its files first, whatever goes wrong with the note.
        if (job.gone || job.fault !== undefined) await this.drop(job);
        this.d.noteEvent(
          `back-up, ${kind}: ${end}; ${cost.tookS} s, ${cost.cpuS} s at work, highest memory ${cost.topMb} MB, longest standstill ${cost.stillMs} ms, ${job.warned} warning(s)`,
          { ...cost, end }
        );
      })
      .catch((error: unknown) => {
        this.d.error('Back-up:', describeError(error));
      });
  }

  /** The page says what is wrong until the user has read it. */
  private wrong(job: Job, fault: BackupFault): void {
    job.fault = fault;
    job.untilMs = this.d.now() + STAYS_MS;
  }

  private faultOf(error: unknown, kind: BackupCost['kind']): BackupFault {
    if (error instanceof BackupError) {
      // Of a file that is made only the database itself can be damaged.
      const own = kind === 'make' && error.fault.code === 'damaged';
      return own ? { code: 'make_failed' } : error.fault;
    }
    const { code, errcode } = error as { code?: unknown; errcode?: unknown };
    // The disk was full, for a file or for SQLite.
    if (code === 'ENOSPC' || errcode === 13) {
      return {
        code: 'no_room',
        needMb: Math.ceil(SPARE_BYTES / 1e6),
        freeMb: 0,
      };
    }
    return {
      code:
        kind === 'make'
          ? 'make_failed'
          : kind === 'check'
            ? 'damaged'
            : 'merge_failed',
    };
  }

  // -------------------------------------------------------------------- the disk

  private nowFile(): string {
    return path.join(this.d.dir, this.sqlite().location);
  }

  private async sizeOfNow(): Promise<number> {
    const file = this.nowFile();
    const sizes = [file, `${file}-wal`].map(async name =>
      fs.stat(name).then(
        s => s.size,
        () => 0
      )
    );
    return (await Promise.all(sizes)).reduce((a, b) => a + b, 0);
  }

  /** Is there room for so much, and enough left for Homey itself? */
  private async room(bytes: number): Promise<void> {
    let free: number | null = null;
    try {
      free = this.x.free
        ? await this.x.free()
        : await fs.statfs(this.d.dir).then(s => s.bavail * s.bsize);
    } catch {
      // Not known here: then the disk itself says it.
    }
    const need = bytes + SPARE_BYTES;
    if (free === null || free >= need) return;
    throw new BackupError({
      code: 'no_room',
      needMb: Math.ceil(need / 1e6),
      freeMb: Math.floor(free / 1e6),
    });
  }

  private async homey(): Promise<string | null> {
    const id = withTimeLimit(
      () => this.d.homeyId(),
      ANSWER_MS,
      'the id of Homey'
    );
    return homeyCode(await id.catch(() => null));
  }

  /**
   * The devices of this app. Homey tells their numbers a moment after the app
   * was started; until then the side throws.
   */
  private async own(job: Job): Promise<OwnDevice[]> {
    for (let tries = OWN_TRIES; ; tries--) {
      try {
        return this.d.side.own();
      } catch (error) {
        if (tries === 0) {
          throw new BackupError({ code: 'homey_busy' }, describeError(error));
        }
        await this.breathe(job);
      }
    }
  }

  // ---------------------------------------------------------------- making one

  private make(): void {
    const job = this.begin('make', 'copy');
    this.run(job, 'make', async () => {
      await this.room((await this.sizeOfNow()) * (1 + PACKED));
      job.made = await makeBackup({
        storage: this.sqlite(),
        settings: key => this.d.settings.get(key),
        own: await this.own(job),
        dir: this.d.dir,
        version: this.d.version(),
        zone: this.d.zone(),
        homey: await this.homey(),
        now: () => this.d.now(),
        breathe: () => this.breathe(job),
        step: (step, pct) => {
          job.step = step;
          job.pct = pct;
        },
      });
      this.made = this.clock(this.d.now());
      this.stays(job, 'made');
    });
  }

  async part(id: string, at: number): Promise<BackupPart> {
    const { job } = this;
    const made = job?.id === id && job.step === 'made' ? job.made : undefined;
    if (job === null || made === undefined || !Number.isSafeInteger(at)) {
      return { id, gone: true };
    }
    // A screen that is fetching it does not lose it halfway.
    job.untilMs = Math.max(job.untilMs, this.d.now() + 5 * MIN_MS);
    try {
      const bytes = await partOf(made, at, PART_BYTES);
      return { id, at, size: made.size, b64: bytes.toString('base64') };
    } catch (error) {
      this.d.error('Back-up: no part:', describeError(error));
      return { id, gone: true };
    }
  }

  // ---------------------------------------------------------------- taking one in

  private async take(a: BackupAsk & { do: 'take' }): Promise<BackupView> {
    const first = Buffer.from(a.head, 'base64').subarray(0, HEAD_BYTES);
    let head: Head | null = null;
    let fault: BackupFault | null = null;
    try {
      head = readHead(first, a.size, this.d.version());
    } catch (error) {
      fault = this.faultOf(error, 'check');
    }
    const before = this.job;
    if (
      before?.made !== undefined &&
      before.made.label.sha256 === head?.label.sha256
    ) {
      // The one that was just made: it was saved, so that job is done.
      await this.stop();
    }
    if (
      before?.kind === 'take' &&
      before.fault === undefined &&
      before.label?.sha256 === head?.label.sha256
    ) {
      // The same file once more: it goes on where it was.
      return this.view();
    }
    if (this.busy()) return { ...this.view(), no: 'busy' };
    const job = this.begin('take', 'receive');
    if (head === null) {
      this.wrong(job, fault!);
      return this.view();
    }
    job.label = head.label;
    try {
      checkHere(head.label, {
        homey: await this.homey(),
        zone: this.d.zone(),
        nowMs: this.d.now(),
      });
      const { full, bytes } = head.label;
      await this.room(full + Math.max(bytes, await this.sizeOfNow()));
      job.intake = await Intake.open(this.d.dir, head);
      // Stopped while the disk was asked.
      if (job.gone) await this.drop(job);
    } catch (error) {
      this.d.error('Back-up: not taken in:', describeError(error));
      this.wrong(job, this.faultOf(error, 'merge'));
    }
    return this.view();
  }

  async put(body: unknown): Promise<BackupGot> {
    const { id, at, b64 } = isObj(body) ? body : {};
    const { job } = this;
    const name = typeof id === 'string' ? id : '';
    if (
      job === null ||
      job.id !== name ||
      job.intake === undefined ||
      job.fault !== undefined
    ) {
      return { id: name, got: null };
    }
    const { intake } = job;
    // The last part once more: its answer got lost.
    if (job.step !== 'receive') return { id: name, got: intake.size };
    const bytes = Buffer.from(typeof b64 === 'string' ? b64 : '', 'base64');
    // Whatever else is said than how far it is: that is the answer.
    const got = await intake.put(at as number, bytes);
    job.untilMs = this.d.now() + STAYS_MS;
    // While it was written the job may have been stopped, or the check begun.
    if (got === intake.size && job.step === 'receive' && this.job === job) {
      this.check(job, intake);
    }
    return { id: name, got };
  }

  private check(job: Job, intake: Intake): void {
    job.step = 'check';
    job.pct = 0;
    const breathe = (): Promise<void> => this.breathe(job);
    this.run(job, 'check', async () => {
      await this.room(intake.head.label.full);
      const checked = await checkFile(intake, {
        breathe,
        step: pct => {
          job.pct = Math.min(99, pct);
        },
      });
      await this.sameHomey(checked);
      await this.own(job);
      job.look = await lookAt(checked.work, this.nowFile(), {
        zone: this.d.zone(),
        nowS: this.nowS(),
        breathe,
      });
      job.checked = checked;
      const { label } = checked.inside;
      this.d.settings.set(LAST_KEY, {
        madeAt: this.clock(label.madeMs),
        span: label.span,
        size: intake.size,
      });
      this.made = null;
      this.stays(job, 'checked');
    });
  }

  /**
   * Homey does not always say which one it is. Then its other devices do: they
   * keep their numbers when this app is removed.
   */
  private async sameHomey({ inside, devices }: Checked): Promise<void> {
    if (inside.label.homey !== null && (await this.homey()) !== null) return;
    let here: ReadonlySet<string>;
    try {
      here = await withTimeLimit(
        () => this.d.deviceIds(),
        ANSWER_MS,
        'the devices'
      );
    } catch (error) {
      throw new BackupError({ code: 'homey_busy' }, describeError(error));
    }
    const own = new Set(inside.own.map(o => o.id));
    if ([...devices].some(id => !own.has(id) && here.has(id))) return;
    throw new BackupError({ code: 'other_homey' });
  }

  // --------------------------------------------------------- then and now in one

  private bring(job: Job, choice: 'backup' | 'now'): void {
    job.step = 'merge';
    job.pct = 0;
    this.run(job, 'merge', async () => {
      // Before anything else: from here on the last part has to begin.
      const nowS = this.nowS();
      const sinceS = sinceOf(this.sqlite(), nowS);
      const zone = this.d.zone();
      const breathe = (): Promise<void> => this.breathe(job);
      const { inside, work } = job.checked!;
      const { label } = inside;
      const now = this.nowFile();
      const { ids } = this.linked(job);
      await this.room(await this.sizeOfNow());

      // What the start counts again, before anything of now is in it.
      const storage = new SqliteStorage(sqliteModule(), work, 'memory');
      const days = daySums(storage);
      storage.close();
      const { settings } = this.d;
      const back = this.sameBatteries(
        translated(inside.settings, ids),
        inside.own.map(o => ({ ...o, id: ids.get(o.id) ?? o.id }))
      );
      const chosen: Kept =
        choice === 'backup'
          ? back
          : {
              roles: settings.get('roles'),
              emsBatteries: settings.get('emsBatteries'),
            };
      const repaired = [...ids.values()];
      // [S] What the plug at the battery measures has to be proved first, when
      // it is another one now or by the latest word is not there.
      const checks = plugChecks(
        chosen,
        { roles: settings.get('roles') },
        repaired
      );
      await prepare(work, {
        ids,
        checks,
        breathe,
      });
      const rawDays = Math.max(
        clampRetentionDays(back.recRawRetentionDays),
        clampRetentionDays(settings.get('recRawRetentionDays'))
      );
      const battery = this.batteryOf(chosen);
      const merged = await merge(work, now, {
        zone,
        nowS,
        sinceS: 0,
        repaired,
        rawDays,
        battery,
        settings: choice,
        safe: false,
        breathe,
        step: pct => {
          job.pct = Math.min(99, pct);
        },
      });
      if (merged.did !== 'merged') throw new Error(`it says: ${merged.did}`);
      await toDisk(work);
      await breathe();
      const madeDay = localDate(Math.floor(label.madeMs / 1000), zone);
      const before = [madeDay, merged.firstDay ?? madeDay].sort()[0]!;
      const untilMs = this.d.side.ready({
        work: path.basename(work),
        choice,
        back,
        intervene: inside.intervene,
        live: inside.live || job.live,
        own: inside.own,
        ids: [...ids],
        madeMs: label.madeMs,
        zone,
        sinceS,
        first: merged.first,
        repaired,
        rawDays,
        battery,
        span: label.span,
        hole: merged.hole,
        sum: totalOf(days, before),
        before,
      });
      this.stays(job, 'ready', untilMs);
    });
  }

  /**
   * [S] The batteries that were in use then stay the ones in use. Who never
   * chose had the first one of Homey's list; with a second one beside it now, or
   * in another order, the app would go on with a battery that nobody chose:
   * after a day without a plan that one got the orders of Live. `then`: those of
   * the back-up, in numbers of now, the one of the plan first (`own.ts`).
   */
  private sameBatteries(back: Kept, then: readonly OwnDevice[]): Kept {
    const of = (own: readonly OwnDevice[]): string[] =>
      own.filter(o => o.kind === 'battery').map(o => o.id);
    const saved = back.emsBatteries;
    const here = of(this.d.side.own());
    const used = inUse(readBatterySettings(saved, of(then))).filter(id =>
      here.includes(id)
    );
    // Whichever of them Homey names first now: that is not known here.
    const same = here.every(first => {
      const now = inUse(readBatterySettings(saved, [first, ...here]));
      return now.length === used.length && now.every(id => used.includes(id));
    });
    if (used.length === 0 || same) return back;
    const { byId } = readBatterySettings(saved, here);
    const kept = used.map(id => [id, { ...byId[id], use: true }]);
    return {
      ...back,
      emsBatteries: { order: used, byId: Object.fromEntries(kept) as unknown },
    };
  }

  /** The battery the plan is made for, by these settings; in numbers of now. */
  private batteryOf(settings: Kept): string | null {
    const here = this.d.side
      .own()
      .filter(o => o.kind === 'battery')
      .map(o => o.id);
    const { order, byId } = readBatterySettings(settings.emsBatteries, here);
    return order.find(id => byId[id]?.use === true) ?? here[0] ?? null;
  }
}
