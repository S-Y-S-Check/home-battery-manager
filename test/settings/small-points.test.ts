import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { memWithText } from '../../lib/diag/mem-probe';
import { coldView, emptyCold } from '../../lib/ems/cold';
import { energyTotals } from '../../lib/ems/day-energy';
import {
  readPlanSettings,
  SETTING_DEFS,
  type SettingDef,
} from '../../lib/ems/plan-settings';
import { EXPORT_TABLES } from '../../lib/recorder/export';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/** 0.4.29: small points of the settings page. */

const html = readFileSync('settings/index.html', 'utf8');
const plain = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2011/g, '-')
    .replace(/\u2060/g, '');
const texts = (lang: string) =>
  JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
    settings: Record<string, Record<string, string>>;
  };

describe('Hulp, Systeem: the memory', () => {
  it('a step of a plan run is a part of it, not a task beside it', () => {
    const s = openSettings();
    const say = (task: string, others: string[]): string =>
      s.page.memWith(s.homey, task, others);
    expect(say('planrun · plan', ['planrun'])).toBe('onderdeel van planrun');
    expect(say('planrun', [])).toBe('');
    expect(say('groep bewaken', ['planrun', 'planrun · prijzen'])).toBe(
      'tegelijk: planrun · prijzen'
    );
    expect(say('planrun · plan', ['groep bewaken', 'planrun'])).toBe(
      'onderdeel van planrun · tegelijk: groep bewaken'
    );
    expect(say('planruns tellen', ['planrun'])).toBe('tegelijk: planrun');
    expect(say('tussen taken', ['na pagina · getEmsShadow'])).toBe(
      'na pagina · getEmsShadow'
    );
    // The page says what the log and the events say.
    const tasks = ['planrun', 'planrun · plan', 'pagina · a', 'pagina', 'x'];
    for (const task of tasks) {
      for (let m = 0; m < 2 ** tasks.length; m++) {
        const others = tasks.filter((t, k) => (m >> k) % 2 && t !== task);
        expect(say(task, others)).toBe(memWithText(task, others));
      }
    }
  });

  it('day, date and time on one line; the peak explained', () => {
    const s = openSettings();
    const at = new Date(2026, 11, 16, 5, 11, 40).getTime() / 1000;
    expect(plain(s.page.dayTimeS(at))).toBe('wo 16-12 05:11');
    expect(s.page.dayTimeS(at)).not.toMatch(/[ -]/); // nowhere to break
    expect(s.page.dayTimeS(null)).toBe('—');
    // 0.6.1: in plain words, without "max RSS".
    expect(texts('nl').settings.db!.mem_max_hint).toMatch(/^De piek /);
    expect(texts('en').settings.db!.mem_max_hint).toMatch(/^The peak /);
    expect(nl('settings.db.mem_max_hint')).toContain(
      'kan alleen stijgen en zakt pas na een herstart'
    );
  });
});

describe('Hulp, Systeem: the export menu', () => {
  it('has a name in both languages for every table, with the old values', () => {
    const menu = html.slice(
      html.indexOf('<select id="exportTable"'),
      html.indexOf('</select>', html.indexOf('<select id="exportTable"'))
    );
    const options = [
      ...menu.matchAll(
        /<option\s+value="(\w+)"\s+data-i18n="settings\.db\.(\w+)"/g
      ),
    ].map(m => [m[1], m[2]]);
    expect(options.map(o => o[0])).toEqual([...EXPORT_TABLES]);
    for (const lang of ['nl', 'en']) {
      const names = options.map(o => texts(lang).settings.db![o[1]!]);
      expect(names.every(n => typeof n === 'string' && n.length > 4)).toBe(
        true
      );
      expect(new Set(names).size).toBe(EXPORT_TABLES.length);
    }
    const s = openSettings();
    expect(
      s
        .byId('exportTable')
        .parent!.all()
        .filter(x => x.tag === 'option')
        .map(x => x.textContent)
    ).toContain('Per dag (day)');
  });
});

describe('Instellen, Meters en zon', () => {
  const open = (chosen: string[]): SettingsPage => {
    const s = openSettings();
    s.page.srcView = { current: {}, candidates: {}, meters: {}, batteries: [] };
    s.page.roleList = () =>
      ['grid', 'pv_ac', 'pv_dc', 'price', 'temp_battery', 'temp_outdoor'].map(
        r => [r, 1]
      );
    s.page.srcCurrent = Object.fromEntries(
      chosen.map(r => [r, [{ deviceId: r, capability: 'x' }]])
    );
    s.page.renderCan(s.homey);
    return s;
  };
  // 0.5.6: with every important role filled the list is folded behind its
  // summary line; the lines are then inside that fold.
  const lines = (s: SettingsPage): string[] => {
    const box = s.byId('srcCan');
    const fold = box.querySelector('details');
    return (fold ?? box).children.map(c =>
      typeof c === 'string' ? c : c.textContent
    );
  };

  it('0.7.2: folded too when this Homey has nothing for what is missing', () => {
    const at = (suggested: Record<string, unknown[]>): FakeEl => {
      const s = open(['grid']);
      (s.page.srcView as { suggested?: unknown }).suggested = suggested;
      s.page.renderCan(s.homey);
      return s.byId('srcCan');
    };
    // No panels, no sensor: ten lines of what cannot be done, behind one.
    const none = at({ grid: [{ deviceId: 'p1' }] });
    expect(none.querySelector('details')!.open).toBe(false);
    expect(none.textContent).toContain('1 van de 4 belangrijke meters');
    // A roof that can be chosen stays in sight, with its warning.
    const roof = at({ pv_ac: [{ deviceId: 'roof' }] });
    expect(roof.querySelector('details')).toBeNull();
    expect(roof.textContent).toContain('⚠️ Zonnepanelen (AC, naar huis)');
  });

  it('0.7.2: panels without a kWh meter: nothing to tick', () => {
    const said = (meters: Record<string, boolean | null>): string => {
      const s = open(['grid', 'pv_ac']);
      (s.page.srcView as { meters: unknown }).meters = meters;
      s.page.renderCan(s.homey);
      return s.byId('srcCan').textContent;
    };
    expect(said({ pv_ac: null })).toContain(
      nl('settings.sources.pv_meter_none')
    );
    expect(said({ pv_ac: null })).not.toContain('vink hem aan');
    // Opnemen is not in the list of Instellen in Eenvoudig.
    expect(said({ pv_ac: false })).toContain('te zien met Uitgebreid aan');
    expect(said({ pv_ac: true })).toContain(nl('settings.sources.pv_meter_ok'));
  });

  it('counts the roles it needs and the optional ones apart', () => {
    const s = open(['grid', 'pv_ac', 'pv_dc', 'temp_battery', 'price']);
    const all = lines(s);
    expect(all[0]).toBe(
      'Gekozen: 4 van de 4 belangrijke meters en 1 van de 2 optionele.' +
        ' Mag leeg blijven: Buitentemperatuur.'
    );
    const ticks = all.filter(x => x.startsWith('✅'));
    expect(ticks).toHaveLength(4 + 1);
    expect(ticks.filter(x => x.includes('(optioneel)'))).toHaveLength(1);
    expect(all.find(x => x.startsWith('○'))).toMatch(
      /^○ Buitentemperatuur \(optioneel\): /
    );
    expect(all.join()).not.toContain('EMS');
  });

  it('an example in the location field', () => {
    const s = openSettings();
    const field = s.byId('locInput') as FakeEl & { placeholder?: string };
    expect(field.placeholder).toBe(nl('settings.location.example'));
    expect(field.placeholder).toMatch(/52\.37, 4\.89/);
  });
});

describe('Instellen, Accu: the battery’s own use', () => {
  const open = (standby: number[], own?: number): SettingsPage => {
    const s = openSettings();
    s.page.renderDatabase = () => undefined;
    if (own !== undefined) s.settings.planSettings = { ownW: own };
    s.api['GET /recorder/status'] = () => ({
      balance: [
        {
          batteryId: 'bat',
          name: 'S2400',
          meterName: 'Stekker',
          days: standby.map(standbyW => ({ standbyW })),
          periods: [],
          eff: null,
        },
      ],
    });
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      ...readPlanSettings(s.settings.planSettings),
      device: null,
      solarAdvice: null,
      cold: null,
    });
    s.page.showTab(s.homey, 'settings');
    return s;
  };
  const takes = (s: SettingsPage): string[] =>
    s
      .byId('psGroups')
      .buttons()
      .filter(b => b.startsWith('Overnemen'))
      .map(plain);
  const def = SETTING_DEFS.find(d => d.id === 'ownW') as SettingDef;

  it('offers the measured number when it differs by 2 W or more', () => {
    expect(def.def).toBe(37);
    const s = open([33, 33.4, 33.2]);
    expect(takes(s)).toEqual(['Overnemen: 33 W']);
    const text = plain(s.byId('psGroups').textContent);
    expect(text).toContain('gemiddeld 33,2 W stand-by over de laatste 3 dagen');
    s.byId('psGroups').press(
      s
        .byId('psGroups')
        .buttons()
        .find(b => b.startsWith('Overnemen'))!
    );
    expect(s.byId('ps-ownW').value).toBe('33');
    expect(s.byId('psGroups').textContent).toContain(
      nl('settings.plan_settings.ownW_taken')
    );
    // The sum per day follows, and it is saved with that.
    expect(plain(s.byId('psEffectOwn').textContent)).toContain(
      '33 W is ± 0,79'
    );
    expect(s.settings.planSettings).toEqual({ ownW: 33 });
    s.timeouts();
    expect(takes(s)).toEqual([]);
  });

  it('no button when it is (almost) the same, or cannot be right', () => {
    expect(takes(open([35.1]))).toEqual([]); // 1,9 W
    expect(takes(open([39]))).toEqual(['Overnemen: 39 W']);
    expect(takes(open([45, 44.6], 45))).toEqual([]);
    expect(takes(open([900]))).toEqual([]); // above the highest setting
    expect(plain(open([35.1]).byId('psGroups').textContent)).toContain(
      `(Inzicht, Accu).${nl('settings.plan_settings.eta_same')}`
    );
  });

  // 0.5.5: the sum of 0.4.29 counted with the two settings; the
  // plan now counts with Sunpura's table per quarter (`cold-card.test.ts`).
  it('cold: how much charging warms it, without the old sum', () => {
    const s = openSettings();
    const m = { coldC: 10, coldW: 1600, chargeW: 2400 };
    const v = coldView(emptyCold(), m, { sensor: true, ambient: true });
    const card = s.page.coldCard(s.homey, v) as FakeEl;
    const text = plain(card.textContent);
    expect(text).toContain(
      'Verwacht: in rust is de accu ± 3,8 °C warmer dan de ruimte waar hij staat, en laden op vol vermogen maakt hem tot ± 5,5 °C warmer.'
    );
    expect(text).not.toContain('De rekensom');
  });
});

describe('Overzicht: Vandaag tot nu', () => {
  const card = (td: object): string => {
    const s = openSettings();
    return plain((s.page.todayCard(s.homey, td) as FakeEl).textContent);
  };
  const td = {
    ...energyTotals([
      { pvAcW: 0, pvDcW: 0, p1W: 4000, batteryW: 400, cellsW: null },
    ]),
  };

  it('shows the grid by the meter, with the house that goes with it', () => {
    const t = card({
      ...td,
      meter: { importKwh: 1.06, exportKwh: 0.05, houseKwh: 0.91 },
    });
    expect(t).toContain('1,06 kWh');
    expect(t).toContain('eruit 0,05 kWh');
    expect(t).toContain('0,91 kWh');
    expect(t).not.toContain('1,00 kWh');
    expect(t).toContain('Net erin en eruit komen van de tellers');
  });

  it('and without counters what it showed before', () => {
    for (const x of [td, { ...td, meter: null }]) {
      const t = card(x);
      expect(t).toContain('1,00 kWh');
      expect(t).toContain('eruit 0,00 kWh');
      expect(t).toContain('0,90 kWh');
      expect(t).not.toContain('tellers');
    }
  });
});
