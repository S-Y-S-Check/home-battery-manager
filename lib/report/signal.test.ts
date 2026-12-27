import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  dayContext,
  dayRow,
  evalContext,
  evalDay,
  FIXTURE_2,
  madeUpDay,
} from '../../test/report-rows';
import { AMS, reportWorld } from '../../test/report-world';
import { FileStorage } from '../db/file-storage';
import { localDateStart } from '../db/time';
import type { Storage } from '../db/types';
import { addDays } from '../roles/battery-periods';
import { REPORT_META, type ReportDay } from './day';
import { REPORT_SENT_META } from './ready';
import { REPORT_READY_EVENT, reportSignals, type SignalAsk } from './signal';

/** 0.6.2: the signal with the database: state, figures, event, sending. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const at = (date: string, hour = 7): number =>
  (localDateStart(date, AMS)! + hour * 3600) * 1000;
const FL: ReportDay['fl'] = [0, 0, 0, 0, 0, 5, 0];
const ON = { week: true, month: true, year: true, timeline: true };
const SENT = { v: 1, week: '2026-W49', month: '2026-11', year: '2025' };

function setup(s: Storage = reportWorld().s) {
  const sent: Array<[string, string, boolean]> = [];
  const errors: unknown[] = [];
  const run = (
    nowMs: number,
    over: Partial<SignalAsk> = {},
    send?: () => void
  ) =>
    reportSignals(
      s,
      {
        nowMs,
        timeZone: AMS,
        lang: 'nl',
        settings: ON,
        weekStart: 1,
        reportHour: 7,
        filled: 0,
        ...over,
      },
      (kind, tokens, timeline) => {
        send?.();
        sent.push([kind, tokens.text, timeline]);
      },
      e => void errors.push(e)
    );
  const kept = (from: string, to: string): void =>
    s.setMeta(REPORT_META, JSON.stringify({ v: 1, from, to }));
  const state = (): unknown =>
    JSON.parse(s.getMeta(REPORT_SENT_META) ?? 'null');
  const events = () =>
    s.readEvents(0, 4e9).filter(e => e.kind === REPORT_READY_EVENT);
  return { s, sent, errors, run, kept, state, events };
}

/** Week 50 of 2026 with fixture 2, on Monday morning. */
function week50() {
  const x = setup();
  x.s.writeContext(FIXTURE_2.map(dayContext));
  x.kept('2026-12-07', '2026-12-13');
  x.s.setMeta(REPORT_SENT_META, JSON.stringify(SENT));
  return x;
}
const MON = at('2026-12-14');
const TEXT =
  'Week 50 van 2026: huis 28 kWh, zon 11 kWh, van het net 25 kWh. ' +
  'Stroomkosten € 5,99. Zie Inzicht, Rapport in de app.';

describe('the signal of a report', () => {
  it('waits for the evaluation, then sends once and writes an event', async () => {
    const x = week50();
    await x.run(MON);
    expect(x.sent).toEqual([]);
    expect(x.state()).toEqual(SENT);
    x.s.writeContext([evalContext(evalDay('2026-12-13', null, 2))]);
    await x.run(MON);
    await x.run(MON + 300_000);
    expect(x.sent).toEqual([['week', TEXT, true]]);
    expect(x.state()).toEqual({ ...SENT, week: '2026-W50' });
    expect(x.events()).toMatchObject([
      { ts: MON / 1000, text: `week 2026-W50: ${TEXT}` },
    ]);
    expect(x.errors).toEqual([]);
  });

  it('0.6.3: a week from Sunday goes out on Sunday, without its letter', async () => {
    const x = week50();
    x.s.writeContext([
      dayContext(dayRow('2026-12-13', { fl: FL, gi: 5 })),
      evalContext(evalDay('2026-12-19', null, 2)),
    ]);
    x.kept('2026-12-07', '2026-12-19');
    x.s.setMeta(
      REPORT_SENT_META,
      JSON.stringify({ ...SENT, week: '2026-W50' })
    );
    await x.run(at('2026-12-20'), { weekStart: 0 });
    expect(x.sent).toHaveLength(1);
    expect(x.sent[0]![1]).toMatch(/^Week 51 van 2026: huis 5 kWh, /);
    expect(x.state()).toMatchObject({ week: '2026-W51' });
    expect(x.events()[0]!.text).toMatch(/^week 2026-W51: Week 51 van 2026/);
    // Back to Monday on the same day: tomorrow nothing again.
    await x.run(at('2026-12-21'));
    expect(x.sent).toHaveLength(1);
  });

  it('the state is stored before sending: a crash never sends twice', async () => {
    const x = week50();
    let seen: unknown;
    await x.run(at('2026-12-14', 10), {}, () => {
      seen = x.state();
      throw new Error('stopped');
    });
    expect(seen).toMatchObject({ week: '2026-W50' });
    expect(x.errors).toHaveLength(1);
    await x.run(at('2026-12-14', 11));
    expect(x.sent).toEqual([]);
  });

  it('a state that cannot be stored: nothing goes out', async () => {
    const x = week50();
    x.s.setMeta = () => {
      throw new Error('full');
    };
    await expect(x.run(at('2026-12-14', 10))).rejects.toThrow('full');
    expect(x.sent).toEqual([]);
  });

  it('an event that cannot be written does not hold the signal back', async () => {
    const x = week50();
    x.s.writeEvent = () => {
      throw new Error('full');
    };
    await x.run(at('2026-12-14', 10));
    expect(x.sent).toHaveLength(1);
    expect(x.errors).toHaveLength(1);
  });

  it('no measured day in the period: marked, not sent', async () => {
    const x = setup();
    x.s.writeContext([dayContext(dayRow('2026-12-09', { q: 0 }))]);
    x.kept('2026-12-07', '2026-12-13');
    x.s.setMeta(REPORT_SENT_META, JSON.stringify(SENT));
    await x.run(at('2026-12-14', 10));
    expect(x.sent).toEqual([]);
    expect(x.events()).toEqual([]);
    expect(x.state()).toMatchObject({ week: '2026-W50' });
  });

  it('while the history is being filled the period waits', async () => {
    const x = week50();
    x.kept('2026-12-08', '2026-12-13');
    await x.run(at('2026-12-14', 10), { filled: 1 });
    expect(x.sent).toEqual([]);
    // Nothing earlier was ever recorded.
    await x.run(at('2026-12-14', 11), { filled: 0 });
    expect(x.sent).toHaveLength(1);
  });

  it('no day worked out: nothing goes out, what is off is marked', async () => {
    const x = week50();
    const ask: Omit<SignalAsk, 'settings'> = {
      nowMs: at('2026-12-14', 10),
      timeZone: AMS,
      lang: 'nl',
      weekStart: 1,
      reportHour: 7,
    };
    const send = (): void => void x.sent.push(['x', 'x', false]);
    const fail = (e: unknown): void => void x.errors.push(e);
    await reportSignals(x.s, { ...ask, settings: ON }, send, fail);
    expect(x.state()).toEqual(SENT);
    await reportSignals(x.s, { ...ask, settings: null }, send, fail);
    expect(x.state()).toEqual({ ...SENT, week: '2026-W50' });
    expect(x.sent).toEqual([]);
  });

  it('1 January: month and year; only one unreadable is lost', async () => {
    const x = setup();
    const days = Array.from({ length: 40 }, (_, k) =>
      madeUpDay(addDays('2026-11-22', k), k)
    );
    x.s.writeContext(days.map(dayContext));
    x.kept('2026-11-22', '2026-12-31');
    x.s.setMeta(
      REPORT_SENT_META,
      JSON.stringify({ ...SENT, week: '2026-W52' })
    );
    const read = x.s.readContextFor.bind(x.s);
    let broken = 1;
    x.s.readContextFor = (...a) => {
      if (a[0][0] === 'report:day' && broken-- > 0) throw new Error('busy');
      return read(...a);
    };
    await x.run(at('2027-01-01', 10));
    expect(x.errors).toHaveLength(1);
    expect(x.sent.map(([kind]) => kind)).toEqual(['year']);
    expect(x.sent[0]![1]).toMatch(/^2026: huis \d+ kWh/);
    expect(x.state()).toMatchObject({ month: '2026-12', year: '2026' });
  });

  it('without SQLite no year, as the page has none', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'signal-'));
    dirs.push(dir);
    const x = setup(new FileStorage(dir));
    x.s.writeContext([dayContext(dayRow('2026-12-31', { fl: FL, gi: 5 }))]);
    x.kept('2026-12-01', '2026-12-31');
    x.s.setMeta(
      REPORT_SENT_META,
      JSON.stringify({ ...SENT, week: '2026-W52' })
    );
    await x.run(at('2027-01-01', 10));
    expect(x.sent.map(([kind]) => kind)).toEqual(['month']);
    expect(x.state()).toMatchObject({ month: '2026-12', year: '2026' });
  });

  it('writes nothing while nothing changes', async () => {
    const x = week50();
    let writes = 0;
    const set = x.s.setMeta.bind(x.s);
    x.s.setMeta = (k, v) => {
      writes++;
      set(k, v);
    };
    await x.run(at('2026-12-13', 12));
    await x.run(at('2026-12-14', 6));
    expect(writes).toBe(0);
  });
});
