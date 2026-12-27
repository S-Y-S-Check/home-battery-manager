import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appName } from '../../lib/app-name';
import { awayDo, readAway } from '../../lib/ems/away';
import { DEFAULT_NOTIFY } from '../../lib/ems/messages';
import {
  choose,
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.5.6: the card "Niet thuis" on tab Sturing en schema, its line on
 * Overzicht and above the plan, the kind on tab Meldingen and the help
 * topic. The page changes the setting only through POST /away.
 */

const plain = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2011/g, '-')
    .replace(/\u2060/g, '');

const span = (
  from: [string, string, string],
  until: [string, string, string] | null,
  fromMs: number,
  untilMs: number | null
) => ({
  fromMs,
  untilMs,
  from: { date: from[0], time: from[1] },
  until: until ? { date: until[0], time: until[1] } : null,
  fromText: from[2],
  untilText: until ? until[2] : null,
  src: 'page',
});

const XMAS = span(
  ['2026-12-24', '10:00', 'do 24-12 10:00'],
  ['2026-12-27', '20:00', 'zo 27-12 20:00'],
  1798102800000,
  1798398000000
);
const WEEKEND = span(
  ['2026-12-18', '18:00', 'vr 18-12 18:00'],
  ['2026-12-20', '20:00', 'zo 20-12 20:00'],
  1797613200000,
  1797793200000
);

/** GET /away with everything known, Niet thuis off. */
const OFF = {
  ready: true,
  on: false,
  period: null,
  planned: [] as object[],
  past: [],
  load: {
    hourW: new Array(24).fill(297),
    meanW: 297,
    kwhDay: 7.13,
    source: 'estimate',
    baseW: 177,
    baseFrom: 'usage',
    parts: [{ id: 'p1', name: 'Boiler', w: 120 }],
    measuredHours: 0,
  },
  normalKwhDay: 11,
  plugs: [
    { id: 'p1', name: 'Boiler', extraW: 120, kept: true },
    { id: 'p2', name: 'Aquarium', extraW: 35, kept: false },
  ],
  manualW: null as number | null,
  measured: null as object | null,
  hints: [] as object[],
  zone: 'Europe/Amsterdam',
  nowLocal: { date: '2026-12-18', time: '18:07' },
};
const ON = { ...OFF, on: true, period: WEEKEND };

/** The page with the card drawn from `answer`; posts end up in `sent`. */
function card(
  answer: object | null,
  post?: (body: Record<string, unknown>) => object
): { s: SettingsPage; box: FakeEl; sent: Array<Record<string, unknown>> } {
  const s = openSettings();
  const sent: Array<Record<string, unknown>> = [];
  if (answer) s.api['GET /away'] = () => answer;
  s.api['POST /away'] = body => {
    sent.push(body as Record<string, unknown>);
    return post ? post(body as Record<string, unknown>) : (answer ?? {});
  };
  s.page.awayLoad(s.homey);
  return { s, box: s.byId('awayCard'), sent };
}

/** What stands on the card outside its folds. */
function outside(box: FakeEl): string {
  const text = (el: FakeEl): string =>
    el.children
      .filter(c => typeof c === 'string' || c.tag !== 'details')
      .map(c => (typeof c === 'string' ? c : text(c)))
      .join(' ');
  return plain(text(box)).replace(/ +/g, ' ');
}

const folds = (box: FakeEl): FakeEl[] =>
  box.children.filter(
    (c): c is FakeEl => typeof c !== 'string' && c.tag === 'details'
  );

describe('the card Niet thuis on tab Sturing', () => {
  it('stands after the strategy and the week schedule, folded, and loads when the tab opens', () => {
    const html = readFileSync(
      path.join(__dirname, '../../settings/index.html'),
      'utf8'
    );
    const tab = html.slice(
      html.indexOf('<section id="tab-schedule"'),
      html.indexOf('<section id="tab-appliances"')
    );
    // Final review 0.5.6 (page-8): used a few times a year, so below what
    // is used every week, and in a fold that is closed in the page itself.
    const order = [
      'steerCard',
      'schBaseCard',
      'schBlocks',
      'awayFold',
      'awayCard',
    ].map(id => tab.indexOf(`id="${id}"`));
    expect(tab).toMatch(
      /<details id="awayFold" class="ux3-fold">\s*<summary id="awaySum"[^>]*><\/summary>\s*<div class="device steer" id="awayCard"><\/div>\s*<\/details>/
    );
    expect(order.every(i => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const s = openSettings();
    s.api['GET /away'] = () => OFF;
    s.page.showTab(s.homey, 'schedule');
    expect(s.asked).toContain('GET /away');
    expect(s.byId('awayCard').textContent).toContain(
      nl('settings.away.btn_leave')
    );
    // Off: the fold stays closed and its line says so.
    expect(s.byId('awayFold').open).toBe(false);
    expect(s.byId('awaySum').textContent).toBe(
      'Uit · tik als je weggaat, nu of later'
    );
  });

  it('the fold: its line says the state; open while on or while a form is open', () => {
    const on = openSettings();
    on.api['GET /away'] = () => ON;
    on.page.showTab(on.homey, 'schedule');
    expect(on.byId('awayFold').open).toBe(true);
    expect(on.byId('awaySum').textContent.replace(/\u00a0/g, ' ')).toMatch(
      /^Aan tot /
    );
    const off = openSettings();
    off.api['GET /away'] = () => OFF;
    off.page.showTab(off.homey, 'schedule');
    expect(off.byId('awayFold').open).toBe(false);
    off.byId('awayCard').press(nl('settings.away.btn_leave'));
    expect(off.byId('awayFold').open).toBe(true);
    // Before the app answered: a short line, not the long explanation.
    const wait = openSettings();
    wait.page.showTab(wait.homey, 'schedule');
    expect(wait.byId('awaySum').textContent).toBe(nl('settings.away.sum_wait'));
    // The jump from Overzicht and Plan goes to the fold (ovJump opens it).
    expect(
      readFileSync(path.join(__dirname, '../../settings/index.html'), 'utf8')
    ).toContain("ovGo(Homey, 'schedule', 'awayFold')");
  });

  it('off with data: one sentence with one number, the rest folded', () => {
    const { box } = card(OFF);
    const out = outside(box);
    expect(s1(box)).toBe(
      'Uit. De app rekent met je gewone verbruik (± 11 kWh per dag).'
    );
    // The explanation: the first sentence in sight, the rest behind a tap.
    expect(out).toContain(
      'Zet dit aan als je een weekend of langer weg bent: de app rekent dan met het verbruik van een leeg huis.'
    );
    expect(out).not.toContain('gewone werkdagen');
    expect(box.buttons()).toEqual([
      nl('settings.away.btn_leave'),
      nl('settings.away.btn_plan'),
    ]);
    // No table, no ladder, no field outside a fold.
    expect(out).not.toContain('Boiler');
    expect(out).not.toContain('297');
    expect(box.querySelectorAll('table')).toHaveLength(0);
    const f = folds(box);
    expect(f.every(x => !x.open)).toBe(true);
    expect(f.map(x => plain(x.querySelector('summary')!.textContent))).toEqual([
      'Wat blijft aan?± 297 W (schatting)',
      nl('settings.away.flow_title'),
    ]);
  });

  it('on: until when, what the app counts with, and the way back', () => {
    const { box, sent, s } = card(ON, () => OFF);
    expect(s1(box)).toBe(
      'Aan tot zo 20-12 20:00. De app rekent met een leeg huis (± 7,1 kWh per dag).'
    );
    expect(box.buttons().slice(0, 3)).toEqual([
      nl('settings.away.btn_back'),
      nl('settings.away.btn_change'),
      nl('settings.away.btn_plan'),
    ]);
    const periods = s.byId('awayPeriods');
    expect(plain(periods.querySelector('summary')!.textContent)).toBe(
      'Periodesnu aan'
    );
    expect(plain(periods.textContent)).toContain(
      'Aan sinds vr 18-12 18:00, tot zo 20-12 20:00. De app rekent met 297 W (± 7,1 kWh per dag).'
    );
    // Back home: at once, no question, one sentence about what happens.
    const asked: string[] = [];
    (s.homey as { confirm: unknown }).confirm = (text: string) => {
      asked.push(text);
    };
    box.press(nl('settings.away.btn_back'));
    expect(asked).toEqual([]);
    expect(sent).toEqual([{ do: 'off' }]);
    expect(s.byId('awayNote').textContent).toBe(nl('settings.away.done_off'));
    expect(s1(box)).toContain('Uit.');
  });

  it('on without an end, and a planned period that carries the time on', () => {
    const open = span(['2026-12-18', '18:00', 'vr 18-12 18:00'], null, 1, null);
    expect(s1(card({ ...ON, period: open }).box)).toBe(
      'Aan tot je het uitzet. De app rekent met een leeg huis (± 7,1 kWh per dag).'
    );
    // The running period ends inside the planned one: one time away.
    const first = { ...WEEKEND, untilMs: XMAS.fromMs + 3600000 };
    const { box } = card({ ...ON, period: first, planned: [XMAS] });
    expect(s1(box)).toContain('Aan tot zo 27-12 20:00.');
  });

  it('without data yet: one calm line, no empty table and no error', () => {
    // The app does not answer at all.
    const none = card(null);
    expect(none.box.textContent).toBe(nl('settings.away.wait'));
    expect(none.box.querySelectorAll('.bad')).toHaveLength(0);
    // The app answers, but no plan run has worked out the level yet.
    const early = card({
      ready: false,
      on: false,
      period: null,
      planned: [],
      load: null,
      normalKwhDay: null,
      plugs: [],
      manualW: null,
      measured: null,
      hints: [],
      zone: 'Europe/Amsterdam',
      nowLocal: { date: '2026-12-18', time: '18:07' },
    });
    expect(s1(early.box)).toBe(nl('settings.away.off_plain'));
    expect(outside(early.box)).toContain(nl('settings.away.stays_wait'));
    expect(early.box.textContent).not.toContain('—');
    expect(early.box.textContent).not.toContain('NaN');
    expect(early.box.querySelectorAll('.bad')).toHaveLength(0);
    expect(early.s.page.document.getElementById('awayStays')).toBeNull();
    // On, but the level is not known yet.
    const on = card({ ...ON, ready: false, load: null });
    expect(s1(on.box)).toBe(
      'Aan tot zo 20-12 20:00. ' + nl('settings.away.counts_wait')
    );
  });

  it('an answer of an older app without the new fields draws the card', () => {
    const { box } = card({ on: false });
    expect(s1(box)).toBe(nl('settings.away.off_plain'));
    expect(box.buttons()).toContain(nl('settings.away.btn_leave'));
    const half = card({ ready: true, on: true, period: WEEKEND, load: {} });
    expect(s1(half.box)).toContain('Aan tot zo 20-12 20:00.');
    expect(half.box.textContent).not.toContain('NaN');
  });

  it('a later answer that fails keeps what was on screen', () => {
    const { s, box } = card(ON);
    s.api['GET /away'] = () => null;
    s.page.awayLoad(s.homey);
    expect(s1(box)).toContain('Aan tot zo 20-12 20:00.');
  });

  it('“Ik ga nu weg”: back on, or not known yet; saved at once', () => {
    const { s, box, sent } = card(OFF, () => ON);
    box.press(nl('settings.away.btn_leave'));
    // One sentence on what happens, and whose clock counts.
    expect(plain(box.textContent)).toContain(nl('settings.away.leave_note'));
    expect(plain(box.textContent)).toContain(
      'Tijden van je Homey (Europe/Amsterdam).'
    );
    // Tomorrow evening as a start, from the Homey's own date.
    expect(s.byId('awayUntilDate').value).toBe('2026-12-19');
    expect(s.byId('awayUntilTime').value).toBe('20:00');
    s.byId('awayUntilDate').value = '2026-12-20';
    const asked: string[] = [];
    (s.homey as { confirm: unknown }).confirm = (text: string) => {
      asked.push(text);
    };
    box.press(nl('settings.away.btn_on'));
    expect(asked).toEqual([]);
    expect(sent).toEqual([
      { do: 'on', until: { date: '2026-12-20', time: '20:00' } },
    ]);
    expect(s.byId('awayNote').textContent).toBe(nl('settings.away.done_on'));
    expect(s1(box)).toContain('Aan tot zo 20-12 20:00.');
    // The tab is not "changed, not saved": the card saves at once.
    expect(s.page.dirtyTab).toBeNull();
  });

  it('“Weet ik nog niet” sends no end and switches the fields off', () => {
    const { s, box, sent } = card(OFF, () => ON);
    box.press(nl('settings.away.btn_leave'));
    const tick = s.byId('awayUnknown');
    tick.checked = true;
    tick.fire('change');
    expect(s.byId('awayUntilDate').disabled).toBe(true);
    expect(s.byId('awayUntilTime').disabled).toBe(true);
    box.press(nl('settings.away.btn_on'));
    expect(sent).toEqual([{ do: 'on', until: null }]);
  });

  it('“Periode plannen”: refused by the app, the form stays with the reason', () => {
    let answer: object = { ...OFF, error: 'order' };
    const { s, box, sent } = card(OFF, () => answer);
    box.press(nl('settings.away.btn_plan'));
    expect(s.byId('awayFromDate').value).toBe('2026-12-19');
    s.byId('awayFromDate').value = '2026-12-27';
    s.byId('awayFromTime').value = '10:00';
    s.byId('awayUntilDate').value = '2026-12-24';
    box.press(nl('settings.away.btn_save'));
    expect(sent[0]).toEqual({
      do: 'period',
      from: { date: '2026-12-27', time: '10:00' },
      until: { date: '2026-12-24', time: '20:00' },
    });
    const note = s.byId('awayNote');
    expect(note.textContent).toBe(nl('settings.away.err_order'));
    expect(note.className).toBe('bad');
    // What was typed is still there.
    expect(s.byId('awayFromDate').value).toBe('2026-12-27');
    expect(s.byId('awayUntilDate').value).toBe('2026-12-24');
    // Put right: saved, the form closes, the period is the verdict.
    s.byId('awayFromDate').value = '2026-12-24';
    s.byId('awayUntilDate').value = '2026-12-27';
    answer = { ...OFF, planned: [XMAS] };
    box.press(nl('settings.away.btn_save'));
    expect(s.byId('awayNote').textContent).toBe(
      nl('settings.away.done_period')
    );
    expect(s.page.document.getElementById('awayFromDate')).toBeNull();
    expect(s1(box)).toBe('Uit. Gepland: do 24-12 10:00 tot zo 27-12 20:00.');
  });

  it('every error of the app has its own sentence; cancel closes the form', () => {
    for (const error of ['order', 'past', 'long', 'format']) {
      const { s, box } = card(OFF, () => ({ ...OFF, error }));
      box.press(nl('settings.away.btn_plan'));
      box.press(nl('settings.away.btn_save'));
      expect(s.byId('awayNote').textContent).toBe(
        nl(`settings.away.err_${error}`)
      );
    }
    const { s, box, sent } = card(OFF);
    box.press(nl('settings.away.btn_plan'));
    box.press(nl('settings.away.btn_cancel'));
    expect(sent).toEqual([]);
    expect(s.page.document.getElementById('awayGo')).toBeNull();
    // The app does not answer the change: said, nothing lost.
    const down = card(OFF);
    down.s.api['POST /away'] = () => null;
    down.box.press(nl('settings.away.btn_leave'));
    down.box.press(nl('settings.away.btn_on'));
    expect(down.s.byId('awayNote').className).toBe('bad');
    expect(down.s.page.document.getElementById('awayGo')).not.toBeNull();
  });

  it('a planned period is removed only after a yes', () => {
    const { s, sent } = card({ ...OFF, planned: [XMAS] }, () => OFF);
    const periods = s.byId('awayPeriods');
    expect(plain(periods.querySelector('summary')!.textContent)).toBe(
      'Periodes1 gepland'
    );
    expect(plain(periods.textContent)).toContain(
      'do 24-12 10:00 tot zo 27-12 20:00'
    );
    const asked: string[] = [];
    let yes = false;
    type Done = (err: null, yes: boolean) => void;
    (s.homey as { confirm: unknown }).confirm = (
      text: string,
      _icon: string,
      done: Done
    ) => {
      asked.push(text);
      done(null, yes);
    };
    periods.press(nl('settings.away.btn_remove'));
    expect(asked[0]).toContain('do 24-12 10:00 tot zo 27-12 20:00');
    expect(sent).toEqual([]);
    yes = true;
    s.byId('awayPeriods').press(nl('settings.away.btn_remove'));
    expect(sent).toEqual([{ do: 'remove', fromMs: XMAS.fromMs }]);
    expect(s.byId('awayNote').textContent).toBe(
      nl('settings.away.done_remove')
    );
    expect(s.page.document.getElementById('awayPeriods')).toBeNull();
  });

  it('“Wat blijft aan?”: always-on use, ticks, an own number', () => {
    const { s, box, sent } = card(OFF);
    const stays = s.byId('awayStays');
    const text = plain(stays.textContent);
    expect(text).toContain(
      'Sluipverbruik: 177 W (Inzicht, Apparaten). Dat telt mee in de schatting.'
    );
    expect(text).toContain('Boiler (± 120 W erbij)');
    expect(text).toContain('Aquarium (± 35 W erbij)');
    expect(text).toContain('Samen: 297 W, ± 7,1 kWh per dag.');
    expect(text).toContain(nl('settings.away.first_day'));
    expect(text).toContain(nl('settings.away.learn_note'));
    const boxes = s.byId('awayPlugs').querySelectorAll('input');
    expect(boxes.map(b => b.checked)).toEqual([true, false]);
    boxes[1]!.checked = true;
    boxes[1]!.fire('change');
    expect(sent).toEqual([{ do: 'options', plug: { id: 'p2', on: true } }]);
    expect(s.byId('awayNote').textContent).toBe(
      nl('settings.away.done_options')
    );
    // An own number: checked on the page, empty clears it.
    const own = (): FakeEl => s.byId('awayOwn');
    own().value = '12000';
    own().fire('change');
    expect(sent).toHaveLength(1);
    expect(s.byId('awayNote').textContent).toBe(nl('settings.away.err_own'));
    own().value = '250';
    own().fire('change');
    expect(sent[1]).toEqual({ do: 'options', manualW: 250 });
    own().value = '';
    own().fire('change');
    expect(sent[2]).toEqual({ do: 'options', manualW: null });
    expect(s.byId('awayNote').textContent).not.toContain('Afgerond');
    // 0.6.9: another number than was typed is said.
    own().value = '1,5';
    own().fire('change');
    expect(sent[3]).toEqual({ do: 'options', manualW: 2 });
    expect(s.byId('awayNote').textContent.replace(/\u00a0/g, ' ')).toContain(
      nl('settings.away.own_rounded').replace('{w}', '2')
    );
    expect(s.page.dirtyTab).toBeNull();
    expect(box.querySelectorAll('table')).toHaveLength(0);
  });

  it('says "gemeten" only for the level the app measured', () => {
    const measured = { days: 2, quarters: 192, meanW: 410 };
    const sum = (answer: object): string => {
      const { s } = card(answer);
      return plain(s.byId('awayStays').textContent);
    };
    const est = sum({ ...ON, measured });
    expect(est).toContain('± 297 W (schatting)');
    expect(est).not.toContain('Gemeten terwijl je weg was');
    const meas = sum({
      ...ON,
      measured,
      load: { ...OFF.load, source: 'measured', meanW: 410, kwhDay: 9.84 },
    });
    expect(meas).toContain('± 410 W (gemeten terwijl je weg was)');
    expect(meas).toContain(
      'Gemeten terwijl je weg was (dagen: 2): 410 W. Daar rekent de app mee.'
    );
    expect(meas).not.toContain(nl('settings.away.first_day'));
    const own = sum({
      ...ON,
      measured,
      manualW: 250,
      load: { ...OFF.load, source: 'manual', meanW: 250, kwhDay: 6 },
    });
    expect(own).toContain('250 W (je eigen getal)');
    expect(own).not.toContain('Daar rekent de app mee');
    // No always-on use yet, and no plug to tick: said in words.
    const bare = sum({
      ...OFF,
      plugs: [],
      load: { ...OFF.load, baseFrom: 'profile', baseW: 140 },
    });
    expect(bare).toContain('Laagste verbruik uit je verbruiksprofiel: 140 W.');
    expect(bare).toContain(nl('settings.away.stays_none'));
  });

  it('a save elsewhere on the card keeps an open form and what was typed', () => {
    const hints = [{ date: '2026-12-12', dayText: 'za 12-12', meanW: 190 }];
    const { s, box, sent } = card({ ...OFF, planned: [XMAS], hints }, () => ({
      ...OFF,
      planned: [XMAS],
      hints,
    }));
    box.press(nl('settings.away.btn_leave'));
    s.byId('awayUntilDate').value = '2026-12-28';
    s.byId('awayUntilTime').value = '09:30';
    const typed = (): string[] => [
      String(s.byId('awayUntilDate').value),
      String(s.byId('awayUntilTime').value),
    ];
    // A tick under "Wat blijft aan?" is saved; the form stays as it was.
    const boxes = s.byId('awayPlugs').querySelectorAll('input');
    boxes[1]!.checked = true;
    boxes[1]!.fire('change');
    expect(sent).toEqual([{ do: 'options', plug: { id: 'p2', on: true } }]);
    expect(box.textContent).toContain(nl('settings.away.btn_on'));
    expect(typed()).toEqual(['2026-12-28', '09:30']);
    // An own number, also one the page refuses.
    s.byId('awayOwn').value = '12000';
    s.byId('awayOwn').fire('change');
    expect(typed()).toEqual(['2026-12-28', '09:30']);
    s.byId('awayOwn').value = '250';
    s.byId('awayOwn').fire('change');
    expect(sent).toHaveLength(2);
    expect(typed()).toEqual(['2026-12-28', '09:30']);
    // "Was thuis" for a day that looked empty.
    s.byId('awayHints').press(nl('settings.away.hint_home'));
    expect(sent[2]).toEqual({ do: 'day', date: '2026-12-12', away: false });
    expect(typed()).toEqual(['2026-12-28', '09:30']);
    // "Weet ik nog niet" survives too.
    s.byId('awayUnknown').checked = true;
    s.byId('awayUnknown').fire('change');
    s.byId('awayOwn').value = '';
    s.byId('awayOwn').fire('change');
    expect(s.byId('awayUnknown').checked).toBe(true);
    expect(s.byId('awayUntilDate').disabled).toBe(true);
    s.byId('awayUnknown').checked = false;
    s.byId('awayUnknown').fire('change');
    // The form's own button sends what was typed and closes the form.
    box.press(nl('settings.away.btn_on'));
    expect(sent[sent.length - 1]).toEqual({
      do: 'on',
      until: { date: '2026-12-28', time: '09:30' },
    });
    expect(box.textContent).not.toContain(nl('settings.away.btn_on'));
    // A form opened anew starts clean.
    box.press(nl('settings.away.btn_plan'));
    expect(s.byId('awayUntilDate').value).toBe('2026-12-20');
    s.byId('awayFromDate').value = '2027-01-02';
    s.byId('awayOwn').value = '300';
    s.byId('awayOwn').fire('change');
    expect(s.byId('awayFromDate').value).toBe('2027-01-02');
    box.press(nl('settings.away.btn_cancel'));
    box.press(nl('settings.away.btn_leave'));
    expect(s.byId('awayUntilDate').value).toBe('2026-12-19');
  });

  it('"Samen" only where the parts add up: with the estimate', () => {
    const stays = (answer: object): string => {
      const { s } = card(answer);
      return plain(s.byId('awayStays').textContent);
    };
    const est = stays(OFF);
    expect(est).toContain('Dat telt mee in de schatting.');
    expect(est).toContain('Samen: 297 W, ± 7,1 kWh per dag.');
    // Measured hours replace the estimate: 150 W next to 177 W + 120 W.
    const meas = stays({
      ...ON,
      measured: { days: 3, quarters: 288, meanW: 150 },
      load: { ...OFF.load, source: 'measured', meanW: 150, kwhDay: 3.6 },
    });
    expect(meas).toContain('Sluipverbruik: 177 W');
    expect(meas).toContain('Gemeten terwijl je weg was (dagen: 3): 150 W.');
    expect(meas).not.toContain('Samen');
    expect(meas).not.toContain('altijd');
    // An own number wins from both.
    const own = stays({
      ...OFF,
      manualW: 100,
      load: { ...OFF.load, source: 'manual', meanW: 100, kwhDay: 2.4 },
    });
    expect(own).toContain('100 W (je eigen getal)');
    expect(own).not.toContain('Samen');
    const enTexts = JSON.parse(
      readFileSync(path.join(__dirname, '../../locales/en.json'), 'utf8')
    ) as { settings: { away: Record<string, string> } };
    expect(enTexts.settings.away.stays_base).toContain(
      'That counts in the estimate.'
    );
  });

  it('"Leek het huis leeg?": open by itself, Was weg and Was thuis', () => {
    const hints = [
      { date: '2026-12-17', dayText: 'do 17-12', meanW: 190 },
      { date: '2026-12-16', dayText: 'wo 16-12', meanW: 182 },
    ];
    const done: unknown[] = [];
    const { s, sent } = card({ ...OFF, hints }, body => {
      done.push(body.date);
      return { ...OFF, hints: hints.filter(h => !done.includes(h.date)) };
    });
    const fold = s.byId('awayHints');
    expect(fold.open).toBe(true);
    expect(plain(fold.querySelector('summary')!.textContent)).toBe(
      'Leek het huis leeg?2 dagen: was je weg?'
    );
    expect(plain(fold.textContent)).toContain(
      'do 17-12: de hele dag rond 190 W.'
    );
    fold.press(nl('settings.away.hint_away'));
    expect(sent).toEqual([{ do: 'day', date: '2026-12-17', away: true }]);
    expect(plain(s.byId('awayNote').textContent)).toBe(
      'do 17-12 telt als weg: de app leert niet van die dag.'
    );
    expect(
      plain(s.byId('awayHints').querySelector('summary')!.textContent)
    ).toBe('Leek het huis leeg?1 dag: was je weg?');
    s.byId('awayHints').press(nl('settings.away.hint_home'));
    expect(sent[1]).toEqual({ do: 'day', date: '2026-12-16', away: false });
    expect(s.page.document.getElementById('awayHints')).toBeNull();
    // Without such a day there is no fold at all.
    expect(card(OFF).s.page.document.getElementById('awayHints')).toBeNull();
  });

  it('a tick or a number on the card does not mark the tab as unsaved', () => {
    // The page's tags inside each other, so the event reaches the tab.
    const s = openSettings({ nested: true });
    s.api['GET /away'] = () => OFF;
    s.api['POST /away'] = () => OFF;
    s.page.showTab(s.homey, 'schedule');
    s.byId('awayPlugs').querySelectorAll('input')[1]!.fire('change');
    s.byId('awayOwn').fire('input');
    expect(s.page.dirtyTab).toBeNull();
    expect(s.byId('ux3Bar').hidden).toBe(true);
    // A new block in the week schedule next to it does.
    s.byId('schAdd').fire('click');
    expect(s.page.dirtyTab).toBe('schedule');
  });

  it('the recipe with two flows is on the card, folded', () => {
    const { box } = card(OFF);
    const flow = folds(box).find(
      f =>
        f.querySelector('summary')!.textContent ===
        nl('settings.away.flow_title')
    )!;
    expect(flow.open).toBe(false);
    expect(flow.textContent).toContain('03:00');
  });

  it('what the page sends is what the core accepts', () => {
    // Fri 18-12-2026 18:07 in Amsterdam.
    const nowMs = Date.UTC(2026, 11, 18, 17, 7);
    const zone = 'Europe/Amsterdam';
    let setting = readAway(null, nowMs);
    const errors: unknown[] = [];
    const { s, box } = card(OFF, body => {
      const r = awayDo(setting, body, nowMs, zone);
      setting = r.settings;
      errors.push(r.error ?? null);
      return {
        ...OFF,
        on: setting.periods.some(p => p.fromMs <= nowMs),
        period: setting.periods.some(p => p.fromMs <= nowMs) ? WEEKEND : null,
        ...(r.error ? { error: r.error } : {}),
      };
    });
    box.press(nl('settings.away.btn_leave'));
    box.press(nl('settings.away.btn_on'));
    expect(setting.periods).toHaveLength(1);
    expect(setting.periods[0]!.untilMs).toBe(Date.UTC(2026, 11, 19, 19, 0));
    box.press(nl('settings.away.btn_plan'));
    s.byId('awayFromDate').value = '2026-12-24';
    s.byId('awayFromTime').value = '10:00';
    s.byId('awayUntilDate').value = '2026-12-27';
    box.press(nl('settings.away.btn_save'));
    expect(setting.periods).toHaveLength(2);
    box.press(nl('settings.away.btn_back'));
    const boxes = s.byId('awayPlugs').querySelectorAll('input');
    boxes[1]!.checked = true;
    boxes[1]!.fire('change');
    // 0.7.0: only that one; what the page thinks of the others does not count.
    expect(setting.keepOn).toEqual(['p2']);
    s.byId('awayOwn').value = '250';
    s.byId('awayOwn').fire('change');
    expect(setting.manualW).toBe(250);
    expect(errors).toEqual([null, null, null, null, null]);
    // The planned period is still there after "Ik ben weer thuis".
    expect(setting.periods.some(p => p.fromMs > nowMs)).toBe(true);
  });
});

describe('the line "Niet thuis tot …" on Overzicht and above the plan', () => {
  const away = {
    on: true,
    spans: [[1797613200000, 1797793200000]],
    hourW: new Array(24).fill(177),
    meanW: 177,
    kwhDay: 4.25,
    source: 'estimate',
    text: 'Niet thuis tot zo 20-12 20:00',
  };

  it('at the top with a jump to the card; at the plan what it reckons with', () => {
    const s = openSettings();
    const ov = s.page.awayLine(s.homey, { away }, false) as FakeEl;
    expect(plain(ov.textContent)).toContain('Niet thuis tot zo 20-12 20:00');
    expect(ov.buttons()).toEqual(['Naar Sturing']);
    s.api['GET /away'] = () => ON;
    ov.press('Naar Sturing');
    expect(s.page.activeTab).toBe('schedule');
    expect(s.asked).toContain('GET /away');
    s.page.awayPlanLine(s.homey, { away });
    const plan = s.byId('awayPlan');
    expect(plain(plan.textContent)).toContain(
      'Niet thuis tot zo 20-12 20:00: de app rekent in die uren met ± 177 W in plaats van je gewone verbruik.'
    );
    expect(plan.buttons()).toEqual([]);
  });

  it('nothing while it is off, further away, or with a 0.5.5 status', () => {
    const s = openSettings();
    for (const st of [
      {},
      { away: null },
      { away: { ...away, text: null } },
      { away: { on: false } },
      null,
    ]) {
      expect(s.page.awayLine(s.homey, st, false)).toBeNull();
      s.page.awayPlanLine(s.homey, st);
      expect(s.byId('awayPlan').textContent).toBe('');
    }
  });

  it('the line of the expected use drops to the away level inside a period', () => {
    const s = openSettings();
    const profile = {
      werkdag: new Array(24).fill(500),
      weekend: new Array(24).fill(500),
    };
    const inside = 1797613200000 + 3600000;
    const after = 1797793200000 + 3600000;
    expect(s.page.dsUseAt(profile, inside, [], away)).toBe(177);
    expect(s.page.dsUseAt(profile, after, [], away)).toBe(500);
    // The end itself is home again; an open end stays away.
    expect(s.page.dsUseAt(profile, 1797793200000, [], away)).not.toBe(177);
    expect(
      s.page.dsUseAt(profile, after, [], { ...away, spans: [[1, null]] })
    ).toBe(177);
    // Without the field (0.5.5) or with nonsense: the profile, as before.
    for (const a of [undefined, null, {}, { spans: 'x', hourW: [] }]) {
      expect(s.page.dsUseAt(profile, inside, [], a)).toBe(
        s.page.dsUseAt(profile, inside, [])
      );
    }
    expect(s.page.dsUseAt(profile, inside, [], { ...away, hourW: [] })).toBe(
      s.page.dsUseAt(profile, inside, [])
    );
  });
});

describe('Instellen, Meldingen: the kind "Niet thuis"', () => {
  const rows = (s: SettingsPage): FakeEl =>
    s
      .byId('ntKinds')
      .querySelectorAll('tr')
      .find(
        tr =>
          tr.querySelector('.nt-name')?.textContent ===
          nl('settings.notify.kind_away')
      )!;

  it('shows with a stored setting from before it existed, as the app treats it', () => {
    const s = openSettings();
    s.api['GET /messages'] = () => ({
      settings: {
        kinds: { group: { timeline: true, flow: true } },
        planHours: [8, 20],
        reportHour: 7,
      },
      defaults: DEFAULT_NOTIFY,
      recent: [],
    });
    s.page.showTab(s.homey, 'notify');
    const row = rows(s);
    expect(row.textContent).toContain(nl('settings.notify.kind_away'));
    const ticks = row.querySelectorAll('input');
    // The app's default for this kind: timeline on, flow card off.
    expect(DEFAULT_NOTIFY.kinds.away).toEqual({ timeline: true, flow: false });
    expect(ticks.map(t => t.checked)).toEqual([true, false]);
    // Another choice keeps the kind.
    choose(s.byId('ntHours').querySelectorAll('input')[0]!, true);
    const saved = s.settings.notifySettings as {
      kinds: Record<string, unknown>;
    };
    expect(saved.kinds.away).toEqual({ timeline: true, flow: false });
    expect(saved.kinds.group).toEqual({ timeline: true, flow: true });
  });

  it('shows without defaults from the app too, then off', () => {
    const s = openSettings();
    s.api['GET /messages'] = () => ({
      settings: { kinds: {}, planHours: [], reportHour: 7 },
      defaults: {},
      recent: [],
    });
    s.page.showTab(s.homey, 'notify');
    expect(
      rows(s)
        .querySelectorAll('input')
        .map(t => t.checked)
    ).toEqual([false, false]);
  });
});

describe('the help topic Niet thuis', () => {
  it('is in the contents and holds the recipe of two flows', () => {
    const s = openSettings();
    s.page.showTab(s.homey, 'help');
    const topic = s.byId('help-away');
    expect(topic.tag).toBe('details');
    // 0.6.0: the title of a topic is a h4 (one step under its group).
    expect(topic.querySelector('h4')!.textContent).toBe(
      nl('settings.away.help_title')
    );
    const text = topic.textContent;
    expect(text).toContain('Flow 1: als het 03:00 is, en “Niemand is thuis”');
    expect(text).toContain('Flow 2: als “De eerste persoon thuiskomt”');
    expect(text).toContain('“Zet Niet thuis aan”');
    expect(text).toContain('“Zet Niet thuis uit”');
    const index = s.byId('helpBody').querySelector('.help-index')!;
    expect(index.textContent).toContain(nl('settings.away.help_title'));
    // A jump to the tab of the card.
    expect(topic.buttons().some(b => b === 'Naar Sturing')).toBe(true);
  });

  it('names the flow cards as the app has them', () => {
    const root = path.join(__dirname, '../..');
    const title = (file: string, lang: 'nl' | 'en'): string =>
      (
        JSON.parse(
          readFileSync(path.join(root, '.homeycompose/flow', file), 'utf8')
        ) as { title: Record<string, string> }
      ).title[lang]!;
    const en = JSON.parse(
      readFileSync(path.join(root, 'locales/en.json'), 'utf8')
    ) as { settings: { away: Record<string, string> } };
    const helpNl = [6, 7].map(n => nl(`settings.away.help_${n}`)).join(' ');
    const helpEn = [6, 7].map(n => en.settings.away[`help_${n}`]).join(' ');
    for (const file of [
      'actions/away_on.json',
      'actions/away_off.json',
      'actions/away_on_for.json',
      'triggers/away_started.json',
      'triggers/away_ended.json',
    ]) {
      expect(helpNl, file).toContain(`“${title(file, 'nl')}”`);
      expect(helpEn, file).toContain(`“${title(file, 'en')}”`);
    }
  });
});

describe('the texts of Niet thuis', () => {
  const root = path.join(__dirname, '../..');
  const read = (lang: string): Record<string, string> =>
    (
      JSON.parse(
        readFileSync(path.join(root, `locales/${lang}.json`), 'utf8')
      ) as { settings: { away: Record<string, string> } }
    ).settings.away;
  const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');

  it('exist in both languages with the same blanks', () => {
    const a = read('nl');
    const b = read('en');
    expect(Object.keys(b)).toEqual(Object.keys(a));
    for (const key of Object.keys(a)) {
      expect(a[key], key).toBeTruthy();
      expect(b[key], key).toBeTruthy();
      expect((b[key]!.match(/\{\w+\}/g) ?? []).sort(), key).toEqual(
        (a[key]!.match(/\{\w+\}/g) ?? []).sort()
      );
      expect(a[key], key).not.toBe(b[key]);
    }
  });

  it('every key the card asks for exists', () => {
    const block = html.slice(
      html.indexOf('// --- 0.5.6: "Niet thuis"'),
      html.indexOf('// --- 0.5.6: one way of saving')
    );
    const a = read('nl');
    const keys = [...block.matchAll(/awayT\(\s*Homey,\s*'(\w+)'/g)].map(
      m => m[1]!
    );
    expect(keys.length).toBeGreaterThan(30);
    for (const key of keys) {
      // A key that is finished at run time ('stays_v_' + source).
      if (key.endsWith('_')) {
        expect(
          Object.keys(a).some(k => k.startsWith(key)),
          key
        ).toBe(true);
      } else expect(a[key], key).toBeTruthy();
    }
  });

  it('the styles of the card count in light and in dark', () => {
    // Every block of the style sheet is closed: an open "dark" block
    // swallowed all styles after it in light mode.
    const css = html
      .slice(html.indexOf('<style>'), html.indexOf('</style>'))
      .replace(/\/\*[\s\S]*?\*\//g, '');
    let depth = 0;
    let deepest = 0;
    for (const ch of css) {
      if (ch === '{') depth++;
      if (ch === '}') depth--;
      deepest = Math.max(deepest, depth);
      expect(depth).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);
    const before = css.slice(0, css.indexOf('.aw-verdict {'));
    expect(before.split('{').length).toBe(before.split('}').length);
    expect(deepest).toBeLessThanOrEqual(3);
  });

  it('plain Dutch: no internal words, the app name not written out', () => {
    const a = read('nl');
    for (const [key, text] of Object.entries(a)) {
      expect(text, key).not.toMatch(
        /\b(away|flowcard|trigger|profileOverride|override|baseload|manual|estimate|spans?)\b/i
      );
      expect(text, key).not.toContain(appName('nl'));
    }
    for (const text of Object.values(read('en'))) {
      expect(text).not.toContain(appName('en'));
    }
  });
});

/** The first line of the card: its verdict. */
function s1(box: FakeEl): string {
  const first = box.children[0];
  return plain(typeof first === 'string' ? first : (first?.textContent ?? ''));
}
