import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import { pageScript } from '../widgets/page-runner';
import {
  choose,
  FakeEl,
  nl,
  openSettings,
  typeIn,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, second round: Eenvoudig was the same as Uitgebreid on eleven of the
 * eighteen sheets. Now it folds what comes after the most important to one
 * line with how it stands ("Pieken afvlakken · uit"), by one helper for the
 * whole page (settings/sheet.js). Nothing gets lost (owner, 24-12-2026).
 * Last round: Uitgebreid has the same lines, open (it had lost how each part
 * stands), with one button per sheet that folds them all up.
 */

type Part = {
  key: string;
  at: FakeEl;
  until?: FakeEl | null;
  name?: string;
  sum?: string;
  open?: boolean;
  card?: boolean;
};
type Make = (...a: unknown[]) => FakeEl;
type Kept = { open: Record<string, boolean>; asks: Record<string, boolean> };
interface Sheet {
  fold: (p: Part[], kept: Kept, el: unknown, doc?: unknown) => void;
  unfold: (node: FakeEl, but?: string[] | null, doc?: unknown) => void;
  at: (node: FakeEl, key: string) => FakeEl | null;
}
const page = (saved: Record<string, unknown> = {}): SettingsPage => {
  const s = openSettings({ nested: true });
  Object.assign(s.settings, saved);
  s.page.loadLevel(s.homey);
  // The tick of Sturing was read as the page opened, before they were there.
  s.page.steerStored(s.homey);
  return s;
};
const sheetOf = (s: SettingsPage): Sheet => s.page.HbmSheet as Sheet;
const none = (): Kept => ({ open: {}, asks: {} });
/** What stands in it, tag for tag, to see that nothing moved. */
const outline = (x: FakeEl): string =>
  `<${x.tag}${x.id && `#${x.id}`}${x.className && `.${x.className}`}>` +
  x.children.map(c => (typeof c === 'string' ? c : outline(c))).join('') +
  '</>';
const flat = (x: string): string => x.replace(/\u00a0/g, ' ');
/** Every piece of text in it. */
const texts = (x: FakeEl): string[] =>
  x.children.flatMap(c => (typeof c === 'string' ? [c] : texts(c)));
/** The lines that fold on the sheet that is open: [name, how, open]. */
const lines = (s: SettingsPage): Array<[string, string, boolean]> =>
  (s.page.document as { body: FakeEl }).body
    .querySelectorAll('.sh-part')
    .filter(x => {
      for (let y: FakeEl | null = x; y; y = y.parent)
        if (y.hidden) return false;
      return true;
    })
    .map(x => {
      const line = x.children[0] as FakeEl;
      const [name, how] = line.children as FakeEl[];
      return [flat(name!.textContent.trim()), flat(how!.textContent), !!x.open];
    });
const go = (s: SettingsPage, sheet: string): void => {
  s.page.showTab(s.homey, sheet);
  s.page.sheetRun();
};
const level = (s: SettingsPage, name: 'simple' | 'full'): void =>
  s.page.levelChoose(s.homey, name);
/** What the user does: a tap on the line. */
const tap = (s: SettingsPage, name: string, open: boolean): void => {
  const box = (s.page.document as { body: FakeEl }).body
    .querySelectorAll('.sh-part')
    .find(x => (x.children[0] as FakeEl).textContent.startsWith(name))!;
  box.open = open;
  box.fire('toggle');
};

// 0.7.2: "Begin hier" sends a new user to this sheet for the formula, and it
// stood behind a closed line at the very end.
describe('Stroomcontract: the formula for Homey Energie', () => {
  const part = (hasFormula: boolean | undefined) => {
    const s = page({ pageLevel: 'simple' });
    s.api['GET /ems/shadow'] = () => ({
      mode: 'shadow',
      status: {
        lastRunAt: Date.now() - 60_000,
        ...(hasFormula === undefined ? {} : { hasFormula }),
        steer: { mode: 'shadow' },
        prices: null,
      },
      report: null,
      start: null,
    });
    s.page.load(s.homey);
    go(s, 'contract');
    return lines(s).find(x => x[0] === nl('settings.pricehelp.homey_title'));
  };

  it('is open for who has none, and folded else', () => {
    expect(part(false)?.[2]).toBe(true);
    expect(part(true)?.[2]).toBe(false);
    // Not read yet is no question.
    expect(part(undefined)?.[2]).toBe(false);
  });
});

describe('the helper: fold and unfold', () => {
  const made = (): { s: SettingsPage; box: FakeEl; el: Make } => {
    const s = page();
    const el = s.page.el as Make;
    const box = el('div');
    for (const [tag, text, cls] of [
      ['p', 'eerst'],
      ['h4', 'Een'],
      ['p', 'a'],
      ['p', 'b'],
      ['h4', 'Twee'],
      ['p', 'c'],
      ['h5', 'kleiner'],
      ['p', 'd'],
      ['h3', 'Groter'],
      ['p', 'e'],
      ['div', 'Kop', 'head'],
      ['p', 'f'],
    ] as const)
      box.appendChild(el(tag, text, cls));
    return { s, box, el };
  };

  it('a part runs to the next one, or to a title as large as its own', () => {
    const { s, box, el } = made();
    const before = outline(box);
    const [a, b] = box.querySelectorAll('h4') as [FakeEl, FakeEl];
    const h = box.querySelector('.head')!;
    a.id = 'een';
    sheetOf(s).fold(
      [
        { key: 'a', at: a, sum: 'zo staat het' },
        { key: 'b', at: b },
        { key: 'h', at: h, sum: 'x' },
      ],
      none(),
      el
    );
    const parts = box.querySelectorAll('.sh-part');
    expect(parts.map(x => x.textContent)).toEqual([
      'Eenzo staat hetab',
      'Tweeckleinerd', // the smaller title is of this part, the larger not
      'Kopxf',
    ]);
    expect(parts.every(x => !x.open)).toBe(true);
    // The title itself went into the line, with its id: a jump finds it.
    expect((parts[0]!.children[0] as FakeEl).children[0]).toBe(a);
    // What is the most important stays where it was.
    expect((box.children[0] as FakeEl).textContent).toBe('eerst');
    sheetOf(s).unfold(box);
    a.id = '';
    expect(outline(box)).toBe(before);
  });

  it('a card with its title in it is a part by itself', () => {
    const { s, el } = made();
    const box = el('div');
    const card = el('div', null, 'device');
    card.appendChild(el('div', 'Netmeting', 'head'));
    card.appendChild(el('p', 'uitleg'));
    box.appendChild(card);
    box.appendChild(el('p', 'erna'));
    const before = outline(box);
    sheetOf(s).fold(
      [{ key: 'r', at: card, card: true, sum: 'P1' }],
      none(),
      el
    );
    const part = box.querySelector('.sh-part')!;
    expect(part.textContent).toBe('NetmetingP1uitleg');
    expect((box.children[1] as FakeEl).textContent).toBe('erna');
    expect(sheetOf(s).at(box, 'r')).toBe(card);
    sheetOf(s).unfold(box);
    expect(outline(box)).toBe(before);
  });

  it('what a part is without a title gets the name it is given', () => {
    const { s, box, el } = made();
    const p = box.children[0] as FakeEl;
    const stop = box.children[1] as FakeEl;
    sheetOf(s).fold(
      [{ key: 'p', at: p, until: stop, name: 'Naam', sum: 'uit' }],
      none(),
      el
    );
    const part = box.querySelector('.sh-part')!;
    expect(part.textContent).toBe('Naamuiteerst');
    expect(sheetOf(s).at(box, 'p')).toBe(p);
  });

  it('says it anew without moving anything, and opens once when asked', () => {
    const { s, box, el } = made();
    const at = box.querySelector('h4')!;
    const kept = none();
    const say = (sum: string, open = false): void =>
      sheetOf(s).fold([{ key: 'a', at, sum, open }], kept, el);
    say('uit');
    const part = box.querySelector('.sh-part')!;
    const body = part.children[1];
    say('uit');
    expect(box.querySelectorAll('.sh-part')).toHaveLength(1);
    expect(part.children[1]).toBe(body);
    say('aan', true);
    expect(part.querySelector('.sh-sum')!.textContent).toBe('aan');
    expect(part.open).toBe(true);
    // The user closes it: it is not opened under his hands again.
    part.open = false;
    part.fire('toggle');
    say('aan', true);
    expect(part.open).toBe(false);
    // Leaving the sheet does open it again (foldTab reads this).
    expect(part.getAttribute('data-open-default')).toBe('1');
    say('uit');
    expect(part.getAttribute('data-open-default')).toBeNull();
  });

  it('a question, a fault or a wrong number inside opens it by itself', () => {
    for (const cls of ['ask-box', 'es-error', 'bad-in']) {
      const { s, box, el } = made();
      const at = box.querySelector('h4')!;
      (box.children[2] as FakeEl).appendChild(el('span', '!', cls));
      sheetOf(s).fold([{ key: 'a', at }], none(), el);
      expect(box.querySelector('.sh-part')!.open, cls).toBe(true);
    }
  });

  it('leaves alone what is being typed in', () => {
    const { s, box, el } = made();
    const field = el('input');
    (box.children[2] as FakeEl).appendChild(field);
    const doc = { activeElement: field };
    const at = box.querySelector('h4')!;
    sheetOf(s).fold([{ key: 'a', at }], none(), el, doc);
    expect(box.querySelectorAll('.sh-part')).toHaveLength(0);
    sheetOf(s).fold([{ key: 'a', at }], none(), el, { activeElement: null });
    expect(box.querySelectorAll('.sh-part')).toHaveLength(1);
    sheetOf(s).unfold(box, null, doc);
    expect(box.querySelectorAll('.sh-part')).toHaveLength(1);
  });
});

const OFF = {
  emsSelfMode: 'self',
  emsNoOther: true,
  emsSunHold: false,
  emsEmptyCharge: true,
  emsShave: false,
  emsShaveW: 3000,
};

/** What the app says of the steering, as the card reads it. */
const steers =
  (noOther = true) =>
  () => ({
    mode: 'shadow',
    status: { steer: { selfMode: 'self', noOtherEms: noOther } },
  });

describe('the keyboard', () => {
  it('stays on a button of a part that was drawn anew: what moves loses it', () => {
    const s = page();
    const el = s.page.el as Make;
    const doc: { activeElement: FakeEl | null } = { activeElement: null };
    // As in a browser: what is taken out of its place is no longer the one of
    // the keyboard, also when it comes back at once.
    const { insertBefore } = FakeEl.prototype;
    const moves = vi
      .spyOn(FakeEl.prototype, 'insertBefore')
      .mockImplementation(function (this: FakeEl, x, before) {
        if (doc.activeElement && x.contains(doc.activeElement))
          doc.activeElement = null;
        return insertBefore.call(this, x, before);
      });
    try {
      const sheet = el('section');
      (s.page.document as { body: FakeEl }).body.appendChild(sheet);
      let pick = el('button');
      const draw = (): void => {
        sheet.textContent = '';
        const title = el('h4', 'Waar komt dat verschil vandaan?');
        pick = el('button', '7 dagen');
        pick.focus = () => void (doc.activeElement = pick);
        for (const x of [title, pick, el('p', 'zo')]) sheet.appendChild(x);
        // The page puts the keyboard on the new one of the same choice.
        pick.focus();
      };
      draw();
      let how = 'line'; // Eenvoudig
      const keep = s.page.HbmSheet.create({
        doc,
        el,
        sections: () => [sheet],
        parts: () => [
          {
            key: 'why',
            at:
              (sheetOf(s).at(sheet, 'why') as FakeEl | null) ??
              sheet.querySelector('h4'),
            open: true,
          },
        ],
        nth: (x: string) => x,
        how: () => how,
      });
      keep.run();
      expect(sheet.querySelectorAll('.sh-part')).toHaveLength(1);
      expect(doc.activeElement).toBe(pick);
      draw(); // the choice was made: the card is drawn anew
      keep.run();
      expect(sheet.querySelectorAll('.sh-part')).toHaveLength(1);
      expect(doc.activeElement).toBe(pick);
      // And back to Uitgebreid, as it is and after it was drawn there.
      how = 'open';
      keep.run();
      expect(doc.activeElement).toBe(pick);
      draw();
      keep.run();
      expect(sheet.querySelectorAll('.sh-part')).toHaveLength(1);
      expect(doc.activeElement).toBe(pick);
    } finally {
      moves.mockRestore();
    }
  });
});

/**
 * 0.7.0 (round 2, checked): a tap saves at once and its card can be drawn
 * anew. The keyboard was then on nothing: a second press did nothing, and who
 * hears the page lost the place. In 0.6.11, with Opslaan, it stayed. The same
 * for the three small jumps on Vandaag, within ten seconds.
 */
describe('the keyboard, in a card that is drawn anew', () => {
  const world = (draw: (el: Make) => FakeEl[]) => {
    const s = page();
    const el = s.page.el as Make;
    const { body } = s.page.document as { body: FakeEl };
    const doc: { body: FakeEl; activeElement: FakeEl } = {
      body,
      activeElement: body,
    };
    const sheet = el('section');
    body.appendChild(sheet);
    const keep = s.page.HbmSheet.create({
      doc,
      el,
      sections: () => [sheet],
      parts: () => [],
      nth: (x: string) => x,
      how: () => 'open',
    });
    const focus = (x: FakeEl): void => {
      doc.activeElement = x;
      keep.hold(x);
    };
    const again = (make = draw): void => {
      if (sheet.contains(doc.activeElement)) doc.activeElement = body;
      sheet.textContent = '';
      for (const x of make(el)) {
        for (const y of [x, ...x.all()]) y.focus = () => focus(y);
        sheet.appendChild(x);
      }
      keep.run();
    };
    again();
    const all = (q: string): FakeEl[] => sheet.querySelectorAll(q);
    return { doc, body, focus, again, all, keep };
  };
  const tick = (el: Make, name: string): FakeEl => {
    const x = el('input');
    x.type = 'checkbox';
    x.setAttribute('aria-label', name);
    return x;
  };
  const button = (el: Make, text: string, name?: string): FakeEl => {
    const x = el('button', text);
    if (name) x.setAttribute('aria-label', name);
    return x;
  };

  it('goes on at the same tick, list or button', () => {
    const w = world(el => {
      const list = el('select');
      list.setAttribute('aria-label', 'Netmeting, Meter 1');
      return [
        tick(el, 'Plan, Tijdlijn'),
        tick(el, 'Plan, Flowkaart'),
        list,
        button(el, 'Week'),
        button(el, 'Maand'),
      ];
    });
    for (const [q, i] of [
      ['input', 1],
      ['select', 0],
      ['button', 1],
    ] as const) {
      const was = w.all(q)[i]!;
      w.focus(was);
      w.again();
      expect(w.doc.activeElement).toBe(w.all(q)[i]);
      expect(w.doc.activeElement).not.toBe(was);
      // And once more, for the next answer.
      w.again();
      expect(w.doc.activeElement).toBe(w.all(q)[i]);
    }
  });

  it('two of the same are told apart by their place, when all are there', () => {
    const draw =
      (n: number) =>
      (el: Make): FakeEl[] =>
        Array.from({ length: n }, () => button(el, 'Verbergen'));
    const w = world(draw(3));
    w.focus(w.all('button')[1]!);
    w.again();
    expect(w.doc.activeElement).toBe(w.all('button')[1]);
    // One is gone: the second is another device now. A second press must not
    // hide that one.
    w.again(draw(2));
    expect(w.doc.activeElement).toBe(w.body);
  });

  it('a card that is empty for a moment first', () => {
    const w = world(el => [tick(el, 'a'), tick(el, 'b')]);
    w.focus(w.all('input')[1]!);
    w.again(() => []);
    expect(w.doc.activeElement).toBe(w.body);
    w.again();
    expect(w.doc.activeElement).toBe(w.all('input')[1]);
  });

  it('what it measures now or says of itself may change', () => {
    const line =
      (text: string) =>
      (el: Make): FakeEl[] => {
        const label = el('label');
        label.appendChild(tick(el, ''));
        label.appendChild(el('span', text));
        return [label];
      };
    const w = world(line('Dishwasher · nu 0 W · zit achter Desk'));
    w.focus(w.all('input')[0]!);
    w.again(line('Dishwasher · nu 1240 W'));
    expect(w.doc.activeElement).toBe(w.all('input')[0]);
    w.again(line('Boiler · nu 1240 W'));
    expect(w.doc.activeElement).toBe(w.body);
  });

  it('a card that is locked while it saves gives it back', () => {
    const w = world(el => [tick(el, 'a'), tick(el, 'b')]);
    for (const redraw of [false, true]) {
      const x = w.all('input')[1]!;
      w.focus(x);
      const card = x.parent as unknown as { inert: boolean };
      card.inert = true;
      w.doc.activeElement = w.body;
      w.keep.left();
      card.inert = false;
      if (redraw) w.again();
      else w.keep.run();
      expect(w.doc.activeElement).toBe(w.all('input')[1]);
    }
  });

  it('a title that a jump went to can be read on from there', () => {
    const w = world(el => [el('h3', 'Vandaag tot nu'), el('p', 'x')]);
    const title = w.all('h3')[0]!;
    title.setAttribute('tabindex', '-1');
    w.focus(title);
    w.again();
    expect(w.doc.activeElement).toBe(w.all('h3')[0]);
    expect(w.all('h3')[0]!.getAttribute('tabindex')).toBe('-1');
  });

  it('not for a field that is typed in, and not when the user went elsewhere', () => {
    const w = world(el => {
      const field = el('input');
      field.type = 'text';
      field.id = 'w';
      return [field, tick(el, 'a'), button(el, 'Week')];
    });
    // On a phone that would bring up the keyboard of the screen.
    w.focus(w.all('input')[0]!);
    w.again();
    expect(w.doc.activeElement).toBe(w.body);
    // A tap beside it: the button has it no longer.
    w.focus(w.all('button')[0]!);
    w.doc.activeElement = w.body;
    w.keep.left();
    w.again();
    expect(w.doc.activeElement).toBe(w.body);
    // The page put it somewhere itself.
    w.focus(w.all('button')[0]!);
    const other = w.all('input')[1]!;
    w.again();
    w.focus(w.all('input')[1]!);
    w.keep.run();
    expect(w.doc.activeElement).not.toBe(other);
    expect(w.doc.activeElement).toBe(w.all('input')[1]);
  });

  it('the page tells it where the keyboard is', () => {
    const script = pageScript(
      readFileSync(path.join(__dirname, '../../settings/index.html'), 'utf8')
    );
    expect(script).toMatch(/addEventListener\('focusin',/);
    expect(script).toMatch(/sheetKeep\.hold\(/);
    expect(script).toMatch(/sheetKeep\.left\(/);
  });
});

describe('Sturing in Eenvoudig', () => {
  const names = [
    nl('settings.words.self_name'),
    nl('settings.steer.no_other'),
    nl('settings.sunhold.label'),
    nl('settings.lowcharge.label'),
    nl('settings.shave.label'),
    nl('settings.plan_settings.reservePct'),
    nl('settings.schedule.title'),
  ];

  const of = (s: SettingsPage, i: number) =>
    lines(s).find(x => x[0] === names[i]);

  it('one line per choice with how it stands; the mode and the strategy stay', () => {
    const s = page({ pageLevel: 'simple', ...OFF });
    s.api['GET /ems/shadow'] = steers();
    go(s, 'schedule');
    const now = lines(s);
    // The last round: the reserve and the week first, the technical ones last.
    // 0.7.2: "Niet thuis" is one line as well.
    expect(now.map(x => x[0])).toEqual([
      ...names.slice(5),
      nl('settings.away.title'),
      ...names.slice(0, 5),
    ]);
    // The first of those is a question: "Stuurt nog iets anders deze accu? · nee".
    expect(now.slice(4, 8).map(x => x[1])).toEqual([
      'nee',
      'uit',
      'aan',
      'uit',
    ]);
    expect(now.every(x => !x[2])).toBe(true);
    for (const id of ['steerModes', 'steerStatus', 'schBase'])
      expect(s.byId(id).closest('.sh-part'), id).toBeNull();
    expect(s.byId('awaySum').closest('.sh-part')).not.toBeNull();
  });

  it('a choice of the user himself stays open, and one that Live waits for', () => {
    const s = page({ pageLevel: 'simple', ...OFF });
    Object.assign(s.settings, {
      emsShave: true,
      emsEmptyCharge: false,
      emsNoOther: false,
    });
    s.api['GET /ems/shadow'] = steers(false);
    go(s, 'schedule');
    const open = lines(s)
      .filter(x => x[2])
      .map(x => x[0]);
    expect(open).toEqual([names[1], names[3], names[4]]);
    // With the switch of another steering chosen Live does not wait for it.
    const other = page({
      pageLevel: 'simple',
      ...OFF,
      emsNoOther: false,
      roles: { current: { ems_switch: [{ deviceId: 'x' }] } },
    });
    other.api['GET /ems/shadow'] = steers(false);
    go(other, 'schedule');
    expect(of(other, 1)).toEqual([names[1], 'ja', false]);
  });

  // 0.7.2: Live goes by the switch of the other steering once that is chosen:
  // then nothing is asked here.
  it('no answer: a question, unless the switch of the other one is chosen', () => {
    const open = (current: Record<string, unknown>) => {
      const s = page({
        pageLevel: 'simple',
        emsSelfMode: 'self',
        emsSunHold: false,
        emsShave: false,
        roles: { current },
      });
      s.api['GET /ems/shadow'] = steers(false);
      go(s, 'schedule');
      return of(s, 1);
    };
    const chosen = { ems_switch: [{ deviceId: 'x' }] };
    expect(open(chosen)).toEqual([
      names[1],
      'niet nodig, schakelaar gekozen',
      false,
    ]);
    expect(open({})).toEqual([names[1], 'nog niet beantwoord', true]);
  });

  // 0.7.2: the answer of the app has only yes or no; whether it was answered is
  // in the setting itself, and that comes later. The switch then stood right
  // and its line went on saying "nog niet beantwoord" (owner, 26-12).
  it('its line follows the answer that comes in later', () => {
    const late: Array<() => void> = [];
    const s = page({
      pageLevel: 'simple',
      emsSelfMode: 'self',
      emsSunHold: false,
      emsShave: false,
      roles: { current: {} },
      emsNoOther: false,
    });
    const homey = s.homey as {
      get: (key: string, done: (err: unknown, v?: unknown) => void) => void;
    };
    const { get } = homey;
    homey.get = (key, done) =>
      key === 'emsNoOther'
        ? void late.push(() => get(key, done))
        : get(key, done);
    s.page.steerOtherSaid = false; // as the page opens
    s.api['GET /ems/shadow'] = steers(false);
    go(s, 'schedule');
    expect(of(s, 1)).toEqual([names[1], 'nog niet beantwoord', true]);
    late.forEach(answer => answer());
    expect(of(s, 1)?.slice(0, 2)).toEqual([names[1], 'ja']);
  });

  it('the app gives no answer: the lines go by what is stored', () => {
    const late: Array<() => void> = [];
    const s = page({ pageLevel: 'simple', roles: { current: {} } });
    Object.assign(s.settings, { emsSelfMode: 'device', emsNoOther: true });
    const homey = s.homey as {
      get: (key: string, done: (err: unknown, v?: unknown) => void) => void;
    };
    const { get } = homey;
    homey.get = (key, done) =>
      key === 'emsNoOther' || key === 'emsSelfMode'
        ? void late.push(() => get(key, done))
        : get(key, done);
    s.api['GET /ems/shadow'] = () => ({
      mode: 'shadow',
      status: { lastRunAt: null },
    });
    go(s, 'schedule');
    late.splice(0).forEach(answer => answer());
    expect(of(s, 0)?.[1]).toBe(nl('settings.steer.self_device'));
    expect(of(s, 1)?.[1]).toBe('nee');
  });

  // Who begins is in Schaduw: that the battery notices nothing of it then is
  // no reason to keep a reserve of nothing open.
  it('the reserve folds at 0 %, in Schaduw as well, and stays open above it', () => {
    for (const [mode, pct, open] of [
      ['shadow', 0, false],
      ['off', 0, false],
      ['live', 0, false],
      ['shadow', 20, true],
      ['live', 20, true],
    ] as const) {
      const s = page({ pageLevel: 'simple', ...OFF });
      go(s, 'schedule');
      (s.page.qk as { view: object }).view = {
        mode,
        steers: mode === 'live',
        reserve: { pct, capKwh: 5.76, base: 'ems', baseDoes: 'keeps' },
      };
      (s.page.qkReserveCard as (h: unknown) => void)(s.homey);
      expect(s.byId('rsvNote').hidden).toBe(mode === 'live');
      s.page.sheetRun();
      const line = lines(s).find(x => x[0] === names[5])!;
      expect(line, `${mode} ${pct}`).toEqual([names[5], `${pct} %`, open]);
    }
  });

  it('nothing is said of what is not read yet', () => {
    const s = page({ pageLevel: 'simple' });
    // The stored values do not come.
    const homey = s.homey as { get: (k: string, done: unknown) => void };
    const get = homey.get;
    homey.get = (k, done) => {
      if (!/^ems/.test(k)) get(k, done);
    };
    for (const id of Object.keys(OFF)) {
      delete (s.page.chgKnown as Record<string, unknown>)[id];
      if (id !== 'emsSelfMode') s.byId(id).setAttribute('data-wait', '1');
    }
    go(s, 'schedule');
    expect(
      lines(s)
        .slice(4, 8)
        .map(x => x.slice(1))
    ).toEqual([
      ['', false],
      ['', false],
      ['', false],
      ['', false],
    ]);
  });

  it('a tap in an open part shows at once in its line, and does not shut it', () => {
    const s = page({ pageLevel: 'simple', ...OFF });
    go(s, 'schedule');
    tap(s, names[4]!, true);
    choose(s.byId('emsShave'), true);
    s.page.sheetRun();
    expect(of(s, 4)).toEqual([names[4], 'aan', true]);
    choose(s.byId('emsShave'), false);
    s.page.sheetRun();
    expect(of(s, 4)).toEqual([names[4], 'uit', true]);
  });

  it('what is opened is shut again on leaving, an own choice is not', () => {
    const s = page({ pageLevel: 'simple', ...OFF, emsShave: true });
    go(s, 'schedule');
    tap(s, names[2]!, true);
    expect(lines(s).filter(x => x[2])).toHaveLength(2);
    go(s, 'help');
    go(s, 'schedule');
    expect(
      lines(s)
        .filter(x => x[2])
        .map(x => x[0])
    ).toEqual([names[4]]);
  });
});

describe('nothing gets lost, and Uitgebreid is as it was', () => {
  const SHEETS = [
    'schedule',
    'prices',
    'battery',
    'sun',
    'appliances',
    'report',
    'sources',
    'contract',
    'fuse',
    'plugs',
    'notify',
    'record',
    'help',
  ];

  // 0.7.2: what is one line in Eenvoudig only, and which lines say it shorter.
  const MORE: Record<string, string[]> = {
    schedule: [nl('settings.away.title')],
    record: [nl('settings.calm.rec_keep')],
    // The six steps stand on Vandaag as long as they count.
    help: [nl('settings.help.first_title')],
  };
  const SHORTER = [nl('settings.location.title')];

  // The contents on Hulp stand above the same chapters: closed there too.
  it('Uitgebreid has the same lines, with the same words, open but for the contents on Hulp', () => {
    const s = page({ pageLevel: 'full', ...OFF });
    const e = page({ pageLevel: 'simple', ...OFF });
    let n = 0;
    for (const x of SHEETS) {
      go(s, x);
      go(e, x);
      const now = lines(s);
      // 0.7.2: Eenvoudig has a few lines more, and says some in fewer words.
      const easy = lines(e);
      for (const [name, how] of now) {
        const there = easy.find(l => l[0] === name);
        expect(there, `${x}: ${name}`).toBeDefined();
        if (!SHORTER.includes(name)) expect(there![1], name).toBe(how);
      }
      expect(
        easy.map(l => l[0]).filter(l => !now.some(y => y[0] === l)),
        x
      ).toEqual(MORE[x] ?? []);
      expect(
        now.filter(l => !l[2]).map(l => l[0]),
        x
      ).toEqual(x === 'help' ? ['Inhoud'] : []);
      n += now.length;
    }
    expect(n).toBeGreaterThan(10);
  });

  it('to Eenvoudig and back: every sheet is what it was, tag for tag', () => {
    const s = page({ pageLevel: 'full', ...OFF });
    let folded = 0;
    for (const x of SHEETS) {
      go(s, x);
      const sec = s.byId(`tab-${x}`);
      const before = outline(sec);
      const words = texts(sec);
      const open = (): number =>
        sec.querySelectorAll('.sh-part').filter(p => p.open).length;
      const all = open();
      level(s, 'simple');
      folded += all - open();
      // Every text of before is still there; a long one may stand there in
      // pieces, with a title above each (0.7.2).
      const now = texts(sec).concat(
        sec
          .querySelectorAll('p, div')
          .filter(p => p.querySelector('.sh-in'))
          .map(p =>
            (p.children as FakeEl[])
              .filter(c => c.className !== 'sh-in')
              .map(c => c.textContent)
              .join('')
          )
      );
      expect(
        words.filter(w => !now.includes(w)),
        x
      ).toEqual([]);
      level(s, 'full');
      expect(outline(sec), x).toBe(before);
      expect(open(), x).toBe(all);
    }
    // (The contents on Hulp are folded on both.)
    expect(folded).toBeGreaterThan(9);
  });

  it('looking again changes nothing (it runs after every drawing)', () => {
    const s = page({ pageLevel: 'simple', ...OFF });
    for (const x of SHEETS) {
      go(s, x);
      const once = outline(s.byId(`tab-${x}`));
      s.page.sheetRun();
      s.page.sheetRun();
      expect(outline(s.byId(`tab-${x}`)), x).toBe(once);
    }
  });

  it('a fault in what folds stops nothing else, and is not kept quiet', () => {
    const s = page({ pageLevel: 'simple', ...OFF });
    (s.page.SHEET_PARTS as Record<string, () => void>).help = () => {
      throw new Error('a part that is gone');
    };
    s.timeouts();
    s.page.showTab(s.homey, 'help');
    expect(s.byId('tab-help').hidden).toBe(false);
    expect(s.byId('tab-schedule').hidden).toBe(true);
    expect(() => s.timeouts()).toThrow('a part that is gone');
  });

  it('no part stands in another one, and each has a name', () => {
    const s = page({ pageLevel: 'simple', ...OFF });
    for (const x of SHEETS) {
      go(s, x);
      const parts = s.byId(`tab-${x}`).querySelectorAll('.sh-part');
      for (const p of parts) {
        expect(p.querySelectorAll('.sh-part'), x).toHaveLength(0);
        expect((p.children[0] as FakeEl).textContent.trim(), x).not.toBe('');
      }
    }
  });
});

describe('the other sheets in Eenvoudig', () => {
  it('Meldingen: folded as it came with the app, open with a choice of its own', () => {
    const list = openSettings().page.NT_KINDS as string[];
    const first = list[0]!;
    const kinds = Object.fromEntries(
      list.map((k, i) => [k, { timeline: i < 5, flow: false }])
    );
    const answer = (own: boolean) => () => ({
      list: [],
      settings: {
        kinds: { ...kinds, ...(own ? { [first]: { flow: true } } : {}) },
        planHours: [7],
        reportHour: 8,
      },
      defaults: { kinds, planHours: [7], reportHour: 8 },
      advice: [],
    });
    for (const own of [false, true]) {
      const s = page({ pageLevel: 'simple' });
      s.api['GET /messages'] = answer(own);
      go(s, 'notify');
      const line = lines(s).find(x => x[0] === nl('settings.notify.title'))!;
      expect(line[1]).toMatch(/^\d+ van de \d+ soorten aan$/);
      expect(line[2]).toBe(own);
    }
  });

  it('Meters en zon: a meter per line; the proposal of the app stays in sight', () => {
    const ref = { deviceId: 'a', capability: 'measure_power' };
    const answer = (saved: boolean) => () => ({
      current: saved ? { grid: [ref] } : null,
      suggested: { grid: [ref] },
      candidates: { grid: [{ ...ref, name: 'P1 meter', value: 5 }] },
      meters: {},
      batteries: [],
    });
    const s = page({ pageLevel: 'simple' });
    s.api['GET /roles'] = answer(true);
    go(s, 'sources');
    const now = lines(s);
    expect(now.length).toBeGreaterThan(6);
    // What the app needs and does not have is a question.
    const pv = now.find(x => x[0] === nl('settings.sources.pv_ac'))!;
    expect(pv[2]).toBe(true);
    // What it does not need and does not have is none.
    const sun = now.find(x => x[0] === nl('settings.sources.temp_outdoor'))!;
    expect(sun.slice(1)).toEqual([nl('settings.sheet.none'), false]);
    const fresh = page({ pageLevel: 'simple' });
    fresh.api['GET /roles'] = answer(false);
    go(fresh, 'sources');
    expect(lines(fresh)).toEqual([]);
  });

  it('what could not be read is not folded away, with its new try', () => {
    for (const [sheet, key, title] of [
      ['schedule', 'emsSchedule', 'settings.schedule.title'],
      ['sources', 'solarPlanes', 'settings.planes.title'],
    ] as const) {
      const s = page({ pageLevel: 'simple' });
      s.api['GET /roles'] = () => ({
        current: { grid: [] },
        candidates: {},
        batteries: [],
      });
      const { get } = s.homey as {
        get: (k: string, done: (err: unknown, v?: unknown) => void) => void;
      };
      Object.assign(s.homey, {
        get: (k: string, done: (err: unknown, v?: unknown) => void) =>
          k === key ? done('timeout') : get(k, done),
      });
      go(s, sheet);
      const line = lines(s).find(x => x[0] === nl(title))!;
      expect(line[2], sheet).toBe(true);
    }
  });

  it('Meters en zon: a grid meter that gives nothing stays in sight', () => {
    const [one, two] = ['a', 'b'].map(deviceId => ({
      deviceId,
      capability: 'measure_power',
    })) as [object, object];
    const answer = (active: number, problem: string | null) => () => ({
      current: { grid: [one, two] },
      suggested: {},
      candidates: {
        grid: [
          { ...one, name: 'P1 meter', value: 5 },
          { ...two, name: 'Other meter', value: 5 },
        ],
      },
      batteries: [],
      grid: {
        active,
        ...(active
          ? { reason: 'stale', sinceMs: 1, fromSlot: 0, problemSinceMs: 1 }
          : {}),
        meters: [
          { ...one, slot: 0, problem: active ? 'stale' : null },
          { ...two, slot: 1, problem },
        ],
      },
    });
    const isOpen = (active: number, problem: string | null): boolean => {
      const s = page({ pageLevel: 'simple' });
      s.api['GET /roles'] = answer(active, problem);
      go(s, 'sources');
      // Both are chosen in their lists.
      s.page.document
        .querySelectorAll('select[data-role="grid"]')
        .forEach((x: FakeEl, i: number) => {
          const options = x.querySelectorAll('option');
          options.forEach((o, k) => (o.selected = k === i + 1));
          Object.assign(x, { options, selectedIndex: i + 1 });
        });
      sheetOf(s).unfold(s.byId('srcRoles'));
      s.page.sheetRun();
      return lines(s).find(x => x[0] === nl('settings.sources.grid'))![2];
    };
    expect(isOpen(0, null)).toBe(false);
    expect(isOpen(1, null)).toBe(true); // the second one took over
    expect(isOpen(0, 'unavailable')).toBe(true); // the backup is gone
  });

  it('Kosten: what came out stands in the line, also from a box in the part', () => {
    const s = page({ pageLevel: 'simple' });
    go(s, 'prices');
    const el = s.page.el as Make;
    const costs = s.byId('costs');
    costs.textContent = '';
    const box = (...x: FakeEl[]): FakeEl => {
      const b = el('div');
      x.forEach(y => b.appendChild(y));
      return b;
    };
    const says = (x: string): FakeEl => el('p', x, 'result br-verdict');
    for (const x of [
      el('h4', 'Een'),
      says('direct eronder'),
      el('h4', 'Twee'),
      box(el('p', 'uitleg'), says('in een blok')),
      el('h4', 'Drie'),
      box(el('p', 'nog geen uitkomst')),
      // A box with a title of its own is the next part, not of "Drie".
      box(el('h4', 'Vier'), box(says('van vier'))),
      el('h4', 'Vijf'),
      box(el('p', 'Nog geen dag uitgerekend.', 'es-box')),
    ])
      costs.appendChild(x);
    s.page.sheetRun();
    expect(
      lines(s).filter(x => /^(Een|Twee|Drie|Vier|Vijf)$/.test(x[0]))
    ).toEqual([
      ['Een', 'direct eronder', false],
      ['Twee', 'in een blok', false],
      ['Drie', '', false],
      ['Vier', 'van vier', false],
    ]);
    // Nothing worked out yet: that sentence is not folded away.
    expect(costs.querySelector('.es-box')!.closest('.sh-part')).toBeNull();
  });

  it('a jump to a box whose whole content folded opens it, also when just drawn', () => {
    const s = page({ pageLevel: 'simple' });
    go(s, 'prices');
    const el = s.page.el as Make;
    const costs = s.byId('costs');
    const draw = (): void => {
      costs.textContent = '';
      const box = el('div');
      box.id = 'jumpHere';
      box.appendChild(el('h4', 'Waarom'));
      box.appendChild(el('p', 'daarom', 'result br-verdict'));
      costs.appendChild(box);
    };
    const why = (): unknown => lines(s).find(x => x[0] === 'Waarom');
    draw();
    s.page.sheetRun();
    expect(why()).toEqual(['Waarom', 'daarom', false]);
    draw(); // anew, and at once the jump
    (s.page.pxJump as (h: unknown, id: string) => void)(s.homey, 'jumpHere');
    expect(why()).toEqual(['Waarom', 'daarom', true]);
  });

  it('Opnemen: the storage and the long list of values, until who asks for all', () => {
    const s = page({ pageLevel: 'simple' });
    go(s, 'record');
    s.page.recOptions = [
      {
        id: 'a',
        name: 'P1',
        available: true,
        capabilities: ['x', 'y'].map(id => ({ id, title: id, use: 'none' })),
      },
    ];
    s.page.recSelection = { devices: { a: { name: 'P1', caps: ['x', 'y'] } } };
    s.page.recEstimate = {
      rawRowsPerSignalPerDay: 301,
      rawBytesPerRow: 24,
      summaryRowsPerSignalPerDay: 121,
      summaryBytesPerRow: 74,
    };
    s.page.renderSummary(s.homey);
    s.page.sheetRun();
    const now = lines(s);
    // 0.7.2: "Je hoeft hier niets te doen", so its fields are in two lines that
    // say how they stand; the storage opens with the first of them.
    expect(now.map(x => x[0])).toEqual([
      nl('settings.calm.rec_keep'),
      nl('settings.record.est_title'),
      nl('settings.sheet.values'),
    ]);
    expect(now[1]![1]).toMatch(
      new RegExp(`^[\\d,]+ MB ${nl('settings.record.est_year')}$`)
    );
    const [keep, , values] = now;
    expect(keep!.slice(1)).toEqual(['aan, 90 dagen', false]);
    expect(values!.slice(1)).toEqual([
      '2 waarden van 1 apparaten, 2 ongebruikt',
      false,
    ]);
    const part = (id: string): string | null =>
      s.byId(id).closest('.sh-part')?.getAttribute('data-part') ?? null;
    expect(['recEnabled', 'retention'].map(part)).toEqual([
      'record:keep',
      'record:keep',
    ]);
    // What one chooses with, and the advice about what is chosen.
    for (const id of ['recLoad', 'recSuggest', 'recClear', 'recShowAll'])
      expect(part(id), id).toBe('record:values');
    expect(part('recAdvice')).toBe('record:values');
    // What the app asks stays in sight.
    expect(part('recOrphans')).toBeNull();
    s.byId('recEnabled').checked = false;
    s.byId('recShowAll').checked = true;
    s.page.sheetRun();
    expect(lines(s)[0]!.slice(1)).toEqual(['uit', true]); // that is to be seen
    expect(lines(s)[2]![2]).toBe(true);
    // And in Uitgebreid every button is where it was.
    level(s, 'full');
    for (const id of ['recLoad', 'recClear', 'recShowAll', 'recAdvice'])
      expect(part(id), id).toBeNull();
  });

  it('a button that jumps to a part opens it', () => {
    const s = page({ pageLevel: 'simple', ...OFF });
    go(s, 'schedule');
    const name = nl('settings.schedule.title');
    const none = nl('settings.sheet.blocks_none');
    const line = (): [string, string, boolean] =>
      lines(s).find(x => x[0] === name)!;
    expect(line()).toEqual([name, none, false]);
    s.byId('tab-schedule')
      .querySelectorAll('[data-ux4-go]')
      .find(x => x.getAttribute('data-ux4-go') === 'schTitle')!
      .click();
    expect(line()).toEqual([name, none, true]);
  });

  it('two devices with one name: each line says what is in its own card', () => {
    const view = (id: string, role: string, at: string): object => ({
      id,
      name: 'Droger',
      role,
      parent: null,
      className: null,
      learn: { runs: 5, kwh: 1.2, minutes: 90 },
      advice: null,
      hours: { werkdag: [], weekend: [] },
      text: `Droger: beste start vannacht ${at} (klaar ± 09:00), € 0,30`,
      nowW: 0,
    });
    const s = page({ pageLevel: 'simple' });
    s.api['GET /appliances'] = () => ({
      ready: true,
      planned: [],
      // The first one is no card: it is always on.
      views: [
        view('a', 'fixed', '01:00'),
        view('b', 'shift', '02:00'),
        view('c', 'shift', '03:00'),
      ],
      settings: { devices: {} },
      unrecorded: [],
      hidden: [],
      groupPlugs: [],
      usage: null,
      profile: null,
      holidays: [],
    });
    go(s, 'appliances');
    const own = lines(s).filter(x => x[0] === 'Droger');
    expect(own.map(x => x[1])).toEqual([
      'beste start vannacht 02:00',
      'beste start vannacht 03:00',
    ]);
    // And each is a part by itself.
    tap(s, 'Droger', true);
    go(s, 'appliances');
    expect(lines(s).filter(x => x[0] === 'Droger')).toHaveLength(2);
  });

  it('a number that is not right keeps its part open', () => {
    const s = page({ pageLevel: 'simple', ...OFF, emsShave: true });
    go(s, 'schedule');
    tap(s, nl('settings.shave.label'), false);
    typeIn(s.byId('emsShaveW'), '12');
    s.byId('emsShaveW').classList.add('bad-in');
    // It asked already, so it stays as the user left it; the next visit
    // begins open.
    go(s, 'help');
    go(s, 'schedule');
    const shave = lines(s).find(x => x[0] === nl('settings.shave.label'))!;
    expect(shave[2]).toBe(true);
  });
});

describe('Alles inklappen, in Uitgebreid', () => {
  // The last round: two buttons next to each other, as Hulp has them.
  const button = (s: SettingsPage): FakeEl => s.byId('shAllGo');
  const opens = (s: SettingsPage): FakeEl => s.byId('shAllOpen');
  const shown = (s: SettingsPage): boolean => !s.byId('shAll').hidden;
  const open = (s: SettingsPage): boolean[] => lines(s).map(x => x[2]);

  it('folds the sheet up, opens it again, and the app remembers it', () => {
    const s = page({ pageLevel: 'full', ...OFF });
    go(s, 'schedule');
    expect(shown(s)).toBe(true);
    expect(button(s).attrs['data-i18n']).toBe('settings.help.all_close');
    expect(opens(s).attrs['data-i18n']).toBe('settings.help.all_open');
    button(s).click();
    expect(open(s)).not.toContain(true);
    expect(s.settings.pageShut).toEqual(['schedule']);
    // One sheet, not the others.
    go(s, 'record');
    expect(open(s)).not.toContain(false);
    go(s, 'schedule');
    expect(open(s)).not.toContain(true);
    // The page of tomorrow, or of another device.
    const later = page({ ...OFF, ...s.settings });
    go(later, 'schedule');
    expect(open(later)).not.toContain(true);
    opens(later).click();
    expect(open(later)).not.toContain(false);
    expect(later.settings.pageShut).toEqual([]);
  });

  /** Every fold of the sheet that is open, also one inside another. */
  const folds = (s: SettingsPage, tab: string): FakeEl[] =>
    s.byId(`tab-${tab}`).querySelectorAll('details');
  it('“Alles uitklappen” opens everything, also what stands inside a part', () => {
    const s = page({ pageLevel: 'full', ...OFF });
    go(s, 'schedule');
    // "Hoe werkt dit?" inside an open part was still closed.
    expect(folds(s, 'schedule').some(x => !x.open)).toBe(true);
    opens(s).click();
    expect(folds(s, 'schedule').length).toBeGreaterThan(8);
    expect(folds(s, 'schedule').every(x => x.open)).toBe(true);
    // Nothing to remember: the parts begin open.
    expect(s.settings.pageShut).toBeUndefined();
    button(s).click();
    expect(folds(s, 'schedule').some(x => x.open)).toBe(false);
  });

  it('Instellen, Accu has it as well', () => {
    const s = page({ pageLevel: 'full', ...OFF });
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      ...readPlanSettings(null),
      device: { minSocPct: 10, maxSocPct: 100 },
      solarAdvice: null,
      cold: null,
    });
    go(s, 'settings');
    expect(shown(s)).toBe(true);
    opens(s).click();
    expect(folds(s, 'settings').length).toBeGreaterThan(5);
    expect(folds(s, 'settings').every(x => x.open)).toBe(true);
    button(s).click();
    expect(folds(s, 'settings').some(x => x.open)).toBe(false);
    // Its folds are closed to begin with: nothing to keep.
    expect(s.settings.pageShut).toBeUndefined();
  });

  it('a value of your own stays folded up, a question opens', () => {
    const saved = {
      pageLevel: 'full',
      pageShut: ['schedule'],
      ...OFF,
      emsNoOther: false,
    };
    const s = page({ ...saved, emsShave: true });
    go(s, 'schedule');
    const shave = (): [string, string, boolean] =>
      lines(s).find(x => x[0] === nl('settings.shave.label'))!;
    expect(shave()[1]).toMatch(/^aan/);
    expect(shave()[2]).toBe(false);
    // Live waits for this tick: that is asked, folded up or not.
    s.page.rolesSaved = { grid: [] };
    s.page.sheetRun();
    const other = lines(s).find(x => x[0] === nl('settings.steer.no_other'))!;
    expect(other[2]).toBe(true);
  });

  it('one part closed by hand is open again at the next visit', () => {
    const s = page({ pageLevel: 'full', ...OFF });
    go(s, 'schedule');
    tap(s, nl('settings.shave.label'), false);
    s.page.sheetRun();
    expect(open(s).filter(x => !x)).toHaveLength(1);
    go(s, 'help');
    go(s, 'schedule');
    expect(open(s)).not.toContain(false);
  });

  it('is not there in Eenvoudig, nor for a single line or none', () => {
    const s = page({ pageLevel: 'simple', ...OFF });
    go(s, 'schedule');
    expect(shown(s)).toBe(false);
    level(s, 'full');
    expect(shown(s)).toBe(true);
    for (const x of ['overview', 'view', 'help']) {
      go(s, x);
      expect(shown(s), x).toBe(false);
    }
  });

  it('not saved: that is said, also on the sheet itself', () => {
    const s = page({ pageLevel: 'full', ...OFF });
    go(s, 'schedule');
    (s.homey as { set: unknown }).set = (
      _k: string,
      _v: unknown,
      done: (err: string) => void
    ) => done('no connection');
    button(s).click();
    expect(s.byId('shSay').textContent).toContain('no connection');
  });
});
