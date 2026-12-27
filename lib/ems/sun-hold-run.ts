import type { ExecState } from './exec';
import type { MetaStore } from './grid-failover';
import {
  readSun,
  SUN_AWAY_MS,
  SUN_IDLE,
  SUN_NOTHING_KEPT,
  SUN_PLUG_TELL_MS,
  sunEnds,
  sunOver,
  sunPlugBlind,
  sunStep,
  sunText,
  sunWrote,
  type SunDay,
  type SunEnd,
  type SunKept,
  type SunLook,
  type SunPhase,
  type SunRow,
  type SunStep,
} from './sun-hold';

/**
 * 0.6.7 (M8): keeps the state of `sun-hold.ts`, also over a restart (the
 * meta table), and says how a plan run must see a battery that is on
 * self-consumption for the sun. One for the app: Live and Schaduw share it.
 *
 * With the option off and nothing going on it reads the table once and
 * writes nothing.
 */

export const SUN_HOLD_META = 'sunHold';
/** Counters alone are kept at most this often. */
const KEEP_EVERY_MS = 5 * 60_000;
/** The message about a plug that hangs, at most this often. */
const TELL_EVERY_MS = 6 * 60 * 60_000;

/** For the page (`status.steer.sun`). */
export interface SunView {
  /** The option is switched on. */
  on: boolean;
  /** More than one battery: it is not used. */
  blocked: boolean;
  phase: SunPhase;
  /** On paper (Schaduw). */
  paper: boolean;
  sinceMs: number | null;
  /** Switches in the last hour. */
  hour: number;
  rows: SunRow[];
  days: SunDay[];
}

export interface SunRunDeps {
  store: () => MetaStore | null;
  error: (...args: unknown[]) => void;
}

export class SunHoldRun {
  private kept: SunKept | null = null;
  private text: string | null = null;
  private keptMs = 0;
  private plugToldMs: number | null = null;

  constructor(private readonly deps: SunRunDeps) {}

  /** What was kept, read once; nothing while the database still opens. */
  private get(): SunKept {
    if (this.kept !== null) return this.kept;
    try {
      const store = this.deps.store();
      if (store === null) return SUN_NOTHING_KEPT;
      this.text = store.getMeta(SUN_HOLD_META);
      this.kept = readSun(this.text);
    } catch (error) {
      this.deps.error('Sun while holding not read:', error);
      return SUN_NOTHING_KEPT;
    }
    return this.kept;
  }

  private put(next: SunKept, nowMs: number, now = false): void {
    const phase = this.get().st.phase;
    this.kept = next;
    const quiet = !now && next.st.phase === 'idle' && phase === 'idle';
    if (quiet && Math.abs(nowMs - this.keptMs) < KEEP_EVERY_MS) return;
    const text = sunText(next);
    if (text === this.text) return;
    try {
      const store = this.deps.store();
      if (store === null) return;
      store.setMeta(SUN_HOLD_META, text);
      this.text = text;
      this.keptMs = nowMs;
    } catch (error) {
      // The rule goes on from memory; only a restart would not know.
      this.deps.error('Sun while holding not kept:', error);
    }
  }

  phase(paper = false): SunPhase {
    const s = this.get().st;
    return (s.p === 1) === paper ? s.phase : 'idle';
  }

  /** Something goes on, in Live or on paper. */
  busy(): boolean {
    return this.get().st.phase !== 'idle';
  }

  /** The first plan run after a start: was the app away too long? */
  stale(nowMs: number): boolean {
    const { lastMs } = this.get().st;
    return lastMs === null || nowMs - lastMs > SUN_AWAY_MS || lastMs > nowMs;
  }

  /** The look of every minute did not come for minutes. */
  blind(nowMs: number): boolean {
    return nowMs - (this.get().st.lastMs ?? 0) > KEEP_EVERY_MS;
  }

  /** When self-consumption was written, or the last hold (for reading back). */
  commandMs(): number | null {
    const s = this.get().st;
    return s.phase === 'on' ? s.startMs : s.sentMs;
  }

  /**
   * In the hold after the sun: the socket still has a value from before the
   * battery stood still, so it says nothing about that hold. The charge
   * does (`sunPlugBlind`).
   */
  oldPlug(
    socketW: number | null,
    ownW: number,
    nowMs: number,
    soc: number | null
  ): boolean {
    return sunPlugBlind(this.get().st, { nowMs, socketW, ownW, soc });
  }

  /**
   * The socket shows an old value (`oldPlug`): must that be said now? Then
   * since when the battery has to hold.
   */
  tellPlug(nowMs: number): number | null {
    const { endMs } = this.get().st;
    if (endMs === null || nowMs - endMs < SUN_PLUG_TELL_MS) return null;
    const told = this.plugToldMs;
    if (told !== null && Math.abs(nowMs - told) < TELL_EVERY_MS) return null;
    this.plugToldMs = nowMs;
    return endMs;
  }

  /** One look. What it asks for is kept before the caller writes it. */
  look(l: SunLook, paper = false): Pick<SunStep, 'act' | 'tell'> {
    const was = this.get();
    // Not read yet: something may be going on.
    if (this.kept === null) return { act: 'none', tell: null };
    const from: SunKept =
      was.st.phase === 'idle' && (was.st.p === 1) !== paper
        ? {
            ...was,
            st: { ...SUN_IDLE, at: was.st.at, ...(paper ? { p: 1 } : {}) },
          }
        : was;
    const r = sunStep(from, l);
    this.put(r.kept, l.nowMs, r.act !== 'none' || r.tell !== null);
    return { act: r.act, tell: r.tell };
  }

  wrote(act: 'on' | 'back', ok: boolean, sentMs: number, nowMs: number): void {
    this.put(sunWrote(this.get(), act, ok, sentMs, nowMs), nowMs, true);
  }

  /** Over: another command has the battery, or nobody steers it. */
  over(why: SunEnd, nowMs: number): void {
    if (this.busy()) this.put(sunOver(this.get(), why, nowMs), nowMs, true);
  }

  /**
   * A plan run writes the hold itself (`ok` null: it did not write); the
   * looks after it see to it that the battery does.
   */
  holdAgain(why: SunEnd, ok: boolean, sentMs: number, nowMs: number): void {
    const was = this.get();
    const back =
      was.st.phase === 'back' && !was.st.asking
        ? was
        : sunEnds(was, why, nowMs);
    this.put(sunWrote(back, 'back', ok, sentMs, nowMs), nowMs, true);
  }

  /** Too long ago to go on with: it must hold, and nothing was written yet. */
  expire(nowMs: number): void {
    this.put(sunEnds(this.get(), 'restart', nowMs), nowMs, true);
  }

  /** Its switches of the last hour (`peak-shave.ts` counts with them). */
  switches(nowMs: number): number {
    return this.get().st.at.filter(t => nowMs - t < 3_600_000).length;
  }

  view(on: boolean, blocked: boolean, nowMs: number): SunView | null {
    const k = this.get();
    if (!on && k.st.phase === 'idle' && k.rows.length === 0) return null;
    return {
      on,
      blocked,
      phase: k.st.phase,
      paper: k.st.p === 1,
      sinceMs: k.st.phase === 'on' ? k.st.startMs : null,
      hour: k.st.at.filter(t => nowMs - t < 3_600_000).length,
      rows: k.rows,
      days: k.days,
    };
  }
}

/**
 * The guard judges the battery by what it was told: self-consumption, while
 * the execution's own decision stays "hold".
 */
export const sunExec = (s: ExecState): ExecState => ({
  ...s,
  mode: 'device',
  sp: 0,
});

/** The decision is the plan's own hold, nothing in its way. */
export const sunHolds = (s: ExecState): boolean =>
  s.mode === 'homey' && Number(s.sp) === 0 && s.a === 'HOLD' && s.why !== 'Z';
