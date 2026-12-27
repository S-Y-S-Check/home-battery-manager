import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openSettings, type FakeEl } from './page-runner';

/**
 * 0.6.0: at phone width (375 px) three tables were wider than the page and
 * scrolled sideways: the weather on tab Zon en weer, "Alle cijfers" and the
 * cost of the power from the battery on tab Prijzen en kosten. The two
 * with money become a block per row (tableStack, class tbl-stack), the
 * weather keeps its columns within the page (tbl-fit). Where each table
 * gets its class is tested with its tab (page.test.ts,
 * page-dot-rows.test.ts, page-symbols-more.test.ts); here the helper and
 * the styles.
 */

const html = readFileSync(
  path.join(__dirname, '../../settings/index.html'),
  'utf8'
);
/** The style rules inside the phone block that holds tbl-stack. */
const phone = ((): string => {
  const at = html.indexOf('table.tbl-stack {');
  const from = html.lastIndexOf('@media (max-width: 700px) {', at);
  const to = html.indexOf('\n      }\n', at);
  return html.slice(from, to);
})();
const rule = (selector: string): string => {
  const at = phone.indexOf(selector + ' {');
  if (at < 0) throw new Error('no rule ' + selector);
  return phone.slice(at, phone.indexOf('}', at)).replace(/\s+/g, ' ');
};

describe('tables that fit a phone', () => {
  it('tableStack names every number after its column', () => {
    const page = openSettings().page;
    const table = page.tableStack(
      page.table([
        ['Dag', 'Uit de accu', 'Kostte'],
        ['zo 20-12', '1,2 kWh', '€ 0,31'],
        ['Samen', '1,2 kWh', '€ 0,31'],
      ])
    ) as FakeEl;
    expect(table.className).toBe('tbl-stack');
    const rows = table.children as FakeEl[];
    // The names of the columns themselves get no label.
    expect(
      (rows[0]!.children as FakeEl[]).map(c => c.attrs['data-label'])
    ).toEqual([undefined, undefined, undefined]);
    for (const row of rows.slice(1)) {
      expect(
        (row.children as FakeEl[]).map(c => c.attrs['data-label'])
      ).toEqual([undefined, 'Uit de accu', 'Kostte']);
    }
  });

  it('under 700 px a row of tbl-stack is a block of two columns', () => {
    expect(phone.startsWith('@media (max-width: 700px) {')).toBe(true);
    expect(rule('table.tbl-stack tr')).toContain(
      'grid-template-columns: repeat(2, minmax(0, 1fr))'
    );
    // The first cell (the day) on a line of its own.
    expect(rule('table.tbl-stack th')).toContain('grid-column: 1 / -1');
    // The name of the column above each number, the row of names away.
    expect(rule('table.tbl-stack td::before')).toContain(
      'content: attr(data-label)'
    );
    expect(rule('table.tbl-stack tr:first-child')).toContain('display: none');
    // No sideways scrolling, and a cell can shrink.
    expect(rule('table.tbl-stack')).toContain('overflow-x: visible');
    expect(rule('table.tbl-stack td,\n        table.tbl-stack th')).toContain(
      'min-width: 0'
    );
  });

  it('under 700 px tbl-fit never grows wider than the page', () => {
    const fit = rule('table.tbl-fit');
    expect(fit).toContain('table-layout: fixed');
    expect(fit).toContain('width: 100%');
    expect(rule('table.tbl-fit td,\n        table.tbl-fit th')).toContain(
      'overflow-wrap: anywhere !important'
    );
    // Of the weather the day, the clouds and the rain keep their words whole;
    // the kind of weather and the temperatures share the rest.
    expect(rule('table.tbl-fit.wx-tbl')).toContain('table-layout: auto');
    expect(
      rule('table.wx-tbl tr > :is(:nth-child(1), :nth-child(4), :nth-child(5))')
    ).toContain('white-space: nowrap');
  });
});
