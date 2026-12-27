import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';
import { PageChanges, type PageAnswer } from '../../lib/view/page-change';

/**
 * 0.7.0: settings/change.js, the taps of the page on their way to the app:
 * in order, once each, with the way back, and never a word that is not true.
 * On the other side stands the real code of the app; in between a network
 * that is slow, loses things, says them twice, or later than anyone waits.
 */

const file = path.join(__dirname, '../../settings/change.js');

interface Line {
  text: string;
  bad: boolean;
  back: boolean;
  busy?: boolean;
  slow?: boolean;
}
type Answer = PageAnswer & Record<string, unknown>;
interface Job {
  key: string;
  parts: Array<{ path: string[]; value?: unknown; was?: unknown }>;
  say?: (a: Answer, late?: boolean) => string;
  done?: (a: Answer, more: boolean) => void;
  failed?: (why: string, a: Answer | null, err: unknown) => string | null;
  undone?: (a: Answer) => string;
  redo?: (a: Answer) => void;
  stuck?: (why: string, a: Answer | null) => string;
  sure?: () => void;
  unsure?: (a: Answer) => string;
}
interface Change {
  send(job: Job): void;
  back(): void;
  hurry(taps?: boolean): void;
  flush(): string[];
  typing(field: object, leave: () => void, half?: () => boolean): void;
  left(field: object): boolean;
  leave(field: object, goes?: boolean): void;
  save(): void;
  wrong(field: object, name: string, undo?: () => void): void;
  calm(f: () => void): void;
  tell(x: { text: string; bad?: boolean; back?: () => void }): void;
  line(): Line | null;
  busy(): boolean;
  unsure(): boolean;
  waits(key: string): boolean;
  typed(): boolean;
}
interface Kit {
  create(o: object): Change;
  staysMs(text: string): number;
  BACK_MS: number;
  ANSWER_MS: number;
  GIVE_MS: number;
}

// --- a clock --------------------------------------------------------------

interface Timer {
  at: number;
  n: number;
  f: (() => void) | null;
}
let now = 0;
let seq = 0;
let timers: Timer[] = [];
const later = (f: () => void, ms: number): Timer => {
  const t = { at: now + ms, n: seq++, f };
  timers.push(t);
  return t;
};
const pass = (ms: number): void => {
  const end = now + ms;
  for (;;) {
    const due = timers
      .filter(t => t.f !== null && t.at <= end)
      .sort((a, b) => a.at - b.at || a.n - b.n)[0];
    if (!due) break;
    now = Math.max(now, due.at);
    const { f } = due;
    due.f = null;
    timers = timers.filter(t => t.f !== null);
    f!();
  }
  now = end;
};
beforeEach(() => {
  now = 1_000_000;
  timers = [];
});

const kit = (): Kit => {
  const root: { HbmChange?: Kit } = {};
  const box = vm.createContext(root);
  vm.runInContext(readFileSync(file, 'utf8'), box);
  return root.HbmChange!;
};

// --- a page and an app ------------------------------------------------------

/** What happens to one request: how long there and back, or lost. */
interface Way {
  there?: number | null;
  back?: number | null;
  /** The answer once more, so much later. */
  twice?: number;
  /** An error comes back after this, whatever the app does. */
  error?: number;
  say?: string;
}
type Net = (body: Record<string, unknown>, n: number) => Way;

function open(net: Net = () => ({}), settings: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(settings));
  const writes: string[] = [];
  let app = new PageChanges({
    settings: () => ({
      get: k => store.get(k) ?? null,
      set: (k, v) => {
        writes.push(`${k}=${JSON.stringify(v)}`);
        store.set(k, v);
      },
    }),
    // Another clock than that of the phone.
    now: () => now + 5_000_000,
  });
  const asked: Array<Record<string, unknown>> = [];
  let drawn = 0;
  const HbmChange = kit();
  const change = HbmChange.create({
    post: (
      body: Record<string, unknown>,
      done: (err: unknown, a?: unknown) => void
    ) => {
      const sent = JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
      asked.push(sent);
      const w = { there: 20, back: 20, ...net(sent, asked.length) };
      if (w.error !== undefined)
        later(() => done(w.say ?? 'no connection'), w.error);
      if (w.there === null) return;
      later(() => {
        const a = JSON.stringify(app.do(sent));
        if (w.back === null || w.error !== undefined) return;
        const give = () => done(null, JSON.parse(a));
        later(give, w.back);
        if (w.twice !== undefined) later(give, w.back + w.twice);
      }, w.there);
    },
    later,
    never: (t: Timer) => void (t.f = null),
    now: () => now,
    draw: () => drawn++,
  });
  const said: string[] = [];
  const failed: string[] = [];
  /** What the screen shows for a setting, and what it knows to be stored. */
  const screen: Record<string, unknown> = {};
  const known: Record<string, unknown> = {};
  const look = (): void => {
    const { line } = change;
    const l = line();
    const text =
      l === null ? '-' : l.busy ? (l.slow ? 'slow' : 'busy') : l.text;
    if (said.at(-1) !== text) said.push(text);
  };
  const job = (key: string, value: unknown): Job => ({
    key,
    parts: [{ path: [], value }],
    say: () => `${key} ${String(value)}`,
    done: a => {
      known[key] = a.value;
      if (!change.waits(key)) screen[key] = a.value;
    },
    failed: (why, a) => {
      if (a && a.value !== undefined) known[key] = a.value;
      screen[key] = known[key];
      failed.push(`not ${key}: ${why}`);
      return failed.at(-1)!;
    },
    undone: a => `back ${key} ${String(a.value)}`,
    redo: a => void (screen[key] = known[key] = a.value),
    stuck: (why, a) => {
      if (a) screen[key] = known[key] = a.value;
      return `stuck ${key}: ${why}`;
    },
    sure: () => void said.push(`sure ${key}`),
    unsure: a => {
      screen[key] = known[key] = a.value;
      return `nobody knows ${key}`;
    },
  });
  return {
    HbmChange,
    change,
    asked,
    writes,
    store,
    screen,
    known,
    said,
    failed,
    look,
    job,
    drawn: () => drawn,
    /** A request comes in at the app, whoever still waits for it. */
    arrive: (body: Record<string, unknown>) => app.do(body),
    tap: (key: string, value: unknown) => {
      if (!(key in known)) known[key] = store.get(key) ?? null;
      screen[key] = value;
      change.send(job(key, value));
    },
    /** The app starts again: it forgets what it answered. */
    restart: () => {
      app = new PageChanges({
        settings: () => ({
          get: k => store.get(k) ?? null,
          set: (k, v) => void store.set(k, v),
        }),
        now: () => now + 5_000_000,
      });
    },
  };
}

describe('one tap', () => {
  it('says what happened, with a way back for eight seconds', () => {
    const p = open(() => ({}), { emsShave: false });
    p.tap('emsShave', true);
    expect(p.change.line()).toBeNull();
    expect(p.change.busy()).toBe(true);
    pass(40);
    expect(p.store.get('emsShave')).toBe(true);
    expect(p.change.line()).toEqual({
      text: 'emsShave true',
      bad: false,
      back: true,
    });
    pass(7999);
    expect(p.change.line()!.back).toBe(true);
    pass(1);
    expect(p.change.line()).toBeNull();
    // Too late now, also for a finger that was already on its way.
    p.change.back();
    pass(1000);
    expect(p.store.get('emsShave')).toBe(true);
    expect(p.asked).toHaveLength(1);
  });

  it('a long sentence stays longer, up to fifteen seconds', () => {
    const { staysMs, BACK_MS } = open().HbmChange;
    expect(BACK_MS).toBe(8000);
    expect(staysMs('Opgeslagen.')).toBe(8000);
    expect(staysMs('x'.repeat(120))).toBe(10_800);
    expect(staysMs('x'.repeat(900))).toBe(15_000);
  });

  it('"Terug" puts back what stood there, and tells it', () => {
    const p = open(() => ({}), { emsShaveW: 3000 });
    p.tap('emsShaveW', 4500);
    pass(40);
    p.change.back();
    // Pressed twice: once.
    p.change.back();
    pass(40);
    expect(p.store.get('emsShaveW')).toBe(3000);
    expect(p.screen.emsShaveW).toBe(3000);
    expect(p.change.line()).toMatchObject({
      text: 'back emsShaveW 3000',
      back: false,
    });
    expect(p.asked).toHaveLength(2);
    expect(p.asked[1]).toMatchObject({ undo: p.asked[0]!.id });
  });

  it('it stood like that already: said, without a way back', () => {
    const p = open(() => ({}), { emsShave: true });
    p.tap('emsShave', true);
    pass(40);
    expect(p.change.line()).toMatchObject({ back: false, bad: false });
    expect(p.writes).toEqual([]);
  });

  it('refused by the app: the old value is back, with why', () => {
    const p = open(() => ({}), { emsShaveW: 3000 });
    p.tap('emsShaveW', 99);
    pass(40);
    expect(p.screen.emsShaveW).toBe(3000);
    expect(p.change.line()).toEqual({
      text: 'not emsShaveW: value',
      bad: true,
      back: false,
    });
    // An error stays until something else is done.
    pass(600_000);
    expect(p.change.line()!.bad).toBe(true);
    p.tap('emsShaveW', 3100);
    pass(40);
    expect(p.change.line()!.bad).toBe(false);
  });

  it('changed elsewhere meanwhile: "Terug" leaves it, and says so', () => {
    const p = open(() => ({}), { emsShaveW: 3000 });
    p.tap('emsShaveW', 4500);
    pass(40);
    p.store.set('emsShaveW', 6000);
    p.change.back();
    pass(40);
    expect(p.store.get('emsShaveW')).toBe(6000);
    expect(p.screen.emsShaveW).toBe(6000);
    expect(p.change.line()).toMatchObject({
      text: 'stuck emsShaveW: changed',
      bad: true,
    });
  });

  it('a way back of its own (the limits of the battery)', () => {
    const p = open();
    let went = 0;
    p.change.tell({ text: 'sent', back: () => went++ });
    expect(p.change.line()).toMatchObject({ text: 'sent', back: true });
    p.change.back();
    p.change.back();
    expect(went).toBe(1);
    expect(p.change.line()).toBeNull();
    expect(p.asked).toEqual([]);
  });
});

describe('taps right after each other', () => {
  it('arrive in their order, one at a time', () => {
    // The first is slow, the later ones are fast.
    const p = open((_, n) => ({ there: n === 1 ? 3000 : 5 }));
    p.tap('emsShaveW', 2000);
    p.tap('emsShaveW', 2100);
    p.tap('emsShave', true);
    p.tap('emsShaveW', 2200);
    pass(2000);
    expect(p.asked).toHaveLength(1);
    pass(10_000);
    expect(p.writes).toEqual([
      'emsShaveW=2000',
      'emsShaveW=2100',
      'emsShave=true',
      'emsShaveW=2200',
    ]);
    expect(p.screen).toEqual({ emsShaveW: 2200, emsShave: true });
  });

  it('"Terug" is for the last one, and only once that is stored', () => {
    const p = open(() => ({}), { emsShaveW: 2000, emsShave: false });
    p.tap('emsShaveW', 2100);
    pass(40);
    expect(p.change.line()!.back).toBe(true);
    p.tap('emsShave', true);
    // Now it would be the way back of another tap than the last.
    expect(p.change.line()!.back).toBe(false);
    p.change.back();
    pass(40);
    expect(p.change.line()).toMatchObject({
      text: 'emsShave true',
      back: true,
    });
    p.change.back();
    pass(40);
    expect(p.store.get('emsShave')).toBe(false);
    expect(p.store.get('emsShaveW')).toBe(2100);
  });

  it('two devices: neither takes a choice of the other away', () => {
    const a = open(() => ({}), { emsShaveW: 2000 });
    a.tap('emsShaveW', 2500);
    pass(40);
    a.store.set('emsShave', true);
    a.tap('emsSunHold', true);
    pass(40);
    expect(Object.fromEntries(a.store)).toEqual({
      emsShaveW: 2500,
      emsShave: true,
      emsSunHold: true,
    });
  });
});

describe('a bad network', () => {
  it('slow: it says that it is under way', () => {
    const p = open(() => ({ there: 4000 }));
    p.tap('emsShave', true);
    pass(699);
    expect(p.change.line()).toBeNull();
    pass(1);
    expect(p.change.line()).toMatchObject({ busy: true });
    pass(3400);
    expect(p.change.line()).toMatchObject({ text: 'emsShave true' });
  });

  it('the request got lost: asked again by itself, stored once', () => {
    const p = open((_, n) => (n === 1 ? { there: null } : {}));
    p.tap('emsShave', true);
    pass(8100);
    expect(p.asked).toHaveLength(2);
    expect(p.asked[1]!.id).toBe(p.asked[0]!.id);
    expect(p.writes).toEqual(['emsShave=true']);
    expect(p.change.line()).toMatchObject({
      text: 'emsShave true',
      back: true,
    });
  });

  it('the answer got lost: asked again, stored once, and still a way back', () => {
    const p = open((_, n) => (n === 1 ? { back: null } : {}), {
      emsShaveW: 2000,
    });
    p.tap('emsShaveW', 2500);
    pass(8100);
    expect(p.writes).toEqual(['emsShaveW=2500']);
    p.change.back();
    pass(40);
    expect(p.store.get('emsShaveW')).toBe(2000);
  });

  it('the answer comes twice, or long after the next tap: nothing moves', () => {
    const p = open((_, n) => ({ twice: n === 1 ? 5000 : 30 }), {
      emsShaveW: 2000,
    });
    p.tap('emsShaveW', 2500);
    pass(1000);
    p.tap('emsShaveW', 3000);
    pass(1000);
    expect(p.change.line()).toMatchObject({
      text: 'emsShaveW 3000',
      back: true,
    });
    pass(5000);
    expect(p.change.line()).toMatchObject({
      text: 'emsShaveW 3000',
      back: true,
    });
    expect(p.screen.emsShaveW).toBe(3000);
    expect(p.store.get('emsShaveW')).toBe(3000);
  });

  it('Homey is gone: given up, the old value back, the taps that waited too', () => {
    const p = open(() => ({ there: null }), {
      emsShaveW: 2000,
      emsShave: false,
    });
    p.tap('emsShaveW', 2500);
    p.tap('emsShave', true);
    p.tap('emsShaveW', 2600);
    pass(9000);
    expect(p.change.line()).toMatchObject({ busy: true, slow: true });
    pass(p.HbmChange.GIVE_MS);
    expect(p.screen).toEqual({ emsShaveW: 2000, emsShave: false });
    expect(p.change.line()).toMatchObject({
      text: 'not emsShaveW: no_answer',
      bad: true,
    });
    // Only the first was ever sent.
    expect(new Set(p.asked.filter(b => b.key).map(b => b.id)).size).toBe(1);
    expect(p.change.busy()).toBe(false);
    expect(p.change.unsure()).toBe(true);
  });

  it('errors at once: a few tries, then given up', () => {
    const p = open(() => ({ there: null, error: 10 }));
    p.tap('emsShave', true);
    pass(9800);
    expect(p.asked.filter(b => b.key)).toHaveLength(4);
    expect(p.change.line()!.bad).toBe(true);
    expect(p.screen.emsShave).toBeNull();
  });

  it('back again: it is sure that it was not stored, and never will be', () => {
    let down = true;
    const p = open(() => ({ there: down ? null : 20 }));
    pass(60_000); // the app has been running for a while
    p.tap('emsShave', true);
    pass(25_000);
    expect(p.change.unsure()).toBe(true);
    down = false;
    pass(6000);
    expect(p.change.unsure()).toBe(false);
    expect(p.said).toContain('sure emsShave');
    // The request that stood waiting somewhere comes in now.
    p.arrive(p.asked[0]!);
    expect(p.store.has('emsShave')).toBe(false);
  });

  it('it was stored after all: said, on the screen, with a way back', () => {
    // The request got there; every answer got lost for a while.
    let deaf = true;
    const p = open(() => (deaf ? { back: null } : {}), { emsShaveW: 2000 });
    p.tap('emsShaveW', 2500);
    pass(25_000);
    expect(p.store.get('emsShaveW')).toBe(2500);
    expect(p.screen.emsShaveW).toBe(2000);
    expect(p.change.line()!.bad).toBe(true);
    deaf = false;
    pass(6000);
    expect(p.screen.emsShaveW).toBe(2500);
    expect(p.change.line()).toMatchObject({
      text: 'emsShaveW 2500',
      back: true,
    });
    p.change.back();
    pass(40);
    expect(p.store.get('emsShaveW')).toBe(2000);
    expect(p.writes).toEqual(['emsShaveW=2500', 'emsShaveW=2000']);
  });

  it('an old tap that still comes in never goes over a newer one', () => {
    // The first request stands in a queue for 40 seconds.
    const p = open((b, n) => (n <= 3 && b.key ? { there: 40_000 } : {}), {
      emsShaveW: 2000,
    });
    p.tap('emsShaveW', 2500);
    pass(24_500);
    expect(p.change.line()!.bad).toBe(true);
    p.tap('emsShaveW', 3000);
    pass(40);
    expect(p.store.get('emsShaveW')).toBe(3000);
    pass(60_000);
    expect(p.writes).toEqual(['emsShaveW=3000']);
    expect(p.screen.emsShaveW).toBe(3000);
  });

  it('the page was closed: what it gave up is not stored any more', () => {
    const p = open((_, n) => (n === 1 ? {} : { there: 60_000 }), {
      emsShaveW: 2000,
    });
    // A first tap that goes well tells the page the clock of the app.
    p.tap('emsShave', true);
    pass(1000);
    p.tap('emsShaveW', 2500);
    pass(24_000);
    const bodies = p.asked.filter(b => b.key === 'emsShaveW');
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies.every(b => typeof b.by === 'number')).toBe(true);
    pass(120_000);
    expect(p.store.get('emsShaveW')).toBe(2000);
  });

  it('the app starts again in the middle: tried again, and stored', () => {
    const p = open((_, n) => (n === 1 ? { there: null, error: 300 } : {}));
    p.tap('emsShave', true);
    pass(500);
    p.restart();
    pass(2000);
    expect(p.store.get('emsShave')).toBe(true);
    expect(p.change.line()).toMatchObject({
      text: 'emsShave true',
      back: true,
    });
  });

  // The app forgets what it was asked when it starts again. Then "never seen"
  // says nothing, and doing it once more could undo what came since.
  it('it starts again after it was given up: what is stored now is shown', () => {
    let deaf = false;
    const p = open(() => (deaf ? { back: null } : {}), { emsShaveW: 2000 });
    p.tap('emsShave', true);
    pass(1000);
    deaf = true;
    p.tap('emsShaveW', 2500);
    pass(25_000);
    expect(p.store.get('emsShaveW')).toBe(2500);
    expect(p.screen.emsShaveW).toBe(2000);
    p.restart();
    p.store.set('emsShaveW', 3100); // on another phone
    deaf = false;
    pass(16_000);
    expect(p.change.unsure()).toBe(false);
    expect(p.said).not.toContain('sure emsShaveW');
    expect(p.screen.emsShaveW).toBe(3100);
    expect(p.change.line()).toMatchObject({
      text: 'nobody knows emsShaveW',
      bad: true,
    });
  });

  it('the same, and the first answer about it gets lost too', () => {
    let deaf = false;
    const p = open(() => (deaf ? { back: null } : {}), { emsShaveW: 2000 });
    p.tap('emsShave', true);
    pass(1000);
    deaf = true;
    p.tap('emsShaveW', 2500);
    pass(25_000);
    p.restart();
    pass(16_000); // asked what became of it: the app says it, nobody hears it
    deaf = false;
    pass(16_000);
    expect(p.change.unsure()).toBe(false);
    expect(p.said).not.toContain('sure emsShaveW');
    expect(p.screen.emsShaveW).toBe(2500);
  });

  it('a fault in what the page says does not hold up the next tap', () => {
    const p = open();
    p.change.send({
      ...p.job('emsShave', true),
      say: () => {
        throw new Error('no words');
      },
    });
    p.tap('emsShaveW', 2500);
    expect(() => pass(1000)).toThrow('no words'); // seen, not hidden
    pass(1000);
    expect(p.store.get('emsShaveW')).toBe(2500);
    expect(p.change.busy()).toBe(false);
    expect(p.change.line()).toMatchObject({ text: 'emsShaveW 2500' });
  });

  it('it starts again before the second try: not over something newer', () => {
    const p = open((_, n) => (n === 2 ? { back: null } : {}), {
      emsShaveW: 2000,
    });
    p.tap('emsShave', true);
    pass(1000);
    p.tap('emsShaveW', 2500); // stored, and the answer gets lost
    pass(4000);
    expect(p.store.get('emsShaveW')).toBe(2500);
    p.restart();
    p.store.set('emsShaveW', 3100);
    pass(6000);
    expect(p.store.get('emsShaveW')).toBe(3100);
    expect(p.screen.emsShaveW).toBe(3100);
    expect(p.change.line()).toMatchObject({
      text: 'not emsShaveW: lost',
      bad: true,
    });
  });

  it('Homey itself says that the app was not there: then it is simply done', () => {
    const p = open(
      (_, n) =>
        n === 2 ? { there: null, error: 100, say: 'App Not Ready' } : {},
      { emsShaveW: 2000 }
    );
    p.tap('emsShave', true);
    pass(1000);
    p.tap('emsShaveW', 2500);
    pass(200);
    p.restart();
    pass(3000);
    expect(p.store.get('emsShaveW')).toBe(2500);
    expect(p.change.line()).toMatchObject({ text: 'emsShaveW 2500' });
  });

  it('stops asking after ten minutes', () => {
    const p = open(() => ({ there: null }));
    p.tap('emsShave', true);
    pass(3_600_000);
    const n = p.asked.length;
    pass(3_600_000);
    expect(p.asked.length).toBe(n);
    expect(n).toBeLessThan(50);
  });
});

describe('an answer to a tap that was given up', () => {
  // It was stored, the answer got lost and the app started again. The second
  // try stood in a queue: "too late" then read as "it was not saved".
  it('of an app that started again since: nobody knows', () => {
    const p = open((b, n) =>
      n === 1
        ? {}
        : b.gone
          ? { there: null }
          : n === 2
            ? { back: null }
            : { there: 18_000 }
    );
    // A first tap that goes well tells the page the clock of the app.
    p.tap('emsShave', true);
    pass(1000);
    p.tap('emsShaveW', 2500);
    pass(2000);
    expect(p.store.get('emsShaveW')).toBe(2500);
    p.restart();
    pass(26_000);
    expect(p.said).not.toContain('sure emsShaveW');
    expect(p.change.line()!.text).toBe('nobody knows emsShaveW');
    expect(p.screen.emsShaveW).toBe(2500);
    expect(p.change.unsure()).toBe(false);
  });
});

describe('the page goes out of sight with taps that wait', () => {
  it('all go in one message; back in time each is told as ever', () => {
    const p = open((_, n) => (n === 1 ? { back: 3000 } : {}));
    p.tap('emsSunHold', true);
    p.tap('emsShave', true);
    pass(100);
    p.change.hurry();
    pass(100);
    expect(p.store.get('emsShave')).toBe(true);
    expect(p.asked[1]).toMatchObject({
      key: 'emsSunHold',
      and: [{ key: 'emsShave' }],
    });
    pass(5000);
    expect(p.writes).toEqual(['emsSunHold=true', 'emsShave=true']);
    expect(p.change.line()).toMatchObject({
      text: 'emsShave true',
      back: true,
    });
  });

  // They were called "not saved" and went back on the screen, and they stood
  // in the settings.
  it('back much later: not sure of any of them, and then it is', () => {
    let deaf = true;
    const p = open(() => (deaf ? { back: null } : {}), { emsShaveW: 2000 });
    pass(60_000); // the app has been running for a while
    p.tap('emsSunHold', true);
    p.tap('emsShaveW', 2500);
    pass(100);
    p.change.hurry();
    p.tap('emsShave', true); // after it: this one never went
    pass(25_000);
    expect(p.store.get('emsShaveW')).toBe(2500);
    expect(p.failed).toEqual([
      'not emsShave: not_sent',
      'not emsShaveW: no_answer',
      'not emsSunHold: no_answer',
    ]);
    expect(p.screen).toEqual({
      emsSunHold: null,
      emsShaveW: 2000,
      emsShave: null,
    });
    deaf = false;
    pass(6000);
    expect(p.screen).toEqual({
      emsSunHold: true,
      emsShaveW: 2500,
      emsShave: null,
    });
    expect(p.change.unsure()).toBe(false);
    expect(p.change.line()).toMatchObject({ text: 'emsShaveW 2500' });
  });

  it('and the app started again since: not done once more', () => {
    let deaf = true;
    const p = open(() => (deaf ? { back: null } : {}), { emsShaveW: 2000 });
    // A first tap that goes well tells the page the clock of the app.
    deaf = false;
    p.tap('emsNoOther', true);
    pass(1000);
    deaf = true;
    p.tap('emsSunHold', true);
    p.tap('emsShaveW', 2500);
    pass(100);
    p.change.hurry();
    pass(2000);
    p.restart();
    p.store.set('emsShaveW', 3000); // chosen on another phone
    deaf = false;
    pass(20_000);
    expect(p.store.get('emsShaveW')).toBe(3000);
    expect(p.screen.emsShaveW).toBe(3000);
  });
});

describe('a field that is being typed in', () => {
  it('is saved when it is left, and when the sheet goes first', () => {
    const p = open();
    const field = {};
    let saved = 0;
    p.change.typing(field, () => saved++);
    p.change.typing(field, () => saved++);
    expect(p.change.typed()).toBe(true);
    expect(p.change.flush()).toEqual([]);
    expect(saved).toBe(1);
    expect(p.change.typed()).toBe(false);
    p.change.typing(field, () => saved++);
    expect(p.change.left(field)).toBe(true);
    expect(p.change.left(field)).toBe(false);
    expect(p.change.flush()).toEqual([]);
    expect(saved).toBe(1);
  });

  // "240" on the way from 2400 to 1800: the page that went kept 240 W.
  it('half a number: not when the page goes, and still when it is left', () => {
    const p = open();
    const field = {};
    let saved = 0;
    let half = true;
    const type = (): void =>
      p.change.typing(
        field,
        () => saved++,
        () => half
      );
    type();
    p.change.hurry();
    p.change.leave(field, true);
    expect(saved).toBe(0);
    expect(p.change.typed()).toBe(true); // still open, for who comes back
    half = false;
    p.change.hurry();
    expect(saved).toBe(1);
    half = true;
    for (const left of [
      () => p.change.leave(field),
      () => p.change.save(),
      () => p.change.flush(),
    ]) {
      type();
      const was = saved;
      left();
      expect(saved).toBe(was + 1);
      expect(p.change.typed()).toBe(false);
    }
    // A field that knows of no such thing, a name: as ever.
    p.change.typing(field, () => saved++);
    p.change.hurry();
    expect(saved).toBe(5);
  });

  it('no number in it: named when the sheet goes, and put back', () => {
    const p = open();
    const field = { value: '4,8,5' };
    p.change.typing(field, () =>
      p.change.wrong(field, 'Capaciteit', () => (field.value = '7,2'))
    );
    expect(p.change.flush()).toEqual(['Capaciteit']);
    expect(field.value).toBe('7,2');
    expect(p.change.typed()).toBe(false);
    // Typed again: then it is not wrong any more.
    p.change.wrong(field, 'Capaciteit');
    p.change.typing(field, () => undefined);
    expect(p.change.flush()).toEqual([]);
  });

  it('nothing is drawn anew under the hands of who types', () => {
    const p = open();
    const field = {};
    const drawn: string[] = [];
    p.change.calm(() => drawn.push('now'));
    p.change.typing(field, () => undefined);
    p.change.calm(() => drawn.push('later'));
    expect(drawn).toEqual(['now']);
    p.change.left(field);
    expect(drawn).toEqual(['now', 'later']);
  });
});

describe('many taps on a network that does everything wrong', () => {
  /**
   * Requests and answers that are slow, lost, doubled or an error, a Homey
   * that is away for a while, a finger that is faster than all of it. At any
   * moment: the store only changes by a tap or its way back; and at the end,
   * when the network is well again, the screen shows what is stored.
   */
  it.each(Array.from({ length: 40 }, (_, i) => i + 1))('round %i', round => {
    let s = round * 104_729;
    const r = (n: number): number =>
      Math.floor(((s = (s * 48_271) % 2_147_483_647) / 2_147_483_647) * n);
    let good = false;
    let downTill = 0;
    const p = open(
      () => {
        if (good) return {};
        if (now < downTill) return { there: null };
        const x = r(100);
        if (x < 8) return { there: null };
        if (x < 16) return { back: null };
        if (x < 22) return { error: r(9000), there: r(2) ? null : r(30_000) };
        if (x < 30) return { there: r(40_000), back: r(3000) };
        if (x < 40) return { twice: r(20_000) };
        return { there: r(1500), back: r(1500) };
      },
      { emsShaveW: 2000, emsShave: false, emsSunHold: false, weekStart: 'mon' }
    );
    const VALUES: Record<string, unknown[]> = {
      emsShaveW: [2000, 2500, 3000, 3500, 4000],
      emsShave: [true, false],
      emsSunHold: [true, false],
      weekStart: ['mon', 'sun'],
    };
    const keys = Object.keys(VALUES);
    for (const k of keys) p.known[k] = p.screen[k] = p.store.get(k);
    for (let i = 0; i < 120; i++) {
      if (r(25) === 0) downTill = now + r(60_000);
      if (r(4) === 0) p.change.back();
      else {
        const k = keys[r(keys.length)]!;
        const v = VALUES[k]!;
        p.tap(k, v[r(v.length)]);
      }
      pass(r(3) === 0 ? r(12_000) : r(900));
      const l = p.change.line();
      // It never says "saved" of something that is not.
      if (l && !l.bad && !l.busy && /^ems|^week/.test(l.text) && l.back) {
        const [k, v] = l.text.split(' ');
        expect(String(p.store.get(k!))).toBe(v);
      }
    }
    // Homey is well again: every doubt goes, and the screen is right.
    good = true;
    pass(200_000);
    expect(p.change.busy()).toBe(false);
    expect(p.change.unsure()).toBe(false);
    for (const k of keys) expect(p.screen[k], k).toBe(p.store.get(k));
  });
});
