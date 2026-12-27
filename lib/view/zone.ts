/**
 * 0.7.0: the time zone of the Homey goes along with every answer to the
 * settings page and the widgets (`timeZone`), so that they show the clock of
 * the Homey and not that of the phone or laptop (settings/zone.js). Not with
 * a list, a text or nothing: the page always asks more than one thing.
 *
 * Pure: no Homey, no clock.
 */
export function withZone(answer: unknown, timeZone: string | null): unknown {
  return timeZone !== null &&
    typeof answer === 'object' &&
    answer !== null &&
    !Array.isArray(answer)
    ? { ...answer, timeZone }
    : answer;
}
