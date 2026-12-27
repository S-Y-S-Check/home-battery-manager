import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { BackupAsk, BackupView } from '../../lib/backup/types';
import { VANDAAG, VOORBEELDEN, VRAGEN } from '../backup/examples';
import {
  anew,
  cardLines,
  flat,
  openBackup,
  parts,
  screen,
  sections,
  T,
  tap,
  text,
  type Lang,
  type Section,
  type Sheet,
  type SheetOptions,
} from './backup-kit';
import { FakeEl, nl, openSettings, type SettingsPage } from './page-runner';

/**
 * 0.7.2: the sheet Back-up (settings/backup.js) on the page. In every state the
 * app can give (test/backup/examples.ts) it says word for word what
 * test/fixtures/backup-screens-nl.txt says, and offers those buttons.
 */

const NL = sections('backup-screens-nl.txt');
const STATES = NL.filter(x => x.name in VOORBEELDEN);
const section = (begin: string): string[] =>
  NL.find(x => x.title.startsWith(begin))!.lines.map(l => l.trim());
const view = (name: string): BackupView => structuredClone(VOORBEELDEN[name]!);

/** What was pressed to come there. */
function pressed(s: Sheet, x: Section): string[] {
  if (x.tap === 'geen bestand') {
    s.pass(10_000);
    s.timeouts();
  } else if (x.tap) tap(s, x.tap);
  return screen(s);
}
const states = (lang: Lang): string => {
  // One page for all of them: each as if the sheet had just opened.
  const s = openBackup(view('rust_leeg'), { lang });
  const out: string[] = [];
  for (const x of STATES) {
    if (x.where || view(x.name).no) continue; // backup.test.ts
    anew(s, view(x.name));
    out.push(`## ${x.title}`, ...pressed(s, x));
    if (!x.lines.some(l => l.startsWith('   rij:'))) continue;
    anew(s, view(x.name));
    const [row] = s.page.HbmBackup.row(s.page.bkWords(s.homey), s.view);
    out.push(`   rij: ${flat(row) || '-'}`, ...parts(s));
  }
  return `${out.join('\n').replace(/^## /gm, '\n## ').trim()}\n`;
};

describe('every state on the page itself, in its own words and numbers', () => {
  it('there is a screen for every example, and five more', () => {
    expect(new Set(STATES.map(x => x.name)).size).toBe(
      Object.keys(VOORBEELDEN).length
    );
    expect(NL.length - STATES.length).toBe(5);
  });
  it('Dutch', () => {
    const all = states('nl').split('\n');
    const lines = new Set(STATES.flatMap(x => [`## ${x.title}`, ...x.lines]));
    // Every line is one of the design; that each stands where it belongs is in
    // backup.test.ts.
    expect(all.filter(l => l && !lines.has(l) && !/^ {3}\|/.test(l))).toEqual(
      []
    );
    expect(all.length).toBeGreaterThan(400);
  });
  it('English', async () => {
    await expect(states('en')).toMatchFileSnapshot(
      path.join(__dirname, '../fixtures/backup-screens-en.txt')
    );
  });
});

/** `phone | Alles bewaren: …`, as the fixture has them. */
const otherWindows = (who: string): string[] =>
  section('Op de telefoon')
    .filter(l => l.startsWith(`| ${who} |`))
    .map(l => `   ${l.replace(` ${who} |`, '')}`);
const bk = (k: string, map: Record<string, string> = {}): string =>
  Object.entries(map).reduce(
    (t, [a, b]) => t.replace(`{${a}}`, b),
    flat(text(`backup.${k}`))
  );
const home = (k: string): string => flat(text(`wide.home_${k}`));

describe('three kinds of windows', () => {
  it('on a phone: that it does not work there, and where it does', () => {
    const s = openBackup(view('rust_nog_niets'), { role: 'app' });
    expect(parts(s)).toEqual(otherWindows('telefoon'));
    // Who measured nothing yet reads the same.
    const none = openBackup(view('rust_leeg'), { role: 'app' });
    expect(parts(none)[0]).toContain(`${bk('a_empty')} ${bk('phone')}`);
  });
  it('the wide window: making there, choosing not', () => {
    const s = openBackup(view('rust_nog_niets'), { role: 'tab' });
    expect(parts(s)).toEqual(otherWindows('breed'));
    const none = openBackup(view('rust_leeg'), { role: 'tab' });
    expect(parts(none)[0]).not.toContain('[');
  });
  it('a back-up that is ready, on a phone: not a button that does nothing', () => {
    const s = openBackup(view('gemaakt'), { role: 'app' });
    expect(screen(s).map(l => l.trim())).toEqual([
      bk('made_wide'),
      bk('phone'),
      '[Annuleren]',
    ]);
  });
  it.each(['address', 'reach'] as const)(
    'no wide window from here (%s): why, and where it does open',
    door => {
      const s = openBackup(view('rust_nog_niets'), { door });
      const [save] = parts(s);
      expect(save).toContain(`${bk('a_wide')} ${home(door)}`);
      expect(save).toMatch(/\[Naar my\.homey\.app\]$/);
      const made = screen(openBackup(view('gemaakt'), { door }));
      expect(made.map(l => l.trim())).toEqual([
        bk('made_look'),
        bk('made_not_yet'),
        home(door),
        '[Kies een bestand] [Naar my.homey.app] [Annuleren]',
      ]);
    }
  );
  it('nobody told why: the address is another one than Homey has', () => {
    const s = openBackup(view('rust_nog_niets'), { door: 'phone' });
    s.page.HbmWide.room = () => true;
    s.page.backup.draw();
    expect(parts(s)[0]).toContain(home('address'));
  });
  it('the browser of a phone: no room for one; the file can be chosen', () => {
    const s = openBackup(view('rust_nog_niets'), { door: 'phone' });
    const [save, look] = parts(s);
    expect(save).toContain(bk('phone'));
    expect(save).not.toContain('[');
    expect(look).toContain('[Kies een bestand]');
  });
  it('not known yet whether it opens: no button, and then there is one', () => {
    const s = openBackup(view('rust_nog_niets'), { door: 'not yet' });
    expect(parts(s)[0]).toMatch(/Bewaren kan alleen in een breed venster\.$/);
    s.page.HbmWide.host = () => ({ open: () => 0, end: () => 0 });
    s.page.HbmWide.canOpen = () => false;
    s.page.HbmWide.atHome = () => ({
      then: (f: (x: string) => void) => f('yes'),
    });
    s.page.wideDoor(s.homey);
    expect(parts(s)[0]).toContain('[Back-up maken]');
    // Or why not: the line at the top of the page says the same.
    const x = openBackup(view('rust_nog_niets'), { door: 'not yet' });
    x.page.HbmWide.canOpen = () => false;
    x.page.HbmWide.atHome = () => ({
      then: (f: (x: string) => void) => f('reach'),
    });
    x.page.wideDoor(x.homey);
    expect(parts(x)[0]).toContain(home('reach'));
  });
  it('the button presses the one at the top of the page', () => {
    const s = openBackup(view('gemaakt'));
    let pressed = 0;
    s.byId('wideOpen').addEventListener('click', () => pressed++);
    tap(s, 'save');
    expect(pressed).toBe(1);
    // And the way to where it does open is the one of the wide window.
    const x = openBackup(view('rust_nog_niets'), { door: 'reach' });
    let went = 0;
    x.page.HbmWide.toHomey = () => went++;
    tap(x, 'wide.home_go');
    expect(went).toBe(1);
  });
  it('the wide window had it: nothing is said to be gone after that', () => {
    const s = openBackup(view('gemaakt'));
    s.page.wideLend(s.homey, true);
    s.timeouts();
    s.view = view('rust_nog_niets');
    s.page.wideLend(s.homey, false);
    expect(screen(s)).toEqual([]);
    expect(parts(s)).toHaveLength(2);
  });
  it('and while it has it, this page asks nothing for itself', () => {
    const s = openBackup(view('maken_inpakken'));
    s.page.wideLend(s.homey, true);
    s.asked = [];
    s.timeouts();
    expect(s.asked).toEqual([]);
  });
  it('the wide window without its link says nothing of an answer', () => {
    const s = openBackup(view('maken_inpakken'), { role: 'tab' });
    s.page.wideState = 'gone';
    s.asked = [];
    s.timeouts();
    expect(s.asked).not.toContain('GET /backup');
    expect(screen(s).join()).not.toContain(bk('no_answer'));
  });
});

describe('Eenvoudig and Uitgebreid', () => {
  const fold = (s: Sheet): FakeEl | null =>
    s.byId('tab-backup').querySelector('[data-part="backup:back"]');
  it('Eenvoudig: two short parts open, the others a line', () => {
    const s = openBackup(view('terug_lijst_leeg'));
    for (const id of ['bkSaveTitle', 'bkLookTitle'])
      expect(s.byId(id).closest('details')).toBeNull();
    const back = fold(s)!;
    expect(back.open).toBe(false);
    expect(flat(back.querySelector('summary')!.textContent)).toBe(
      'Terug naar hoe het was15 maart'
    );
    expect(back.querySelector('#bkBack')).toBe(s.byId('bkBack'));
    // "Goed om te weten" stands under it, not in it: behind the line that every
    // sheet has for what explains (0.7.2).
    const know = s.byId('bkKnow').closest('.sh-why')!;
    expect(know.parent).toBe(s.byId('tab-backup'));
    expect(know.open).toBe(false);
    expect(flat(know.querySelector('summary')!.textContent)).toBe(
      `${nl('settings.plan_settings.more')}${nl('settings.calm.in.know')}`
    );
    // His question about it: never behind a closed line.
    tap(s, 'forget');
    s.page.sheetRun();
    expect(fold(s)!.open).toBe(true);
  });
  it('Uitgebreid: that part is open as well', () => {
    const s = openBackup(view('terug_lijst_leeg'), { level: 'full' });
    expect(fold(s)!.open).toBe(true);
    expect(s.byId('bkKnow').open).toBe(false);
  });
  it('without other data that part is not there', () => {
    const s = openBackup(view('rust_met_laatste'));
    expect(fold(s)).toBeNull();
    expect(s.byId('bkBackTitle').hidden).toBe(true);
  });
  it('"Goed om te weten": with what it took only for who asks for more', () => {
    const want = section('Goed om te weten').map(l =>
      l.replace(/^- /, '').replace(/ +\(alleen in Uitgebreid\)$/, '')
    );
    const list = (s: Sheet): string[] =>
      s
        .byId('bkKnows')
        .querySelectorAll('li')
        .map(li => flat(li.textContent));
    const s = openBackup(view('rust_met_laatste'));
    expect(list(s)).toEqual(want.slice(0, -1));
    // The switch at the top: at once.
    s.page.levelChoose(s.homey, 'full');
    expect(list(s)).toEqual(want);
    const long = view('rust_met_laatste');
    long.cost!.tookS = 905;
    const x = openBackup(long, { level: 'full' });
    expect(list(x).at(-1)).toContain('duurde 15 minuten. Rekentijd');
    long.cost!.tookS = 1.2;
    const y = openBackup(long, { level: 'full' });
    expect(list(y).at(-1)).toContain('duurde 1 seconde. Rekentijd');
    // Nothing took anything yet.
    const none = openBackup(view('rust_nog_niets'), { level: 'full' });
    expect(list(none)).toEqual(want.slice(0, -1));
  });
  it('is not there when nothing can be done', () => {
    for (const name of ['oude_homey', 'geen_database', 'app_start_nog_op'])
      expect(openBackup(view(name)).byId('bkKnow').hidden, name).toBe(true);
    expect(openBackup(view('maken_kopie')).byId('bkKnow').hidden).toBe(false);
  });
  it('the titles of its parts are those of every sheet', () => {
    const s = openBackup(view('terug_lijst_leeg'), { level: 'full' });
    // Blue with its line: right under the sheet (.sheet > h2), or in the line
    // that folds.
    for (const id of ['bkSaveTitle', 'bkLookTitle'])
      expect(s.byId(id).parent).toBe(s.byId('tab-backup'));
    expect(s.byId('bkBackTitle').parent!.tag).toBe('summary');
  });
});

describe('small things that are said right', () => {
  const lines = (v: BackupView, o: SheetOptions = {}): string =>
    screen(openBackup(v, o)).join('\n');
  it('a small file: not 0 of 0 MB', () => {
    const v = view('binnenhalen');
    Object.assign(v.job!, { got: 0, size: 300_000 });
    expect(lines(v)).toContain('0,1 van 0,3 MB');
    const made = view('gemaakt');
    made.job!.file!.size = 420_000;
    const c = openSettings().page.HbmBackup.card as (...a: unknown[]) => {
      lines: string[];
    };
    const s = openBackup(made, { role: 'tab' });
    const w = s.page.bkWords(s.homey);
    const me = { role: 'tab', got: 420_000 };
    expect(flat(c(w, made, me).lines[0]!)).toContain('(0,4 MB)');
    const half = view('fout_half');
    half.job!.fault = { code: 'half', missingMb: 0.02 };
    expect(lines(half)).toContain('er ontbreekt 0,1 MB');
  });
  it('room: never "640 needed, 640 free"', () => {
    const v = view('fout_geen_ruimte');
    v.job!.fault = { code: 'no_room', needMb: 640.2, freeMb: 639.9 };
    expect(lines(v)).toContain('641 MB nodig, 639 MB vrij');
  });
  it('a back-up over New Year: with the years', () => {
    const v = view('goed');
    v.job!.found!.span = { days: 1, from: '2026-11-30', to: '2027-01-03' };
    expect(lines(v)).toContain(
      '1 dag, van 30 november 2026 tot en met 3 januari 2027'
    );
  });
  it('a back-up of the first day: nothing was counted, so nothing is said of it', () => {
    const v = view('terug_zeker');
    v.result!.facts!.sum = { days: 0, kwh: 0, eur: null };
    expect(lines(v)).not.toContain('Nageteld');
    expect(lines(v)).toContain('Je back-up staat terug');
    // Nothing measured in the clean days either: nothing came with it.
    expect(lines(v)).toContain('Met je dagen van nu erbij zijn het er 43.');
    v.now!.days = v.result!.facts!.span.days;
    expect(lines(v)).not.toContain('Met je dagen van nu erbij');
    v.now = null;
    expect(lines(v)).not.toContain('Met je dagen van nu erbij');
  });
  it('only what goes by itself is left: that is no "Doe dit nog"', () => {
    const v = view('terug_alles_gedaan');
    v.result!.todo = [{ k: 'counting', days: 2 }];
    const s = openBackup(v);
    expect(screen(s).slice(-2)).toEqual([
      '   De app rekent nog 2 dagen opnieuw uit. Dat gaat vanzelf.',
      '   [Goed] [Naar Vandaag]',
    ]);
    expect(s.byId('bkNow').querySelectorAll('h3')).toHaveLength(0);
    // With something to do as well it stands in the list.
    v.result!.todo.push({ k: 'intervene' });
    anew(s, v);
    expect(screen(s)).toContain('   Doe dit nog:');
    expect(screen(s).join()).toContain('- De app rekent nog 2 dagen opnieuw');
  });
  it('a gap within one day names that day once', () => {
    const v = view('goed');
    v.job!.found!.hole = { from: '2027-03-12 11:46', to: '2027-03-12 12:07' };
    const s = openBackup(v);
    tap(s, 'restore');
    expect(screen(s)[1]!.trim()).toBe(
      'Van 12 maart 11:46 tot 12:07 is niets bewaard. Daar blijft een gat.'
    );
  });
  it('less than a minute to wait is still a minute', () => {
    const v = view('goed_wachten');
    v.job!.found!.waitMs = 0;
    const s = openBackup(v);
    tap(s, 'restore');
    expect(screen(s)[0]).toContain('Over 1 minuut kan hij terug.');
  });
  it('the app said nothing of how it was counted, or of a trial', () => {
    const v = view('terug_alles_gedaan');
    delete v.result!.facts;
    delete v.result!.trial;
    expect(lines(v)).toBe('   [Goed] [Naar Vandaag]');
  });
  it('why the app could not be set to Schaduw stands at the question', () => {
    const v = view('goed_app_stuurt');
    const s = openBackup(v);
    tap(s, 'restore');
    Object.assign(s.homey, {
      set: (_k: string, _v: unknown, done: (e: string) => void) =>
        done('geen verbinding'),
    });
    tap(s, 'shadow');
    expect(screen(s).at(-2)).toContain('geen verbinding');
    // And the next thing he does takes it away.
    tap(s, 'cancel');
    tap(s, 'restore');
    expect(screen(s).join()).not.toContain('geen verbinding');
    // The same in the part where the other data stands.
    const x = openBackup(view('vorige_app_stuurt'));
    tap(x, 'undo');
    Object.assign(x.homey, {
      set: (_k: string, _v: unknown, done: (e: string) => void) =>
        done('geen verbinding'),
    });
    tap(x, 'shadow');
    expect(screen(x).join()).toContain('geen verbinding');
  });
  it('Zet op Schaduw is the mode of the app, saved as anywhere', () => {
    const s = openBackup(view('goed_app_stuurt'));
    tap(s, 'restore');
    tap(s, 'shadow');
    expect(s.settings.emsMode).toBe('shadow');
  });
});

describe('the buttons that go to another sheet', () => {
  it.each([
    ['devices', 'plugs', 'Naar Apparaten en lampen', 'applDevices'],
    ['record', 'record', 'Naar Opnemen', undefined],
    ['fuse', 'fuse', 'Naar Meterkast', 'grpInterveneRow'],
  ])('%s: %s', (_, sheet, words, part) => {
    const s = openBackup(view('terug_proef'));
    const b = s
      .byId('bkNow')
      .querySelectorAll('button')
      .find(x => x.textContent === words)!;
    expect(b.attrs['data-go']).toBe(sheet);
    const jumps: unknown[] = [];
    s.page.ovJump = (id: unknown) => jumps.push(id);
    b.fire('click');
    expect(s.page.activeTab).toBe(sheet);
    // To the part of it that this is about.
    expect(jumps).toEqual([part]);
    expect(s.posted).toEqual([]);
    // And back to the list: there is more on it.
    const back = s.byId('shBack');
    expect(back.hidden).toBe(false);
    expect(flat(back.textContent)).toBe(flat(text('shell.back_backup')));
    back.fire('click');
    expect(s.page.activeTab).toBe('backup');
    // From here it goes to Instellen, as from every sheet.
    expect(flat(back.textContent)).toBe(flat(text('shell.back')));
  });
  it('to Sturing once Live can go on; to Vandaag when all is done', () => {
    const s = openBackup(view('terug_zeker'));
    tap(s, 'steer');
    expect(s.page.activeTab).toBe('schedule');
    const x = openBackup(view('terug_alles_gedaan'));
    tap(x, 'today');
    expect(x.page.activeTab).toBe('overview');
  });
});

describe('what only the stylesheet does', () => {
  const html = readFileSync(
    path.join(__dirname, '../../settings/index.html'),
    'utf8'
  );
  const css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
    .map(m => m[1])
    .join('');
  const rule = (selector: string): string => {
    const all = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    const own = all.filter(([, names]) =>
      names!
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split(',')
        .some(n => n.trim() === selector)
    );
    return own.map(([, , body]) => body).join('');
  };
  it('"Naar Vandaag" is as high as “Goed” next to it', () => {
    // A button to another sheet has a margin and smaller letters of its own.
    expect(rule('button.ux1-go')).toMatch(/margin: 0\.35em/);
    expect(rule('.bk-btns > .ux1-go')).toMatch(
      /margin: 0;\s+font-size: inherit/
    );
  });
  it('the box it jumps to does not end up under the bar with the tabs', () => {
    expect(rule('#grpInterveneRow')).toMatch(/scroll-margin-top: 48px/);
    expect(html).toMatch(
      /<label[^>]* id="grpInterveneRow"\s*><input[^>]* id="grpIntervene"/
    );
  });
});

describe('everything the page can ask, it asks', () => {
  // make and take: what is pressed there is in backup.test.ts.
  const HOW: Record<string, [string, string[], SheetOptions?]> = {
    make: ['rust_nog_niets', ['make'], { role: 'tab' }],
    look: ['goed_accu_mist', ['restore', 'look']],
    link: ['goed_vraag_stekker', ['restore', 'yes']],
    ask: ['goed_stekker_gezegd', ['restore', 'wrong']],
    merge: ['goed', ['restore', 'go']],
    undo: ['terug_lijst_leeg', ['undo', 'undo_go']],
    stop: ['maken_kopie', ['stop']],
    forget: ['terug_lijst_leeg', ['forget', 'forget_go']],
    self: ['terug_accu_stil', ['self']],
    limits: ['terug_proef', ['limits']],
    done: ['terug_zeker', ['skip']],
    seen: ['schijf_vol', ['ok']],
  };
  it.each(Object.keys(VRAGEN).filter(k => k !== 'take'))('%s', k => {
    const [name, keys, o] = HOW[k]!;
    const s = openBackup(view(name), o);
    for (const x of keys) tap(s, x);
    const want: BackupAsk = VRAGEN[k as BackupAsk['do']];
    expect(s.posted).toEqual([k === 'done' ? { ...want, k: 'live' } : want]);
    expect(s.asked.filter(a => a.startsWith('POST'))).toEqual(['POST /backup']);
  });
});

it('a file goes to Homey from the page', async () => {
  const s = openBackup(view('rust_nog_niets'));
  const bytes = Buffer.from(
    `HBM-BACK-UP 1\n{"app":"nl.syscheck.ems","v":"0.7.2","schema":1,"bytes":3}\nabc`
  );
  const sent: BackupAsk[] = [];
  const put: unknown[] = [];
  s.api['POST /backup'] = body => {
    sent.push(body as BackupAsk);
    const v = view('binnenhalen');
    Object.assign(v.job!, { id: 'j1', got: 0, size: bytes.length });
    return v;
  };
  s.api['POST /backup/part'] = body => {
    put.push(body);
    return { id: 'j1', got: bytes.length };
  };
  tap(s, 'choose');
  const body = s.page.document.body as FakeEl;
  const [input] = body.querySelectorAll('input[type="file"]').slice(-1);
  Object.assign(input!, { files: [new File([bytes], 'x.hbm')] });
  input!.fire('change');
  await vi.waitFor(() => expect(put).toHaveLength(1));
  const b64 = bytes.toString('base64');
  expect(sent).toEqual([{ do: 'take', head: b64, size: bytes.length }]);
  expect(put).toEqual([{ id: 'j1', at: 0, b64 }]);
});

describe('the sheet and the page around it', () => {
  it('is asked when it opens, every minute, and at once on the way back', () => {
    const s = openBackup(view('rust_met_laatste'));
    const looks = (): number => s.asked.filter(a => a === 'GET /backup').length;
    expect(looks()).toBe(1);
    s.intervals();
    expect(looks()).toBe(2);
    s.page.showTab(s.homey, 'help');
    s.intervals();
    expect(looks()).toBe(2);
    s.view = view('goed');
    s.page.showTab(s.homey, 'backup');
    expect(looks()).toBe(3);
    expect(screen(s).join()).toContain('Deze back-up is goed');
    // Something goes on, and he looks somewhere else: not asked for that.
    s.view = view('maken_inpakken');
    s.intervals();
    expect(looks()).toBe(4);
    s.page.showTab(s.homey, 'help');
    s.timeouts();
    expect(looks()).toBe(4);
  });
  it('the app gives no answer: one word about it, and it stays in sight', () => {
    const s = openBackup(view('rust_nog_niets'), {
      first: x => {
        delete x.api['GET /ems/steer'];
      },
    });
    delete s.api['GET /backup'];
    s.page.showTab(s.homey, 'help');
    s.page.showTab(s.homey, 'backup');
    s.timeouts();
    expect(screen(s).join()).toContain(bk('no_answer'));
    // What was read before stays, and the page does not say it once more.
    expect(parts(s)).toHaveLength(2);
    expect(s.byId('shWaitGone').children).toEqual([]);
  });
  it('opened while the app is away: not an empty sheet', () => {
    const s = openSettings({ nested: true }) as Sheet;
    s.lang = 'nl';
    s.page.showTab(s.homey, 'backup');
    expect(screen(s).map(l => l.trim())).toEqual([bk('no_answer')]);
    expect(s.page.sheetHeld).toBeNull();
  });
  it('is the last line of Instellen, with its name and what it is', () => {
    const s = openBackup(view('rust_nog_niets'));
    const all = s.byId('setList').querySelectorAll('.sh-line');
    expect(all.at(-1)!.id).toBe('tabbtn-backup');
    const words = all.at(-1)!.querySelector('.sh-line-t')!.children;
    expect(words.map(x => (x as FakeEl).textContent)).toEqual([
      'Back-up',
      'Alles bewaren en terugzetten',
    ]);
    expect(text('tab_backup')).toBe('Instellen, Back-up');
  });
});

describe('the list of Instellen', () => {
  /** The list, and what the app answers there. */
  function list(v: BackupView | null): SettingsPage & {
    line: () => [string, string];
    view: BackupView | null;
  } {
    const s = openSettings() as ReturnType<typeof list>;
    s.view = v;
    s.api['GET /backup'] = () => s.view;
    if (!v) delete s.api['GET /backup'];
    s.page.showTab(s.homey, 'setup');
    s.line = () => {
      const x = s.byId('tabbtn-backup').querySelector('.sh-line-v')!;
      return [flat(x.textContent), x.className.replace('sh-line-v sh-', '')];
    };
    return s;
  }
  it.each([
    // What asks something of him, the same as the line on Vandaag.
    ['klaar_voor_herstart', 'do'],
    ['vorige_klaar_voor_herstart', 'do'],
    ['terug_proef', 'do'],
    ['terug_geen_plan', 'do'],
    ['terug_zeker', 'do'],
    ['vanzelf_terug', 'do'],
    ['niet_op_tijd', 'do'],
    ['schijf_vol', 'do'],
    ['rust_met_laatste', 'ok'],
    ['goed', 'ok'],
    ['gemaakt', 'ok'],
    ['terug_alles_gedaan', 'ok'],
    ['rust_nog_niets', 'calm'],
    ['maken_kopie', 'calm'],
    ['nakijken', 'calm'],
    ['oude_homey', 'calm'],
  ])('%s: %s', (name, tone) => {
    expect(list(view(name)).line()[1]).toBe(tone);
  });
  it('on trial with nothing left to do: calm', () => {
    const v = view('terug_proef');
    v.result!.todo = [{ k: 'counting', days: 2 }];
    expect(list(v).line()).toEqual([bk('row_trial'), 'calm']);
  });
  it('goes along while something goes on, and only then', () => {
    const s = list(view('maken_inpakken'));
    expect(s.line()[0]).toBe('Bezig: 45 %');
    const looks = (): number => s.asked.filter(a => a === 'GET /backup').length;
    s.view = view('maken_langzamer');
    s.timeouts();
    expect(s.line()[0]).toBe('Bezig: 52 %');
    s.view = view('gemaakt');
    s.timeouts();
    expect(s.line()[0]).toBe('Klaar om te bewaren');
    // He looked at another sheet and came back: not twice as often.
    s.view = view('maken_inpakken');
    s.page.showTab(s.homey, 'setup');
    s.page.showTab(s.homey, 'view');
    s.page.showTab(s.homey, 'setup');
    const often = looks();
    s.timeouts();
    expect(looks()).toBe(often + 1);
    // It stopped by itself: that changes no more either.
    for (const over of ['fout_half', 'rust_met_laatste']) {
      s.view = view(over);
      s.timeouts();
      const n = looks();
      s.timeouts();
      s.timeouts();
      expect(looks()).toBe(n);
      s.view = view('maken_inpakken');
      s.page.bkRow(s.homey);
    }
    // Nor when he went away, or while the wide window has it.
    const x = list(view('maken_inpakken'));
    x.page.showTab(x.homey, 'help');
    x.asked = [];
    x.timeouts();
    expect(x.asked).not.toContain('GET /backup');
    const y = list(view('maken_inpakken'));
    y.page.wideLent = true;
    y.asked = [];
    y.timeouts();
    expect(y.asked).not.toContain('GET /backup');
  });
  it('not read: it says so, and is asked again', () => {
    const s = list(null);
    expect(s.line()).toEqual([text('shell.st_unread'), 'gone']);
    // This one by itself is a reason to ask again.
    s.page.unread = {};
    s.page.bkRow(s.homey);
    expect(s.page.unread).toEqual({ setup: true });
    s.view = view('rust_met_laatste');
    s.api['GET /backup'] = () => s.view;
    s.intervals();
    expect(s.line()).toEqual(['12 maart', 'ok']);
    s.page.unread = {};
    s.page.bkRow(s.homey);
    expect(s.page.unread).toEqual({});
    // An app that says something else is not read either.
    const x = list({} as BackupView);
    expect(x.line()[1]).toBe('gone');
  });
});

describe('Vandaag', () => {
  const NOW = new Date(2026, 11, 15, 19, 5).getTime();
  function today(r: object): SettingsPage {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, r);
    s.page.renderOverview(s.homey, r);
    return s;
  }
  const card = (s: SettingsPage): FakeEl | null =>
    (s.page.document.body as FakeEl).querySelector('#ovStartCard');
  const LINES = section('Op Vandaag').map(l => /^(\w+)\s+(.*)$/.exec(l)!);

  it.each(LINES.map(m => [m[1]!, m[2]!] as const))('%s', (name, words) => {
    const s = today({ status: {}, backup: VANDAAG[name] });
    const [line, ...more] = card(s)!.querySelectorAll('.ux1-att');
    expect(more).toEqual([]);
    // What is left for him to do counts as a question of the app (0.7.2).
    expect(line!.classList.contains('ux1-ask')).toBe(
      /te_doen$|^alleen_live/.test(name)
    );
    expect(flat(line!.querySelector('span')!.textContent)).toBe(words);
    expect(line!.buttons()).toEqual(['Naar Back-up']);
    // Red is only what went wrong with it.
    expect(line!.classList.contains('ux1-att-bad')).toBe(
      ['geen_plan', 'vanzelf_terug'].includes(name)
    );
    line!.press('Naar Back-up');
    expect(s.page.activeTab).toBe('backup');
  });
  it('has them all', () => {
    expect(LINES.map(m => m[1])).toEqual(Object.keys(VANDAAG));
  });
  it('before the others: it says why there is no plan', () => {
    const s = today({
      status: { lastError: 'x', errorCode: 'no_grid' },
      faults: [{ code: 'rec_off' }],
      backup: VANDAAG.geen_plan,
    });
    const all = card(s)!.querySelectorAll('.ux1-att');
    expect(all.length).toBeGreaterThan(1);
    expect(flat(all[0]!.textContent)).toContain(bk('day_late'));
  });
  it('nothing going on, an app of before, or nothing read yet: no line', () => {
    for (const backup of [null, undefined])
      expect(card(today({ status: {}, backup }))).toBeNull();
    const s = openSettings();
    expect(s.page.attentionLines(s.homey, null)).toEqual([]);
  });
});

describe('the ways to the sheet', () => {
  const HINT = section('Wegwijzers');
  const start = { sources: {}, shadow: {}, steps: [] as object[] };
  const steps = [
    { id: 'battery', done: true },
    { id: 'firstplan', done: false },
  ];
  const day = { date: '2026-12-14', none: { cost: 1 }, measured: null };
  const begin = (report: object | null, more: object = {}): FakeEl => {
    const s = openSettings();
    const r = { status: {}, start: { ...start, steps }, report, ...more };
    return s.page.startCard(s.homey, r) as FakeEl;
  };
  it('Begin hier: for who had the app before, as long as no day is whole', () => {
    const line = begin(null).querySelector('.bk-hint')!;
    expect(
      `Begin hier (zolang er geen hele dag gemeten is): ${flat(
        line.querySelector('span')!.textContent
      )} [${line.buttons().join()}]`
    ).toBe(HINT[0]);
    // After the steps: the first button is that of his first step.
    const kids = begin(null).children as FakeEl[];
    const at = (c: string): number =>
      kids.map(x => x.classList.contains(c)).lastIndexOf(true);
    expect(at('bk-hint')).toBeGreaterThan(at('ux1-step'));
    expect(begin({ evaluation: [] }).querySelector('.bk-hint')).not.toBeNull();
    expect(begin({ evaluation: [day] }).querySelector('.bk-hint')).toBeNull();
  });
  it('a back-up waits for him already: that first, and once', () => {
    const card = begin(null, {
      backup: VANDAAG.start_opnieuw,
      faults: [{ code: 'rec_off' }],
    });
    const kids = card.children as FakeEl[];
    expect(kids[1]!.className).toBe('ux1-att');
    expect(flat(kids[1]!.textContent)).toContain(
      bk('day_restart', { t: '15:02' })
    );
    expect(card.querySelector('.bk-hint')).toBeNull();
    // What else needs a look stays under the steps.
    const last = kids.at(-1)!;
    expect(last.classList.contains('ux1-att')).toBe(true);
    expect(last.textContent).not.toContain('back-up');
    expect(card.buttons().filter(b => b === 'Naar Back-up')).toHaveLength(1);
  });
  it('Hulp, Systeem, Export: an export is not a back-up', () => {
    const s = openSettings();
    const line = s.byId('exportHint').querySelector('.bk-hint')!;
    expect(
      `Hulp, Systeem, Export: ${flat(line.querySelector('span')!.textContent)}`
    ).toBe(HINT[1]!.replace(/ \[.*$/, ''));
    line.press('Naar Back-up');
    expect(s.page.activeTab).toBe('backup');
  });
});

it('the moment of the examples is the one this file counts from', () => {
  expect(view('terug_proef').result!.atMs).toBe(T);
  expect(cardLines.length).toBe(2);
});
