import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localDateStart } from '../lib/db/time';
import type { Storage } from '../lib/db/types';
import { REPORT_META } from '../lib/report/day';
import { RecorderService } from '../lib/recorder/service';
import { memProbe } from '../lib/diag/mem-probe';
import type { ReportData } from '../lib/report/period';
import { recorded, source } from './report-day-world';
import { dayContext, evalContext, evalDay, FIXTURE_2 } from './report-rows';
import { AMS, reportWorld } from './report-world';

/**
 * 0.6.2: GET /report/:kind/:key, from the app's api.ts: a list of periods
 * and one report, added up from the rows per day.
 */

type Handler = (args: {
  homey: unknown;
  params?: Record<string, unknown>;
}) => Promise<Record<string, unknown>>;

async function handlers(): Promise<Record<string, Handler>> {
  // As test/api-symbols.test.ts loads the app's api.ts.
  const file = 'api';
  const api = (await import(`../${file}.ts`)) as unknown as {
    default?: Record<string, Handler>;
  } & Record<string, Handler>;
  return api.default ?? api;
}
const getReport = async (): Promise<Handler> => (await handlers()).getReport!;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function homeyWith(storage: Storage | null, settings: object = {}) {
  const recorderService = Object.create(
    RecorderService.prototype
  ) as RecorderService;
  recorderService.storageHandle = () => storage;
  const error = vi.fn();
  return {
    app: { recorderService, error },
    manifest: { version: '0.6.2' },
    settings: {
      get: (key: string) => (settings as Record<string, unknown>)[key] ?? null,
    },
    clock: { getTimezone: () => AMS },
  };
}

function world() {
  const w = reportWorld();
  w.id('p1/measure_power', localDateStart('2026-12-09', AMS)!);
  w.s.writeContext([
    ...FIXTURE_2.map(dayContext),
    evalContext(evalDay('2026-12-10', 1.8, 2.6)),
    evalContext(evalDay('2026-12-11', 3.4, 3.3)),
  ]);
  w.s.setMeta(
    REPORT_META,
    JSON.stringify({ v: 1, from: '2026-12-10', to: '2026-12-12' })
  );
  vi.useFakeTimers({
    toFake: ['Date'],
    now: new Date('2026-12-14T06:00:00Z'),
  });
  return w.s;
}

const SETTINGS = {
  roles: {
    current: { grid: [{ deviceId: 'p1', capability: 'measure_power' }] },
    history: [],
  },
  planSettings: { capKwh: 5 },
};

describe('GET /report/:kind/:key', () => {
  it('is declared for signed-in users only', () => {
    const compose = JSON.parse(
      readFileSync(path.join(__dirname, '../.homeycompose/app.json'), 'utf8')
    ) as { api: Record<string, unknown> };
    expect(compose.api.getReport).toEqual({
      method: 'GET',
      path: '/report/:kind/:key',
    });
  });

  it('one report: fixture 2, with the version, capacity and probe', async () => {
    const probe = vi.spyOn(memProbe, 'runAsync');
    const homey = homeyWith(world(), SETTINGS);
    const get = await getReport();
    const r = await get({ homey, params: { kind: 'week', key: '2026-W50' } });
    expect(r).toMatchObject({
      ok: true,
      data: {
        key: '2026-W50',
        app: '0.6.2',
        tot: { houseKwh: 28.3, netEur: 5.99 },
        cost: { days: 2 },
        bat: { cycles: 1.2, capKwh: 5 },
      },
    });
    expect(probe.mock.calls[0]![0]).toBe('pagina · getReport');
  });

  // 0.7.7 (M178): the hours come from what the last plan run knew.
  it('one day, with and without a plan run', async () => {
    const x = await recorded();
    vi.useFakeTimers({ toFake: ['Date'], now: x.nowS * 1000 });
    const homey = homeyWith(x.s, SETTINGS);
    const get = await getReport();
    const params = { kind: 'day', key: '2026-12-10' };
    const bare = (await get({ homey, params })) as { data: ReportData };
    expect(bare.data).toMatchObject({
      kind: 'day',
      tot: { houseKwh: 14.3 },
      bat: { capKwh: 5 },
      day: { hours: 'wait' },
      cols: [],
    });
    const reportDaySource = vi.fn(() => source(x.s));
    Object.assign(homey.app, { shadowService: { reportDaySource } });
    const { data } = (await get({ homey, params })) as { data: ReportData };
    expect(data.day!.hours).toBe('ok');
    expect(data.cols).toHaveLength(24);
    expect(data.tot).toEqual(bare.data.tot);
    // A week has no hours, and does not ask for them.
    await get({ homey, params: { kind: 'week', key: '2026-W50' } });
    expect(reportDaySource).toHaveBeenCalledTimes(1);
  });

  it('the list, with the days still to do', async () => {
    const homey = homeyWith(world(), SETTINGS);
    const get = await getReport();
    expect(
      await get({ homey, params: { kind: 'list', key: 'all' } })
    ).toMatchObject({
      ok: true,
      first: '2026-12-10',
      last: '2026-12-12',
      todo: 2, // the 9th and the 13th
      weeks: [{ key: '2026-W50', partial: false }],
      months: [{ key: '2026-12', partial: true }],
      years: [{ key: '2026', partial: true }],
      off: false,
    });
    const off = homeyWith(world(), { ...SETTINGS, emsMode: 'off' });
    expect(
      await get({ homey: off, params: { kind: 'list', key: 'all' } })
    ).toMatchObject({ ok: true, todo: 2, off: true });
  });

  it('two requests at once: the same one is shared', async () => {
    const s = world();
    const read = vi.spyOn(s, 'readContextFor');
    const homey = homeyWith(s, SETTINGS);
    const get = await getReport();
    const week = { homey, params: { kind: 'week', key: '2026-W50' } };
    const month = { homey, params: { kind: 'month', key: '2026-12' } };
    const [a, b, c] = await Promise.all([get(week), get(week), get(month)]);
    // 0.7.0: the time zone is added per request; the figures are the same.
    expect(a.ok).toBe(true);
    expect(b.data).toBe(a.data);
    expect((c as { data: { key: string } }).data.key).toBe('2026-12');
    // The row of each day (7, and 1 to 13 December), one stretch of
    // evaluations and the days after it, for each of the two.
    expect(read).toHaveBeenCalledTimes(7 + 2 + 13 + 2);
    // No answer is kept: asked again, read again.
    expect((await get(week)).data).not.toBe(a.data);
    expect(read).toHaveBeenCalledTimes(24 + 9);
  });

  it('0.6.3: weeks from Sunday, also while the other list is made', async () => {
    const s = world();
    const get = await getReport();
    const list = { kind: 'list', key: 'all' };
    const weeks = (r: Record<string, unknown>) =>
      (r.weeks as Array<{ key: string; from: string }>).map(
        w => `${w.key} ${w.from}`
      );
    const [mon, sun] = await Promise.all([
      get({ homey: homeyWith(s, SETTINGS), params: list }),
      get({
        homey: homeyWith(s, { ...SETTINGS, weekStart: 'sun' }),
        params: list,
      }),
    ]);
    expect(weeks(mon)).toEqual(['2026-W50 2026-12-07']);
    expect(weeks(sun)).toEqual(['2026-S51 2026-12-13', '2026-S50 2026-12-06']);
    // The heat map and the calendar of a month follow it too.
    const month = { kind: 'month', key: '2026-12' };
    const sunday = homeyWith(s, { ...SETTINGS, weekStart: 'sun' });
    expect(await get({ homey: sunday, params: month })).toMatchObject({
      data: { ws: 0 },
    });
  });

  it('a code, never an error text', async () => {
    const get = await getReport();
    const timeZone = AMS; // 0.7.0: with every answer
    const homey = homeyWith(world(), SETTINGS);
    for (const params of [
      { kind: 'week', key: '2026-W99' },
      { kind: '../x', key: 'all' },
      { kind: 5, key: null },
      undefined,
    ]) {
      expect(await get({ homey, ...(params && { params }) })).toEqual({
        ok: false,
        code: 'bad',
        timeZone,
      });
    }
    const month = { kind: 'month', key: '2026-10' };
    expect(await get({ homey, params: month })).toEqual({
      ok: false,
      code: 'none',
      timeZone,
    });
    expect(await get({ homey: homeyWith(null), params: month })).toEqual({
      ok: false,
      code: 'db',
      timeZone,
    });
    const s = world();
    s.close();
    const closed = homeyWith(s, SETTINGS);
    expect(await get({ homey: closed, params: month })).toEqual({
      ok: false,
      code: 'db',
      timeZone,
    });
    expect(closed.app.error).toHaveBeenCalledTimes(1);
  });
});

/**
 * 0.6.3: "Week begint op": the kept answers of api.ts follow the setting at
 * once, and tab Meldingen gets the day of the next week report.
 */
describe('a changed first day of the week', () => {
  it('GET /recorder/status: asked again, else kept for a minute', async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
      now: Date.parse('2026-12-22T09:00Z'),
    });
    const { getRecorderStatus } = await handlers();
    const settings: Record<string, unknown> = {};
    const homey = homeyWith(null, settings);
    let n = 0;
    homey.app.recorderService.status = () => ({ n: ++n }) as never;
    const ask = async () => (await getRecorderStatus!({ homey })).n;
    expect([await ask(), await ask()]).toEqual([1, 1]);
    settings.weekStart = 'sun';
    expect([await ask(), await ask()]).toEqual([2, 2]);
    settings.weekStart = 'mon';
    expect(await ask()).toBe(3);
  });

  it('GET /ems/shadow: other weeks in the costs, in the same plan run', async () => {
    const { getEmsShadow } = await handlers();
    const settings: Record<string, unknown> = { ...SETTINGS };
    const base = homeyWith(world(), settings);
    const homey = {
      ...base,
      app: {
        ...base.app,
        shadowService: {
          status: () => ({ lastRunAt: 63 }),
          groupStatus: () => null,
        },
        solarService: { status: () => null },
      },
    };
    const weeks = async (): Promise<string[]> => {
      const r = (await getEmsShadow!({ homey })) as {
        report: { costPeriods: { week: Array<{ key: string }> } };
      };
      return r.report.costPeriods.week.map(w => w.key);
    };
    expect(await weeks()).toEqual(['2026-W50']);
    settings.weekStart = 'sun';
    expect(await weeks()).toEqual(['2026-S50']);
  });

  it('GET /messages: when the next week report comes and what it is about', async () => {
    const { getMessages } = await handlers();
    const s = world();
    vi.setSystemTime(new Date('2026-12-22T09:00:00Z'));
    s.setMeta('notifySent', JSON.stringify({ week: '2026-12-21' }));
    const next = async (settings: object) =>
      (await getMessages!({ homey: homeyWith(s, settings) })).nextWeek;
    expect(await next({})).toEqual({
      date: '2026-12-28',
      from: '2026-12-21',
      to: '2026-12-27',
      gap: null,
    });
    expect(await next({ weekStart: 'sun' })).toEqual({
      date: '2026-12-27',
      from: '2026-12-20',
      to: '2026-12-26',
      gap: null,
    });
    const off = { kinds: { week: { timeline: false, flow: false } } };
    expect(await next({ notifySettings: off })).toBeNull();
    // With the EMS off no message goes out; Schaduw and Live send them.
    for (const weekStart of ['mon', 'sun']) {
      expect(await next({ weekStart, emsMode: 'off' })).toBeNull();
      expect(await next({ weekStart, emsMode: 'live' })).not.toBeNull();
    }
  });

  it('0.6.10: GET /messages: the tone as saved, else plain', async () => {
    const { getMessages } = await handlers();
    const s = world();
    const tone = async (emsTone?: unknown) =>
      (
        (await getMessages!({
          homey: homeyWith(s, emsTone === undefined ? {} : { emsTone }),
        })) as { tone?: unknown }
      ).tone;
    expect(await tone()).toBe('plain');
    expect(await tone('fun')).toBe('fun');
    expect(await tone('x')).toBe('plain');
  });

  it('0.6.7: GET /messages: the newest 40 and how many there were in 14 days', async () => {
    const { getMessages } = await handlers();
    const s = world();
    const now = new Date('2026-12-22T09:00:00Z');
    vi.setSystemTime(now);
    const nowS = now.getTime() / 1000;
    const ask = async () =>
      (await getMessages!({ homey: homeyWith(s) })) as {
        recent: Array<{ ts: number; text: string }>;
        recentTotal: number;
      };
    expect(await ask()).toMatchObject({ recent: [], recentTotal: 0 });
    for (let i = 0; i < 55; i++) {
      s.writeEvent({
        ts: nowS - i * 3600,
        kind: 'notify',
        text: `plan (tijdlijn): m${i}`,
      });
    }
    // Another kind, and one from before the 14 days.
    s.writeEvent({ ts: nowS - 60, kind: 'gap', text: 'x' });
    s.writeEvent({ ts: nowS - 15 * 86400, kind: 'notify', text: 'old' });
    const r = await ask();
    expect(r.recentTotal).toBe(55);
    expect(r.recent).toHaveLength(40);
    expect(r.recent[0]!.text).toContain('m0');
    expect(r.recent[39]!.text).toContain('m39');
  });

  it('GET /messages: no week report without five worked-out days', async () => {
    const { getMessages } = await handlers();
    const next = async (s: Storage | null, day: string, settings = {}) => {
      vi.setSystemTime(new Date(`${day}T09:00:00Z`));
      return (await getMessages!({ homey: homeyWith(s, settings) })).nextWeek;
    };
    // Began on Wednesday the 23rd: up to Sunday five days, up to Saturday four.
    const fresh = reportWorld().s;
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(await next(fresh, '2026-12-23')).toMatchObject({
      date: '2026-12-28',
    });
    expect(await next(fresh, '2026-12-23', { weekStart: 'sun' })).toBeNull();
    // Without a database the days to come alone count.
    expect(await next(null, '2026-12-24')).toBeNull();
    // The days worked out count: from the 21st, the 24th is the fourth.
    fresh.writeContext(
      ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23'].map(d =>
        evalContext(evalDay(d, 1.8, 2.6))
      )
    );
    expect(await next(fresh, '2026-12-26')).toMatchObject({
      date: '2026-12-28',
      from: '2026-12-21',
    });
    // Three of that week and the Sunday itself: four.
    expect(await next(fresh, '2026-12-27')).toBeNull();
  });
});

/** 0.6.3: the memory as Homey measures it, and the safety net of lib/http-client.ts. */
describe('GET /recorder/status: beside the kept status', () => {
  it('asked each time (the app keeps it), null when it fails', async () => {
    const { getRecorderStatus } = await handlers();
    const homey = homeyWith(null, { weekStart: 'sun' });
    homey.app.recorderService.status = () => ({ n: 1 }) as never;
    const ask = async () => (await getRecorderStatus!({ homey })).memHomey;
    // An app without it (as in the other tests here).
    expect(await ask()).toBeNull();
    const homeyMemory = vi.fn(async (): Promise<unknown> => ({ nowMb: 121 }));
    Object.assign(homey.app, { homeyMemory });
    expect(await ask()).toEqual({ nowMb: 121 });
    homeyMemory.mockRejectedValueOnce(new Error('x'));
    expect(await ask()).toBeNull();
    expect(homeyMemory).toHaveBeenCalledTimes(2);
  });

  it('0.6.7: with the log of storing the sun while holding', async () => {
    const { getRecorderStatus } = await handlers();
    const homey = homeyWith(null, {});
    homey.app.recorderService.status = () => ({ n: 1 }) as never;
    const ask = async () => (await getRecorderStatus!({ homey })).sunHold;
    Object.assign(homey.app, { shadowService: null });
    expect(await ask()).toBeNull();
    const sunView = () => ({ on: true, rows: [] });
    Object.assign(homey.app, { shadowService: { sunView } });
    expect(await ask()).toEqual({ on: true, rows: [] });
  });

  it('0.6.9: with the faults of now and the last good plan, also when it is kept', async () => {
    const { getRecorderStatus, getEmsShadow } = await handlers();
    const homey = homeyWith(null, { emsMode: 'live' });
    homey.app.recorderService.status = () => ({ n: 1 }) as never;
    const now = Date.now();
    const brief = {
      startedAt: now - 3_600_000,
      storageError: null,
      enabled: true,
      offMs: null,
      lastTs: now / 1000 - 60,
      lastGoodTs: (now / 1000 - 60) as number | null,
    };
    homey.app.recorderService.recorderBrief = () => brief;
    const status = {
      lastRunAt: now,
      lastOkAt: now,
      lastError: null as string | null,
    };
    Object.assign(homey.app, { shadowService: { status: () => status } });
    const ask = async () => getRecorderStatus!({ homey });
    expect(await ask()).toMatchObject({
      faults: [],
      mode: 'live',
      plan: { lastRunAt: now, lastOkAt: now },
    });
    // The rest of the answer is kept for a minute, this is not.
    status.lastOkAt = now - 1_800_000;
    status.lastError = 'x';
    brief.lastGoodTs = null;
    const both = [
      { code: 'rec_failed', bad: true, sinceMs: null, text: null },
      { code: 'plan', bad: true, sinceMs: now - 1_800_000, text: 'x' },
    ];
    expect((await ask()).faults).toEqual(both);
    // Tab Overview gets the same list.
    Object.assign(homey, {
      drivers: { getDriver: () => ({ getDevices: () => [] }) },
    });
    expect((await getEmsShadow!({ homey })).faults).toEqual(both);
  });

  it('with the requests that Node’s fetch did after all', async () => {
    const { getRecorderStatus } = await handlers();
    const homey = homeyWith(null, {});
    homey.app.recorderService.status = () => ({ n: 1 }) as never;
    expect((await getRecorderStatus!({ homey })).http).toEqual({
      fallbacks: 0,
      solved: 0,
      lastAt: null,
      lastReason: null,
    });
  });
});
