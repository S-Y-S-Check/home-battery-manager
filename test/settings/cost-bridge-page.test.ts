import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DiffSplit } from '../../lib/ems/evaluate';
import { costBridge } from '../../lib/view/cost-bridge';
import { FakeEl, nl, openSettings } from './page-runner';

/**
 * 0.5.4 (idea 1, "Kostenbrug"): "Waar komt dat verschil vandaan?" on
 * Prijzen en kosten and on the cost card of Overzicht (both splitBlock) as
 * a bridge from 0: a verdict above it, a bar per part starting where the
 * one before ended, "Samen" from 0 to the total, the lesson of breaking
 * even, the parts per day, and the old explanation folded away. And the
 * verdict above the bars "Verschil met zonder accu, per dag".
 */

const en = (() => {
  const texts = JSON.parse(
    readFileSync(path.join(__dirname, '../../locales/en.json'), 'utf8')
  ) as Record<string, unknown>;
  return (key: string): string => {
    const v = key
      .split('.')
      .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], texts);
    if (typeof v !== 'string') throw new Error(`no text for ${key}`);
    return v;
  };
})();
const NL = { __: nl };
const EN = { __: en };

/** The text with plain spaces, as it reads. */
const read = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');

const split = (
  standby: number,
  loss: number,
  shift: number,
  sun = 0
): DiffSplit => ({ standby, loss, shift, sun });

/** The owner's ten days of the sketch. */
const TEN = split(3.22, 2.9, 3.75);

function block(
  s: DiffSplit | null,
  total: number,
  days: number,
  homey: object = NL
): FakeEl {
  return openSettings().page.splitBlock(
    homey,
    s,
    total,
    days,
    'costs'
  ) as FakeEl;
}

const rows = (b: FakeEl) =>
  b.querySelectorAll('.br-row').map(r => {
    const bar = r.querySelector('.br-bar');
    const conn = r.querySelector('.br-conn');
    return {
      text: read(r.querySelector('.br-lab')!.textContent),
      cls: bar ? bar.className : null,
      left: bar ? Number(bar.style.left!.replace('%', '')) : null,
      width: bar ? Number(bar.style.width!.replace('%', '')) : null,
      conn: conn ? Number(conn.style.left!.replace('%', '')) : null,
    };
  });

describe('the page carries an exact copy of costBridge', () => {
  it('gives what lib/view/cost-bridge.ts gives, for every kind of split', () => {
    const page = openSettings().page;
    const cases: Array<[unknown, unknown]> = [
      [TEN, 2.37],
      [TEN, undefined],
      [split(0.3, 0.2, 1.2, 0.1), -0.8],
      [split(0.3, 0.2, -0.45), null],
      [split(0.3, -0.02, 0.1), 0.18],
      [split(0, 0, 0, 0), 0],
      [split(0.004, -0.004, 0.0049), 0.004],
      [split(1.47, 1.06, 2.42), 0.12],
      [split(0.1, 0.1, 0.2, 0.9), NaN],
      [null, 1],
      [{ standby: 1, loss: 1 }, 1],
      [{ ...TEN, shift: '1' }, 1],
    ];
    // And many made-up ones, positive and negative.
    let seed = 7;
    const rnd = (): number => {
      seed = (seed * 16807) % 2147483647;
      return Math.round(((seed / 2147483647) * 8 - 3) * 1000) / 1000;
    };
    for (let k = 0; k < 200; k++) {
      cases.push([
        split(rnd(), rnd() / 4, rnd(), k % 3 ? 0 : rnd() / 5),
        rnd(),
      ]);
    }
    for (const [s, t] of cases) {
      const fromPage = JSON.parse(JSON.stringify(page.costBridge(s, t)));
      const fromLib = JSON.parse(
        JSON.stringify(costBridge(s as DiffSplit, t as number))
      );
      expect(fromPage).toEqual(fromLib);
    }
  });
});

describe('splitBlock: the bridge from “no battery” to the meter', () => {
  it('the ten days of the sketch: verdict, steps, "Samen", lesson, per day', () => {
    const b = block(TEN, 2.37, 10);
    expect(read(b.querySelector('h4')!.textContent)).toBe(
      'Waar komt dat verschil vandaan?'
    );
    const verdict = b.querySelector('.br-verdict')!;
    expect(read(verdict.textContent)).toBe(
      'Over 10 getelde dagen kostte de accu je € 2,37 (€ 0,24 per dag), vooral door de stand-by.'
    );
    // The amount in the red of "dearer".
    expect(verdict.querySelector('.bad')!.textContent).toContain('2,37');
    const r = rows(b);
    expect(r.map(x => x.text)).toEqual([
      'Stand-by van de accu+€ 3,22 kost',
      'Verlies bij laden en ontladen+€ 2,90 kost',
      'Van goedkope naar dure uren verschoven−€ 3,75 levert op',
      'Totaal vergeleken met geen accu+€ 2,37 duurder',
    ]);
    // Red costs, green earns; each step starts where the one before ended.
    expect(r.map(x => x.cls)).toEqual([
      'br-bar cost-bad',
      'br-bar cost-bad',
      'br-bar cost-good',
      'br-bar cost-bad',
    ]);
    const at = (v: number): number => (v / 6.12) * 100;
    expect(r[0]!.left).toBeCloseTo(0, 6);
    expect(r[0]!.width).toBeCloseTo(at(3.22), 6);
    expect(r[1]!.left).toBeCloseTo(at(3.22), 6);
    expect(r[1]!.width).toBeCloseTo(at(2.9), 6);
    expect(r[2]!.left).toBeCloseTo(at(2.37), 6);
    expect(r[2]!.width).toBeCloseTo(at(3.75), 6);
    expect(r[3]!.left).toBeCloseTo(0, 6);
    expect(r[3]!.width).toBeCloseTo(at(2.37), 6);
    // Thin lines from the end of one step to the next, and to "Samen".
    expect(r.map(x => x.conn)).toEqual([
      null,
      expect.closeTo(at(3.22), 6),
      expect.closeTo(100, 6),
      expect.closeTo(at(2.37), 6),
    ]);
    expect(b.querySelector('.br-sum')).not.toBeNull();
    // The dashed line "zonder accu" at 0, here the left edge.
    expect(b.querySelector('.br-zero')!.style.left).toBe('0%');
    expect(read(b.querySelector('.br-cap')!.textContent)).toBe('zonder accu');
    expect(read(b.querySelector('.br-even')!.textContent)).toBe(
      'Om quitte te spelen moest het verschuiven € 6,12 opleveren. Het leverde € 3,75 op (61 %).'
    );
    expect(
      b.querySelector('.br-prog')!.querySelector('span')!.style.width
    ).toBe('61%');
    const t = read(b.textContent);
    expect(t).toContain(
      'per dag: stand-by +€ 0,32 · verlies +€ 0,29 · verschuiven −€ 0,38'
    );
    // The old explanation, folded away under "Hoe rekent de app?".
    const fold = b.querySelector('details')!;
    expect(read(fold.querySelector('summary')!.textContent)).toBe(
      'Hoe rekent de app?'
    );
    expect(read(fold.textContent)).toContain(nl('settings.cost.split_note'));
    expect(fold.open).toBe(false);
  });

  it('the fold remembers that it was open, per place', () => {
    const s = openSettings();
    const first = s.page.splitBlock(NL, TEN, 2.37, 10, 'ov') as FakeEl;
    const fold = first.querySelector('details')!;
    fold.open = true;
    fold.fire('toggle');
    const again = s.page.splitBlock(NL, TEN, 2.37, 10, 'ov') as FakeEl;
    expect(again.querySelector('details')!.open).toBe(true);
    const other = s.page.splitBlock(NL, TEN, 2.37, 10, 'costs') as FakeEl;
    expect(other.querySelector('details')!.open).toBe(false);
  });

  it('a battery that saved money: green "Samen" to the left of the line, no lesson', () => {
    const b = block(split(0.3, 0.2, 1.2, 0.1), -0.8, 7);
    expect(read(b.querySelector('.br-verdict')!.textContent)).toBe(
      'Over 7 getelde dagen leverde de accu je € 0,80 op (€ 0,11 per dag), vooral door het verschuiven tussen goedkope en dure uren.'
    );
    expect(b.querySelector('.br-verdict')!.querySelector('.ok')).not.toBeNull();
    const r = rows(b);
    expect(r.map(x => x.text)).toEqual([
      'Stand-by van de accu+€ 0,30 kost',
      'Verlies bij laden en ontladen+€ 0,20 kost',
      'Van goedkope naar dure uren verschoven−€ 1,20 levert op',
      'Eigen zon bewaard in plaats van teruggeleverd−€ 0,10 levert op',
      'Totaal vergeleken met geen accu−€ 0,80 goedkoper',
    ]);
    // 0 sits at 0,8 of the 1,3 between −0,8 and +0,5.
    const zero = (0.8 / 1.3) * 100;
    expect(
      Number(b.querySelector('.br-zero')!.style.left!.slice(0, -1))
    ).toBeCloseTo(zero, 6);
    expect(r[4]!.cls).toBe('br-bar cost-good');
    expect(r[4]!.left).toBeCloseTo(0, 6);
    expect(r[4]!.width).toBeCloseTo(zero, 6);
    expect(b.querySelector('.br-even')).toBeNull();
  });

  it('shifting that cost money is a red step with its own words', () => {
    const b = block(split(0.3, 0.2, -0.45), 0.95, 3);
    const r = rows(b);
    expect(r[2]).toMatchObject({
      text: 'Verschoven, maar duurder geladen dan gebruikt+€ 0,45 kost',
      cls: 'br-bar cost-bad',
    });
    // Not the stand-by (0,30) or the loss (0,20): the shift (0,45) weighs most.
    expect(read(b.querySelector('.br-verdict')!.textContent)).toBe(
      'Over 3 getelde dagen kostte de accu je € 0,95 (€ 0,32 per dag), vooral door het verschuiven tussen goedkope en dure uren.'
    );
    expect(b.querySelector('.br-even')).toBeNull();
  });

  it('all zero: the verdict, no bars, the fold', () => {
    const b = block(split(0, 0, 0, 0), 0, 7);
    expect(read(b.querySelector('.br-verdict')!.textContent)).toBe(
      'Over 7 getelde dagen kostte de accu je per saldo niets.'
    );
    expect(b.querySelector('.br')).toBeNull();
    expect(read(b.textContent)).not.toContain('per dag:');
    expect(b.querySelector('details')).not.toBeNull();
  });

  it('no split yet: the old line that it comes within the hour', () => {
    const b = block(null, 1.2, 7);
    expect(read(b.textContent)).toBe(
      'Waar komt dat verschil vandaan?' + nl('settings.cost.split_wait')
    );
  });

  it('one day (Overzicht, "Gisteren"): "Deze dag", no line per day', () => {
    const b = block(split(0.31, 0.12, 0.01), 0.42, 1);
    expect(read(b.querySelector('.br-verdict')!.textContent)).toBe(
      'Deze dag kostte de accu je € 0,42, vooral door de stand-by.'
    );
    expect(read(b.textContent)).not.toContain('per dag:');
    const gain = block(split(0.4, 0.33, 1.04), -0.31, 1);
    expect(read(gain.querySelector('.br-verdict')!.textContent)).toBe(
      'Deze dag leverde de accu je € 0,31 op, vooral door het verschuiven tussen goedkope en dure uren.'
    );
    // A loss of a little below 0 (the meters): a short green step.
    const meter = rows(block(split(0.3, -0.02, 0.1), 0.18, 1));
    expect(meter[1]).toMatchObject({
      text: 'Verlies bij laden en ontladen−€ 0,02 levert op',
      cls: 'br-bar cost-good',
    });
  });

  it('in English', () => {
    const b = block(TEN, 2.37, 10, EN);
    const t = read(b.textContent);
    expect(t).toContain(
      'Over 10 counted days the battery cost you € 2,37 (€ 0,24 a day), mainly because of the stand-by.'
    );
    expect(t).toContain('no battery');
    expect(t).toContain("The battery's stand-by+€ 3,22 costs");
    // 0.6.0: English says "expensive", not "dear" (wording changed on purpose).
    expect(t).toContain('Shifted from cheap to expensive hours−€ 3,75 earns');
    expect(t).toContain('Total versus no battery+€ 2,37 more expensive');
    expect(t).toContain(
      'To break even, shifting had to earn € 6,12. It earned € 3,75 (61 %).'
    );
    expect(t).toContain(
      'per day: stand-by +€ 0,32 · loss +€ 0,29 · shifting −€ 0,38'
    );
    expect(t).toContain('How does the app work this out?');
  });
});

describe('the verdict above "Verschil met zonder accu, per dag"', () => {
  const day = (date: string, diff: number, s: DiffSplit | null = null) => ({
    date,
    quarters: 96,
    planned: 96,
    measured: { net: 3 + diff, cost: 3 + diff, socEnd: 30 },
    none: { cost: 3 },
    houseKwh: 9,
    split: s,
  });

  it('the numbers of the line under the bars and of the bridge (14 days)', () => {
    const page = openSettings().page;
    const rc = {
      span: 14,
      days: 10,
      cheaper: 2,
      dearer: 8,
      measured: 32.37,
      none: 30,
      split: TEN,
    };
    const v = page.diffVerdict(NL, { report: { recent: { d14: rc } } }, []);
    expect(read(v.textContent)).toBe(
      'Laatste 14 dagen: op 2 goedkoper, op 8 duurder (10 dagen geteld); vooral de stand-by kost geld.'
    );
    const gain = page.diffVerdict(
      EN,
      {
        report: {
          recent: {
            d14: {
              ...rc,
              cheaper: 7,
              dearer: 3,
              measured: 29.2,
              split: split(0.3, 0.2, 1.3),
            },
          },
        },
      },
      []
    );
    expect(read(gain.textContent)).toBe(
      'Last 14 days: cheaper on 7, more expensive on 3 (10 days counted); shifting between cheap and expensive hours earns the most.'
    );
    // All of them the same way, and a day that cost the same.
    const ways = (over: object): string =>
      read(
        (
          page.diffVerdict(
            NL,
            { report: { recent: { d14: { ...rc, split: null, ...over } } } },
            []
          ) as FakeEl
        ).textContent
      );
    expect(ways({ cheaper: 10, dearer: 0 })).toBe(
      'Laatste 14 dagen: alle 10 getelde dagen goedkoper.'
    );
    expect(ways({ days: 14, cheaper: 5, dearer: 8 })).toBe(
      'Laatste 14 dagen: op 5 goedkoper, op 8 duurder, op 1 gelijk.'
    );
    // Without the parts: only the count.
    const bare = page.diffVerdict(
      NL,
      { report: { recent: { d14: { ...rc, split: null } } } },
      []
    );
    expect(read(bare.textContent)).toBe(
      'Laatste 14 dagen: op 2 goedkoper, op 8 duurder (10 dagen geteld).'
    );
  });

  it('without the 14 days: the complete days of the bars themselves', () => {
    const page = openSettings().page;
    const s = split(0.3, 0.1, 0.05);
    const days = [
      day('2026-12-10', 0.35, s),
      day('2026-12-11', -0.2, split(0.3, 0.1, 0.6)),
      day('2026-12-12', 0.35, s),
      // Half a day: a light bar, not counted.
      { ...day('2026-12-13', -1, s), quarters: 40, planned: 40 },
    ];
    const v = page.diffVerdict(NL, { report: {} }, days);
    expect(read(v.textContent)).toBe(
      '1 van de 3 dagen goedkoper; vooral de stand-by kost geld.'
    );
    // One day says nothing in a sentence; a day without parts: the count.
    expect(page.diffVerdict(NL, { report: {} }, days.slice(0, 1))).toBeNull();
    const noSplit = page.diffVerdict(NL, { report: {} }, [
      day('2026-12-10', 0.35),
      day('2026-12-11', -0.2, s),
    ]);
    expect(read(noSplit.textContent)).toBe(
      '1 van de 2 dagen goedkoper dan zonder accu.'
    );
  });

  it('stands right under the heading, above the bars', () => {
    const s = openSettings();
    const box = new FakeEl('div');
    const days = [day('2026-12-10', 0.35, TEN), day('2026-12-11', -0.2, TEN)];
    s.page.renderDiff(
      NL,
      box,
      {
        report: {
          recent: {
            d14: {
              days: 2,
              span: 14,
              cheaper: 1,
              dearer: 1,
              measured: 6.15,
              none: 6,
              split: split(0.6, 0.2, 0.65),
            },
          },
        },
      },
      days
    );
    const kids = box.children.filter((c): c is FakeEl => c instanceof FakeEl);
    expect(kids[0]!.tag).toBe('h4');
    expect(read(kids[1]!.textContent)).toBe(
      'Laatste 14 dagen: op 1 goedkoper, op 1 duurder (2 dagen geteld); vooral de stand-by kost geld.'
    );
    expect(kids[2]!.className).toBe('chart');
  });
});
