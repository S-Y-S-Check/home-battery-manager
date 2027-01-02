import { MIRROR_APP, OWN_APP, PLUG } from '../roles/roles';
import type { Selection } from '../recorder/selection';
import type { DeviceSnapshot } from '../webapi/devices';
import {
  defaultRole,
  type ApplianceSettings,
  type ApplianceView,
} from './appliances';

/**
 * 0.4.27: the smart plugs the app could learn from but
 * does not record, for tab Apparaten. Users forget to tick them (the owner
 * 12-12), so the page offers a button per plug; ticking it there makes the
 * recorder take the plug along and the Insights backfill fetch its history
 * (`RecorderService.backfillAgain`).
 *
 * Judged by the ticks of now, not by "ever recorded": a plug that was
 * unticked later shows again. Pure: no Homey, no I/O.
 */

/** The only value of a plug the app learns from (see `value-use.ts`). */
export const PLUG_POWER = 'measure_power';

export interface UnrecordedPlug {
  id: string;
  name: string;
  /** 0.7.8: a washing machine and the like, by its class in Homey. */
  shift?: true;
}

/**
 * 0.7.8: a plug that was ticked since the last plan run, for the list of
 * Apparaten en lampen: there at once, with nothing learned yet. It stood there
 * only after the next run, and then only once the page was opened again.
 */
export function freshView(
  p: UnrecordedPlug,
  settings: ApplianceSettings
): ApplianceView & { fresh: true } {
  const set = settings.devices[p.id];
  return {
    id: p.id,
    name: p.name,
    role: set?.role ?? (p.shift ? 'shift' : 'fixed'),
    parent: set?.parent ?? null,
    className: null,
    learn: null,
    advice: null,
    hours: null,
    fresh: true,
  };
}

export function plugTicked(selection: Selection, deviceId: string): boolean {
  return selection.devices[deviceId]?.caps.includes(PLUG_POWER) === true;
}

/**
 * Power by the Hour devices copy another meter and the app's own devices
 * are the battery and its panels: never a plug, recorded or not.
 * 0.5.1: except this app's own Smart Socket (driver
 * `plug`, read through the battery): a measuring plug like any other, as
 * `grid-failover.ts` lets the own P1 meter through. Battery, panels and
 * P1 meter stay out.
 */
export function isNeverPlug(device: DeviceSnapshot): boolean {
  const driver = device.driverId ?? '';
  if (driver === `${OWN_APP}${PLUG}`) return false;
  return driver.startsWith(MIRROR_APP) || driver.startsWith(OWN_APP);
}

/** Classes that make or store power: those belong on tab Bronnen. */
const SOURCE_CLASSES = new Set(['battery', 'solarpanel']);

/**
 * P20: a device that can be a plug the app learns from (a power
 * reading, no copy, no source), recorded or not, reachable or not.
 */
export function isPlugLike(device: DeviceSnapshot): boolean {
  return (
    device.capabilities[PLUG_POWER]?.getable === true &&
    !isNeverPlug(device) &&
    !SOURCE_CLASSES.has(device.className ?? '')
  );
}

/**
 * The plugs with a power reading that are not ticked. Without the devices
 * that have a role (`exclude`), the ones Homey cannot reach now and the
 * ones the user put on "Niet gebruiken".
 */
export function unrecordedPlugs(
  devices: readonly DeviceSnapshot[],
  selection: Selection,
  exclude: ReadonlySet<string>,
  settings: ApplianceSettings
): UnrecordedPlug[] {
  return devices
    .filter(
      d =>
        d.available &&
        isPlugLike(d) &&
        !exclude.has(d.id) &&
        !plugTicked(selection, d.id) &&
        settings.devices[d.id]?.role !== 'off' &&
        // 0.5.7: not the ones the user hid (tab Apparaten).
        settings.devices[d.id]?.hidden !== true
    )
    .map(d => ({
      id: d.id,
      name: d.name,
      ...(defaultRole(d.className) === 'shift' ? { shift: true as const } : {}),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'nl'));
}

/**
 * 0.6.10 (owner, 24-12): the plugs that were ticked since the last plan run
 * (`unrecorded` is of that run): the app has learned nothing of them yet, but
 * the list of the battery's group offers them at once. `known`: the ids the
 * plan knows.
 */
export function tickedSince(
  unrecorded: readonly UnrecordedPlug[],
  selection: Selection,
  known: ReadonlySet<string>
): UnrecordedPlug[] {
  return unrecorded.filter(
    p => plugTicked(selection, p.id) && !known.has(p.id)
  );
}

/**
 * 0.5.7: the devices the user hid on tab Apparaten, with their name in
 * Homey, for the line "Verborgen apparaten (n)" that shows them again.
 * Also the ones Homey cannot reach now (a plug that is pulled out is the
 * usual reason to hide it); a device Homey no longer has is left out.
 */
export function hiddenPlugs(
  devices: readonly DeviceSnapshot[],
  settings: ApplianceSettings
): UnrecordedPlug[] {
  return devices
    .filter(d => settings.devices[d.id]?.hidden === true)
    .map(d => ({ id: d.id, name: d.name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'nl'));
}
