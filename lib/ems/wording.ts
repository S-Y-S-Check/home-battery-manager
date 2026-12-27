import { WORDINGS, type Slot } from './wordings';
import { textTone, type TextLang } from './text-lang';

/**
 * 0.6.11 (owner, 24-12-2026): the messages came with the same sentences up to
 * five times a day. Each part of a message now has a few wordings that say
 * the same thing (`wordings.ts`). The app takes the one it used longest ago,
 * and keeps that over a restart, so a sentence does not come back the same
 * day as long as there are other ones left. That is counted per list (a part
 * in one language and one tone): the lists that turn together (`TOGETHER`)
 * are not all as long, and the tone or the language can change halfway a day.
 *
 * Words only: what a message says and when it is sent does not change, and
 * nothing here can stop the steering (a failure gives the usual sentence).
 */

/**
 * One part of a message. `usual`: the sentence as it always was, filled in;
 * it is the first wording. `values`: what stands between { } in the others.
 */
export type Tell = (
  slot: Slot,
  lang: TextLang,
  usual: string,
  values?: Readonly<Record<string, string>>
) => string;

/** Always the usual sentence: for the page, an example and most tests. */
export const usualWords: Tell = (_slot, _lang, usual) => usual;

/** The meta table of the database, as far as this needs it. */
export interface MetaStore {
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
}

export const WORDS_META = 'saidWords';

/** Per slot the wordings by number, the last one used first; 0 = the usual. */
type Said = Record<string, number[]>;

/** The same per list, of one day only ("YYYY-MM-DD"). */
interface Today {
  date: string;
  said: Said;
}

/** Where the day is kept, next to the slots. */
const TODAY = 'today';

/**
 * Parts with the same words in them turn together: after "Genoeg gespaard: de
 * accu springt nu weer bij …" not "De accu springt nu weer bij …" as well.
 */
const TOGETHER: Partial<Record<Slot, string>> = {
  'live.self_after_hold': 'live.self',
  'live.hold_after_sale': 'live.hold',
  'live.hold_short': 'live.hold',
  'live.house_was_self': 'live.house',
  'live.pause_charge': 'live.was_charge',
  'live.supply_after_charge': 'live.supply',
  'group.stop': 'group.cap',
  'advice.now_gain': 'advice.now',
  'advice.now_plain': 'advice.now',
};

/**
 * The number to use now: one this list did not say today; of those one never
 * used, else the one used longest ago. All of them said today: the first one.
 */
export function nextWording(
  said: readonly number[],
  count: number,
  today: readonly number[] = []
): number {
  const free = Array.from({ length: count }, (_, i) => i).filter(
    i => !today.includes(i)
  );
  if (free.length === 0) return today.filter(i => i < count).at(-1) ?? 0;
  return (
    free.find(i => !said.includes(i)) ??
    said.filter(i => free.includes(i)).at(-1) ??
    0
  );
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;

/** The parts and their numbers in a kept value; anything else is dropped. */
const listsIn = (v: unknown): Map<string, number[]> => {
  const out = new Map<string, number[]>();
  if (!isObject(v)) return out;
  for (const [key, list] of Object.entries(v)) {
    const [slot = ''] = key.split(' ');
    if (!Object.hasOwn(WORDINGS, slot) || !Array.isArray(list)) continue;
    const nrs = list.filter(
      (x): x is number => Number.isInteger(x) && x >= 0 && x < 20
    );
    out.set(key, [...new Set(nrs)]);
  }
  return out;
};

const readKept = (raw: string | null): unknown => {
  try {
    return JSON.parse(raw ?? 'null') as unknown;
  } catch {
    return null; // a broken value: begin again
  }
};

/** `now` was said after what is in `kept`. */
const behind = (now: Said, kept: Map<string, number[]>): void => {
  for (const [key, list] of kept) {
    const last = now[key] ?? [];
    now[key] = [...last, ...list.filter(i => !last.includes(i))];
  }
};

/** This number is the last one used now. */
const use = (said: Said, key: string, nr: number): void => {
  said[key] = [nr, ...(said[key] ?? []).filter(x => x !== nr)];
};

export class Wordings {
  private said: Said = {};
  private today: Today = { date: '', said: {} };
  private read = false;
  private changed = false;

  /** `day`: the date now, as the user's clock has it. */
  constructor(
    private readonly store: () => MetaStore | null,
    private readonly day: () => string = () => ''
  ) {}

  /**
   * Makes one message, and keeps which words it used. `later`: the caller
   * does the keeping (`keep`), after an order for the battery that must not
   * wait for the database.
   */
  message<T>(make: (tell: Tell) => T, later = false): T {
    this.load();
    try {
      return make(this.tell);
    } finally {
      if (!later) this.keep();
    }
  }

  /** Never throws: a message is made on the way to an order. */
  private readonly tell: Tell = (slot, lang, usual, values = {}) => {
    try {
      return this.choose(slot, lang, usual, values);
    } catch {
      return usual;
    }
  };

  private choose(
    slot: Slot,
    lang: TextLang,
    usual: string,
    values: Readonly<Record<string, string>>
  ): string {
    const fun = textTone() === 'fun';
    const name = lang === 'en' ? (fun ? 'enFun' : 'en') : fun ? 'nlFun' : 'nl';
    const list = WORDINGS[slot][name];
    if (list.length === 0) return usual;
    const date = this.day();
    if (this.today.date !== date) this.today = { date, said: {} };
    const key = TOGETHER[slot] ?? slot;
    const own = `${slot} ${name}`;
    const nr = nextWording(
      this.said[key] ?? [],
      list.length + 1,
      this.today.said[own]
    );
    use(this.said, key, nr);
    use(this.today.said, own, nr);
    this.changed = true;
    if (nr === 0) return usual;
    // A value the caller did not give: better the usual sentence.
    let whole = true;
    const text = list[nr - 1]!.replace(/\{(\w+)\}/g, (hole, v: string) => {
      if (values[v] === undefined) whole = false;
      return values[v] ?? hole;
    });
    return whole ? text : usual;
  }

  /** Once, as soon as the database is open. */
  private load(): void {
    if (this.read) return;
    try {
      const store = this.store();
      if (store === null) return;
      const kept = readKept(store.getMeta(WORDS_META));
      this.read = true;
      // What was said before the database was open is the newest.
      behind(this.said, listsIn(kept));
      const day = isObject(kept) ? kept[TODAY] : null;
      if (!isObject(day) || typeof day.date !== 'string') return;
      if (this.today.date === '') this.today.date = day.date;
      if (this.today.date === day.date) {
        behind(this.today.said, listsIn(day.said));
      }
    } catch {
      // next time
    }
  }

  /** Never throws: without the database it goes on in memory. */
  keep(): void {
    // Not before the kept words were read: this would write over them.
    if (!this.changed || !this.read) return;
    try {
      const store = this.store();
      if (store === null) return;
      store.setMeta(
        WORDS_META,
        JSON.stringify({ ...this.said, [TODAY]: this.today })
      );
      this.changed = false;
    } catch {
      // the next message tries again
    }
  }
}
