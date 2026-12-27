import { describe, expect, it } from 'vitest';
import type {
  BackupAsk,
  BackupGot,
  BackupJob,
  BackupPart,
  BackupPut,
  BackupView,
} from '../../lib/backup/types';
import { SQLITE_SCHEMA_VERSION } from '../../lib/db/sqlite-storage';
import { VOORBEELDEN } from '../backup/examples';
import {
  boxes,
  el,
  flat,
  HbmBackup,
  parts,
  screen,
  sections,
  tap,
  text,
  words,
  type Drawn,
  type Role,
  type Section,
} from './backup-kit';
import { FakeEl } from './page-runner';

/**
 * 0.7.2: settings/backup.js by itself: a file on its way to Homey and back, over
 * a line that refuses, loses and forgets things, and an app that starts again
 * meanwhile. What each state says is in backup-page.test.ts.
 */

const KB = 1024;
const view = (name: string): BackupView => structuredClone(VOORBEELDEN[name]!);
const rest = (): BackupView => view('rust_nog_niets');
const job = (more: Partial<BackupJob>): BackupView => ({
  ...rest(),
  job: { id: 'j1', kind: 'take', step: 'receive', pct: 0, ...more },
});
const receive = (got: number, size: number): BackupView =>
  job({ got, size, madeAt: '2027-03-12 21:14' });

type Done = (err: unknown, x?: unknown) => void;
interface World {
  s: Drawn;
  backup: {
    show(): void;
    look(): void;
    draw(): void;
    forget(): void;
    asks(): boolean;
    kept(): string;
  };
  /** The answers of the app; an Error is one, null is none at all, and a
   * Promise comes when it comes. */
  get: (path: string) => unknown;
  ask: (body: BackupAsk) => unknown;
  put: (body: BackupPut) => unknown;
  gets: string[];
  asked: BackupAsk[];
  puts: Array<BackupPut & { bytes: number }>;
  /** Everything that waits: how long, from when it was set. */
  waits: () => number[];
  /** The time goes on; everything that is due happens, and is awaited. */
  pass: (ms: number) => Promise<void>;
  now: () => number;
  open: boolean;
  text: () => string;
  lines: () => string[];
  went: string[];
  files: () => FakeEl[];
  links: () => FakeEl[];
  choose: (file: unknown) => Promise<void>;
  saved: Array<{ name: string; url: string }>;
  urls: string[];
  /** The file behind the last of them. */
  blob: Blob | null;
  /** So often the window of the browser to choose a file was opened. */
  opened: number;
  /** So often the page heard that something was drawn. */
  draws: number;
  /** Where the keyboard is; nowhere once that is not in the page any more. */
  active: FakeEl | null;
  /** Sets the mode; without: at once. */
  mode: ((done: (why: string | null) => void) => void) | null;
  revoked: string[];
}
const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
};

function world(
  first: BackupView,
  o: { role?: Role; coarse?: boolean; door?: string; auto?: boolean } = {}
): World {
  const s = boxes();
  let now = 1_000_000;
  let no = 0;
  let waiting: Array<{ id: number; at: number; ms: number; f: () => void }> =
    [];
  const urls: string[] = [];
  const revoked: string[] = [];
  const win = {
    Date: { now: () => now },
    setTimeout: (f: () => void, ms: number) => {
      waiting.push({ id: ++no, at: now + ms, ms, f });
      return no;
    },
    clearTimeout: (id: number) => {
      waiting = waiting.filter(x => x.id !== id);
    },
    Blob,
    URL: {
      createObjectURL: (b: Blob) => {
        w.blob = b;
        return `blob:${urls.push(`${b.size}`)}`;
      },
      revokeObjectURL: (u: string) => revoked.push(u),
    },
    matchMedia: () => ({ matches: o.coarse === true }),
  };
  const w = {
    s,
    get: () => first,
    ask: () => first,
    put: () => new Error('nobody'),
    gets: [],
    asked: [],
    puts: [],
    went: [],
    saved: [],
    urls,
    blob: null,
    opened: 0,
    draws: 0,
    active: null,
    mode: null,
    revoked,
    open: true,
    now: () => now,
    waits: () => waiting.map(x => x.ms).sort((a, b) => a - b),
  } as unknown as World;
  const answer = (x: unknown, done: Done): void => {
    // Never at once, as over a real line.
    if (x === null) return;
    if (x instanceof Promise) return void x.then(v => done(null, v));
    void Promise.resolve().then(() =>
      x instanceof Error ? done(x) : done(null, structuredClone(x))
    );
  };
  w.backup = HbmBackup.create({
    doc: {
      get activeElement() {
        // What was taken out of the page has no keyboard any more.
        return w.active && s.body.all().includes(w.active) ? w.active : s.body;
      },
      body: s.body,
      getElementById: (id: string) => s.body.querySelector(`#${id}`),
    },
    win,
    el: (...a: Parameters<typeof el>) => {
      const x = el(...a);
      x.focus = () => {
        x.focused = true;
        w.active = x;
      };
      if (a[0] === 'input') x.addEventListener('click', () => w.opened++);
      if (a[0] === 'a')
        x.addEventListener('click', () => {
          const { download, href } = x as unknown as Record<string, string>;
          w.saved.push({ name: download!, url: href! });
          // It hangs in the page at that moment, or a browser does nothing.
          expect(x.isConnected).toBe(true);
        });
      return x;
    },
    w: words(),
    role: o.role ?? 'frame',
    door: () => o.door ?? 'open',
    full: () => false,
    open: () => w.open,
    get: (path: string, done: Done) => {
      w.gets.push(path);
      answer(w.get(path), done);
    },
    ask: (b: BackupAsk, done: Done) => {
      w.asked.push(structuredClone(b));
      answer(w.ask(b), done);
    },
    put: (b: BackupPut, done: Done) => {
      w.puts.push({ ...b, bytes: Buffer.from(b.b64, 'base64').length });
      answer(w.put(b), done);
    },
    wide: (saves?: boolean) => w.went.push(saves ? 'wide, saves' : 'wide'),
    auto: () => o.auto === true && !w.saved.length,
    home: () => w.went.push('home'),
    shadow: (done: (why: string | null) => void) => {
      w.went.push('shadow');
      if (w.mode) w.mode(done);
      else done(null);
    },
    go: () => null,
    drawn: () => w.draws++,
  });
  w.pass = async ms => {
    const till = now + ms;
    await settle();
    for (;;) {
      const next = waiting
        .filter(x => x.at <= till)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      now = Math.max(now, next.at);
      waiting = waiting.filter(x => x !== next);
      next.f();
      await settle();
    }
    now = till;
  };
  w.lines = () => screen(s).map(l => l.trim());
  w.text = () => w.lines().join(' ');
  w.files = () => s.body.querySelectorAll('input[type="file"]');
  w.links = () => s.body.querySelectorAll('a');
  w.choose = async file => {
    tap(s, 'choose');
    const [x] = w.files();
    Object.assign(x!, { files: [file] });
    x!.fire('change');
    await settle();
  };
  return w;
}
const start = async (
  first: BackupView,
  o: Parameters<typeof world>[1] = {},
  more: (w: World) => void = () => undefined
): Promise<World> => {
  const w = world(first, o);
  more(w);
  w.backup.show();
  await settle();
  return w;
};
/** An answer that comes when it is told to. */
function later<X>() {
  let come: (x: X) => void = () => undefined;
  const at = new Promise<X>(r => (come = r));
  return { at, come: async (x: X) => (come(x), await settle()) };
}
const looks = (w: World): number => w.gets.filter(g => g === '/backup').length;
const B = (k: string, map: Record<string, string> = {}): string =>
  Object.entries(map).reduce(
    (t, [a, b]) => t.replace(`{${a}}`, b),
    flat(text(`backup.${k}`))
  );

/** A file as the app makes it: two lines, then this many bytes. */
function backupFile(bytes: number, more: Record<string, unknown> = {}): File {
  const label = { app: 'nl.syscheck.ems', v: '0.7.2', schema: 1, bytes };
  const head = `HBM-BACK-UP 1\n${JSON.stringify({ ...label, ...more })}\n`;
  const all = Buffer.alloc(head.length + bytes, 7);
  all.write(head);
  for (let i = head.length; i < all.length; i++) all[i] = (i * 31) % 251;
  return new File([all], 'x.hbm');
}
/** An app that takes such a file; `most`: larger parts are refused. */
function taker(w: World, most = Infinity) {
  const app = { got: 0, size: 0, bytes: [] as Buffer[], step: '' };
  const say = (): BackupView =>
    app.step === ''
      ? receive(app.got, app.size)
      : job({ step: 'check', pct: 10 });
  w.ask = b => {
    if (b.do === 'take') app.size = b.size;
    return b.do === 'stop' ? rest() : say();
  };
  w.get = () => (app.size ? say() : rest());
  w.put = b => {
    const x = Buffer.from(b.b64, 'base64');
    if (x.length > most) return new Error('413');
    if (b.at === app.got) {
      app.got += x.length;
      app.bytes.push(x);
    }
    if (app.got === app.size) app.step = 'check';
    return { id: b.id, got: app.got } satisfies BackupGot;
  };
  return app;
}
const whole = async (f: File, app: { bytes: Buffer[] }): Promise<boolean> =>
  Buffer.concat(app.bytes).equals(Buffer.from(await f.arrayBuffer()));

describe('the first bytes of a file tell what it is', () => {
  const { head, FORM, SCHEMA } = HbmBackup as unknown as {
    head: (b: Uint8Array, size: number) => unknown;
    FORM: number;
    SCHEMA: number;
  };
  const look = async (f: File, size = f.size): Promise<unknown> =>
    head(new Uint8Array(await f.arrayBuffer()), size);
  const of = (x: string): Promise<unknown> => look(new File([x], 'x'));

  it('knows the shapes this app makes', () => {
    expect(FORM).toBe(1);
    expect(SCHEMA).toBe(SQLITE_SCHEMA_VERSION);
  });
  it('nothing wrong with a whole one', async () => {
    expect(await look(backupFile(5000))).toBeNull();
    // Only the first 8 kB are looked at.
    expect(await look(backupFile(50_000))).toBeNull();
  });
  it('an export, or something else', async () => {
    expect(await of('time,ts,signal\n1,2,3')).toEqual({ code: 'export' });
    expect(await of('"id","x"\n')).toEqual({ code: 'export' });
    expect(await of('\ufefftime;ts;signal\n')).toEqual({ code: 'export' });
    expect(await of('timetable,x\n')).toEqual({ code: 'not_ours' });
    // Cut off in its first line: damaged, not "of a newer version".
    expect(await of('HBM-BACK-UP 99')).toEqual({ code: 'damaged' });
    // Or in its second: what it says about itself is not whole.
    // (As long as it says that it is.)
    const label = '{"app":"nl.syscheck.ems","v":"0.7.2","schema":1,"bytes":00}';
    const cut = (n: string): string =>
      `HBM-BACK-UP 1\n${label.replace('00', n)}x`;
    const whole = cut(String(cut('00').length));
    expect(whole).toContain(`"bytes":${whole.length}}`);
    expect(await of(whole)).toEqual({ code: 'damaged' });
    expect(await of('PK\u0003\u0004')).toEqual({ code: 'not_ours' });
    expect(await of('')).toEqual({ code: 'not_ours' });
    expect(await of('see HBM-BACK-UP 1\n')).toEqual({ code: 'not_ours' });
  });
  it('a newer shape of the file, or of the database in it', async () => {
    expect(await of('HBM-BACK-UP 2\n{}\n')).toEqual({ code: 'newer', v: null });
    expect(await look(backupFile(10, { schema: 2, v: '0.9.0' }))).toEqual({
      code: 'newer',
      v: '0.9.0',
    });
  });
  it('not all of it, or too much', async () => {
    const f = backupFile(3_000_000);
    expect(await look(f, f.size - 2_000_000)).toEqual({
      code: 'half',
      missingMb: 2,
    });
    expect(await look(f, f.size + 1)).toEqual({ code: 'damaged' });
  });
  it.each([
    ['cut off in the first line', 'HBM-BACK-UP 1'],
    ['cut off in the label', 'HBM-BACK-UP 1\n{"app":"nl.syscheck.ems","v":'],
    ['no label', 'HBM-BACK-UP 1\n#####\nabc'],
    ['an empty label', 'HBM-BACK-UP 1\nnull\nabc'],
    [
      'the label of another app',
      'HBM-BACK-UP 1\n{"app":"x","v":"1","schema":1,"bytes":3}\nabc',
    ],
    [
      'a label without its version',
      'HBM-BACK-UP 1\n{"app":"nl.syscheck.ems","schema":1,"bytes":3}\nabc',
    ],
    [
      'a label without the shape of the database',
      'HBM-BACK-UP 1\n{"app":"nl.syscheck.ems","v":"1","bytes":3}\nabc',
    ],
    [
      'a label without its size',
      'HBM-BACK-UP 1\n{"app":"nl.syscheck.ems","v":"1","schema":1}\nabc',
    ],
  ])('damaged: %s', async (_, x) => {
    expect(await of(x)).toEqual({ code: 'damaged' });
  });
});

describe('it looks again as long as something can change by itself', () => {
  it.each([
    ['maken_kopie', 1000],
    ['maken_inpakken', 1000],
    ['nakijken', 1000],
    ['samenvoegen', 1000],
    ['binnenhalen', 2000],
    ['app_start_nog_op', 3000],
  ])('%s: after %i ms', async (name, ms) => {
    const w = await start(view(name));
    expect(w.gets).toHaveLength(1);
    await w.pass(ms - 1);
    expect(w.gets).toHaveLength(1);
    await w.pass(1);
    expect(w.gets).toHaveLength(2);
  });
  it.each([
    'gemaakt',
    'goed',
    'goed_wachten',
    'klaar_voor_herstart',
    'terug_proef',
    'terug_geen_plan',
    'terug_accu_onbekend',
    'terug_accu_stil',
  ])('%s: every five seconds', async name => {
    const w = await start(view(name));
    await w.pass(4999);
    expect(w.gets).toHaveLength(1);
    await w.pass(1);
    expect(w.gets).toHaveLength(2);
    await w.pass(5000);
    expect(w.gets).toHaveLength(3);
  });
  it('“Kijk opnieuw”: what he just added is in the next answer, so that comes soon', async () => {
    const w = await start(view('goed_accu_mist'));
    tap(w.s, 'restore');
    // The app asks Homey, and answers before Homey did.
    w.ask = () => view('goed_accu_mist');
    tap(w.s, 'look');
    await settle();
    expect(w.text()).toContain(B('need_battery'));
    w.get = () => view('goed');
    await w.pass(1000);
    expect(w.gets).toHaveLength(2);
    expect(w.text()).toContain(B('ask_what'));
    // Once; after that every five seconds, as before.
    await w.pass(4999);
    expect(w.gets).toHaveLength(2);
    await w.pass(1);
    expect(w.gets).toHaveLength(3);
  });
  it.each([
    'rust_nog_niets',
    'rust_met_laatste',
    'terug_zeker',
    'terug_alles_gedaan',
    'vanzelf_terug',
    'niet_op_tijd',
    'fout_half',
    'geen_database',
    'oude_homey',
    'vorige_app_stuurt',
  ])('%s: only when the page does (every minute)', async name => {
    const w = await start(view(name));
    await w.pass(600_000);
    expect(w.gets).toHaveLength(1);
    w.backup.look();
    await settle();
    expect(w.gets).toHaveLength(2);
  });
  it('while the app steers and he wants to go back: it goes on by itself', async () => {
    const w = await start(view('vorige_accu_zegt_niets'));
    tap(w.s, 'undo');
    expect(w.text()).toBe(`${B('steers_owed')} [Annuleren]`);
    w.get = () => ({ ...view('vorige_accu_zegt_niets'), steers: null });
    await w.pass(5000);
    expect(w.text()).toContain(B('undo_before', { date: '15 maart' }));
    // Nothing keeps it back now, so nothing is waited for.
    await w.pass(60_000);
    expect(w.gets).toHaveLength(2);
  });
  it('not while the sheet is out of sight; then once it is back', async () => {
    const w = await start(view('maken_inpakken'));
    w.open = false;
    await w.pass(60_000);
    expect(w.gets).toHaveLength(1);
    w.open = true;
    w.backup.show();
    await settle();
    expect(w.gets).toHaveLength(2);
    await w.pass(1000);
    expect(w.gets).toHaveLength(3);
  });
  it('one question at a time, also when the page asks as well', async () => {
    const w = await start(view('maken_inpakken'), {}, x => {
      x.get = () => null;
    });
    w.backup.look();
    w.backup.look();
    expect(w.gets).toHaveLength(1);
    // No answer in 20 s: then once more.
    await w.pass(20_000);
    expect(w.text()).toContain(B('no_answer'));
    w.get = () => view('maken_inpakken');
    await w.pass(3000);
    expect(w.text()).not.toContain(B('no_answer'));
  });
});

describe('a file on its way to Homey', () => {
  const FULL = 256 * KB;
  it('in parts of 256 kB, and nothing else is asked meanwhile', async () => {
    const f = backupFile(900 * KB);
    const w = await start(rest());
    const app = taker(w);
    await w.choose(f);
    await w.pass(0);
    const [take] = w.asked as [Extract<BackupAsk, { do: 'take' }>];
    expect(take).toEqual({
      do: 'take',
      head: Buffer.from(await f.slice(0, 8192).arrayBuffer()).toString(
        'base64'
      ),
      size: f.size,
    });
    expect(w.puts.map(p => [p.id, p.at, p.bytes])).toEqual([
      ['j1', 0, FULL],
      ['j1', FULL, FULL],
      ['j1', 2 * FULL, FULL],
      ['j1', 3 * FULL, f.size - 3 * FULL],
    ]);
    expect(await whole(f, app)).toBe(true);
    // Once before, and at once when all of it is in.
    expect(w.gets).toEqual(['/backup', '/backup']);
    expect(w.text()).toContain(B('take_check', { pct: '10' }));
  });

  it('says how far it is, and to leave this window open', async () => {
    const w = await start(rest());
    taker(w);
    let hold = false;
    const put = w.put;
    w.put = b => (hold ? null : put(b));
    const f = backupFile(12_000_000);
    const seen: string[] = [];
    const was = w.put;
    w.put = b => {
      seen.push(w.text());
      if (b.at > 5_000_000) hold = true;
      return was(b);
    };
    await w.choose(f);
    await w.pass(0);
    expect(w.lines()[0]).toBe(
      B('take_send', { made: '12 maart 2027, 21:14', got: '5', size: '12' })
    );
    expect(w.lines()[1]).toBe(B('take_stay'));
    expect(w.lines()[2]).toBe('[Stop]');
    const bar = w.s.byId('bkNow').querySelector('.bk-bar')!;
    expect(bar.attrs['aria-valuenow']).toBe('44');
    expect((bar.children[0] as FakeEl).style.width).toBe('44%');
    expect(seen.length).toBeGreaterThan(10);
  });

  it('goes on where it was, when the app has a part of it already', async () => {
    const f = backupFile(700 * KB);
    const w = await start(rest());
    const app = taker(w);
    app.got = 300_000;
    app.bytes = [Buffer.from(await f.slice(0, 300_000).arrayBuffer())];
    await w.choose(f);
    await w.pass(0);
    expect(w.puts[0]!.at).toBe(300_000);
    expect(await whole(f, app)).toBe(true);
  });

  it('before the first answer: leave it open, and nothing about the file', async () => {
    const f = backupFile(900 * KB);
    const w = await start(rest());
    const app = taker(w);
    const put = w.put;
    // Slowly: twelve seconds a part.
    let slow = later<BackupGot>();
    w.put = () => slow.at;
    await w.choose(f);
    expect(w.lines()).toEqual([
      B('take_send', { made: '12 maart 2027, 21:14', got: '0,1', size: '0,9' }),
      B('take_stay'),
      '[Stop]',
    ]);
    for (let i = 0; i < 2; i++) {
      await w.pass(12_000);
      // He sends it himself: not asked to choose it, and no other question.
      expect(w.text()).not.toContain(B('take_same'));
      w.backup.look();
      expect(looks(w)).toBe(1);
      const { come } = slow;
      slow = later<BackupGot>();
      await come(put(w.puts.at(-1)!) as BackupGot);
    }
    w.put = put;
    w.get = () => null;
    await slow.come(put(w.puts.at(-1)!) as BackupGot);
    await w.pass(0);
    expect(await whole(f, app)).toBe(true);
    // All of it is in; how that looks is not known yet.
    expect(w.lines()[0]).toContain('0,9 van 0,9 MB');
    // What waits for an answer goes when there is one.
    expect(w.waits().length).toBeLessThan(3);
  });
  it('an answer after the waiting time does not start a second row', async () => {
    const f = backupFile(900 * KB);
    const w = await start(rest());
    const app = taker(w);
    const put = w.put;
    const first = later<BackupGot>();
    let one: BackupGot | null = null;
    w.put = b => {
      if (one) return put(b);
      one = put(b) as BackupGot;
      return first.at;
    };
    await w.choose(f);
    await w.pass(20_000);
    const second = later<BackupGot>();
    w.put = () => second.at;
    await w.pass(3000);
    const n = w.puts.length;
    await first.come(one!);
    expect(w.puts).toHaveLength(n);
    w.put = put;
    await second.come(put(w.puts.at(-1)!) as BackupGot);
    expect(await whole(f, app)).toBe(true);
  });
  it('a part that is refused goes again in smaller ones, without a word', async () => {
    const f = backupFile(400 * KB);
    const w = await start(rest());
    const app = taker(w, 20 * KB);
    const said: string[] = [];
    const put = w.put;
    w.put = b => {
      said.push(w.text());
      return put(b);
    };
    await w.choose(f);
    await w.pass(0);
    expect(w.puts.slice(0, 4).map(p => p.bytes / KB)).toEqual([
      256, 64, 16, 16,
    ]);
    expect(await whole(f, app)).toBe(true);
    expect(said.join()).not.toContain(B('no_answer'));
    // After twelve that went well a larger one once more: refused, and then
    // never again.
    const sizes = w.puts.map(p => p.bytes / KB);
    expect(sizes.filter(x => x > 16)).toEqual([256, 64, 64]);
    expect(sizes.indexOf(64, 2)).toBe(2 + 12);
  });

  it('it went wrong for a moment: smaller, and then in large parts again', async () => {
    const f = backupFile(9_000_000);
    const w = await start(rest());
    const app = taker(w);
    const put = w.put;
    let wrong = 0;
    w.put = b => (b.at >= 1_000_000 && wrong++ < 2 ? new Error('x') : put(b));
    await w.choose(f);
    await w.pass(0);
    const sizes = w.puts.map(p => p.bytes / KB);
    expect(sizes.slice(0, 7)).toEqual([256, 256, 256, 256, 256, 64, 16]);
    expect(sizes.slice(7, 7 + 11).every(x => x === 16)).toBe(true);
    expect(sizes.slice(18, 18 + 12).every(x => x === 64)).toBe(true);
    expect(sizes.slice(30, -1).every(x => x === 256)).toBe(true);
    expect(await whole(f, app)).toBe(true);
  });

  it('the very first part went wrong: that says nothing of the size', async () => {
    const f = backupFile(6_000_000);
    const w = await start(rest());
    const app = taker(w);
    const put = w.put;
    let first = true;
    w.put = b => {
      if (!first) return put(b);
      first = false;
      return new Error('x');
    };
    await w.choose(f);
    await w.pass(0);
    expect(await whole(f, app)).toBe(true);
    const sizes = w.puts.map(p => p.bytes / KB);
    expect(sizes.slice(0, 2)).toEqual([256, 64]);
    expect(sizes.filter(x => x === 256).length).toBeGreaterThan(10);
  });
  it('refused once after a long way: that is no reason to wait, or to say so', async () => {
    const f = backupFile(3_000_000);
    const w = await start(rest());
    const app = taker(w);
    const put = w.put;
    const said: string[] = [];
    let once = true;
    w.put = b => {
      said.push(w.text());
      if (b.at > 2_000_000 && once) {
        once = false;
        return new Error('x');
      }
      // A second a part.
      const x = later<BackupGot>();
      const got = put(b) as BackupGot;
      secs.push(() => x.come(got));
      return x.at;
    };
    const secs: Array<() => Promise<void>> = [];
    await w.choose(f);
    while (!(await whole(f, app))) {
      await w.pass(1000);
      await secs.shift()?.();
    }
    expect(once).toBe(false);
    expect(said.join()).not.toContain(B('no_answer'));
    // It went on at once: no more than a second for each part.
    expect(w.now() - 1_000_000).toBeLessThanOrEqual(1000 * said.length);
  });
  it('no connection: it says so, and tries until there is one', async () => {
    const f = backupFile(2_000_000);
    const w = await start(rest());
    const app = taker(w);
    const put = w.put;
    let down = false;
    w.put = b => {
      if (b.at > 700_000 && w.now() < 1_060_000) down = true;
      return down && w.now() < 1_060_000 ? new Error('offline') : put(b);
    };
    await w.choose(f);
    await w.pass(0);
    // Three times, smaller each time; now every three seconds.
    const n = w.puts.length;
    expect(w.text()).toContain(B('no_answer'));
    expect(w.text()).toContain('1 van 2 MB');
    await w.pass(9000);
    expect(w.puts.length).toBe(n + 3);
    expect(w.puts.slice(-3).every(p => p.bytes === 16 * KB)).toBe(true);
    // There it is again: the next part goes, and that word goes with it.
    let up = 0;
    w.put = b =>
      w.now() < 1_060_000 ? new Error('') : up++ < 1 ? put(b) : null;
    await w.pass(53_000);
    expect(up).toBe(2);
    expect(w.text()).toContain('1 van 2 MB');
    expect(w.text()).not.toContain(B('no_answer'));
    w.put = put;
    await w.pass(60_000);
    expect(await whole(f, app)).toBe(true);
    expect(w.text()).not.toContain(B('no_answer'));
  });

  it('a part that gets no answer at all is sent again after 20 seconds', async () => {
    const f = backupFile(300 * KB);
    const w = await start(rest());
    const app = taker(w);
    const put = w.put;
    let once = true;
    w.put = b => {
      const x = put(b);
      if (!once) return x;
      once = false;
      return null; // it came in, the answer did not
    };
    await w.choose(f);
    await w.pass(19_999);
    expect(w.puts).toHaveLength(1);
    await w.pass(1);
    // It took long: that is said, until the next answer.
    expect(w.text()).toContain(B('no_answer'));
    await w.pass(3000);
    // The app says how far it is: no part twice.
    expect(await whole(f, app)).toBe(true);
    expect(w.puts[1]!.at).toBe(0);
    expect(w.puts[2]!.at).toBe(FULL);
  });

  it('an answer that does not go on is no reason to ask for ever', async () => {
    const f = backupFile(300 * KB);
    const w = await start(rest());
    taker(w);
    w.put = b => ({ id: b.id, got: 0 });
    await w.choose(f);
    await w.pass(0);
    expect(w.puts).toHaveLength(3);
    await w.pass(9000);
    expect(w.puts).toHaveLength(6);
  });

  it('the app has less than it said: from there', async () => {
    const f = backupFile(800 * KB);
    const w = await start(rest());
    const app = taker(w);
    const put = w.put;
    let back = true;
    w.put = b => {
      if (b.at < 2 * FULL || !back) return put(b);
      back = false;
      app.got = FULL;
      app.bytes.length = 1;
      return { id: b.id, got: FULL };
    };
    await w.choose(f);
    await w.pass(0);
    expect(await whole(f, app)).toBe(true);
  });

  it('the app does not know the job any more: choose it once more', async () => {
    const w = await start(rest());
    taker(w);
    w.put = b => ({ id: b.id, got: null });
    await w.choose(backupFile(300 * KB));
    await w.pass(0);
    expect(w.puts).toHaveLength(1);
    expect(w.text()).toBe(`${B('gone_file')} [Goed]`);
    // And he can: the parts stand under it.
    expect(w.s.byId('bkLook').hidden).toBe(false);
    w.get = rest;
    tap(w.s, 'ok');
    expect(w.lines()).toEqual([]);
    expect(w.asked.map(a => a.do)).toEqual(['take']);
    // And the sheet looks how it stands, as before.
    const n = looks(w);
    w.backup.look();
    expect(looks(w)).toBe(n + 1);
  });

  it('the file can not be read any more: choose it again, at once', async () => {
    const f = backupFile(900 * KB);
    const w = await start(rest());
    taker(w);
    let n = 0;
    let out: (e: Error) => void = () => undefined;
    const gone = new Promise<ArrayBuffer>((_, no) => (out = no));
    await w.choose({
      size: f.size,
      slice: (a: number, b: number) =>
        n++ < 3 ? f.slice(a, b) : { arrayBuffer: () => gone },
    });
    await w.pass(8000);
    expect(w.text()).not.toContain(B('take_same'));
    out(new Error('the stick is out'));
    await settle();
    expect(w.puts).toHaveLength(2);
    expect(w.lines()[0]).toContain('0,5 van 0,9 MB');
    expect(w.lines()[1]).toBe(B('take_same'));
    expect(w.lines()[2]).toBe('[Kies een bestand] [Stop]');
    // Somebody may do that on another screen.
    const looked = looks(w);
    await w.pass(2000);
    expect(looks(w)).toBe(looked + 1);
    // And then it goes on by itself.
    const app = { bytes: [] as Buffer[] };
    const put = w.put;
    w.put = b => {
      app.bytes.push(Buffer.from(b.b64, 'base64'));
      return put(b);
    };
    await w.choose(f);
    await w.pass(0);
    expect(w.puts[2]!.at).toBe(2 * FULL);
    expect(w.text()).toContain(B('take_check', { pct: '10' }));
  });

  it('a file that can not be read at all', async () => {
    const w = await start(rest());
    await w.choose({
      size: 10,
      slice: () => ({ arrayBuffer: () => Promise.reject(new Error()) }),
    });
    expect(w.text()).toBe(`${B('fault_damaged')} [Goed]`);
    expect(w.asked).toEqual([]);
  });

  it('the app does not take it: why, and that is it', async () => {
    const w = await start(rest(), {}, x => {
      x.ask = () => view('fout_andere_homey');
    });
    await w.choose(backupFile(300 * KB));
    expect(w.text()).toBe(`${B('fault_other_homey')} [Goed]`);
    expect(w.puts).toEqual([]);
    w.ask = rest;
    tap(w.s, 'ok');
    await settle();
    expect(w.asked.map(a => a.do)).toEqual(['take', 'stop']);
    expect(w.text()).toBe('');
  });

  it('Stop: no part after it, and no word that it went away', async () => {
    const w = await start(rest());
    taker(w);
    const put = w.put;
    w.put = b => (b.at > 500_000 ? null : put(b));
    await w.choose(backupFile(2_000_000));
    await w.pass(0);
    const n = w.puts.length;
    w.get = rest;
    tap(w.s, 'stop');
    await w.pass(60_000);
    expect(w.puts).toHaveLength(n);
    expect(w.asked.map(a => a.do)).toEqual(['take', 'stop']);
    expect(w.lines()).toEqual([]);
  });
  it.each(['waits', 'reads', 'is asked', 'fails to read'])(
    'Stop while the next part %s: it does not go',
    async what => {
      const f = backupFile(900 * KB);
      const w = await start(rest());
      taker(w);
      const put = w.put;
      const answer = later<BackupGot>();
      const bytes = later<ArrayBuffer>();
      let fail: (e: Error) => void = () => undefined;
      const failing = new Promise<ArrayBuffer>((_, no) => (fail = no));
      let n = 0;
      const slow = {
        size: f.size,
        slice: (a: number, b: number) => ({
          arrayBuffer: () =>
            n++ < 2 || !/read/.test(what)
              ? f.slice(a, b).arrayBuffer()
              : what === 'reads'
                ? bytes.at
                : failing,
        }),
      };
      w.put = b =>
        what === 'waits'
          ? new Error('x')
          : what === 'is asked'
            ? answer.at
            : put(b);
      await w.choose(slow);
      await w.pass(0);
      const sent = w.puts.length;
      w.get = w.ask = rest;
      tap(w.s, 'stop');
      await settle();
      expect(w.text()).toBe('');
      if (what === 'fails to read') {
        // He chose another one meanwhile: that one goes on.
        const app = taker(w);
        const next = backupFile(600 * KB);
        const slowly = w.put;
        const one = later<BackupGot>();
        w.put = () => one.at;
        await w.choose(next);
        fail(new Error('gone'));
        await settle();
        w.put = slowly;
        await one.come(slowly(w.puts.at(-1)!) as BackupGot);
        await w.pass(0);
        expect(await whole(next, app)).toBe(true);
        return;
      }
      if (what === 'is asked') await answer.come({ id: 'j1', got: FULL });
      if (what === 'reads') await bytes.come(new ArrayBuffer(8));
      await w.pass(60_000);
      expect(w.puts).toHaveLength(sent);
      expect(w.text()).toBe('');
    }
  );

  it('it goes on while he looks at another sheet', async () => {
    const f = backupFile(900 * KB);
    const w = await start(rest());
    const app = taker(w);
    const put = w.put;
    w.put = b => {
      w.open = false;
      return put(b);
    };
    await w.choose(f);
    await w.pass(0);
    expect(await whole(f, app)).toBe(true);
    const n = w.gets.length;
    await w.pass(60_000);
    expect(w.gets).toHaveLength(n);
  });

  it('a wrong file: said here, and nothing goes to the app', async () => {
    const w = await start(rest());
    const wrong = new File(['time,ts\n1,2'], 'export.csv');
    await w.choose(wrong);
    expect(w.text()).toBe(`${B('fault_export')} [Goed]`);
    // The keyboard is at what is said of it.
    const now = w.s.byId('bkNow');
    expect((now.children[0] as FakeEl).focused).toBe(true);
    tap(w.s, 'ok');
    expect(w.text()).toBe('');
    // The same one once more: who does not see it hears it once more.
    const told = (): string => flat(w.s.byId('bkSay').textContent);
    await w.pass(5000);
    expect(told()).toBe('');
    await w.choose(wrong);
    expect(w.text()).toContain(B('fault_export'));
    expect(told()).toBe(B('fault_export'));
    expect(w.asked).toEqual([]);
    // The next one is right: the word about the last goes.
    taker(w);
    await w.choose(backupFile(1000));
    await w.pass(0);
    expect(w.text()).not.toContain(B('fault_export'));
    expect(w.puts).toHaveLength(1);
  });

  it('who watches from another screen is asked for the file only when nobody sends', async () => {
    let got = 1_000_000;
    const w = await start(receive(got, 20_000_000));
    w.get = () => receive(got, 20_000_000);
    // Slowly, as from afar: a part every nine seconds.
    for (let i = 0; i < 4; i++) {
      await w.pass(9000);
      expect(w.text()).not.toContain(B('take_same'));
      got += 262_144;
    }
    await w.pass(2000);
    expect(w.lines()[0]).toContain('2 van 20 MB');
    await w.pass(12_000);
    expect(w.lines()[1]).toBe(B('take_same'));
    expect(w.lines()[2]).toBe('[Kies een bestand] [Stop]');
    const mark = (): string | undefined =>
      w.s.byId('bkNow').querySelector('.bk-mark')?.textContent;
    expect(mark()).toBe('!');
    got += 262_144;
    await w.pass(2000);
    expect(w.text()).not.toContain(B('take_same'));
    expect(mark()).toBeUndefined();
    // Another file, just as far: that one has only just begun.
    await w.pass(12_000);
    expect(w.text()).toContain(B('take_same'));
    w.get = () => {
      const v = receive(got, 20_000_000);
      v.job!.id = 'j2';
      return v;
    };
    await w.pass(2000);
    expect(w.text()).not.toContain(B('take_same'));
  });
  it.each([
    ['app', 'phone', '[Stop]'],
    ['tab', 'b_normal', '[Stop]'],
  ] as const)(
    'and on a %s it says where that can be done',
    async (role, k, b) => {
      const w = await start(receive(1_000_000, 20_000_000), { role });
      await w.pass(12_000);
      expect(w.lines().slice(1)).toEqual([B(k), b]);
    }
  );
});

describe('a file from Homey, in the wide window', () => {
  const FILE = Buffer.from(
    Array.from({ length: 1_300_000 }, (_, i) => (i * 7) % 253)
  );
  const made = (): BackupView => {
    const v = view('gemaakt');
    v.job!.file!.size = FILE.length;
    return v;
  };
  const giver = (w: World): void => {
    w.get = path => {
      if (path === '/backup') return made();
      const at = Number(path.split('/').pop());
      const b64 = FILE.subarray(at, at + 512_000).toString('base64');
      const id = made().job!.id;
      return { id, at, size: FILE.length, b64 } satisfies BackupPart;
    };
  };
  const wide = (more: (w: World) => void = giver): Promise<World> =>
    start(made(), { role: 'tab' }, more);
  const parts = (w: World): string[] => w.gets.filter(g => /part/.test(g));

  it('0.7.3: opened from Homey to save it: then it does so by itself, once', async () => {
    const go = async (auto: boolean): Promise<World> => {
      const w = await start(made(), { role: 'tab', auto }, giver);
      await w.pass(10_000);
      return w;
    };
    const w = await go(true);
    expect(w.saved).toHaveLength(1);
    expect(w.text()).toContain('[Klaar] [Bewaar het bestand]');
    w.backup.look();
    await w.pass(120_000);
    expect(w.saved).toHaveLength(1);
    // Opened for something else: nothing is saved without a tap.
    const x = await go(false);
    expect(x.saved).toEqual([]);
    expect(x.text()).toContain('[Bewaar het bestand]');
  });
  it('comes in by itself, part after part, and one press saves it', async () => {
    const w = await wide();
    await w.pass(0);
    const id = made().job!.id;
    expect(parts(w)).toEqual([
      `/backup/part/${id}/0`,
      `/backup/part/${id}/512000`,
      `/backup/part/${id}/1024000`,
    ]);
    expect(w.lines()[0]).toBe(
      B('made', {
        days: '40 dagen',
        from: '1 februari',
        to: '12 maart',
        size: '1',
      })
    );
    expect(w.lines()[1]).toBe('[Bewaar het bestand] [Annuleren]');
    tap(w.s, 'save');
    expect(w.saved).toEqual([
      { name: 'HBM-back-up-2027-03-12.hbm', url: 'blob:1' },
    ]);
    expect(w.urls).toEqual([String(FILE.length)]);
    // Every byte, in its place.
    const all = Buffer.from(await w.blob!.arrayBuffer());
    expect(all.equals(FILE)).toBe(true);
    expect(w.text()).toContain(
      B('saved_1', { file: 'HBM-back-up-2027-03-12.hbm' })
    );
    // Not there? Once more, the same one.
    tap(w.s, 'save');
    expect(w.saved.map(x => x.url)).toEqual(['blob:1', 'blob:1']);
    expect(w.urls).toHaveLength(1);
    // The link itself does not stay in the page.
    expect(w.links()).toEqual([]);
    // It is looked at every five seconds; that does not begin it again.
    await w.pass(20_000);
    expect(parts(w)).toHaveLength(3);
    expect(w.text()).toContain(B('saved_2'));
    // Klaar: away with it, here and at the app.
    w.ask = rest;
    w.get = rest;
    tap(w.s, 'done');
    await settle();
    expect(w.asked).toEqual([{ do: 'stop' }]);
    expect(w.revoked).toEqual(['blob:1']);
    expect(w.lines()).toEqual([]);
  });

  it('says how much is in, and what to do meanwhile', async () => {
    const w = await wide(x => {
      giver(x);
      const get = x.get;
      x.get = p => (p.endsWith('/512000') ? null : get(p));
    });
    await w.pass(0);
    expect(w.lines()).toEqual([
      B('make_fetch', { got: '1', size: '1' }),
      '[Stop]',
    ]);
    const bar = w.s.byId('bkNow').querySelector('.bk-bar')!;
    expect(bar.attrs['aria-valuenow']).toBe('39');
  });

  it('a part that does not come is asked again, and that is said', async () => {
    let bad = 2;
    const w = await wide(x => {
      giver(x);
      const get = x.get;
      x.get = p => {
        if (!p.endsWith('/512000') || bad === 0) return get(p);
        return bad-- === 2 ? new Error('no') : { id: 'x', at: 0, b64: 'AAAA' };
      };
    });
    await w.pass(0);
    expect(w.text()).toContain(B('no_answer'));
    expect(parts(w)).toHaveLength(2);
    await w.pass(2999);
    expect(parts(w)).toHaveLength(2);
    // Another part than the one that was asked is no answer either.
    await w.pass(1);
    expect(parts(w)).toHaveLength(3);
    await w.pass(3000);
    expect(
      parts(w)
        .slice(-2)
        .map(p => p.split('/').pop())
    ).toEqual(['512000', '1024000']);
    expect(w.text()).not.toContain(B('no_answer'));
    tap(w.s, 'save');
    expect(w.urls).toEqual([String(FILE.length)]);
  });

  it('the line to Homey is gone: the page says that itself, once', async () => {
    const line = later<unknown>();
    const w = await wide(x => {
      giver(x);
      const get = x.get;
      x.get = p => (p.endsWith('/512000') ? line.at : get(p));
    });
    await w.pass(0);
    w.open = false;
    await line.come(new Error('gone'));
    expect(w.text()).toContain(B('make_fetch', { got: '1', size: '1' }));
    expect(w.text()).not.toContain(B('no_answer'));
  });

  it('waits a minute for an answer: the line there is long', async () => {
    const w = await wide(x => {
      giver(x);
      const get = x.get;
      x.get = p => (/part/.test(p) ? null : get(p));
    });
    await w.pass(59_999);
    expect(parts(w)).toHaveLength(1);
    await w.pass(3001);
    expect(parts(w)).toHaveLength(2);
  });

  it('Stop: no part after it', async () => {
    const w = await wide(x => {
      giver(x);
      const get = x.get;
      x.get = p => (p.endsWith('/512000') ? new Error('no') : get(p));
    });
    await w.pass(0);
    const n = parts(w).length;
    w.get = w.ask = rest;
    tap(w.s, 'stop');
    await w.pass(60_000);
    expect(parts(w)).toHaveLength(n);
    expect(w.text()).toBe('');
    expect(w.revoked).toEqual([]);
  });

  it('what still comes of the one before is not of this one', async () => {
    const late = later<unknown>();
    const w = await wide(x => {
      giver(x);
      const get = x.get;
      x.get = p => (p.endsWith('/512000') ? late.at : get(p));
    });
    await w.pass(0);
    const get = w.get;
    w.get = p => {
      const v = made();
      v.job!.id = 'two';
      return p === '/backup' ? v : p.endsWith('/512000') ? null : get(p);
    };
    await w.pass(5000);
    expect(parts(w).at(-1)).toBe('/backup/part/two/512000');
    await late.come({ id: made().job!.id, gone: true });
    expect(w.text()).not.toContain(B('gone_made'));
    expect(w.lines()[0]).toContain(B('make_fetch', { got: '1', size: '1' }));
  });

  it('gone meanwhile: make it once more', async () => {
    const w = await wide(x => {
      giver(x);
      const get = x.get;
      x.get = p =>
        p.endsWith('/512000') ? { id: made().job!.id, gone: true } : get(p);
    });
    await w.pass(0);
    expect(w.text()).toBe(`${B('gone_made')} [Goed]`);
    expect(w.s.byId('bkSave').hidden).toBe(false);
  });

  it('not saved yet, and the app does not have it any more: that is said', async () => {
    const w = await wide();
    await w.pass(0);
    w.get = rest;
    await w.pass(5000);
    expect(w.text()).toBe(`${B('gone_made')} [Goed]`);
  });

  it('another back-up: the old one is let go, the new one comes in', async () => {
    const w = await wide();
    await w.pass(0);
    tap(w.s, 'save');
    const get = w.get;
    w.get = p =>
      p === '/backup'
        ? { ...made(), job: { ...made().job!, id: 'two' } }
        : get(p);
    await w.pass(5000);
    expect(w.revoked).toEqual(['blob:1']);
    expect(parts(w).slice(3)[0]).toBe('/backup/part/two/0');
    // Not saved yet, that one.
    expect(w.lines()[1]).toBe('[Bewaar het bestand] [Annuleren]');
  });

  it('only there: in Homey itself it does not come in', async () => {
    const w = await start(made(), {}, giver);
    await w.pass(20_000);
    expect(parts(w)).toEqual([]);
  });

  it('saved, and an hour later it is gone at the app: that is no news', async () => {
    const w = await wide();
    await w.pass(0);
    tap(w.s, 'save');
    w.get = rest;
    await w.pass(5000);
    expect(w.lines()).toEqual([]);
  });
});

describe('something is gone that was there', () => {
  const then = async (
    was: string,
    is: BackupView,
    o: Parameters<typeof world>[1] = {}
  ): Promise<string> => {
    const w = await start(view(was), o);
    w.get = () => is;
    w.backup.look();
    await settle();
    return w.text();
  };
  const FILE = `${B('gone_file')} [Goed]`;
  const MADE = `${B('gone_made')} [Goed]`;
  it.each([
    ['maken_kopie', MADE],
    ['maken_inpakken', MADE],
    ['gemaakt', MADE],
    ['binnenhalen', FILE],
    ['nakijken', FILE],
    ['goed', FILE],
    ['samenvoegen', FILE],
    // He has all the days already: there was nothing more to do with it.
    ['goed_alles_al', ''],
    // "Annuleren" on another screen.
    ['klaar_voor_herstart', ''],
    ['vorige_klaar_voor_herstart', ''],
    // It had stopped by itself, and that was read.
    ['fout_half', ''],
  ])('%s: "%s"', async (was, says) => {
    expect(await then(was, rest())).toBe(says);
  });
  it('he had checked one before, and let that go himself', async () => {
    const w = await start(view('goed'));
    w.ask = rest;
    tap(w.s, 'only_look');
    await settle();
    expect(w.text()).toBe('');
    w.get = () => view('nakijken');
    w.backup.look();
    await settle();
    w.get = rest;
    await w.pass(1000);
    expect(w.text()).toBe(FILE);
    // Somebody begins again: that is what stands there now.
    w.get = () => view('nakijken');
    w.backup.look();
    await settle();
    expect(w.text()).toBe(
      `${B('take_check', { pct: '60' })} ${B('long')} [Stop]`
    );
  });
  it('there is a word about the time before: that does not hide it', async () => {
    const old = view('vorige_terug');
    old.result!.atMs -= 86_400_000;
    const w = await start({ ...old, job: view('nakijken').job });
    w.get = () => old;
    await w.pass(1000);
    expect(w.text()).toBe(FILE);
    // But a new one says itself how it ended.
    const x = await start({ ...old, job: view('samenvoegen').job });
    x.get = () => view('terug_zeker');
    await x.pass(1000);
    expect(x.text()).toContain('Je back-up staat terug');
    expect(x.text()).not.toContain(B('gone_file'));
  });
  it('the app says itself how it ended', async () => {
    expect(await then('klaar_voor_herstart', view('niet_op_tijd'))).toBe(
      `${B('expired')} [Goed]`
    );
    expect(await then('samenvoegen', view('fout_samenvoegen'))).toBe(
      `${B('fault_merge_failed')} [Goed]`
    );
  });
  it('even after the app was away, and started again', async () => {
    const w = await start(view('nakijken'));
    w.get = () => new Error('App not ready');
    await w.pass(1000);
    // Once is nothing: a moment later there may be an answer.
    expect(w.text()).not.toContain(B('no_answer'));
    await w.pass(3000);
    expect(w.text()).toContain(B('no_answer'));
    expect(w.text()).toContain(B('take_check', { pct: '60' }));
    w.get = () => view('app_start_nog_op');
    await w.pass(3000);
    expect(w.text()).toBe(B('starting'));
    w.get = rest;
    await w.pass(3000);
    expect(w.text()).toBe(FILE);
    tap(w.s, 'ok');
    expect(w.text()).toBe('');
    await w.pass(60_000);
    expect(w.text()).toBe('');
  });
  it('not what the wide window did meanwhile', async () => {
    const w = await start(view('gemaakt'));
    w.open = false;
    await w.pass(60_000);
    w.backup.forget();
    w.open = true;
    w.get = rest;
    w.backup.show();
    await settle();
    expect(w.text()).toBe('');
  });
});

describe('the app starts again, to change over', () => {
  it('away: that is as it should be; then it starts; then it is done', async () => {
    const w = await start(view('klaar_voor_herstart'));
    w.get = () => new Error('App not ready');
    await w.pass(5000);
    expect(w.text()).toContain(B('ready', { t: '15:02' }));
    await w.pass(3000);
    expect(w.text()).toBe(B('restarting'));
    // For as long as that can take; then it says that there is no answer.
    await w.pass(170_000);
    expect(w.text()).toBe(B('restarting'));
    await w.pass(15_000);
    expect(w.text()).toContain(B('no_answer'));
    w.get = () => view('app_start_nog_op');
    await w.pass(3000);
    expect(w.text()).toBe(B('starting'));
    w.get = () => view('terug_zeker');
    await w.pass(3000);
    expect(w.text()).toContain('Je back-up staat terug');
    expect(w.text()).toContain(B('todo_live'));
  });
  it('the same for the way back', async () => {
    const w = await start(view('vorige_klaar_voor_herstart'));
    w.get = () => new Error('x');
    await w.pass(8000);
    expect(w.text()).toBe(B('restarting'));
  });
  it('a sheet that opens while the app is away says so, and goes on trying', async () => {
    const w = await start(rest(), {}, x => {
      x.get = () => new Error('App not ready');
    });
    expect(w.text()).toBe(B('no_answer'));
    expect(w.s.byId('bkSave').hidden).toBe(true);
    w.get = rest;
    await w.pass(3000);
    expect(w.text()).toBe('');
    expect(w.s.byId('bkSave').hidden).toBe(false);
  });
  it('an answer that is none counts as none', async () => {
    for (const x of [null, {}, { can: 1 }]) {
      const w = await start(rest(), {}, y => {
        y.get = () => (x === null ? undefined : x);
      });
      await w.pass(0);
      expect(w.text()).toBe(B('no_answer'));
    }
  });
});

describe('[S] checked, and all of it is there: the last card before he removes the app', () => {
  it.each([
    ['live', true],
    ['owed', false],
    [null, false],
  ] as const)('the app steers: %s', async (steers, says) => {
    const w = await start({ ...view('goed_alles_al'), steers });
    expect(w.text().includes(B('good_same_live'))).toBe(says);
  });
  it('not on a back-up that he can still put back', async () => {
    const w = await start({ ...view('goed'), steers: 'live' });
    expect(w.text()).not.toContain('laatste opdracht');
  });
});

describe('what he presses goes to the app', () => {
  const posts = async (
    name: string,
    keys: string[],
    more: (w: World) => void = () => undefined
  ): Promise<World> => {
    const w = await start(view(name), {}, more);
    for (const k of keys) {
      tap(w.s, k);
      await settle();
    }
    return w;
  };
  it.each([
    ['goed', ['only_look'], [{ do: 'stop' }]],
    ['goed_alles_al', ['done'], [{ do: 'stop' }]],
    ['maken_kopie', ['stop'], [{ do: 'stop' }]],
    ['gemaakt', ['not_now'], [{ do: 'stop' }]],
    ['klaar_voor_herstart', ['not_now'], [{ do: 'stop' }]],
    ['fout_half', ['ok'], [{ do: 'stop' }]],
    ['niet_op_tijd', ['ok'], [{ do: 'seen' }]],
    ['terug_alles_gedaan', ['ok'], [{ do: 'seen' }]],
    ['goed_accu_mist', ['restore', 'look'], [{ do: 'look' }]],
    [
      'goed_vraag_stekker',
      ['restore', 'yes'],
      [{ do: 'link', old: 'old-plug', to: 'new-1' }],
    ],
    [
      'goed_vraag_stekker',
      ['restore', 'no'],
      [{ do: 'link', old: 'old-plug', to: null }],
    ],
    [
      'goed_vraag_stekkers',
      ['restore', 'none'],
      [{ do: 'link', old: 'old-kettle', to: null }],
    ],
    [
      'goed_stekker_gezegd',
      ['restore', 'wrong'],
      [{ do: 'ask', old: 'old-plug' }],
    ],
    ['goed', ['restore', 'go'], [{ do: 'merge', settings: 'backup' }]],
    ['terug_lijst_leeg', ['undo', 'undo_go'], [{ do: 'undo' }]],
    ['terug_lijst_leeg', ['forget', 'forget_go'], [{ do: 'forget' }]],
    ['terug_geen_plan', ['back', 'undo_go'], [{ do: 'undo' }]],
    ['terug_proef', ['self'], [{ do: 'self' }]],
    ['terug_proef', ['limits'], [{ do: 'limits' }]],
    ['terug_zeker', ['skip'], [{ do: 'done', k: 'live' }]],
  ] as Array<[string, string[], BackupAsk[]]>)(
    '%s, %j: %j',
    async (name, keys, want) => {
      const w = await posts(name, keys);
      expect(w.asked).toEqual(want);
    }
  );
  it('one of more plugs, one of them was at the battery: which one is it now', async () => {
    const w = await posts('goed_vraag_stekkers', ['restore'], x => {
      x.get = () => {
        const v = view('goed_vraag_stekkers');
        for (const o of v.job!.found!.own)
          if (o.state === 'ask') o.atBattery = true;
        return v;
      };
    });
    expect(w.text()).toContain(B('ask_battery'));
  });
  it('one of more plugs, by its name, and once', async () => {
    const w = await posts('goed_vraag_stekkers', ['restore']);
    const all = w.s.byId('bkNow').querySelectorAll('button');
    const drier = all.find(b => b.textContent === 'Droger')!;
    drier.fire('click');
    drier.fire('click');
    await settle();
    expect(w.asked).toEqual([{ do: 'link', old: 'old-kettle', to: 'new-2' }]);
  });
  it('what he said of a plug, with its name of now, and the same name', async () => {
    const w = await posts('goed_stekker_gezegd', ['restore']);
    const line = (): string | undefined =>
      w.lines().find(l => l.includes('[Klopt niet]'));
    const plug = B('said', {
      old: 'Accustekker',
      new: 'Stekker schuur',
    });
    expect(line()).toBe(`${plug} [Klopt niet]`);
    // It looks again every five seconds: the button stays.
    await w.pass(5000);
    expect(line()).toBe(`${plug} [Klopt niet]`);
    // He gives it the old name in Homey.
    w.get = () => {
      const v = view('goed_stekker_gezegd');
      for (const o of v.job!.found!.own) if (o.said) delete o.now;
      return v;
    };
    await w.pass(5000);
    expect(line()).toBe(
      `${B('said_same', { name: 'Accustekker' })} [Klopt niet]`
    );
  });
  it('each line of the list by its own name', async () => {
    const w = await posts('terug_proef', []);
    const lines = w.s.byId('bkNow').querySelectorAll('li');
    for (const li of lines)
      for (const b of li.querySelectorAll('button'))
        if (b.textContent === 'Hoeft niet') {
          b.fire('click');
          await settle();
        }
    expect(w.asked).toEqual(
      [
        'limits',
        // Of two devices.
        'sets',
        'sets',
        'missing',
        'hidden',
        'gone',
        'unrecorded',
        'intervene',
        'planned',
      ].map(k => ({ do: 'done', k }))
    );
  });
  it('"Die van nu", and without a device that is missing', async () => {
    const w = await posts('goed_eigen_mist', ['restore', 'without']);
    expect(w.text()).toContain(B('ask_what'));
    const now = w.s.byId('bkNow').querySelectorAll('input')[1]!;
    expect(now.value).toBe('now');
    now.checked = true;
    now.fire('change');
    // Drawn anew meanwhile: it stays what he chose.
    w.get = () => {
      const v = view('goed_eigen_mist');
      v.job!.found!.hole = null;
      return v;
    };
    await w.pass(5000);
    const radio = w.s.byId('bkNow').querySelectorAll('input');
    expect(radio.map(x => x.checked)).toEqual([false, true]);
    const pills = w.s.byId('bkNow').querySelectorAll('.pill');
    expect(pills.map(x => x.classList.contains('on'))).toEqual([false, true]);
    tap(w.s, 'go');
    expect(w.asked).toEqual([{ do: 'merge', settings: 'now', without: true }]);
  });
  it('another file: nothing of what he chose for the one before', async () => {
    const w = await posts('goed_eigen_mist', ['restore', 'without']);
    const now = w.s.byId('bkNow').querySelectorAll('input')[1]!;
    now.checked = true;
    now.fire('change');
    const sees = async (get: World['get']): Promise<void> => {
      w.get = get;
      w.backup.look();
      await settle();
    };
    await sees(rest);
    tap(w.s, 'ok'); // it is not there any more
    await sees(() => view('goed_eigen_mist'));
    // Nor is the question there at once.
    expect(w.text()).toContain('[Terugzetten]');
    tap(w.s, 'restore');
    expect(w.text()).toContain('Nog niet in Homey: Accustekker.');
    await sees(() => view('goed'));
    tap(w.s, 'go');
    expect(w.asked).toEqual([{ do: 'merge', settings: 'backup' }]);
  });
  it('“Annuleren”, and then it asks for that device again', async () => {
    const w = await posts('goed_eigen_mist', ['restore', 'without', 'cancel']);
    expect(w.text()).toContain('Deze back-up is goed');
    tap(w.s, 'restore');
    expect(w.text()).toContain('Nog niet in Homey: Accustekker.');
    expect(w.asked).toEqual([]);
  });
  it('the questions about the other data, and no', async () => {
    const w = await posts('terug_lijst_leeg', ['forget']);
    expect(w.backup.asks()).toBe(true);
    expect(w.backup.kept()).toBe('15 maart');
    // It stands where it was asked; the other parts stay.
    expect(w.s.byId('bkNow').hidden).toBe(true);
    const gone = B('forget_before', { date: '15 maart' });
    expect(flat(w.s.byId('bkBack').textContent)).toContain(gone);
    expect(w.s.byId('bkLook').hidden).toBe(false);
    tap(w.s, 'no');
    expect(w.backup.asks()).toBe(false);
    expect(w.s.byId('bkBack').textContent).toContain('Hij neemt 6');
    tap(w.s, 'undo');
    expect(w.backup.asks()).toBe(true);
    // There, and not on top as well.
    expect(w.s.byId('bkNow').hidden).toBe(true);
    // Somebody begins something: after that the question is not there still.
    const { previous } = view('terug_lijst_leeg');
    w.get = () => ({ ...view('nakijken'), previous });
    w.backup.look();
    await settle();
    w.get = () => view('terug_lijst_leeg');
    w.backup.look();
    await settle();
    expect(w.backup.asks()).toBe(false);
    if (w.s.byId('bkNow').hidden === false) tap(w.s, 'ok');
    tap(w.s, 'undo');
    tap(w.s, 'cancel');
    expect(w.s.byId('bkBack').textContent).toContain('Hij neemt 6');
    expect(w.asked).toEqual([]);
  });
  it('from the card on top the question comes there', async () => {
    const w = await posts('terug_geen_plan', ['back']);
    expect(w.backup.asks()).toBe(false);
    const now = flat(w.s.byId('bkNow').textContent);
    expect(now).toContain(B('undo_before', { date: '15 maart' }));
    expect(w.s.byId('bkBack').textContent).toContain('Hij neemt 6');
    tap(w.s, 'cancel');
    expect(flat(w.s.byId('bkNow').textContent)).toContain(B('trial_late'));
    // Somebody threw that data away meanwhile: nothing to go back to.
    tap(w.s, 'back');
    w.get = () => ({ ...view('terug_geen_plan'), previous: null });
    await w.pass(5000);
    expect(flat(w.s.byId('bkNow').textContent)).toContain(B('trial_late'));
  });
  it('the other data is gone: its question too', async () => {
    const w = await posts('terug_lijst_leeg', ['forget']);
    w.get = rest;
    w.backup.look();
    await settle();
    expect(w.backup.asks()).toBe(false);
    expect(w.backup.kept()).toBe('');
    expect(w.s.byId('bkBack').hidden).toBe(true);
  });
  it('a question that is over: he is further, or it is another file', async () => {
    const w = await posts('goed', ['restore']);
    w.get = () => view('samenvoegen');
    await w.pass(5000);
    w.get = () => view('goed');
    await w.pass(1000);
    expect(w.text()).not.toContain(B('ask_what'));
    expect(w.text()).toContain('[Terugzetten]');
  });
  it('sets the app to Schaduw, and looks at once how it stands', async () => {
    const w = await posts('goed_app_stuurt', ['restore'], x => {
      x.get = () => ({
        ...view('goed_app_stuurt'),
        steers: x.went.length ? 'owed' : 'live',
      });
    });
    tap(w.s, 'shadow');
    await settle();
    expect(w.went).toEqual(['shadow']);
    expect(w.gets).toHaveLength(2);
    expect(w.text()).toContain(B('steers_owed'));
  });
  it('while that is being set nothing else is done, and it says why not', async () => {
    const set = later<string | null>();
    const w = await posts('goed_app_stuurt', ['restore'], x => {
      x.mode = done => void set.at.then(done);
    });
    tap(w.s, 'shadow');
    tap(w.s, 'shadow');
    tap(w.s, 'cancel');
    expect(w.went).toEqual(['shadow']);
    expect(w.s.byId('bkNow').classList.contains('bk-wait')).toBe(true);
    // At once, not only after the next answer of the app.
    w.get = () => null;
    await set.come('geen verbinding');
    expect(w.s.byId('bkNow').classList.contains('bk-wait')).toBe(false);
    expect(w.lines().at(-2)).toBe('geen verbinding');
    // What he does next takes that away.
    tap(w.s, 'cancel');
    tap(w.s, 'restore');
    expect(w.text()).not.toContain('geen verbinding');
  });
  it('and the question is gone meanwhile: then that word goes with it', async () => {
    const w = await posts('vorige_app_stuurt', ['undo'], x => {
      x.mode = done => done('geen verbinding');
    });
    tap(w.s, 'shadow');
    await settle();
    expect(w.s.byId('bkBack').textContent).toContain('geen verbinding');
    // Somebody threw that data away on another screen.
    w.get = rest;
    w.backup.look();
    await settle();
    expect(w.text()).toBe('');
    expect(parts(w.s)).toHaveLength(2);
  });
  it('the ways to the wide window', async () => {
    // 0.7.3: made here; the button to save opens the window that saves it.
    const w = await start(view('gemaakt'));
    expect(w.text()).toContain('[Bewaar het bestand] [Kies een bestand]');
    tap(w.s, 'save');
    expect(w.went).toEqual(['wide, saves']);
    expect(w.saved).toEqual([]);
    // Then the next step first; and once more can still be done.
    expect(w.text()).toBe(
      `${B('made_look')} [Kies een bestand] [Bewaar het bestand] [Annuleren]`
    );
    tap(w.s, 'save');
    expect(w.went).toHaveLength(2);
    const x = await start(rest(), { door: 'reach' });
    tap(x.s, 'wide.home_go');
    expect(x.went).toEqual(['home']);
  });
  it('a tap is under way: a second one does nothing', async () => {
    const w = await start(view('goed'), {}, x => {
      x.ask = () => null;
    });
    const box = w.s.byId('bkNow');
    expect(box.classList.contains('bk-wait')).toBe(false);
    tap(w.s, 'only_look');
    expect(box.classList.contains('bk-wait')).toBe(true);
    tap(w.s, 'only_look');
    tap(w.s, 'restore');
    w.backup.look();
    await w.pass(10_000);
    expect(w.asked).toHaveLength(1);
    expect(w.gets).toHaveLength(1);
    // No answer: the page looks how it stands, and he can press again.
    w.get = () => view('goed');
    await w.pass(13_000);
    expect(box.classList.contains('bk-wait')).toBe(false);
    expect(w.gets).toHaveLength(2);
    tap(w.s, 'restore');
    expect(w.text()).toContain(B('ask_what'));
  });
  it('a look of before the tap does not bring back what was', async () => {
    const w = await start(view('goed'));
    // Asked just before he pressed: its answer comes last.
    let late: (v: BackupView) => void = () => undefined;
    w.get = () => new Promise(r => (late = r));
    w.backup.look();
    w.ask = w.get = rest;
    tap(w.s, 'only_look');
    await settle();
    expect(w.text()).toBe('');
    late(view('goed'));
    await settle();
    expect(w.text()).toBe('');
    // It goes on looking after that, also without that old answer.
    const x = await start(view('terug_proef'));
    x.get = () => null;
    x.backup.look();
    x.ask = () => view('terug_proef');
    tap(x.s, 'self');
    await settle();
    const n = looks(x);
    await x.pass(5000);
    expect(looks(x)).toBe(n + 1);
  });
});

describe('two screens at once', () => {
  const busy = (): BackupView => view('ander_scherm_bezig');
  it('no, and he can leave it at that', async () => {
    const w = await start(rest(), { role: 'tab' }, x => {
      x.ask = busy;
      x.get = () => (x.asked.length ? view('maken_inpakken') : rest());
    });
    tap(w.s, 'make');
    await settle();
    expect(w.text()).toBe(`${B('busy')} [Stop dat] [Annuleren]`);
    // It stays there while the other one goes on.
    await w.pass(3000);
    expect(w.text()).toBe(`${B('busy')} [Stop dat] [Annuleren]`);
    tap(w.s, 'cancel');
    expect(w.text()).toContain(B('make_pack', { pct: '45' }));
    expect(w.asked).toEqual([{ do: 'make' }]);
  });
  it('"Stop dat": what he wanted goes on by itself, with his file', async () => {
    const f = backupFile(300 * KB);
    const w = await start(rest());
    const app = taker(w);
    const ask = w.ask;
    let other = true;
    w.ask = b => {
      if (b.do === 'stop') other = false;
      return other ? busy() : ask(b);
    };
    await w.choose(f);
    expect(w.text()).toContain(B('busy'));
    tap(w.s, 'stop_that');
    await w.pass(0);
    expect(w.asked.map(a => a.do)).toEqual(['take', 'stop', 'take']);
    expect(w.asked[2]).toEqual(w.asked[0]);
    expect(await whole(f, app)).toBe(true);
  });
  it('the same for making one', async () => {
    let other = true;
    const w = await start(rest(), { role: 'tab' }, x => {
      x.ask = b => {
        if (b.do === 'stop') other = false;
        return b.do === 'stop' ? rest() : other ? busy() : view('maken_kopie');
      };
    });
    tap(w.s, 'make');
    await settle();
    tap(w.s, 'stop_that');
    await settle();
    expect(w.asked.map(a => a.do)).toEqual(['make', 'stop', 'make']);
    expect(w.text()).toContain(B('make_copy'));
  });
  it('his own new back-up still waits, and he takes another file: no "ander scherm"', async () => {
    const f = backupFile(300 * KB);
    const w = await start(view('gemaakt'));
    const app = taker(w);
    const ask = w.ask;
    let waits = true;
    w.ask = b => {
      if (b.do === 'stop') waits = false;
      return waits ? { ...view('gemaakt'), no: 'busy' } : ask(b);
    };
    await w.choose(f);
    expect(w.text()).toBe(
      `${B('busy_made')} [Ga door met dit bestand] [Annuleren]`
    );
    // Not after all: the new one is there still.
    tap(w.s, 'cancel');
    expect(w.text()).toContain('[Bewaar het bestand]');
    await w.choose(f);
    tap(w.s, 'instead');
    await w.pass(0);
    expect(w.asked.map(a => a.do)).toEqual(['take', 'take', 'stop', 'take']);
    expect(await whole(f, app)).toBe(true);
    // 0.7.3: the very file he just saved: looked at without a question.
    const own = view('gemaakt');
    own.job!.file!.size = f.size;
    const y = await start(own);
    const got = taker(y);
    await y.choose(f);
    await y.pass(0);
    expect(y.asked.map(a => a.do)).toEqual(['stop', 'take']);
    expect(await whole(f, got)).toBe(true);
    // Somebody else asks for a new one meanwhile: that is another screen.
    const x = await start(rest(), { role: 'tab' }, y => {
      y.ask = () => ({ ...view('gemaakt'), no: 'busy' });
    });
    tap(x.s, 'make');
    await settle();
    expect(x.text()).toContain(B('busy'));
    expect(x.text()).toContain('[Stop dat]');
  });
  it('the other one is done meanwhile: then nothing is in the way', async () => {
    const w = await start(rest(), { role: 'tab' }, x => {
      x.ask = busy;
    });
    tap(w.s, 'make');
    await settle();
    w.get = rest;
    await w.pass(1000);
    // Nor is it said that something of him went away: it was not his.
    expect(w.text()).toBe('');
    expect(w.s.byId('bkSave').hidden).toBe(false);
  });
  it('the other one sends a file: his does not go into it', async () => {
    const other = (): BackupView => ({ ...receive(0, 9_000_000), no: 'busy' });
    const w = await start(rest(), {}, x => (x.ask = other));
    await w.choose(backupFile(300 * KB));
    await w.pass(1000);
    expect(w.text()).toBe(`${B('busy')} [Stop dat] [Annuleren]`);
    expect(w.puts).toEqual([]);
  });
  it('“Stop dat” for the way back: then he can press that again', async () => {
    const w = await start(view('terug_lijst_leeg'), {}, x => {
      x.ask = b => (b.do === 'stop' ? view('terug_lijst_leeg') : busy());
    });
    tap(w.s, 'undo');
    tap(w.s, 'undo_go');
    await settle();
    expect(w.text()).toContain(B('busy'));
    tap(w.s, 'stop_that');
    await settle();
    expect(w.asked.map(a => a.do)).toEqual(['undo', 'stop']);
    // It was the job of the other one: nothing of him is gone.
    expect(w.text()).not.toContain(B('gone_made'));
    expect(w.s.byId('bkBack').textContent).toContain('Hij neemt 6');
  });
});

describe('no answer to the first tap', () => {
  it('making: it did not come in, so it is asked again', async () => {
    const w = await start(rest(), { role: 'tab' }, x => {
      x.ask = () =>
        x.asked.length < 2 ? new Error('no') : view('maken_kopie');
    });
    tap(w.s, 'make');
    await settle();
    await w.pass(3000);
    expect(w.asked.map(a => a.do)).toEqual(['make', 'make']);
    expect(w.text()).toContain(B('make_copy'));
  });
  it('it did come in: not a second time', async () => {
    const w = await start(rest(), { role: 'tab' }, x => {
      x.ask = () => new Error('no');
      x.get = () => (x.asked.length ? view('maken_inpakken') : rest());
    });
    tap(w.s, 'make');
    await settle();
    await w.pass(5000);
    expect(w.asked.map(a => a.do)).toEqual(['make']);
    expect(w.text()).toContain(B('make_pack', { pct: '45' }));
  });
  it('a file: it goes on by itself, whether that came in or not', async () => {
    for (const cameIn of [true, false]) {
      const f = backupFile(300 * KB);
      const w = await start(rest());
      const app = taker(w);
      const ask = w.ask;
      let first = true;
      w.ask = b => {
        if (!first) return ask(b);
        first = false;
        if (cameIn) ask(b);
        return new Error('no');
      };
      await w.choose(f);
      await w.pass(3000);
      expect(w.asked.map(a => a.do)).toEqual(
        cameIn ? ['take'] : ['take', 'take']
      );
      expect(await whole(f, app)).toBe(true);
    }
  });
  it('after a minute it is too late: nothing happens long after a tap', async () => {
    const w = await start(rest(), { role: 'tab' }, x => {
      x.ask = () => new Error('no');
      x.get = () => (x.asked.length ? new Error('no') : rest());
    });
    tap(w.s, 'make');
    await settle();
    await w.pass(61_000);
    w.get = rest;
    await w.pass(3000);
    expect(w.asked).toHaveLength(1);
    expect(w.text()).toBe('');
  });
  it('the app is only just starting: it is asked once that is over', async () => {
    const w = await start(rest(), { role: 'tab' }, x => {
      x.ask = () =>
        x.asked.length < 2 ? new Error('no') : view('maken_kopie');
      x.get = () => (x.asked.length ? view('app_start_nog_op') : rest());
    });
    tap(w.s, 'make');
    await settle();
    await w.pass(9000);
    expect(w.asked).toHaveLength(1);
    w.get = rest;
    await w.pass(3000);
    expect(w.asked).toHaveLength(2);
    expect(w.text()).toContain(B('make_copy'));
  });
  it('it came in, and was over soon: it is not begun once more', async () => {
    const w = await start(rest(), { role: 'tab' }, x => {
      x.ask = () => new Error('no');
      x.get = () => (x.asked.length ? view('maken_kopie') : rest());
    });
    tap(w.s, 'make');
    await settle();
    await w.pass(3000);
    expect(w.text()).toContain(B('make_copy'));
    w.get = rest; // stopped on another screen
    await w.pass(10_000);
    expect(w.asked).toHaveLength(1);
  });
  it('he does something else meanwhile: then it is that', async () => {
    const w = await start(rest(), {}, x => {
      x.ask = () => new Error('no');
      x.get = () => (x.asked.length ? null : rest());
    });
    await w.choose(backupFile(300 * KB));
    w.ask = () => view('fout_andere_homey');
    const other = backupFile(200 * KB);
    await w.choose(other);
    w.get = () => view('fout_andere_homey');
    await w.pass(60_000);
    expect(w.asked.map(a => a.do)).toEqual(['take', 'take']);
    expect(w.text()).toContain(B('fault_other_homey'));
  });
  it('the same file once more, and that did not come in: no part before it did', async () => {
    const at = receive(262_144, 9_000_000);
    const w = await start(at, {}, x => {
      x.get = () => at;
      x.ask = () => new Error('no');
    });
    await w.pass(12_000);
    w.get = () => null;
    await w.choose(backupFile(300 * KB));
    await w.pass(1000);
    expect(w.puts).toEqual([]);
  });
  it('another tap is never done twice', async () => {
    const w = await start(view('terug_proef'), {}, x => {
      x.ask = () => new Error('no');
    });
    tap(w.s, 'self');
    await settle();
    await w.pass(60_000);
    expect(w.asked).toEqual([{ do: 'self' }]);
  });
});

describe('the file is chosen in the window of the browser', () => {
  it('that shows only back-ups, where it knows them', async () => {
    const w = await start(rest());
    tap(w.s, 'choose');
    const [x] = w.files() as unknown as Array<Record<string, unknown>>;
    expect([x!.type, x!.accept, x!.hidden]).toEqual(['file', '.hbm', true]);
    expect(w.opened).toBe(1);
    // Closed without a choice, and pressed again: one field.
    tap(w.s, 'choose');
    expect(w.opened).toBe(2);
    expect(w.files()).toHaveLength(1);
    w.files()[0]!.fire('change');
    expect(w.files()).toEqual([]);
    expect(w.asked).toEqual([]);
  });
  it('not on a phone: all files would be grey there', async () => {
    const w = await start(rest(), { coarse: true });
    tap(w.s, 'choose');
    const [x] = w.files() as unknown as Array<Record<string, unknown>>;
    expect(x!.accept).toBeUndefined();
  });
});

describe('for who does not see it, or does not use a mouse', () => {
  it('another card is told, every percent is not', async () => {
    let pct = 10;
    const w = await start(rest(), {}, x => {
      x.get = () => job({ step: 'check', pct });
    });
    const told = (): string => flat(w.s.byId('bkSay').textContent);
    expect(told()).toBe(B('take_check', { pct: '10' }));
    const [head, first, long] = w.s.byId('bkNow').children as FakeEl[];
    // Under its words, and as far as it is, from the first moment.
    expect(first!.className).toBe('bk-bar');
    expect((first!.children[0] as FakeEl).style.width).toBe('10%');
    expect(flat(long!.textContent)).toBe(B('long'));
    pct = 20;
    await w.pass(1000);
    // The same card: only its number and its bar are others.
    expect(w.s.byId('bkNow').children[0]).toBe(head);
    expect(w.lines()[0]).toBe(B('take_check', { pct: '20' }));
    const bar = w.s.byId('bkNow').querySelector('.bk-bar')!;
    expect(bar.attrs).toMatchObject({
      role: 'progressbar',
      'aria-label': 'Nakijken',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': '20',
    });
    expect(told()).toBe(B('take_check', { pct: '10' }));
    // Homey is busy: another sentence, in the same place.
    w.get = () => job({ step: 'check', pct, slow: true });
    await w.pass(1000);
    expect(w.s.byId('bkNow').children[2]).toBe(long);
    expect(flat(long!.textContent)).toBe(B('slow'));
    expect(told()).toBe(B('take_check', { pct: '10' }));
    // Its end comes while that is still there: that one stays as long.
    w.get = () => view('goed');
    await w.pass(1000);
    expect(told()).toContain('Deze back-up is goed');
    await w.pass(4999);
    expect(told()).toContain('Deze back-up is goed');
    await w.pass(1);
    // After five seconds it goes: it stands in the card.
    expect(told()).toBe('');
  });
  it('only what is new is told, wherever it stands', async () => {
    const w = await start(view('terug_lijst_leeg'));
    const told = (): string => flat(w.s.byId('bkSay').textContent);
    await w.pass(5000);
    tap(w.s, 'forget');
    const gone = B('forget_before', { date: '15 maart' });
    expect(told()).toBe(gone);
    await w.pass(5000);
    // Something else on top, while that question stands there.
    w.get = () => {
      const v = view('schijf_vol');
      v.previous = view('terug_lijst_leeg').previous;
      return v;
    };
    w.backup.look();
    await settle();
    expect(flat(w.s.byId('bkBack').textContent)).toContain(gone);
    expect(told()).toBe(B('no_room'));
  });
  it('the bar of a file is called by all of its first words', async () => {
    const w = await start(receive(1_000_000, 20_000_000));
    const bar = w.s.byId('bkNow').querySelector('.bk-bar')!;
    expect(flat(bar.attrs['aria-label']!)).toBe(
      'Back-up van 12 maart 2027, 21:14'
    );
  });
  it('how far a copy is, is not known: a bar without a number', async () => {
    const w = await start(view('maken_kopie'));
    const bar = w.s.byId('bkNow').querySelector('.bk-bar')!;
    expect(bar.classList.contains('bk-any')).toBe(true);
    expect(bar.attrs['aria-valuenow']).toBeUndefined();
    expect(bar.attrs['aria-label']).toBe('Kopie maken');
    await w.pass(1000);
    expect(bar.isConnected).toBe(true);
    expect(bar.attrs['aria-valuenow']).toBeUndefined();
    // Nor while the app starts; and who is done has none.
    const has = async (name: string): Promise<boolean> =>
      !!(await start(view(name))).s.byId('bkNow').querySelector('.bk-bar');
    expect(await has('app_start_nog_op')).toBe(true);
    expect(await has('goed')).toBe(false);
  });
  it('nor how far a step is that has only just begun', async () => {
    for (const [name, k] of [
      ['maken_inpakken', 'make_pack'],
      ['nakijken', 'take_check'],
      ['samenvoegen', 'merging'],
    ] as const) {
      const v = view(name);
      v.job!.pct = null;
      const w = await start(v);
      expect(w.lines()[0]).toBe(B(k, { pct: '0' }));
      const bar = w.s.byId('bkNow').querySelector('.bk-bar')!;
      expect(bar.classList.contains('bk-any')).toBe(true);
    }
  });
  it('after a tap the keyboard is at what came in its place', async () => {
    const w = await start(view('goed'));
    const head = (): FakeEl => w.s.byId('bkNow').children[0] as FakeEl;
    expect(head().focused).toBe(false);
    tap(w.s, 'restore');
    expect(head().focused).toBe(true);
    expect(head().attrs.tabindex).toBe('-1');
    // And in sight, without a jump when it was that already.
    expect(head()).toMatchObject({ sight: { block: 'nearest' } });
    // The next card comes by itself: he stands in that one.
    w.get = () => view('samenvoegen');
    await w.pass(5000);
    expect(head().focused).toBe(true);
    // And with no card left at the first title.
    w.ask = rest;
    tap(w.s, 'stop');
    await settle();
    expect(w.s.byId('bkSaveTitle').focused).toBe(true);
  });
  it('a question of a part: at that one', async () => {
    const w = await start(view('terug_lijst_leeg'));
    tap(w.s, 'forget');
    expect(w.s.byId('bkBack').all()).toContain(w.active);
  });
  it('nor when he pressed, and nothing came of it', async () => {
    const w = await start(rest());
    tap(w.s, 'choose');
    tap(w.s, 'choose');
    w.backup.look();
    await settle();
    expect(w.s.byId('bkSaveTitle').focused).toBe(false);
    // Once he chose a file it goes to the card of that.
    taker(w);
    w.put = () => null;
    await w.choose(backupFile(300 * KB));
    const at = (): boolean => w.s.byId('bkNow').all().includes(w.active!);
    expect(at()).toBe(true);
    // And stays with it when another card comes by itself.
    w.get = () => view('nakijken');
    tap(w.s, 'stop');
    await settle();
    w.ask = () => view('nakijken');
    w.backup.look();
    await settle();
    w.active = w.s.byId('bkNow').querySelectorAll('button')[0]!;
    w.get = () => view('goed');
    await w.pass(1000);
    expect(w.text()).toContain('Deze back-up is goed');
    expect(at()).toBe(true);
    // Who stands somewhere else is left there.
    w.active = w.s.byId('bkSaveTitle');
    w.get = () => view('nakijken');
    await w.pass(5000);
    expect(w.active).toBe(w.s.byId('bkSaveTitle'));
  });
  it('but not from another sheet', async () => {
    const w = await start(view('goed'));
    w.ask = rest;
    tap(w.s, 'only_look');
    w.open = false;
    await settle();
    expect(w.s.byId('bkSaveTitle').focused).toBe(false);
  });
  it('the mark says without its colour how it is', async () => {
    const mark = async (name: string): Promise<string> => {
      const w = await start(view(name));
      const m = w.s.byId('bkNow').querySelector('.bk-mark');
      if (m) expect(m.attrs['aria-hidden']).toBe('true');
      return m?.textContent ?? '';
    };
    expect(await mark('goed')).toBe('✓');
    expect(await mark('terug_zeker')).toBe('✓');
    expect(await mark('terug_geen_plan')).toBe('!');
    expect(await mark('terug_telt_anders')).toBe('!');
    expect(await mark('fout_half')).toBe('!');
    expect(await mark('klaar_voor_herstart')).toBe('!');
    expect(await mark('geen_database')).toBe('!');
    // It goes on: there is a bar.
    expect(await mark('nakijken')).toBe('');
    // Nothing he can do about it, and nothing wrong.
    expect(await mark('oude_homey')).toBe('');
  });
  it('the first words say what it is: those are bold', async () => {
    const bold = async (
      name: string,
      o: Parameters<typeof world>[1] = {}
    ): Promise<string> => {
      const { s } = await start(view(name), o);
      const all = s.byId('bkNow').querySelectorAll('b');
      expect(all).toHaveLength(1);
      return flat(all[0]!.textContent);
    };
    expect(await bold('goed')).toBe('Deze back-up is goed:');
    expect(await bold('fout_andere_homey')).toBe(
      'Deze back-up komt van een andere Homey.'
    );
    // All of it, when it is one sentence.
    expect(await bold('oude_homey')).toBe(B('old_homey'));
    // What he has to do now belongs to it.
    expect(await bold('klaar_voor_herstart')).toBe(
      'Alles staat klaar. Start de app nu opnieuw, dan zet hij alles terug.'
    );
    // How far it is as well; also when that number changes.
    const w = await start(receive(1_000_000, 20_000_000));
    w.get = () => receive(5_000_000, 20_000_000);
    await w.pass(2000);
    const line = w.s.byId('bkNow').querySelector('.bk-head')!;
    const [b, rest] = line.querySelectorAll('span, b').slice(-2);
    expect([b!.tag, rest!.tag]).toEqual(['b', 'span']);
    expect(flat(b!.textContent)).toBe('Back-up van 12 maart 2027, 21:14.');
    expect(flat(rest!.textContent)).toContain('5 van 20 MB');
    expect(await bold('maken_inpakken')).toBe('Inpakken: 45 %');
  });
  it('the choice of settings is one question with two answers', async () => {
    const w = await start(view('goed'));
    tap(w.s, 'restore');
    const group = w.s.byId('bkNow').querySelector('.pills')!;
    expect(group.attrs).toMatchObject({
      role: 'radiogroup',
      'aria-label': text('backup.ask_settings'),
    });
    const both = group.querySelectorAll('input') as unknown as Array<
      Record<string, unknown>
    >;
    expect(both.map(x => [x.type, x.name, x.value, x.checked])).toEqual([
      ['radio', 'bkKeep', 'backup', true],
      ['radio', 'bkKeep', 'now', false],
    ]);
  });
});

describe('how it looks', () => {
  const kinds = async (
    name: string,
    keys: string[] = [],
    where = 'bkNow',
    o: Parameters<typeof world>[1] = {}
  ): Promise<Record<string, string>> => {
    const w = await start(view(name), o);
    for (const k of keys) tap(w.s, k);
    const all = w.s.byId(where).querySelectorAll('button');
    return Object.fromEntries(all.map(b => [flat(b.textContent), b.className]));
  };
  it('one button is filled: the one it is about', async () => {
    expect(await kinds('goed')).toEqual({
      Terugzetten: 'btn btn-go',
      'Klaar, ik wilde alleen kijken': 'btn',
    });
    expect(await kinds('goed', ['restore'])).toEqual({
      'Ja, zet terug': 'btn btn-go',
      Annuleren: 'btn btn-quiet',
    });
    expect(await kinds('rust_nog_niets', [], 'bkLook')).toEqual({
      'Kies een bestand': 'btn btn-go',
    });
    // Stopping, or going on without something, is never that.
    expect(await kinds('nakijken')).toEqual({ Stop: 'btn btn-quiet' });
    expect(await kinds('goed_eigen_mist', ['restore'])).toEqual({
      'Kijk opnieuw': 'btn btn-go',
      'Ga verder zonder': 'btn btn-quiet',
      Annuleren: 'btn btn-quiet',
    });
    expect(await kinds('goed_vraag_stekkers', ['restore'])).toEqual({
      Wasmachine: 'btn',
      Droger: 'btn',
      'Geen van deze': 'btn btn-quiet',
      Annuleren: 'btn btn-quiet',
    });
  });
  it('nor what stands below: his old data, and the list', async () => {
    expect(await kinds('terug_lijst_leeg', [], 'bkBack')).toEqual({
      'Zet die terug': 'btn',
      'Gooi weg': 'btn',
    });
    // Red: that can not be undone.
    expect(await kinds('terug_lijst_leeg', ['forget'], 'bkBack')).toEqual({
      'Ja, gooi weg': 'btn btn-danger',
      Nee: 'btn btn-quiet',
    });
    expect(await kinds('terug_proef')).toMatchObject({
      'Zet op zelfconsumptie': 'btn',
      'Zet goed': 'btn',
      'Hoeft niet': 'dv-link',
    });
    expect(await kinds('goed_stekker_gezegd', ['restore'])).toMatchObject({
      'Klopt niet': 'dv-link',
    });
  });
  it('a part says with a mark how it stands, and quietly what goes with it', async () => {
    const lines = async (
      name: string,
      where: string,
      o: Parameters<typeof world>[1] = {}
    ): Promise<string[]> => {
      const w = await start(view(name), o);
      expect(w.s.byId(where).className).toBe('bk-part');
      return w.s
        .byId(where)
        .querySelectorAll('p')
        .map(x => x.className);
    };
    expect(await lines('rust_met_laatste', 'bkSave')).toEqual([
      '',
      'bk-state bk-ok',
    ]);
    expect(await lines('rust_nog_niets', 'bkSave')).toEqual([
      '',
      'bk-state bk-none',
    ]);
    // 0.7.3: a later one that nobody looked at yet.
    const made = '2027-03-13 08:05';
    for (const name of ['rust_met_laatste', 'rust_nog_niets']) {
      const w = await start({ ...view(name), made });
      expect(w.s.byId('bkSave').textContent.replace(/\s+/g, ' ')).toContain(
        'Je back-up van 13 maart 2027, 08:05 is nog niet nagekeken.'
      );
    }
    expect(await lines('rust_nog_niets', 'bkLook')).toEqual(['']);
    expect(await lines('rust_nog_niets', 'bkLook', { role: 'tab' })).toEqual([
      'muted',
    ]);
  });
  it('nothing measured yet: not why a wide window does not open here', async () => {
    const w = await start(view('rust_leeg'), { door: 'reach' });
    expect(parts(w.s)[0]).toBe(
      `   | Alles bewaren: ${B('a_what')} ${B('a_empty')}`
    );
    // On a phone it is said: there it does not work anyway.
    const x = await start(view('rust_leeg'), { role: 'app' });
    expect(parts(x.s)[0]).toContain(B('phone'));
    // In the wide window itself there is no such thing.
    const y = await start(rest(), { role: 'tab' });
    expect(parts(y.s)[0]).not.toContain(text('backup.a_wide'));
  });
  it('a question of a part is a card there, and after it the part again', async () => {
    const w = await start(view('terug_lijst_leeg'));
    const box = w.s.byId('bkBack');
    tap(w.s, 'undo');
    expect(box.className).toBe('bk-card bk-ask');
    tap(w.s, 'cancel');
    expect(box.className).toBe('bk-part');
    expect(box.querySelectorAll('p')).toHaveLength(1);
  });
  it('what did not change stays the same node', async () => {
    const w = await start(view('terug_zeker'));
    const [save, line] = [w.s.byId('bkSave'), w.s.byId('bkKnows')].map(
      x => x.children[0]
    );
    w.backup.look();
    await settle();
    expect(looks(w)).toBe(2);
    expect(w.s.byId('bkSave').children[0]).toBe(save);
    expect(w.s.byId('bkKnows').children[0]).toBe(line);
    // Another back-up was found good: that line, and not one more.
    const v = view('terug_zeker');
    v.last!.madeAt = '2027-04-02 10:00';
    w.get = () => v;
    const had = parts(w.s)[0];
    w.backup.look();
    await settle();
    expect(parts(w.s)[0]).not.toBe(had);
    expect(parts(w.s)[0]!.match(/in één bestand/g)).toHaveLength(1);
  });
  it('the page hears of it every time', async () => {
    const w = await start(view('goed'));
    const n = w.draws;
    tap(w.s, 'restore');
    expect(w.draws).toBe(n + 1);
  });
});

describe('before there is an answer', () => {
  it('nothing: not that there is none, nor a button', async () => {
    const w = await start(rest(), {}, x => (x.get = () => null));
    expect(w.text()).toBe('');
    expect(parts(w.s)).toEqual([]);
    await w.pass(19_999);
    expect(w.text()).toBe('');
    await w.pass(1);
    expect(w.text()).toBe(B('no_answer'));
  });
  it('opened twice: it does not look twice as often', async () => {
    const w = await start(view('goed'));
    w.backup.show();
    await settle();
    w.backup.show();
    await settle();
    const n = looks(w);
    await w.pass(20_000);
    expect(looks(w)).toBe(n + 4);
  });
});

describe('on trial, and nothing left to do', () => {
  it('no button: it is not over yet', async () => {
    const v = view('terug_proef');
    v.result!.todo = [];
    const w = await start(v);
    expect(w.text()).not.toContain('[');
    expect(w.text()).not.toContain(B('todo_title'));
  });
});

describe('every state, word for word', () => {
  // The screens of the design; what is not a state is in backup-page.test.ts.
  const ALL = sections('backup-screens-nl.txt').filter(
    x => x.name in VOORBEELDEN
  );
  const card = (x: Section): string[] =>
    x.lines.filter(l => !/^ {3}(rij:|\|)/.test(l));
  /** 12 of the 29 MB are in, all, and it was saved. */
  function inWide(x: Section): string[] {
    const v = view(x.name);
    const size = v.job!.file!.size;
    const c = HbmBackup.card(words(), v, {
      role: 'tab',
      got: x.tap === 'fetch' ? size * 0.42 : size,
      saved: x.tap === 'save',
    }) as { lines: string[]; buttons: string[] };
    const buttons = c.buttons.map(b => `[${B(`btn_${b}`)}]`);
    return [...c.lines, buttons.join(' ')].map(l => `   ${flat(l)}`);
  }
  it('has a screen for every example', () => {
    expect([...new Set(ALL.map(x => x.name))].sort()).toEqual(
      Object.keys(VOORBEELDEN).sort()
    );
  });
  it.each(ALL.map(x => [x.title, x] as const))('%s', async (_, x) => {
    if (x.where) return expect(inWide(x)).toEqual(card(x));
    const v = view(x.name);
    // "Somebody is busy": only in the answer to what he pressed.
    const w = v.no
      ? await start(rest(), { role: 'tab' }, y => (y.ask = () => v))
      : await start(v);
    if (v.no) tap(w.s, 'make');
    if (x.tap === 'geen bestand') await w.pass(12_000);
    else if (x.tap) tap(w.s, x.tap);
    await settle();
    expect(screen(w.s)).toEqual(card(x));
    // No row for buttons without one, no list without a line.
    for (const box of ['.bk-btns', '.bk-todo', '.bk-how', '.pills'])
      for (const y of w.s.byId('tab-backup').querySelectorAll(box))
        expect(y.children.length, box).toBeGreaterThan(0);
  });
  it.each(
    ALL.filter(x => x.lines.some(l => l.startsWith('   rij:'))).map(
      x => [x.name, x] as const
    )
  )('%s: the line of Instellen, and the parts under it', async (name, x) => {
    const v = view(name);
    const [row] = HbmBackup.row(words(), v) as [string];
    expect(`   rij: ${row || '-'}`).toBe(
      x.lines.find(l => l.startsWith('   rij:'))
    );
    const got = parts((await start(v)).s);
    const want = x.lines.filter(l => l.startsWith('   |'));
    if (want.length) expect(got).toEqual(want);
    // Something goes on: nothing else can be begun meanwhile.
    if (v.can !== 'yes' || (v.job && !v.job.fault)) expect(got).toEqual([]);
    else expect(got.length).toBeGreaterThan(1);
  });
});
