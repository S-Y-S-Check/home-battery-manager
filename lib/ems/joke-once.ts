/**
 * 0.6.10: the plan message comes up to a few times a day, and its playful
 * sentences are fixed. A joke is told once a day: the second time that day
 * its sentence is in the plain words. The facts are the same in both.
 *
 * Pure: no Homey, no clock. What was said is kept next to the other marks of
 * the messages (`SentState.jokes`), per day.
 */

export interface JokesSaid {
  /** The day it was said, "YYYY-MM-DD". */
  date: string;
  said: string[];
}

const sentencesOf = (text: string): string[] =>
  text.split(/(?<=[.!?]) (?=\S)/).filter(s => s !== '');

/**
 * A sentence by its first words: the numbers in it change all day, and so
 * does "nu" or "dan".
 */
const keyOf = (sentence: string): string =>
  sentence
    .replace(/[\d.,:;–−±€%]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(w => !/^(nu|dan|now|then)$/i.test(w))
    .slice(0, 4)
    .join(' ');

/** What only the playful text says. */
const jokesIn = (fun: string, plain: string): string[] => {
  const facts = new Set(sentencesOf(plain));
  return sentencesOf(fun)
    .filter(s => !facts.has(s))
    .map(keyOf);
};

/** What was said today; nothing of another day, or of a broken value. */
export const saidToday = (
  kept: JokesSaid | null | undefined,
  date: string
): JokesSaid =>
  kept?.date === date && Array.isArray(kept.said)
    ? { date, said: kept.said.filter(k => typeof k === 'string') }
    : { date, said: [] };

/** `fun`, or `plain` when a joke of it was told today; and what is said now. */
export function jokeOnce(
  fun: string,
  plain: string,
  today: JokesSaid
): { text: string; today: JokesSaid } {
  const jokes = jokesIn(fun, plain);
  if (jokes.length === 0) return { text: fun, today };
  if (jokes.some(j => today.said.includes(j))) return { text: plain, today };
  return {
    text: fun,
    today: { ...today, said: [...new Set([...today.said, ...jokes])] },
  };
}
