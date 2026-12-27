/**
 * Open-Meteo (open-meteo.com) for the app's own solar forecast (0.3.1).
 * No key; free for non-commercial use; the data is
 * CC BY 4.0, so the Data tab names the source.
 *
 * One request per roof plane asks for the sun on that plane
 * (`global_tilted_irradiance`, W/m²) from several weather models at once
 * (`models=`). The answer names each series `<variable>_<model>` (✅ seen
 * 06-12 with a neutral location, De Bilt). Radiation is the mean of the
 * hour BEFORE its timestamp (Open-Meteo docs), so the value at 11:00 is the
 * sun of 10:00–11:00.
 *
 * Two endpoints:
 *  - forecast: today and the next days, fetched every 30 minutes;
 *  - previous runs: what each model said one day ahead
 *    (`…_previous_day1`), to look back against our own meter without
 *    waiting weeks (✅ 06-12: all five models, at least back to 06-11).
 *
 * The models are the five PV Forecast uses (✅ its log on the owner's Homey):
 * `best_match` is Open-Meteo's own pick for the place (in NL: KNMI HARMONIE,
 * ✅ identical to `knmi_seamless` at De Bilt), plus ICON (DWD), ECMWF,
 * GFS (NOAA) and Météo-France. UK Met Office is left out: its licence is
 * CC BY-SA, and for NL it has only the global model.
 *
 * The location is Homey's, rounded to 2 decimals (± 1 km), as PV Forecast
 * does. It never goes into a log or onto the settings page.
 */
import { TextError } from '../ems/text-lang';

export const SOLAR_MODELS = [
  'best_match',
  'icon_seamless',
  'ecmwf_ifs025',
  'gfs_seamless',
  'meteofrance_seamless',
] as const;
export type SolarModel = (typeof SOLAR_MODELS)[number];

export const GTI = 'global_tilted_irradiance';
export const GTI_DAY1 = 'global_tilted_irradiance_previous_day1';

const FORECAST_HOST = 'https://api.open-meteo.com/v1/forecast';
const PREVIOUS_HOST = 'https://previous-runs-api.open-meteo.com/v1/forecast';

export interface Location {
  lat: number;
  lon: number;
}

export interface PlaneGeometry {
  tilt: number; // degrees, 0 = flat
  compass: number; // degrees, 0 = north, 90 = east, 180 = south
}

/** Two decimals: ± 1.1 km north–south, ± 0.7 km east–west in NL. */
export function roundLocation(loc: Location): Location {
  return {
    lat: Math.round(loc.lat * 100) / 100,
    lon: Math.round(loc.lon * 100) / 100,
  };
}

/**
 * Open-Meteo's azimuth (0 = south, −90 = east, 90 = west, ±180 = north)
 * from a compass bearing (0 = north, 90 = east, 180 = south).
 */
export function openMeteoAzimuth(compass: number): number {
  let a = (((compass - 180) % 360) + 360) % 360;
  if (a > 180) a -= 360;
  return Math.round(a * 10) / 10;
}

function query(
  host: string,
  loc: Location,
  plane: PlaneGeometry,
  variable: string,
  models: readonly SolarModel[],
  extra: string
): string {
  const r = roundLocation(loc);
  return (
    `${host}?latitude=${r.lat.toFixed(2)}&longitude=${r.lon.toFixed(2)}` +
    `&hourly=${variable}` +
    `&tilt=${Math.round(plane.tilt * 10) / 10}` +
    `&azimuth=${openMeteoAzimuth(plane.compass)}` +
    `&models=${models.join(',')}` +
    `${extra}&timezone=GMT&timeformat=unixtime`
  );
}

/** Sun on one plane for today and the coming days. */
export function forecastUrl(
  loc: Location,
  plane: PlaneGeometry,
  days = 3,
  models: readonly SolarModel[] = SOLAR_MODELS
): string {
  return query(
    FORECAST_HOST,
    loc,
    plane,
    GTI,
    models,
    `&forecast_days=${days}`
  );
}

/** What the models said one day ahead, for UTC dates `start`..`end`. */
export function previousRunsUrl(
  loc: Location,
  plane: PlaneGeometry,
  start: string,
  end: string,
  models: readonly SolarModel[] = SOLAR_MODELS
): string {
  return query(
    PREVIOUS_HOST,
    loc,
    plane,
    GTI_DAY1,
    models,
    `&start_date=${start}&end_date=${end}`
  );
}

export interface ModelSeries {
  /** End of each hour (ms): its value is the mean of the hour before. */
  t: number[];
  /** W/m² per hour and model; null where the model has no value. */
  values: Partial<Record<SolarModel, Array<number | null>>>;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * Throws when Open-Meteo gave no answer, or one that says what was wrong
 * (its own words, or "fout"); 0.6.7: in both languages.
 */
export function checkAnswer(json: unknown): asserts json is Obj {
  if (!isObj(json)) {
    throw new TextError('Open-Meteo: geen antwoord', 'Open-Meteo: no answer');
  }
  if (json.error !== true) return;
  const { reason } = json;
  throw typeof reason === 'string'
    ? new Error(`Open-Meteo: ${reason.slice(0, 160)}`)
    : new TextError('Open-Meteo: fout', 'Open-Meteo: error');
}

/** The hourly series of `variable` per model. Throws with a reason. */
export function parseSeries(
  json: unknown,
  variable: string,
  models: readonly SolarModel[] = SOLAR_MODELS
): ModelSeries {
  checkAnswer(json);
  const hourly = json.hourly;
  if (!isObj(hourly) || !Array.isArray(hourly.time)) {
    throw new TextError(
      'Open-Meteo: geen uurreeks',
      'Open-Meteo: no hourly series'
    );
  }
  const t = hourly.time.map(x => Number(x) * 1000);
  if (t.some(x => !Number.isFinite(x))) {
    throw new TextError(
      'Open-Meteo: tijden onleesbaar',
      'Open-Meteo: times not readable'
    );
  }
  const values: ModelSeries['values'] = {};
  for (const m of models) {
    const raw =
      hourly[`${variable}_${m}`] ??
      (models.length === 1 ? hourly[variable] : undefined);
    if (!Array.isArray(raw)) continue;
    values[m] = t.map((_, i) => {
      const v: unknown = raw[i];
      return typeof v === 'number' && Number.isFinite(v)
        ? Math.max(0, v)
        : null;
    });
  }
  if (Object.keys(values).length === 0) {
    throw new TextError(
      `Open-Meteo: geen ${variable} per model`,
      `Open-Meteo: no ${variable} per model`
    );
  }
  return { t, values };
}
