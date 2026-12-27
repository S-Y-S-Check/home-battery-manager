import { messageHead } from '../app-name';
import { BATTERY_METER, batteriesOf, type Roles } from '../roles/roles';
import type { DeviceSnapshot } from '../webapi/devices';
import type { Sight } from '../webapi/device-sight';
import { NO_VALUE_CONFIRM_MS, START_GRACE_MS } from './grid-failover';
import { TELL_AGAIN_MS } from './stale-devices';
import { pick, type TextLang } from './text-lang';
import { listText } from './words';

/**
 * 0.7.1: devices with a task that Homey no longer has for this app: removed,
 * or not one of the devices the user lets the app see (Homey 13.7.1). Homey
 * leaves them out of its list, so `stale-devices.ts`, which looks at that
 * list, never missed them, and the user heard nothing.
 *
 * Here: which ones they are, when to say so (one message for all of them, once
 * for each until it was back), and its words: what is missing, what the app
 * does meanwhile, and where to choose another. That the checks of every minute
 * go on without them is done where they read (`minute-grid.ts`,
 * `socket-check.ts`, `group-guard.ts`).
 *
 * 0.7.2: Homey tells the two apart when it is asked about one device
 * (`webapi/device-sight.ts`): a device the user only does not share gets words
 * of its own. While that is not known the words name both, as in 0.7.1.
 *
 * Told after two runs in a row, and not in the first ten minutes after the app
 * started: the same patience as a switch to the next grid meter, whose own
 * message is left out for such a meter (this one says it).
 *
 * Not here: the switch of another steering (Live says that itself), a price or
 * a forecast of another app (only for when Homey's own is missing), and this
 * app's own battery and panels. Words and moments only: nothing here decides
 * what the battery does. Pure: no Homey, no clock, no I/O.
 */

/** Meta: per device since when it is gone, and when that was told. */
export const GONE_META = 'goneDevices';

export type GoneTask = 'battery' | 'grid' | 'group' | 'solar' | 'warmth';

export interface GoneDevice {
  id: string;
  /** As the app recorded it last; null when it never did. */
  name: string | null;
  tasks: GoneTask[];
  /** 0.7.2: removed, or only not shared; absent: Homey did not say (yet). */
  sight?: Sight;
}

export interface GoneEntry {
  /** Gone since this run (epoch ms); null: it is there again. */
  sinceMs: number | null;
  /** When its message was given (epoch ms). */
  toldMs: number | null;
}
export type GoneKept = Record<string, GoneEntry>;

const TASKS: ReadonlyArray<[string, GoneTask]> = [
  ['grid', 'grid'],
  ['pv_ac', 'solar'],
  ['temp_battery', 'warmth'],
  ['temp_ambient', 'warmth'],
  ['temp_outdoor', 'warmth'],
];

/**
 * The devices with a task that are not in Homey's list. An empty list is no
 * list (Homey did not answer as it should): then nothing is missing.
 */
export function goneDevices(i: {
  roles: Roles | null;
  /** The plugs on the group of the battery; empty when it is not shared. */
  group: readonly string[];
  devices: readonly DeviceSnapshot[];
  nameOf: (id: string) => string | null;
  sightOf?: (id: string) => Sight | null;
}): GoneDevice[] {
  if (i.devices.length === 0) return [];
  const here = new Set(i.devices.map(d => d.id));
  const current = i.roles?.current ?? {};
  const out = new Map<string, GoneDevice>();
  const add = (id: string, task: GoneTask): void => {
    if (here.has(id)) return;
    const sight = i.sightOf?.(id) ?? null;
    const was = out.get(id) ?? {
      id,
      name: i.nameOf(id),
      tasks: [],
      ...(sight === null ? {} : { sight }),
    };
    if (!was.tasks.includes(task)) was.tasks.push(task);
    out.set(id, was);
  };
  for (const b of batteriesOf(i.devices)) {
    for (const r of current[`${BATTERY_METER}${b.id}`] ?? []) {
      add(r.deviceId, 'battery');
    }
  }
  for (const [role, task] of TASKS) {
    for (const r of current[role] ?? []) add(r.deviceId, task);
  }
  for (const id of i.group) add(id, 'group');
  return [...out.values()];
}

/**
 * One plan run further. `tell`: the devices to say now, in one message.
 * `startMs`: the first run since the app started.
 */
export function goneStep(
  kept: GoneKept,
  gone: readonly GoneDevice[],
  nowMs: number,
  startMs: number
): { kept: GoneKept; tell: GoneDevice[] } {
  const out: GoneKept = {};
  const tell: GoneDevice[] = [];
  for (const [id, e] of Object.entries(kept)) {
    // Back: not told again within a day, as a plug that comes and goes.
    if (gone.some(g => g.id === id) || e.toldMs === null) continue;
    const age = nowMs - e.toldMs;
    if (age >= 0 && age < TELL_AGAIN_MS) out[id] = { ...e, sinceMs: null };
  }
  const settled = nowMs - startMs >= START_GRACE_MS;
  for (const g of gone) {
    const was = kept[g.id];
    // A clock that was set back: from now.
    const sinceMs = Math.min(was?.sinceMs ?? nowMs, nowMs);
    let toldMs = was?.toldMs ?? null;
    if (toldMs === null && settled && nowMs - sinceMs >= NO_VALUE_CONFIRM_MS) {
      tell.push(g);
      toldMs = nowMs;
    }
    out[g.id] = { sinceMs, toldMs };
  }
  return { kept: out, tell };
}

/** Only well-formed entries; anything else is nothing kept. */
export function readGone(raw: string | null): GoneKept {
  const out: GoneKept = {};
  let v: unknown;
  try {
    v = JSON.parse(raw || 'null');
  } catch {
    return out;
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return out;
  const num = (x: unknown): number | null =>
    typeof x === 'number' && Number.isFinite(x) ? x : null;
  for (const [id, e] of Object.entries(v as Record<string, unknown>)) {
    if (typeof e !== 'object' || e === null) continue;
    const { sinceMs, toldMs } = e as Record<string, unknown>;
    out[id] = { sinceMs: num(sinceMs), toldMs: num(toldMs) };
  }
  return out;
}

/** What is kept, in a fixed order; '' = nothing. */
export const keptGone = (kept: GoneKept): string => {
  const ids = Object.keys(kept).sort();
  return ids.length === 0
    ? ''
    : JSON.stringify(Object.fromEntries(ids.map(id => [id, kept[id]])));
};

const TASK_NAME: Record<GoneTask, readonly [string, string]> = {
  battery: ['stekker van de accu', 'the battery’s plug'],
  grid: ['netmeter', 'grid meter'],
  group: ['groep van de accu', 'the battery’s circuit'],
  solar: ['zonnepanelen', 'solar panels'],
  warmth: ['temperatuur', 'temperature'],
};

/** Where in Homey the user chooses which devices an app may see (Athom). */
export const SHARE_AT = {
  nl: 'bij de instellingen van deze app, onder Apprechten',
  en: 'in the settings of this app, under Permissions',
} as const;

const lostText = (n: number, list: string, lang: TextLang): string =>
  n === 1
    ? pick(
        lang,
        `De app vindt ${list} niet meer in Homey.`,
        `The app can no longer find ${list} in Homey.`,
        `De app zoekt zich suf, maar vindt ${list} niet meer in Homey.`,
        `The app has looked everywhere, but can no longer find ${list} in Homey.`
      )
    : pick(
        lang,
        `De app vindt ${n} apparaten niet meer in Homey: ${list}.`,
        `The app can no longer find ${n} devices in Homey: ${list}.`,
        `De app zoekt zich suf, maar vindt ${n} apparaten niet meer in Homey: ${list}.`,
        `The app has looked everywhere, but can no longer find ${n} devices in Homey: ${list}.`
      );

const hiddenText = (n: number, list: string, lang: TextLang): string =>
  n === 1
    ? pick(
        lang,
        `De app mag ${list} niet meer zien: je deelt het niet met deze app.`,
        `Homey no longer lets the app see ${list}: you do not share it with this app.`
      )
    : pick(
        lang,
        `De app mag ${n} apparaten niet meer zien, want je deelt ze niet met deze app: ${list}.`,
        `Homey no longer lets the app see ${n} devices, because you do not share them with this app: ${list}.`
      );

/**
 * The one message. `gridNow`: the grid meter that counts now, by name, when
 * one of `gone` was one; null when there is no other.
 */
export function goneText(
  gone: readonly GoneDevice[],
  gridNow: string | null,
  lang: TextLang
): string {
  const nameOf = (g: GoneDevice): string =>
    g.name ?? pick(lang, 'een apparaat', 'a device');
  const what = (g: GoneDevice): string =>
    listText(
      g.tasks.map(t => pick(lang, ...TASK_NAME[t])),
      lang
    );
  const has = (t: GoneTask): GoneDevice[] =>
    gone.filter(g => g.tasks.includes(t));
  const listOf = (some: readonly GoneDevice[]): string =>
    listText(
      some.map(g => `${nameOf(g)} (${what(g)})`),
      lang
    );
  const lost = gone.filter(g => g.sight !== 'hidden');
  const hidden = gone.filter(g => g.sight === 'hidden');
  const missing = [
    lost.length > 0 && lostText(lost.length, listOf(lost), lang),
    hidden.length > 0 && hiddenText(hidden.length, listOf(hidden), lang),
  ].filter(x => x !== false);
  const grouped = listText(has('group').map(nameOf), lang);
  const meanwhile = [
    has('battery').length > 0 &&
      (has('battery').every(g => g.sight === 'hidden')
        ? pick(
            lang,
            'Zolang dat zo is, rekent de app met wat de accu zelf meldt.',
            'As long as that is so, the app uses what the battery itself reports.'
          )
        : pick(
            lang,
            'Tot je iets kiest, rekent de app met wat de accu zelf meldt.',
            'Until you choose, the app uses what the battery itself reports.'
          )),
    has('grid').length > 0 &&
      (gridNow === null
        ? pick(
            lang,
            'Zonder netmeter kan de app te veel stroom uit het net over het hoofd zien.',
            'Without a grid meter the app can overlook too much power from the grid.'
          )
        : pick(
            lang,
            `Als netmeter telt nu ${gridNow}.`,
            `The grid meter in use is now ${gridNow}.`
          )),
    grouped !== '' &&
      pick(
        lang,
        `Wat ${grouped} verbruikt, telt nu niet mee in de groep van de accu.`,
        `What ${grouped} uses is left out of the battery’s circuit now.`
      ),
  ].filter(x => x !== false);
  const places = [
    lost.some(g => g.tasks.some(t => t !== 'group')) &&
      pick(lang, 'Instellen, Meters en zon', 'Set up, Meters and sun'),
    lost.some(g => g.tasks.includes('group')) &&
      pick(lang, 'Instellen, Meterkast', 'Set up, Fuse box'),
  ].filter(x => x !== false);
  const where = listText(places, lang);
  const one = lost.length === 1;
  const todo = [
    lost.length > 0 &&
      (one
        ? pick(
            lang,
            `Weg of vervangen? Kies opnieuw bij ${where}.`,
            `Removed or replaced? Choose another at ${where}.`
          )
        : pick(
            lang,
            `Weg of vervangen? Kies andere bij ${where}.`,
            `Removed or replaced? Choose others at ${where}.`
          )),
    // Homey did not say which of the two it is.
    lost.some(g => g.sight === undefined) &&
      (one
        ? pick(
            lang,
            'Staat het er nog? Geef deze app dan in Homey weer toegang.',
            'Still there? Then give this app access to it again in Homey.'
          )
        : pick(
            lang,
            'Staan ze er nog? Geef deze app dan in Homey weer toegang.',
            'Still there? Then give this app access to them again in Homey.'
          )),
    hidden.length > 0 &&
      (hidden.length === 1
        ? pick(
            lang,
            `Deel het weer in Homey, ${SHARE_AT.nl}.`,
            `Share it again in Homey, ${SHARE_AT.en}.`
          )
        : pick(
            lang,
            `Deel ze weer in Homey, ${SHARE_AT.nl}.`,
            `Share them again in Homey, ${SHARE_AT.en}.`
          )),
  ].filter(x => x !== false);
  return `${messageHead(null, lang)}${[...missing, ...meanwhile, ...todo].join(' ')}${pick(lang, '', '', ' 🔌', ' 🔌')}`;
}
