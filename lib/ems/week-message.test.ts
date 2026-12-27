import { describe, expect, it } from 'vitest';
import { evalContext, evalDay } from '../../test/report-rows';
import { AMS, reportWorld } from '../../test/report-world';
import { localDateStart } from '../db/time';
import type { Storage } from '../db/types';
import { addDays } from '../roles/battery-periods';
import { WEEK_START_KEY } from '../week';
import { EVAL_VERSION } from './evaluate';
import { SENT_META, ShadowService } from './shadow';

/**
 * 0.6.3: the week report as the service sends it: about the days of the week
 * that ended, on the first day of the next one, where the user chose; and
 * still when the app was off that day.
 */

interface Inner {
  sendMessages(
    storage: Storage,
    record: object,
    mode: string,
    now: number,
    zone: string,
    roles: null
  ): Promise<string | null>;
}

/** The days `from` to `to` worked out, each the night after. */
function world(from: string, to: string) {
  const { s } = reportWorld();
  for (let d = from; d <= to; d = addDays(d, 1)) {
    s.writeContext([
      evalContext(
        evalDay(d, 2, 2.1, { v: EVAL_VERSION, meanPrice: 0.33 } as object)
      ),
    ]);
  }
  const settings = new Map<string, unknown>();
  const sent: Array<[string, string]> = [];
  const service = new ShadowService({
    settings: () => ({ get: (k: string) => settings.get(k) ?? null }),
    storage: () => s,
    message: async (kind: string, text: string) => {
      if (kind === 'week') sent.push([kind, text.replace(/^/, '')]);
    },
  } as unknown as ConstructorParameters<typeof ShadowService>[0]);
  const at = async (date: string, hm: string): Promise<void> => {
    const [h, m] = hm.split(':').map(Number) as [number, number];
    const now = (localDateStart(date, AMS)! + h * 3600 + m * 60) * 1000;
    const note = await (service as unknown as Inner).sendMessages(
      s,
      {},
      'shadow',
      now,
      AMS,
      null
    );
    expect(note).toBeNull();
  };
  const week = (): string | undefined =>
    (JSON.parse(s.getMeta(SENT_META) ?? '{}') as { week?: string }).week;
  return { s, settings, sent, at, week };
}

describe('the week report (0.6.3)', () => {
  it('on Monday about Monday to Sunday, once; then Sunday is chosen', async () => {
    const x = world('2026-12-10', '2026-12-27');
    await x.at('2026-12-21', '06:55');
    expect(x.sent).toEqual([]);
    await x.at('2026-12-21', '07:05');
    await x.at('2026-12-21', '07:10');
    expect(x.sent).toHaveLength(1);
    expect(x.sent[0]![1]).toMatch(/^Week 14-12 t\/m 20-12 \(7 dagen\): /);
    expect(x.week()).toBe('2026-12-21');
    // The owner, Tuesday 22 December: from Sunday on.
    x.settings.set(WEEK_START_KEY, 'sun');
    for (const d of ['2026-12-22', '2026-12-26']) await x.at(d, '12:00');
    expect(x.sent).toHaveLength(1);
    await x.at('2026-12-27', '07:05');
    await x.at('2026-12-28', '07:05');
    expect(x.sent).toHaveLength(2);
    expect(x.sent[1]![1]).toMatch(/^Week 20-12 t\/m 26-12 \(7 dagen\): /);
    expect(x.week()).toBe('2026-12-27');
    // And back: week 52 is told, so nothing on Monday the 28th.
    x.settings.set(WEEK_START_KEY, 'mon');
    await x.at('2026-12-28', '12:00');
    expect(x.sent).toHaveLength(2);
  });

  it('the app off on Monday: still on Wednesday, about the same days', async () => {
    const x = world('2026-12-10', '2026-12-22');
    x.s.setMeta(SENT_META, JSON.stringify({ week: '2026-12-14' }));
    await x.at('2026-12-23', '07:05');
    expect(x.sent).toHaveLength(1);
    expect(x.sent[0]![1]).toMatch(/^Week 14-12 t\/m 20-12 \(7 dagen\): /);
    // Kept as if it went out on Monday: 0.6.2 reads the same.
    expect(x.week()).toBe('2026-12-21');
    await x.at('2026-12-24', '07:05');
    expect(x.sent).toHaveLength(1);
  });

  it('too few days: given up after three hours, or at once when late', async () => {
    const x = world('2026-12-18', '2026-12-20');
    await x.at('2026-12-21', '09:55');
    expect(x.week()).toBeUndefined();
    await x.at('2026-12-21', '10:05');
    expect(x.week()).toBe('2026-12-21');
    const y = world('2026-12-18', '2026-12-20');
    y.s.setMeta(SENT_META, JSON.stringify({ week: '2026-12-14' }));
    await y.at('2026-12-22', '07:05');
    expect(y.week()).toBe('2026-12-21');
    expect([...x.sent, ...y.sent]).toEqual([]);
  });
});
