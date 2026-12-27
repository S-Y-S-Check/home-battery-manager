import type { Storage } from '../db/types';
import { reportAgainFrom, reportRange } from '../report/keeper';
import type { HouseSideKeys } from '../roles/house-side-history';
import { BATTERY_METER, type Roles } from '../roles/roles';
import { ENERGY_META } from './year-energy';

/**
 * 0.7.2: a home without a meter at the battery, that was there before this
 * version and has panels on the battery: every day that was worked out counted
 * the sun on them as charging (`house-side.ts`). What it needs to do better is
 * in the database, so once, all those days are worked out again: the costs, the
 * strategies, the advice on the sun and on the numbers of the plan, the energy
 * and the report, each at its own pace, as after a new version of one of them.
 * Until then the old costs, energy and report count; of the others the days
 * that are done.
 *
 * Not for a home that ever had a meter at that battery: the days of then came
 * from that meter, and that knows more.
 */

/** Meta: rows from this moment (epoch s) on are right; '0' = all of them. */
export const SIDE_SINCE_META = 'houseSideSince';

/** `again`: it begins now. `sinceS`: rows written before it do not count. */
export function daysAgain(
  storage: Storage,
  sides: readonly HouseSideKeys[],
  roles: Roles | null,
  nowS: number,
  /** The meta of the comparison per day (`daysToRedo`, shadow.ts). */
  evalMeta: string
): { sinceS: number; again: boolean } {
  if (sides.length === 0) return { sinceS: 0, again: false };
  // Empty: whoever brings days in from elsewhere may ask for it once more.
  const kept = storage.getMeta(SIDE_SINCE_META) ?? '';
  if (kept !== '') return { sinceS: Number(kept) || 0, again: false };
  const again =
    sides.some(s => s.sun.length > 0) &&
    !(roles?.history ?? []).some(h => h.role.startsWith(BATTERY_METER));
  if (again) {
    const first = reportRange(storage)?.from;
    if (first !== undefined) reportAgainFrom(storage, first, true);
    storage.setMeta(ENERGY_META, '');
    storage.setMeta(evalMeta, 'from 2000-01-01');
  }
  // Last: a stop in between begins it once more.
  storage.setMeta(SIDE_SINCE_META, String(again ? nowS : 0));
  return { sinceS: again ? nowS : 0, again };
}
