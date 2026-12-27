import { describe, expect, it } from 'vitest';
import {
  nl,
  openSettings,
  today,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, round 2: the battery is out of reach or gives nothing new. Three
 * reviewers saw "Je accu laadt 1094 W", a green bar and "bijgewerkt 9 s
 * geleden" above data of five hours ago: that was when the page asked, not
 * when it was measured. Now the heading says that there is no contact, since
 * the last measurement, and the charge has the time it is of.
 */

const read = (x: string): string =>
  x
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const N = (k: string, map: Record<string, string> = {}): string =>
  Object.entries(map).reduce(
    (x, [n, v]) => x.replaceAll(`{${n}}`, v),
    read(nl(`settings.notice.${k}`))
  );
/** Tuesday 15-12-2026, local. */
const at = (h: number, m = 0, day = 15): number =>
  new Date(2026, 11, day, h, m).getTime();
const NOW = at(19, 5);
const MIN = 60_000;

const START = {
  steps: ['battery', 'sources', 'numbers', 'price', 'group'].map(id => ({
    id,
    done: true,
  })),
  done: 5,
  shadow: { advice: 'live', days: 5, need: 5 },
  sources: {},
};
function answer(mode: string, status: object = {}, live: object = {}) {
  return {
    mode,
    start: START,
    status: {
      lastRunAt: NOW - 2 * MIN,
      lastOkAt: NOW - 2 * MIN,
      last: {
        a0: 'SELF',
        soc: 27,
        soc0: 27,
        res: 0,
        min: 10,
        max: 100,
        blocks: '15-12 19:00-24:00 SELF 10%',
      },
      plan: {
        rows: Array.from({ length: 20 }, (_, i) => ({
          t: at(19) + i * 15 * MIN,
          a: 'SELF',
          soc: Math.max(10, 24 - i * 4),
        })),
      },
      steer: {
        mode,
        selfMode: 'self',
        live: {
          active: mode === 'live',
          interlock: { ok: true, reasons: [] },
          ...live,
        },
      },
      ...status,
    },
    report: null,
    today: [],
    sun: [],
  };
}
/** What it did at its last reading: charging, from the grid. */
const READ = {
  at: NOW,
  socPct: 27,
  socketW: 1094,
  batteryW: 1050,
  p1W: 3702,
  houseW: 2608,
};
const gone = (over: object = {}, away: object = {}): object => ({
  ...READ,
  batteryAway: { old: false, sinceMs: at(14, 5), chargesW: null, ...away },
  ...over,
});
function draw(r: object, now: object | null): SettingsPage {
  const s = openSettings({ nowMs: NOW, nested: true });
  s.page.activeTab = 'overview';
  s.page.ovNow = now;
  s.api['GET /ems/shadow'] = () => r;
  s.api['GET /ems/now'] = () => now;
  s.page.load(s.homey);
  s.page.refreshNow(s.homey);
  return s;
}
const top = (s: SettingsPage): FakeEl => s.byId('ovNowCard');
const head = (s: SettingsPage): string =>
  read(top(s).querySelector('.ux1-now-head')!.textContent);
const all = (s: SettingsPage): string => read(today(s).textContent);
const cell = (s: SettingsPage): string =>
  read(top(s).querySelector('.td-cell')!.textContent)
    .replace(/\s+/g, ' ')
    .trim();

describe('no contact with the battery', () => {
  it.each(['live', 'shadow', 'off'])(
    '%s: the heading, the grey battery, and of when the charge is',
    mode => {
      for (const old of [false, true]) {
        const s = draw(answer(mode), gone({}, { old }));
        expect(head(s)).toBe('Geen contact met je accu sinds 14:05');
        expect(top(s).querySelector('.ux1-now-head')!.attrs.role).toBe(
          'heading'
        );
        expect(cell(s)).toBe('27 % vol om 14:05');
        // 0.7.2: the battery itself, dashed and with stripes for its charge.
        expect(top(s).querySelector('.bt')!.className).toBe('bt bt-old');
        expect(top(s).querySelector('.bt-hatch')).not.toBeNull();
        expect(top(s).querySelector('.bt-fill')).toBeNull();
        // Nothing of then as if it is of now, on the whole tab.
        expect(all(s)).not.toContain('1.094 W');
        expect(all(s)).not.toContain('laadt uit het net');
        expect(read(top(s).textContent)).not.toMatch(/geleden|Leeg rond/);
        // Nor what the plan would do beside it, as the same or something else.
        expect(top(s).querySelector('.nw-sign')).toBeNull();
      }
    }
  );

  it('the time is of its last data, not of the plan run that missed it', () => {
    const s = draw(
      answer('live', {}, { active: true, awaySince: at(14, 11) }),
      gone()
    );
    expect(all(s)).not.toContain('14:11');
    expect(all(s).split('14:05').length).toBeGreaterThan(2);
    // On tab Sturing the same.
    s.page.showTab(s.homey, 'schedule');
    expect(read(s.byId('steerNow').textContent)).toContain('sinds 14:05');
    // A reading of an outage before this one says nothing about it.
    s.page.ovNow = gone({ at: at(10, 30) }, { sinceMs: at(10, 0) });
    s.page.load(s.homey);
    expect(read(s.byId('steerNow').textContent)).toContain('sinds 14:11');
  });

  it('the note of the last run does not say it once more', () => {
    // "Let op: live wacht: de accu is niet verbonden", right under "Dit plan
    // wordt nu niet uitgevoerd: er is geen contact met je accu."
    const notes = [
      'live wacht: de accu is niet verbonden',
      'de prijzen van morgen zijn geschat',
    ];
    const day = (now: object): string =>
      read(draw(answer('live', { notes }), now).byId('shadow').textContent);
    expect(day(gone())).not.toContain('live wacht');
    expect(day(gone())).toContain('Let op: de prijzen van morgen');
    // With a reading it is news: that run did not find the battery.
    expect(day(READ)).toContain('Let op: live wacht');
  });

  it('since yesterday: with the day', () => {
    const s = draw(answer('shadow'), gone({}, { sinceMs: at(23, 40, 14) }));
    expect(head(s)).toBe('Geen contact met je accu sinds ma 14-12 23:40');
    expect(cell(s)).toBe('27 % vol ma 14-12 23:40');
  });

  it('nobody knows since when, or how full it was', () => {
    const s = draw(answer('shadow'), gone({}, { sinceMs: null }));
    expect(head(s)).toBe(N('gone_bare'));
    expect(cell(s)).toBe(`27 % vol ${N('at_none')}`);
    // Not in Homey any more: no charge of now. That of the last plan has a time.
    const bare = draw(
      answer('shadow', { lastOkAt: at(18, 3) }),
      gone({ socPct: null }, { sinceMs: null })
    );
    expect(cell(bare)).toBe('27 % vol om 18:03');
  });

  // The app started again meanwhile: the battery has no charge yet, and the
  // plan of every five minutes counts with 0 % then (an empty tile).
  it('a charge nobody knows is not 0 %, let alone of a minute ago', () => {
    for (const mode of ['live', 'shadow', 'off']) {
      const r = answer(mode, { lastOkAt: NOW - MIN });
      const last = {
        ...r.status.last,
        soc: 0,
        soc0: 0,
        blocks: '15-12 19:00-24:00 SELF 0%',
      };
      const s = draw(
        { ...r, status: { ...r.status, last } },
        gone({ socPct: null, socketW: null, batteryW: null }, { sinceMs: null })
      );
      expect(head(s)).toBe(N('gone_bare'));
      expect(cell(s)).toBe('');
      expect(read(s.byId('ovStartCard').textContent)).toContain(
        'Laatste gegevens: onbekend.'
      );
      expect(read(top(s).textContent)).not.toMatch(/\b0 %|19:0[45]|minimum/);
      // Nor at "Nu" of the day.
      expect(s.page.tdLive(s.homey, s.page.lastShadow)).toMatchObject({
        away: true,
        soc: null,
      });
    }
  });

  it('a new user without a plan: said as well', () => {
    const r = answer('shadow');
    const s = draw({ ...r, status: { ...r.status, last: null } }, gone());
    expect(head(s)).toBe('Geen contact met je accu sinds 14:05');
  });

  it('one of two batteries: said so', () => {
    const s = draw(
      answer('shadow'),
      gone({
        batteries: [
          { id: 'a', name: 'Schuur', socPct: 60, w: 0 },
          { id: 'b', name: 'Garage', socPct: 5, w: 0 },
        ],
      })
    );
    expect(head(s)).toBe(N('gone_many', { when: '14:05' }));
  });

  it('its plug shows that it charges: that warning stays', () => {
    const s = draw(answer('live'), gone({}, { chargesW: 2486 }));
    expect(read(top(s).textContent)).toContain(
      'de accu laadt nu met 2.486 W (gemeten met zijn stekker)'
    );
  });

  it('the reading comes in after the plan: the whole tab follows it', () => {
    const s = openSettings({ nowMs: NOW, nested: true });
    s.page.activeTab = 'overview';
    s.api['GET /ems/shadow'] = () => answer('live');
    s.page.load(s.homey); // no reading yet
    expect(read(s.byId('planMode').textContent)).toBe('');
    s.api['GET /ems/now'] = () => gone();
    s.page.refreshNow(s.homey);
    expect(read(s.byId('planMode').textContent)).toBe(N('plan_away'));
    expect(read(s.byId('ovStartCard').textContent)).toContain('14:05');
    s.api['GET /ems/now'] = () => READ;
    s.page.refreshNow(s.homey);
    expect(read(s.byId('planMode').textContent)).toBe('');
    expect(read(s.byId('ovStartCard').textContent)).not.toContain('14:05');
  });

  it('back again: as before, at the next reading', () => {
    const s = draw(answer('live'), gone());
    s.api['GET /ems/now'] = () => READ;
    s.page.refreshNow(s.homey);
    expect(head(s)).toBe('Je accu laadt 1.094 W uit het net');
    expect(cell(s)).toMatch(/^27 % vol bijgewerkt \d+ s geleden$/);
    expect(top(s).querySelector('.bt')!.className).toBe('bt bt-charge');
  });

  it('Inzicht, Accu says the same', () => {
    const s = openSettings({ nowMs: NOW });
    const card = s.page.batteryNowCard(s.homey, gone()) as FakeEl;
    expect(read(card.textContent)).toContain(
      'Geen contact met je accu sinds 14:05'
    );
    expect(read(card.textContent)).toContain('27 % vol om 14:05');
    expect(read(card.textContent)).not.toMatch(/1094|geleden/);
  });

  it('nor how fast it may charge "now"', () => {
    // "Cellen 16,5 °C · mag nu laden tot 2.400 W" stood under "Geen contact".
    const lines = (reading: object): string => {
      const s = openSettings({ nowMs: NOW, nested: true });
      s.page.activeTab = 'battery';
      s.page.planCold = { map: { now: { cellC: 16.5, w: 2400 } } };
      s.api['GET /ems/now'] = () => reading;
      (s.page.loadBatteryNow as (h: unknown) => void)(s.homey);
      return read(s.byId('battNow').textContent);
    };
    expect(lines(READ)).toContain('mag nu laden tot 2.400 W');
    expect(lines(gone())).toContain('Geen contact met je accu sinds 14:05');
    expect(lines(gone())).not.toContain('mag nu laden');
  });

  it('"Alle waarden van nu": no power of then in the tile of the battery', () => {
    const s = draw(answer('live'), gone());
    const tile = read(s.byId('ovAllNow').textContent);
    expect(tile).toContain('geen contact');
    expect(tile).not.toContain('laadt');
  });
});

describe('the page itself gets no new reading', () => {
  it('for a minute: nothing special; for longer: no "now" any more', () => {
    const s = draw(answer('live'), { ...READ, at: NOW - 4 * MIN });
    delete s.api['GET /ems/now'];
    s.page.refreshNow(s.homey);
    expect(head(s)).toBe('Je accu laadt 1.094 W uit het net');
    s.page.ovNow = { ...READ, at: at(17, 20) };
    s.page.refreshNow(s.homey);
    expect(head(s)).toBe('Geen nieuwe gegevens sinds 17:20');
    expect(cell(s)).toBe('27 % vol om 17:20');
    expect(all(s)).not.toContain('1.094 W');
    expect(read(s.byId('ovStartCard').textContent)).toContain(N('lost_do'));
  });

  it('an old reading alone is no reason: the next one is on its way', () => {
    // The phone showed another app for an hour.
    const s = openSettings({ nowMs: NOW, nested: true });
    s.page.activeTab = 'overview';
    s.page.ovNow = { ...READ, at: at(18, 0) };
    s.api['GET /ems/shadow'] = () => answer('live');
    s.api['GET /ems/now'] = () => READ;
    s.page.renderOverview(s.homey, answer('live'));
    expect(read(s.byId('overview').textContent)).not.toContain(
      'Geen nieuwe gegevens'
    );
  });
});
