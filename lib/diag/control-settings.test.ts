import { describe, expect, it } from 'vitest';
import {
  CONTROL_LIST_COMMAND,
  CONTROL_SETTING_FIELDS,
  controlSettingsFrom,
  isPrivateKey,
  MASK,
  maskRecord,
  MAX_TEXT,
  shownValue,
} from './control-settings';

const AT = '2026-12-17T09:30:00.000Z';

// A reply in the documented shape, with made-up values and a serial that
// must never come through.
const REPLY = {
  response: 'EnergycontrolparametersList',
  responseKeys: ['ControlInfoField'],
  fields: {
    EnergyManagement: '0',
    MeterSelector: '1',
    SystemMaxPowerLimit: '2400,2400,0,0',
    PowerRegulationOperatingPoint: '-15',
    PeriodValidTimestamp: '2026-12-01 06:00:00',
    InstantControlPeriod: '1,20261218,0,07:00,08:00,600,0,6,90,15',
    ZzUnknownField: '7',
    DeviceSN: 'SECRET-SERIAL',
  } as Record<string, unknown>,
};

describe('CONTROL_SETTING_FIELDS', () => {
  it('asks for the documented read fields, the periods 1 to 16 included', () => {
    for (const name of [
      'MeterSelector',
      'PeriodValidTimestamp',
      'InstantControlPeriod',
      'EnergyManagement',
      'SystemMaxPowerLimit',
      'PowerRegulationOperatingPoint',
      'ScheduledModeEnabled',
      'DeviceGridInputPowerLimit',
      'PeakShavingConfig',
      'BaseDischargePower',
      'ValleyChargePowerStrategy',
      'SystemAcChargePowerLimits',
      'VppDispatchPeriod',
      'PowerControlPeriod1',
      'PowerControlPeriod16',
    ]) {
      expect(CONTROL_SETTING_FIELDS).toContain(name);
    }
    expect(new Set(CONTROL_SETTING_FIELDS).size).toBe(
      CONTROL_SETTING_FIELDS.length
    );
    expect(CONTROL_SETTING_FIELDS).not.toContain('PowerControlPeriod17');
  });

  it('never names wifi, a password or device management', () => {
    for (const name of CONTROL_SETTING_FIELDS) {
      expect(name).not.toMatch(/wifi|pass|ssid|devicemanagement|token/i);
      // And none of them is hidden on the page by the privacy filter.
      expect(isPrivateKey(name)).toBe(false);
    }
  });
});

describe('isPrivateKey', () => {
  it('hides serial numbers, ids and credentials', () => {
    for (const key of [
      'SN',
      'PlugSN',
      'StorageSN',
      'ChargerSN',
      'HotSN',
      'deviceSn',
      'datalogSn',
      's_sn',
      'id',
      'ID',
      'MeterId',
      'serial',
      'SerialNumber',
      'device_serial',
      'SSID',
      'ssid',
      'WifiPassword',
      'wifi_password',
      'Password',
      'token',
      'apiKey',
      'api_key',
      'secret',
      'mac',
      'macAddress',
      'host',
      'email',
      'latitude',
      'longitude',
    ]) {
      expect(isPrivateKey(key), key).toBe(true);
    }
  });

  it('also hides "pass" and "key" inside one lowercase or compound word', () => {
    // Review: as whole words only these slipped through.
    for (const key of [
      'passcode',
      'Passphrase',
      'WPAPassphrase',
      'apikey',
      'privatekey',
      'wpakey',
      'AuthKey',
      'routerpass',
    ]) {
      expect(isPrivateKey(key), key).toBe(true);
    }
    expect(shownValue('WPAPassphrase', 'hunter2')).toBe(MASK);
  });

  it('keeps the fields of the plug and meter lists that hold no serial', () => {
    for (const key of [
      'DataAgeMs',
      'DataStale',
      'DevAddr',
      'FansDevType',
      'PlugActvePower',
      'PlugCurrent',
      'PlugElectricity',
      'PlugRatePower',
      'PlugStatus',
      'PlugVol',
      'IsInterconnect',
      'IsThirdParty',
      'isThirdParty',
      'defaultMeter',
      'power',
      'status',
      'type',
      // "mac" and "valid" inside a word are no reason to hide it.
      'SystemAcChargePowerLimits',
      'PeriodValidTimestamp',
    ]) {
      expect(isPrivateKey(key), key).toBe(false);
    }
  });
});

describe('shownValue and maskRecord', () => {
  it('masks a private value, but leaves an unset one unset', () => {
    expect(shownValue('PlugSN', 'ABC123')).toBe(MASK);
    expect(shownValue('id', 7)).toBe(MASK);
    expect(shownValue('PlugSN', '')).toBe('');
    expect(shownValue('PlugSN', null)).toBeNull();
    expect(shownValue('PlugSN', undefined)).toBeNull();
  });

  it('keeps numbers, booleans and text as they came, text cut short', () => {
    expect(shownValue('PlugActvePower', 12.5)).toBe(12.5);
    expect(shownValue('DataStale', false)).toBe(false);
    expect(shownValue('MeterSelector', '1')).toBe('1');
    expect(shownValue('PlugVol', Number.NaN)).toBe('NaN');
    const long = 'x'.repeat(MAX_TEXT + 20);
    const shown = shownValue('Text', long) as string;
    expect(shown.length).toBe(MAX_TEXT + 1);
    expect(shown.endsWith(MASK)).toBe(true);
  });

  it('writes a nested value as JSON with its private keys masked', () => {
    expect(
      shownValue('Nested', { a: 1, SN: 'SECRET', list: [{ PlugSN: 'X' }] })
    ).toBe('{"a":1,"SN":"…","list":[{"PlugSN":"…"}]}');
  });

  it('caps the number of keys', () => {
    const many = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`k${i}`, i])
    );
    expect(Object.keys(maskRecord(many, 40))).toHaveLength(40);
    expect(maskRecord({ PlugSN: 'S', PlugStatus: 1 })).toEqual({
      PlugSN: MASK,
      PlugStatus: 1,
    });
  });
});

describe('controlSettingsFrom', () => {
  it('unwraps ControlInfoField: known fields first, in the asked order', () => {
    const read = controlSettingsFrom(REPLY, AT);
    expect(read.status).toBe('ok');
    expect(read.at).toBe(AT);
    expect(read.error).toBeNull();
    expect(read.registers).toBeNull();
    expect(Object.keys(read.fields)).toEqual([
      'EnergyManagement',
      'MeterSelector',
      'SystemMaxPowerLimit',
      'PowerRegulationOperatingPoint',
      'PeriodValidTimestamp',
      'InstantControlPeriod',
      'DeviceSN',
      'ZzUnknownField',
    ]);
    expect(read.fields.MeterSelector).toBe('1');
    expect(read.fields.DeviceSN).toBe(MASK);
    expect(JSON.stringify(read)).not.toContain('SECRET');
  });

  it('matches the reply on its name, also in another case or without one', () => {
    expect(
      controlSettingsFrom(
        { ...REPLY, response: CONTROL_LIST_COMMAND.toUpperCase() },
        AT
      ).status
    ).toBe('ok');
    expect(controlSettingsFrom({ ...REPLY, response: null }, AT).status).toBe(
      'ok'
    );
  });

  it('takes a reply to another question as no answer to this one', () => {
    const read = controlSettingsFrom(
      {
        response: 'EnergyParameter',
        responseKeys: ['SSumInfoList', 'Storage_list'],
        fields: null,
      },
      AT
    );
    expect(read.status).toBe('no_answer');
    expect(read.reply).toBe('EnergyParameter');
    expect(read.fields).toEqual({});
  });

  it('is no answer when nothing came back, with the reason when known', () => {
    expect(controlSettingsFrom(null, AT)).toEqual({
      at: AT,
      status: 'no_answer',
      fields: {},
      responseKeys: [],
      reply: null,
      error: null,
      registers: null,
    });
    expect(controlSettingsFrom(null, AT, 'read failed: boom').error).toBe(
      'read failed: boom'
    );
  });

  it('keeps only the key names of an answer without ControlInfoField', () => {
    const read = controlSettingsFrom(
      {
        response: 'EnergycontrolparametersList',
        responseKeys: ['Result', 'ControlInfo'],
        fields: null,
      },
      AT
    );
    expect(read.status).toBe('other_reply');
    expect(read.responseKeys).toEqual(['ControlInfo', 'Result']);
    expect(read.fields).toEqual({});
  });

  it('accepts an empty ControlInfoField as an answer without settings', () => {
    const read = controlSettingsFrom({ ...REPLY, fields: {} }, AT);
    expect(read.status).toBe('ok');
    expect(read.fields).toEqual({});
  });

  it('never keeps a garbage reply name or too many key names', () => {
    const read = controlSettingsFrom(
      {
        response: 'x'.repeat(200),
        responseKeys: Array.from({ length: 40 }, (_, i) => `k${i}`),
        fields: null,
      },
      AT
    );
    expect(read.status).toBe('no_answer');
    expect(read.reply!.length).toBeLessThanOrEqual(41);
    expect(read.responseKeys.length).toBeLessThanOrEqual(20);
  });
});
