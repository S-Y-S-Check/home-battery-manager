import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { feedInUse, FEED_IN_PRESETS } from '../../lib/ems/feed-in';
import { FakeNode } from '../widgets/page-runner';

/**
 * 0.4.27: functions of the settings page (settings/index.html), taken out of
 * its script and run on their own.
 */

const html = readFileSync('settings/index.html', 'utf8');
const part = (name: string): string => {
  const from = html.indexOf(`      function ${name}(`);
  const to = html.indexOf('\n      }\n', from);
  expect(from).toBeGreaterThan(0);
  return html.slice(from, to + 9);
};
/** What the page made, back from its own realm. */
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

describe('Inzicht, Apparaten: "Ik zet hem klaar voor …"', () => {
  const buttons = (altMs: number | null, startMs: number): string[] => {
    const made: string[] = [];
    const applPlanned = runInNewContext(`${part('applPlanned')}applPlanned`, {
      applFill: (s: string, map: { hm?: string }) => `${s} ${map.hm ?? ''}`,
      hhmm: (ms: number) => new Date(ms).toISOString().slice(11, 16),
      el: (tag: string, text?: string) => {
        if (tag === 'button') made.push(String(text));
        return {
          childNodes: made,
          appendChild: () => undefined,
          addEventListener: () => undefined,
        };
      },
    }) as (homey: unknown, card: unknown, v: unknown) => boolean;
    applPlanned({ __: (k: string) => k }, new FakeNode('div'), {
      id: 'dw',
      advice: { startMs },
      group: altMs === null ? null : { alt: { startMs: altMs } },
    });
    return made;
  };

  it('offers the same start only once', () => {
    const at = Math.ceil(Date.now() / 900_000) * 900_000 + 4 * 900_000;
    expect(buttons(at, at)).toHaveLength(1);
    expect(buttons(null, at)).toHaveLength(1);
    expect(buttons(at + 900_000, at)).toHaveLength(2);
  });
});

describe('tab Prijzen: the saved supplier again in the calculator', () => {
  // As the page: the markup field in € per kWh with or without VAT.
  const reopen = (choice: unknown, before: { markup: string }) =>
    plain(
      runInNewContext(
        `var NUM_EN = false;
         var FI_MAX = { fee: 1, bonusPct: 200, salesFee: 1, bonusCap: 10, yearKwh: 1000000 };
         ${['numDec', 'numOf', 'fiComma', 'fiRule', 'fiDiffers', 'fiTakeSaved'].map(part).join('')}
         fiTakeSaved();
         phState.buyFee = Math.round((numOf(phState.markup) / (phState.incl === 'incl' ? 1.21 : 1)) * 1e4) / 1e4;
         ({ differs: fiDiffers(fiRule(preset), feedIn.rule), markup: phState.markup, incl: phState.incl })`,
        {
          preset: plain(FEED_IN_PRESETS.find(p => p.id === 'other')),
          feedIn: plain({ choice, rule: feedInUse(choice)!.rule }),
          phState: {
            supplier: 'other',
            ov: {},
            incl: 'incl',
            ...before,
          },
        }
      ) as { differs: string[]; markup: string; incl: string }
    );

  it('with the legal minimum: nothing has changed on reopening', () => {
    const choice = {
      supplier: 'other',
      overrides: { floor: 'before', buyFee: 0.0248, fee: 0.01 },
    };
    expect(reopen(choice, { markup: '0,02' })).toEqual({
      differs: [],
      markup: '0,0248',
      incl: 'excl',
    });
  });

  it('without it the markup field stays as it is', () => {
    const choice = { supplier: 'other', overrides: { fee: 0.01 } };
    expect(reopen(choice, { markup: '0,02' })).toEqual({
      differs: [],
      markup: '0,02',
      incl: 'incl',
    });
  });
});
