import { PROTECT_END_PCT, PROTECT_W } from './protect';
import type { LiveCommand, SelfMode } from './steer';
import { messageHead } from '../app-name';
import { orderText } from './live-away';
import { wText } from './group-guard';
import { pick, type TextLang } from './text-lang';

/**
 * 0.6.9: a battery that came back with its own control off
 * (`protocol/control-off.ts`) gets the order its tile shows once more. Here:
 * which order that is, when it is better to wait, and what is said about it.
 * Pure: no Homey, no clock, no I/O.
 */

/** Below this charge (%) an empty battery is left alone, unless to charge. */
export const LEAVE_ALONE_PCT = 15;
/** The battery charges itself with this much (W): a charge order can wait. */
const OWN_CHARGE_W = 1000;

/** The order the tile shows, or null when it shows none. */
export function tileOrder(b: {
  mode(): string | null;
  targetPower(): number | null;
}): LiveCommand | null {
  const mode = b.mode();
  if (mode === 'self' || mode === 'device') {
    return { kind: 'self', mode: mode satisfies SelfMode };
  }
  return mode === 'homey'
    ? { kind: 'power', watts: b.targetPower() ?? 0 }
    : null;
}

/**
 * May this order be sent again now? Right after a power cut the battery can
 * charge itself to about 20 % (online reports; seen on 23-12-2026) and does
 * not listen meanwhile: wait until that is over. A battery below 15 % is not
 * woken up, except to charge.
 */
export function mayOrderAgain(
  cmd: LiveCommand,
  soc: number | null,
  batteryW: number | null
): boolean {
  if (soc === null || !Number.isFinite(soc)) return false;
  const w = batteryW ?? 0;
  if (cmd.kind === 'power' && cmd.watts > 0) {
    const own = Math.min(OWN_CHARGE_W, cmd.watts / 2);
    return !(soc <= PROTECT_END_PCT && w > Math.max(PROTECT_W, own));
  }
  return soc >= LEAVE_ALONE_PCT && !(soc <= PROTECT_END_PCT && w > PROTECT_W);
}

/** The order in the words of the Dutch line and of the two English ones. */
function orderWords(cmd: LiveCommand): { nl: string; en: string; now: string } {
  const stand =
    cmd.kind === 'self'
      ? { mode: 'device', sp: 0 }
      : { mode: 'homey', sp: cmd.watts };
  const w = wText(Math.abs(stand.sp), 'en');
  const en =
    cmd.kind === 'self'
      ? 'keep the meter near zero'
      : Math.abs(cmd.watts) < 10
        ? 'hold the charge'
        : cmd.watts > 0
          ? `charge from the grid at ${w}`
          : `supply ${w}`;
  return {
    nl: orderText('nl', stand) ?? '',
    en,
    now: orderText('en', stand) ?? '',
  };
}

/** The line on the timeline, once the battery confirmed the order. */
export function orderAgainText(
  cmd: LiveCommand,
  hm: string,
  lang: TextLang
): string {
  const o = orderWords(cmd);
  return `${messageHead(hm, lang)}${pick(
    lang,
    `De accu was terug, maar deed niets: zijn eigen regeling stond uit. Dat kan na een stroomstoring. De app gaf de opdracht opnieuw: ${o.nl}.`,
    `The battery was back but did nothing: its own control was off. That can happen after a power cut. The app gave the command again: ${o.en}.`,
    `De accu was wel weer wakker, maar bleef in bed liggen: z’n eigen regeling stond uit. Dat kan na een stroomstoring. De app gaf hem een duwtje en nu gaat hij weer ${o.nl.replace('zijn', 'z’n')}. 🔋`,
    `The battery was awake again but would not get out of bed: its own control was off. That can happen after a power cut. The app gave it a nudge and now it is ${o.now} again. 🔋`
  )}`;
}
