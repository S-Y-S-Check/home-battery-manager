import { messageHead } from '../app-name';
import { wText } from './group-guard';
import { standOf } from './steer';
import { pick, type TextLang } from './text-lang';

/**
 * 0.5.9: the battery went away while Live was steering. Live waits (it
 * writes nothing and decides nothing), but the battery keeps its last order:
 * a charge slot has no end time. This module only keeps since when, and says
 * when a message is due: once per outage after 15 minutes in a row, and once
 * when the battery is back after such a message.
 *
 * 0.6.8: once it is back Live goes on, also in a charge or a hold. Before,
 * the guard took the waiting for steering that had stopped, and Live fell
 * back after some 15 minutes away. Time in which the app looked and the
 * battery was away no longer counts (`steeredAt`); time in which the app
 * itself did not look still does. What the battery really does then decides:
 * one that lost its order (a power cycle) is caught by the guard as always.
 *
 * Pure: no Homey, no state, no clock. It decides nothing about the battery.
 */

/** So long away in a row before the one message (ms). */
export const AWAY_TELL_MS = 15 * 60_000;
/**
 * 0.6.8: away for longer than this while it was told to charge or to hold:
 * Live falls back as before. After a day somebody has probably worked on the
 * battery or steered it another way, and the plan it was in is over.
 */
export const AWAY_MAX_MS = 24 * 60 * 60_000;
/** 0.6.8: so long after its return it counts as just back (`protect.ts`). */
export const JUST_BACK_MS = 30 * 60_000;

export interface AwayState {
  /** The first plan run that found the battery away (ms). */
  since: number;
  /** 0.6.8: the last plan run that found it away (ms). */
  last: number;
  /** 0.6.8: it is back, but its data were still old; waited once. */
  old?: true;
  /** The message of this outage was said. */
  told: boolean;
}

/**
 * One plan run that found the battery away while Live steers. `tell`: the
 * message is due now (at most once per outage).
 */
export function awayStep(
  prev: AwayState | null,
  nowMs: number
): { state: AwayState; tell: boolean } {
  // A clock set back: never a moment later than this run.
  const since = prev === null ? nowMs : Math.min(prev.since, nowMs);
  const told = prev?.told === true;
  const tell = !told && nowMs - since >= AWAY_TELL_MS;
  return { state: { since, last: nowMs, told: told || tell }, tell };
}

/**
 * 0.6.8: the battery is back at `nowMs`, and Live last steered at
 * `steeredMs`. The moment to count as the last steering: as long ago as the
 * longest time in which the app did not look, before or after it saw the
 * battery away. `homey`: the battery is under Homey control.
 */
export function steeredAt(
  prev: AwayState | null,
  steeredMs: number,
  nowMs: number,
  homey: boolean
): number {
  if (prev === null || !Number.isFinite(steeredMs)) return steeredMs;
  if (homey && nowMs - prev.since > AWAY_MAX_MS) return steeredMs;
  return nowMs - Math.max(0, prev.since - steeredMs, nowMs - prev.last);
}

/** The battery is back: is the message "back" due (only after the first)? */
export function awayBack(prev: AwayState | null): boolean {
  return prev?.told === true;
}

/** The last order in words ("laden uit het net met 2 400 W"); null: unknown. */
export function orderText(
  lang: TextLang,
  last: { mode: string; sp: number } | null
): string | null {
  if (last === null) return null;
  const s = standOf(last.mode, last.sp);
  if (s === 'D') {
    return pick(
      lang,
      'zelf het huis helpen (NOM)',
      'keeping the meter near zero'
    );
  }
  if (s === 'H') return pick(lang, 'zijn lading bewaren', 'holding its charge');
  const w = wText(Math.abs(last.sp), lang);
  if (s === 'L') {
    return pick(
      lang,
      `laden uit het net met ${w}`,
      `charging from the grid at ${w}`
    );
  }
  return s === 'N' ? pick(lang, `${w} leveren`, `supplying ${w}`) : null;
}

/** The one message of an outage (kind Problemen). */
export function awayText(
  lang: TextLang,
  hm: string,
  last: { mode: string; sp: number } | null
): string {
  const order = orderText(lang, last);
  return `${messageHead(hm, lang)}${pick(
    lang,
    `De accu is al 15 minuten onbereikbaar en volgt nog zijn laatste opdracht${order === null ? '; welke dat is, weet de app nu niet' : `: ${order}`}. Kijk of hij stroom en wifi heeft, en kijk in de app van de fabrikant wat hij doet.`,
    `The battery has been unreachable for 15 minutes and is keeping to its last command${order === null ? '; the app does not know which one that is now' : `: ${order}`}. Check that it has power and Wi-Fi, and check the manufacturer’s app to see what it is doing.`,
    `De accu is al 15 minuten van de radar. Hij houdt zich aan de laatste opdracht${order === null ? ', maar welke dat is, weet de app nu niet' : `: ${order}`}. Kijk even of hij stroom en wifi heeft, en in de app van de fabrikant wat hij uitspookt. 📡`,
    `The battery dropped off the radar 15 minutes ago. It is sticking to its last command${order === null ? ', but the app does not know which one that is now' : `: ${order}`}. Check that it has power and Wi-Fi, and have a look in the manufacturer’s app to see what it is up to. 📡`
  )}`;
}

/** The message when the battery is back after `awayText`. */
export function backText(lang: TextLang, hm: string): string {
  return `${messageHead(hm, lang)}${pick(
    lang,
    'De accu is weer bereikbaar en de app stuurt weer.',
    'The battery can be reached again and the app is steering again.',
    'Daar is ’ie weer! De accu is terug van weggeweest en de app stuurt weer. 📡',
    'Look who’s back! The battery can be reached again and the app is steering again. 📡'
  )}`;
}
