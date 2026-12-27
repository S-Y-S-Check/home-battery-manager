import { afterEach, describe, expect, it, vi } from 'vitest';
import * as breath from '../lib/diag/breath';
import * as memHomey from '../lib/diag/mem-homey';
import { memProbe } from '../lib/diag/mem-probe';
import { appClass } from './app-class';

/**
 * 0.6.3: what app.ts does with memory: the collection of every 2 minutes,
 * and Homey's own figure through the read-only client.
 */

interface AppParts {
  startGc(): void;
  homeyMemory(): Promise<memHomey.MemHomey | null>;
}

const scope = globalThis as { gc?: unknown };
const gcBefore = scope.gc;
afterEach(() => {
  scope.gc = gcBefore;
});

function app(client?: object) {
  const App = appClass<AppParts>({
    './lib/diag/breath': breath,
    './lib/diag/mem-homey': memHomey,
    './lib/diag/mem-probe': { memProbe },
  });
  const homey = {
    manifest: { id: 'nl.syscheck.ems' },
    setInterval: vi.fn(),
    setTimeout: vi.fn(),
  };
  const self = Object.assign(new App(), {
    homey,
    log: vi.fn(),
    webApi: client ?? null,
  });
  return { self, homey };
}

describe('app.ts: the collection of every 2 minutes', () => {
  it('the stronger one, and after a plan run instead of during it', async () => {
    const gc = vi.fn();
    scope.gc = gc;
    const { self, homey } = app();
    self.startGc();
    const [tick, ms] = homey.setInterval.mock.calls[0]! as [() => void, number];
    expect(ms).toBe(120_000);
    tick();
    expect(gc.mock.calls).toEqual([[{ type: 'major', flavor: 'last-resort' }]]);

    await memProbe.runAsync('planrun', async () => tick());
    await memProbe.runAsync('groep bewaken', async () => tick());
    expect(gc).toHaveBeenCalledTimes(1);
    (homey.setTimeout.mock.calls[0]![0] as () => void)();
    expect(gc).toHaveBeenCalledTimes(2);
  });

  it('no timer where Homey gives no collector', () => {
    scope.gc = undefined;
    const { self, homey } = app();
    self.startGc();
    expect(homey.setInterval).not.toHaveBeenCalled();
  });
});

describe('app.ts: the memory according to Homey', () => {
  it('asks the log of this app, two times', async () => {
    const getInsightEntries = vi.fn(async () => [
      { t: Date.now() - 60_000, v: 121 },
    ]);
    const { self } = app({ getInsightEntries });
    expect((await self.homeyMemory())?.nowMb).toBe(121);
    const log = [
      'homey:manager:apps',
      'homey:manager:apps:nl.syscheck.ems-mem',
    ];
    expect(getInsightEntries.mock.calls).toEqual([
      [...log, 'last24Hours'],
      [...log, 'last7Days'],
    ]);
  });
});
