import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  Accumulator,
  periodOf,
  type ReportData,
  type ReportEval,
  type ReportTotals,
} from '../../lib/report/period';
import { APP_NAME } from '../../lib/app-name';
import type { ReportDay } from '../../lib/report/day';
import { FakeEl } from './page-runner';

/** 0.6.2: settings/report.js on its own, with the texts of the app. */

const root = path.join(__dirname, '../..');
export type Lang = 'nl' | 'en';
/** [tag, attributes, ...kids]; a kid may be left out (null). */
export type Tree = [string, Record<string, string | number>, ...Kid[]];
export type Kid = Tree | string | null | undefined;

export interface Report {
  strict: boolean;
  css: string;
  tree(
    data: ReportData,
    words: Words,
    fmt: object,
    o: { narrow: boolean }
  ): Tree;
  toHtml(tree: Kid): string;
  toText(tree: Kid): string;
  toDom(tree: Kid, doc: object): FakeEl;
  doc(data: ReportData, words: Words, fmt: object, lang: Lang): string;
  title(data: ReportData, words: Words): string;
  slices(
    parts: Array<{ key: string; v: number }>
  ): Array<{ key: string; from: number; to: number }>;
}
type Words = (key: string) => string;

export const texts = (lang: Lang): Record<string, string> =>
  (
    JSON.parse(
      readFileSync(path.join(root, `locales/${lang}.json`), 'utf8')
    ) as { settings: { report: Record<string, string> } }
  ).settings.report;

const TEXTS = { nl: texts('nl'), en: texts('en') };
/** An unknown key fails; `used` collects the ones asked for. */
export const words =
  (lang: Lang, used?: Set<string>): Words =>
  key => {
    const v = TEXTS[lang][key];
    if (v === undefined) throw new Error(`no text for ${key}`);
    used?.add(key);
    return v;
  };

export function load(strict = true): Report {
  const ctx: Record<string, unknown> = {};
  vm.createContext(ctx);
  vm.runInContext(
    readFileSync(path.join(root, 'settings/report.js'), 'utf8'),
    ctx
  );
  const report = ctx.HbmReport as Report;
  report.strict = strict;
  return report;
}

export const fmt = (lang: Lang) => ({
  lang,
  app: APP_NAME[lang],
  netTo: '2026-12-31',
  made: '15 december 2026 07:00',
});

export const fakeDoc = {
  createElement: (tag: string) => new FakeEl(tag),
  createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  createTextNode: (t: string) => t,
};

/** A report of these days, as the app makes it. */
export function report(
  key: string,
  days: readonly ReportDay[],
  o: {
    evals?: readonly ReportEval[];
    last?: string;
    prev?: ReportTotals;
    lastYear?: ReportTotals;
    weekStart?: 0 | 1;
  } = {}
): ReportData {
  const kind = /-[WS]/.test(key) ? 'week' : key.length === 4 ? 'year' : 'month';
  const p = periodOf(kind, key)!;
  const sum = new Accumulator(p, o.last ?? p.to);
  days.forEach(d => sum.addDay(d));
  o.evals?.forEach(d => sum.addEval(d));
  return sum.finish({
    prev: o.prev ?? null,
    lastYear: o.lastYear ?? null,
    app: '0.6.2',
    madeAt: 0,
    weekStart: o.weekStart ?? 1,
    capKwh: 5,
    names: new Map(),
  })!;
}

/** Every part of a tree with this tag (and class). */
export function find(tree: Kid, tag: string, cls?: string): Tree[] {
  if (!Array.isArray(tree)) return [];
  const own =
    tree[0] === tag &&
    (cls === undefined ||
      String(tree[1].class ?? '')
        .split(' ')
        .includes(cls));
  const kids = tree.slice(2) as Kid[];
  return [...(own ? [tree] : []), ...kids.flatMap(k => find(k, tag, cls))];
}

/** The words of a part, with ordinary spaces. */
export const said = (tree: Kid): string =>
  (Array.isArray(tree)
    ? (tree.slice(2) as Kid[]).map(said).join('')
    : (tree ?? '')
  )
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '');

/** The text of a section of the report, by its title. */
export function section(tree: Kid, title: string): Tree | undefined {
  return find(tree, 'div', 'sec').find(s =>
    said(find(s, 'h2')[0]).endsWith(title)
  );
}
