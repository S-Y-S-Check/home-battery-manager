import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import type { WidgetKind } from '../../lib/widgets/view';

/**
 * 0.4.27: runs the script of a widget page (widgets/<id>/public/
 * index.html) in node:vm with a small stand-in for the DOM, so a test can
 * read what the widget draws. Only what the nine pages use is here: making
 * nodes, text, attributes, classes and styles (no jsdom in this project).
 */

type Child = FakeNode | string;

export class FakeNode {
  children: Child[] = [];
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  className = '';
  constructor(readonly tag: string) {}
  get textContent(): string {
    return this.children
      .map(c => (typeof c === 'string' ? c : c.textContent))
      .join('');
  }
  set textContent(v: unknown) {
    this.children = [String(v)];
  }
  set innerHTML(v: string) {
    if (v !== '') throw new Error('the pages only ever clear a node');
    this.children = [];
  }
  appendChild(c: Child): Child {
    this.children.push(c);
    return c;
  }
  setAttribute(k: string, v: string): void {
    this.attrs[k] = v;
  }
}

/** The stand-in for `Homey` in the page. */
export interface FakeHomey {
  __?: (key: unknown) => unknown;
  api: (method: string, uri: string) => Promise<unknown>;
  getSettings?: () => unknown;
}

export interface PageRun {
  root: FakeNode;
  /** The uris the page asked its API for. */
  uris: string[];
  /** What stood in the page when the widget was made ready. */
  atReady: string;
}

export function pageHtml(kind: WidgetKind): string {
  return readFileSync(
    path.join(__dirname, '../../widgets', kind, 'public/index.html'),
    'utf8'
  );
}

/** The inline script of the page. */
export function pageScript(html: string): string {
  const open = '<script type="text/javascript">';
  const from = html.lastIndexOf(open);
  const to = html.lastIndexOf('</script>');
  if (from < 0 || to < from) throw new Error('no script in the page');
  return html.slice(from + open.length, to);
}

export async function runPage(
  html: string,
  homey: FakeHomey,
  o: { nowMs?: number; phoneLanguage?: string } = {}
): Promise<PageRun> {
  const root = new FakeNode('div');
  const body = new FakeNode('body');
  const run: PageRun = { root, uris: [], atReady: '' };
  const context: Record<string, unknown> = {
    document: {
      body,
      documentElement: { getBoundingClientRect: () => ({ height: 200 }) },
      getElementById: (id: string) => (id === 'root' ? root : null),
      createElement: (tag: string) => new FakeNode(tag),
      createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
      createTextNode: (t: string) => t,
    },
    navigator: { language: o.phoneLanguage ?? '' },
    // One load per test: the page's own timers do nothing here.
    setTimeout: () => 0,
    setInterval: () => 0,
  };
  context.window = context;
  vm.createContext(context);
  if (o.nowMs !== undefined)
    vm.runInContext(`Date.now = function () { return ${o.nowMs}; };`, context);
  vm.runInContext(pageScript(html), context);
  (context.onHomeyReady as (h: unknown) => void)({
    ready: () => {
      run.atReady = root.textContent;
    },
    setHeight: () => Promise.resolve(),
    getSettings: homey.getSettings ?? (() => ({})),
    ...(homey.__ ? { __: homey.__ } : {}),
    api: (method: string, uri: string) => {
      run.uris.push(uri);
      return homey.api(method, uri);
    },
  });
  // The answer of the API and what the page does with it.
  await new Promise(r => setImmediate(r));
  return run;
}

/** Every text in the widget, in order: what is read out and what is drawn. */
export function textsOf(node: FakeNode): string[] {
  const out: string[] = [];
  const label = node.attrs['aria-label'];
  if (label !== undefined) out.push(label);
  for (const c of node.children) {
    if (typeof c === 'string') out.push(c);
    else out.push(...textsOf(c));
  }
  return out.filter(t => t.trim() !== '');
}
