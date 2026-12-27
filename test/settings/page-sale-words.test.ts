import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Action } from '../../lib/ems/evaluate';
import { paperText, SALE_HOW } from '../../lib/ems/exec-paper';
import { toldText } from '../../lib/ems/shadow';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.5.0: the comparisons on tab Plan ("App tegen wat de accu
 * deed" and the execution on paper) call a sale to the grid "verkopen aan
 * het net (800 W)" / "selling to the grid (800 W)", as the widgets do; the
 * weekly schedule's discharge stays "ontladen 800 W". The words the app
 * sends (Dutch) are shown in the language of the page; in Dutch exactly as
 * before.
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

/** Every text the app can send for the comparisons. */
function appTexts(): string[] {
  const base = { q: 0, a: 'D800', why: 'Q' as const };
  const acts: Action[] = [
    { kind: 'SELF' },
    { kind: 'HOLD' },
    { kind: 'CHARGE', w: 1250 },
    { kind: 'DISCHARGE', w: 750 },
  ];
  return [
    paperText({ ...base, m: 'D', sp: 0 }).text,
    paperText({ ...base, m: 'H', sp: 0 }).text,
    paperText({ ...base, m: 'H', sp: 1840 }).text,
    paperText({ ...base, m: 'H', sp: -1100 }).text,
    paperText({ ...base, m: 'H', sp: -800, how: SALE_HOW }).text,
    ...acts.map(a => toldText(a)!.text),
    toldText({ kind: 'DISCHARGE', w: 750 }, true)!.text,
  ];
}

describe('the words of the comparison in the language of the page', () => {
  it('Dutch: what the app sends, with a point in the thousands', () => {
    const s = openSettings();
    for (const text of appTexts()) {
      expect(s.page.cmpWords(NL, text), text).toBe(
        text.replace(/(\d)(\d{3}) W/, '$1.$2 W')
      );
    }
  });

  it('English: every word translated, the power kept', () => {
    const s = openSettings();
    s.page.NUM_EN = true;
    expect(appTexts().map(t => s.page.cmpWords(EN, t))).toEqual([
      'self-consumption',
      'hold',
      'charging 1,840 W',
      'discharging 1,100 W',
      'selling to the grid (800 W)',
      'self-consumption',
      'hold',
      'charging 1,250 W',
      'discharging 750 W',
      'selling to the grid (750 W)',
    ]);
  });

  it('anything else is shown as it came; nothing is no text', () => {
    const s = openSettings();
    expect(s.page.cmpWords(EN, 'iets anders')).toBe('iets anders');
    expect(s.page.cmpWords(EN, 'verkopen aan het net 800 W')).toBe(
      'verkopen aan het net 800 W'
    );
    expect(s.page.cmpWords(EN, null)).toBe('');
    expect(s.page.cmpWords(EN, undefined)).toBe('');
  });
});

describe('codeWords: a plan code', () => {
  it('a D<watt> the plan sold with is a sale; else a discharge as before', () => {
    const s = openSettings();
    // Both sides of a comparison name one thing with one word.
    expect(s.page.codeWords(NL, 'SELF')).toBe(
      s.page.cmpWords(NL, 'zelfconsumptie')
    );
    expect(s.page.codeWords(NL, 'D800', true)).toBe(
      'verkopen aan het net (800 W)'
    );
    s.page.NUM_EN = true;
    expect(s.page.codeWords(EN, 'D1100', true)).toBe(
      'selling to the grid (1,100 W)'
    );
    expect(s.page.codeWords(NL, 'D800')).toBe('ontladen 800 W');
    expect(s.page.codeWords(NL, 'D800', false)).toBe('ontladen 800 W');
    // Only a D<watt> can sell.
    for (const code of ['SELF', 'HOLD', 'G1200', 'X']) {
      expect(s.page.codeWords(NL, code, true), code).toBe(
        s.page.codeWords(NL, code)
      );
    }
  });
});

const NBSP = String.fromCharCode(160);
const read = (x: string): string => x.split(NBSP).join(' ');
const items = (box: FakeEl): string[] =>
  box.querySelectorAll('li').map(li => read(li.textContent));

describe('the execution on paper: the differences', () => {
  const days = [
    {
      date: '2026-12-21',
      quarters: 3,
      same: 1,
      sameW: 1,
      appChanges: 1,
      actualChanges: 0,
      appSwitches: 1,
      actualSwitches: 0,
      appWriteRuns: 2,
      nets: { O: 0, F: 0, Z: 0 },
      differences: [
        {
          t: 1,
          hm: '17:00',
          app: 'verkopen aan het net (800 W)',
          why: 'Q',
          done: 'zelfconsumptie',
          same: false,
          sameW: false,
        },
        {
          t: 2,
          hm: '17:15',
          app: 'ontladen 800 W',
          why: 'Q',
          done: 'bewaren',
          same: false,
          sameW: false,
        },
      ],
    },
  ];
  const list = (homey: object): string[] => {
    const s = openSettings();
    const box = s.page.el('div') as FakeEl;
    s.page.renderPaper(homey, box, null, days);
    return items(box);
  };

  it('Dutch as the app says it', () => {
    expect(list(NL)).toEqual([
      '17:00 verkopen aan het net (800 W) (Q) / zelfconsumptie',
      '17:15 ontladen 800 W (Q) / bewaren',
    ]);
  });

  it('English', () => {
    expect(list(EN)).toEqual([
      '17:00 selling to the grid (800 W) (Q) / self-consumption',
      '17:15 discharging 800 W (Q) / hold',
    ]);
  });
});

describe('“App tegen wat de accu deed” on tab Plan', () => {
  const NOW = new Date(2026, 11, 21, 19, 5).getTime();
  const status = {
    lastRunAt: NOW - 60_000,
    last: { a0: 'SELF', soc0: 50, soc: 50, n: 1, blocks: '' },
    plan: {
      rows: [{ t: NOW - 300_000, a: 'SELF', soc: 50, p: 0.3, rw: 0, dw: 0 }],
    },
    steer: { mode: 'shadow' },
  };
  const report = {
    compare: [
      {
        date: '2026-12-21',
        quarters: 3,
        same: 0,
        differences: [
          {
            t: 1,
            hm: '17:00',
            app: 'D800',
            sale: 1,
            done: 'zelfconsumptie',
            same: false,
          },
          {
            t: 2,
            hm: '17:15',
            app: 'D800',
            done: 'zelfconsumptie',
            same: false,
          },
          {
            t: 3,
            hm: '17:30',
            app: 'HOLD',
            done: 'verkopen aan het net (750 W)',
            same: false,
          },
        ],
      },
    ],
  };
  const list = (homey: { __: (k: string) => string }): string[] => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(homey, { status, report });
    const title = homey.__('settings.shadow.compare');
    const fold = s
      .byId('planMore')
      .querySelectorAll('details')
      .find(d => d.querySelectorAll('h4').some(h => h.textContent === title));
    expect(fold).toBeDefined();
    return items(fold!);
  };

  it("Dutch: the sale in its own words, the schedule's discharge as before", () => {
    expect(list(NL)).toEqual([
      '17:00 verkopen aan het net (800 W) / zelfconsumptie',
      '17:15 ontladen 800 W / zelfconsumptie',
      '17:30 bewaren / verkopen aan het net (750 W)',
    ]);
  });

  it('English', () => {
    expect(list(EN)).toEqual([
      '17:00 selling to the grid (800 W) / self-consumption',
      '17:15 discharge 800 W / self-consumption',
      '17:30 hold / selling to the grid (750 W)',
    ]);
  });
});

describe('the texts', () => {
  it('both languages have the same words, each with its power', () => {
    const keys = ['self', 'hold', 'charge', 'dis', 'sale'];
    for (const k of keys) {
      const key = `settings.sale_text.${k}`;
      const power = ['charge', 'dis', 'sale'].includes(k);
      expect(nl(key).includes('{w}'), key).toBe(power);
      expect(en(key).includes('{w}'), key).toBe(power);
    }
    expect(nl('settings.sale_text.sale')).toBe('verkopen aan het net ({w} W)');
    expect(en('settings.sale_text.sale')).toBe('selling to the grid ({w} W)');
  });
});
