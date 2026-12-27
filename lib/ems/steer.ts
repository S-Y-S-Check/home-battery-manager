import type { ExecState } from './exec';
import { wText } from './group-guard';
import { pick, type TextLang } from './text-lang';

/**
 * Phase C, step 2 (0.4.0): the app steers the battery itself.
 *
 * A main switch with three positions (app setting `emsMode`):
 *  - `off`: the app neither plans nor steers;
 *  - `shadow` (default): it plans and works out on paper what it would
 *    write (0.3.9), and writes nothing;
 *  - `live`: it writes the decisions of the execution (`exec.ts`) to its
 *    own battery device, checks every minute for overload and falls back
 *    to self-consumption when the guard (`guard.ts`) says so.
 *
 * Live is locked while another EMS may steer the same battery (hard rule:
 * one steering at a time): the switch of that other EMS (role
 * `ems_switch` on the Sources tab, on the owner's Homey the device "EMS" of the
 * scripts) must be off, or the user must state that nothing else steers.
 *
 * Self-consumption can be written as the battery's own AI mode (`device`,
 * as the scripts do) or without AI (`self`); setting `emsSelfMode`.
 *
 * Pure: no Homey, no clock, no I/O.
 */

export type EmsMode = 'off' | 'shadow' | 'live';
export type SelfMode = 'device' | 'self';

export const EMS_MODE_KEY = 'emsMode';
export const SELF_MODE_KEY = 'emsSelfMode';
/** The user states that no other EMS steers this battery (no switch role). */
export const NO_OTHER_EMS_KEY = 'emsNoOther';

export function readEmsMode(raw: unknown): EmsMode {
  return raw === 'off' || raw === 'live' ? raw : 'shadow';
}

/**
 * 0.4.4 (owner, 10-12 "de app moet alles sturen"): the
 * default is self-consumption without AI; "Sunpura AI" only when chosen.
 */
export function readSelfMode(raw: unknown): SelfMode {
  return raw === 'device' ? 'device' : 'self';
}

export interface InterlockInput {
  /**
   * The other EMS's switch: true = on, false = off, null = no switch role
   * chosen, undefined = chosen but not readable now.
   */
  otherSwitch: boolean | null | undefined;
  /** The user stated that no other EMS steers (only used without a role). */
  noOtherEms: boolean;
  /** The battery device of the app is there and connected. */
  batteryReady: boolean;
  /**
   * 0.7.2: what the battery does is not known (`TILE_UNKNOWN`). Only for who
   * has to put it back as it was: Live begins with an order of its own.
   */
  unknown?: boolean;
  /**
   * 0.5.6: one more reason, in words: more than one battery in use,
   * a Master with Slaves, or batteries that cannot be told apart
   * (`battery-set-read.ts`, `liveBlockText`). Absent: as before.
   */
  blocked?: string;
}

/**
 * 0.6.0: which reason it is, apart from its words: the words follow the
 * language of Homey, so nothing may compare them any more.
 */
export type LockCode =
  | 'other_on'
  | 'other_unread'
  | 'other_unset'
  | 'no_battery'
  | 'no_mode'
  | 'blocked';

export interface Interlock {
  ok: boolean;
  /** Why live is refused, in words for the page and the timeline. */
  reasons: string[];
  /**
   * 0.6.0: per reason which one it is, in the same order. Absent in a
   * status of before 0.6.0 and in a lock that was not made by `interlock`.
   */
  codes?: LockCode[];
}

/** The reason of `no_battery`; the same in both tones. */
export const NOT_CONNECTED: Readonly<Record<TextLang, string>> = {
  nl: 'de accu is niet verbonden',
  en: 'the battery is not connected',
};

/**
 * May the app steer now? 0.6.0: `lang` only chooses the words of the
 * reasons (Dutch without it); the decision is the same in every language.
 */
export function interlock(
  input: InterlockInput,
  lang: TextLang = 'nl'
): Interlock {
  const reasons: string[] = [];
  const codes: LockCode[] = [];
  if (input.otherSwitch === true) {
    codes.push('other_on');
    reasons.push(
      pick(
        lang,
        'de andere sturing staat aan (Instellen, Meters en zon), en twee sturingen tegelijk kan niet',
        'the other control system is on (Set up, Meters and sun), and two at the same time is not possible',
        'de andere sturing staat aan (Instellen, Meters en zon), en twee kapiteins op één schip gaat niet',
        'the other control system is on (Set up, Meters and sun), and a ship cannot have two captains'
      )
    );
  } else if (input.otherSwitch === undefined) {
    codes.push('other_unread');
    reasons.push(
      pick(
        lang,
        'de app kan de schakelaar van de andere sturing niet lezen (Instellen, Meters en zon)',
        'the app cannot read the switch of the other control system (Set up, Meters and sun)',
        'de schakelaar van de andere sturing laat zich niet lezen (Instellen, Meters en zon)',
        'the switch of the other control system will not let itself be read (Set up, Meters and sun)'
      )
    );
  } else if (input.otherSwitch === null && !input.noOtherEms) {
    codes.push('other_unset');
    reasons.push(
      pick(
        lang,
        'de app weet niet of er een andere sturing is. Kies bij Instellen, Meters en zon de schakelaar daarvan, of bevestig dat er geen andere sturing is',
        'the app does not know whether there is another control system. Choose its switch under Set up, Meters and sun, or confirm that there is none',
        'de app wil zeker weten dat hij alleen aan het stuur zit. Kies bij Instellen, Meters en zon de schakelaar van de andere sturing, of bevestig dat er geen is',
        'the app wants to be sure it is alone at the wheel. Choose the switch of the other control system under Set up, Meters and sun, or confirm that there is none'
      )
    );
  }
  if (!input.batteryReady) {
    codes.push('no_battery');
    reasons.push(NOT_CONNECTED[lang]);
  }
  if (input.unknown === true) {
    codes.push('no_mode');
    reasons.push(
      pick(
        lang,
        'de app weet nog niet wat je accu doet; kies dat één keer op zijn tegel in Homey',
        'the app does not know yet what your battery is doing; choose that once on its tile in Homey'
      )
    );
  }
  if (input.blocked) {
    codes.push('blocked');
    reasons.push(input.blocked);
  }
  return { ok: reasons.length === 0, reasons, codes };
}

/**
 * 0.7.2: what `mode()` of a battery says that is there, while its tile in Homey
 * is still empty: it was just added, and nobody gave it an order since. The
 * battery may do anything: help the house, follow Sunpura AI, or hold an order
 * of long ago. The app asks for it once at the start, by register number: an
 * S2400 does not answer that, and what another one answers does not come on its
 * tile either. So it is none of the modes a tile can have: whatever the plan
 * wants, the first order of Live goes out, and nobody takes it for a battery
 * that was on Sunpura AI.
 */
export const TILE_UNKNOWN = 'unknown';

/** A command for the battery device (the same as its own listener's). */
export type LiveCommand =
  { kind: 'self'; mode: SelfMode } | { kind: 'power'; watts: number };

/** The command that makes the battery do what the execution decided. */
export function commandFor(
  state: Pick<ExecState, 'mode' | 'sp'>,
  selfMode: SelfMode
): LiveCommand {
  if (state.mode === 'homey') {
    return { kind: 'power', watts: Number(state.sp) || 0 };
  }
  return { kind: 'self', mode: selfMode };
}

/**
 * The battery's mode as the execution must see it: the chosen way of
 * self-consumption counts as `device` (the execution's word for
 * self-consumption); the other one is a different mode, which the
 * execution then corrects.
 */
export function execModeOf(
  realMode: string | null,
  selfMode: SelfMode
): string | null {
  if (realMode === null) return null;
  if (realMode === selfMode) return 'device';
  if (realMode === 'device') return 'device-ai';
  return realMode;
}

/**
 * 0.4.27: the battery's tile (mode and setpoint) as one text: "homey/1150".
 * The tile follows only after the battery confirmed, so it says where the
 * battery stands as far as the app knows. When the app still has to give
 * the battery back (Live: `LiveDeps.due`; a ceiling of the group guard:
 * `GroupRestore.tile`) it keeps the tile as it left it. Another tile since
 * then = someone else took over (the user, a flow, another app): the app
 * owes nothing any more and leaves the battery alone.
 */
export function tileOf(b: {
  mode(): string | null;
  targetPower(): number | null;
}): string {
  return `${b.mode()}/${b.targetPower()}`;
}

/** Self-consumption, hold, charge or other, as the scripts' messages say. */
export function standOf(mode: string, sp: number): 'D' | 'H' | 'L' | 'N' | 'U' {
  if (mode !== 'homey') return mode === 'device' ? 'D' : 'U';
  if (!Number.isFinite(sp)) return 'U';
  if (Math.abs(sp) < 10) return 'H';
  return sp > 0 ? 'L' : 'N';
}

/** What to switch to, in words. 0.6.0: `lang`; Dutch without it. */
export function standText(
  mode: string,
  sp: number,
  lang: TextLang = 'nl'
): string {
  const s = standOf(mode, sp);
  const w = wText(Math.abs(sp), lang);
  if (s === 'D') return pick(lang, 'zelfconsumptie (NOM)', 'self-consumption');
  if (s === 'H') return pick(lang, 'bewaren', 'holding the charge');
  if (s === 'L') {
    return pick(
      lang,
      `laden uit het net (${w})`,
      `charging from the grid (${w})`
    );
  }
  if (s === 'N') return pick(lang, `leveren (${w})`, `supplying (${w})`);
  return pick(lang, 'onbekende stand', 'unknown state');
}
