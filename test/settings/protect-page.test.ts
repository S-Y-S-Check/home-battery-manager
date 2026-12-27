import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import {
  PROTECT_KEEP_PCT,
  PROTECT_SOC,
  PROTECT_W,
} from '../../lib/ems/protect';
import { nl, openSettings, type SettingsPage } from './page-runner';

/**
 * 0.5.5 (the maker, 18-12):
 *  - tab Instellingen: a lower limit below 10 % gets a warning in words
 *    (below 8 % the battery charges itself from the grid);
 *  - tab Sturing en schema: while Live steers, a schedule Sunpura sent
 *    meanwhile is a warning; in Shadow the schedule the battery follows,
 *    neutral.
 */

const NBSP = String.fromCharCode(160);
const plain = (s: string): string => s.split(NBSP).join(' ');
const fill = (text: string, map: Record<string, string | number>): string =>
  Object.keys(map).reduce(
    (acc, k) => acc.split(`{${k}}`).join(String(map[k])),
    text
  );

describe('Instellen, Accu: a lower limit below 10 %', () => {
  function open(minSocPct: number | null): SettingsPage {
    const s = openSettings();
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      ...readPlanSettings(undefined),
      device: minSocPct === null ? null : { minSocPct, maxSocPct: 100 },
      solarAdvice: null,
      cold: null,
    });
    s.page.showTab(s.homey, 'settings');
    return s;
  }
  const note = (s: SettingsPage) => s.byId('psMinSocNote');
  const type = (s: SettingsPage, value: string): void => {
    s.byId('ps-minSocPct').value = value;
    (s.byId('psGroups') as unknown as { oninput: () => void }).oninput();
  };
  const WARN = nl('settings.plan_settings.minSoc_protect');

  it('stands under the field, in words, only below 10 %', () => {
    const s = open(10);
    expect(note(s).hidden).toBe(true);
    expect(note(s).className).toBe('info');
    expect(plain(note(s).textContent)).toBe(WARN);
    expect(WARN).toContain('onder 8 %');
    expect(WARN).toContain('minstens 10 %');
    expect(
      s.byId('ps-minSocPct').closest('.device')!.all().includes(note(s))
    ).toBe(true);
    type(s, '9');
    expect(note(s).hidden).toBe(false);
    type(s, '5');
    expect(note(s).hidden).toBe(false);
    type(s, '10');
    expect(note(s).hidden).toBe(true);
    type(s, '');
    expect(note(s).hidden).toBe(true);
  });

  it('shows at once when the battery already has a lower limit under 10 %', () => {
    expect(note(open(7)).hidden).toBe(false);
    // No value from the battery: nothing to warn about.
    expect(note(open(null)).hidden).toBe(true);
  });

  it('the page keeps the numbers of lib/ems/protect.ts', () => {
    const s = openSettings();
    expect(s.page.PROTECT_KEEP_PCT).toBe(PROTECT_KEEP_PCT);
    expect(s.page.PROTECT_SOC).toBe(PROTECT_SOC);
    expect(s.page.PROTECT_W).toBe(PROTECT_W);
  });
});

describe('tab Sturing: the battery schedule of Sunpura', () => {
  const AT = '2026-12-18T23:10:00.000Z';
  const schedule = (over: object = {}) => ({
    at: AT,
    until: '2026-12-20 00:00:00',
    over: false,
    n: 3,
    sunpura: true,
    foreign: null,
    ...over,
  });
  function render(mode: string, sch: object | null, selfMode = 'self') {
    const s = openSettings();
    s.page.renderSteer(s.homey, {
      steer: {
        mode,
        selfMode,
        noOtherEms: true,
        live: {
          active: mode === 'live',
          interlock: { ok: true, reasons: [] },
          last: null,
        },
        schedule: sch,
      },
    });
    const box = s.byId('steerStatus');
    return {
      s,
      text: plain(box.textContent),
      ps: box.querySelectorAll('p').map(p => ({
        cls: p.className,
        text: plain(p.textContent),
      })),
    };
  }
  const time = (s: SettingsPage): string => plain(s.page.ctlTime(AT));

  it('Live: a schedule Sunpura sent meanwhile is a warning', () => {
    const r = render(
      'live',
      schedule({ foreign: { at: AT, until: '2026-12-20 00:00:00' } })
    );
    const warn = r.ps.find(p => p.cls === 'bad');
    expect(warn?.text).toBe(
      fill(nl('settings.steer.sched_foreign'), {
        time: time(r.s),
        until: ', geldig tot zo 20‑12 00:00',
      })
    );
    // 0.6.0 (owner, 20-12): "de app van de fabrikant", not its name.
    expect(warn?.text).toContain(
      'Zet Sunpura AI uit in de app van de fabrikant'
    );
    // It stands right under the line of the mode.
    expect(r.ps[0]!.text).toBe(nl('settings.steer.now_live'));
    expect(r.ps[1]!.cls).toBe('bad');
  });

  it('Live handing back to Sunpura AI: also choose self-consumption without AI', () => {
    const sch = schedule({ foreign: { at: AT, until: null } });
    const warn = render('live', sch, 'device').ps.find(p => p.cls === 'bad');
    expect(warn?.text).toBe(
      fill(nl('settings.steer.sched_foreign'), {
        time: time(openSettings()),
        until: '',
      }) +
        ' ' +
        nl('settings.steer.sched_foreign_ai')
    );
    expect(warn?.text).toContain('(gelezen ' + time(openSettings()) + ').');
  });

  it('Live without a foreign schedule: nothing about schedules', () => {
    const r = render('live', schedule());
    expect(r.text).not.toContain('schema');
    expect(r.text).not.toContain('Sunpura stuurt');
  });

  it('Shadow: which schedule the battery follows, neutral, with ◐', () => {
    const r = render('shadow', schedule());
    const line = r.ps.find(p => p.text.startsWith('De accu volgt nu'));
    expect(line).toEqual({
      cls: '',
      text: 'De accu volgt nu een schema van Sunpura AI ◐, geldig tot zo 20‑12 00:00.',
    });
    const note = r.ps.find(p => p.text.startsWith('◐'));
    expect(note?.cls).toBe('muted');
    expect(note?.text).toBe(
      fill(nl('settings.steer.sched_note'), { time: time(r.s) })
    );
    expect(r.ps.some(p => p.cls === 'bad')).toBe(false);
  });

  it('Shadow: a schedule of its own, or none worth naming', () => {
    const own = render('shadow', schedule({ sunpura: false, n: 1 }));
    expect(own.text).toContain(
      'De accu volgt nu een eigen schema (periodes in gebruik: 1), geldig tot zo 20‑12 00:00.'
    );
    expect(own.text).not.toContain('◐ Herkend');
    for (const sch of [schedule({ over: true }), schedule({ n: 0 }), null]) {
      expect(render('shadow', sch).text).not.toContain('De accu volgt nu');
    }
    // Uit: nothing either.
    expect(render('off', schedule()).text).not.toContain('De accu volgt nu');
    // Without a validity: the sentence without "geldig tot".
    expect(render('shadow', schedule({ until: null })).text).toContain(
      'De accu volgt nu een schema van Sunpura AI ◐.'
    );
  });
});

describe('the words of 0.5.5', () => {
  it('are there in both languages', () => {
    const en = JSON.parse(
      readFileSync(path.join(__dirname, '../../locales/en.json'), 'utf8')
    ) as { settings: Record<string, Record<string, string>> };
    for (const k of [
      'sched_foreign',
      'sched_sunpura',
      'sched_own',
      'sched_note',
    ]) {
      expect(en.settings.steer![k], k).toMatch(/\S/);
    }
    expect(en.settings.plan_settings!.minSoc_protect).toContain('below 8 %');
  });
});
