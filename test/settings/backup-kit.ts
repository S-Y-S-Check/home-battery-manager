import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import type { BackupView } from '../../lib/backup/types';
import en from '../../locales/en.json';
import nlTexts from '../../locales/nl.json';
import { FakeEl, openSettings, type SettingsPage } from './page-runner';

/**
 * 0.7.2: the sheet Back-up in the tests: opens the page on an answer of
 * GET /backup, or only settings/backup.js with the boxes it draws in (a page
 * takes a tenth of a second to start, the module a thousandth), and writes down
 * what the user reads and can press, in the words of
 * test/fixtures/backup-screens-nl.txt.
 */

export type Lang = 'nl' | 'en';
export type Role = 'frame' | 'tab' | 'app';
const TEXTS = { nl: nlTexts, en } as Record<Lang, unknown>;

/** The text of a key under `settings`. */
export function text(key: string, lang: Lang = 'nl'): string {
  const v = `settings.${key}`
    .split('.')
    .reduce<unknown>(
      (o, k) => (o as Record<string, unknown>)?.[k],
      TEXTS[lang]
    );
  if (typeof v !== 'string') throw new Error(`no text for ${key}`);
  return v;
}
/** As one reads it: without the hard spaces and hyphens of the page. */
export const flat = (x: string): string =>
  x
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

/** 15 March 2027, 14:02 in Amsterdam: the moment of the examples. */
export const T = 1_805_115_720_000;

/** What is drawn, on the page or without it. */
export interface Drawn {
  byId: (id: string) => FakeEl;
  lang: Lang;
}

// A browser has it; the page of the tests does not. It says that it was used.
Object.assign(FakeEl.prototype, {
  scrollIntoView(this: FakeEl & { sight?: unknown }, how: unknown) {
    this.sight = how;
  },
});

// ---- the module by itself ------------------------------------------------
const FILE = path.join(__dirname, '../../settings/backup.js');
const sandbox = vm.createContext({ btoa, atob });
vm.runInContext(readFileSync(FILE, 'utf8'), sandbox);
/** settings/backup.js, without the page. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const HbmBackup = sandbox.HbmBackup as Record<string, any>;

const BOXES = [
  ['div', 'bkNow'],
  ['h2', 'bkSaveTitle'],
  ['div', 'bkSave'],
  ['h2', 'bkLookTitle'],
  ['div', 'bkLook'],
  ['h2', 'bkBackTitle'],
  ['div', 'bkBack'],
  ['details', 'bkKnow'],
  ['ul', 'bkKnows'],
  ['p', 'bkSay'],
] as const;
/** The section of the sheet, as settings/index.html has it. */
export function boxes(lang: Lang = 'nl'): Drawn & { body: FakeEl } {
  const body = new FakeEl('body');
  const sheet = new FakeEl('section');
  sheet.id = 'tab-backup';
  body.appendChild(sheet);
  for (const [tag, id] of BOXES) {
    const x = new FakeEl(tag);
    x.id = id;
    sheet.appendChild(x);
  }
  for (const [k, id] of [
    ['a_title', 'bkSaveTitle'],
    ['b_title', 'bkLookTitle'],
    ['c_title', 'bkBackTitle'],
  ] as const)
    body.querySelector(`#${id}`)!.textContent = text(`backup.${k}`, lang);
  return {
    body,
    lang,
    byId: id => {
      const x = body.querySelector(`#${id}`);
      if (!x) throw new Error(`nothing with id ${id}`);
      return x;
    },
  };
}
/** As `el` of the page. */
export function el(tag: string, words?: string | null, cls?: string): FakeEl {
  const x = new FakeEl(tag);
  if (words !== undefined && words !== null) x.textContent = words;
  if (cls) x.className = cls;
  return x;
}
/** As `bkWords` of the page, without its hard spaces. */
export function words(lang: Lang = 'nl') {
  const months = text('report.months', lang).split(',');
  const num = (x: number, d = 0): string =>
    x.toLocaleString(lang === 'nl' ? 'nl-NL' : 'en-GB', {
      minimumFractionDigits: d,
      maximumFractionDigits: d,
    });
  return {
    t: (k: string, map: Record<string, string> = {}) =>
      Object.entries(map).reduce(
        (t, [a, b]) => t.split(`{${a}}`).join(b),
        text(`backup.${k}`, lang)
      ),
    num,
    eur: (x: number) => `€ ${num(x, 2)}`,
    day: (d: string, year?: boolean) =>
      `${Number(d.slice(8, 10))} ${months[Number(d.slice(5, 7)) - 1]}` +
      (year ? ` ${d.slice(0, 4)}` : ''),
    clock: (ms: number) =>
      new Date(ms).toLocaleTimeString('nl-NL', {
        timeZone: 'Europe/Amsterdam',
        hour: '2-digit',
        minute: '2-digit',
      }),
    restart: [1, 2].map(n => text(`help.trouble_restart_${n}`, lang)),
    home: (k: string) => text(`wide.home_${k}`, lang),
  };
}

// ---- the page ------------------------------------------------------------
export interface Sheet extends SettingsPage {
  /** What the app answers on GET /backup; may be changed on the way. */
  view: BackupView;
  /** Everything that was posted to /backup, in order. */
  posted: Array<Record<string, unknown>>;
  /** The clock of the page goes on. */
  pass: (ms: number) => void;
  lang: Lang;
}
export interface SheetOptions {
  role?: Role;
  lang?: Lang;
  level?: 'simple' | 'full';
  /** No wide window from here: why. Without it the button is there. */
  door?: 'address' | 'reach' | 'phone' | 'not yet';
  first?: (s: SettingsPage) => void;
}

/** The next answer on the same page, as if it had just opened. */
export function anew(s: Sheet, view: BackupView): void {
  s.view = view;
  s.page.showTab(s.homey, 'view');
  s.page.bkStart(s.homey);
  s.page.showTab(s.homey, 'backup');
}
export function openBackup(view: BackupView, o: SheetOptions = {}): Sheet {
  const role = o.role ?? 'frame';
  const lang = o.lang ?? 'nl';
  let now = T;
  const s = openSettings({
    nested: true,
    nowMs: T,
    ...(role === 'tab' ? { tab: 1200 } : {}),
    first: run => {
      (run.page.Date as { now: () => number }).now = () => now;
      Object.assign(run.page, { btoa, atob, Blob });
      const { window } = run.page as { window: object };
      Object.assign(window, { matchMedia: () => ({ matches: false }) });
      if (role === 'app') run.page.WIDE = 'app';
      if (o.door === 'phone') run.page.HbmWide.room = () => false; // a screen of a phone
      Object.assign(run.homey, { __: (k: string) => text(k.slice(9), lang) });
      run.settings.pageLevel = o.level ?? 'simple';
      run.api['GET /ems/steer'] = () => ({ mode: 'shadow', steers: false });
      o.first?.(run);
    },
  }) as Sheet;
  s.view = view;
  s.lang = lang;
  s.posted = [];
  s.pass = ms => {
    now += ms;
  };
  s.api['GET /backup'] = () => s.view;
  s.api['POST /backup'] = body => {
    s.posted.push(body as Record<string, unknown>);
    return s.view;
  };
  if (role === 'tab') {
    s.page.wideState = 'connected';
    s.page.wideBegin(s.homey);
  }
  if (role !== 'tab' && !o.door) {
    s.page.wideLink = { open: () => undefined, end: () => undefined };
    for (const [tag, id] of [
      ['button', 'wideOpen'],
      ['div', 'wideLent'],
    ] as const) {
      const x = new FakeEl(tag);
      x.id = id;
      s.page.document.body.appendChild(x);
    }
  }
  if (o.door)
    s.page.wideWay =
      o.door === 'not yet' ? undefined : o.door === 'phone' ? null : o.door;
  s.page.showTab(s.homey, 'backup');
  s.page.sheetRun();
  return s;
}

const kids = (x: FakeEl): FakeEl[] =>
  x.children.filter((c): c is FakeEl => c instanceof FakeEl && !c.hidden);
const press = (x: FakeEl): string =>
  x
    .querySelectorAll('button')
    .map(b => `[${flat(b.textContent)}]`)
    .join(' ');
/** A line without the mark before it, and with a button in it. */
function line(p: FakeEl): string {
  const words = p.children
    .filter(c => !(c instanceof FakeEl && /bk-mark/.test(c.className)))
    .map(c =>
      c instanceof FakeEl && c.tag === 'button'
        ? `[${c.textContent}]`
        : typeof c === 'string'
          ? c
          : c.textContent
    );
  return flat(words.join(''));
}
/** What stands in a card, line by line. */
export function cardLines(s: Drawn, box: FakeEl): string[] {
  const out: string[] = [];
  for (const x of kids(box)) {
    const is = (c: string): boolean => x.classList.contains(c);
    if (x.tag === 'p') out.push(`   ${line(x)}`);
    else if (is('bk-how')) {
      const how = kids(x).map(li => flat(li.textContent));
      const help = [1, 2].map(n =>
        flat(text(`help.trouble_restart_${n}`, s.lang))
      );
      if (how.join() !== help.join()) throw new Error(how.join());
      out.push(
        s.lang === 'nl'
          ? '   (en de twee zinnen uit Hulp over Opnieuw opstarten)'
          : '   (and how to restart the app, as on Help)'
      );
    } else if (is('pills'))
      for (const y of kids(x)) {
        const on = y.querySelector('input')?.checked;
        const mark = on === undefined ? '' : on ? '(x) ' : '( ) ';
        out.push(`     ${mark}${flat(y.textContent)}`);
      }
    else if (is('bk-btns')) out.push(`   ${press(x)}`);
    else if (x.tag === 'h3') out.push(`   ${flat(x.textContent)}:`);
    else if (is('bk-todo'))
      for (const li of kids(x)) {
        const p = li.querySelector('p')!;
        const b = press(li);
        out.push(`     - ${line(p)}${b ? `  ${b}` : ''}`);
      }
    else if (!is('bk-bar')) throw new Error(`what is ${x.tag}.${x.className}?`);
  }
  return out;
}
/** The card on top, or the question in the part it was asked in. */
export function screen(s: Drawn): string[] {
  const back = s.byId('bkBack');
  if (back.classList.contains('bk-card')) return cardLines(s, back);
  const now = s.byId('bkNow');
  return now.hidden ? [] : cardLines(s, now);
}
/** The parts under it. */
export function parts(s: Drawn): string[] {
  return ['Save', 'Look', 'Back'].flatMap(k => {
    const title = s.byId(`bk${k}Title`);
    const box = s.byId(`bk${k}`);
    if (title.hidden !== box.hidden) throw new Error(`half of ${k}`);
    if (box.hidden || box.classList.contains('bk-card')) return [];
    const b = press(box);
    const words = box.querySelectorAll('p').map(line).join(' ');
    return [`   | ${flat(title.textContent)}: ${words}${b ? `  ${b}` : ''}`];
  });
}
/** Presses the button with these words on the sheet. */
export function tap(s: Drawn, key: string): void {
  const name = text(key.includes('.') ? key : `backup.btn_${key}`, s.lang);
  const all = s
    .byId('tab-backup')
    .querySelectorAll('button')
    .filter(b => flat(b.textContent) === flat(name));
  if (!all.length)
    throw new Error(
      `no button "${name}": ${press(s.byId('tab-backup'))} ${screen(s).join()}`
    );
  all[0]!.fire('click');
}

export interface Section {
  title: string;
  name: string;
  where: string;
  tap: string;
  lines: string[];
}
export function sections(file: string): Section[] {
  return readFileSync(path.join(__dirname, '../fixtures', file), 'utf8')
    .replace(/\r/g, '')
    .split(/^## /m)
    .slice(1)
    .map(x => {
      const [title, ...lines] = x.trimEnd().split('\n');
      const [name, ...more] = title!.split(' · ');
      return {
        title: title!,
        name: name!,
        where: more.find(m => /venster/.test(m)) ?? '',
        tap: more.find(m => m.startsWith('na: '))?.slice(4) ?? '',
        lines,
      };
    });
}
