import { describe, expect, it } from 'vitest';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.5.0: tab Bronnen shows which grid meter the app uses, since when
 * and why, and how each backup compares with meter 1; tab Meldingen has the
 * new kind "Netmeter gewisseld".
 */

const NBSP = String.fromCharCode(160);
const plain = (s: string): string => s.split(NBSP).join(' ');
const fill = (key: string, map: Record<string, string | number>): string =>
  Object.keys(map).reduce(
    (acc, k) => acc.split(`{${k}}`).join(String(map[k])),
    nl(key)
  );
const hm = (ms: number): string => {
  const d = new Date(ms);
  const two = (n: number) => (n < 10 ? '0' : '') + n;
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};

const P1 = { deviceId: 'p1', capability: 'measure_power' };
const P2 = { deviceId: 'p2', capability: 'measure_power' };
const BAT = { deviceId: 'bat', capability: 'measure_power.grid' };
const SWITCH = Date.parse('2026-12-15T13:10:00Z');
const BAD = Date.parse('2026-12-15T13:05:00Z');
// The page's clock: the same day, so its times are clock times only.
const NOW = SWITCH + 5 * 60_000;

function view(grid: unknown, current = [P1, P2, BAT]) {
  return {
    current: { grid: current },
    suggested: {},
    history: [],
    batteries: [],
    candidates: {
      grid: [
        { ...P1, name: 'P1 meter', value: 300, units: 'W', mirror: false },
        { ...P2, name: 'P1-meter', value: 288, units: 'W', mirror: false },
        { ...BAT, name: 'Thuisaccu', value: 290, units: 'W', mirror: false },
      ],
    },
    meters: {},
    grid,
  };
}

const meter = (slot: number, ref: typeof P1, over: object = {}) => ({
  slot,
  ...ref,
  batteryGrid: ref === BAT,
  w: 300,
  problem: null,
  problemSinceMs: null,
  diffW: null,
  avgDiffW: null,
  avgQuarters: 0,
  importDiffKwh: null,
  exportDiffKwh: null,
  ...over,
});

const ON_BACKUP = {
  active: 1,
  sinceMs: SWITCH,
  reason: 'no_value',
  fromSlot: 0,
  problemSinceMs: BAD,
  checkedMs: SWITCH,
  meters: [
    meter(0, P1, { w: null, problem: 'no_value', problemSinceMs: BAD }),
    meter(1, P2, {
      diffW: -12,
      avgDiffW: 10,
      avgQuarters: 96,
      importDiffKwh: 0.002,
      exportDiffKwh: -0.019,
    }),
    meter(2, BAT, { diffW: 4 }),
  ],
};

function open(v: unknown, nowMs = NOW) {
  const s = openSettings({ nowMs });
  s.api['GET /roles'] = () => v;
  s.settings.roles = { current: (v as { current: object }).current };
  s.page.showTab(s.homey, 'sources');
  const card = (): FakeEl => s.byId('srcRoles').querySelectorAll('.device')[0]!;
  return { s, card, text: () => plain(card().textContent) };
}

describe('Instellen, Meters en zon: the grid meters (0.5.0)', () => {
  it('three places for the grid role', () => {
    const { card } = open(view(ON_BACKUP));
    expect(card().querySelectorAll('select')).toHaveLength(3);
  });

  it('which meter is in use, since when, and why', () => {
    const { text } = open(view(ON_BACKUP));
    expect(text()).toContain(
      fill('settings.grid_failover.in_use_since', {
        meter: 'meter 2 (P1-meter)',
        time: hm(SWITCH),
      }) +
        ' ' +
        fill('settings.grid_failover.reason', {
          meter: 'meter 1 (P1 meter)',
          what: nl('settings.grid_failover.was_no_value'),
          time: hm(BAD),
        })
    );
    expect(text()).toContain(
      fill('settings.grid_failover.problem', {
        meter: 'Meter 1 (P1 meter)',
        what: nl('settings.grid_failover.now_no_value'),
        time: hm(BAD),
      })
    );
    expect(text()).toContain(
      fill('settings.grid_failover.checked', { time: hm(SWITCH) })
    );
  });

  it('per backup: now, over 24 hours and the counters', () => {
    const { text } = open(view(ON_BACKUP));
    // Review: the mean has no sign, and says so.
    expect(text()).toContain(
      'Meter 2 (P1-meter): verschil met meter 1 nu −12 W. Gemiddeld over de laatste 24 uur ± 10 W: hoger of lager telt allebei mee (per kwartier vergeleken).'
    );
    expect(text()).toContain(
      'Tellerstand tegenover meter 1: afname +0,002 kWh, teruglevering −0,019 kWh.'
    );
    // The battery's reading: no counters, only now, and the warning.
    expect(text()).toContain(
      'Meter 3 (netmeting van de thuisaccu): verschil met meter 1 nu +4 W.'
    );
    expect(text()).toContain(
      fill('settings.grid_failover.battery_note', {
        meter: 'Meter 3 (netmeting van de thuisaccu)',
      })
    );
  });

  it('back on meter 1, and a meter 1 that never failed', () => {
    const back = open(
      view({
        ...ON_BACKUP,
        active: 0,
        reason: 'back',
        meters: ON_BACKUP.meters.map(m => ({ ...m, problem: null })),
      })
    );
    expect(back.text()).toContain(
      fill('settings.grid_failover.in_use_back', {
        meter: 'meter 1 (P1 meter)',
        time: hm(SWITCH),
      })
    );
    const calm = open(
      view(
        {
          active: 0,
          sinceMs: null,
          reason: null,
          fromSlot: null,
          problemSinceMs: null,
          checkedMs: null,
          meters: [meter(0, P1), meter(1, P2)],
        },
        [P1, P2]
      )
    );
    expect(calm.text()).toContain(
      fill('settings.grid_failover.in_use', { meter: 'meter 1 (P1 meter)' })
    );
    expect(calm.text()).toContain(nl('settings.grid_failover.not_checked'));
    // Not checked yet: no empty numbers.
    expect(calm.text()).not.toContain('verschil met meter 1');
    expect(calm.text()).not.toContain(
      nl('settings.grid_failover.reason').slice(0, 6)
    );
  });

  // Review: a switch can last for days; "sinds 18:05" read as
  // today. Local times, as the page shows them.
  const NBH = String.fromCharCode(8209);
  const at = (d: number, h: number, m: number) =>
    new Date(2026, 11, d, h, m).getTime();
  const LATER = at(17, 9, 30); // do 17-12 09:30

  it('a time of another day shows the day too (back on meter 1)', () => {
    const { text } = open(
      view({
        ...ON_BACKUP,
        active: 0,
        reason: 'back',
        sinceMs: at(12, 18, 5),
        checkedMs: at(17, 9, 27),
        meters: ON_BACKUP.meters.map(m => ({ ...m, problem: null })),
      }),
      LATER
    );
    expect(text()).toContain(
      fill('settings.grid_failover.in_use_back', {
        meter: 'meter 1 (P1 meter)',
        time: `za 12${NBH}12 18:05`,
      })
    );
    // A check of today: the clock time only.
    expect(text()).toContain(
      fill('settings.grid_failover.checked', { time: '09:27' })
    );
  });

  it('a time of another day shows the day too (on a backup since days)', () => {
    const { text } = open(
      view({
        ...ON_BACKUP,
        reason: 'stale',
        sinceMs: at(15, 14, 10),
        problemSinceMs: at(14, 23, 50),
        checkedMs: at(16, 22, 0),
        meters: [
          meter(0, P1, { problem: 'stale', problemSinceMs: at(14, 23, 50) }),
          ...ON_BACKUP.meters.slice(1),
        ],
      }),
      LATER
    );
    expect(text()).toContain(
      fill('settings.grid_failover.in_use_since', {
        meter: 'meter 2 (P1-meter)',
        time: `di 15${NBH}12 14:10`,
      }) +
        ' ' +
        fill('settings.grid_failover.reason', {
          meter: 'meter 1 (P1 meter)',
          what: nl('settings.grid_failover.was_stale'),
          time: `ma 14${NBH}12 23:50`,
        })
    );
    expect(text()).toContain(
      fill('settings.grid_failover.problem', {
        meter: 'Meter 1 (P1 meter)',
        what: nl('settings.grid_failover.now_stale'),
        time: `ma 14${NBH}12 23:50`,
      })
    );
    expect(text()).toContain(
      fill('settings.grid_failover.checked', {
        time: `wo 16${NBH}12 22:00`,
      })
    );
  });

  it('just after midnight: 23:55 of yesterday shows the day, 00:05 not', () => {
    const { text } = open(
      view({
        ...ON_BACKUP,
        sinceMs: at(12, 23, 55),
        problemSinceMs: at(12, 23, 40),
        checkedMs: at(13, 0, 5),
      }),
      at(13, 0, 6)
    );
    expect(text()).toContain(
      fill('settings.grid_failover.in_use_since', {
        meter: 'meter 2 (P1-meter)',
        time: `za 12${NBH}12 23:55`,
      })
    );
    expect(text()).toContain(
      fill('settings.grid_failover.checked', { time: '00:05' })
    );
  });

  it('one grid meter: nothing new on the card', () => {
    const { text } = open(view(null, [P1]));
    expect(text()).not.toContain('In gebruik');
    expect(text()).not.toContain('verschil met meter 1');
  });

  it('another backup is saved at once: no numbers until the next run', () => {
    const two = { ...ON_BACKUP, meters: ON_BACKUP.meters.slice(0, 2) };
    const { s, card, text } = open(view(two, [P1, P2]));
    expect(text()).toContain('Meter 2 (P1-meter): verschil met meter 1 nu');
    const third = card().querySelectorAll('select')[2]!;
    third.value = 'bat|measure_power.grid';
    third.fire('change');
    expect(text()).toContain(
      fill('settings.grid_failover.compare_none', {
        meter: 'Meter 3 (netmeting van de thuisaccu)',
      })
    );
    expect(text()).toContain(
      fill('settings.grid_failover.battery_note', {
        meter: 'Meter 3 (netmeting van de thuisaccu)',
      })
    );
    // 0.7.0: saved with that; the old comparison is gone (other meters now).
    expect(
      (s.settings.roles as { current: { grid: unknown[] } }).current.grid
    ).toEqual([P1, P2, BAT]);
    expect(s.page.srcView.grid).toBeNull();
    expect(text()).not.toContain('verschil met meter 1');
  });

  it('an app without the comparison yet (older answer): no error', () => {
    const v = view(undefined, [P1, P2]);
    const { text } = open(v);
    expect(text()).toContain(
      fill('settings.grid_failover.compare_none', {
        meter: 'Meter 2 (P1-meter)',
      })
    );
  });
});

describe('Instellen, Meldingen: the kind "Netmeter gewisseld"', () => {
  it('shows, also with saved settings from before it existed', () => {
    const s = openSettings();
    s.api['GET /messages'] = () => ({
      settings: {
        kinds: { group: { timeline: true, flow: true } },
        planHours: [8, 20],
        reportHour: 7,
      },
      defaults: {},
      recent: [],
    });
    s.page.showTab(s.homey, 'notify');
    const box = s.byId('ntKinds').textContent;
    expect(box).toContain(nl('settings.notify.kind_meter'));
    expect(box).toContain(nl('settings.notify.kind_meter_note'));
  });
});
