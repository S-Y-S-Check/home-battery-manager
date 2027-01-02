/**
 * The one place in the code where the name of the app is written (0.5.6).
 *
 * Every log line and label takes the name from here, and the one message that
 * is about the app itself (its start). The same words also stand as plain text
 * in `.homeycompose/app.json` (name) and in a few keys of each locale file; the
 * test `test/assets/store-texts.test.ts` fails when the name there differs from
 * this constant or when it is written anywhere else in the code.
 *
 * 0.5.7 (owner, 19-12-2026): one fixed English name in every language, short
 * "HBM" (the letters of the icon). Both keys stay, so a language can get its
 * own name again without touching the callers.
 *
 * 0.7.8 (owner, 02-01-2027): "HBM for Sunpura". HBM still stands for Home Battery
 * Manager; the brand is in it because the app is made for that one brand (App
 * Store guideline 1.1, and what readers of the Homey forum asked).
 *
 * Pure: no Homey, no state.
 */
export const APP_NAME = {
  nl: 'HBM for Sunpura',
  en: 'HBM for Sunpura',
} as const;

/** The name for a text in Dutch or English; other languages get English. */
export function appName(language?: string | null): string {
  return language === 'nl' ? APP_NAME.nl : APP_NAME.en;
}

/**
 * What stands before the text of a message: its time, "04:35 – ", or nothing
 * for one without a time. In 0.6.10 and 0.6.11 the short name stood there too
 * ("HBM 04:35 –"); 0.7.0 (owner, 25-12-2026): no app in Homey names itself in
 * a notification, and the timeline shows its icon. Older messages in the list
 * keep their start; nothing in the app reads it back.
 *
 * The space is in it, so the text comes right behind: `${messageHead(hm)}De …`.
 */
export function messageHead(
  hm?: string | null,
  _language: string | null = 'nl'
): string {
  return hm === null || hm === undefined ? '' : `${hm} – `;
}
