import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { PageChanges } from '../../lib/view/page-change';
import { pageScript } from '../widgets/page-runner';

/**
 * 0.4.27: runs the script of the settings page (settings/index.html) in
 * node:vm with a small stand-in for the DOM and for Homey, so a test can
 * press a button and see what is drawn, asked and saved (no jsdom in this
 * project). The tags written in the page itself all hang flat under the
 * body; what the script makes hangs where the script puts it.
 */

type Child = FakeEl | string;
type Listener = (ev: { target: FakeEl }) => void;

const root = path.join(__dirname, '../..');
const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');

export class FakeEl {
  children: Child[] = [];
  parent: FakeEl | null = null;
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  listeners: Record<string, Listener[]> = {};
  id = '';
  className = '';
  type = '';
  name = '';
  checked = false;
  selected = false;
  disabled = false;
  hidden = false;
  open = false;
  /** 0.6.0: set by focus(), so a test can see where the keyboard stands. */
  focused = false;
  private val: string | null = null;

  constructor(readonly tag: string) {}

  get tagName(): string {
    return this.tag.toUpperCase();
  }
  get childNodes(): Child[] {
    return this.children;
  }
  /** As in a browser: does it (still) hang in the page? */
  get isConnected(): boolean {
    return this.tag === 'body' || (this.parent?.isConnected ?? false);
  }
  /** As in a browser (the page walks up with it to open folds). */
  get parentNode(): FakeEl | null {
    return this.parent;
  }
  get textContent(): string {
    return this.children
      .map(c => (typeof c === 'string' ? c : c.textContent))
      .join('');
  }
  set textContent(v: unknown) {
    // As in a browser: what stood in it is no longer in the page.
    for (const c of this.children) if (c instanceof FakeEl) c.parent = null;
    this.children = String(v) === '' ? [] : [String(v)];
  }
  /** A select has the value of its chosen option. */
  get value(): string {
    if (this.tag !== 'select') return this.val ?? '';
    const options = this.all().filter(x => x.tag === 'option');
    return (options.find(o => o.selected) ?? options[0])?.value ?? '';
  }
  set value(v: unknown) {
    this.val = String(v);
    if (this.tag !== 'select') return;
    for (const o of this.all()) o.selected = o.value === this.val;
  }
  get classList() {
    const names = () => new Set(this.className.split(/\s+/).filter(Boolean));
    return {
      contains: (c: string) => names().has(c),
      add: (c: string) => {
        this.className = [...names().add(c)].join(' ');
      },
      remove: (...gone: string[]) => {
        this.className = [...names()].filter(c => !gone.includes(c)).join(' ');
      },
      toggle: (c: string, on: boolean) => {
        const set = names();
        if (on) set.add(c);
        else set.delete(c);
        this.className = [...set].join(' ');
      },
    };
  }
  appendChild(c: Child): Child {
    // 0.7.2: as in a browser: it stands in one place only.
    if (c instanceof FakeEl) {
      c.parent?.removeChild(c);
      c.parent = this;
    }
    this.children.push(c);
    return c;
  }
  /** 0.6.0: as in a browser (the page puts its question box after a tag). */
  get nextSibling(): Child | null {
    const list = this.parent?.children ?? [];
    return list[list.indexOf(this) + 1] ?? null;
  }
  insertBefore(c: FakeEl, before: Child | null): FakeEl {
    c.parent?.removeChild(c);
    c.parent = this;
    const at = before === null ? -1 : this.children.indexOf(before);
    if (at < 0) this.children.push(c);
    else this.children.splice(at, 0, c);
    return c;
  }
  removeChild(c: FakeEl): FakeEl {
    this.children = this.children.filter(x => x !== c);
    c.parent = null;
    return c;
  }
  /** P20: as in a browser ("Nu" is drawn again with a fresh reading). */
  replaceChild(c: FakeEl, old: FakeEl): FakeEl {
    const at = this.children.indexOf(old);
    if (at < 0) return old;
    c.parent?.removeChild(c);
    c.parent = this;
    this.children[at] = c;
    old.parent = null;
    return old;
  }
  /** 0.7.2: as in a browser: without its listeners. */
  cloneNode(deep = false): FakeEl {
    const x = new FakeEl(this.tag);
    const { id, className, type, name, checked, disabled, hidden, open } = this;
    Object.assign(x, { id, className, type, name });
    Object.assign(x, { checked, disabled, hidden, open });
    x.attrs = { ...this.attrs };
    x.style = { ...this.style };
    if (deep)
      for (const c of this.children)
        x.appendChild(typeof c === 'string' ? c : c.cloneNode(true));
    return x;
  }
  setAttribute(k: string, v: string): void {
    this.attrs[k] = v;
    // As in a browser: so a drawing gets its class, and is found by it.
    if (k === 'class') this.className = v;
  }
  getAttribute(k: string): string | null {
    return this.attrs[k] ?? null;
  }
  removeAttribute(k: string): void {
    delete this.attrs[k];
    if (k === 'id') this.id = '';
  }
  contains(x: FakeEl): boolean {
    return this === x || this.all().includes(x);
  }
  closest(selector: string): FakeEl | null {
    if (matches(this, selector)) return this;
    return this.parent?.closest(selector) ?? null;
  }
  addEventListener(type: string, f: Listener): void {
    (this.listeners[type] ??= []).push(f);
  }
  dispatchEvent(ev: { type: string }): void {
    this.fire(ev.type);
  }
  /** A press, as a script does it (button.click()). */
  click(): void {
    this.fire('click');
  }
  /** The event here and, as in a browser, on everything around it. */
  fire(type: string, target: FakeEl = this): void {
    for (const f of this.listeners[type] ?? []) f({ target });
    const own = (this as unknown as Record<string, unknown>)[`on${type}`];
    if (typeof own === 'function') (own as Listener)({ target });
    this.parent?.fire(type, target);
  }
  /** Everything inside, in the order of the page. */
  all(): FakeEl[] {
    return this.children.flatMap(c =>
      typeof c === 'string' ? [] : [c, ...c.all()]
    );
  }
  querySelectorAll(selector: string): FakeEl[] {
    const fits = selectorOf(selector);
    return this.all().filter(x => fits(x, this));
  }
  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  /** The buttons inside, by what stands on them. */
  buttons(): string[] {
    return this.querySelectorAll('button').map(b => b.textContent);
  }
  focus(): void {
    this.focused = true;
  }
  press(text: string): void {
    const b = this.querySelectorAll('button').find(x => x.textContent === text);
    if (!b) throw new Error(`no button "${text}": ${this.buttons().join()}`);
    b.fire('click');
  }
}

/** What stands between commas (or spaces) that are not in brackets. */
function split(selector: string, by: RegExp): string[] {
  const out = [''];
  let deep = 0;
  for (const c of selector) {
    if (c === '(' || c === '[') deep++;
    if (c === ')' || c === ']') deep--;
    if (deep === 0 && by.test(c)) out.push('');
    else out[out.length - 1] += c;
  }
  return out.map(x => x.trim()).filter(Boolean);
}
const siblings = (el: FakeEl): FakeEl[] =>
  (el.parent?.children ?? []).filter((x): x is FakeEl => x instanceof FakeEl);
type Fits = (el: FakeEl, scope: FakeEl | null) => boolean;
const hasClass = (el: FakeEl, name: string): boolean =>
  ` ${el.className.replace(/\s+/g, ' ')} `.includes(` ${name} `);

/** One piece without spaces: tag#id.class[name="…"]:checked:not(…). */
function pieceOf(piece: string): Fits {
  const tests: Fits[] = [];
  const all = piece.matchAll(
    /:(not|is)\(((?:[^()]|\([^()]*\))*)\)|:[\w-]+|\[[^\]]+\]|[#.]?[\w-]+|\*/g
  );
  for (const [one, list, inner] of all) {
    const attr = /^\[([\w-]+)(?:([\^$*]?)="([^"]*)")?\]$/.exec(one);
    if (list) {
      const of = selectorOf(inner!);
      tests.push((el, scope) => of(el, scope) === (list === 'is'));
    } else if (attr) {
      const [, name, how, want] = attr;
      tests.push(el => {
        const own = (el as unknown as Record<string, unknown>)[name!];
        const have = String(el.attrs[name!] ?? own ?? '');
        if (want === undefined) return have !== '';
        if (how === '^') return have.startsWith(want);
        if (how === '$') return have.endsWith(want);
        if (how === '*') return have.includes(want);
        return have === want;
      });
    } else if (one === ':checked') tests.push(el => el.checked);
    else if (one === ':scope') tests.push((el, scope) => el === scope);
    else if (one === ':first-child') tests.push(el => siblings(el)[0] === el);
    else if (one === ':last-child')
      tests.push(el => siblings(el).at(-1) === el);
    else if (one.startsWith(':')) throw new Error(`selector ${one}`);
    else if (one.startsWith('#')) tests.push(el => el.id === one.slice(1));
    else if (one.startsWith('.')) tests.push(el => hasClass(el, one.slice(1)));
    else if (one !== '*') tests.push(el => el.tag === one);
  }
  return (el, scope) => tests.every(t => t(el, scope));
}
/** Pieces with what stands between them: a space, >, + or ~. */
function pathOf(path: string): Fits {
  const parts = split(
    path.replace(/([>+~])(?!=)(?![^[(]*[\])])/g, ' $1 '),
    /\s/
  );
  const steps = parts.map(x => (/^[>+~]$/.test(x) ? null : pieceOf(x)));
  const from = (x: FakeEl, i: number, scope: FakeEl | null): boolean => {
    if (!steps[i]!(x, scope)) return false;
    if (i === 0) return true;
    const how = parts[i - 1]!;
    if (how === '>') return !!x.parent && from(x.parent, i - 2, scope);
    if (how === '+' || how === '~') {
      const all = siblings(x);
      const at = all.indexOf(x);
      return all
        .slice(how === '+' ? Math.max(0, at - 1) : 0, at)
        .some(y => from(y, i - 2, scope));
    }
    for (let y = x.parent; y; y = y.parent)
      if (from(y, i - 1, scope)) return true;
    return false;
  };
  return (el, scope) => from(el, parts.length - 1, scope);
}
const known = new Map<string, Fits>();
function selectorOf(selector: string): Fits {
  let fits = known.get(selector);
  if (!fits) {
    const paths = split(selector, /,/).map(pathOf);
    fits = (el, scope) => paths.some(p => p(el, scope));
    known.set(selector, fits);
  }
  return fits;
}
/** The selectors the page uses, as a browser reads them (0.7.2: with >, +, ~,
 * :scope, :not and :is; until then a > was read as a space). */
function matches(
  el: FakeEl,
  selector: string,
  scope: FakeEl | null = null
): boolean {
  return selectorOf(selector)(el, scope);
}

/** Tags without an end tag. */
const VOID = new Set(['input', 'br', 'hr', 'img', 'meta', 'link', 'source']);

/**
 * The tags of the page itself. 0.5.6: with `nested` each tag hangs under
 * the tag it stands in, as in a browser, so an event on a field reaches the
 * listeners of its card, its tab and the body.
 */
function staticBody(nested = false): FakeEl {
  const body = new FakeEl('body');
  const markup = html
    .slice(html.indexOf('<body'), html.lastIndexOf('<script'))
    .replace(/<!--[\s\S]*?-->/g, '');
  const open: FakeEl[] = [body];
  for (const [, end, tag, rest] of markup.matchAll(
    /<(\/?)([a-z][a-z0-9]*)([^>]*)>/g
  )) {
    if (tag === 'body') continue;
    if (end) {
      if (!nested) continue;
      const at = open.map(x => x.tag).lastIndexOf(tag!);
      if (at > 0) open.length = at;
      continue;
    }
    const el = new FakeEl(tag!);
    for (const [, k, v] of rest!.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
      if (k === 'id') el.id = v!;
      else if (k === 'type' || k === 'name' || k === 'value') el[k] = v!;
      else if (k === 'class') el.className = v!;
      else if (k === 'hidden') el.hidden = true;
      else if (k === 'disabled') el.disabled = true;
      else el.attrs[k!] = v ?? '';
    }
    open[open.length - 1]!.appendChild(el);
    if (nested && !VOID.has(tag!) && !rest!.trim().endsWith('/')) open.push(el);
  }
  return body;
}

const texts = JSON.parse(
  readFileSync(path.join(root, 'locales/nl.json'), 'utf8')
) as Record<string, unknown>;

/** The Dutch text of a key, as Homey.__ gives it; an unknown key fails. */
export function nl(key: string): string {
  const v = key
    .split('.')
    .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], texts);
  if (typeof v !== 'string') throw new Error(`no text for ${key}`);
  return v;
}

type Answer = (body: unknown) => unknown;

/** The page's own functions and variables (plain JavaScript, no types). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PageVars = Record<string, any>;

export interface SettingsPage {
  page: PageVars;
  homey: object;
  byId: (id: string) => FakeEl;
  /** "GET /group" → what the app answers; may be changed on the way. */
  api: Record<string, Answer>;
  /** Every question to the app, in order. */
  asked: string[];
  /** The app settings; what the page saves ends up here. */
  settings: Record<string, unknown>;
  /** Runs what the page put off (setTimeout) and repeats (setInterval). */
  timeouts: () => void;
  intervals: () => void;
  /**
   * An event of the window or the document itself ('pagehide'); a press goes
   * by the document first (capture): then with what was pressed.
   */
  window: (type: string, target?: FakeEl) => void;
}

/** 0.7.0: what the line at the bottom says; '' when it is not there. */
export function said(s: SettingsPage): string {
  if (s.byId('ux3Bar').hidden) return '';
  return s.byId('ux3BarMsg').textContent.replace(/\u00a0/g, ' ');
}
/** "Terug" in that line; only when it is there. */
export function takeBack(s: SettingsPage): void {
  const back = s.byId('ux3BarBack');
  if (s.byId('ux3Bar').hidden || back.hidden) throw new Error('no "Terug"');
  back.fire('click');
}
/** The page of a field, by its body: hears that Tab is pressed on it. */
const tabKeys = new WeakMap<FakeEl, () => void>();
/** Something typed in a field, and the field left (Tab, Enter, a tap). */
export function typeIn(field: FakeEl, value: string): void {
  field.value = value;
  field.fire('input');
  let at = field;
  while (at.parent) at = at.parent;
  tabKeys.get(at)?.();
  field.fire('change');
}
/** Another choice in a list, or a tick. */
export function choose(field: FakeEl, value: string | boolean): void {
  if (typeof value === 'boolean') field.checked = value;
  else field.value = value;
  field.fire('change');
}
/** Homey does not answer to a change, until the page gives it up. */
export function giveUp(s: SettingsPage): void {
  for (let i = 0; i < 5; i++) s.timeouts();
}

const copy = <T>(x: T): T =>
  x === undefined ? x : (JSON.parse(JSON.stringify(x)) as T);

/**
 * Review: a Date whose "now" stands still at nowMs (new Date() and
 * Date.now()); a Date of a given moment is an ordinary one.
 */
function fixedDate(nowMs: number): DateConstructor {
  class FixedDate extends Date {
    constructor(...args: unknown[]) {
      super(...((args.length === 0 ? [nowMs] : args) as [number]));
    }
    static now(): number {
      return nowMs;
    }
  }
  return FixedDate as unknown as DateConstructor;
}

export interface OpenOptions {
  /** The page's clock (epoch ms); without it the real clock. */
  nowMs?: number;
  /**
   * 0.6.0: leave the page's own question box (askInPage) open, so the test
   * presses its buttons itself. Without it the box is answered at once by
   * homey.confirm (yes, unless the test put its own answer there).
   */
  askOpen?: boolean;
  /** The page's own tags inside each other, as in a browser (else flat). */
  nested?: boolean;
  /** 0.7.0: runs right before the page gets its Homey (a slow one, say). */
  first?: (s: SettingsPage) => void;
  /**
   * 0.6.4: the page in a wide tab of the browser of this width, opened by
   * hand: not linked (page.wideBegin(homey) goes on as if it is).
   */
  tab?: number;
}

export function openSettings(opts: OpenOptions = {}): SettingsPage {
  const body = staticBody(opts.nested);
  const byId = (id: string): FakeEl | null =>
    body.all().find(x => x.id === id) ?? null;
  let later: Array<{ id: number; f: () => void }> = [];
  let every: Array<{ id: number; f: () => void }> = [];
  let next = 1;
  const heard: Array<{ type: string; f: (ev: unknown) => void }> = [];
  const listen = (type: string, f: (ev: unknown) => void): void => {
    heard.push({ type, f });
  };
  const page: PageVars = {
    document: {
      body,
      documentElement: new FakeEl('html'),
      activeElement: null,
      getElementById: byId,
      querySelector: (s: string) => body.querySelector(s),
      querySelectorAll: (s: string) => body.querySelectorAll(s),
      createElement: (tag: string) => new FakeEl(tag),
      createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
      createTextNode: (t: string) => t,
      addEventListener: listen,
    },
    addEventListener: listen,
    Node: FakeEl,
    getComputedStyle: () => ({
      backgroundColor: '',
      getPropertyValue: () => '',
    }),
    Event: class {
      constructor(readonly type: string) {}
    },
    setTimeout: (f: () => void) => {
      later.push({ id: next, f });
      return next++;
    },
    clearTimeout: (id: number) => {
      later = later.filter(x => x.id !== id);
    },
    setInterval: (f: () => void) => {
      every.push({ id: next, f });
      return next++;
    },
    clearInterval: (id: number) => {
      every = every.filter(x => x.id !== id);
    },
  };
  if (opts.nowMs !== undefined) page.Date = fixedDate(opts.nowMs);
  page.window = page;
  if (opts.tab !== undefined) {
    const doc = page.document as PageVars;
    doc.head = new FakeEl('head');
    Object.assign(page, {
      parent: page,
      top: page,
      opener: null,
      innerWidth: opts.tab,
      innerHeight: 900,
      location: { href: 'https://x/app/a/settings/', hash: '', search: '' },
      history: { state: null, replaceState: () => undefined },
      navigator: { language: 'nl' },
      crypto: globalThis.crypto,
      MessageChannel,
      TextEncoder,
    });
  }
  vm.createContext(page);
  vm.runInContext(pageScript(html), page);

  const run: SettingsPage = {
    page,
    homey: {},
    byId: id => {
      const el = byId(id);
      if (!el) throw new Error(`nothing with id ${id}`);
      return el;
    },
    api: {},
    asked: [],
    settings: {},
    timeouts: () => {
      const now = later;
      later = [];
      now.forEach(x => x.f());
    },
    intervals: () => [...every].forEach(x => x.f()),
    window: (type, target) =>
      heard.filter(x => x.type === type).forEach(x => x.f({ type, target })),
  };
  tabKeys.set(body, () =>
    heard
      .filter(x => x.type === 'keydown')
      .forEach(x => x.f({ type: 'keydown', key: 'Tab', target: body }))
  );
  // 0.7.0: one tap saves. The page names the place that was tapped, and here
  // the app's own code puts it in `settings`, as on a Homey. With whether the
  // app steers now, when the test gave an answer to that.
  const changes = new PageChanges({
    settings: () => ({
      get: k => copy(run.settings[k]) ?? null,
      set: (k, v) => {
        // Never stored and stored as nothing are the same to every reader.
        if (v === null) delete run.settings[k];
        else run.settings[k] = copy(v);
      },
    }),
    now: () => (page.Date as DateConstructor | undefined)?.now() ?? Date.now(),
  });
  run.api['POST /page/change'] = body => ({
    ...changes.do(body),
    ...(run.api['GET /ems/steer']
      ? { steer: run.api['GET /ems/steer'](null) }
      : {}),
  });
  type Done = (err: string | null, v?: unknown) => void;
  run.homey = {
    __: nl,
    api: (method: string, uri: string, data: unknown, done: Done) => {
      const what = `${method} ${uri}`;
      run.asked.push(what);
      const answer = run.api[what];
      if (answer) done(null, copy(answer(data)));
      else done('App Not Ready');
    },
    get: (key: string, done: Done) =>
      done(null, copy(run.settings[key] ?? null)),
    set: (key: string, value: unknown, done: Done) => {
      run.settings[key] = copy(value);
      done(null);
    },
    // "Not saved yet: save now?" is answered with yes.
    confirm: (_text: string, _icon: string, done: Done) => done(null, true),
    ready: () => undefined,
  };
  // 0.6.0: the page asks on the page itself (askInPage), no longer with
  // Homey.confirm. The box is really made; homey.confirm of the test only
  // decides which of its two buttons is pressed, so the tests that answer a
  // question still go through what the user sees.
  if (!opts.askOpen) {
    const ask = page.askInPage as (...a: unknown[]) => void;
    page.askInPage = (...a: unknown[]) => {
      ask(...a);
      const box = body.querySelector('.ask-box');
      if (!box) throw new Error('askInPage drew no box');
      const text = box.querySelector('p')!.textContent;
      (
        run.homey as { confirm: (t: string, i: string, d: Done) => void }
      ).confirm(text, 'warning', (err, yes) =>
        box.querySelector(!err && yes ? '.ask-yes' : '.ask-no')!.fire('click')
      );
    };
  }
  opts.first?.(run);
  page.onHomeyReady(run.homey);
  // Not linked: that a test opens a sheet all the same is no more than a look
  // at it in this width.
  if (opts.tab !== undefined) page.chgStart(run.homey);
  run.asked = [];
  return run;
}

/** The containers tab Vandaag is drawn in (0.7.0), in the order of the page. */
const TODAY = [
  'overview',
  'planTitle',
  'planDays',
  'planMode',
  'awayPlan',
  'shadow',
  'overviewMore',
  'planMore',
  'quickBox',
];

/**
 * 0.7.0: all of tab Vandaag as one element, to search in. Overzicht and Plan
 * are one story now, drawn by several functions in two columns.
 */
export function today(s: SettingsPage): FakeEl {
  const box = new FakeEl('div');
  box.children = TODAY.map(id => s.byId(id));
  return box;
}
