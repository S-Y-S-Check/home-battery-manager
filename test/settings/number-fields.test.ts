import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import {
  nl,
  openSettings,
  said,
  typeIn,
  type SettingsPage,
} from './page-runner';

/**
 * 0.6.9: a number with a comma was thrown away. In a field of type "number"
 * the browser decides on the sign: Firefox in English gave '' for "4,8", so
 * the page counted it as empty, dropped the saved value and said
 * "Opgeslagen"; Edge in English made 48 of it. Every field for a number is a
 * text field now, with one reader (numOf); what it cannot read is refused in
 * words and nothing is saved.
 */

const html = readFileSync(
  path.join(__dirname, '../../settings/index.html'),
  'utf8'
);

function openTab(saved: Record<string, unknown>): SettingsPage {
  const s = openSettings();
  s.settings.planSettings = saved;
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
    capStored: true,
    device: { minSocPct: 10, maxSocPct: 100 },
    solarAdvice: null,
    cold: null,
  });
  s.page.showTab(s.homey, 'settings');
  return s;
}
const type = (s: SettingsPage, id: string, value: string): void => {
  s.byId(id).value = value;
  s.byId(id).fire('input');
};
const SAVED = { capKwh: 4.8, storeSunEur: 0.05, minProfitEur: 0.03 };
const name = (id: string): string => nl('settings.plan_settings.' + id);

describe('the fields for a number', () => {
  it('none is of type "number": the browser would decide on the comma', () => {
    expect(html).not.toMatch(/type="number"/);
    expect(html).not.toMatch(/\.type = 'number'/);
    const s = openTab(SAVED);
    const field = s.byId('ps-capKwh') as unknown as { inputMode: string };
    expect(s.byId('ps-capKwh').type).toBe('text');
    expect(field.inputMode).toBe('decimal');
    // Below zero: the keyboard with a minus.
    const cold = s.byId('ps-coldC') as unknown as { inputMode?: string };
    expect(cold.inputMode).toBeUndefined();
  });

  it.each([
    ['4,8', 4.8],
    ['4.8', 4.8],
    [' 0,05 ', 0.05],
    [',5', 0.5],
    ['7,', 7],
    ['-5', -5],
    ['−5', -5],
    ['1100', 1100],
    ['0', 0],
  ])('reads %j', (raw, want) => {
    expect(openSettings().page.numOf(raw)).toBe(want);
  });

  it.each([
    '',
    ' ',
    'x',
    '4,8 kWh',
    '1.234,5',
    '1,2,3',
    '1e3',
    '0x10',
    '-',
    ',',
  ])('does not read %j', raw => {
    expect(openSettings().page.numOf(raw)).toBeNaN();
  });

  // 0.7.0 (PB105): the page writes "2.400 W", so people type that.
  it.each([
    // typed, whole watts (nl, en), an amount with decimals (nl, en)
    ['2.400', 2400, NaN, 2400, 2.4],
    ['2,400', NaN, 2400, 2.4, 2400],
    ['12.500', 12500, NaN, 12500, 12.5],
    ['1.234.567', 1234567, NaN, 1234567, NaN],
    ['2.400,5', 2400.5, NaN, 2400.5, NaN],
    ['2,400.5', NaN, 2400.5, NaN, 2400.5],
    ['-1.500', -1500, NaN, -1500, -1.5],
    ['0.400', NaN, NaN, 0.4, 0.4],
    ['2.40', 2.4, 2.4, 2.4, 2.4],
    ['2 400', NaN, NaN, NaN, NaN],
    ['2400', 2400, 2400, 2400, 2400],
  ])('%j: 2400 and never 2.4, or refused', (raw, wNl, wEn, muchNl, muchEn) => {
    const { page } = openSettings();
    const read = (): number[] => [
      page.numOf(raw, true),
      page.numOf(raw, 'much'),
    ];
    expect(read()).toEqual([wNl, muchNl]);
    page.NUM_EN = true;
    expect(read()).toEqual([wEn, muchEn]);
  });

  it('a price is the same with a comma and a point, in both languages', () => {
    const { page } = openSettings();
    for (const en of [false, true]) {
      page.NUM_EN = en;
      for (const raw of ['0,349', '0.349']) expect(page.numOf(raw)).toBe(0.349);
      expect(page.numOf('1.250')).toBe(1.25);
    }
  });
});

describe('Instellen, Accu', () => {
  it('shows and keeps the comma', () => {
    const s = openTab(SAVED);
    expect(s.byId('ps-storeSunEur').value).toBe('0,05');
    // 0.7.0: each is saved when its field is left, and only that one.
    typeIn(s.byId('ps-capKwh'), '9,6');
    expect(s.settings.planSettings).toEqual({ ...SAVED, capKwh: 9.6 });
    typeIn(s.byId('ps-storeSunEur'), '0.02');
    expect(s.settings.planSettings).toEqual({
      ...SAVED,
      capKwh: 9.6,
      storeSunEur: 0.02,
    });
    expect(s.byId('ps-storeSunEur').value).toBe('0,02');
  });

  it.each([
    ['4,8 kWh', 'unread'],
    ['', 'empty'],
  ])('%j is refused in words; what was saved stays', (raw, key) => {
    const s = openTab(SAVED);
    typeIn(s.byId('ps-capKwh'), raw);
    expect(s.settings.planSettings).toEqual(SAVED);
    expect(said(s)).toBe(
      nl('settings.number.' + key).replace('{list}', name('capKwh'))
    );
    expect(s.byId('ps-capKwh').value).toBe(raw); // still there to repair
    // 0.7.0: left like that, the sheet says so and shows what is stored.
    s.page.showTab(s.homey, 'overview');
    expect(s.byId('ps-capKwh').value).toBe('4,8');
    expect(said(s)).toBe(
      nl('settings.change.typed_gone').replace('{list}', name('capKwh'))
    );
  });

  it('the slider follows a comma, and writes one', () => {
    const s = openTab({ ...SAVED, solarPct: 90 });
    const wrap = s.byId('ps-minSocPct').parent!;
    const range = wrap.querySelector('input')!;
    expect(range.type).toBe('range');
    type(s, 'ps-minSocPct', '15');
    expect(range.value).toBe('15');
    range.value = '12';
    range.fire('input');
    expect(s.byId('ps-minSocPct').value).toBe('12');
    // Nothing readable: the slider stays where it was.
    type(s, 'ps-minSocPct', '');
    expect(range.value).toBe('12');
  });
});

describe('0.7.0: "2.400", as the page writes it', () => {
  it.each([
    [false, '2.400'],
    [true, '2,400'],
  ])('the charging power (English %s): %s is 2400 W', (en, raw) => {
    const s = openTab({ ...SAVED, chargeW: 1800 });
    s.page.NUM_EN = en;
    typeIn(s.byId('ps-chargeW'), raw);
    expect(s.settings.planSettings).toMatchObject({ ...SAVED });
    expect(s.settings.planSettings).not.toHaveProperty('chargeW', 1800);
    expect(s.byId('ps-chargeW').value).toBe('2400');
    expect(said(s)).toContain(en ? '2,400 W' : '2.400 W');
  });

  it('the other sign is refused, with how it can be typed', () => {
    const s = openTab({ ...SAVED, chargeW: 1800 });
    typeIn(s.byId('ps-chargeW'), '2,400');
    expect(s.settings.planSettings).toEqual({ ...SAVED, chargeW: 1800 });
    expect(said(s)).toBe(
      nl('settings.number.unread').replace('{list}', name('chargeW'))
    );
    expect(said(s)).toContain('1100 of 1.100, niet 1,100');
  });

  it.each([
    [false, '2.400'],
    [true, '2,400'],
  ])('the capacity is no 2.4 kWh then (English %s)', (en, raw) => {
    const s = openTab(SAVED);
    s.page.NUM_EN = en;
    typeIn(s.byId('ps-capKwh'), raw);
    expect(s.settings.planSettings).toEqual(SAVED);
    expect(said(s)).toContain('100 kWh'); // from … to
    typeIn(s.byId('ps-capKwh'), en ? '2.400' : '2,400');
    expect(s.settings.planSettings).toEqual({ ...SAVED, capKwh: 2.4 });
  });

  it('a lamp of 1.000 W, and a roof of 2.400 kWp', () => {
    const s = openSettings();
    s.settings.lamps = { devices: { hal: { w: 6 } } };
    s.page.applView = { views: [], lampSettings: s.settings.lamps };
    s.page.lampDrawn = { devices: { hal: { w: 6 } } };
    const row = s.page.lampRow(s.homey, { id: 'hal', name: 'Hal' }, []);
    typeIn(row.querySelectorAll('input')[0]!, '1.000');
    expect(s.settings.lamps).toEqual({ devices: { hal: { w: 1000 } } });
    expect(said(s)).toContain('1.000 W');

    const roof = { name: 'Dak', kwp: 2, tilt: 35, compass: 180, kind: 'ac' };
    s.settings.solarPlanes = [{ ...roof }];
    s.page.loadPlanes(s.homey);
    typeIn(s.byId('srcPlanes').querySelectorAll('input')[1]!, '2.400');
    expect(s.settings.solarPlanes).toEqual([roof]);
    expect(said(s)).toContain(nl('settings.planes.kwp'));
  });

  it('prices keep their point and their comma', () => {
    const s = openTab(SAVED);
    typeIn(s.byId('ps-minProfitEur'), '0.125');
    expect(s.settings.planSettings).toEqual({ ...SAVED, minProfitEur: 0.125 });
    typeIn(s.byId('ps-minProfitEur'), '0,130');
    expect(s.settings.planSettings).toEqual({ ...SAVED, minProfitEur: 0.13 });
  });
});

describe('the other tabs', () => {
  it.each(['', '365 dagen'])('Opnemen: %j days is not saved as 14', raw => {
    const s = openSettings();
    s.settings.recRawRetentionDays = 365;
    s.page.showTab(s.homey, 'record');
    const before = JSON.stringify(s.settings);
    typeIn(s.byId('retention'), raw);
    expect(JSON.stringify(s.settings)).toBe(before);
    expect(said(s)).toContain(nl('settings.record.retention'));
    s.page.showTab(s.homey, 'overview');
    expect(s.byId('retention').value).toBe('365');
  });

  it.each([
    ['1,5', 2],
    ['9999', 3650],
    ['30', null],
  ])(
    'Opnemen: %s days: says what it kept when that is another number',
    (raw, kept) => {
      const s = openSettings();
      s.page.showTab(s.homey, 'record');
      typeIn(s.byId('retention'), raw);
      expect(s.settings.recRawRetentionDays).toBe(kept ?? 30);
      const text = said(s);
      expect(text).toContain(nl('settings.data.saved'));
      expect(text).toContain(
        kept === null
          ? `${nl('settings.record.retention')}: 30 (was 90).`
          : nl('settings.record.retention_kept').replace(
              '{n}',
              kept === 3650 ? '3.650' : String(kept)
            )
      );
      expect(s.byId('retention').value).toBe(String(kept ?? 30));
    }
  );

  it('Apparaten: watts "off" without watts "on": "Voeg toe" says it is not kept', () => {
    const s = openSettings();
    s.page.applView = { views: [], lamps: [], settings: {} };
    const row = s.page.lampRow(s.homey, { id: 'hal', name: 'Hal' }, []);
    const [on, off] = row.querySelectorAll('input');
    typeIn(off, '0,4');
    row.press(nl('settings.lamps.put'));
    expect(s.settings.lamps).toBeUndefined();
    expect(said(s)).toBe(`Hal: ${nl('settings.lamps.need_w')}.`);
    typeIn(on, '6');
    row.press(nl('settings.lamps.put'));
    expect(s.settings.lamps).toEqual({ devices: { hal: { w: 6, off: 0.4 } } });
    expect(said(s)).toBe('Hal: 6 W aan · 0,4 W uit. Opgeslagen.');
  });

  it('Apparaten: watts that are no number keep the saved lamp', () => {
    const s = openSettings();
    const saved = { devices: { hal: { w: 6, off: 0.4 } } };
    s.settings.lamps = saved;
    s.page.applView = { views: [], lampSettings: saved, settings: {} };
    s.page.lampDrawn = JSON.parse(JSON.stringify(saved)) as object;
    const row = s.page.lampRow(s.homey, { id: 'hal', name: 'Hal' }, []);
    const [on, off] = row.querySelectorAll('input');
    expect([on.value, off.value]).toEqual(['6', '0,4']);
    typeIn(on, '6 W');
    const words = nl('settings.number.unread').replace('{list}', 'Hal');
    expect(row.textContent).toContain(words);
    expect(said(s)).toBe(words);
    expect(s.settings.lamps).toEqual(saved);
    typeIn(on, '6,5');
    expect(s.settings.lamps).toEqual({
      devices: { hal: { w: 6.5, off: 0.4 } },
    });
    expect(row.textContent).not.toContain(words);
  });

  it('Bronnen: a roof with a comma is saved, one that is no number is not', () => {
    const s = openSettings();
    const roof = { name: 'Dak', kwp: 2, tilt: 35, compass: 180, kind: 'ac' };
    s.settings.solarPlanes = [{ ...roof }];
    s.page.loadPlanes(s.homey);
    const kwp = s.byId('srcPlanes').querySelectorAll('input')[1]!;
    typeIn(kwp, '2,x');
    expect(s.settings.solarPlanes).toEqual([roof]);
    expect(said(s)).toBe(
      nl('settings.number.unread').replace('{list}', nl('settings.planes.kwp'))
    );
    typeIn(kwp, '2,46');
    expect(s.settings.solarPlanes).toMatchObject([{ kwp: 2.46 }]);
    expect(said(s)).toBe(`Dak. ${nl('settings.planes.saved')}`);
  });

  it('the calculator: an empty field gives no formula without tax', () => {
    const s = openSettings();
    s.page.feedIn = { presets: [], choice: null, unclear: [], checked: '' }; // read
    s.page.renderPriceHelp(s.homey, null);
    const box = s.byId('priceHelp');
    const eb = box.querySelectorAll('.num-in')[0]!;
    expect(box.querySelectorAll('.ph-code')).not.toHaveLength(0);
    eb.value = '';
    eb.fire('input');
    expect(box.querySelectorAll('.ph-code')).toHaveLength(0);
    expect(box.textContent).toContain(nl('settings.pricehelp.fill'));
  });
});
