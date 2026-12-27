import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { BackupCost } from './types';

/**
 * What a job costs, as far as an app can see that of itself. The app runtime of
 * a Homey is no plain Node: what it does not give is 0, and never an error.
 */
export class Meter {
  private static readonly EVERY_MS = 10;
  private readonly beginMs = performance.now();
  private readonly cpu = Meter.of(() => process.cpuUsage());
  private readonly delay = Meter.of(() => {
    const delay = monitorEventLoopDelay({ resolution: Meter.EVERY_MS });
    delay.enable();
    return delay;
  });
  private top = 0;

  private static of<T>(read: () => T): T | null {
    try {
      return read();
    } catch {
      return null;
    }
  }

  look(): void {
    const bytes =
      Meter.of(() => process.memoryUsage.rss()) ??
      // Hidden on the Self-Hosted Server: the highest since the app started.
      Meter.of(() => process.resourceUsage().maxRSS * 1024);
    this.top = Math.max(this.top, bytes ?? 0);
  }

  stop(kind: BackupCost['kind'], warned: number): BackupCost {
    this.look();
    this.delay?.disable();
    const cpu = this.cpu && Meter.of(() => process.cpuUsage(this.cpu!));
    const still = (this.delay?.max ?? 0) / 1e6 - Meter.EVERY_MS;
    return {
      kind,
      tookS: Math.round((performance.now() - this.beginMs) / 1000),
      cpuS: Math.round(((cpu?.user ?? 0) + (cpu?.system ?? 0)) / 1e6),
      topMb: Math.round(this.top / 1024 / 1024),
      stillMs: Math.max(0, Math.round(still)),
      warned,
    };
  }
}
