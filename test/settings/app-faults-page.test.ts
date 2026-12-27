import { describe, expect, it } from 'vitest';
import { appFaults, type FaultInput } from '../../lib/view/app-faults';
import { startSteps } from '../../lib/view/start-steps';
import {
  nl,
  openSettings,
  today,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.6.9 (scout-contra 2): a fault of the app itself is on tab Overview AND on
 * tab System, by one rule (lib/view/app-faults.ts), and a start, a missed
 * minute or a charging battery is on neither.
 */

const MIN = 60_000;
const NOW = new Date(2026, 11, 23, 14, 5).getTime();
const ago = (min: number): number => NOW - min * MIN;
const plain = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');
const ref = [{ deviceId: 'a', capability: 'measure_power' }];
const LAST = { a0: 'SELF', soc: 62, soc0: 62, res: 30, min: 10 };
const ERR = 'accu-apparaat niet gevonden in Homey';

const GOOD: FaultInput = {
  nowMs: NOW,
  mode: 'live',
  recorder: {
    startedAt: ago(600),
    storageError: null,
    enabled: true,
    offMs: null,
    lastTs: ago(1) / 1000,
    lastGoodTs: ago(1) / 1000,
  },
  plan: { lastRunAt: ago(3), lastOkAt: ago(3), lastError: null },
};
const rec = (over: object): FaultInput => ({
  ...GOOD,
  recorder: { ...GOOD.recorder!, ...over },
});
const plan = (over: object): FaultInput => ({
  ...GOOD,
  plan: { ...GOOD.plan!, ...over },
});

interface Seen {
  s: SettingsPage;
  overview: string;
  card: FakeEl | null;
  system: string;
}
function see(
  i: FaultInput,
  over: { start?: null; now?: object; status?: object } = {}
): Seen {
  const s = openSettings({ nested: true, nowMs: NOW });
  const faults = appFaults(i);
  s.page.ovNow = over.now ?? null;
  s.page.renderOverview(s.homey, {
    mode: i.mode,
    faults,
    status: {
      last: LAST,
      ...i.plan,
      steer: {
        mode: i.mode,
        live: { active: true, interlock: { ok: true, reasons: [] } },
      },
      ...over.status,
    },
    start:
      over.start === null
        ? null
        : startSteps({
            batteries: 1,
            roles: { grid: ref },
            planSaved: true,
            priceFormula: 'spot',
            groupSaved: true,
            mode: i.mode,
            periods: [],
          }),
  });
  const card = s.page.document.querySelector('#ovStartCard') as FakeEl | null;
  s.api['GET /ems/now'] = () => over.now ?? { socPct: 62, socketW: 0 };
  s.page.ux4SysBattery(s.homey);
  const r = i.recorder!;
  s.page.renderDatabase(s.homey, {
    storage: {
      layer: r.storageError ? null : 1,
      error: r.storageError,
      attempts: [],
    },
    recorder: {
      enabled: r.enabled,
      errors: [],
      lastMinute:
        r.lastTs === null
          ? null
          : {
              ts: r.lastTs,
              ok: r.lastTs === r.lastGoodTs ? 5 : 0,
              failed: r.lastTs === r.lastGoodTs ? 0 : 5,
              written: 5,
            },
    },
    growth: {},
    webApi: {},
    summary: {},
    lastValues: [],
    events: [],
    faults,
    plan: i.plan && {
      lastRunAt: i.plan.lastRunAt,
      lastOkAt: i.plan.lastOkAt ?? null,
    },
  });
  return {
    s,
    overview: card ? plain(card.textContent) : '',
    card,
    system: plain(s.byId('sysOk').textContent),
  };
}
const t = (k: string, map: Record<string, string> = {}): string =>
  plain(
    Object.entries(map).reduce(
      (x, [n, v]) => x.replace(`{${n}}`, v),
      nl('settings.' + k)
    )
  );
const NO_LIVE = t('firststeps.no_live');
const ALL_OK = t('data.ok_all');

/** 0.7.0: what is in sight: not what a closed fold holds. */
const inSight = (x: FakeEl): string =>
  plain(
    x.children
      .map(c =>
        typeof c === 'string' ? c : c.tag === 'details' ? '' : inSight(c)
      )
      .join(' ')
  );

describe('nothing wrong: "Nee" and "Ja, de app zelf werkt"', () => {
  it.each<[string, FaultInput, string?]>([
    ['all well', GOOD],
    [
      'a minute was missed',
      rec({ lastTs: ago(9) / 1000, lastGoodTs: ago(9) / 1000 }),
    ],
    ['every device failed once', rec({ lastGoodTs: ago(2) / 1000 })],
    [
      'one plan run failed',
      plan({ lastRunAt: ago(1), lastOkAt: ago(6), lastError: 'x' }),
      // 0.7.0: nothing to do, but not that it has all it needs.
      'notice.calm_plan',
    ],
    [
      'just started: no minute yet',
      rec({ startedAt: ago(4), lastTs: null, lastGoodTs: null }),
    ],
  ])('%s', (_name, i, calm) => {
    const r = see(i);
    expect(r.overview).toContain(t('day.calm'));
    expect(r.overview).toContain(calm ? t(calm) : NO_LIVE);
    expect(r.card!.querySelectorAll('.ux1-att')).toHaveLength(0);
    expect(r.system).toContain(ALL_OK);
  });

  it('just started: recording says that it begins, not that it fails', () => {
    const r = see(rec({ startedAt: ago(4), lastTs: null, lastGoodTs: null }));
    expect(r.system).toContain(t('data.ok_rec_start'));
    expect(r.system).not.toContain(t('data.ok_rec_none'));
  });

  it('the battery at 5 % that charges: no fault on either tab', () => {
    const now = { at: NOW, socPct: 5, socketW: 900, batteryW: 850 };
    const r = see(GOOD, { now });
    expect(r.overview).toContain(NO_LIVE);
    expect(r.system).toContain(ALL_OK);
    expect(r.system).toContain('5 % lading');
    // And one that does not charge is, on both.
    const still = see(GOOD, { now: { ...now, socketW: 3, batteryW: 0 } });
    expect(still.overview).toContain(t('data.ok_bat_low', { pct: '5' }));
    expect(still.system).toContain(t('data.ok_one'));
  });
});

describe('a fault is on both tabs, with the way to it', () => {
  const both = (r: Seen, bad = true): FakeEl => {
    expect(r.overview).not.toContain(NO_LIVE);
    expect(r.system).toContain(t('data.ok_one'));
    const lines = r.card!.querySelectorAll('.ux1-att');
    expect(lines).toHaveLength(1);
    expect(lines[0]!.classList.contains('ux1-att-bad')).toBe(bad);
    return lines[0]!;
  };

  it('recording stopped', () => {
    const r = see(rec({ lastTs: ago(60) / 1000, lastGoodTs: ago(60) / 1000 }));
    const line = both(r);
    expect(r.overview).toContain('Het opnemen lukt niet.');
    expect(r.overview).toContain('13:05');
    expect(r.system).toContain('de laatste minuut is van');
    // 0.7.0: what you do, and the sheet of recording, not the same message.
    expect(r.overview).toContain(t('notice.do_rec'));
    expect(line.querySelector('button')!.attrs['data-go']).toBe('record');
  });

  it('every device fails, or nothing was ever recorded', () => {
    const r = see(rec({ lastGoodTs: ago(60) / 1000 }));
    both(r);
    expect(r.system).toContain('geen enkel apparaat gelezen');
    const none = see(rec({ lastTs: null, lastGoodTs: null }));
    both(none);
    expect(none.overview).toContain(t('firststeps.att_rec_none'));
    expect(none.system).toContain(t('data.ok_rec_none'));
  });

  it('recording switched off: calm, with the tab to switch it on', () => {
    const r = see(rec({ enabled: false }));
    const line = both(r, false);
    expect(r.overview).toContain(t('firststeps.att_rec_off'));
    expect(line.querySelector('button')!.attrs['data-go']).toBe('record');
  });

  it('the storage is broken', () => {
    const r = see(rec({ storageError: 'schijf vol', lastTs: null }));
    expect(r.overview).toContain(
      t('firststeps.att_store', { err: 'schijf vol' })
    );
    expect(r.system).toContain('De opslag werkt niet: schijf vol');
  });

  it('files instead of the database: what it means, on both tabs', () => {
    const files = see(
      rec({
        layerMoved: {
          from: 1,
          to: 3,
          sinceMs: ago(5),
          error: 'database is locked',
        },
      })
    );
    const text = t('firststeps.att_store_files', { err: 'database is locked' });
    const line = both(files);
    expect(text).toContain('Je geschiedenis is daardoor niet te zien');
    expect(files.overview).toContain(text);
    expect(line.querySelector('button')!.attrs['data-go']).toBe('system');
    expect(files.system).toContain(text);
    expect(files.system).not.toContain('De opslag werkt:');
    const calm = see(
      rec({ layerMoved: { from: 3, to: 1, sinceMs: ago(5), error: null } })
    );
    expect(calm.overview).toContain(t('firststeps.att_store_new'));
    expect(calm.card!.querySelectorAll('.ux1-att-bad')).toHaveLength(0);
    expect(calm.system).toContain(t('firststeps.att_store_new'));
  });

  it('the plan fails after an earlier good one', () => {
    const i = plan({ lastRunAt: ago(1), lastOkAt: ago(60), lastError: ERR });
    const r = see(i);
    const line = both(r);
    expect(r.overview).toContain('Het laatste goede plan is van');
    expect(r.overview).toContain(ERR);
    // 0.7.0: what you do; no button to the same message further down.
    expect(r.overview).toContain(t('notice.do_plan'));
    expect(line.querySelector('button')!.attrs['data-go']).toBe('help');
    // Red on tab System too, with the time of the good plan, not of the run.
    expect(r.system).toContain('Er komt geen nieuw plan.');
    expect(r.system).toContain('13:05');
    expect(r.system).toContain(ERR);
    expect(r.system).not.toContain('Het laatste plan is van');
    // 0.7.0: at the blocks of the plan: "plan van 13:05".
    r.s.page.renderShadow(r.s.homey, {
      status: {
        lastRunAt: ago(1),
        lastOkAt: ago(60),
        lastError: ERR,
        last: { a0: 'SELF', soc: 40, blocks: '15-12 13:00-00:00 SELF 10%' },
      },
    });
    const head = plain(r.s.byId('shadow').querySelector('.ds-h')!.textContent);
    expect(head).toContain('plan van 13:05');
    expect(head).not.toContain('14:04');
  });

  it('an error for a programmer is on Overview in a fold only', () => {
    const down = 'GET /api/manager/devices/device: HTTP 503 (Unavailable)';
    const r = see(plan({ lastOkAt: ago(60), lastError: down }));
    both(r);
    expect(inSight(r.card!)).not.toMatch(/api|HTTP/);
    expect(r.card!.querySelector('details')!.textContent).toContain(down);
    // Nothing recorded either: one cause, one line.
    const two = see({
      ...plan({ lastOkAt: ago(60), lastError: down }),
      recorder: { ...GOOD.recorder!, lastGoodTs: ago(60) / 1000 },
    });
    both(two);
    expect(two.overview).toContain('Homey geeft de app geen gegevens');
    expect(two.overview).not.toMatch(/api|HTTP/);
    expect(two.system).toContain('geen enkel apparaat gelezen');
    expect(two.system).not.toContain('Er komt geen nieuw plan.');
  });

  it('no prices: calm on both tabs, with what the app does by itself', () => {
    const raw = 'prijzen: GET /api/manager/energy: HTTP 500 (NotFound)';
    const i = plan({
      lastOkAt: ago(600),
      lastError: raw,
      errorCode: 'no_prices',
    });
    const r = see(i);
    expect(r.overview).toContain(t('firststeps.att_prices'));
    expect(inSight(r.card!)).not.toMatch(/api|HTTP/);
    const lines = r.card!.querySelectorAll('.ux1-att');
    expect(lines).toHaveLength(1);
    expect(lines[0]!.classList.contains('ux1-att-bad')).toBe(false);
    expect(r.system).toContain(t('firststeps.att_prices'));
    expect(r.system).toContain(ALL_OK);
    expect(r.system).not.toMatch(/api|HTTP/);
  });

  it('no plan since the start: said once on the Today tab', () => {
    const i = plan({ lastRunAt: ago(1), lastOkAt: null, lastError: ERR });
    const r = see(i, { start: null, status: { last: null } });
    // 0.7.0: where it says what to do, and not once more at the plan.
    expect(r.overview).toContain(t('firststeps.att_plan_none'));
    r.s.page.renderShadow(r.s.homey, {
      mode: 'live',
      faults: appFaults(i),
      status: { lastRunAt: ago(1), lastError: ERR, last: null },
    });
    const all = plain(today(r.s).textContent);
    expect(all.split(ERR)).toHaveLength(2);
    expect(r.system).toContain(t('data.ok_plan_none'));
  });

  it('also when the steps are away because the app has no plan yet', () => {
    const r = see(rec({ lastTs: ago(60) / 1000, lastGoodTs: ago(60) / 1000 }), {
      start: null,
    });
    expect(r.overview).toContain(t('firststeps.title_todo'));
    expect(r.overview).toContain('Het opnemen lukt niet.');
  });

  it('nor do the other lines go with the steps: a plug, a battery, Live that waits', () => {
    const stale = [{ id: 'x', name: 'Koelkast', since: ago(3000) }];
    const status = { last: null, lastError: null, staleDevices: stale };
    const r = see({ ...GOOD, mode: 'off' }, { start: null, status });
    expect(r.overview).toContain('Geen meting meer van Koelkast');
    const low = see(
      { ...GOOD, mode: 'off' },
      { start: null, now: { at: NOW, socPct: 4, socketW: 3, batteryW: 0 } }
    );
    expect(low.overview).toContain(t('data.ok_bat_low', { pct: '4' }));
    // Starting: the first line of the tab says so, nothing to do.
    const young = {
      ...plan({ lastRunAt: null, lastOkAt: null }),
      recorder: { ...GOOD.recorder!, startedAt: ago(4) },
    };
    const begin = see(young, {
      start: null,
      status: { last: null, steer: null },
    });
    expect(begin.card).toBeNull();
  });
});
