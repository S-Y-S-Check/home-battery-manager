import type { Location } from './open-meteo';

/**
 * The location for sun and weather (0.3.2, wish of the owner, 06-12; PV Forecast's
 * tab "Adres en dak"): Homey's own by default, or coordinates the user
 * fills in, also as a pasted Google Maps link. Stored as a plain setting;
 * the settings page shows it rounded to ± 1 km, nothing else does.
 */

export const SOLAR_LOCATION_KEY = 'solarLocation';

function valid(lat: number, lon: number): Location | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  if (lat === 0 && lon === 0) return null;
  return { lat, lon };
}

const NUM = '(-?\\d{1,3}(?:\\.\\d+)?)';

/**
 * Coordinates from what the user pasted: "52.123, 5.188", "52.123 5.188",
 * "52,123 5,188" (decimal commas), or a Google Maps link (`!3d…!4d…` is the
 * place itself, `@lat,lon` the middle of the map, `q=`/`ll=`/`query=`).
 * Null when it is not a place.
 */
export function parseLocationInput(text: string): Location | null {
  const s = text.trim();
  if (s === '') return null;
  const pin = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(s);
  if (pin) return valid(Number(pin[1]), Number(pin[2]));
  const param = new RegExp(
    `[?&](?:q|ll|query|center|destination)=${NUM}(?:,|%2C)\\s*${NUM}`,
    'i'
  ).exec(s);
  if (param) return valid(Number(param[1]), Number(param[2]));
  const at = new RegExp(`@${NUM},${NUM}`).exec(s);
  if (at) return valid(Number(at[1]), Number(at[2]));
  const place = new RegExp(`/place/${NUM},\\s*${NUM}`).exec(s);
  if (place) return valid(Number(place[1]), Number(place[2]));
  const comma = /^(-?\d{1,3}),(\d+)\s*[;\s]\s*(-?\d{1,3}),(\d+)$/.exec(s);
  if (comma) {
    return valid(
      Number(`${comma[1]}.${comma[2]}`),
      Number(`${comma[3]}.${comma[4]}`)
    );
  }
  const plain = new RegExp(`^${NUM}\\s*[,;\\s]\\s*${NUM}$`).exec(s);
  if (plain) return valid(Number(plain[1]), Number(plain[2]));
  return null;
}

/** The user's own location from the setting, or null (then Homey's). */
export function readOwnLocation(raw: unknown): Location | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { lat, lon } = raw as { lat?: unknown; lon?: unknown };
  return typeof lat === 'number' && typeof lon === 'number'
    ? valid(lat, lon)
    : null;
}
