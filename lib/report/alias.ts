import { REPORT_VERSION } from './day';

/**
 * 0.6.4: a plug that replaced another one, in the rows per day of the report.
 * Those rows keep the signal id of a device (`report/day.ts`), and are not
 * written again. When both plugs had been recorded one of the two ids is gone
 * after the merge, and the report showed two lines for one appliance. So the
 * merge leaves an alias: rows up to `until` with id `from` belong to id `to`.
 *
 * What the old plug showed after it stopped is in those rows as well: a plug
 * that froze at 800 W on day 5 and was replaced on day 20 gives 15 days of
 * energy that nothing used. Those rows are left out (`gone`); what was really
 * used then falls under the rest of the house.
 */

export const SIGNAL_ALIASES_META = 'signalAliases';

export interface SignalAlias {
  from: number;
  /** The same id: only `gone` counts. */
  to: number;
  /** Local date of the merge: no later row can hold the old id. */
  until: string;
  gone?: {
    /** The day in which the old plug stopped; the days after it are out. */
    after: string;
    /** The last day that had a row at the merge. Later rows are right. */
    upTo: string;
    /** `REPORT_VERSION` then: rows worked out again since are right too. */
    v: number;
  };
}

const isId = (x: unknown): x is number =>
  typeof x === 'number' && Number.isInteger(x) && x > 0;

function readGone(x: unknown): SignalAlias['gone'] {
  if (typeof x !== 'object' || x === null) return undefined;
  const { after, upTo, v } = x as Record<string, unknown>;
  return typeof after === 'string' &&
    typeof upTo === 'string' &&
    typeof v === 'number'
    ? { after, upTo, v }
    : undefined;
}

/** Only well-formed entries; anything else is left out. */
export function parseAliases(raw: string | null): SignalAlias[] {
  let list: unknown;
  try {
    list = JSON.parse(raw ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out: SignalAlias[] = [];
  for (const item of list as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const { from, to, until } = item as Record<string, unknown>;
    const gone = readGone((item as { gone?: unknown }).gone);
    if (
      isId(from) &&
      isId(to) &&
      (from !== to || gone !== undefined) &&
      typeof until === 'string'
    ) {
      out.push({ from, to, until, ...(gone ? { gone } : {}) });
    }
  }
  return out;
}

/**
 * The list with `added`. What pointed at a signal that now goes on under
 * another id points there too, so one step always gives the last id. Days
 * left out before stay out.
 */
export function withAliases(
  known: readonly SignalAlias[],
  added: readonly SignalAlias[]
): SignalAlias[] {
  const same = (a: SignalAlias, b: SignalAlias): boolean =>
    a.from === b.from && JSON.stringify(a.gone) === JSON.stringify(b.gone);
  let list = [...known];
  for (const a of added) {
    list = list
      .map(k => (k.to === a.from ? { ...k, to: a.to } : k))
      .filter(
        k =>
          !same(k, a) &&
          (k.gone !== undefined || (k.from !== a.from && k.from !== k.to))
      );
    list.push(a);
  }
  return list;
}

/** What a merge of a replaced device leaves; see the head of this file. */
export interface Replacement {
  oldId: number;
  /** The signal of the new device, when it was recorded already. */
  newId: number | null;
  /** Which of the two goes on (`keepsOldId`). */
  keepId: number;
  /** Local date of the moment the new device took over. */
  cut: string;
  today: string;
  /** The last day the report has a row of, or null. */
  kept: string | null;
}

/** The kept list (meta) with a merge added. */
export function replacedAliases(raw: string | null, r: Replacement): string {
  const added: SignalAlias[] = [];
  const goes = r.keepId === r.oldId ? r.newId : r.oldId;
  if (goes !== null && goes !== r.keepId) {
    added.push({ from: goes, to: r.keepId, until: r.today });
  }
  if (r.kept !== null && r.kept > r.cut) {
    added.push({
      from: r.oldId,
      to: r.keepId,
      until: r.today,
      gone: { after: r.cut, upTo: r.kept, v: REPORT_VERSION },
    });
  }
  return JSON.stringify(withAliases(parseAliases(raw), added));
}

/**
 * Whose row it is: the id a row of `date` with `id` counts for now, or null
 * when nothing measured it.
 */
export function aliasLookup(
  aliases: readonly SignalAlias[]
  /** 0.6.9: `v` = the version of the row (a day done again is right). */
): (id: number, date: string, v?: number) => number | null {
  if (aliases.length === 0) return id => id;
  const byId = new Map<number, SignalAlias[]>();
  for (const a of aliases) byId.set(a.from, [...(byId.get(a.from) ?? []), a]);
  return (id, date, v = REPORT_VERSION) => {
    const list = (byId.get(id) ?? []).filter(a => date <= a.until);
    const out = list.some(
      ({ gone }) =>
        gone !== undefined &&
        gone.v === v &&
        date > gone.after &&
        date <= gone.upTo
    );
    return out ? null : (list[0]?.to ?? id);
  };
}
