import type { ApplianceSettings } from './appliances';

/**
 * 0.5.7: what of the devices is shown. Two ticks of the
 * user, both only about showing and telling:
 *
 * - `hidden` (tab Apparaten, "Verbergen"): a plug that is switched off for
 *   a long time and not used leaves the lists, the counts and the advice.
 * - `noAdvice` (tab Meldingen, at "Advies grootverbruikers"): no message
 *   "goed moment voor …" for this device, and not in the start advice of
 *   the page and the widget. 0.5.8: nor the flow card "goed moment"
 *   (the same holds for a hidden device).
 *
 * Neither changes what the app measures, plans or guards: the group guard
 * and "zit achter" read their own settings. Without these fields (a
 * setting saved by 0.5.6) everything is shown as before. Pure.
 */

export function isHidden(settings: ApplianceSettings, id: string): boolean {
  return settings.devices[id]?.hidden === true;
}

/** No start advice for this device: taken out of it, or hidden. */
export function adviceOff(settings: ApplianceSettings, id: string): boolean {
  const s = settings.devices[id];
  return s?.hidden === true || s?.noAdvice === true;
}

export interface ShownViews<T> {
  /** Without the hidden devices and the ones without advice. */
  shown: T[];
  /**
   * The devices that can wait ('shift') and are left out only because the
   * user wants no advice for them (hidden ones are not counted: those are
   * under "Verborgen apparaten").
   */
  leftOut: number;
}

/**
 * The devices of the widget "Grootverbruikers" and of the start advice:
 * every device as before, without the hidden ones and without the ones
 * that can wait but get no advice.
 */
export function adviceViews<T extends { id: string; role: string }>(
  views: readonly T[],
  settings: ApplianceSettings
): ShownViews<T> {
  const shown: T[] = [];
  let leftOut = 0;
  for (const v of views) {
    if (isHidden(settings, v.id)) continue;
    if (v.role === 'shift' && adviceOff(settings, v.id)) {
      leftOut += 1;
      continue;
    }
    shown.push(v);
  }
  return { shown, leftOut };
}
