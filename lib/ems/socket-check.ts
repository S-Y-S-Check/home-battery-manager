import { messageHead } from '../app-name';
import { OWN_MIN_W, socketMarginW } from './device-replace';
import { CHARGING_W } from './group-guard';
import { pick, type TextLang } from './text-lang';
import { wattText } from './words';

/**
 * 0.6.4: the plug of the battery was replaced ("Vervangen door…").
 *
 * The group guard adds that plug to the other ones. A new plug that shows too
 * little (put on another appliance, a wrong choice) would make the group look
 * free while the battery charges on it: the dangerous side. So until the new
 * plug has proved itself the guard gets the higher of the plug and what the
 * battery itself says. Proved: both show 150 W or more, the same way, and
 * agree, for three minutes. A plug that shows too much only makes the group
 * charge the battery slower.
 *
 * For the main connection it is the other way round: the check of every minute
 * expects "grid − plug + what the battery will take", so there a plug that
 * shows too much hides an overload. It gets the lower of the two
 * (`overloadSocketW`), only while the battery charges. The plan run and the
 * guard of the steering get the plug itself; the guard lets go of a battery
 * whose plug differs for 8 minutes.
 *
 * Without a replacement there is no check, and all of them get the plug's
 * reading as they always did. Pure: no Homey, no clock.
 */

/**
 * Meta: the checks that still run, by plug: {"<device>/<value>": {battery}}
 * ('' = none). More than one battery can have a new plug.
 */
export const SOCKET_CHECK_META = 'socketCheck';
/** Both agree this long: the plug is believed. */
export const AGREE_MS = 3 * 60_000;
/** They differ this long: said once. */
export const DIFFER_MS = 5 * 60_000;

export interface SocketCheck {
  /** The new plug: "<device>/<value>". */
  key: string;
  /** The battery it belongs to. */
  battery: string;
  /** The message was given. */
  told?: true;
  /** In memory only: since when they agree, or differ (epoch ms). */
  agreeMs?: number;
  differMs?: number;
}

export type SocketChecks = Record<string, SocketCheck>;

export function readSocketChecks(raw: string | null): SocketChecks {
  const out: SocketChecks = {};
  try {
    const all: unknown = JSON.parse(raw || 'null');
    if (typeof all !== 'object' || all === null) return out;
    for (const [key, v] of Object.entries(
      all as Record<string, Partial<SocketCheck> | null>
    )) {
      if (typeof v?.battery !== 'string') continue;
      out[key] = {
        key,
        battery: v.battery,
        ...(v.told === true ? { told: true as const } : {}),
      };
    }
  } catch {
    // none kept, or damaged
  }
  return out;
}

/** What is kept: not the times, those start again after a restart. */
export const keptSocketChecks = (checks: SocketChecks): string =>
  Object.keys(checks).length === 0
    ? ''
    : JSON.stringify(
        Object.fromEntries(
          Object.values(checks).map(c => [
            c.key,
            { battery: c.battery, ...(c.told ? { told: true } : {}) },
          ])
        )
      );

/**
 * What the check of the main connection gets while a new plug has not proved
 * itself (W): the lower of the plug and what the battery itself takes there.
 */
export const overloadSocketW = (
  plugW: number | null,
  ownLowW: number | null
): number | null =>
  plugW === null || ownLowW === null ? plugW : Math.min(plugW, ownLowW);

/**
 * 0.7.1: what the battery takes at its plug (W) while the app has no reading
 * of that plug at all: Homey no longer has it for the app, or it has no value.
 * 0.7.8: or Homey cannot reach it, and only has its last value.
 * What the battery itself says (`batteryOwnW`), while it is asked to charge the
 * least it can be: an overload must not hide behind it. When it says nothing,
 * or what its own panels give is not known (that is in its reading then), at
 * most what it was asked: so the grid meter alone decides.
 */
export function missingSocketW(
  own: { w: number | null; low: number | null; sure: boolean } | null,
  askW: number | null,
  ownUseW: number
): number | null {
  if (askW === null || askW <= 0) return own?.w ?? null;
  const asked = askW + ownUseW;
  const low = own?.low ?? asked;
  return own?.sure === true ? low : Math.min(low, asked);
}

export interface SocketStep {
  /** What the group guard counts for the battery (W); null = no reading. */
  w: number | null;
  /** The check from here on; null = the plug is believed. */
  check: SocketCheck | null;
  /** They differ for minutes: say so (once). */
  tell: boolean;
}

/**
 * One minute further. `ownW`: what the battery itself says it takes at its
 * plug (`batteryOwnW`); `sure` false: only good enough to be on the safe side,
 * not to judge the plug by.
 */
export function socketCheckStep(
  check: SocketCheck,
  i: {
    nowMs: number;
    plugW: number | null;
    ownW: number | null;
    sure: boolean;
  }
): SocketStep {
  const { plugW, ownW, nowMs } = i;
  // Without a reading of the plug the guard sees an outage, as before; not
  // while the battery says that it charges.
  const w =
    ownW === null
      ? plugW
      : plugW === null
        ? ownW > CHARGING_W
          ? ownW
          : null
        : Math.max(plugW, ownW);
  const still: SocketCheck = { ...check };
  delete still.agreeMs;
  delete still.differMs;
  if (ownW === null || !i.sure || Math.abs(ownW) < OWN_MIN_W) {
    return { w, check: still, tell: false };
  }
  const agrees =
    plugW !== null &&
    Math.abs(plugW) >= OWN_MIN_W &&
    plugW > 0 === ownW > 0 &&
    Math.abs(plugW - ownW) <= socketMarginW(ownW);
  if (agrees) {
    const agreeMs = Math.min(check.agreeMs ?? nowMs, nowMs);
    return nowMs - agreeMs >= AGREE_MS
      ? { w, check: null, tell: false }
      : { w, check: { ...still, agreeMs }, tell: false };
  }
  const differMs = Math.min(check.differMs ?? nowMs, nowMs);
  const tell = check.told !== true && nowMs - differMs >= DIFFER_MS;
  return {
    w,
    check: { ...still, differMs, ...(tell ? { told: true as const } : {}) },
    tell,
  };
}

export function socketDiffersText(
  hm: string,
  p: { name: string; plugW: number | null; ownW: number },
  lang: TextLang = 'nl'
): string {
  const own = wattText(p.ownW, lang);
  const plug = p.plugW === null ? null : wattText(p.plugW, lang);
  return `${messageHead(hm, lang)}${pick(
    lang,
    `De nieuwe stekker van de accu (${p.name}) ${plug === null ? 'geeft geen meting' : `meet ${plug}`}, maar de accu zelf geeft ${own} aan. Zit de accu echt op deze stekker? Tot het klopt, rekent de app voor de zekerheid met de hoogste waarde.`,
    `The battery’s new plug (${p.name}) ${plug === null ? 'gives no reading' : `measures ${plug}`}, but the battery itself says ${own}. Is the battery really on this plug? Until it adds up, the app uses the higher value to be safe.`,
    `De accu en zijn nieuwe stekker zijn het niet eens: de stekker (${p.name}) zegt ${plug ?? 'niets'}, de accu zelf zegt ${own}. Zit de accu echt op deze stekker? Tot het klopt, rekent de app voor de zekerheid met de hoogste waarde. 🔌`,
    `The battery and its new plug do not agree: the plug (${p.name}) says ${plug ?? 'nothing'}, the battery itself says ${own}. Is the battery really on this plug? Until it adds up, the app uses the higher value to be safe. 🔌`
  )}`;
}
