/**
 * 0.5.8: the two languages the app writes its messages in. Dutch when
 * Homey is set to Dutch; every other language of Homey gets English.
 *
 * No Homey; the only state is the tone (0.6.10, below).
 */

export type TextLang = 'nl' | 'en';

/** Homey's language as one of the two the app writes. */
export const textLang = (language: unknown): TextLang =>
  language === 'nl' ? 'nl' : 'en';

/**
 * 0.6.7: an error whose words the page may show, in both languages. Its
 * message stays the Dutch text: the log and the codes read from it
 * (`profile-wait.ts`) see what they always saw. The place that shows it
 * takes the language of Homey with `errorIn`.
 */
export class TextError extends Error {
  constructor(
    nl: string,
    readonly en: string
  ) {
    super(nl);
  }
}

/**
 * An error in the language of Homey, worded by `say` (describeError and
 * the like). Any other error than a TextError: as `say` words it.
 */
export const errorIn = (
  error: unknown,
  lang: TextLang,
  say: (error: unknown) => string
): string =>
  say(
    lang === 'en' && error instanceof TextError ? new Error(error.en) : error
  );

/**
 * 0.6.10: the tone of the texts the app makes itself: plain, or playful when
 * the user chose so (app setting `emsTone`, tab Meldingen). One tone for the
 * whole app, kept here; app.ts sets it at the start and when it changes.
 *
 * It only changes words that people read (timeline, push messages, the
 * reasons of the plan). Code never looks in such a text: what has to be found
 * again gets a mark or a code (`message-event.ts`), or is made with `inPlain`.
 *
 * The third tone, short (owner, 31-12-2026), is only for the messages that
 * have words of their own for it (`live-short.ts`); every other text is the
 * plain one then.
 */
export type TextTone = 'plain' | 'fun' | 'short';

export const TONE_KEY = 'emsTone';

/** The stored setting; anything but 'fun' and 'short' is plain. */
export const readTone = (raw: unknown): TextTone =>
  raw === 'fun' || raw === 'short' ? raw : 'plain';

let tone: TextTone = 'plain';

/** Take over the stored setting; true when the tone is another one now. */
export const setTone = (raw: unknown): boolean => {
  const before = tone;
  tone = readTone(raw);
  return tone !== before;
};

export const textTone = (): TextTone => tone;

/**
 * What `make` gives in the plain tone, whatever was chosen: for a text that
 * is kept or that code looks in. Only for work without an await.
 */
export const inPlain = <T>(make: () => T): T => {
  const before = tone;
  tone = 'plain';
  try {
    return make();
  } finally {
    tone = before;
  }
};

/**
 * The playful text when that tone is chosen and there is one, else the plain
 * one. For a text that is not made with `pick` (a table, an `if (lang …)`).
 */
export const toned = (plain: string, fun?: string): string =>
  tone === 'fun' && fun !== undefined ? fun : plain;

/**
 * The Dutch or the English text. 0.6.10: in the playful tone `nlFun` or
 * `enFun`; the plain text of that language where there is none.
 */
export const pick = (
  lang: TextLang,
  nl: string,
  en: string,
  nlFun?: string,
  enFun?: string
): string => (lang === 'en' ? toned(en, enFun) : toned(nl, nlFun));

/**
 * 0.7.0: a message without a time begins with its first word, and that can be
 * a device as the user named it: "droger is klaar" gets its capital ("ijskast"
 * both letters of it). A name like "iRobot" keeps its own letters.
 */
export const firstCapital = (text: string): string =>
  text.replace(/^(?:ij|\p{Ll})(?!\p{Lu})/u, s => s.toUpperCase());

/**
 * The language of a message from the reader of Homey's language. Without a
 * reader (a test, an older caller) Dutch, as the messages were before 0.5.8.
 */
export const messageLang = (language: (() => string) | undefined): TextLang =>
  language === undefined ? 'nl' : textLang(language());
