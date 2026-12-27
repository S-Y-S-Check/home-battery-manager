import { appName } from '../app-name';
import { SHARE_AT } from '../ems/gone-devices';
import { pick, textLang, type TextLang } from '../ems/text-lang';
import type { StartReport } from '../recorder/service';
import type { AppStartInfo } from './diag-store';
import type { SelfTestResult } from './self-test';

/**
 * Whether the start line goes on the Homey timeline (0.2.8). Until 0.2.7
 * every start wrote one, so a restart of Homey itself showed up as an app
 * message (owner, 05-12-2026: every Friday and Saturday at 11:01, when the
 * NUC backup stops and restarts Homey). Now only a start that tells the user
 * something does: the first start, a new version, or a start where the self
 * test, the database or the Web API failed. Every start still reaches the app
 * log, the Data page and the database (event app_start).
 */
export function startNoticeReason(input: {
  previous: AppStartInfo | null;
  appVersion: string | null;
  selfTestOk: boolean;
  database: StartReport | null;
  databaseFailure: string | null;
}): 'first_start' | 'new_version' | 'problem' | null {
  const db = input.database;
  const dbOk =
    input.databaseFailure === null &&
    db !== null &&
    db.layer !== null &&
    db.webApi.ok !== false;
  if (!input.selfTestOk || !dbOk) return 'problem';
  if (input.previous === null) return 'first_start';
  if (input.previous.appVersion !== input.appVersion) return 'new_version';
  return null;
}

/**
 * Errors of the self test that matter. On Homey Self-hosted Server
 * process.memoryUsage() always fails (ENOENT, measured 29-11-2026) and the
 * V8 figures stand in; that one is no problem (0.3.7: it made every start
 * say "Let op bij het starten", owner, 08-12).
 */
function realErrors(result: SelfTestResult): string[] {
  return result.errors.filter(
    e => !(e.startsWith('memoryUsage:') && result.memory !== null)
  );
}

/** The self test found nothing the timeline should report. */
export function selfTestPassed(result: SelfTestResult): boolean {
  return (
    result.userdata.ok && result.sqlite.ok && realErrors(result).length === 0
  );
}

/** The part that does not "work", it "went well" or not. */
const SELF_TEST = { nl: 'de zelftest', en: 'the self test' } as const;

/** 0.3.7: what failed in the self test, in plain words (empty: nothing). */
export function selfTestProblems(
  result: SelfTestResult,
  language: string
): string[] {
  const nl = language === 'nl';
  const out: string[] = [];
  if (!result.userdata.ok) {
    out.push(
      nl ? 'de opslag van de app (/userdata)' : 'app storage (/userdata)'
    );
  }
  if (!result.sqlite.ok)
    out.push(nl ? 'de database (SQLite)' : 'the database (SQLite)');
  if (realErrors(result).length > 0) out.push(SELF_TEST[textLang(language)]);
  return out;
}

/** 0.3.7: what failed in the database start, in plain words. */
export function databaseProblems(
  report: StartReport | null,
  failure: string | null,
  language: string
): string[] {
  const nl = language === 'nl';
  if (failure !== null || report === null || report.layer === null) {
    return [nl ? 'de database' : 'the database'];
  }
  if (report.webApi.ok === false) {
    return [
      nl ? 'de koppeling met Homey (Web API)' : 'the link with Homey (Web API)',
    ];
  }
  return [];
}

/**
 * 0.3.7: the timeline line in plain words (owner, 08-12: the old line with
 * Node, memory, SQLite and layers was cryptic). The technical line stays in
 * the app log and on tab Systeem.
 */
export function startNoticeText(input: {
  reason: 'first_start' | 'new_version' | 'problem';
  previous: AppStartInfo | null;
  appVersion: string | null;
  devices: number | null;
  /** 0.7.2: the batteries added to this app; absent: not known. */
  batteries?: number;
  problems: string[];
  language: string;
}): string {
  const lang = textLang(input.language);
  const name = appName(input.language);
  const v = input.appVersion ?? '?';
  if (input.reason === 'problem')
    return problemText(name, v, input.problems, lang);
  // 0.4.21: an update in one short line; problems still
  // come with their own message (reason 'problem').
  if (input.reason === 'new_version') {
    return pick(
      lang,
      `${name} is bijgewerkt naar versie ${v} en draait weer.`,
      `${name} was updated to version ${v} and is running again.`,
      `Vers van de pers: ${name} is bijgewerkt naar versie ${v} en draait weer als een zonnetje. ✅`,
      `Hot off the press: ${name} was updated to version ${v} and is purring along again. ✅`
    );
  }
  const n = input.devices;
  // 0.7.2: just installed: what to do now. It told only what works, and nothing
  // led to the page of the app.
  if (input.batteries === 0) {
    const next = pick(
      lang,
      `Voeg nu je accu toe in Homey: Apparaten, +, ${name}. Open daarna de instellingen van de app: Meer, Apps, ${name}. Daar wijst “Begin hier” de weg.`,
      `Now add your battery in Homey: Devices, +, ${name}. Then open the settings of the app: More, Apps, ${name}. There “Start here” shows the way.`
    );
    // Since Homey 13.7.1 the user chooses which devices an app may see.
    const none = pick(
      lang,
      ` De app mag nog geen apparaten zien: kies ze in Homey, ${SHARE_AT.nl}.`,
      ` Homey does not let the app see any devices yet: choose them in Homey, ${SHARE_AT.en}.`
    );
    return pick(
      lang,
      `${name} ${v} is gestart en alles werkt. ${next}`,
      `${name} ${v} has started and everything works. ${next}`,
      `${name} ${v} is wakker, heeft koffie gehad en alles werkt. ✅ ${next}`,
      `${name} ${v} is awake, has had its coffee and everything works. ✅ ${next}`
    ).concat(n === 0 ? none : '');
  }
  const nl = `alles werkt: opslag, database en de koppeling met Homey${n === null ? '' : ` (${n} apparaten)`}.`;
  const en = `everything works: storage, database and the link with Homey${n === null ? '' : ` (${n} devices)`}.`;
  return pick(
    lang,
    `${name} ${v} is gestart en ${nl}`,
    `${name} ${v} has started and ${en}`,
    `${name} ${v} is wakker, heeft koffie gehad en ${nl} ✅`,
    `${name} ${v} is awake, has had its coffee and ${en} ✅`
  );
}

/** A start on which something does not work: what, and where to look. */
function problemText(
  name: string,
  v: string,
  problems: readonly string[],
  lang: TextLang
): string {
  const and = pick(lang, ' en ', ' and ');
  const broken = problems.filter(p => p !== SELF_TEST[lang]);
  const list =
    broken.length > 1
      ? `${broken.slice(0, -1).join(', ')}${and}${broken.at(-1)}`
      : broken.join('');
  const what = [
    ...(broken.length === 0
      ? []
      : [
          pick(
            lang,
            `${list} ${broken.length > 1 ? 'werken' : 'werkt'} niet`,
            `${list} ${broken.length > 1 ? 'do' : 'does'} not work`
          ),
        ]),
    ...(broken.length === problems.length
      ? []
      : [
          pick(
            lang,
            `${SELF_TEST.nl} ging niet goed`,
            `${SELF_TEST.en} did not go well`
          ),
        ]),
  ].join(and);
  const unknown = what === '';
  return pick(
    lang,
    `${name} ${v} is gestart, maar ${unknown ? 'er werkt iets niet; wat precies, is niet bekend' : what}. Kijk bij Hulp, Systeem in de instellingen van de app.`,
    `${name} ${v} has started, but ${unknown ? 'something does not work; what exactly is not known' : what}. Check Help, System in the app settings.`,
    `${name} ${v} is gestart, maar nog niet helemaal fit${unknown ? '; wat er precies scheelt, is niet bekend' : `: ${what}`}. Kijk even bij Hulp, Systeem in de instellingen van de app. ⚠️`,
    `${name} ${v} has started, but is not quite fit yet${unknown ? '; what exactly is wrong is not known' : `: ${what}`}. Have a look under Help, System in the app settings. ⚠️`
  );
}

/** The stored start of the previous run, or null when there is none. */
export function parseAppStart(raw: unknown): AppStartInfo | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const at = (raw as { at?: unknown }).at;
  const version = (raw as { appVersion?: unknown }).appVersion;
  if (typeof at !== 'string') return null;
  return {
    at,
    appVersion: typeof version === 'string' ? version : null,
  };
}
