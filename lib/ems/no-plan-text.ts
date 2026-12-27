import { SHARE_AT } from './gone-devices';
import type { StatusCode } from './profile-wait';
import { pick, type TextLang } from './text-lang';

/**
 * 0.6.9: why the last run made no plan, in one or two plain sentences for
 * the cards on tab Today and for tab Steering. The error itself ("GET
 * /api/manager/…: HTTP 503") says nothing to most people; it is folded in "Do
 * I have to do anything?" on tab Today.
 *
 * Pure.
 */
export function noPlanText(
  code: StatusCode | null | undefined,
  lang: TextLang
): string {
  switch (code) {
    case 'no_prices':
      return pick(
        lang,
        'Er zijn nu geen stroomprijzen. Zodra ze er zijn, maakt de app vanzelf weer een plan.',
        'There are no electricity prices now. As soon as they are there, the app makes a plan again by itself.'
      );
    case 'no_sources':
      return pick(
        lang,
        'Er zijn nog geen meters gekozen (Instellen, Meters en zon), dus er is geen plan.',
        'No meters are chosen yet (Set up, Meters and sun), so there is no plan.'
      );
    case 'no_grid':
      return pick(
        lang,
        'Er is nog geen netmeting gekozen (Instellen, Meters en zon), dus er komt geen plan.',
        'No grid meter is chosen yet (Set up, Meters and sun), so there is no plan.'
      );
    case 'no_battery':
      return pick(
        lang,
        'De app vindt geen accu in Homey, dus er is geen plan.',
        'The app finds no battery in Homey, so there is no plan.'
      );
    case 'battery_hidden':
      return pick(
        lang,
        `De app mag je accu niet zien, dus er is geen plan. Deel hem in Homey, ${SHARE_AT.nl}.`,
        `Homey does not let the app see your battery, so there is no plan. Share it in Homey, ${SHARE_AT.en}.`
      );
    case 'profile_wait':
      return pick(
        lang,
        'De app leert eerst een volledige dag je verbruik. Daarna komt het eerste plan.',
        'The app first learns your consumption for a full day. Then the first plan comes.'
      );
    default:
      return pick(
        lang,
        'De app kan nu geen plan maken en probeert het elke 5 minuten opnieuw.',
        'The app cannot make a plan now and tries again every 5 minutes.'
      );
  }
}
