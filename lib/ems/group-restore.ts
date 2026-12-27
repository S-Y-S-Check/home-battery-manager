import { messageHead } from '../app-name';
import type { LiveCommand, SelfMode } from './steer';
import { pick, toned, type TextLang } from './text-lang';
import { usualWords, type Tell } from './wording';

/**
 * 0.4.27: giving the battery back after the group guard lowered its
 * charging in shadow (the option "ook ingrijpen"). For that the app puts the
 * battery on Homey control at a low power; what it did before was kept in
 * memory only. A restart in between (the owner: the backup of the NUC restarts
 * everything on Friday and Saturday at 11:00) left it on that low power. Now
 * it is kept in the meta table until the battery is back.
 *
 * While this is kept, the battery is in one of these states:
 *  - ceiling on: the tile is "homey/<w>", as the app left it;
 *  - ceiling not confirmed: the tile is still what it was, the app writes it
 *    again every minute while the group is over its limit;
 *  - giving back not confirmed: the app tries again.
 * In each the tile is as the app left it (`tile`). Another tile: someone
 * else took over, or Live did, and there is nothing to give back.
 *
 * Pure: no Homey, no clock, no I/O.
 */

/** Meta key; an empty text = nothing to give back. */
export const GROUP_RESTORE_META = 'groupRestore';

/** Without a plan run (no meters known) the battery goes back after this. */
export const GROUP_RESUME_WAIT_MS = 10 * 60_000;

export interface GroupRestore {
  /** What the battery did before: its mode and setpoint (W). */
  mode: string | null;
  tp: number | null;
  /** What its socket drew when the ceiling was set (W). */
  wasW: number | null;
  /** The battery's tile as the app left it (`tileOf`). */
  tile: string;
  /** The ceiling the app set (W), since when, and when it last changed. */
  w: number;
  sinceMs: number;
  changedMs: number;
}

export function readGroupRestore(raw: string | null): GroupRestore | null {
  if (raw === null || raw === '') return null;
  try {
    const r = JSON.parse(raw) as Record<string, unknown> | null;
    if (typeof r !== 'object' || r === null) return null;
    const num = (x: unknown): number | null =>
      typeof x === 'number' && Number.isFinite(x) ? x : null;
    const w = num(r.w);
    const sinceMs = num(r.sinceMs);
    if (w === null || sinceMs === null) return null;
    return {
      mode: typeof r.mode === 'string' ? r.mode : null,
      tp: num(r.tp),
      wasW: num(r.wasW),
      tile: typeof r.tile === 'string' ? r.tile : `homey/${w}`,
      w,
      sinceMs,
      changedMs: num(r.changedMs) ?? sinceMs,
    };
  } catch {
    return null;
  }
}

/** The command that puts the battery back to what it did. */
export function giveBackCommand(
  back: GroupRestore,
  selfMode: SelfMode
): LiveCommand {
  if (back.mode === 'homey') return { kind: 'power', watts: back.tp ?? 0 };
  return {
    kind: 'self',
    mode: back.mode === 'device' || back.mode === 'self' ? back.mode : selfMode,
  };
}

/**
 * `room`: the group is well under its limit again; `stopped`: the app no
 * longer guards or may no longer act (an option was switched off, a restart
 * without a plan); `idle`: the battery does not charge any more (full, or
 * changed in its own app). 0.6.0: `lang` chooses the words; Dutch without it.
 */
export function giveBackText(
  hm: string,
  back: GroupRestore,
  why: 'room' | 'stopped' | 'idle',
  ok: boolean,
  lang: TextLang = 'nl',
  tell: Tell = usualWords
): string {
  const head = messageHead(hm, lang);
  if (!ok) {
    const to = modeName(back.mode, lang);
    const room = why === 'room';
    return pick(
      lang,
      `${head}De accu terugzetten op ${to} lukte niet.${room ? ' De groep zit wel weer ruim onder de grens.' : ''} De app probeert het opnieuw; kijk ook in de app van de fabrikant.`,
      `${head}Setting the battery back to ${to} failed.${room ? ' But the circuit is well under its limit again.' : ''} The app tries again; also check the manufacturer’s app.`,
      `${head}De accu ligt dwars: terugzetten op ${to} lukte niet.${room ? ' De groep zit gelukkig wel weer ruim onder de grens.' : ''} De app probeert het opnieuw; kijk ook even in de app van de fabrikant. ⚠️`,
      `${head}The battery is digging its heels in: setting it back to ${to} failed.${room ? ' Luckily the circuit is well under its limit.' : ''} The app tries again; have a look in the manufacturer’s app too. ⚠️`
    );
  }
  const usual =
    why === 'room'
      ? pick(
          lang,
          'De groep van de accu zit weer ruim onder de grens.',
          'The battery’s circuit is well under its limit again.',
          'De groep van de accu heeft weer lucht: hij zit weer ruim onder de grens.',
          'The battery’s circuit can breathe again: well under its limit.'
        )
      : why === 'idle'
        ? pick(
            lang,
            'De accu laadt niet meer, dus de grens op het laden is eraf.',
            'The battery is no longer charging, so the limit on charging is off.',
            'De accu laadt niet meer, dus de rem kan eraf.',
            'The battery is no longer charging, so the brake can come off.'
          )
        : pick(
            lang,
            'De app begrenst het laden van de accu niet meer.',
            'The app no longer limits the charging of the battery.',
            'De app laat de teugels vieren en begrenst het laden van de accu niet meer.',
            'The app is loosening the reins and no longer limits the charging of the battery.'
          );
  const first = tell(`group.release_${why}`, lang, usual);
  return `${head}${first} ${backOn(back.mode, why, lang, tell)}${toned('', ' ✅')}`;
}

/** What the battery does again, as a sentence. */
function backOn(
  mode: string | null,
  why: 'room' | 'stopped' | 'idle',
  lang: TextLang,
  tell: Tell
): string {
  if (mode === 'self') {
    const [nlFun, enFun] = {
      room: [
        'De accu springt weer bij waar nodig (NOM).',
        'The battery is back to helping out and keeping the meter near zero.',
      ],
      idle: [
        'Hij houdt het lijntje rond de 0 W weer zelf recht (NOM).',
        'It is back to keeping the meter near zero.',
      ],
      stopped: [
        'Die helpt weer gewoon het huis (NOM).',
        'The battery simply keeps the meter near zero again.',
      ],
    }[why];
    return tell(
      'group.back_self',
      lang,
      pick(
        lang,
        'De accu helpt weer het huis (NOM).',
        'The battery keeps the meter near zero again.',
        nlFun,
        enFun
      )
    );
  }
  if (mode === 'device') {
    return pick(
      lang,
      'De accu staat weer op Sunpura AI.',
      'The battery is back on Sunpura AI.',
      'Sunpura AI mag weer verder.',
      'Sunpura AI may carry on.'
    );
  }
  if (mode === 'homey') {
    return pick(
      lang,
      'De accu staat weer op Homey-besturing.',
      'The battery is back on Homey control.',
      'De accu luistert weer naar Homey.',
      'The battery is listening to Homey again.'
    );
  }
  return pick(
    lang,
    'De accu staat weer op de vorige stand.',
    'The battery is back in its previous state.',
    'De accu staat weer zoals hij stond.',
    'The battery is back the way it was.'
  );
}

/** "Sunpura AI", "zelfconsumptie", "Homey besturing". */
export function modeName(mode: string | null, lang: TextLang = 'nl'): string {
  if (mode === 'device') return 'Sunpura AI';
  if (mode === 'self') return pick(lang, 'zelfconsumptie', 'self-consumption');
  if (mode === 'homey') return pick(lang, 'Homey-besturing', 'Homey control');
  return pick(lang, 'de vorige stand', 'the previous state');
}
