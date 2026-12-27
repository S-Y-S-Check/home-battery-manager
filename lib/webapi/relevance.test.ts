import { describe, expect, it } from 'vitest';
import {
  capabilityRelevance,
  isCostMirror,
  type RelevanceDevice,
} from './relevance';

// Capability sets as real devices report them (the owner's Homey, 05-12-2026),
// with generic labels.
const DEVICES: Record<string, RelevanceDevice> = {
  p1Meter: {
    className: 'sensor',
    capabilityIds: [
      'measure_power',
      'meter_power.consumed',
      'meter_power.returned',
      'measure_power.l1',
      'measure_current.l1',
      'measure_voltage.l1',
      'meter_gas',
      'measure_gas',
      'meter_water',
      'tariff',
      'rssi',
      'wifi_quality',
      'connection_error',
      'alarm_connectivity',
      'any_power_fail_count',
    ],
  },
  homeBattery: {
    className: 'battery',
    capabilityIds: [
      'measure_power',
      'measure_battery',
      'battery_charging_state',
      'meter_power.charged',
      'target_power',
      'target_power_mode',
      'measure_power.grid',
      'battery_min_soc',
      'battery_last_update',
      'battery_wifi_signal',
    ],
  },
  batterySocket: {
    className: 'battery',
    capabilityIds: [
      'onoff',
      'dim',
      'locked',
      'measure_power',
      'meter_power.consumed.t1',
      'measure_voltage',
      'rssi',
    ],
  },
  zigbeePlug: {
    className: 'networkrouter',
    capabilityIds: [
      'onoff',
      'power_outage_memory',
      'indicator_mode',
      'measure_power',
      'measure_current',
      'measure_voltage',
      'meter_power',
      'locked.child',
      'measure_linkquality',
      'last_seen',
    ],
  },
  phone: {
    className: 'other',
    capabilityIds: [
      'alarm_battery',
      'alarm_is_home',
      'alarm_is_moving',
      'measure_battery',
      'measure_percent_battery',
      'measure_interval',
    ],
  },
  colourLamp: {
    className: 'light',
    capabilityIds: [
      'onoff',
      'dim',
      'light_hue',
      'light_saturation',
      'light_temperature',
      'light_mode',
    ],
  },
  meteredLamp: {
    className: 'light',
    capabilityIds: ['onoff', 'measure_power', 'meter_power', 'dim'],
  },
  smokeAlarm: {
    className: 'smokealarm',
    capabilityIds: ['alarm_smoke', 'measure_battery', 'measure_pm1'],
  },
  climateSensor: {
    className: 'sensor',
    capabilityIds: [
      'alarm_presence',
      'measure_luminance',
      'measure_temperature',
      'measure_humidity',
      'measure_battery',
      'onoff.indicator',
      'measure_voltage_mv',
      'measure_linkquality',
    ],
  },
  thermostat: {
    className: 'thermostat',
    capabilityIds: [
      'locked.child',
      'system_mode',
      'target_temperature',
      'running_state',
      'measure_temperature.local',
      'measure_linkquality',
    ],
  },
  electricHeater: {
    className: 'heater',
    capabilityIds: [
      'onoff',
      'target_temperature',
      'measure_temperature',
      'heater_active',
    ],
  },
  priceSensor: {
    className: 'sensor',
    capabilityIds: [
      'meter_price_h0',
      'meter_price_m15',
      'meter_rank_price_h0_this_day',
      'hour_next_8h_lowest',
    ],
  },
  fuelPrice: {
    className: 'sensor',
    capabilityIds: ['measure_fuel_price', 'fuel_station', 'fuel_distance'],
  },
  solarForecast: {
    className: 'sensor',
    capabilityIds: [
      'measure_pvf_power_now',
      'meter_pvf_produced',
      'pvf_best_window',
      'meter_power.tomorrow',
      'measure_pvf_battery_shortfall',
    ],
  },
  costMirror: {
    className: 'other',
    capabilityIds: [
      'meter_power',
      'measure_watt_avg',
      'meter_kwh_this_day',
      'meter_money_this_day',
      'meter_tariff',
    ],
  },
  roofMirror: {
    className: 'other',
    capabilityIds: [
      'measure_power',
      'measure_watt_forecast.h1',
      'meter_kwh_forecast.tomorrow',
      'meter_money_this_day',
    ],
  },
  printer: {
    className: 'sensor',
    capabilityIds: ['onoff', 'printer_status', 'measure_supply.black'],
  },
  presence: {
    className: 'sensor',
    capabilityIds: ['presence', 'presence_mode', 'lastseen_time'],
  },
  waterMeter: {
    className: 'sensor',
    capabilityIds: ['meter_water', 'alarm_water'],
  },
  weatherStation: {
    className: 'sensor',
    capabilityIds: [
      'measure_temperature.outdoor',
      'measure_humidity.outdoor',
      'comfort_level',
      'alarm_battery.ch1',
    ],
  },
};

function useful(name: string): string[] {
  const device = DEVICES[name]!;
  return device.capabilityIds.filter(
    id => capabilityRelevance(device, id) === 'useful'
  );
}

describe('capabilityRelevance', () => {
  it('keeps the electricity values of meters and plugs, not their settings', () => {
    expect(useful('p1Meter')).toEqual([
      'measure_power',
      'meter_power.consumed',
      'meter_power.returned',
      'measure_power.l1',
      'measure_current.l1',
      'measure_voltage.l1',
      'meter_gas',
      'measure_gas',
    ]);
    expect(useful('zigbeePlug')).toEqual([
      'measure_power',
      'measure_current',
      'measure_voltage',
      'meter_power',
    ]);
    expect(useful('meteredLamp')).toEqual(['measure_power', 'meter_power']);
  });

  it('keeps everything of a home battery but its connection quality', () => {
    expect(useful('homeBattery')).toEqual(
      DEVICES.homeBattery!.capabilityIds.filter(
        id => id !== 'battery_wifi_signal'
      )
    );
    expect(useful('batterySocket')).toEqual([
      'onoff',
      'measure_power',
      'meter_power.consumed.t1',
      'measure_voltage',
    ]);
  });

  it('hides phones, colour lamps, smoke alarms, printers, presence and water', () => {
    for (const name of [
      'phone',
      'colourLamp',
      'smokeAlarm',
      'printer',
      'presence',
      'waterMeter',
      'fuelPrice',
    ]) {
      expect(useful(name), name).toEqual([]);
    }
  });

  it('keeps temperature, weather and heating', () => {
    expect(useful('climateSensor')).toEqual([
      'measure_temperature',
      'measure_humidity',
    ]);
    expect(useful('weatherStation')).toEqual([
      'measure_temperature.outdoor',
      'measure_humidity.outdoor',
    ]);
    expect(useful('thermostat')).toEqual([
      'system_mode',
      'target_temperature',
      'running_state',
      'measure_temperature.local',
    ]);
    expect(useful('electricHeater')).toEqual(
      DEVICES.electricHeater!.capabilityIds
    );
  });

  it('keeps prices and solar forecasts, not a cost mirror of a meter', () => {
    expect(useful('priceSensor')).toEqual([
      'meter_price_h0',
      'meter_price_m15',
      'meter_rank_price_h0_this_day',
    ]);
    expect(useful('solarForecast')).toEqual(
      DEVICES.solarForecast!.capabilityIds
    );
    expect(isCostMirror(DEVICES.costMirror!)).toBe(true);
    expect(useful('costMirror')).toEqual([]);
    expect(useful('roofMirror')).toEqual([
      'measure_watt_forecast.h1',
      'meter_kwh_forecast.tomorrow',
    ]);
  });

  it('calls a sensor battery noise, other unknown values just other', () => {
    const sensor = DEVICES.climateSensor!;
    expect(capabilityRelevance(sensor, 'measure_battery')).toBe('noise');
    expect(capabilityRelevance(sensor, 'measure_voltage_mv')).toBe('noise');
    expect(capabilityRelevance(sensor, 'measure_luminance')).toBe('other');
    expect(capabilityRelevance(DEVICES.phone!, 'alarm_is_home')).toBe('other');
  });
});
