import { guessReasons } from './price-guess-run';
import { blockReasons, messageReason, type ReasonInput } from './reasons';
import { inPlain, textTone, type TextLang } from './text-lang';

/**
 * 0.6.10: the explanation of one plan, to be told again in the tone of that
 * moment. So another tone shows at once without a new plan run: a run could
 * give the battery its next order a little earlier, and the tone must never
 * do that.
 *
 * Pure but for the tone (text-lang.ts). Keeps only its input, not the run.
 */
export function reasonTeller(i: ReasonInput, lang: TextLang): () => string[] {
  return () => {
    const said = blockReasons(i, lang);
    // Which ones name an amount is read from the plain texts.
    const plain =
      textTone() === 'plain' ? said : inPlain(() => blockReasons(i, lang));
    return guessReasons(said, i, lang, plain);
  };
}

/**
 * 0.6.10: the "why" of the plan message: a question and the reason of the
 * first block that is not self-consumption; null when there is none.
 */
export function planWhy(i: ReasonInput, lang: TextLang): string | null {
  const k = i.blocks.findIndex(b => b.a !== 'SELF');
  if (k < 0) return null;
  const said = i.blocks.map((_, n) =>
    n === k ? messageReason(i, k, lang) : ''
  );
  const plain = inPlain(() => blockReasons(i, lang));
  return guessReasons(said, i, lang, plain)[k]!;
}
