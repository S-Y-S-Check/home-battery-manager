/**
 * 0.7.2 (owner, 26-12-2026: a question of the app had waited for six days at
 * the end of Inzicht, Apparaten, in a part that was closed): the questions
 * that wait on a sheet, for "Moet ik iets doen?" on tab Vandaag, sent with
 * every GET /ems/shadow. Only the ones that card did not know: what is wrong,
 * and what is still to be set up, it names by itself.
 *
 * What asks nothing is not here: an advice, a list to fill in for who wants
 * to (lamps, names of peaks), and a button the user opens himself (the
 * reserve, a run set ready).
 *
 * Nothing is read for it but what the app knows, and nothing is sent: no
 * message, only a line on that card. "Later" keeps its id
 * (`ASKS_LATER_KEY`), and then it does not come back there; where it is asked
 * it still can be answered. Pure.
 */
import type { SupportView } from '../ems/battery-support';
import { groupTree, type PlugParents } from '../ems/group-tree';
import type { EmsMode } from '../ems/steer';

/** App setting: the ids of the questions that were put away. */
export const ASKS_LATER_KEY = 'pageLater';
/** So many are kept: the newest. */
const MAX_LATER = 100;

/** A kind of question and, when there can be more of it, about what. */
export const ASK_ID = /^[a-z]+(:[\w-]{1,64})?$/;
const idOf = (kind: OpenAsk['kind'], about: string): string =>
  `${kind}:${about.replace(/[^\w-]+/g, '-').slice(0, 64)}`;

export interface OpenAsk {
  /** The same question has the same id, also after a restart. */
  id: string;
  kind:
    | 'supplier'
    | 'replace'
    | 'behind'
    | 'away'
    | 'peak'
    | 'lost'
    | 'model'
    | 'other';
  /** What the user called the peak, and the plug that may be the same. */
  peak?: string;
  plug?: string;
  /** The device that goes and the one that takes over. */
  old?: string;
  new?: string;
  /** The plugs behind `front`, which shows less than they do. */
  plugs?: string[];
  front?: string;
  /** The first of those plugs, by its id. */
  device?: string;
  /** The days that looked empty, in words, the oldest first. */
  days?: string[];
}

export interface AskFacts {
  /** The mode as it is saved. */
  mode: EmsMode | null;
  /** Peaks without a plug: `ask` (0.6.4), and a plug that went silent. */
  peaks: {
    ask?: { name: string; plug: string; plugName: string };
    lost?: { plug: string; plugName: string };
  } | null;
  /** Niet thuis: the days nobody seemed to be there, newest first. */
  away: ReadonlyArray<{ date: string; dayText: string }>;
  /** "Vervangen door…" that was cut short. */
  replacing: { from: string; fromName: string; toName: string } | null;
  /** The plugs on the group of the battery; `odd`: see GroupPlugView. */
  group: ReadonlyArray<{
    id: string;
    name: string;
    odd: { id: string; name: string } | null;
  }>;
  /** The plugs ticked for that group and "Zit achter", as stored now. */
  ticked: readonly string[];
  parents: PlugParents;
  /** What the app knows of the battery; null without one. */
  support: Pick<SupportView, 'reason' | 'ask'> | null;
  /** The model that was chosen, and whether the capacity was. */
  model: string | null;
  capStored: boolean | null;
  /** "Stuurt nog iets anders deze accu?", as stored. */
  noOther: unknown;
  /** The roles in use: role -> its sources. */
  roles: Record<string, unknown> | null;
  /** What fed-in power is worth: today and the day net metering ends. */
  feedIn: {
    date: string;
    end: string;
    supplier: string | null;
    /** The feed-in formula of Homey Energie; null: not read yet. */
    rule: { usable: boolean } | null;
  };
  /** The questions that were put away, as stored. */
  later: unknown;
}

/** The ids that were put away, as far as they are ids. */
export function readAsksLater(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const ids = raw.filter(
    (x): x is string => typeof x === 'string' && ASK_ID.test(x)
  );
  return [...new Set(ids)].slice(-MAX_LATER);
}

/** First what goes on being wrong as long as nobody answers. */
export function openAsks(i: AskFacts): OpenAsk[] {
  const later = readAsksLater(i.later);
  const out: OpenAsk[] = [];
  const add = (
    kind: OpenAsk['kind'],
    about: string | null,
    more: Partial<OpenAsk> = {}
  ): void => {
    out.push({ id: about === null ? kind : idOf(kind, about), kind, ...more });
  };
  // Net metering has ended and the app counts with a fixed amount: no
  // supplier, and no formula in Homey Energie it can use. Until that day "Moet
  // ik iets doen?" says it by itself (setupEnds); then that line was gone,
  // with the question still open.
  const { date, end, supplier, rule } = i.feedIn;
  const over = /^\d{4}-\d{2}-\d{2}$/.test(end) && date >= end;
  if (over && supplier === null && rule !== null && !rule.usable) {
    add('supplier', null);
  }
  if (i.replacing !== null) {
    const { from, fromName, toName } = i.replacing;
    add('replace', from, { old: fromName, new: toName });
  }
  // The guard of the group counts them beside it meanwhile. It looks once a
  // minute: an answer counts at once, so only what is still set like that.
  const { up } = groupTree(i.ticked, i.parents);
  const odd = i.group.filter(p => p.odd !== null && up.get(p.id) === p.odd.id);
  for (const front of new Set(odd.map(p => p.odd!.id))) {
    const kids = odd.filter(p => p.odd!.id === front);
    add('behind', front, {
      plugs: kids.map(p => p.name),
      front: kids[0]!.odd!.name,
      device: kids[0]!.id,
    });
  }
  // Put away with the newest day then: only days after it are a new question.
  const upTo = later.filter(id => id.startsWith('away:')).sort();
  const away = i.away.filter(d => idOf('away', d.date) > (upTo.at(-1) ?? ''));
  if (away.length > 0) {
    const days = away.map(d => d.dayText).reverse();
    add('away', away[0]!.date, { days });
  }
  const { ask, lost } = i.peaks ?? {};
  if (ask) add('peak', ask.plug, { peak: ask.name, plug: ask.plugName });
  else if (lost) add('lost', lost.plug, { plug: lost.plugName });
  // Not when a line of that card leads to the same sheet already: a capacity
  // to choose, or the tick Live asks for.
  if (
    i.support !== null &&
    i.support.reason !== 'brand' &&
    i.model === null &&
    i.capStored !== null &&
    !(i.mode === 'live' && i.support.ask)
  ) {
    add('model', null);
  }
  // In Live it is why the app waits, and that is said there.
  const other = i.roles?.ems_switch;
  if (
    i.mode === 'shadow' &&
    i.support !== null &&
    typeof i.noOther !== 'boolean' &&
    !(Array.isArray(other) && other.length > 0)
  ) {
    add('other', null);
  }
  return out.filter(a => !later.includes(a.id));
}
