import { messageHead } from '../app-name';
import type { OrderBase } from '../protocol/brands';
import { orderText } from './live-away';
import { pick, type TextLang } from './text-lang';

/**
 * 0.7.1: the battery followed an order of the app only with the other value of
 * register 3020 (protocol/order-base.ts), in plain words (kind `problem`): the
 * first time, for a day, and on a second day, from then on. The page says it
 * with its own words (settings.command.base_*). Pure.
 */
export function baseText(
  hm: string,
  said: 'day' | 'stays',
  watts: number,
  choice: OrderBase,
  lang: TextLang,
  /** With more than one battery: which one. */
  battery: string | null = null
): string {
  const other = choice === '3' ? '6' : '3';
  const which = battery === null ? '' : ` “${battery}”`;
  const order = orderText(lang, { mode: 'homey', sp: watts }) ?? '';
  const text =
    said === 'day'
      ? pick(
          lang,
          `De accu${which} deed niet wat de app vroeg (${order}). Met register 3020 op ${other} in plaats van ${choice} deed hij het wel. De app gebruikt daarom 24 uur lang ${other} en probeert daarna ${choice} weer. Je hoeft niets te doen.`,
          `The battery${which} did not do what the app asked (${order}). With register 3020 at ${other} instead of ${choice} it did. So the app uses ${other} for 24 hours and then tries ${choice} again. You need not do anything.`,
          `De accu${which} luisterde niet (${order}). Met een ander knopje, register 3020 op ${other} in plaats van ${choice}, deed hij het wel. De app laat dat 24 uur zo en probeert daarna ${choice} weer. Je hoeft niets te doen. 🔧`,
          `The battery${which} was not listening (${order}). With another switch, register 3020 at ${other} instead of ${choice}, it did. The app leaves it like that for 24 hours and then tries ${choice} again. You need not do anything. 🔧`
        )
      : pick(
          lang,
          `Op een tweede dag deed de accu${which} niet wat de app vroeg (${order}) met register 3020 op ${choice}, en wel met ${other}. De app blijft nu ${other} gebruiken, tot er andere firmware in de accu staat. Je hoeft niets te doen.`,
          `On a second day the battery${which} did not do what the app asked (${order}) with register 3020 at ${choice}, and did with ${other}. The app keeps using ${other} now, until the battery has other firmware. You need not do anything.`,
          `Weer luisterde de accu${which} niet (${order}) met register 3020 op ${choice}, en wel met ${other}. De app houdt het nu bij ${other}, tot er andere firmware in de accu staat. Je hoeft niets te doen. 🔧`,
          `Again the battery${which} was not listening (${order}) with register 3020 at ${choice}, and was with ${other}. The app sticks to ${other} now, until the battery has other firmware. You need not do anything. 🔧`
        );
  return `${messageHead(hm, lang)}${text}`;
}
