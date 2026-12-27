import type { LiveBattery } from '../../lib/ems/live';
import type { LiveCommand } from '../../lib/ems/steer';

/**
 * 0.5.6: a house with several batteries on ONE grid meter, at model
 * level (no protocol, no sockets), deterministic, in steps of a second.
 *
 * What a battery does in self-consumption here is a MODEL, not a
 * measurement: every `selfEveryS` seconds it changes its power by
 * `selfGain` × what the grid meter showed. One such battery brings the
 * meter to zero. Two of them on one meter each take the whole error, so
 * together they overshoot and the meter swings: the "fight" a community
 * report describes for this family of devices. The numbers (2 s, gain 1,
 * 45 s before a new mode is followed) are assumptions; the tests with this
 * model show what the app's logic does, not how a real battery behaves.
 *
 * A Master with Slaves is not known locally at all. `stack.setpoint` has
 * three variants for what a power order to the Master could mean: the
 * whole system does it together (`total`), every device does it (`each`),
 * or only the Master does (`master`).
 */

export type Fault = 'ok' | 'lost' | 'unanswered' | 'late' | 'slow';

export interface SimBatteryOptions {
  id: string;
  capKwh: number;
  socPct: number;
  minSocPct: number;
  maxSocPct?: number;
  maxChargeW: number;
  maxDischargeW: number;
  etaC: number;
  etaD: number;
  /** How long after a write the battery follows it (s). Default 45. */
  modeLagS?: number;
  /** How often it corrects on the meter (s). Default 2. */
  selfEveryS?: number;
  /** Share of the meter error it takes per correction. Default 1. */
  selfGain?: number;
  /** What happens to write number n (from 1). Default always `ok`. */
  faults?: (writeIndex: number) => Fault;
  /** A late write lands this many seconds after it was sent. Default 90. */
  lateS?: number;
  stack?: {
    devices: number;
    slaveLagS: number;
    setpoint: 'total' | 'each' | 'master';
  };
}

type Order = { kind: 'self' } | { kind: 'power'; watts: number };

export class SimBattery implements LiveBattery {
  readonly id: string;
  /** Every write the app sent, in order. */
  readonly writes: LiveCommand[] = [];
  private readonly o: Required<
    Omit<SimBatteryOptions, 'faults' | 'stack' | 'maxSocPct'>
  > &
    Pick<SimBatteryOptions, 'faults' | 'stack'> & { maxSocPct: number };
  private kwh: number;
  private tS = 0;
  private away = false;
  /** The order the battery has received (its tile). */
  private tile: Order = { kind: 'self' };
  /** The order it follows now, and those still on their way. */
  private doing: Order = { kind: 'self' };
  private pending: Array<{ atS: number; order: Order; land: boolean }> = [];
  /** AC power now (W, + = charging), Master and Slaves apart. */
  private masterW = 0;
  private slaveW = 0;
  private slaveQueue: Array<{ atS: number; w: number }> = [];
  private nextSelfS = 0;

  constructor(options: SimBatteryOptions) {
    this.id = options.id;
    this.o = {
      modeLagS: 45,
      selfEveryS: 2,
      selfGain: 1,
      lateS: 90,
      maxSocPct: 100,
      ...options,
    };
    this.kwh = (options.capKwh * this.devices * options.socPct) / 100;
  }

  private get devices(): number {
    return this.o.stack?.devices ?? 1;
  }
  private get capKwh(): number {
    return this.o.capKwh * this.devices;
  }

  get socPct(): number {
    return (this.kwh / this.capKwh) * 100;
  }
  /** AC power now (W, + = charging). */
  get acW(): number {
    return this.masterW + this.slaveW;
  }
  /** It regulates on the meter at this moment (whatever its tile says). */
  get regulating(): boolean {
    return this.doing.kind === 'self';
  }

  mode(): string | null {
    return this.away ? null : this.tile.kind === 'self' ? 'self' : 'homey';
  }
  targetPower(): number | null {
    if (this.away) return null;
    return this.tile.kind === 'power' ? this.tile.watts : 0;
  }
  maxDischargeW(): number {
    return this.o.maxDischargeW;
  }

  /** Unreachable for the app; the battery itself goes on as it was. */
  setAway(away: boolean): void {
    this.away = away;
  }

  async apply(
    cmd: LiveCommand
  ): Promise<{ ok: boolean; ms: number; error?: string }> {
    this.writes.push(cmd);
    if (this.away) return { ok: false, ms: 5000, error: 'not connected' };
    const fault = this.o.faults?.(this.writes.length) ?? 'ok';
    const order: Order =
      cmd.kind === 'power'
        ? { kind: 'power', watts: cmd.watts }
        : { kind: 'self' };
    if (fault === 'lost') return { ok: false, ms: 5000, error: 'timeout' };
    const delayS = fault === 'late' ? this.o.lateS : 0;
    // The tile follows when the write lands; the battery a little later.
    this.pending.push({ atS: this.tS + delayS, order, land: true });
    this.pending.push({
      atS: this.tS + delayS + this.o.modeLagS,
      order,
      land: false,
    });
    if (fault === 'unanswered' || fault === 'late') {
      return { ok: false, ms: 5000, error: 'no answer' };
    }
    return { ok: true, ms: fault === 'slow' ? 25_000 : 300 };
  }

  private limit(w: number, devices: number): number {
    const full = this.socPct >= this.o.maxSocPct;
    const empty = this.socPct <= this.o.minSocPct;
    const hi = full ? 0 : this.o.maxChargeW * devices;
    const lo = empty ? 0 : -this.o.maxDischargeW * devices;
    return Math.min(hi, Math.max(lo, w));
  }

  /**
   * One step: `meterW` is what the grid meter showed in the step before.
   * Returns the battery's AC power in this step (W, + = charging).
   */
  step(dtS: number, meterW: number): number {
    this.tS += dtS;
    const due = this.pending.filter(p => p.atS <= this.tS);
    this.pending = this.pending.filter(p => p.atS > this.tS);
    for (const p of due) {
      if (p.land) this.tile = p.order;
      else this.doing = p.order;
    }
    const stack = this.o.stack;
    const n = this.devices;
    let master = this.masterW;
    let slaves = this.slaveW;
    if (this.doing.kind === 'self') {
      if (this.tS >= this.nextSelfS) {
        this.nextSelfS = this.tS + this.o.selfEveryS;
        // The system as one: the Master coordinates (the maker, 18-12).
        const total = this.limit(this.acW - this.o.selfGain * meterW, n);
        master = total / n;
        slaves = total - master;
      }
    } else {
      const sp = this.doing.watts;
      const variant = stack?.setpoint ?? 'total';
      const total =
        variant === 'each'
          ? this.limit(sp * n, n)
          : variant === 'master'
            ? this.limit(sp, 1)
            : this.limit(sp, n);
      master = variant === 'master' ? total : total / n;
      slaves = total - master;
    }
    // Full or empty stops it, whatever was asked.
    const whole = this.limit(master + slaves, n);
    if (whole !== master + slaves) {
      master = whole / n;
      slaves = whole - master;
    }
    this.masterW = master;
    if (stack && stack.slaveLagS > 0) {
      this.slaveQueue.push({ atS: this.tS + stack.slaveLagS, w: slaves });
      const ready = this.slaveQueue.filter(q => q.atS <= this.tS);
      this.slaveQueue = this.slaveQueue.filter(q => q.atS > this.tS);
      if (ready.length > 0) this.slaveW = ready[ready.length - 1]!.w;
    } else this.slaveW = slaves;
    const w = this.acW;
    this.kwh +=
      ((w >= 0 ? w * this.o.etaC : w / this.o.etaD) * dtS) / 3_600_000;
    this.kwh = Math.min(this.capKwh, Math.max(0, this.kwh));
    return w;
  }
}

export class SimHouse {
  private tMs = 0;
  private p1W: number;

  constructor(
    readonly batteries: SimBattery[],
    private readonly loadW: (tMs: number) => number,
    private readonly sunW: (tMs: number) => number = () => 0
  ) {
    this.p1W = loadW(0) - this.sunW(0);
  }

  get nowMs(): number {
    return this.tMs;
  }

  /** One step: every battery sees the meter of the step before. */
  step(dtS: number): { p1W: number; acW: number[] } {
    this.tMs += dtS * 1000;
    const seen = this.p1W;
    const acW = this.batteries.map(b => b.step(dtS, seen));
    this.p1W =
      this.loadW(this.tMs) -
      this.sunW(this.tMs) +
      acW.reduce((s, w) => s + w, 0);
    return { p1W: this.p1W, acW };
  }

  /** Many steps of a second; what the meter did. */
  run(seconds: number): { min: number; max: number; meanAbs: number } {
    let min = Infinity;
    let max = -Infinity;
    let abs = 0;
    for (let i = 0; i < seconds; i++) {
      const { p1W } = this.step(1);
      min = Math.min(min, p1W);
      max = Math.max(max, p1W);
      abs += Math.abs(p1W);
    }
    return { min, max, meanAbs: seconds === 0 ? 0 : abs / seconds };
  }
}
