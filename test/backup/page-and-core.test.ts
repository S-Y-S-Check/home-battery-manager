import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OwnDevice, ServiceDeps } from '../../lib/backup/inside';
import { BackupService } from '../../lib/backup/service';
import type { BackupAsk, BackupPut } from '../../lib/backup/types';
import type { SqliteStorage } from '../../lib/db/sqlite-storage';
import {
  boxes,
  el,
  flat,
  HbmBackup,
  parts,
  screen,
  tap,
  text,
  words,
  type Drawn,
  type Role,
} from '../settings/backup-kit';
import { FakeSide } from './fakes';
import {
  App,
  CLEAN,
  house,
  live,
  NEW_BATTERY,
  OLD_BATTERY,
  Shelf,
  TICKED,
  ZONE,
} from './house';

/**
 * 0.7.2: the sheet Back-up (settings/backup.js) on the real service
 * (lib/backup/service.ts), with a real file in between: made, saved, checked,
 * and put back in a clean app. Everything else is tested on one side only.
 */

/** A busy computer takes its time: a second is not enough. */
const soon = (f: () => unknown) =>
  vi.waitFor(f, { timeout: 60_000, interval: 5 });
const HOUR = 3600;
/** Friday 4-12-2026, 00:00 in Amsterdam. */
const DEC4 = Date.parse('2026-12-03T23:00:00Z') / 1000;
const MADE_S = DEC4 + 12 * HOUR;
const NOW_S = DEC4 + 16 * HOUR;

let shelf: Shelf;
let services: BackupService[] = [];
beforeEach(() => (shelf = new Shelf()));
afterEach(async () => {
  for (const s of services) await s.ask({ do: 'stop' });
  services = [];
  shelf.clear();
});

const battery = (id: string): OwnDevice => ({
  id,
  kind: 'battery',
  name: 'S2400',
  codes: ['aaaaaaaaaaaa'],
  powers: { chargeW: 2400, dischargeW: 800 },
});

/** The app around the service. */
function app(storage: SqliteStorage, nowS: number, homey = 'home') {
  const at = { nowMs: nowS * 1000 };
  const side = new FakeSide(() => at.nowMs);
  const settings = new Map<string, unknown>();
  const errors: string[] = [];
  const deps: ServiceDeps = {
    storage: () => storage,
    settings: {
      get: key => settings.get(key) ?? null,
      set: (key, value) => void settings.set(key, value),
      unset: key => void settings.delete(key),
    },
    dir: shelf.dir,
    now: () => at.nowMs,
    zone: () => ZONE,
    version: () => '0.7.2',
    homeyId: () => Promise.resolve(homey),
    deviceIds: () => Promise.resolve(new Set(['p1', 'plug'])),
    side,
    later: (fn, ms) => {
      if (ms < 1000) setImmediate(fn);
    },
    noteEvent: () => undefined,
    log: () => undefined,
    error: (...x) => void errors.push(x.join(' ')),
  };
  const service = new BackupService(deps, {
    free: () => Promise.resolve(1e12),
  });
  services.push(service);
  return { service, side, settings, errors, at };
}

/** The sheet on that service, as Homey hands it over: as JSON. */
function sheet(service: BackupService, role: Role) {
  const s: Drawn = boxes();
  const asked: BackupAsk[] = [];
  const saved: { name: string; blob: Blob | null } = { name: '', blob: null };
  type Done = (err: unknown, x?: unknown) => void;
  const answer = (p: Promise<unknown>, done: Done): void =>
    void p.then(
      x => done(null, JSON.parse(JSON.stringify(x))),
      (e: unknown) => done(e)
    );
  const nodes = s as unknown as { body: ReturnType<typeof el> };
  const page = HbmBackup.create({
    doc: {
      body: nodes.body,
      getElementById: (id: string) => nodes.body.querySelector(`#${id}`),
    },
    win: {
      Date,
      Blob,
      // In a hurry, but for the time an answer may take.
      setTimeout: (f: () => void, ms: number) =>
        setTimeout(f, ms < 20_000 ? Math.min(ms, 2) : ms),
      clearTimeout,
      URL: {
        createObjectURL: (b: Blob) => ((saved.blob = b), 'blob:1'),
        revokeObjectURL: () => undefined,
      },
      matchMedia: () => ({ matches: false }),
    },
    el: (...a: Parameters<typeof el>) => {
      const x = el(...a);
      if (a[0] === 'a')
        x.addEventListener('click', () => {
          saved.name = (x as unknown as { download: string }).download;
        });
      return x;
    },
    w: words(),
    role,
    door: () => 'open',
    full: () => true,
    open: () => true,
    get: (path: string, done: Done) => {
      const m = /^\/backup\/part\/(\w+)\/(\d+)$/.exec(path);
      answer(
        m ? service.part(m[1]!, Number(m[2])) : Promise.resolve(service.view()),
        done
      );
    },
    ask: (b: BackupAsk, done: Done) => {
      asked.push(b);
      answer(service.ask(JSON.parse(JSON.stringify(b))), done);
    },
    put: (b: BackupPut, done: Done) =>
      answer(service.put(JSON.parse(JSON.stringify(b))), done),
    wide: () => undefined,
    home: () => undefined,
    shadow: () => undefined,
    go: () => null,
    drawn: () => undefined,
  }) as { show(): void };
  page.show();
  const now = (): string => flat(screen(s).join(' '));
  return {
    s,
    asked,
    saved,
    now,
    parts: () => parts(s).join('\n'),
    sees: (words: string) => soon(() => expect(now()).toContain(flat(words))),
    press: (key: string) => tap(s, key),
    choose: async (file: unknown) => {
      const button = `[${flat(text('backup.btn_choose'))}]`;
      await soon(() => expect(now() + parts(s).join()).toContain(button));
      tap(s, 'choose');
      const [x] = nodes.body.querySelectorAll('input[type="file"]');
      Object.assign(x!, { files: [file] });
      x!.fire('change');
    },
  };
}
const B = (k: string): string => flat(text(`backup.${k}`));

/**
 * The house of before: half a day, and its file, made on the sheet. `closed`:
 * the wide window goes as soon as the file is saved, without "Klaar".
 */
async function made(
  closed = false
): Promise<{ file: File; old: ReturnType<typeof app> }> {
  const s = shelf.db('old');
  await live(s, house('page'), TICKED, DEC4, MADE_S);
  const old = app(s, MADE_S);
  old.side.devices = [battery(OLD_BATTERY)];
  const wide = sheet(old.service, 'tab');
  await soon(() => expect(wide.parts()).toContain('[Back-up maken]'));
  wide.press('make');
  await wide.sees('[Bewaar het bestand]');
  expect(wide.now()).toMatch(
    /^Klaar: 1 dag, van 4 december tot en met 4 december \(\d+(,\d)? MB\)\./
  );
  wide.press('save');
  expect(wide.now()).toContain('Kijk of HBM-back-up-2026-12-04.hbm bij je');
  const file = new File([await wide.saved.blob!.arrayBuffer()], 'x.hbm');
  if (!closed) {
    wide.press('done');
    await soon(() => expect(wide.now()).toBe(''));
  }
  expect(old.errors).toEqual([]);
  return { file, old };
}
/** The app after it was removed and installed again. */
async function clean(homey?: string) {
  const s = shelf.db('new');
  const a = new App(s, house('page'), CLEAN, DEC4 + 14 * HOUR, {
    pairedAt: DEC4 + 14 * HOUR,
  });
  await a.until(NOW_S);
  const x = app(s, NOW_S, homey);
  x.side.link = (then, now) => ({
    ids: new Map([[OLD_BATTERY, NEW_BATTERY]]),
    own: then.map(o => ({
      id: o.id,
      name: o.name,
      kind: o.kind,
      state: now.length ? 'linked' : 'missing',
      ...(now.length ? {} : { must: true as const }),
    })),
  });
  return x;
}

describe('the sheet and the service, with a real file in between', () => {
  it('that window closed without a tap on “Klaar”, as it says itself: the normal one goes on from there', async () => {
    const { file, old } = await made(true);
    const page = sheet(old.service, 'frame');
    await page.sees(B('made_tab'));
    expect(page.now()).toContain('[Bewaar het bestand] [Kies een bestand]');
    await page.choose(file);
    await page.sees(B('good_same'));
    // Nobody was in the way: it is the back-up that waited there.
    expect(page.asked.map(a => a.do)).toEqual(['stop', 'take']);
    page.press('done');
    await vi.waitFor(() => expect(page.now()).toBe(''));
    expect(old.errors).toEqual([]);
  });
  it('makes one, saves it, and finds it good', async () => {
    const { file, old } = await made();
    const page = sheet(old.service, 'frame');
    await page.choose(file);
    await page.sees(B('good_same'));
    expect(page.asked.map(a => a.do)).toEqual(['take']);
    page.press('done');
    await soon(() =>
      expect(page.parts()).toContain(
        'Laatste goede back-up: 4 december 2026, 12:00.'
      )
    );
    expect(old.errors).toEqual([]);
  }, 120_000);

  it('a clean app: first the battery, then the question, then a start', async () => {
    const { file } = await made();
    const x = await clean();
    const page = sheet(x.service, 'frame');
    await page.choose(file);
    await page.sees('Deze back-up is goed: 1 dag, van 4 december');
    page.press('restore');
    expect(page.now()).toContain(B('need_battery'));
    // He adds it, with the name it had.
    x.side.devices = [battery(NEW_BATTERY)];
    page.press('look');
    await page.sees(B('ask_what'));
    expect(page.now()).toMatch(
      /Van 4 december 1[12]:\d\d tot 1[45]:\d\d is niets bewaard\./
    );
    page.press('go');
    await page.sees('Alles staat klaar. Start de app nu opnieuw');
    expect(page.asked.at(-1)).toEqual({ do: 'merge', settings: 'backup' });
    expect(x.side.asked).toEqual(['ready']);
    expect(x.errors).toEqual([]);
    page.press('not_now');
    await soon(() => expect(page.now()).toBe(''));
    expect(x.side.asked).toEqual(['ready', 'drop']);
  }, 120_000);

  it('files that can not go back: the app and the page say the same', async () => {
    const { file } = await made();
    const x = await clean('another home');
    const page = sheet(x.service, 'frame');
    await page.choose(file);
    await page.sees(B('fault_other_homey'));
    page.press('ok');
    await soon(() => expect(page.now()).toBe(''));
    // Cut short, and one byte another: the page sees the first, the app the
    // second.
    await page.choose(file.slice(0, file.size - 5000));
    await page.sees('Dit bestand is niet compleet');
    expect(page.asked.map(a => a.do)).toEqual(['take', 'stop']);
    page.press('ok');
    const bytes = new Uint8Array(await file.arrayBuffer());
    bytes[bytes.length - 100]! ^= 1;
    const y = app(shelf.db('third'), NOW_S);
    const other = sheet(y.service, 'frame');
    await other.choose(new File([bytes], 'x.hbm'));
    await other.sees(B('fault_damaged'));
  }, 120_000);

  it('two screens: the second is told, and can take over with its file', async () => {
    const { file, old } = await made();
    const one = sheet(old.service, 'tab');
    const two = sheet(old.service, 'frame');
    await soon(() => expect(one.parts()).toContain('[Back-up maken]'));
    // Asked at the same moment as he presses.
    const chosen = two.choose(file);
    one.press('make');
    await chosen;
    await two.sees(B('busy'));
    two.press('stop_that');
    await two.sees(B('good_same'));
    expect(two.asked.map(a => a.do)).toEqual(['take', 'stop', 'take']);
  }, 120_000);
});
