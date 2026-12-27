import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStorage } from '../db/file-storage';
import { startSteps } from '../view/start-steps';
import { EVAL_KEY, EVAL_SOURCE } from './evaluate-day';
import { EVAL_VERSION } from './evaluate';
import { shadowReport } from './shadow-report';

/**
 * 0.7.2: "may the app steer?", from the days as they are stored to the advice on
 * tab Vandaag. One day on which the plan was more than 25 cents dearer kept it
 * at "stay in Shadow" for as long as that day was kept: 400 days.
 */
const ZONE = 'Europe/Amsterdam';
const DAY = 86_400;
const NOW = Date.parse('2026-12-27T09:00:00Z');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** `n` full days up to yesterday; dearer by so many euro, that many days ago. */
function advice(n: number, dear: Record<number, number> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'hbm-advice-'));
  dirs.push(dir);
  const s = new FileStorage(dir);
  try {
    s.writeContext(
      Array.from({ length: n }, (_, i) => {
        const ago = n - i;
        const ts = Math.floor(NOW / 1000) - ago * DAY;
        const date = new Date(ts * 1000).toISOString().slice(0, 10);
        const app = { net: 3 + (dear[ago] ?? -0.1) };
        const value = JSON.stringify({
          v: EVAL_VERSION,
          date,
          quarters: 96,
          planned: 96,
          measured: { net: 3 },
          actual: { net: 3 },
          app,
          self: { net: 3.2 },
          none: { cost: 3.1 },
        });
        return { ts, source: EVAL_SOURCE, key: EVAL_KEY, value };
      })
    );
    const { periods } = shadowReport(s, null, NOW, ZONE, null);
    return startSteps({
      batteries: 1,
      roles: null,
      planSaved: true,
      priceFormula: 'x',
      groupSaved: true,
      mode: 'shadow',
      periods,
    }).shadow;
  } finally {
    s.close();
  }
}

describe('the advice about Live, from the stored days', () => {
  it('a new user: five days, and a dear one of them counts', () => {
    expect(advice(4)).toMatchObject({ advice: 'wait', days: 4 });
    expect(advice(5)).toMatchObject({ advice: 'ready', days: 5, diff: -0.5 });
    expect(advice(6, { 5: 0.3 })).toMatchObject({
      advice: 'stay',
      reason: 'day',
      days: 6,
    });
  });

  it('after months: only the last 14 full days', () => {
    for (const n of [30, 120, 395]) {
      expect(advice(n, { 15: 0.3 }), `${n}`).toMatchObject({
        advice: 'ready',
        days: 14,
        diff: -1.4,
      });
      expect(advice(n, { 14: 0.3 }), `${n}`).toMatchObject({
        advice: 'stay',
        reason: 'day',
        days: 14,
      });
    }
    // Cheap for months, and not any more.
    const late = Object.fromEntries(
      Array.from({ length: 14 }, (_, i) => [i + 1, 0.05])
    );
    expect(advice(120, late)).toMatchObject({
      advice: 'stay',
      reason: 'dearer',
      diff: 0.7,
    });
  });
});
