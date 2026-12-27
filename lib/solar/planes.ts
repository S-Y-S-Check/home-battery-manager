import { pick, type TextLang } from '../ems/text-lang';
import type { RoleRef } from '../roles/roles';

/**
 * Roof planes for the own solar forecast (0.3.1): what the user fills in on
 * the Sources tab. Per plane: a name, peak power (kWp), tilt and compass
 * direction, whether it feeds the house (AC, an inverter) or the battery
 * (DC, the battery's own solar input), and the meter that measures it, from
 * which the app learns.
 *
 * Example (the owner): Dak 2.22 kWp, 45°, 93° (east), AC, measured
 * by "PV Installatie"; shed 1.33 kWp, 18°, 182° (south), DC, measured by
 * "S2400 PV".
 */

export const SOLAR_PLANES_KEY = 'solarPlanes';
export const MAX_PLANES = 4;

export interface SolarPlane {
  name: string;
  kwp: number;
  tilt: number;
  compass: number;
  kind: 'ac' | 'dc';
  measured: RoleRef | null;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

function numIn(x: unknown, lo: number, hi: number): number | null {
  const v = typeof x === 'string' && x.trim() !== '' ? Number(x) : x;
  return typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi
    ? v
    : null;
}

function refOf(x: unknown): RoleRef | null {
  if (!isObj(x)) return null;
  const { deviceId, capability } = x;
  return typeof deviceId === 'string' &&
    deviceId !== '' &&
    typeof capability === 'string' &&
    capability !== ''
    ? { deviceId, capability }
    : null;
}

/**
 * The planes from the setting (array or JSON text); notes say what was
 * skipped (0.6.7: in the language of Homey; a plane without a name too).
 */
export function parsePlanes(
  raw: unknown,
  lang: TextLang = 'nl'
): {
  planes: SolarPlane[];
  notes: string[];
} {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return {
        planes: [],
        notes: [
          pick(
            lang,
            'dakvlakken: instelling onleesbaar',
            'roof planes: setting not readable'
          ),
        ],
      };
    }
  }
  if (!Array.isArray(list)) return { planes: [], notes: [] };
  const planes: SolarPlane[] = [];
  const notes: string[] = [];
  list.forEach((item, i) => {
    if (!isObj(item)) return;
    const name =
      typeof item.name === 'string' && item.name.trim() !== ''
        ? item.name.trim().slice(0, 40)
        : pick(lang, `Dakvlak ${i + 1}`, `Roof plane ${i + 1}`);
    const kwp = numIn(item.kwp, 0.05, 100);
    const tilt = numIn(item.tilt, 0, 90);
    const compass = numIn(item.compass, 0, 360);
    const missing = [
      kwp === null ? 'kWp' : '',
      tilt === null ? pick(lang, 'helling', 'tilt') : '',
      compass === null ? pick(lang, 'richting', 'direction') : '',
    ].filter(Boolean);
    if (missing.length > 0) {
      notes.push(
        pick(
          lang,
          `${name}: ${missing.join(', ')} ontbreekt of klopt niet`,
          `${name}: ${missing.join(', ')} missing or not right`
        )
      );
      return;
    }
    if (planes.length >= MAX_PLANES) {
      notes.push(
        pick(
          lang,
          `${name}: meer dan ${MAX_PLANES} dakvlakken`,
          `${name}: more than ${MAX_PLANES} roof planes`
        )
      );
      return;
    }
    planes.push({
      name,
      kwp: kwp!,
      tilt: tilt!,
      compass: compass! % 360,
      kind: item.kind === 'dc' ? 'dc' : 'ac',
      measured: refOf(item.measured),
    });
  });
  return { planes, notes };
}

/** What makes a look back (backtest) out of date when it changes. */
export function planesKey(planes: readonly SolarPlane[]): string {
  return JSON.stringify(
    planes.map(p => [
      p.kwp,
      p.tilt,
      p.compass,
      p.kind,
      p.measured ? `${p.measured.deviceId}/${p.measured.capability}` : null,
    ])
  );
}
