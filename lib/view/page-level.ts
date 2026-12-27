/**
 * 0.7.0: how much the settings page shows (app setting `pageLevel`).
 *
 * `simple` (Eenvoudig) leaves out lists and numbers for who wants to know
 * more; `full` (Uitgebreid) shows everything. It changes nothing in what the
 * app does. A new installation begins simple. One that ran before has no
 * value and keeps everything in sight: without a value the page is `full`.
 *
 * Pure: no Homey, no clock.
 */
export type PageLevel = 'simple' | 'full';

export const PAGE_LEVEL_KEY = 'pageLevel';

/** What to write at the start of the app, or null for nothing. */
export function firstPageLevel(
  saved: unknown,
  ranBefore: boolean
): PageLevel | null {
  return ranBefore || (saved !== undefined && saved !== null) ? null : 'simple';
}
