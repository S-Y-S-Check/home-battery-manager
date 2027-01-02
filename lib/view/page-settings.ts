/**
 * 0.6.6: the settings of the page in one answer, straight from the app.
 *
 * The wide window (settings/wide.js) asks for many settings at once. Homey's
 * web app answers `Homey.get()` without a key from a copy it made the first
 * time and does not refresh after a change, so a page built from it showed
 * old values and could save them over newer ones. This route reads the same
 * settings where they are kept, so its answer is never old.
 *
 * Only for who is logged in, as every route of this app, and only the keys
 * the page reads anyway. The two large ones (the diagnostics text and the
 * measuring moments) are left out: the page asks those by themselves.
 *
 * Pure: no Homey, no clock.
 */

export const PAGE_SETTINGS_ROUTE = '/page/settings';

/** test/settings/page-settings.test.ts holds this list to the page. */
export const PAGE_SETTINGS_KEYS: readonly string[] = [
  'appliances',
  'diagAppStart',
  'diagControlWatch',
  'diagDevices',
  'diagSelfTest',
  'emsBatteries',
  'emsEmptyCharge',
  'emsGroup',
  'emsMode',
  'emsNoOther',
  'emsSchedule',
  'emsSelfMode',
  'emsShave',
  'emsShaveHelp',
  'emsShaveW',
  'emsSteering',
  'emsSunHold',
  'pageLevel',
  'pageShut',
  'pageTheme',
  'recEnabled',
  'recRawRetentionDays',
  'recSelection',
  'reportSettings',
  'roles',
  'solarPlanes',
  'weekStart',
];

/** Read one by one by the page: large, and only on a click. */
export const PAGE_SETTINGS_ALONE: readonly string[] = [
  'diagDumps',
  'diagMoments',
];

/** Every key, null when it is not set, as Homey.get(key) gives it. */
export function readPageSettings(settings: {
  get(key: string): unknown;
}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of PAGE_SETTINGS_KEYS) out[key] = settings.get(key) ?? null;
  return out;
}
