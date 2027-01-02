/**
 * 0.6.9 (owner, 23-12-2026: a save in Schaduw said "de app past het binnen
 * enkele seconden toe", and nothing happened to the battery): what a save of
 * the settings page means for the battery. Every app setting and every
 * POST/PUT route the page uses stands here; the page has a copy
 * (settings/index.html, SAVE_EFFECT) and saves only through saveKey and
 * saveApi, which look it up (test/settings/save-effect-page.test.ts). 0.7.0:
 * and through chgSend, which looks up the setting it changes: the route it
 * uses (POST /page/change) is the same for all of them.
 *
 *  - `live`: it reaches the battery only while the app steers (Live). The
 *    confirmation then says when the battery notices nothing now, and why.
 *  - `guard`: for the group guard or the safety lock, which also count in
 *    Schaduw and Uit. Never say "de accu merkt er niets van" here.
 *  - `always`: it does its work in every mode.
 *  - `none`: nothing to do with the battery, or only a number the plan
 *    counts with, where nobody expects the battery to react.
 *
 * Pure: only the table.
 */
export type SaveEffect = 'live' | 'guard' | 'always' | 'none';

export const SAVE_EFFECT: Readonly<Record<string, SaveEffect>> = {
  // 0.7.0: one tap saves; what it means goes by the setting below.
  'POST /page/change': 'none',
  // Tab Steering and schedule.
  emsMode: 'always',
  emsSelfMode: 'live',
  emsNoOther: 'guard',
  emsSunHold: 'live',
  emsEmptyCharge: 'live',
  emsShave: 'live',
  emsShaveW: 'live',
  // Only worked out on paper, in Live too: it has its own sentence.
  emsShaveHelp: 'none',
  emsSchedule: 'live',
  emsGroup: 'guard',
  // 0.7.2: the limit of a charge from the grid: only Live acts on it.
  emsMains: 'live',
  // The reserve, on its own card.
  reserve: 'none',
  'POST /away': 'live',
  // The buttons on tab Overview: they say it themselves.
  'POST /ems/quick': 'live',
  // Tab Settings. The tariff (tab Prices) is in the same setting.
  planSettings: 'live',
  'planSettings.tariff': 'none',
  'PUT /batteries': 'live',
  // The limits go to the battery itself, in every mode; asked first.
  'PUT /battery/limits': 'always',
  'POST /battery/support': 'none',
  batteryModel: 'none',
  profileOptions: 'none',
  // "Ik zet hem klaar": the plan makes room for that run.
  emsPlanned: 'live',
  // What the plan counts with: meters, roof, prices, devices.
  roles: 'none',
  'POST /solar/location': 'none',
  'POST /devices/replace': 'none',
  'POST /devices/replace/check': 'none',
  solarPlanes: 'none',
  feedIn: 'none',
  appliances: 'none',
  lamps: 'none',
  peakNames: 'none',
  // Recording, messages, reports and what the page shows.
  recSelection: 'none',
  recEnabled: 'none',
  recRawRetentionDays: 'none',
  'POST /recorder/merge': 'none',
  notifySettings: 'none',
  // 0.6.10: only the words of the messages.
  emsTone: 'none',
  'POST /messages/test': 'none',
  emsSteering: 'none',
  weekStart: 'none',
  // 0.7.7: light, dark or as the phone.
  pageTheme: 'none',
  // 0.7.0: Eenvoudig or Uitgebreid.
  pageLevel: 'none',
  // The sheets the user folded up whole.
  pageShut: 'none',
  // 0.7.2: the questions put away on tab Vandaag.
  pageLater: 'none',
  reportSettings: 'none',
  // 0.7.2: the sheet Back-up. Its one button that gives the battery an order
  // says so itself, and works only while the app does not steer.
  'POST /backup': 'none',
  'POST /backup/part': 'none',
};

/**
 * Which words go with a `live` save while the battery notices nothing
 * (settings.saved.shadow_…): most count in the plan; storing the sun only
 * runs along on paper; how the battery is handed back, and the small charge for
 * an empty battery, wait for Live.
 */
export const SAVE_WORDS: Readonly<Record<string, 'paper' | 'self'>> = {
  emsSunHold: 'paper',
  emsSelfMode: 'self',
  emsEmptyCharge: 'self',
};
