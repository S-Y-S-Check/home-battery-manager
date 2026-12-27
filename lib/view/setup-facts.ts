/**
 * 0.7.0: what the list of Instellen goes by to say that something there is
 * still to do, for "Moet ik iets doen?" on tab Vandaag. That card said "Je
 * hoeft niets te doen" while Instellen said "Nog 1 ding om te doen". Now the
 * page asks one function for both (HbmShell.states in settings/shell.js); for
 * Vandaag it goes by these facts, sent with every GET /ems/shadow. Only what
 * is stored and what the app knows already: nothing is read for it. Pure.
 */
import { readGroupSettings } from '../ems/group-guard';
import { readFeedIn } from '../ems/feed-in';
import { readMains } from '../ems/mains';

export interface SetupFacts {
  /** The capacity was chosen, or the numbers saved (`capacityStored`). */
  capStored: boolean | null;
  /** A meter of the grid is chosen. */
  grid: boolean;
  /** The supplier whose rule for feeding in the app uses, or null. */
  supplier: string | null;
  /** The day net metering ends (YYYY-MM-DD). */
  end: string;
  /** The group of the battery in the fuse box. */
  group: {
    /** Chosen at least once, own or shared. */
    chosen: boolean;
    shared: boolean;
    /** How many plugs of it are ticked. */
    plugs: number;
    /** It looks as if its fuse is off. */
    out: boolean;
    /** 0.7.2: the main connection of the house was given (`mains.ts`). */
    mains: boolean;
  };
  /**
   * 0.7.2: the plan counts with more power than the battery may give or take
   * by its settings in Homey, so it promises what is never done. Only once the
   * numbers were chosen: before that the third step is still open.
   */
  power?: { kind: 'charge' | 'discharge'; asks: number; most: number };
}

/** Charging and supplying, in W. */
interface Powers {
  chargeW: number;
  dischargeW: number;
}

export function setupFacts(i: {
  capStored: boolean | null;
  /** The roles in use: role -> its sources. */
  roles: Record<string, unknown> | null;
  /** As stored: the group, the main connection, the supplier. */
  group: unknown;
  mains: unknown;
  feedIn: unknown;
  end: string;
  /** The guard sees that the group is out (GroupView.out). */
  out: boolean;
  /** 0.7.2: what the plan counts with, and the most Homey allows (null: ?). */
  asks?: Powers;
  most?: Powers | null;
}): SetupFacts {
  const over = (
    kind: 'charge' | 'discharge',
    asks: number | undefined,
    most: number | undefined
  ): SetupFacts['power'] =>
    asks !== undefined && most !== undefined && asks > most
      ? { kind, asks, most }
      : undefined;
  const power =
    over('charge', i.asks?.chargeW, i.most?.chargeW) ??
    over('discharge', i.asks?.dischargeW, i.most?.dischargeW);
  const group = readGroupSettings(i.group);
  const grid = i.roles?.grid;
  return {
    capStored: i.capStored,
    grid: Array.isArray(grid) && grid.length > 0,
    supplier: readFeedIn(i.feedIn)?.supplier ?? null,
    end: i.end,
    group: {
      chosen: i.group !== null && i.group !== undefined,
      shared: group.shared,
      plugs: group.plugs.length,
      out: i.out,
      mains: readMains(i.mains) !== null,
    },
    ...(i.capStored === null || !power ? {} : { power }),
  };
}
