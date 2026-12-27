import { describe, expect, it } from 'vitest';
import { nl, openSettings, type SettingsPage } from './page-runner';

/**
 * 0.6.8, after 23-12-2026: tab Systeem said "Ja, alles werkt" while the
 * battery stood at 0 % with a fault. What it says is about the app only; the
 * battery has a line of its own. And tab Overzicht warns when a battery out of
 * reach charges by itself.
 */
const read = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');
const NOW = Date.parse('2026-12-23T07:40:00Z');
const DATA = (k: string): string => nl(`settings.data.${k}`);

const DB = {
  storage: { layer: 1, attempts: [] },
  recorder: {
    enabled: true,
    errors: [],
    lastMinute: { ts: NOW / 1000 - 60, ok: 5, failed: 0, written: 5 },
  },
  growth: {},
  webApi: {},
  summary: {},
  lastValues: [],
  events: [],
};

/** Tab Systeem with this answer of GET /ems/now ('fail': an error). */
function verdict(now: object | null | 'fail'): string {
  const s = openSettings({ nowMs: NOW });
  if (now !== 'fail') s.api['GET /ems/now'] = () => now;
  s.page.renderDatabase(s.homey, DB);
  expect(read(s.byId('sysOk').textContent)).toContain(DATA('ok_bat_wait'));
  s.page.ux4SysBattery(s.homey);
  return read(s.byId('sysOk').textContent);
}
const at = { at: NOW, p1W: 300, socketW: 37 };

describe('Hulp, Systeem: “Werkt de app?”', () => {
  it('says that it is about the app, also when all is well', () => {
    const t = verdict({ ...at, socPct: 45 });
    expect(t).toContain('Ja, de app zelf werkt.');
    expect(t).toContain('De accu geeft gegevens door: 45 % lading.');
    expect(t).toContain(DATA('ok_scope'));
    expect(DATA('ok_scope')).toContain('app van de fabrikant');
  });

  it('never “ja” for a battery below 8 %, away or with old data', () => {
    const away = { sinceMs: NOW - 300_000, chargesW: null };
    const cases: Array<[object, string]> = [
      [{ ...at, socPct: 0 }, 'De accu meldt 0 % lading.'],
      [{ ...at, socPct: 7.6 }, 'De accu meldt 7 % lading.'],
      [
        { ...at, socPct: 45, batteryAway: { ...away, old: false } },
        'De app kan de accu niet bereiken.',
      ],
      [
        { ...at, socPct: 45, batteryAway: { ...away, old: true } },
        'De accu geeft geen nieuwe gegevens door.',
      ],
      [
        {
          ...at,
          socPct: 40,
          batteries: [{ socPct: 77 }, { socPct: 3 }],
        },
        'De accu meldt 3 % lading.',
      ],
    ];
    for (const [now, line] of cases) {
      const t = verdict(now);
      expect(t).not.toContain(DATA('ok_all'));
      expect(t).toContain(DATA('ok_one'));
      expect(t).toContain(line);
      expect(t).toContain('in de app van de fabrikant');
    }
  });

  it('a battery that could not be looked at is said, and is no fault', () => {
    for (const now of [null, 'fail', { ...at, socPct: null }] as const) {
      const t = verdict(now);
      expect(t).toContain(DATA('ok_bat_unknown'));
      expect(t).toContain(DATA('ok_all'));
    }
  });

  it('the tab asks for it when it opens', () => {
    const s = openSettings({ nowMs: NOW });
    let asked = 0;
    s.api['GET /ems/now'] = () => {
      asked++;
      return { ...at, socPct: 45 };
    };
    s.page.showTab(s.homey, 'system');
    expect(asked).toBe(1);
  });
});

describe('tab Vandaag: it charges and the app cannot reach it', () => {
  const card = (away?: object, mode = 'shadow'): string => {
    const s = openSettings({ nowMs: NOW });
    s.page.ovNow = {
      at: NOW,
      socPct: 2,
      socketW: 2486,
      p1W: 2780,
      houseW: 300,
      ...(away ? { batteryAway: away } : {}),
    };
    return read(
      (
        s.page.nowCard(s.homey, {
          status: {
            lastRunAt: NOW,
            last: { a0: 'SELF', soc: 2, soc0: 2, res: 0, min: 10 },
            steer: { mode, selfMode: 'self', live: { active: false } },
          },
        }) as { textContent: string }
      ).textContent
    );
  };
  const LINE = 'de accu laadt nu met 2.486 W (gemeten met zijn stekker)';

  it('says that it cannot lower it, and to be careful on the group', () => {
    for (const mode of ['off', 'shadow', 'live']) {
      const t = card({ old: false, sinceMs: NOW, chargesW: 2486 }, mode);
      expect(t).toContain(LINE);
      expect(t).toContain('zware apparaten op dezelfde groep');
    }
  });

  it('not while it can be reached, or the plug shows no charge', () => {
    expect(card()).not.toContain(LINE);
    expect(card({ old: false, sinceMs: null, chargesW: null })).not.toContain(
      'zware apparaten'
    );
    expect(card({ old: true, sinceMs: NOW, chargesW: 2486 })).not.toContain(
      'zware apparaten'
    );
  });
});

describe('tab Vandaag: what is wrong with the battery, as Hulp, Systeem', () => {
  const start = {
    steps: ['battery', 'sources', 'numbers', 'price', 'group'].map(id => ({
      id,
      done: true,
    })),
    done: 5,
    shadow: { advice: 'live', days: 5, need: 5 },
    sources: {},
  };
  /** The tab, drawn with one answer and then read again with another. */
  function overview(
    first: object,
    o: { mode?: string; awaySince?: number; then?: object } = {}
  ): { now: string; todo: string } {
    const mode = o.mode ?? 'live';
    const s = openSettings({ nowMs: NOW });
    s.page.lastShadow = {
      start,
      status: {
        lastRunAt: NOW,
        last: { a0: 'SELF', soc: 45, soc0: 45, res: 0, min: 10 },
        steer: {
          mode,
          selfMode: 'self',
          live: {
            active: mode === 'live',
            ...(o.awaySince ? { awaySince: o.awaySince } : {}),
          },
        },
      },
    };
    s.page.ovNow = first;
    s.page.activeTab = 'overview';
    s.api['GET /ems/now'] = () => o.then ?? first;
    s.page.renderOverview(s.homey, s.page.lastShadow);
    s.page.refreshNow(s.homey);
    const text = (id: string) => read(s.byId(id).textContent);
    return { now: text('ovNowCard'), todo: text('ovStartCard') };
  }
  const good = { ...at, socPct: 45, batteryW: 0 };
  const gone = (old: boolean, chargesW: number | null = null) => ({
    ...good,
    batteryAway: { old, sinceMs: NOW - 5 * 3_600_000, chargesW },
  });
  const AWAY = 'De app kan de accu niet bereiken. Laatste gegevens:';
  const OLD = 'De accu geeft geen nieuwe gegevens door. Laatste gegevens:';
  const LOW = 'De accu meldt 0 % lading. Onder 8 % hoort hij';
  const HEAD = 'Geen contact met je accu sinds ';
  const TITLE = nl('settings.firststeps.title_todo');

  // 0.7.0, round 2: the heading says it, and what to do stands where that is
  // asked; "zie bovenaan dit tabblad" sent people from one to the other.
  it('out of reach or old data: said in Schaduw and in Live', () => {
    for (const mode of ['shadow', 'live']) {
      for (const [now, line] of [
        [gone(false), AWAY],
        [gone(true), OLD],
        [gone(true, 2486), OLD],
      ] as const) {
        const t = overview(now, { mode });
        expect(t.now).toContain(HEAD);
        expect(t.now).not.toContain(line);
        expect(t.todo).toContain(TITLE);
        expect(t.todo).toContain(line);
        expect(t.todo).not.toContain(nl('settings.day.calm'));
      }
    }
  });

  it('once, not twice: Live that waits, and a plug that charges', () => {
    const live = overview(gone(false), { awaySince: NOW - 60_000 });
    expect(live.todo.split('De accu is sinds')).toHaveLength(2);
    expect(live.now + live.todo).not.toContain(AWAY);
    const plug = overview(gone(false, 2486), { mode: 'shadow' });
    expect(plug.now).toContain('De app kan hem niet bereiken');
    expect(plug.now).not.toContain(AWAY);
    expect(plug.todo.split(AWAY)).toHaveLength(2);
  });

  it('below 8 % while it does not charge', () => {
    expect(overview({ ...good, socPct: 0 }).todo).toContain(LOW);
    const two = { ...good, batteries: [{ socPct: 80 }, { socPct: 0.4 }] };
    expect(overview(two).todo).toContain(LOW);
    for (const x of [
      { socPct: 8 },
      { socPct: 3, socketW: 900 },
      // Its own panels charge it; the plug shows nothing.
      { socPct: 3, socketW: 0, batteryW: 400 },
    ]) {
      const t = overview({ ...good, ...x });
      expect(t.now + t.todo).not.toContain('hoort hij zichzelf');
    }
  });

  const CALM = nl('settings.day.calm');
  it('all is well: nothing to do comes and goes with the next look', () => {
    const well = overview(good);
    expect(well.todo).toContain(CALM);
    expect(well.now).not.toContain('fabrikant');
    expect(overview(good, { then: gone(false) }).todo).toContain(AWAY);
    const back = overview(gone(false), { then: good });
    expect(back.todo).not.toContain(AWAY);
    expect(back.todo).toContain(CALM);
  });
});

describe('tab Sturing: what the choices do is said beforehand', () => {
  const steer = (extra: object, batteries?: object): SettingsPage => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderSteer(s.homey, {
      lastRunAt: NOW,
      last: { a0: 'HOLD', soc: 52, soc0: 52, res: 30, min: 10 },
      steer: {
        mode: 'shadow',
        selfMode: 'self',
        live: { active: false, interlock: { ok: true, reasons: [] } },
        ...extra,
      },
      ...(batteries ? { batteries } : {}),
    });
    return s;
  };
  const line = (s: SettingsPage, id: string): string | null =>
    s.byId(id).hidden ? null : read(s.byId(id).textContent);

  it('with two batteries: before the tick, and after it', () => {
    const two = steer({}, { set: true, list: [] });
    expect(line(two, 'sunHoldNow')).toBe(nl('settings.sunhold.blocked'));
    expect(two.byId('sunHoldNow').className).toBe('muted');
    expect(line(two, 'shaveNow')).toBe(nl('settings.shave.many'));
    // Two paired, one in use: the limit works, storing the sun does not.
    const one = steer({}, { set: false, list: [] });
    expect(line(one, 'sunHoldNow')).toBe(nl('settings.sunhold.blocked'));
    expect(line(one, 'shaveNow')).toBeNull();
    expect(line(steer({}), 'sunHoldNow')).toBeNull();
  });

  it('"not measured yet" goes once the log has a real result', () => {
    const sun = (rows: object[]) =>
      line(
        steer({ sun: { on: true, phase: 'idle', rows, days: [] } }),
        'sunHoldMeasure'
      );
    expect(sun([])).toBe(nl('settings.sunhold.measure_new'));
    expect(sun([{ in: 400, p: 1 }])).toBe(nl('settings.sunhold.measure_new'));
    expect(sun([{ in: 0 }])).toBe(nl('settings.sunhold.measure_new'));
    expect(sun([{ in: 400 }])).toBe(nl('settings.sunhold.measure_done'));
    expect(line(steer({}), 'sunHoldMeasure')).toBe(
      nl('settings.sunhold.measure_new')
    );
    expect(nl('settings.sunhold.honest')).not.toContain('gemeten');
  });
});
