import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { nl, openSettings, type FakeEl } from './page-runner';
import {
  afterRowStored,
  applyControlRead,
  emptyControlWatch,
  type ControlWatchRecord,
} from '../../lib/diag/control-history';
import { windowActive } from '../../lib/diag/control-moment';
import {
  besideOwnCommand,
  decodePeriod,
  decodeValidUntil,
  MODE_NAMES,
  modeLimits,
  modeName,
} from '../../lib/diag/control-periods';
import { controlSettingsFrom } from '../../lib/diag/control-settings';
import type { DeviceDiag } from '../../lib/diag/diag-store';
import day from '../fixtures/control-schedule-day.json';

/**
 * 0.5.2: tab Systeem, card Accu's: the battery's schedule in plain words,
 * in the control settings of the last button press and in the list of
 * schedules the app read by itself. The page reads the periods by the same
 * rules as lib/diag/control-periods.ts.
 */

const AT = '2026-12-18T09:40:00.000Z';
const T = Date.parse(AT);
const HOUR = 3_600_000;
const DAY = day.fields as Record<string, string>;

const plain = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/\u2011/g, '-');

const device = (fields?: Record<string, string>): DeviceDiag => ({
  name: 'Thuisaccu',
  updatedAt: AT,
  inventory: null,
  registerWatch: null,
  ...(fields === undefined
    ? {}
    : {
        controlSettings: controlSettingsFrom(
          {
            response: 'EnergycontrolparametersList',
            fields,
            responseKeys: [],
          },
          AT
        ),
      }),
});

function read(
  record: ControlWatchRecord,
  fields: Record<string, string>,
  at: number
): ControlWatchRecord {
  const r = controlSettingsFrom(
    { response: 'EnergycontrolparametersList', fields, responseKeys: [] },
    new Date(at).toISOString()
  );
  const a = applyControlRead(record, r, 'bat-1', { startMs: at, waitMs: 400 });
  return a.sig === null ? a.record : afterRowStored(a.record, a.sig, 1);
}

// 0.7.0: with its code behind it, which stands under "Technisch" for a line
// that is said in words (in the same order).
const lines = (box: FakeEl): string[] => {
  const codes = box
    .querySelectorAll('.per-code')
    .map(d => plain(d.textContent));
  return box
    .querySelectorAll('div')
    .filter(d => d.className === 'per')
    .map(
      d =>
        plain(d.textContent) +
        (d.querySelector('.raw') ? '' : (codes.shift() ?? ''))
    );
};

const rows = (box: FakeEl): string[][] =>
  box
    .querySelectorAll('tr')
    .map(tr =>
      tr.children.map(c => (typeof c === 'string' ? c : c.textContent))
    );

const entries = (box: FakeEl): FakeEl[] =>
  box.querySelectorAll('details').filter(d => d.className === 'sched');

// A list of the page (its own array) as one of the tests.
const plainList = (x: unknown): unknown => JSON.parse(JSON.stringify(x));

const count = (text: string, part: string): number =>
  text.split(part).length - 1;

// A small, fixed sequence of "random" numbers (mulberry32).
function numbers(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('the page reads a period as lib/diag/control-periods.ts does', () => {
  const s = openSettings();
  const same = (raw: unknown): void => {
    expect(JSON.stringify(s.page.periodOf(raw)), String(raw)).toBe(
      JSON.stringify(decodePeriod(raw))
    );
  };

  it('every value of the day, and what is no period', () => {
    for (const raw of Object.values(DAY)) same(raw);
    for (const raw of [
      null,
      undefined,
      7,
      {},
      '',
      'garbage',
      '1,2:0,3:59,0,5700,1,100,10,0',
      '1,00:00,23:59,-800,0,6,1,0,0,100,10',
      '1,2:0,3:59,-0,0,1,100,10',
      ' 1 , 2:0 , 3:59 , 0 , 5700 , 1 , 100 , 10 ',
      '1,2:0,3:59,0,5700,1,100,1…',
    ]) {
      same(raw);
    }
  });

  it('3,000 made-up values: a good period with one value changed', () => {
    const next = numbers(1812);
    const pick = (list: string[]): string =>
      list[Math.floor(next() * list.length)]!;
    // Per value: good ones, then edge cases and bad ones.
    const good = [
      ['1', '0', ' 1 '],
      ['0:0', '2:0', '02:00', '23:59', ' 7:5'],
      ['0:0', '3:59', '23:59', '9:9'],
      ['0', '5700', '-800', '-0', '800000'],
      ['0', '5700', '2400', '999999'],
      ['0', '1', '3', '4', '255', '999'],
      ['0', '10', '99', '100'],
      ['0', '5', '10', '100'],
    ];
    const bad = [
      ['2', '', 'x', '01', '-1', '1.0'],
      ['24:0', '2:60', '23:', ':5', '2', '123:0', 'x', ''],
      ['24:0', '0:60', '1:2:3', '02-00', ''],
      ['1.5', '', '-', '+5', '1234567', '-1234567', '5e3', ' - 5'],
      ['-1', '-0', '', '1.5', '1234567', 'x'],
      ['-1', '1000', 'x', '', '1.0', '0x1'],
      ['101', '-1', '1000', '99.5', '', 'x'],
      ['101', '-1', '', 'x', '1e2'],
    ];
    for (let i = 0; i < 3000; i++) {
      const parts = good.map(list => pick(list));
      // 0–7: one value bad; 8: nine values; 9: seven; 10, 11: all good.
      const k = Math.floor(next() * 12);
      if (k < 8) parts[k] = pick(bad[k]!);
      else if (k === 8) parts.push(pick(['0', '', '10']));
      else if (k === 9) parts.splice(Math.floor(next() * 8), 1);
      same(parts.join(','));
    }
  });

  it('the valid-until time too', () => {
    const next = numbers(1912);
    const pick = (list: string[]): string =>
      list[Math.floor(next() * list.length)]!;
    for (const raw of [DAY.PeriodValidTimestamp, null, 5, '', 'x']) {
      expect(JSON.stringify(s.page.validOf(raw))).toBe(
        JSON.stringify(decodeValidUntil(raw))
      );
    }
    for (let i = 0; i < 500; i++) {
      const raw =
        pick(['2026', '2028', '0099', '26']) +
        '-' +
        pick(['12', '02', '13', '00', '1']) +
        '-' +
        pick(['19', '29', '30', '31', '00']) +
        pick([' ', 'T', '_']) +
        pick(['0', '00', '7', '23', '24']) +
        ':' +
        pick(['00', '59', '60', '5']) +
        pick(['', ':00', ':59', ':60', ':0']);
      expect(JSON.stringify(s.page.validOf(raw)), raw).toBe(
        JSON.stringify(decodeValidUntil(raw))
      );
    }
  });
});

describe('Stuurinstellingen: the schedule in plain words', () => {
  function render(d: DeviceDiag, watch?: unknown): FakeEl {
    const s = openSettings();
    s.page.renderDevices(
      s.homey,
      { 'bat-1': d },
      watch ? { 'bat-1': watch } : {}
    );
    return s.byId('devices');
  }

  it('the day of 18-12: one line per period in use, the raw value behind it', () => {
    const box = render(device(DAY));
    const shown = lines(box);
    expect(shown).toEqual([
      'Geldig tot za 19-12 00:00 2026-12-19 00:00:00',
      '00:00–01:59 · Slimme koppeling ◐ · laden tot 100 % · ontladen tot 10 % 1,0:0,1:59,0,0,3,100,10',
      '02:00–03:59 · Dal ◐ · laden tot 100 % · uit het net ≤ 5.700 W 1,2:0,3:59,0,5700,1,100,10',
      '04:00–06:59 · Slimme koppeling ◐ · laden tot 100 % · ontladen tot 10 % 1,4:0,6:59,0,0,3,100,10',
      '07:00–09:59 · Piek ◐ · ontladen tot 10 % 1,7:0,9:59,0,0,0,99,10',
      '10:00–16:59 · Slimme koppeling ◐ · laden tot 99 % · ontladen tot 10 % 1,10:0,16:59,0,0,3,99,10',
      '17:00–22:59 · Piek ◐ · ontladen tot 10 % 1,17:0,22:59,0,0,0,99,10',
      '23:00–23:59 · Dal ◐ · laden tot 100 % · uit het net ≤ 5.700 W 1,23:0,23:59,0,5700,1,100,10',
    ]);
    // Each part stays whole; the raw value is not beside it.
    const first = box
      .querySelectorAll('div')
      .find(d => d.className === 'per' && d.textContent.includes('Dal ◐'))!;
    const parts = first.children.filter(
      (c): c is FakeEl => typeof c !== 'string' && c.className === 'pp'
    );
    expect(parts.map(p => plain(p.textContent))).toEqual([
      '02:00–03:59',
      'Dal ◐',
      'laden tot 100 %',
      'uit het net ≤ 5.700 W',
    ]);
    expect(
      first.children.filter(c => typeof c !== 'string' && c.className === 'raw')
    ).toHaveLength(0);
    const tech = box.querySelector('.ctl-tech')!;
    expect(tech.open).toBe(false);
    expect(tech.querySelector('summary')!.textContent).toBe('Technisch');
    expect(tech.querySelectorAll('.per-code')).toHaveLength(shown.length);
  });

  it('the other fields stay in the table under "Technisch"; the nine slots not in use folded', () => {
    const box = render(device(DAY));
    // 0.5.6: without the fold of the raw fields of the battery.
    const details = box
      .querySelectorAll('details')
      .filter(d => !d.className.includes('ux4-raw'))
      .filter(d => !d.className.includes('ctl-tech'));
    expect(details).toHaveLength(1);
    expect(details[0]!.open).toBe(false);
    expect(details[0]!.querySelector('summary')!.textContent).toBe(
      'Niet in gebruik: periode 8–16'
    );
    expect(rows(details[0]!).map(r => r.map(plain))).toEqual(
      Array.from({ length: 9 }, (_, i) => [
        `PowerControlPeriod${i + 8}`,
        '0, 0:0, 0:0, 0, 0, 0, 100, 10',
      ])
    );
    const open = box.querySelector('.ctl-tech')!.querySelectorAll('table');
    expect(open).toHaveLength(1);
    expect(rows(open[0]!).map(r => r[0])).toEqual([
      'EnergyManagement',
      'ScheduledModeEnabled',
      'MeterSelector',
      'SystemMaxPowerLimit',
      'DeviceGridInputPowerLimit',
      'PeakShavingConfig',
    ]);
  });

  it('says once per battery where the names with ◐ come from', () => {
    const r = read(emptyControlWatch(), DAY, T);
    const text = render(device(DAY), r).textContent;
    expect(count(text, nl('settings.periods.mark_help'))).toBe(1);
    expect(nl('settings.periods.mark_help')).toMatch(/^◐ /);
    // Not without a named mode.
    expect(render(device()).textContent).not.toContain(
      nl('settings.periods.mark_help')
    );
  });

  it('0.5.3: and once per named mode what it does, ◐ too', () => {
    const r = read(emptyControlWatch(), DAY, T);
    const box = render(device(DAY), r);
    const help = box
      .querySelectorAll('div')
      .find(d => d.className === 'muted per-help')!;
    expect(help.children.map(c => plain((c as FakeEl).textContent))).toEqual([
      nl('settings.periods.mark_help'),
      '◐ Piek: de accu levert aan het huis, tot de ondergrens.',
      '◐ Dal: de accu laadt uit het net, tot de bovengrens.',
      '◐ Slimme koppeling: de accu houdt de meter rond 0 W.',
    ]);
    // 0.5.3 (review): general words only, no readings of one battery on
    // one day (another user would take them for his own).
    for (const lang of ['nl', 'en']) {
      const periods = (
        JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
          settings: { periods: Record<string, string> };
        }
      ).settings.periods;
      for (const k of ['mean_peak', 'mean_offpeak', 'mean_smart']) {
        const s = periods[k]!;
        expect(s, `${lang} ${k}`).not.toMatch(/\(|\d{1,2}-\d{1,2}|\d:\d/);
        expect(s, `${lang} ${k}`).not.toMatch(/gezien|seen/);
      }
    }
    for (const k of ['mean_peak', 'mean_offpeak', 'mean_smart']) {
      expect(count(plain(box.textContent), nl(`settings.periods.${k}`))).toBe(
        1
      );
    }
    // Only the modes shown: a schedule with Dal alone explains Dal alone.
    const dal = render(
      device({ PowerControlPeriod1: '1,2:0,3:59,0,5700,1,100,10' })
    );
    const text = plain(dal.textContent);
    expect(text).toContain(nl('settings.periods.mark_help'));
    expect(text).toContain(nl('settings.periods.mean_offpeak'));
    expect(text).not.toContain(nl('settings.periods.mean_peak'));
    expect(text).not.toContain(nl('settings.periods.mean_smart'));
  });

  it('0.5.3: per mode only the limit that counts; the raw value keeps all', () => {
    const box = render(
      device({
        PowerControlPeriod1: '1,7:0,9:59,0,0,0,99,10',
        PowerControlPeriod2: '1,2:0,3:59,0,0,1,100,10',
        PowerControlPeriod3: '1,2:0,3:59,0,5700,1,100,10',
        PowerControlPeriod4: '1,10:0,16:59,0,0,3,99,10',
        PowerControlPeriod5: '1,0:0,1:0,0,0,2,95,15',
        PowerControlPeriod7: '1,0:0,1:0,0,0,4,95,15',
        PowerControlPeriod8: '1,0:0,1:0,0,0,5,95,15',
        // A power set in Piek is still shown: nothing is hidden but the
        // limit the mode does not use.
        PowerControlPeriod6: '1,8:0,9:0,800,2400,0,90,20',
      })
    );
    expect(lines(box)).toEqual([
      '07:00–09:59 · Piek ◐ · ontladen tot 10 % 1,7:0,9:59,0,0,0,99,10',
      '02:00–03:59 · Dal ◐ · laden tot 100 % 1,2:0,3:59,0,0,1,100,10',
      '02:00–03:59 · Dal ◐ · laden tot 100 % · uit het net ≤ 5.700 W 1,2:0,3:59,0,5700,1,100,10',
      '10:00–16:59 · Slimme koppeling ◐ · laden tot 99 % · ontladen tot 10 % 1,10:0,16:59,0,0,3,99,10',
      // 0.6.7: 2 and 4 by the maker's document: only "laden tot".
      '00:00–01:00 · Negatieve prijs ◐ · laden tot 95 % 1,0:0,1:0,0,0,2,95,15',
      '08:00–09:00 · Piek ◐ · ontladen tot 20 % · gedwongen 800 W · uit het net ≤ 2.400 W 1,8:0,9:0,800,2400,0,90,20',
      '00:00–01:00 · Bescherming ◐ · laden tot 95 % 1,0:0,1:0,0,0,4,95,15',
      '00:00–01:00 · stand 5 · laden tot 95 % · ontladen tot 15 % 1,0:0,1:0,0,0,5,95,15',
    ]);
  });

  it('0.5.3: the names and limits are those of lib/diag/control-periods.ts', () => {
    const s = openSettings();
    for (const lang of ['nl', 'en'] as const) {
      const texts = (
        JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
          settings: { periods: Record<string, string> };
        }
      ).settings.periods;
      for (const mode of Object.keys(MODE_NAMES).map(Number)) {
        const key = s.page.PERIOD_MODES[mode] as string;
        expect(texts[`name_${key}`], `${lang} ${mode}`).toBe(
          modeName(mode, lang)
        );
        // The line on what a mode does starts with its name.
        expect(texts[`mean_${key}`]).toMatch(
          new RegExp(`^◐ ${modeName(mode, lang)!}: `)
        );
      }
    }
    expect(Object.keys(s.page.PERIOD_MODES)).toEqual(Object.keys(MODE_NAMES));
    for (let mode = 0; mode <= 300; mode++) {
      expect(s.page.periodLimits(mode), String(mode)).toEqual(modeLimits(mode));
    }
  });

  it('no date in the battery: no line about it, not "Geldig tot — —"', () => {
    const box = render(
      device({
        PeriodValidTimestamp: '',
        PowerControlPeriod1: '0,0:0,0:0,0,0,0,100,10',
      })
    );
    expect(lines(box)).toEqual([]);
    expect(box.textContent).toContain('Geen periodes in gebruik.');
    expect(box.textContent).not.toContain('Geldig tot');
  });

  it('forced power, another mode, a negative number, nine values, garbage', () => {
    const box = render(
      device({
        PeriodValidTimestamp: 'morgen',
        PowerControlPeriod1: '1,8:0,9:0,800,0,5,90,20',
        PowerControlPeriod2: '1,10:0,11:0,-1500,2400,6,100,5',
        PowerControlPeriod3: '1,2:0,3:59,0,5700,1,100,10,0',
        PowerControlPeriod4: '0,0:0,0:0,0,0,0,100,10',
        PowerControlPeriod5: 'garbage',
        PowerControlPeriod6: '1,22:0',
      })
    );
    expect(lines(box)).toEqual([
      'Geldig tot morgen morgen',
      '08:00–09:00 · stand 5 · laden tot 90 % · ontladen tot 20 % · gedwongen 800 W 1,8:0,9:0,800,0,5,90,20',
      '10:00–11:00 · stand 6 · laden tot 100 % · ontladen tot 5 % · gedwongen −1.500 W · uit het net ≤ 2.400 W 1,10:0,11:0,-1500,2400,6,100,5',
      'Periode 3: niet te lezen 1,2:0,3:59,0,5700,1,100,10,0',
      'Periode 5: niet te lezen garbage',
      'Periode 6: niet te lezen 1,22:0',
    ]);
    expect(box.querySelector('summary')!.textContent).toBe(
      'Niet in gebruik: periode 4'
    );
    // No named mode shown: no line about ◐.
    expect(box.textContent).not.toContain('◐');
  });

  it('0.6.7: Negatieve prijs and Bescherming: named, and what they do', () => {
    const text = plain(
      render(
        device({
          PowerControlPeriod1: '1,1:0,2:0,-800,0,2,95,10',
          PowerControlPeriod2: '1,3:0,4:0,0,0,4,90,10',
        })
      ).textContent
    );
    expect(text).toContain(plain(nl('settings.periods.mark_help')));
    expect(text).toContain(plain(nl('settings.periods.mean_negative')));
    expect(text).toContain(plain(nl('settings.periods.mean_protection')));
    expect(nl('settings.periods.mark_help')).toContain('zijn document');
  });

  it('0.6.7: a window that goes before the app is said in one line', () => {
    const on = '255,20261231,1,00:00,23:59,800,0,6,100,10';
    const no = '255,20261231,0,00:00,23:59,800,0,6,100,10';
    const said = (f: Record<string, string>): string[] =>
      render(device({ EnergyManagement: '1', ...f }))
        .querySelectorAll('p')
        .filter(p => p.className === 'bad')
        .map(p => p.textContent);
    const instant = nl('settings.ctlread.win_instant');
    const vpp = nl('settings.ctlread.win_vpp');
    expect(said({ InstantControlPeriod: on, VppDispatchPeriod: no })).toEqual([
      instant,
    ]);
    expect(said({ InstantControlPeriod: no, VppDispatchPeriod: on })).toEqual([
      vpp,
    ]);
    expect(said({ InstantControlPeriod: on, VppDispatchPeriod: on })).toEqual([
      instant,
      vpp,
    ]);
    expect(said({ InstantControlPeriod: no, VppDispatchPeriod: no })).toEqual(
      []
    );
    expect(said({})).toEqual([]);
    expect(said(DAY)).toEqual([]);
  });

  it('0.6.7: other periods on next to the command of the app: one line', () => {
    const own = '1,0:0,23:59,-1200,0,6,100,10';
    const bad = (f: Record<string, string>): string[] =>
      render(device(f))
        .querySelectorAll('p')
        .filter(p => p.className === 'bad')
        .map(p => plain(p.textContent));
    const DAL = '1,2:0,3:59,0,5700,1,100,10';
    expect(
      bad({
        PowerControlPeriod1: own,
        PowerControlPeriod3: DAL,
        PowerControlPeriod4: DAL,
        PowerControlPeriod7: DAL,
      })
    ).toEqual([
      'Let op: naast de opdracht van de app (periode 1) staan op de accu nog meer periodes aan: 3–4, 7. De accu kan die volgen in plaats van de app.',
    ]);
    expect(bad({ PowerControlPeriod1: own })).toEqual([]);
    expect(bad(DAY)).toEqual([]);
  });

  it('0.6.7: the page reads both as lib/diag does', () => {
    const s = openSettings();
    const own = '1,0:0,23:59,-1200,0,6,100,10';
    for (const raw of [
      '255,20261231,1,00:00,23:59,800,0,6,100,10',
      '255,20261231, 1 ,00:00,23:59',
      '255,20261231,0,00:00,23:59,800',
      '255,20261231,2,00:00,23:59',
      '1,2,1',
      '',
      'garbage',
      null,
      undefined,
      1,
    ]) {
      expect(s.page.ctlWindow(raw), String(raw)).toBe(windowActive(raw));
    }
    const on = (n: number, raw: string) => ({
      ['PowerControlPeriod' + n]: raw,
    });
    const list: Array<Record<string, unknown>> = [
      {},
      DAY,
      { ...DAY, PowerControlPeriod1: own },
      { ...on(1, own), ...on(2, own), ...on(16, '1,1:0,2:0,0,0,4,90,10') },
      { ...on(1, own.replace('1,', '0,')), ...on(2, own) },
      { ...on(1, own), ...on(2, 'garbage'), PowerControlPeriod17: own },
    ];
    for (const fields of list) {
      expect(
        plainList(s.page.ctlBeside(fields)),
        JSON.stringify(fields)
      ).toEqual(besideOwnCommand(fields));
    }
    expect(besideOwnCommand(list[2]!)).toEqual([2, 3, 4, 5, 6, 7]);
  });

  it('only a first value 0 is "not in use"; anything else it cannot read is said so', () => {
    // The document's first value is on/off: 0 is off. "2", "255" (as
    // InstantControlPeriod starts), garbage, an empty or missing value are
    // no proof that a slot is off.
    const box = render(
      device({
        PowerControlPeriod1: '0,0:0,0:0,0,0,0,100,10',
        PowerControlPeriod2: '0',
        PowerControlPeriod3: ' 0 ,garbage',
        PowerControlPeriod4: '2,2:0,3:59,0,0,1,100,10',
        PowerControlPeriod5: '255,20270101,0,01:00,22:59,600,0,6,90,15',
        PowerControlPeriod6: 'garbage',
        PowerControlPeriod7: '',
        PowerControlPeriod8: null as unknown as string,
      })
    );
    expect(lines(box)).toEqual([
      'Periode 4: niet te lezen 2,2:0,3:59,0,0,1,100,10',
      'Periode 5: niet te lezen 255,20270101,0,01:00,22:59,600,0,6,90,15',
      'Periode 6: niet te lezen garbage',
      'Periode 7: niet te lezen —',
      'Periode 8: niet te lezen —',
    ]);
    expect(box.querySelector('summary')!.textContent).toBe(
      'Niet in gebruik: periode 1–3'
    );
    // Not "no periods in use": five slots could not be read.
    expect(box.textContent).not.toContain(nl('settings.schedules.no_periods'));
  });

  it('all sixteen off: says so, all folded', () => {
    const off: Record<string, string> = {};
    for (let i = 1; i <= 16; i++) {
      off[`PowerControlPeriod${i}`] = '0,0:0,0:0,0,0,0,100,10';
    }
    const box = render(device(off));
    expect(box.textContent).toContain(nl('settings.schedules.no_periods'));
    expect(box.querySelector('summary')!.textContent).toBe(
      'Niet in gebruik: periode 1–16'
    );
    expect(lines(box)).toEqual([]);
  });

  it('numbers in ranges', () => {
    const s = openSettings();
    expect(s.page.numberRanges([8, 9, 10, 11, 12, 13, 14, 15, 16])).toBe(
      '8–16'
    );
    expect(s.page.numberRanges([2, 5, 6, 7])).toBe('2, 5–7');
    expect(s.page.numberRanges([3])).toBe('3');
    expect(s.page.numberRanges([1, 3, 5])).toBe('1, 3, 5');
    expect(s.page.numberRanges([])).toBe('');
  });
});

describe('Schema’s van de accu: one line per change, the periods behind a tap', () => {
  function history(): ControlWatchRecord {
    let r = read(emptyControlWatch(), DAY, T);
    r = read(
      r,
      {
        ...DAY,
        PeriodValidTimestamp: '2026-12-20 00:00:00',
        PowerControlPeriod2: '1,2:0,4:59,0,5700,1,100,10',
      },
      T + 15 * HOUR
    );
    return r;
  }

  it('the line: when and until when, each part whole; closed', () => {
    const s = openSettings();
    s.page.renderDevices(
      s.homey,
      { 'bat-1': device() },
      { 'bat-1': history() }
    );
    const box = s.byId('devices');
    const list = entries(box);
    expect(list).toHaveLength(2);
    expect(list.map(d => d.open)).toEqual([false, false]);
    const heads = list.map(d => plain(d.querySelector('summary')!.textContent));
    // Two parts, each kept whole: the line breaks only between them.
    expect(
      list[0]!
        .querySelector('summary')!
        .children.filter(c => typeof c !== 'string' && c.className === 'pp')
        .map(c => plain((c as FakeEl).textContent))
    ).toEqual([
      expect.stringMatching(/^za 19-12 /),
      'geldig tot zo 20-12 00:00',
    ]);
    expect(heads[0]).toMatch(
      /^za 19-12 \d\d:\d\d · geldig tot zo 20-12 00:00$/
    );
    expect(heads[1]).toMatch(
      /^vr 18-12 \d\d:\d\d · geldig tot za 19-12 00:00$/
    );
    // Behind the tap: what changed in words, then the periods.
    const newest = plain(list[0]!.textContent);
    expect(newest).toContain('Veranderd: geldig tot, periode 2');
    expect(lines(list[0]!)).toHaveLength(7);
    expect(lines(list[0]!)[1]).toBe(
      '02:00–04:59 · Dal ◐ · laden tot 100 % · uit het net ≤ 5.700 W 1,2:0,4:59,0,5700,1,100,10'
    );
    expect(plain(list[1]!.textContent)).toContain(
      nl('settings.schedules.first')
    );
    // Every period line of the list is inside a change. 0.5.8: outside it
    // only the card above, with the newest schedule (read by the app itself).
    const all = box.querySelectorAll('div').filter(d => d.className === 'per');
    const n = all.filter(d => d.closest('details.sched') === null).length;
    const outside = lines(box).slice(0, n);
    expect(outside.slice(1)).toEqual(lines(list[0]!));
    expect(outside[0]).toContain('20-12 00:00');
    expect(count(box.textContent, nl('settings.periods.mark_help'))).toBe(1);
  });

  it('a change opened by a tap stays open when the page refreshes', () => {
    const s = openSettings();
    const r = history();
    s.page.renderDevices(s.homey, { 'bat-1': device() }, { 'bat-1': r });
    const second = entries(s.byId('devices'))[1]!;
    second.open = true;
    second.fire('toggle');
    s.page.renderDevices(s.homey, { 'bat-1': device() }, { 'bat-1': r });
    expect(entries(s.byId('devices')).map(d => d.open)).toEqual([false, true]);
  });

  it('one period, none, and a period that cannot be read', () => {
    const one: Record<string, string> = {
      PowerControlPeriod1: '1,0:0,23:59,0,0,7,100,10',
    };
    const nine = { PowerControlPeriod1: '1,0:0,23:59,0,0,7,100,10,1' };
    const none = { PowerControlPeriod1: '0,0:0,0:0,0,0,0,100,10' };
    let r = read(emptyControlWatch(), one, T);
    r = read(r, nine, T + HOUR);
    r = read(r, none, T + 2 * HOUR);
    const s = openSettings();
    s.page.renderDevices(s.homey, { 'bat-1': device() }, { 'bat-1': r });
    const list = entries(s.byId('devices'));
    // "geen periodes" on the line only when there are none.
    expect(
      list.map(d => plain(d.querySelector('summary')!.textContent))
    ).toEqual([
      expect.stringMatching(/^vr 18-12 \d\d:\d\d · geen periodes$/),
      expect.stringMatching(/^vr 18-12 \d\d:\d\d$/),
      expect.stringMatching(/^vr 18-12 \d\d:\d\d$/),
    ]);
    expect(plain(list[0]!.textContent)).toContain(
      nl('settings.schedules.no_periods')
    );
    expect(lines(list[1]!)).toEqual([
      'Periode 1: niet te lezen 1,0:0,23:59,0,0,7,100,10,1',
    ]);
    expect(lines(list[2]!)).toEqual([
      '00:00–23:59 · stand 7 · laden tot 100 % · ontladen tot 10 % 1,0:0,23:59,0,0,7,100,10',
    ]);
    expect(s.byId('devices').textContent).not.toContain('◐');
  });

  it('a slot it cannot read is listed as such, never taken for "geen periodes"', () => {
    const r = read(
      emptyControlWatch(),
      {
        PowerControlPeriod1: '0,0:0,0:0,0,0,0,100,10',
        PowerControlPeriod2: '255,20270101,0,01:00,22:59,600,0,6,90,15',
        PowerControlPeriod3: 'garbage',
      },
      T
    );
    const s = openSettings();
    s.page.renderDevices(s.homey, { 'bat-1': device() }, { 'bat-1': r });
    const list = entries(s.byId('devices'));
    expect(list).toHaveLength(1);
    expect(plain(list[0]!.querySelector('summary')!.textContent)).toMatch(
      /^vr 18-12 \d\d:\d\d$/
    );
    expect(lines(list[0]!)).toEqual([
      'Periode 2: niet te lezen 255,20270101,0,01:00,22:59,600,0,6,90,15',
      'Periode 3: niet te lezen garbage',
    ]);
    expect(plain(list[0]!.textContent)).not.toContain(
      nl('settings.schedules.no_periods')
    );
  });
});

describe('the texts', () => {
  const texts = (lang: string): Record<string, string> =>
    (
      JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
        settings: Record<string, Record<string, string>>;
      }
    ).settings.periods!;

  it('exist in Dutch and English with the same keys and placeholders', () => {
    const nlTexts = texts('nl');
    const enTexts = texts('en');
    expect(Object.keys(enTexts)).toEqual(Object.keys(nlTexts));
    for (const key of Object.keys(nlTexts)) {
      const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
      expect(holes(enTexts[key]!), key).toEqual(holes(nlTexts[key]!));
    }
  });

  it('in English, with the English Sunpura names', () => {
    const en = JSON.parse(readFileSync('locales/en.json', 'utf8')) as object;
    const __ = (key: string): string =>
      key
        .split('.')
        .reduce<unknown>(
          (o, k) => (o as Record<string, unknown>)?.[k],
          en
        ) as string;
    const s = openSettings();
    s.page.NUM_EN = true;
    s.page.renderDevices({ __ }, { 'bat-1': device(DAY) }, {});
    const shown = lines(s.byId('devices'));
    expect(shown[2]).toBe(
      '02:00–03:59 · Off-Peak Hours ◐ · charge up to 100 % · from the grid ≤ 5,700 W 1,2:0,3:59,0,5700,1,100,10'
    );
    // 0.5.3: per mode only the limit that counts.
    expect(shown[1]).toBe(
      '00:00–01:59 · Smart Integration ◐ · charge up to 100 % · discharge down to 10 % 1,0:0,1:59,0,0,3,100,10'
    );
    expect(shown[4]).toBe(
      '07:00–09:59 · Peak Hours ◐ · discharge down to 10 % 1,7:0,9:59,0,0,0,99,10'
    );
    expect(shown[0]).toMatch(/^Valid until \S+ 19-12 00:00 /);
    const text = plain(s.byId('devices').textContent);
    expect(text).toContain(texts('en').mark_help);
    expect(text).toContain(
      '◐ Peak Hours: the battery supplies the house, down to the lower limit.'
    );
    expect(text).toContain(
      '◐ Off-Peak Hours: the battery charges from the grid, up to the upper limit.'
    );
    expect(text).toContain(
      '◐ Smart Integration: the battery keeps the meter near 0 W.'
    );
    // A mode without a name: "mode <n>", both limits.
    s.page.renderDevices(
      { __ },
      { 'bat-1': device({ PowerControlPeriod1: '1,8:0,9:0,0,0,5,90,20' }) },
      {}
    );
    expect(lines(s.byId('devices'))).toEqual([
      '08:00–09:00 · mode 5 · charge up to 90 % · discharge down to 20 % 1,8:0,9:0,0,0,5,90,20',
    ]);
    expect(s.byId('devices').textContent).not.toContain('◐');
    // 0.6.7: the two names of the maker's document.
    s.page.renderDevices(
      { __ },
      {
        'bat-1': device({
          PowerControlPeriod1: '1,1:0,2:0,-800,0,2,95,10',
          PowerControlPeriod2: '1,8:0,9:0,0,0,4,90,20',
        }),
      },
      {}
    );
    expect(lines(s.byId('devices'))).toEqual([
      '01:00–02:00 · Negative Tariffs ◐ · charge up to 95 % · forced −800 W 1,1:0,2:0,-800,0,2,95,10',
      '08:00–09:00 · Protection Mode ◐ · charge up to 90 % 1,8:0,9:0,0,0,4,90,20',
    ]);
  });
});
