import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkReplace,
  type ReplaceBlock,
  type ReplaceMove,
  type ReplaceTask,
  type ReplaceWarn,
} from '../../lib/ems/device-replace';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.6.4: "Vervangen door…" on the page: the question in the card, one line
 * per thing that moves, a sentence per refusal, and what the page reads
 * again afterwards so that a later Save does not put the old plug back.
 */

const T = (k: string, map: Record<string, unknown> = {}): string =>
  Object.keys(map).reduce(
    (acc, x) => acc.split(`{${x}}`).join(String(map[x])),
    nl(`settings.replace.${k}`)
  );
const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const NOW = new Date(2026, 11, 22, 12, 0).getTime();
const CUT = Math.floor(new Date(2026, 11, 22, 11, 30).getTime() / 1000);

const view = (id: string, name: string): unknown => ({
  id,
  name,
  role: 'fixed',
  parent: null,
  className: null,
  learn: null,
  advice: null,
  hours: { werkdag: [], weekend: [] },
  text: null,
  nowW: 0,
});

type Body = { from?: string; to?: string; code?: string };
interface World {
  s: SettingsPage;
  /** What was asked of the two routes. */
  bodies: Array<[string, Body]>;
  answer: { check: unknown; do: unknown; list: unknown[] };
}

const answerOf = (o: Record<string, unknown> = {}) => ({
  ok: true,
  code: 'c1',
  blocks: [],
  warns: [],
  moves: [{ k: 'data', untilS: CUT }],
  cutS: CUT,
  steers: false,
  old: { id: 'wm', name: 'Wasmachine', state: 'silent' },
  new: { id: 'new', name: 'Stekker zolder', w: 12 },
  otherW: null,
  ...o,
});

function open(
  over: Record<string, unknown> = {},
  nowMs = NOW,
  sheet = 'appliances'
): World {
  // The parts inside each other, as in the page: where does it stand?
  const s = openSettings({ nowMs, nested: sheet === 'plugs' });
  const w: World = {
    s,
    bodies: [],
    answer: { check: answerOf(), do: { ok: true, state: 'done' }, list: [] },
  };
  s.api['GET /appliances'] = () => ({
    ready: true,
    planned: [],
    views: [view('wm', 'Wasmachine'), view('tv', 'TV')],
    settings: { devices: {} },
    unrecorded: [{ id: 'new', name: 'Stekker zolder' }],
    hidden: [],
    groupPlugs: [],
    usage: null,
    profile: null,
    holidays: [],
    ...over,
  });
  s.api['POST /devices/replace/check'] = data => {
    const b = data as Body;
    if (!b.from) {
      return {
        ok: true,
        meters: [
          { id: 'p1', name: 'P1 meter', tasks: ['grid'] },
          { id: 'ac', name: 'Accu stekker', tasks: ['battery', 'solar'] },
          ...((over.meters as object[] | undefined) ?? []),
        ],
      };
    }
    w.bodies.push(['check', b]);
    return b.to ? w.answer.check : { ok: true, candidates: w.answer.list };
  };
  s.api['POST /devices/replace'] = data => {
    w.bodies.push(['do', data as Body]);
    return w.answer.do;
  };
  s.page.showTab(s.homey, sheet);
  return w;
}

const press = (box: FakeEl, text: string): void => {
  const b = box.querySelectorAll('button').find(x => x.textContent === text);
  if (!b) throw new Error(`no button ${text}`);
  b.click();
};
const boxOf = (w: World): FakeEl => {
  const all = w.s.page.document.body.querySelectorAll('.swap-box') as FakeEl[];
  expect(all).toHaveLength(1);
  return all[0]!;
};
const lines = (box: FakeEl): string[] =>
  box
    .querySelectorAll('p')
    .concat(box.querySelectorAll('li'))
    .map(x => read(x.textContent));
const startAt = (w: World, name: string): void => {
  const b = w.s.page.document.body
    .querySelectorAll('button')
    .find(
      (x: FakeEl) => x.attrs['aria-label'] === `${T('button')}: ${name}`
    ) as FakeEl;
  b.click();
};

describe('the question', () => {
  it('asks which device, the likely one first, then says what moves', () => {
    const w = open();
    w.answer.list = [
      { id: 'new', name: 'Stekker zolder', hint: true },
      { id: 'x', name: 'Ander', hint: false },
    ];
    startAt(w, 'Wasmachine');
    const box = boxOf(w);
    const sel = box.querySelector('select')!;
    expect(sel.querySelectorAll('option').map(o => o.textContent)).toEqual([
      T('choose'),
      'Stekker zolder (nieuw)',
      'Ander',
    ]);
    expect(sel.value).toBe('new');
    press(box, T('next'));
    expect(w.bodies).toEqual([
      ['check', { from: 'wm' }],
      ['check', { from: 'wm', to: 'new' }],
    ]);
    const names = { old: 'Wasmachine', new: 'Stekker zolder', w: 12 };
    expect(lines(boxOf(w))).toEqual([
      T('title', names),
      T('moves'),
      T('now', names),
      T('own_flows', names),
      T('no_undo', names),
      T('m_data', { old: 'Wasmachine', when: 'di 22-12 11:30' }),
    ]);
    // Nothing is done before "Ja".
    press(boxOf(w), T('no'));
    expect(w.s.page.document.body.querySelectorAll('.swap-box')).toEqual([]);
    expect(w.bodies.some(([k]) => k === 'do')).toBe(false);
  });

  // 0.7.8: the owner looked for the old plug in the wrong room, and for the
  // plug of the battery in the list of plugs.
  it('one button on top: first which one was replaced, then by what', () => {
    const w = open(
      {
        stale: [{ id: 'tv', name: 'TV', since: 0, why: 'quiet' }],
        views: [
          view('wm', 'Wasmachine'),
          view('tv', 'TV'),
          { ...(view('net', 'Net erbij') as object), fresh: true },
        ],
      },
      NOW,
      'plugs'
    );
    const top = w.s.byId('applSwap');
    press(top, T('any_go'));
    const sel = (): FakeEl => boxOf(w).querySelector('select')!;
    expect(
      sel()
        .querySelectorAll('option')
        .map(o => read(o.textContent))
    ).toEqual([
      T('choose_old'),
      `TV · ${T('any_stale')}`,
      `Accu stekker · ${T('task_battery')}, ${T('task_solar')}`,
      `P1 meter · ${T('task_grid')}`,
      'Wasmachine',
    ]);
    press(boxOf(w), T('on'));
    expect(lines(boxOf(w))).toContain(T('choose_old_first'));
    expect(w.bodies).toEqual([]);
    sel().value = 'ac';
    w.answer.list = [{ id: 'new', name: 'Stekker zolder', hint: true }];
    press(boxOf(w), T('on'));
    expect(w.bodies).toEqual([['check', { from: 'ac' }]]);
    press(boxOf(w), T('next'));
    expect(w.bodies.at(-1)).toEqual(['check', { from: 'ac', to: 'new' }]);
    expect(top.querySelectorAll('.swap-box')).toHaveLength(1);
  });

  it('at a new plug: what it replaced, instead of "Opnemen"', () => {
    const w = open();
    const adv = w.s.byId('applAdvice');
    expect(read(adv.textContent)).toContain(T('any_unrec'));
    press(adv, T('any_new'));
    expect(boxOf(w).querySelector('label')!.textContent).toContain(
      T('pick_old_new', { new: 'Stekker zolder' })
    );
    boxOf(w).querySelector('select')!.value = 'wm';
    w.answer.check = answerOf({ records: true });
    press(boxOf(w), T('on'));
    expect(w.bodies).toEqual([['check', { from: 'wm', to: 'new' }]]);
    expect(lines(boxOf(w))).toContain(T('records', { new: 'Stekker zolder' }));
  });

  it('at a new plug with a likely old one: another one can be chosen too', () => {
    const w = open({
      plugHints: [{ id: 'new', oldId: 'wm', oldName: 'Wasmachine' }],
    });
    const adv = w.s.byId('applAdvice');
    expect(read(adv.textContent)).toContain(T('next'));
    press(adv, T('any_new'));
    expect(adv.querySelectorAll('.swap-box')).toHaveLength(1);
    boxOf(w).querySelector('select')!.value = 'tv';
    press(boxOf(w), T('on'));
    expect(w.bodies).toEqual([['check', { from: 'tv', to: 'new' }]]);
  });

  it('the meters that come later are in the open question, and the choice stays', () => {
    const w = open({}, NOW, 'plugs');
    const meters = w.s.api['POST /devices/replace/check']!;
    w.s.api['POST /devices/replace/check'] = data =>
      (data as Body).from ? meters(data) : { ok: true, meters: [] };
    w.s.page.swapMetersLoad(w.s.homey);
    press(w.s.byId('applSwap'), T('any_go'));
    const names = (): string[] =>
      boxOf(w)
        .querySelectorAll('option')
        .map(o => read(o.textContent).split(' · ')[0]!);
    expect(names()).toEqual([T('choose_old'), 'TV', 'Wasmachine']);
    boxOf(w).querySelector('select')!.value = 'wm';
    w.s.api['POST /devices/replace/check'] = meters;
    w.s.page.swapMetersLoad(w.s.homey);
    expect(names()).toEqual([
      T('choose_old'),
      'Accu stekker',
      'P1 meter',
      'TV',
      'Wasmachine',
    ]);
    const sel = boxOf(w).querySelector('select')!;
    expect(sel.value).toBe('wm');
    // The same list again: not drawn anew.
    w.s.page.swapMetersLoad(w.s.homey);
    expect(boxOf(w).querySelector('select')).toBe(sel);
  });

  it.each(['settings.appl.unrec_button', 'settings.devshow.hide'])(
    'the question goes along with its row (%s)',
    key => {
      const w = open();
      const adv = w.s.byId('applAdvice');
      press(adv, T('any_new'));
      expect(w.s.page.swapOpen).toBeTruthy();
      const row = w.s.byId('applNew');
      press(row, nl(key));
      expect(w.s.page.swapOpen).toBeNull();
    }
  );

  it('a plug that was recorded before is not its own predecessor', () => {
    const w = open({ views: [view('new', 'Stekker zolder')] });
    w.s.api['POST /devices/replace/check'] = () => ({ ok: true, meters: [] });
    w.s.page.swapMetersLoad(w.s.homey);
    w.s.page.renderAppliances(w.s.homey);
    expect(w.s.byId('applAdvice').textContent).not.toContain(T('any_new'));
  });

  it('nothing that could be replaced: no button and no word of it', () => {
    const w = open({ views: [] });
    w.s.api['POST /devices/replace/check'] = () => ({ ok: true, meters: [] });
    w.s.page.showTab(w.s.homey, 'overview');
    w.s.page.showTab(w.s.homey, 'appliances');
    expect(w.s.byId('applSwap').textContent).toBe('');
    expect(w.s.byId('applAdvice').textContent).not.toContain(T('any_new'));
  });

  it('pulled out a moment ago: from when it may be replaced', () => {
    const w = open({
      plugHints: [{ id: 'new', oldId: 'wm', oldName: 'Wasmachine' }],
    });
    w.answer.check = answerOf({
      ok: false,
      blocks: ['old_alive'],
      old: {
        id: 'wm',
        name: 'Wasmachine',
        state: 'alive',
        lastMs: NOW - 4 * 60_000,
        freeMs: NOW + 6 * 60_000 - 20_000,
      },
    });
    press(w.s.byId('applAdvice'), T('next'));
    expect(lines(boxOf(w))).toContain(
      T('b_old_just', { old: 'Wasmachine', at: '11:56', free: '12:06' })
    );
  });

  it('nothing chosen, or nothing to choose from: says so', () => {
    const w = open();
    w.answer.list = [{ id: 'x', name: 'Ander', hint: false }];
    startAt(w, 'Wasmachine');
    press(boxOf(w), T('next'));
    expect(lines(boxOf(w))).toContain(T('choose_first'));
    expect(w.bodies).toHaveLength(1);
    w.answer.list = [];
    startAt(w, 'TV');
    expect(lines(boxOf(w))).toEqual([T('pick_none', { old: 'TV' })]);
  });

  it('at a new plug that came after one that stopped, both are known', () => {
    const w = open({
      plugHints: [{ id: 'new', oldId: 'wm', oldName: 'Wasmachine' }],
    });
    const adv = w.s.byId('applAdvice');
    press(adv, T('next'));
    expect(w.bodies).toEqual([['check', { from: 'wm', to: 'new' }]]);
    expect(adv.querySelectorAll('.swap-box')).toHaveLength(1);
  });

  it('a line per thing, the settings together, and in bold that it steers', () => {
    const w = open();
    const moves: ReplaceMove[] = [
      { k: 'data', untilS: CUT },
      { k: 'learned', n: 14 },
      { k: 'role', role: 'shift', noAdvice: true },
      { k: 'behind', name: 'TV' },
      { k: 'kids', n: 2 },
      { k: 'lamp' },
      { k: 'group' },
      { k: 'task', task: 'battery' },
      { k: 'plane', name: 'Dak' },
      { k: 'planned' },
      { k: 'away' },
      { k: 'flows' },
    ];
    w.answer.check = answerOf({
      moves,
      steers: true,
      warns: ['battery_still', 'no_counters'],
      otherW: 2300,
    });
    w.answer.list = [{ id: 'new', name: 'Stekker zolder', hint: true }];
    startAt(w, 'Wasmachine');
    press(boxOf(w), T('next'));
    const box = boxOf(w);
    expect(box.querySelectorAll('li').map(x => read(x.textContent))).toEqual(
      [
        T('m_data', { old: 'Wasmachine', when: 'di 22-12 11:30' }),
        T('m_learned', { n: 14 }),
        T('m_settings', {
          list: [
            T('role_shift'),
            T('no_advice'),
            T('behind', { name: 'TV' }),
            T('kids', { n: 2 }),
          ].join(', '),
        }),
        T('m_lamp'),
        T('m_group'),
        T('m_task', { task: T('task_battery') }),
        T('m_plane', { name: 'Dak' }),
        T('m_planned'),
        T('m_away'),
        T('m_flows'),
      ].map(read)
    );
    expect(box.querySelector('b')!.textContent).toBe(T('steers'));
    const said = lines(box);
    expect(said).toContain(
      T('now_battery', { new: 'Stekker zolder', w: 12, other: '2.300' })
    );
    expect(said).toContain(T('w_battery_still'));
    expect(said).toContain(T('w_no_counters', { new: 'Stekker zolder' }));
  });

  it('a refusal is one sentence per reason, and can be tried again', () => {
    const w = open({
      plugHints: [{ id: 'new', oldId: 'wm', oldName: 'Wasmachine' }],
    });
    w.answer.check = answerOf({
      ok: false,
      blocks: ['old_alive', 'battery_differs'],
      otherW: 2300,
    });
    press(w.s.byId('applAdvice'), T('next'));
    expect(lines(boxOf(w))).toEqual([
      T('title', { old: 'Wasmachine', new: 'Stekker zolder' }),
      T('b_old_alive', { old: 'Wasmachine' }),
      T('b_battery_differs', { new: 'Stekker zolder', w: 12, other: '2.300' }),
    ]);
    expect(
      boxOf(w)
        .querySelectorAll('button')
        .map(b => b.textContent)
    ).toEqual([T('again'), T('other'), T('no')]);
    w.answer.check = answerOf();
    press(boxOf(w), T('again'));
    expect(lines(boxOf(w))).toContain(T('moves'));
  });

  it('refused because of the new one: another can be chosen', () => {
    const w = open();
    w.answer.list = [
      { id: 'x', name: 'Magnetron', hint: false },
      { id: 'new', name: 'Stekker zolder', hint: false },
    ];
    w.answer.check = answerOf({ ok: false, blocks: ['both_measured'] });
    startAt(w, 'Wasmachine');
    boxOf(w).querySelector('select')!.value = 'x';
    press(boxOf(w), T('next'));
    // First what is likely: it is the plug of another appliance.
    expect(lines(boxOf(w))[1]).toMatch(
      /hoort dus waarschijnlijk bij een ander apparaat; kies dan een ander/
    );
    press(boxOf(w), T('other'));
    expect(boxOf(w).querySelectorAll('option')).toHaveLength(3);
    boxOf(w).querySelector('select')!.value = 'new';
    w.answer.check = answerOf();
    press(boxOf(w), T('next'));
    expect(w.bodies.at(-1)).toEqual(['check', { from: 'wm', to: 'new' }]);
    // Not when only the old one is in the way.
    for (const b of ['old_alive', 'busy', 'old_battery']) {
      w.answer.check = answerOf({ ok: false, blocks: [b] });
      startAt(w, 'TV');
      boxOf(w).querySelector('select')!.value = 'x';
      press(boxOf(w), T('next'));
      expect(
        boxOf(w)
          .querySelectorAll('button')
          .map(x => x.textContent),
        b
      ).toEqual([T('again'), T('no')]);
    }
  });

  it('a quiet plug of the battery: nobody can switch it on', () => {
    const w = open({
      plugHints: [{ id: 'new', oldId: 'wm', oldName: 'Wasmachine' }],
    });
    const said = (moves: ReplaceMove[]): string => {
      w.answer.check = answerOf({ ok: false, blocks: ['new_quiet'], moves });
      press(w.s.byId('applAdvice'), T('next'));
      const text = lines(boxOf(w))[1]!;
      press(boxOf(w), T('no'));
      return text;
    };
    const names = { new: 'Stekker zolder' };
    expect(said([{ k: 'task', task: 'battery' }])).toBe(
      T('b_new_quiet_battery', names)
    );
    expect(said([{ k: 'task', task: 'grid' }])).toBe(T('b_new_quiet', names));
  });

  it('a grid meter that cannot be compared now: no "that fits"', () => {
    const w = open({
      plugHints: [{ id: 'new', oldId: 'wm', oldName: 'Wasmachine' }],
    });
    w.answer.check = answerOf({
      moves: [{ k: 'task', task: 'grid' }],
      warns: ['grid_still'],
      new: { id: 'new', name: 'Stekker zolder', w: 0 },
      otherW: 150,
    });
    press(w.s.byId('applAdvice'), T('next'));
    const said = lines(boxOf(w));
    expect(said).toContain(T('now', { new: 'Stekker zolder', w: 0 }));
    expect(said).toContain(T('w_grid_still', { other: 150 }));
    expect(said.join()).not.toContain('Dat past bij elkaar');
  });

  it('first save what is changed on this tab', () => {
    const w = open();
    w.s.page.dirtyTab = 'appliances';
    startAt(w, 'Wasmachine');
    expect(lines(boxOf(w))).toEqual([T('unsaved')]);
    expect(w.bodies).toEqual([]);
  });
});

/** The ids that were brought into view, in order. */
function watchViews(w: World): string[] {
  const seen: string[] = [];
  const { document } = w.s.page;
  const real = document.getElementById as (id: string) => FakeEl | null;
  document.getElementById = (id: string): FakeEl | null => {
    const x = real(id) as (FakeEl & { scrollIntoView?: unknown }) | null;
    if (x) x.scrollIntoView = (): void => void seen.push(id);
    return x;
  };
  return seen;
}

describe('after “Ja, vervangen”', () => {
  const sure = (over: Record<string, unknown> = {}): World => {
    const w = open({
      plugHints: [{ id: 'new', oldId: 'wm', oldName: 'Wasmachine' }],
      ...over,
    });
    press(w.s.byId('applAdvice'), T('next'));
    return w;
  };
  const names = { old: 'Wasmachine', new: 'Stekker zolder' };

  it('does what was confirmed, says so, and reads everything again', () => {
    const w = sure();
    w.s.page.srcView = { current: {} };
    w.s.page.recOptions = [];
    w.s.asked.length = 0;
    const seen = watchViews(w);
    press(boxOf(w), T('yes'));
    expect(w.bodies.at(-1)).toEqual([
      'do',
      { from: 'wm', to: 'new', code: 'c1' },
    ]);
    expect(w.s.byId('applReplaced').textContent).toBe(T('done', names));
    // It stands on top of the tab: brought into view.
    expect(seen).toEqual(['applReplaced']);
    expect(w.s.asked).toContain('GET /appliances');
    // The other tabs still knew the old plug.
    expect(w.s.page.srcView).toBeNull();
    expect(w.s.page.recOptions).toBeNull();
    expect(w.s.page.document.body.querySelectorAll('.swap-box')).toEqual([]);
    // Back on the tab later: no longer said.
    w.s.page.showTab(w.s.homey, 'help');
    w.s.page.showTab(w.s.homey, 'appliances');
    expect(w.s.page.document.getElementById('applReplaced')).toBeNull();
  });

  // 0.7.0: "Vervangen door…" stands on Instellen, Apparaten en lampen now. The
  // answer was drawn there and wiped again by the list of plugs.
  it('Instellen, Apparaten en lampen: says it on top of the sheet it was asked on', () => {
    const w = open({}, NOW, 'plugs');
    w.answer.list = [{ id: 'new', name: 'Stekker zolder', hint: true }];
    startAt(w, 'Wasmachine');
    press(boxOf(w), T('next'));
    const seen = watchViews(w);
    press(boxOf(w), T('yes'));
    const said = w.s.byId('applReplaced');
    expect(said.textContent).toBe(T('done', names));
    expect(seen).toEqual(['applReplaced']);
    // In sight: on this sheet, and not inside something that may be folded.
    let up: FakeEl | null = said;
    while (up && up.id !== 'tab-plugs') {
      expect(up.tagName).not.toBe('DETAILS');
      up = up.parent;
    }
    expect(up?.id).toBe('tab-plugs');
    // The list under it is drawn as always.
    expect(w.s.byId('applDevices').textContent).toContain('Wasmachine');
    // Once: on Inzicht, Apparaten it is not said again, nor here later.
    w.s.page.showTab(w.s.homey, 'appliances');
    expect(w.s.page.document.getElementById('applReplaced')).toBeNull();
    w.s.page.showTab(w.s.homey, 'plugs');
    expect(w.s.page.document.getElementById('applReplaced')).toBeNull();
  });

  it.each(['plugs', 'appliances'])(
    'not finished: the button for it stands on %s, once',
    sheet => {
      const replacing = {
        from: 'wm',
        to: 'new',
        fromName: 'Wasmachine',
        toName: 'Stekker zolder',
      };
      const w = open({ replacing }, NOW, sheet);
      const all = (): FakeEl[] =>
        (w.s.page.document.body.querySelectorAll('.info') as FakeEl[]).filter(
          x => x.id === 'applReplacing'
        );
      expect(all()).toHaveLength(1);
      // Drawn again (a choice in the list): still there, still once.
      w.s.page.renderAppliances(w.s.homey);
      expect(all()).toHaveLength(1);
      press(all()[0]!, T('finish'));
      expect(w.bodies).toEqual([['do', { from: 'wm', to: 'new', code: '' }]]);
    }
  );

  it('the list changed meanwhile: it asks again, with the new code', () => {
    const w = sure();
    w.answer.do = answerOf({ ok: false, state: 'changed', code: 'c2' });
    press(boxOf(w), T('yes'));
    expect(lines(boxOf(w))).toContain(T('changed'));
    w.answer.do = { ok: true, state: 'done' };
    press(boxOf(w), T('yes'));
    expect(w.bodies.at(-1)![1].code).toBe('c2');
  });

  it.each(['waiting', 'none'])('%s: nothing has changed, try again', state => {
    const w = sure();
    w.answer.do = { ok: false, state };
    press(boxOf(w), T('yes'));
    expect(lines(boxOf(w))).toEqual([T(state)]);
    press(boxOf(w), T('again'));
    expect(lines(boxOf(w))).toContain(T('moves'));
  });

  it('refused after all: the reason', () => {
    const w = sure();
    w.answer.do = answerOf({ ok: false, blocks: ['old_alive'] });
    press(boxOf(w), T('yes'));
    expect(lines(boxOf(w))).toContain(T('b_old_alive', names));
  });

  it('not everything has moved: it stays on top until it is finished', () => {
    const replacing = {
      from: 'wm',
      to: 'new',
      fromName: 'Wasmachine',
      toName: 'Stekker zolder',
    };
    const w = open({ replacing });
    const card = w.s.byId('applReplacing');
    expect(read(card.textContent)).toContain(T('open', names));
    expect(read(card.textContent)).toContain(T('part'));
    press(card, T('finish'));
    // Finished without a new question: it was confirmed already.
    expect(w.bodies).toEqual([['do', { from: 'wm', to: 'new', code: '' }]]);
  });

  it('trying again finishes it; it is not judged as a new request', () => {
    const w = open({
      replacing: {
        from: 'wm',
        to: 'new',
        fromName: 'Wasmachine',
        toName: 'Stekker zolder',
      },
    });
    // The app was busy; and a choice on another card is not saved yet.
    w.answer.do = { ok: false, state: 'waiting' };
    press(w.s.byId('applReplacing'), T('finish'));
    expect(lines(boxOf(w))).toEqual([T('waiting')]);
    w.s.page.dirtyTab = 'appliances';
    press(boxOf(w), T('again'));
    expect(lines(boxOf(w))).toEqual([T('unsaved')]);
    w.s.page.dirtyTab = null;
    w.answer.do = { ok: true, state: 'done' };
    press(boxOf(w), T('again'));
    expect(w.bodies.map(([k, b]) => [k, b.code])).toEqual([
      ['do', ''],
      ['do', ''],
    ]);
    // It was finished by itself meanwhile: read again, no refusal.
    const x = open({
      replacing: {
        from: 'wm',
        to: 'new',
        fromName: 'Wasmachine',
        toName: 'Stekker zolder',
      },
    });
    x.answer.do = answerOf({ ok: false, blocks: ['old_unknown'] });
    x.s.asked.length = 0;
    press(x.s.byId('applReplacing'), T('finish'));
    expect(x.s.asked).toContain('GET /appliances');
    expect(x.s.page.document.body.querySelectorAll('.swap-box')).toEqual([]);
  });

  it('says that the old plug may leave Homey, when it is still there', () => {
    const w = sure();
    w.answer.do = { ok: true, state: 'done', paired: true };
    press(boxOf(w), T('yes'));
    expect(read(w.s.byId('applReplaced').textContent)).toBe(
      `${T('done', names)} ${T('done_old', names)}`
    );
  });

  it('no answer from the app: it may be busy, so the page looks how it ended', () => {
    const w = sure();
    delete w.s.api['POST /devices/replace'];
    let last: unknown = null;
    const ask = w.s.api['POST /devices/replace/check']!;
    w.s.api['POST /devices/replace/check'] = data =>
      (data as Body).from ? ask(data) : { ok: true, meters: [], last };
    press(boxOf(w), T('yes'));
    expect(lines(boxOf(w))[0]).toBe(T('no_answer'));
    expect(lines(boxOf(w))[1]).toContain('App Not Ready');
    expect(w.s.page.document.getElementById('applReplaced')).toBeNull();
    // Nothing to press meanwhile: a new check would find an unknown plug.
    expect(boxOf(w).querySelectorAll('button')).toEqual([]);
    w.s.timeouts();
    expect(lines(boxOf(w))[0]).toBe(T('no_answer'));
    // Another one than was asked says nothing.
    last = { from: 'x', to: 'new', atS: 5, state: 'done', paired: false };
    w.s.timeouts();
    expect(lines(boxOf(w))[0]).toBe(T('no_answer'));
    last = { from: 'wm', to: 'new', atS: 6, state: 'done', paired: false };
    w.s.timeouts();
    expect(w.s.byId('applReplaced').textContent).toBe(T('done', names));
    expect(w.bodies.filter(([k]) => k === 'check')).toHaveLength(1);
  });

  it('and still no answer after a while: it says so, and reads the list again', () => {
    const w = sure();
    delete w.s.api['POST /devices/replace'];
    press(boxOf(w), T('yes'));
    w.s.asked.length = 0;
    for (let i = 0; i < 12; i++) w.s.timeouts();
    expect(w.s.byId('applReplaced').textContent).toBe(T('lost', names));
    expect(w.s.asked).toContain('GET /appliances');
    // The replacement that was there before is not this one.
    const x = open({
      plugHints: [{ id: 'new', oldId: 'wm', oldName: 'Wasmachine' }],
    });
    x.s.page.swapLast = { from: 'wm', to: 'new', atS: 6, state: 'done' };
    press(x.s.byId('applAdvice'), T('next'));
    x.s.api['POST /devices/replace/check'] = () => ({
      ok: true,
      meters: [],
      last: { from: 'wm', to: 'new', atS: 6, state: 'done', paired: false },
    });
    delete x.s.api['POST /devices/replace'];
    press(boxOf(x), T('yes'));
    x.s.timeouts();
    expect(lines(boxOf(x))[0]).toBe(T('no_answer'));
  });
});

describe('where it can be found', () => {
  it('under a plug that stopped as a button, at the others as a link', () => {
    const w = open({
      stale: [
        {
          id: 'wm',
          name: 'Wasmachine',
          since: NOW - 1e8,
          why: 'quiet',
          important: false,
        },
      ],
    });
    const of = (name: string): FakeEl =>
      w.s
        .byId('applDevices')
        .querySelectorAll('button')
        .find(b => b.attrs['aria-label'] === `${T('button')}: ${name}`)!;
    expect(of('Wasmachine').className.split(' ')).toContain('btn');
    expect(of('TV').className.split(' ')).toContain('dv-link');
    for (const b of [of('Wasmachine'), of('TV')]) {
      expect(b.className.split(' ')).toContain('hy-nostyle');
    }
  });

  it('the meters with a task, which are not in the list of plugs', () => {
    const w = open();
    const box = w.s.byId('applMeters');
    expect(read(box.textContent)).toContain(`P1 meter${T('task_grid')}`);
    expect(read(box.textContent)).toContain(
      `Accu stekker${T('task_battery')}, ${T('task_solar')}`
    );
    w.answer.list = [{ id: 'new', name: 'Nieuw', hint: false }];
    startAt(w, 'P1 meter');
    expect(box.querySelectorAll('.swap-box')).toHaveLength(1);
    expect(w.bodies).toEqual([['check', { from: 'p1' }]]);
  });

  it('Instellen, Opnemen: a plug that is gone gets the same question, a battery the merge', () => {
    const w = open();
    const orphan = (id: string, name: string, battery: boolean) => ({
      deviceId: id,
      deviceName: name,
      signals: 1,
      firstSeen: 1,
      lastSeen: 2,
      capabilities: ['measure_power'],
      inHomey: false,
      suggestedTarget: null,
      battery,
    });
    w.s.page.recOptions = [];
    w.s.page.recOrphans = [
      orphan('wm', 'Wasmachine', false),
      orphan('b', 'Oude accu', true),
    ];
    w.s.page.renderOrphans(w.s.homey);
    const cards = w.s.byId('recOrphans').querySelectorAll('.device');
    const buttons = (c: FakeEl): string[] =>
      c.querySelectorAll('button').map(b => b.textContent);
    expect(buttons(cards[0]!)).toEqual([T('button')]);
    expect(buttons(cards[1]!)).toContain(nl('settings.record.merge_button'));
    expect(buttons(cards[1]!)).not.toContain(T('button'));
    // 0.7.2: still in Homey, only not shared with the app: nothing to merge.
    w.s.page.recOrphans = [
      { ...orphan('wm', 'Wasmachine', false), hidden: true },
      { ...orphan('b', 'Accu', true), hidden: true },
    ];
    w.s.page.renderOrphans(w.s.homey);
    const shown = w.s.byId('recOrphans').querySelectorAll('.device');
    for (const c of shown) {
      expect(buttons(c)).toEqual([]);
      expect(c.querySelectorAll('select')).toEqual([]);
      const text = read(c.textContent);
      expect(text).toContain(nl('settings.share.not'));
      expect(text).toContain(nl('settings.share.kept'));
      expect(text).not.toContain(nl('settings.record.merge_gone'));
    }
    expect(shown).toHaveLength(2);
  });

  // 0.7.2
  it('a meter that is only not shared with the app is not replaced', () => {
    const w = open({
      meters: [{ id: 'x', name: 'P1 zolder', tasks: ['grid'], hidden: true }],
    });
    const box = w.s.byId('applMeters');
    expect(box.querySelectorAll('button')).toHaveLength(2);
    const row = box.querySelectorAll('.unrec-row')[2]!;
    expect(read(row.textContent)).toBe(
      `P1 zolder${T('task_grid')}${nl('settings.share.not_do')}`
    );
  });
});

describe('on the other tabs', () => {
  it('Instellen, Opnemen: the answer in view, and the way to "Afmaken"', () => {
    const w = open();
    w.s.page.recOptions = [];
    w.s.page.recOrphans = [
      {
        deviceId: 'wm',
        deviceName: 'Wasmachine',
        signals: 1,
        firstSeen: 1,
        lastSeen: 2,
        capabilities: ['measure_power'],
        inHomey: false,
        suggestedTarget: null,
        battery: false,
      },
    ];
    w.s.api['GET /recorder/devices'] = () => [];
    w.s.api['GET /recorder/orphans'] = () => [];
    w.s.page.activeTab = 'record';
    w.s.page.renderOrphans(w.s.homey);
    w.answer.list = [{ id: 'new', name: 'Stekker zolder', hint: true }];
    w.answer.do = { ok: true, state: 'part' };
    press(w.s.byId('recOrphans'), T('button'));
    const box = w.s.byId('recOrphans').querySelector('.swap-box')!;
    press(box, T('next'));
    const seen = watchViews(w);
    press(box, T('yes'));
    const node = w.s.byId('recMergeResult');
    expect(read(node.textContent)).toContain(T('part_record'));
    expect(seen).toEqual(['recMergeResult']);
    expect(node.querySelector('button')!.getAttribute('data-go')).toBe('plugs');
  });

  it('Instellen, Meters en zon: a replaced meter is not chosen there', () => {
    const w = open();
    w.s.page.srcView = {
      current: {},
      candidates: {},
      meters: {},
      batteries: [],
    };
    w.s.page.srcCurrent = {};
    w.s.page.renderSources(w.s.homey);
    const line = w.s.byId('srcSwap');
    expect(read(line.textContent)).toContain(nl('settings.sources.replaced'));
    expect(line.querySelector('button')!.getAttribute('data-go')).toBe('plugs');
  });

  it('a meter with a task that stopped says since when', () => {
    const w = open({
      stale: [
        {
          id: 'p1',
          name: 'P1 meter',
          since: NOW - 1e8,
          why: 'quiet',
          important: true,
        },
      ],
    });
    const box = w.s.byId('applMeters');
    expect(box.querySelectorAll('.dv-stale')).toHaveLength(1);
    expect(read(box.textContent)).toContain('Geeft sinds');
  });
});

describe('the texts', () => {
  const texts = (lang: string) =>
    (
      JSON.parse(
        readFileSync(path.join(__dirname, `../../locales/${lang}.json`), 'utf8')
      ) as { settings: { replace: Record<string, string> } }
    ).settings.replace;

  it('there is one for every refusal, warning, task and line', () => {
    const blocks: Record<ReplaceBlock, true> = {
      same: true,
      busy: true,
      old_unknown: true,
      old_battery: true,
      old_alive: true,
      old_hidden: true,
      old_unsure: true,
      new_gone: true,
      new_away: true,
      new_own: true,
      new_role: true,
      new_no_power: true,
      new_no_fit: true,
      new_no_value: true,
      new_quiet: true,
      both_measured: true,
      battery_differs: true,
      grid_differs: true,
    };
    const warns: Record<ReplaceWarn, true> = {
      battery_still: true,
      grid_still: true,
      no_counters: true,
    };
    const tasks: Record<ReplaceTask, true> = {
      grid: true,
      grid_backup: true,
      battery: true,
      solar: true,
      price: true,
      forecast: true,
      temperature: true,
      switch: true,
    };
    const want = [
      ...Object.keys(blocks).map(b => `b_${b}`),
      ...Object.keys(tasks).map(t => `task_${t}`),
      ...Object.keys(warns).map(x => `w_${x}`),
      'b_new_quiet_battery',
      ...['lamp', 'group', 'planned', 'away', 'flows'].map(m => `m_${m}`),
    ];
    for (const lang of ['nl', 'en']) {
      const have = texts(lang);
      for (const k of want) expect(have[k], `${lang} ${k}`).toBeTruthy();
      // The same names to fill in, in both languages.
      for (const [k, v] of Object.entries(have)) {
        const of = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
        expect(of(v), k).toEqual(of(texts('nl')[k]!));
      }
    }
    expect(typeof checkReplace).toBe('function');
  });
});
