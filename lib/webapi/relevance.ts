/**
 * Which values the "Record" tab shows by default (0.2.11): only what
 * this app can use. The rest stays reachable behind "show everything", and
 * a value that is already ticked is always shown (the page sees to that).
 *
 * Decided on capability ids and device class only, never on names, so it
 * works the same for every user. Measured against the 80-odd devices on
 * the owner's Homey (05-12-2026); for other apps the patterns are ◐.
 *
 *   useful — energy, battery, solar and price forecasts, temperature and
 *            weather, heating and gas;
 *   other  — readable, but most likely nothing for this app (media,
 *            printers, presence, water, fuel prices, …);
 *   noise  — connection quality, device settings, light colour and the
 *            battery of a sensor itself.
 */

export type Relevance = 'useful' | 'other' | 'noise';

/** Classes whose every value is about energy (✅ battery, solarpanel,
 * heater, thermostat on the owner's Homey; ◐ the others, from Athom's list). */
const ENERGY_CLASSES = new Set([
  'battery',
  'solarpanel',
  'heater',
  'thermostat',
  'heatpump',
  'evcharger',
  'airconditioning',
  'boiler',
  'waterheater',
]);

const NOISE_EXACT = new Set([
  'measure_linkquality',
  'rssi',
  'last_seen',
  'wifi_quality',
  'connection_error',
  'alarm_connectivity',
  'power_outage_memory',
  'power_on_behavior',
  'indicator_mode',
  'identify',
  'dim',
  'sensitivity',
  'alarm_tamper',
  'measure_voltage_mv',
  'measure_percent_battery',
]);

const NOISE_PREFIX = /^(locked|light_|alarm_battery|onoff\.indicator)/;
const NOISE_ANY = /linkquality|wifi_signal/;

/** Electricity: power, energy, current and mains voltage. */
const ENERGY =
  /^(measure_power|meter_power|measure_current|measure_voltage)([._]|$)/;
/** Heating and gas. */
const HEAT = /^(meter_gas|measure_gas|target_temperature)([._]|$)/;
/** Temperature and weather. */
const CLIMATE =
  /^(measure_temperature|measure_humidity|measure_wind_strength|measure_wind_angle|measure_gust_strength|measure_rain|measure_pressure|measure_ultraviolet)([._]|$)/;
/** Energy prices (not fuel prices). */
const PRICE = /price/i;
const FUEL = /fuel/i;
/** Solar forecasts (PV Forecast, PBTH and similar). */
const FORECAST = /forecast|(^|_)pvf_/i;
/** A cost overview reports money; its meters copy another device's. */
const MONEY = /^meter_money/;

export interface RelevanceDevice {
  className: string | null;
  capabilityIds: string[];
}

/** Whether the device mirrors another meter to show costs (PBTH-like). */
export function isCostMirror(device: RelevanceDevice): boolean {
  return device.capabilityIds.some(id => MONEY.test(id));
}

export function capabilityRelevance(
  device: RelevanceDevice,
  id: string
): Relevance {
  const isBatteryClass = device.className === 'battery';
  if (
    NOISE_EXACT.has(id) ||
    NOISE_PREFIX.test(id) ||
    NOISE_ANY.test(id) ||
    // The battery of a sensor or phone; a home battery's charge is useful.
    (id === 'measure_battery' && !isBatteryClass)
  ) {
    return 'noise';
  }
  if (PRICE.test(id) && !FUEL.test(id)) return 'useful';
  if (FORECAST.test(id)) return 'useful';
  if (isCostMirror(device)) return 'other';
  if (ENERGY.test(id) || HEAT.test(id) || CLIMATE.test(id)) return 'useful';
  if (device.className !== null && ENERGY_CLASSES.has(device.className)) {
    return 'useful';
  }
  return 'other';
}
