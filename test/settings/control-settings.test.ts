import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { nl, openSettings, type FakeEl } from './page-runner';
import {
  controlSettingsFrom,
  type ControlSettingsRead,
} from '../../lib/diag/control-settings';
import {
  applyControlRead,
  emptyControlWatch,
  type ControlWatchRecord,
} from '../../lib/diag/control-history';
import { inventoryFields } from '../../lib/diag/field-inventory';
import { registerFallback } from '../../lib/diagnostics';
import type { DeviceDiag } from '../../lib/diag/diag-store';
import sunpuraPvAndAc from '../fixtures/sunpura-pv-and-ac.json';

/**
 * 0.5.0: tab Systeem, card Accu's: the control settings of the
 * last press of the diagnostics button, and the values of a coupled plug or
 * meter, with every serial number and id hidden.
 */

const AT = '2026-12-17T09:30:00.000Z';
const base = sunpuraPvAndAc.last_poll as Record<string, unknown>;

function frame(): Record<string, unknown> {
  return {
    ...base,
    PlugInfoList: [
      { DevAddr: 3, PlugActvePower: 57, PlugSN: 'SECRET-PLUG', PlugStatus: 1 },
    ],
    meterList: [
      { SN: 'SECRET-M1', id: 'SECRET-ID', power: 412, defaultMeter: 1 },
      { SN: 'SECRET-M2', id: 'SECRET-ID2', power: 0, defaultMeter: 0 },
    ],
  };
}

// As the app stores it: the inventory through the same code, with its times.
function entry(controlSettings?: ControlSettingsRead | null): DeviceDiag {
  const inventory = inventoryFields(frame())!;
  return {
    name: 'Thuisaccu',
    updatedAt: AT,
    inventory: { ...inventory, changedAt: AT, valuesAt: AT },
    registerWatch: null,
    ...(controlSettings === undefined ? {} : { controlSettings }),
  };
}

function render(d: DeviceDiag | Record<string, unknown>): FakeEl {
  const s = openSettings();
  s.page.renderDevices(s.homey, { 'bat-1': d });
  return s.byId('devices');
}

const rows = (box: FakeEl): string[][] =>
  box
    .querySelectorAll('tr')
    .map(tr =>
      tr.children.map(c => (typeof c === 'string' ? c : c.textContent))
    );

const plain = (s: string): string => s.replace(/\u00a0/g, ' ');

describe('Hulp, Systeem: the control settings', () => {
  it('says how to read them while they have not been read', () => {
    const box = render(entry());
    expect(box.textContent).toContain(nl('settings.ctlread.title'));
    expect(box.textContent).toContain(nl('settings.ctlread.not_read'));
    // Also for an entry stored by 0.4.29, or a broken one.
    expect(render(entry(null)).textContent).toContain(
      nl('settings.ctlread.not_read')
    );
    expect(
      render({ ...entry(), controlSettings: 'garbage' }).textContent
    ).toContain(nl('settings.ctlread.not_read'));
  });

  it('lists field and value, with the time it was read', () => {
    const read = controlSettingsFrom(
      {
        response: 'EnergycontrolparametersList',
        fields: {
          MeterSelector: '1',
          SystemMaxPowerLimit: '2400,2400,0,0',
          MeterSN: 'SECRET-SN',
          PeakShavingConfig: '',
        },
        responseKeys: ['ControlInfoField'],
      },
      AT
    );
    const box = render(entry(read));
    const h4 = box.querySelectorAll('h4')[0]!.textContent;
    expect(plain(h4)).toMatch(
      /^Stuurinstellingen \(gelezen \S+ 17‑12 \d\d:\d\d\)$/
    );
    const table = rows(box);
    expect(table).toContainEqual(['MeterSelector', '1']);
    expect(table.map(r => r.map(plain))).toContainEqual([
      'SystemMaxPowerLimit',
      '2400, 2400, 0, 0',
    ]);
    expect(table).toContainEqual(['MeterSN', '…']);
    expect(table).toContainEqual(['PeakShavingConfig', '—']);
    expect(box.textContent).not.toContain('SECRET');
  });

  it('says so when the battery did not answer', () => {
    const box = render(entry(controlSettingsFrom(null, AT)));
    expect(box.textContent).toContain(nl('settings.ctlread.no_answer'));
    // 0.5.6: the raw fields of the battery have a fold of their own.
    expect(
      box
        .querySelectorAll('details')
        .filter(d => !d.className.includes('ux4-raw'))
    ).toHaveLength(0);
  });

  it('shows the register values of the fallback, folded', () => {
    const read: ControlSettingsRead = {
      ...controlSettingsFrom(null, AT),
      registers: registerFallback({
        fetched_at: AT,
        registers: { '3000': '1', '3023': '10' },
        key_registers: {},
        range: [3000, 3039],
        error: null,
      }),
    };
    const box = render(entry(read));
    expect(box.textContent).toContain(nl('settings.ctlread.registers'));
    const details = box
      .querySelectorAll('details')
      .filter(d => !d.className.includes('ux4-raw'));
    expect(details).toHaveLength(1);
    expect(details[0]!.open).toBe(false);
    expect(details[0]!.querySelector('summary')!.textContent).toBe(
      'Registers 3000–3039 (2)'
    );
    expect(rows(details[0]!)).toEqual([
      ['3000', '1'],
      ['3023', '10'],
    ]);
  });

  it('names the keys of an answer without settings, never values', () => {
    const read = controlSettingsFrom(
      {
        response: 'EnergycontrolparametersList',
        fields: null,
        responseKeys: ['Result'],
      },
      AT
    );
    expect(render(entry(read)).textContent).toContain(
      'De accu antwoordde, maar niet met instellingen (in het antwoord: Result).'
    );
    const empty = controlSettingsFrom(
      {
        response: 'EnergycontrolparametersList',
        fields: {},
        responseKeys: [],
      },
      AT
    );
    expect(render(entry(empty)).textContent).toContain(
      nl('settings.ctlread.empty')
    );
  });
});

describe('Hulp, Systeem: the values of a coupled plug or meter', () => {
  it('stand next to their names, serial numbers and ids hidden', () => {
    const box = render(entry());
    const table = rows(box).map(r => r.map(plain));
    expect(table).toContainEqual([
      'PlugInfoList',
      'DevAddr = 3, PlugActvePower = 57, PlugSN = …, PlugStatus = 1',
    ]);
    expect(table).toContainEqual([
      'meterList 1/2',
      'SN = …, id = …, power = 412, defaultMeter = 1',
    ]);
    expect(table).toContainEqual([
      'meterList 2/2',
      'SN = …, id = …, power = 0, defaultMeter = 0',
    ]);
    expect(box.textContent).not.toContain('SECRET');
    expect(box.textContent).toContain(nl('settings.ctlread.values_note'));
  });

  it('an inventory of 0.4.29 still shows the names only', () => {
    const d = entry();
    delete d.inventory!.listValues;
    delete d.inventory!.valuesAt;
    const box = render(d);
    expect(rows(box).map(r => r.map(plain))).toContainEqual([
      'meterList',
      '2: SN, defaultMeter, id, power',
    ]);
    expect(box.textContent).not.toContain(nl('settings.ctlread.values_note'));
  });
});

// 0.5.8: the app's own hourly read (the schedule watch) fills the card too.
describe('Hulp, Systeem: the control settings, read by the app itself', () => {
  const LATER = '2026-12-17T11:30:00.000Z';
  const reply = (selector: string) => ({
    response: 'EnergycontrolparametersList',
    fields: { MeterSelector: selector, MeterSN: 'SECRET-SN' },
    responseKeys: [],
  });
  const watchAt = (
    at: string,
    f: ReturnType<typeof reply> | null,
    from: ControlWatchRecord = emptyControlWatch()
  ): ControlWatchRecord =>
    applyControlRead(from, controlSettingsFrom(f, at), 'bat-1', {
      startMs: Date.parse(at),
      waitMs: 400,
    }).record;
  const show = (d: DeviceDiag, watch: unknown): FakeEl => {
    const s = openSettings();
    s.page.renderDevices(s.homey, { 'bat-1': d }, { 'bat-1': watch });
    return s.byId('devices');
  };
  const title = (box: FakeEl): string =>
    plain(box.querySelectorAll('h4')[0]!.textContent);

  it('shows the hourly read when the button was never pressed', () => {
    const box = show(entry(), watchAt(AT, reply('2')));
    expect(title(box)).toMatch(
      /^Stuurinstellingen \(automatisch gelezen \S+ 17‑12 \d\d:\d\d\)$/
    );
    expect(rows(box)).toContainEqual(['MeterSelector', '2']);
    expect(box.textContent).not.toContain(nl('settings.ctlread.not_read'));
    expect(box.textContent).not.toContain('SECRET');
  });

  it('shows the newest of the button and the hourly read', () => {
    const pressed = controlSettingsFrom(reply('1'), AT);
    // The hourly read is later: it wins.
    let box = show(entry(pressed), watchAt(LATER, reply('2')));
    expect(title(box)).toContain('automatisch gelezen');
    expect(rows(box)).toContainEqual(['MeterSelector', '2']);
    // The button was pressed after the hourly read: the button wins.
    box = show(
      entry(controlSettingsFrom(reply('1'), LATER)),
      watchAt(AT, reply('2'))
    );
    expect(title(box)).not.toContain('automatisch');
    expect(rows(box)).toContainEqual(['MeterSelector', '1']);
  });

  it('keeps the button read while the hourly read got no answer', () => {
    const pressed = controlSettingsFrom(reply('1'), AT);
    const watch = watchAt(LATER, null, watchAt(AT, reply('2')));
    expect(watch.lastStatus).toBe('no_answer');
    const box = show(entry(pressed), watch);
    expect(title(box)).not.toContain('automatisch');
    expect(rows(box)).toContainEqual(['MeterSelector', '1']);
    // And a broken record changes nothing.
    for (const broken of [null, 7, 'garbage', { lastStatus: 'ok' }]) {
      expect(title(show(entry(pressed), broken))).not.toContain('automatisch');
    }
  });

  it('0.6.1: says when the settings last changed, when that was before the read', () => {
    // Read at AT, the same again at LATER: changed at AT.
    const same = watchAt(LATER, reply('2'), watchAt(AT, reply('2')));
    expect(title(show(entry(), same))).toMatch(
      /^Stuurinstellingen \(automatisch gelezen \S+ 17‑12 \d\d:\d\d · veranderd \S+ 17‑12 \d\d:\d\d\)$/
    );
    // Changed at the read itself: no second time.
    const changed = watchAt(LATER, reply('3'), watchAt(AT, reply('2')));
    expect(title(show(entry(), changed))).not.toContain('veranderd');
  });
});

describe('the texts', () => {
  const texts = (lang: string) =>
    (
      JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
        settings: Record<string, Record<string, string>>;
      }
    ).settings.ctlread!;

  it('exist in Dutch and English with the same keys and placeholders', () => {
    const nlTexts = texts('nl');
    const enTexts = texts('en');
    expect(Object.keys(enTexts)).toEqual(Object.keys(nlTexts));
    for (const key of Object.keys(nlTexts)) {
      const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
      expect(holes(enTexts[key]!), key).toEqual(holes(nlTexts[key]!));
    }
  });

  it('do not promise the read within half a minute', () => {
    // Review: without an answer the button makes three reads of 10 s
    // each (named read, wide registers, fallback), so the result is stored
    // only after 30 s or more.
    expect(texts('nl').not_read).not.toMatch(/halve minuut/);
    expect(texts('en').not_read).not.toMatch(/half a minute/);
    expect(texts('nl').not_read).toContain('na een minuut');
    expect(texts('en').not_read).toContain('after a minute');
  });

  it('name the button by its own title in that language', () => {
    const compose = JSON.parse(
      readFileSync('drivers/battery/driver.compose.json', 'utf8')
    ) as {
      capabilitiesOptions: Record<string, { title: Record<string, string> }>;
    };
    const title = compose.capabilitiesOptions['button.diagnostics']!.title;
    expect(texts('nl').not_read).toContain(`“${title.nl}”`);
    expect(texts('en').not_read).toContain(`“${title.en}”`);
    expect(texts('nl').intro).toContain(`“${title.nl}”`);
    expect(texts('en').intro).toContain(`“${title.en}”`);
  });
});
