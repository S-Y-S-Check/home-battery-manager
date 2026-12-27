import { describe, expect, it } from 'vitest';
import {
  brandMoved,
  NEW_BATTERY_POLL_INTERVAL_S,
  settingsFrom,
  type RawSettings,
} from './device-settings';
import settingFields from '../../drivers/battery/driver.settings.compose.json';
import { BRAND_LABELS } from '../protocol/brands';
import { MAX_REGISTER_POWER_DEFAULT } from '../protocol/registers';

describe('settingsFrom', () => {
  it('maps every snake_case key to its camelCase field', () => {
    const raw: RawSettings = {
      host: '192.168.1.50',
      port: 8080,
      poll_interval: 10,
      brand: 'aeg',
      max_charge_power: 1200,
      max_discharge_power: 1500,
      verify_interval: 30,
      order_base: '6',
      order_again: false,
    };

    expect(settingsFrom(raw)).toEqual({
      host: '192.168.1.50',
      port: 8080,
      pollIntervalS: 10,
      brand: 'aeg',
      maxChargePowerW: 1200,
      maxDischargePowerW: 1500,
      verifyIntervalS: 30,
      orderBase: '6',
      orderAgain: false,
    });
  });

  it('defaults host to an empty string when absent', () => {
    expect(settingsFrom({}).host).toBe('');
  });

  it('defaults port to 0 when absent', () => {
    expect(settingsFrom({}).port).toBe(0);
  });

  it('defaults pollIntervalS to 5 when poll_interval is absent', () => {
    expect(settingsFrom({}).pollIntervalS).toBe(5);
  });

  // 0.6.7: a new battery gets 10 s at pairing. One that never stored the
  // setting must stay at 5 s, whether Homey hands it nothing or the default
  // of the manifest: so both of those stay 5.
  it('leaves a battery without a stored poll interval at 5 s', () => {
    const fields = settingFields.flatMap(group => group.children as unknown[]);
    const field = (
      fields as Array<{
        id: string;
        value: number;
        hint: { nl: string; en: string };
      }>
    ).find(child => child.id === 'poll_interval')!;
    expect(NEW_BATTERY_POLL_INTERVAL_S).toBe(10);
    expect(field.value).toBe(5);
    expect(settingsFrom({ host: 'h', port: 8080 }).pollIntervalS).toBe(5);
    expect(settingsFrom({ poll_interval: field.value }).pollIntervalS).toBe(5);
    // The advice is in the hint, in both languages.
    expect(field.hint.nl).toContain('De fabrikant raadt 10 aan');
    expect(field.hint.en).toContain('The manufacturer advises 10');
  });

  // 0.7.2: the list in Homey is Sunpura and another brand.
  describe('another brand', () => {
    it('is the one named beside it, when the app knows that', () => {
      const of = (other_brand?: string) =>
        settingsFrom({ brand: 'other', other_brand }).brand;
      expect(of('AEG Solarcube')).toBe('aeg');
      expect(of('Merk X')).toBe('other');
      expect(of('')).toBe('other');
      expect(of()).toBe('other');
      // The name beside a Sunpura says nothing.
      expect(settingsFrom({ brand: 'sunpura', other_brand: 'AEG' }).brand).toBe(
        'sunpura'
      );
    });

    it('every brand from before keeps what the app does for it', () => {
      for (const brand of Object.keys(BRAND_LABELS)) {
        const raw: RawSettings = {
          host: '192.168.1.50',
          port: 8080,
          brand,
          max_charge_power: 2500,
          max_discharge_power: 2500,
        };
        const moved = brandMoved(raw);
        if (brand === 'sunpura' || brand === 'other') {
          expect(moved, brand).toBe(null);
          continue;
        }
        expect(moved).toEqual({
          brand: 'other',
          other_brand: BRAND_LABELS[brand as keyof typeof BRAND_LABELS],
        });
        expect(settingsFrom({ ...raw, ...moved }), brand).toEqual(
          settingsFrom(raw)
        );
        expect(settingsFrom(raw).brand).toBe(brand);
      }
      expect(brandMoved({})).toBe(null);
      expect(brandMoved({ brand: 'constructor' })).toBe(null);
    });

    it('the list in Homey has these two, in the words of the pairing', () => {
      const fields = settingFields.flatMap(
        group => group.children as unknown[]
      ) as Array<{
        id: string;
        type: string;
        value?: string;
        values?: Array<{ id: string; label: { nl: string; en: string } }>;
      }>;
      const list = fields.find(f => f.id === 'brand')!;
      expect(list.values!.map(v => v.id)).toEqual(['sunpura', 'other']);
      expect(list.values![1]!.label).toEqual({
        nl: 'Ander merk (niet getest)',
        en: 'Another brand (not tested)',
      });
      // A battery that never stored a brand: as before.
      expect(list.value).toBe('other');
      expect(fields.find(f => f.id === 'other_brand')).toMatchObject({
        type: 'text',
        value: '',
      });
    });
  });

  it('defaults brand to other when absent', () => {
    expect(settingsFrom({}).brand).toBe('other');
  });

  it('defaults maxChargePowerW to MAX_REGISTER_POWER_DEFAULT when absent', () => {
    expect(settingsFrom({}).maxChargePowerW).toBe(MAX_REGISTER_POWER_DEFAULT);
  });

  it('defaults maxDischargePowerW to MAX_REGISTER_POWER_DEFAULT when absent', () => {
    expect(settingsFrom({}).maxDischargePowerW).toBe(
      MAX_REGISTER_POWER_DEFAULT
    );
  });

  it('defaults verifyIntervalS to 60 when verify_interval is absent', () => {
    expect(settingsFrom({}).verifyIntervalS).toBe(60);
  });

  // 0.7.1: 3, as the maker of Sunpura asked; 6 only by choice. A battery from
  // before has nothing stored, or what Homey makes of the manifest's default.
  it('3020 with an own order: 3, unless 6 was chosen', () => {
    const fields = settingFields.flatMap(group => group.children as unknown[]);
    const field = (
      fields as Array<{
        id: string;
        value: string;
        values: Array<{ id: string; label: { nl: string; en: string } }>;
        hint: { nl: string; en: string };
      }>
    ).find(child => child.id === 'order_base')!;
    expect(field.value).toBe('3');
    expect(field.values.map(v => [v.id, v.label.nl, v.label.en])).toEqual([
      ['3', 'Zoals de fabrikant (3)', 'As the manufacturer (3)'],
      ['6', 'Zoals voorheen (6)', 'As before (6)'],
    ]);
    expect(field.hint.nl).toContain('Alleen voor Sunpura');
    expect(field.hint.en).toContain('Sunpura only');
    expect(settingsFrom({}).orderBase).toBe('3');
    expect(settingsFrom({ order_base: field.value }).orderBase).toBe('3');
    expect(settingsFrom({ order_base: '6' }).orderBase).toBe('6');
    for (const odd of ['', '5', 6, null, true]) {
      expect(settingsFrom({ order_base: odd }).orderBase).toBe('3');
    }
  });

  // 0.7.1: a switch of its own, so that this can go off without going back a
  // version. A battery from before has nothing stored: on.
  it('an order goes out again when needed, unless that was switched off', () => {
    const fields = settingFields.flatMap(group => group.children as unknown[]);
    const field = (
      fields as Array<{ id: string; type: string; value: boolean }>
    ).find(child => child.id === 'order_again')!;
    expect(field).toMatchObject({ type: 'checkbox', value: true });
    expect(settingsFrom({}).orderAgain).toBe(true);
    expect(settingsFrom({ order_again: null }).orderAgain).toBe(true);
    expect(settingsFrom({ order_again: true }).orderAgain).toBe(true);
    expect(settingsFrom({ order_again: false }).orderAgain).toBe(false);
  });

  it('applies all defaults together for a fully empty settings object', () => {
    expect(settingsFrom({})).toEqual({
      host: '',
      port: 0,
      pollIntervalS: 5,
      brand: 'other',
      maxChargePowerW: MAX_REGISTER_POWER_DEFAULT,
      maxDischargePowerW: MAX_REGISTER_POWER_DEFAULT,
      verifyIntervalS: 60,
      orderBase: '3',
      orderAgain: true,
    });
  });

  // The settings page offers 2500W to every brand because Homey cannot vary a
  // field's range per device, so the brand's real ceiling binds here instead.
  it('caps both power limits at the brand ceiling', () => {
    const raw: RawSettings = {
      brand: 'jet',
      max_charge_power: 2500,
      max_discharge_power: 2500,
    };

    expect(settingsFrom(raw).maxChargePowerW).toBe(2400);
    expect(settingsFrom(raw).maxDischargePowerW).toBe(2400);
  });

  it('lets TSUN keep 2500W', () => {
    const raw: RawSettings = {
      brand: 'tsun',
      max_charge_power: 2500,
      max_discharge_power: 2500,
    };

    expect(settingsFrom(raw).maxChargePowerW).toBe(2500);
    expect(settingsFrom(raw).maxDischargePowerW).toBe(2500);
  });

  it('leaves a value below the ceiling untouched', () => {
    const raw: RawSettings = {
      brand: 'tsun',
      max_charge_power: 800,
      max_discharge_power: 1200,
    };

    expect(settingsFrom(raw).maxChargePowerW).toBe(800);
    expect(settingsFrom(raw).maxDischargePowerW).toBe(1200);
  });

  it('caps an unbranded device at the default ceiling', () => {
    const raw: RawSettings = {
      max_charge_power: 9000,
      max_discharge_power: 9000,
    };

    expect(settingsFrom(raw).maxChargePowerW).toBe(2400);
    expect(settingsFrom(raw).maxDischargePowerW).toBe(2400);
  });

  it('applies the same defaults when the keys are explicitly null or undefined', () => {
    const raw: RawSettings = {
      host: null,
      port: undefined,
      poll_interval: null,
      brand: undefined,
      max_charge_power: null,
      max_discharge_power: undefined,
      verify_interval: null,
    };

    expect(settingsFrom(raw)).toEqual({
      host: '',
      port: 0,
      pollIntervalS: 5,
      brand: 'other',
      maxChargePowerW: MAX_REGISTER_POWER_DEFAULT,
      maxDischargePowerW: MAX_REGISTER_POWER_DEFAULT,
      verifyIntervalS: 60,
      orderBase: '3',
      orderAgain: true,
    });
  });
});
