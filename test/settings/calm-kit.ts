import { readFileSync } from 'node:fs';
import path from 'node:path';
import { FakeEl, nl, openSettings, type SettingsPage } from './page-runner';

/**
 * 0.7.2: the page in Eenvoudig on the answers of the whole app, and what of it
 * is in sight. Shared by calm-page.test.ts (the look) and joined-072-page.test.ts
 * (part K and the back-up in that look).
 */

const root = path.join(__dirname, '../..');
export interface Moment {
  now: number;
  settings?: Record<string, unknown>;
  api: Record<string, { err?: string } & Record<string, unknown>>;
}
/** The whole app on a simulated house: it charges, it is empty, no contact. */
export const MOMENTS = JSON.parse(
  readFileSync(path.join(root, 'test/fixtures/page-moments.json'), 'utf8')
) as Record<'charges' | 'away' | 'empty', Moment>;
export type When = keyof typeof MOMENTS;
export const SHEETS =
  'overview schedule prices battery sun appliances report setup settings sources contract fuse plugs notify record view help system'.split(
    ' '
  );

export const flat = (x: string): string =>
  x
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/[\u2060\u200b]/g, '')
    .replace(/\u2011/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
export const words = (x: string): number =>
  flat(x)
    .split(' ')
    .filter(w => /[\p{L}\p{N}]/u.test(w)).length;
export const sentences = (x: string): string[] =>
  flat(x).split(/(?<=[.!?])\s+(?=[A-ZÀ-Ý‘“"✓])/);
/** What stands in it, tag for tag. */
export const outline = (x: FakeEl): string =>
  `<${x.tag}${x.id && `#${x.id}`}${x.className && `.${x.className}`}>` +
  x.children.map(c => (typeof c === 'string' ? c : outline(c))).join('') +
  '</>';

export interface Opened {
  level?: 'simple' | 'full';
  /** Something else in the answers of the app. */
  change?: (api: Record<string, unknown>) => void;
  settings?: Record<string, unknown>;
  /** A question of the page stays open; else it is answered with yes. */
  askOpen?: boolean;
}
export function open(
  when: When | null,
  sheet: string,
  o: Opened = {}
): SettingsPage {
  const m = when ? MOMENTS[when] : null;
  const api = structuredClone({
    ...MOMENTS.charges.api,
    ...(m?.api ?? {}),
  }) as Record<string, unknown>;
  o.change?.(api);
  const s = openSettings({
    nested: true,
    ...(o.askOpen ? { askOpen: true } : {}),
    nowMs: (m ?? MOMENTS.charges).now,
    first: run => {
      if (m)
        for (const [what, v] of Object.entries(api)) run.api[what] = () => v;
      Object.assign(run.settings, m ? MOMENTS.charges.settings : {}, {
        pageLevel: o.level ?? 'simple',
        ...o.settings,
      });
      // The page may ask for a part of an answer ("?days=14").
      const homey = run.homey as { api: (...a: unknown[]) => void };
      const ask = homey.api;
      homey.api = (how, uri, ...more) =>
        ask(how, String(uri).split('?')[0], ...more);
    },
  });
  go(s, sheet);
  return s;
}
export function go(s: SettingsPage, sheet: string): void {
  s.page.showTab(s.homey, sheet);
  s.page.sheetRun();
}
/** The sheet that is open: Vandaag is drawn in two columns. */
export const sheetOf = (s: SettingsPage, sheet: string): FakeEl =>
  s.byId(`tab-${sheet}`);

/** As the style of the page has it: does the user see this without a tap? */
export function inSight(x: FakeEl): boolean {
  for (let y: FakeEl | null = x; y; y = y.parent) {
    if (y.hidden || y.id === 'schJumps') return false;
    if (y.attrs['data-full'] && y.attrs['data-needed'] !== '1') return false;
    const line = y.closest('summary');
    const opened = !!line && !!line.parent?.open;
    if (y.classList.contains('sh-stay') && y.classList.contains('sh-long'))
      return false;
    if (y.classList.contains('sh-long') && !opened) return false;
    // Of the words under the chart only the moment the drawing has no room for.
    if (y.parent?.classList.contains('td-say-t'))
      if (y.parent.parent?.classList.contains('td-idle'))
        if (!y.classList.contains('td-next') || y.classList.contains('td-told'))
          return false;
    if (y.tag === 'svg') return false;
    const box = y.parent;
    if (box?.tag === 'details' && !box.open && y.tag !== 'summary')
      return false;
  }
  return true;
}
const INLINE = /^(span|b|strong|i|em|small|a)$/;
/**
 * What stands open, each piece as one text; not titles, lines and buttons.
 * cards: also what stands in a button: an answer you can tap is a card with
 * sentences in it (the two at the top of Kosten had 41 words, unseen).
 */
export function pieces(sheet: FakeEl, cards = false): Array<[string, string]> {
  const not = `${cards ? '' : 'button, '}summary, select, h1, h2, h3, h4, h5`;
  const out = new Map<FakeEl, string>();
  const look = (x: FakeEl): void => {
    for (const c of x.children) {
      if (typeof c !== 'string') {
        look(c);
        continue;
      }
      if (!c.trim() || !inSight(x)) continue;
      if (x.closest(not)) continue;
      // Each colour of a legend is one.
      const colour = x.closest('.td-legend > span, .ov-legend > span');
      let block = colour ?? x;
      while (!colour && INLINE.test(block.tag) && block.parent)
        block = block.parent;
      out.set(block, `${out.get(block) ?? ''} ${c}`);
    }
  };
  look(sheet);
  return [...out].map(([x, text]) => [
    x.id ? `#${x.id}` : `${x.tag}.${x.className}`,
    flat(text),
  ]);
}
/** Its lines "Meer uitleg" that are in sight: what each says is in it. */
export function folds(sheet: FakeEl): FakeEl[] {
  return sheet
    .querySelectorAll('summary')
    .filter(
      x =>
        inSight(x) &&
        flat(x.textContent).startsWith(nl('settings.plan_settings.more'))
    );
}
