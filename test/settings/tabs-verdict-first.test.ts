import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  choose,
  giveUp,
  nl,
  openSettings,
  said,
  takeBack,
  type FakeEl,
} from './page-runner';

/**
 * 0.5.6 (the light variant): each tab opens with its verdict and the
 * details fold away. Plan says that the plan is not carried out in Schaduw;
 * Accu shows the efficiency before the days and only the newest day open;
 * Apparaten starts with the start advice and folds its forms; Zon en weer
 * shows the weather before the check of the forecast; Systeem starts with
 * "Werkt alles?" and the export; Meldingen with what the app said; Uitleg
 * en hulp with "Eerste stappen" and its topics folded.
 */

const html = readFileSync(
  path.join(__dirname, '../../settings/index.html'),
  'utf8'
);
const NBSP = String.fromCharCode(160);
const read = (s: string): string => s.split(NBSP).join(' ');
const fill = (key: string, map: Record<string, string | number>): string =>
  Object.keys(map).reduce(
    (text, k) => text.split(`{${k}}`).join(String(map[k])),
    nl(key)
  );
/** The place of a tag with this id in the page. */
const place = (id: string): number => {
  const i = html.indexOf(`id="${id}"`);
  expect(i, id).toBeGreaterThan(0);
  return i;
};
const inOrder = (ids: string[]): void => {
  const at = ids.map(place);
  expect(at).toEqual([...at].sort((a, b) => a - b));
};

const at = (h: number, m = 0, day = 15): number =>
  new Date(2026, 11, day, h, m).getTime();
const NOW = at(19, 5);

const status = (steer: unknown): Record<string, unknown> => ({
  lastRunAt: NOW - 60_000,
  steer,
  last: {
    a0: 'SELF',
    soc0: 27,
    soc: 27,
    n: 8,
    res: 0,
    min: 10,
    net: 4.06,
    refNet: 4.06,
    cost: 4.06,
    refCost: 4.06,
    blocks: '15-12 19:00-00:00 SELF 10%',
  },
  reasons: ['het huis vraagt ± 3,0 kWh'],
  plan: {
    rows: [0, 1, 2, 3].map(k => ({
      t: at(19) + k * 900_000,
      a: 'SELF',
      soc: 14 - k,
      p: 0.3,
      rw: 0,
      dw: 0,
    })),
  },
});

describe('the command of the cards in the page', () => {
  it('Inzicht, Accu: now, the efficiency, then the days', () => {
    inOrder(['battNow', 'battEff', 'balance']);
  });

  it('Inzicht, Apparaten: the advice, always on, the use; the forms last', () => {
    // 0.7.2: the peaks may ask something, so the sheet does not end with them.
    inOrder([
      'applAdvice',
      'usageBase',
      'usageUse',
      'applPeaksSec',
      'usagePeaks',
      'usageProfile',
      'applSetup',
      'applDevices',
      'applLamps',
      'lampProbe',
    ]);
  });

  it('Inzicht, Zon: the days, the weather, then the rest', () => {
    inOrder(['solar', 'weather', 'solarMore']);
  });

  it('Hulp, Systeem: the status, the export, the batteries, then the folds', () => {
    inOrder([
      'sysOk',
      'exportBtn',
      'devices',
      'sysEventsSec',
      'sysEvents',
      'sysTestSec',
      'selftest',
      'sysDbSec',
      'database',
    ]);
  });

  it('Instellen, Meldingen: what the app said before the choices', () => {
    inOrder(['ntRecent', 'ntKinds', 'ntWhenSec', 'ntHours', 'ntReport']);
  });

  it('the parts that fold are closed when the page opens', () => {
    const s = openSettings();
    for (const id of [
      'applPeaksSec',
      'applSetup',
      'sysEventsSec',
      'sysTestSec',
      'sysDbSec',
      'ntWhenSec',
      'ntPushSec',
      'recTips',
    ]) {
      const part = s.byId(id);
      expect(part.tag, id).toBe('details');
      expect(part.open, id).toBeFalsy();
      expect(html).not.toContain(`id="${id}" open`);
    }
  });
});

describe('tab Plan: the mode in words', () => {
  const mode = (steer: unknown): { text: string; title: string } => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, { status: status(steer) });
    return {
      text: read(s.byId('planMode').textContent),
      title: read(s.byId('shadow').querySelector('.ds-h h4')!.textContent),
    };
  };

  it('Schaduw: the plan is not carried out, and who steers', () => {
    const m = mode({ mode: 'shadow' });
    // 0.7.0: the mode itself stands above every sheet.
    expect(m.text).toBe(
      fill('settings.shadow.mode_shadow_note', {
        who: nl('settings.overview.who_other'),
      })
    );
    expect(m.title).toBe('Wat de app zou doen');
  });

  it('Live and steering: no note, the blocks are what the battery will do', () => {
    const m = mode({ mode: 'live', live: { active: true } });
    expect(m.text).toBe('');
    expect(m.title).toBe('Wat de accu gaat doen');
  });

  it('Live but not steering now says so', () => {
    const m = mode({ mode: 'live', live: { active: false } });
    expect(m.text).toContain('wordt op dit moment niet uitgevoerd');
    // The list below may not say the opposite.
    expect(m.title).toBe('Wat de app zou doen');
  });

  it('Uit: an old plan that is not carried out', () => {
    expect(mode({ mode: 'off' }).text).toBe(
      fill('settings.shadow.mode_off_note', {
        who: nl('settings.overview.who_other'),
      })
    );
  });

  it('the cost line names the period and both ways', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, { status: status({ mode: 'shadow' }) });
    const text = read(s.byId('shadow').textContent);
    expect(text).toContain('Stroomkosten');
    expect(text).toContain(
      '€ 4,06. Dat is even duur als met alleen zelfconsumptie (€ 4,06). Wat er'
    );
    expect(text).not.toContain('zonder sturing');
    // 0.7.2: the same reserve, when the plan keeps one.
    const kept = status({ mode: 'shadow' }) as { last: object };
    kept.last = { ...kept.last, res: 30 };
    s.page.renderShadow(s.homey, { status: kept });
    expect(read(s.byId('shadow').textContent)).toContain(
      '€ 4,06. Dat is even duur als met alleen zelfconsumptie (€ 4,06, zelfde reserve). Wat er'
    );
  });
});

describe('Inzicht, Accu: one line per day, the newest open', () => {
  const day = (date: string): Record<string, unknown> => ({
    date,
    quarters: 96,
    meterInKwh: 2,
    meterOutKwh: 1.5,
    batteryInKwh: 1.8,
    batteryOutKwh: 1.6,
    pvDcKwh: 0,
    standbyW: 36,
    socStart: 40,
    socEnd: 40,
    efficiency: 0.75,
    effWhy: null,
  });

  it('the first day is open, the others closed with their numbers', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderBalance(s.homey, [
      {
        name: 'accu',
        meterName: 'stekker',
        days: [day('2026-12-15'), day('2026-12-14'), day('2026-12-13')],
      },
    ]);
    const folds = s
      .byId('balance')
      .querySelectorAll('details')
      .filter(d => d.className.includes('ux4-fold'));
    expect(folds.map(f => f.open)).toEqual([true, false, false]);
    const line = read(folds[1]!.querySelector('summary')!.textContent);
    expect(line).toContain('bij de stekker: 2,00 kWh erin · 1,50 kWh eruit');
    // The card itself is still there, inside the line.
    expect(folds[1]!.querySelectorAll('.card')).toHaveLength(1);
    // The explanation is one closed fold at the end.
    const how = s
      .byId('balance')
      .querySelectorAll('details')
      .filter(
        d =>
          d.querySelector('summary')!.textContent ===
          nl('settings.balance.how_title')
      );
    expect(how).toHaveLength(1);
    expect(how[0]!.open).toBe(false);
  });

  it('a fold the user opened stays open after a refresh', () => {
    const s = openSettings({ nowMs: NOW });
    const draw = (): FakeEl[] => {
      s.page.renderBalance(s.homey, [
        {
          name: 'accu',
          meterName: 'stekker',
          days: [day('2026-12-15'), day('2026-12-14')],
        },
      ]);
      return s
        .byId('balance')
        .querySelectorAll('details')
        .filter(d => d.className.includes('ux4-fold'));
    };
    const second = draw()[1]!;
    second.open = true;
    second.fire('toggle');
    expect(draw()[1]!.open).toBe(true);
  });
});

describe('Hulp, Systeem: "Werkt alles?"', () => {
  const db = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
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
    ...over,
  });

  it('all fine: yes, with a line per thing', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderDatabase(s.homey, db());
    const text = read(s.byId('sysOk').textContent);
    expect(text).toContain(nl('settings.data.ok_all'));
    // 0.7.0: in plain words; its technical name folded under "Technisch".
    expect(text).toContain('De opslag werkt: de database op je Homey.');
    const tech = s.byId('sysOk').querySelector('details')!;
    expect(read(tech.textContent)).toBe(
      `${nl('settings.firstuse.tech')}Opslag: ${nl('settings.db.layer1')}.`
    );
    expect(tech.open).toBe(false);
    expect(text).toContain('Het opnemen loopt');
  });

  it('recording off and no storage: says how many points and which', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderDatabase(
      s.homey,
      db({
        storage: { layer: null, error: 'schijf vol', attempts: [] },
        recorder: { enabled: false, errors: [], lastMinute: null },
      })
    );
    const text = read(s.byId('sysOk').textContent);
    expect(text).toContain(fill('settings.data.ok_some', { n: 2 }));
    expect(text).toContain('De opslag werkt niet: schijf vol');
    expect(text).toContain(nl('settings.data.ok_rec_off'));
  });

  it('a minute that is old counts as a point', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderDatabase(
      s.homey,
      db({
        recorder: {
          enabled: true,
          errors: [],
          lastMinute: { ts: NOW / 1000 - 3600, ok: 5, failed: 0, written: 5 },
        },
        // 0.6.9: how old is too old is the rule of the app (app-faults.ts).
        faults: [{ code: 'rec_old', bad: true, sinceMs: NOW - 3_600_000 }],
      })
    );
    expect(read(s.byId('sysOk').textContent)).toContain(
      nl('settings.data.ok_one')
    );
  });

  it('the events: the newest five in view, the rest behind one line', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderDatabase(
      s.homey,
      db({
        events: Array.from({ length: 8 }, (_, i) => ({
          ts: 1000 - i,
          kind: i === 0 ? 'gap' : 'made_up',
          text: `e${i}`,
        })),
      })
    );
    const box = s.byId('sysEvents');
    const tables = box.querySelectorAll('table');
    expect(tables).toHaveLength(2);
    expect(tables[0]!.querySelectorAll('tr')).toHaveLength(5);
    const older = box.querySelectorAll('details');
    expect(older).toHaveLength(1);
    expect(older[0]!.open).toBe(false);
    expect(older[0]!.querySelectorAll('tr')).toHaveLength(3);
    // A known kind in a plain word, an unknown one as it is.
    expect(tables[0]!.textContent).toContain(nl('settings.db.ev_gap'));
    expect(tables[0]!.textContent).toContain('made_up');
    expect(s.byId('sysEventsV').textContent).toContain('8 · ');
  });

  // 0.7.1: one after every connection with the battery (control-note.ts), so
  // it is often the newest, in the title line too.
  it('what the battery says of its own control: also in a plain word', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderDatabase(
      s.homey,
      db({ events: [{ ts: 1000, kind: 'battery_control', text: 'on' }] })
    );
    for (const id of ['sysEvents', 'sysEventsV']) {
      const text = s.byId(id).textContent;
      expect(text).toContain(nl('settings.db.ev_battery_control'));
      expect(text).not.toContain('battery_control');
    }
  });
});

describe('Instellen, Meldingen: the newest three in view', () => {
  it('folds the older ones', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderNotifyRecent(
      s.homey,
      [1, 2, 3, 4, 5].map(i => ({ ts: i, text: `plan (tijdlijn): m${i}` }))
    );
    const box = s.byId('ntRecent');
    const older = box.querySelectorAll('details');
    expect(older).toHaveLength(1);
    expect(older[0]!.open).toBe(false);
    expect(older[0]!.querySelector('summary')!.textContent).toBe(
      fill('settings.notify.recent_older', { n: 2 })
    );
    expect(older[0]!.querySelectorAll('.nt-msg')).toHaveLength(2);
    expect(box.querySelectorAll('.nt-msg')).toHaveLength(5);
  });

  it('0.6.7: more than the app sends: says how many there were', () => {
    const list = Array.from({ length: 40 }, (_, i) => ({
      ts: 100 - i,
      text: `plan (tijdlijn): m${i}`,
    }));
    const label = (total?: unknown): string => {
      const s = openSettings({ nowMs: NOW });
      s.page.renderNotifyRecent(s.homey, list, total);
      return s.byId('ntRecent').querySelector('summary')!.textContent;
    };
    expect(label(120)).toBe('Oudere meldingen (37 van 117, laatste 14 dagen)');
    // All of them are here, or an answer without a total.
    expect(label(40)).toBe(fill('settings.notify.recent_older', { n: 37 }));
    expect(label()).toBe(fill('settings.notify.recent_older', { n: 37 }));
  });

  it('three or fewer: no fold', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderNotifyRecent(s.homey, [{ ts: 1, text: 'x' }]);
    expect(s.byId('ntRecent').querySelectorAll('details')).toHaveLength(0);
  });
});

describe('Uitleg en hulp: first steps and folded topics', () => {
  const open = (): ReturnType<typeof openSettings> => {
    const s = openSettings();
    s.page.renderHelp(s.homey);
    return s;
  };

  it('"Eerste stappen" stands before the contents, with six steps', () => {
    const s = open();
    const kids = s
      .byId('helpBody')
      .children.filter((x): x is FakeEl => typeof x !== 'string');
    expect(kids[0]!.id).toBe('help-first');
    expect(kids[1]!.className).toContain('help-index');
    const first = s.byId('help-first');
    expect(first.tag).toBe('div');
    expect(first.querySelectorAll('li')).toHaveLength(6);
    expect(read(first.textContent)).toContain(
      'Schaduw: de app rekent mee en stuurt niet; de accu volgt'
    );
    // Five steps are done on a tab of this page: each has a jump.
    expect(first.querySelectorAll('button')).toHaveLength(5);
  });

  it('every topic is folded and a line of the contents opens it', () => {
    const s = open();
    const topics = s
      .byId('helpBody')
      .querySelectorAll('details')
      .filter(d => d.className.includes('ux4-help'));
    expect(topics.length).toBeGreaterThan(20);
    expect(topics.every(d => !d.open)).toBe(true);
    const link = s
      .byId('helpBody')
      .querySelectorAll('a')
      .find(a => a.textContent === nl('settings.help.modes_title'))!;
    // The page stops the jump of the link itself (preventDefault).
    const click = link.listeners['click']![0] as unknown as (ev: {
      preventDefault: () => void;
    }) => void;
    (
      s.byId('help-modes') as unknown as { scrollIntoView: () => void }
    ).scrollIntoView = () => undefined;
    click({ preventDefault: () => undefined });
    expect(s.byId('help-modes').open).toBe(true);
    expect(s.byId('help-plan').open).toBeFalsy();
  });

  it('“Alles uitklappen” opens all topics, “Alles inklappen” closes them', () => {
    const s = open();
    const all = s.byId('helpAll');
    all.press(nl('settings.help.all_open'));
    expect(s.byId('help-plan').open).toBe(true);
    all.press(nl('settings.help.all_close'));
    expect(s.byId('help-plan').open).toBe(false);
  });
});

describe('repairs after the review (0.5.6)', () => {
  const db = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    storage: { layer: 1, attempts: [] },
    recorder: {
      enabled: true,
      errors: [],
      lastMinute: { ts: NOW / 1000 - 60, ok: 5, failed: 0, written: 5 },
    },
    growth: {},
    webApi: { ok: true, devices: 12 },
    summary: {},
    lastValues: [],
    events: [],
    ...over,
  });
  const selfTest = {
    at: NOW,
    appVersion: '0.5.6',
    userdata: { ok: true, ms: 3 },
    sqlite: { ok: true },
    homey: {},
    node: {},
    errors: [],
  };
  const sysOk = (s: ReturnType<typeof openSettings>): string =>
    read(s.byId('sysOk').textContent);

  it('Systeem: no verdict before the database has answered', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderSelfTest(s.homey, selfTest);
    expect(sysOk(s)).toBe(nl('settings.data.ok_wait'));
  });

  it('Systeem: the app is not ready: no green verdict, said outside the fold', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderSelfTest(s.homey, selfTest);
    // GET /recorder/status is not answered: "App Not Ready".
    s.page.loadRecorder(s.homey);
    expect(sysOk(s)).not.toContain(nl('settings.data.ok_all'));
    expect(sysOk(s)).toContain(nl('settings.data.ok_one'));
    expect(sysOk(s)).toContain(nl('settings.data.starting'));
    expect(read(s.byId('sysDbV').textContent)).toBe(
      nl('settings.data.starting')
    );
    // Another error: in words, not with the code of Homey.
    s.page.ux4SysDbFail(s.homey, 'timeout');
    const said = nl('settings.steady.part');
    expect(sysOk(s)).toContain(said);
    expect(read(s.byId('sysDbV').textContent)).toBe(said);
    // The next good answer takes the error away.
    s.page.renderDatabase(s.homey, db());
    expect(sysOk(s)).toContain(nl('settings.data.ok_all'));
    expect(sysOk(s)).not.toContain(said);
  });

  it('Systeem: the app cannot read Homey counts as a point', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderDatabase(
      s.homey,
      db({ webApi: { ok: false, devices: null, error: 'HTTP 403' } })
    );
    expect(sysOk(s)).toContain(nl('settings.data.ok_one'));
    expect(sysOk(s)).toContain(
      fill('settings.data.ok_api_bad', { err: 'HTTP 403' })
    );
  });

  it('Systeem: a minute in which every device failed is no recording', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderDatabase(
      s.homey,
      db({
        recorder: {
          enabled: true,
          errors: [],
          lastMinute: { ts: NOW / 1000 - 60, ok: 0, failed: 4, written: 0 },
        },
        faults: [{ code: 'rec_failed', bad: true, sinceMs: null }],
      })
    );
    expect(sysOk(s)).toContain(nl('settings.data.ok_one'));
    expect(sysOk(s)).toContain('Het opnemen lukt niet');
    expect(sysOk(s)).not.toContain('Het opnemen loopt');
  });

  it('Accu, Nu: who steers only from a plan that is young', () => {
    const who = (ageMin: number): string => {
      const s = openSettings({ nowMs: NOW });
      s.page.lastShadow = {
        status: {
          ...status({ mode: 'shadow' }),
          lastRunAt: NOW - ageMin * 60_000,
        },
      };
      const card = s.page.el('div') as FakeEl;
      s.page.ux4BattNowMore(s.homey, card);
      return read(card.textContent);
    };
    const name = nl('settings.overview.who_other');
    expect(who(1).toLowerCase()).toContain(name.toLowerCase());
    expect(who(60)).toBe('');
  });

  // 0.7.0: in the line at the bottom, that is always in sight.
  it('Apparaten: a failed “Ik zet hem klaar” is said, and not shown as set', () => {
    const s = openSettings({ nowMs: NOW });
    s.settings.emsPlanned = [{ id: 'tv', startMs: NOW + 60_000 }];
    s.page.applView = { planned: [], views: [] };
    const change = s.api['POST /page/change']!;
    delete s.api['POST /page/change'];
    const v = { id: 'dw', name: 'Vaatwasser', planned: null };
    const run = { id: 'dw', startMs: NOW + 3_600_000, setAtMs: NOW };
    s.page.savePlanned(s.homey, v, run);
    giveUp(s);
    expect(said(s)).toContain('Niet opgeslagen: Vaatwasser.');
    expect(s.byId('ux3BarMsg').className).toBe('bad');
    expect(v.planned).toBeNull();
    // It works again: only this device; what another one has stays.
    s.api['POST /page/change'] = change;
    s.page.savePlanned(s.homey, v, run);
    expect(v.planned).toEqual(run);
    expect(s.settings.emsPlanned).toMatchObject([{ id: 'tv' }, { id: 'dw' }]);
    expect(said(s)).toMatch(/^Vaatwasser: Staat klaar voor \d\d:\d\d\. /);
    takeBack(s);
    expect(s.settings.emsPlanned).toMatchObject([{ id: 'tv' }]);
  });

  it('Opnemen: the first line follows “Opnemen aan”', () => {
    const s = openSettings({ nowMs: NOW });
    const line = s.byId('recNothing');
    s.page.loadRecordSettings(s.homey);
    expect(read(line.textContent)).toBe(nl('settings.record.nothing'));
    expect(line.className).not.toContain('bad');
    s.settings[s.page.KEYS.enabled as string] = false;
    s.page.loadRecordSettings(s.homey);
    expect(read(line.textContent)).toBe(nl('settings.record.off_warn'));
    expect(line.className).toContain('bad');
    // Switched on again and saved: the warning goes.
    choose(s.byId('recEnabled'), true);
    expect(s.settings[s.page.KEYS.enabled as string]).toBe(true);
    expect(read(line.textContent)).toBe(nl('settings.record.nothing'));
    // And comes back with "Terug".
    takeBack(s);
    expect(read(line.textContent)).toBe(nl('settings.record.off_warn'));
  });

  it('Zon en weer: the credit stays in view, outside the fold', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderSun(s.homey, {
      status: {},
      symbols: {},
      solar: {
        lastRunAt: 1,
        planes: [
          {
            name: 'Dak',
            kind: 'ac',
            kwp: 3,
            tilt: 35,
            compass: 180,
            todayKwh: 0,
          },
        ],
        weights: { best_match: 0.73, icon_seamless: 0.27 },
      },
    });
    const more = s.byId('solarMore');
    // There is a fold, so the test means something.
    expect(more.querySelectorAll('details').length).toBeGreaterThan(0);
    const credit = more
      .all()
      .find(
        x => x.tag === 'p' && x.textContent === nl('settings.solar.credit')
      )!;
    expect(credit).toBeTruthy();
    for (let p = credit.parent; p; p = p.parent)
      expect(p.tag).not.toBe('details');
    expect(more.children[more.children.length - 1]).toBe(credit);
  });
});
