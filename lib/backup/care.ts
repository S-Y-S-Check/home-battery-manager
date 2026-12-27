import { GROUP_KEY, readGroupSettings } from '../ems/group-guard';
import { groupAnswered } from '../ems/live-needs';
import { MAINS_KEY, readMains } from '../ems/mains';
import type { SocketCheck } from '../ems/socket-check';
import { BATTERY_METER, type RoleRef } from '../roles/roles';
import type { Kept } from './inside';

/**
 * 0.7.2 [S]: settings of an earlier time come back, out of a back-up or with the
 * set of data the user goes back to. About the wiring of his house he told more
 * since, and the older answer came back without a word: Live charged sixty of
 * sixty minutes at 18.7 A over a fuse of 16, and the guard of the group counted
 * a lamp for the battery. So there the latest word counts where it asks for more
 * care. Too much of it only makes the battery charge slower.
 *
 * Pure: no Homey, no clock.
 */

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * The fuse box: of two answers the one that asks for more care. What of `then`
 * has to be another value; nothing where that is the careful one itself.
 */
export function careful(then: Kept, now: Kept): Kept {
  const out: Kept = {};
  const was = readGroupSettings(then[GROUP_KEY]);
  const is = readGroupSettings(now[GROUP_KEY]);
  // Not the plug of the battery itself, ticked by who had not told yet that it
  // is: counted twice, the battery would charge at half its power.
  const itself = metersOf(then).map(m => m.meter.deviceId);
  const plugs = is.plugs.filter(id => !itself.includes(id));
  if (
    // Never answered then: Live asks for it, as for any choice it has not.
    groupAnswered(then[GROUP_KEY]) &&
    is.shared &&
    (!was.shared ||
      is.amps < was.amps ||
      plugs.some(id => !was.plugs.includes(id)))
  ) {
    out[GROUP_KEY] = {
      shared: true,
      amps: was.shared ? Math.min(was.amps, is.amps) : is.amps,
      plugs: [...new Set([...(was.shared ? was.plugs : []), ...plugs])],
      intervene: was.intervene,
    };
  }
  const main = readMains(then[MAINS_KEY]);
  const mine = readMains(now[MAINS_KEY]);
  // "I do not know" says nothing of the house, whatever it counts as.
  if (main !== null && mine !== null && mine.known) {
    const three = mine.phases === 3 && main.phases === 1 && main.known;
    if (mine.amps < main.amps || three) out[MAINS_KEY] = now[MAINS_KEY];
  }
  return out;
}

/** The plugs at a battery, by the roles in these settings. */
export function metersOf(
  settings: Kept
): Array<{ battery: string; meter: RoleRef }> {
  const roles = isObj(settings.roles) ? settings.roles.current : null;
  return Object.entries(isObj(roles) ? roles : {})
    .filter(([role]) => role.startsWith(BATTERY_METER))
    .flatMap(([role, refs]) =>
      (Array.isArray(refs) ? (refs as unknown[]) : [])
        .filter(
          (r): r is Record<string, unknown> & RoleRef =>
            isObj(r) &&
            typeof r.deviceId === 'string' &&
            typeof r.capability === 'string'
        )
        .map(meter => ({ battery: role.slice(BATTERY_METER.length), meter }))
    );
}

/**
 * The plugs at a battery that have to prove themselves first
 * (`socket-check.ts`): one that is another one now (`again`), and one that is
 * not there by the latest word: it can have another job since.
 */
export function plugChecks(
  then: Kept,
  now: Kept,
  again: readonly string[] = []
): Record<string, Pick<SocketCheck, 'battery'>> {
  const there = metersOf(now);
  return Object.fromEntries(
    metersOf(then)
      .filter(
        ({ battery, meter }) =>
          again.includes(meter.deviceId) ||
          !there.some(
            m => m.battery === battery && m.meter.deviceId === meter.deviceId
          )
      )
      .map(({ battery, meter }) => [
        `${meter.deviceId}/${meter.capability}`,
        { battery },
      ])
  );
}
