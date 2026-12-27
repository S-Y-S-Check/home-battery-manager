import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { liveBlockText } from '../../lib/ems/battery-set-read';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import {
  nl,
  openSettings,
  said,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.5.6: the page for more than one battery. With one separate
 * battery the plan run gives no `status.batteries` and the page shows
 * nothing new, except one closed line on tab Instellingen. With a second
 * battery or a Master: the list with the tick and the kind (0.7.0: with a
 * button of its own, asked first), per battery what it does and would do on
 * tabs Overzicht, Accu and Sturing en schema, and the one sentence why Live
 * is refused.
 */

const root = path.join(__dirname, '../..');
const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
const locale = (lang: string): Record<string, string> =>
  (
    JSON.parse(
      readFileSync(path.join(root, `locales/${lang}.json`), 'utf8')
    ) as { settings: { batteries: Record<string, string> } }
  ).settings.batteries;

const NBSP = String.fromCharCode(160);
const plain = (s: string): string => s.split(NBSP).join(' ');
const mb = (k: string): string => nl('settings.batteries.' + k);
const text = (e: FakeEl): string => plain(e.textContent);

type Confirm = (
  text: string,
  icon: string,
  done: (e: null, yes: boolean) => void
) => void;
function answer(s: SettingsPage, yes: boolean): string[] {
  const asked: string[] = [];
  (s.homey as { confirm: Confirm }).confirm = (q, _icon, done) => {
    asked.push(plain(q));
    done(null, yes);
  };
  return asked;
}

interface Item {
  id: string;
  name: string;
  use: boolean;
  stack: number;
  capKwh: number | null;
  chargeW: number | null;
  dischargeW: number | null;
  available: boolean;
  socPct: number | null;
}
const item = (id: string, name: string, more: Partial<Item> = {}): Item => ({
  id,
  name,
  use: true,
  stack: 1,
  capKwh: null,
  chargeW: null,
  dischargeW: null,
  available: true,
  socPct: 62,
  ...more,
});
const pageOf = (list: object[], view: object | null = null): object => ({
  ok: true,
  stackMax: 3,
  base: { capKwh: 7.2, chargeW: 2400, dischargeW: 800 },
  fields: {
    capKwh: { min: 0.5, max: 100 },
    chargeW: { min: 100, max: 20000 },
    dischargeW: { min: 100, max: 20000 },
  },
  list,
  view,
  live: { ok: true, why: null },
});

/** status.batteries with two in use, as the plan run gives it. */
const SET = {
  at: 1797681600000,
  set: true,
  paired: 2,
  inUse: 2,
  devices: 2,
  totals: {
    capKwh: 14.4,
    chargeW: 4800,
    dischargeW: 1900,
    selfChargeW: 2400,
    selfDischargeW: 800,
    socPct: 60,
    minSocPct: 10,
    maxSocPct: 100,
    acW: 1237,
  },
  list: [
    {
      id: 'a',
      name: 'Accu 1',
      use: true,
      stack: 1,
      capKwh: 7.2,
      chargeW: 2400,
      dischargeW: 1100,
      socPct: 80,
      acW: 37,
      mode: 'self',
      targetW: 0,
      available: true,
      paper: { kind: 'self', watts: 0, why: 'lead' },
    },
    {
      id: 'b',
      name: 'Accu 2',
      use: true,
      stack: 1,
      capKwh: 7.2,
      chargeW: 2400,
      dischargeW: 800,
      socPct: 40,
      acW: 1200,
      mode: 'self',
      targetW: 0,
      available: true,
      paper: { kind: 'power', watts: 1200, why: 'share' },
    },
  ],
  leadId: 'a',
  restW: 0,
  sure: true,
  live: { ok: false, why: 'many' },
  notes: ['eval_not_yet', 'self_one'],
};
/** One of the two in use: no set, the plan counts one battery. */
const ONE_OF_TWO = {
  ...SET,
  set: false,
  inUse: 1,
  devices: 1,
  list: [
    { ...SET.list[0], paper: null },
    { ...SET.list[1], use: false, paper: null },
  ],
  leadId: null,
  live: { ok: true, why: null },
  notes: [],
};
const MASTER = {
  ...SET,
  paired: 1,
  inUse: 1,
  devices: 3,
  totals: { ...SET.totals, capKwh: 21.6 },
  list: [{ ...SET.list[0], stack: 3, capKwh: 21.6, paper: null }],
  live: { ok: false, why: 'stack' },
  notes: [],
};

/** A plan run has been done: only then the batteries have been read. */
const RAN = { lastRunAt: 1797681600000, steer: { mode: 'shadow' } };

function openTab(
  batteries: object | undefined,
  opts: { status?: object | null; nested?: boolean } = {}
): SettingsPage {
  const s = openSettings({ nested: opts.nested });
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
    device: { minSocPct: 10, maxSocPct: 100 },
    solarAdvice: null,
    cold: null,
  });
  if (batteries) s.api['GET /batteries'] = () => batteries;
  if (opts.status !== null) {
    s.page.lastShadow = { status: opts.status ?? RAN };
  }
  s.page.showTab(s.homey, 'settings');
  return s;
}
const fold = (s: SettingsPage): FakeEl => s.byId('mbFold');
const open = (s: SettingsPage): FakeEl => {
  const det = fold(s);
  det.open = true;
  det.fire('toggle');
  return det;
};
const change = (s: SettingsPage, id: string, set: (f: FakeEl) => void) => {
  const f = s.byId(id);
  set(f);
  f.fire('change');
};

describe('Instellen, Accu: one closed line', () => {
  it('stands at the end of “Fijnafstelling”, closed, and asks nothing', () => {
    const s = openTab(pageOf([item('a', 'Thuisaccu')]));
    const kids = s
      .byId('psGroups')
      .children.filter((c): c is FakeEl => typeof c !== 'string');
    const at = kids.indexOf(fold(s).parent!);
    expect(at).toBeGreaterThan(0);
    // Final review 0.5.6 (page-12): "Eén keer nakijken" says three and
    // holds three cards; this line comes after the groups of the fine
    // tuning.
    const titles = kids.filter(k => k.tag === 'h3').map(k => k.textContent);
    expect(titles[1]).toBe(nl('settings.plan_settings.group_fine'));
    expect(at).toBeGreaterThan(kids.indexOf(s.byId('psFold-cold')));
    const once = kids.slice(
      kids.indexOf(kids.filter(k => k.tag === 'h3')[0]!) + 1,
      kids.indexOf(kids.filter(k => k.tag === 'h3')[1]!)
    );
    expect(once.filter(k => /\bdevice\b/.test(k.className))).toHaveLength(3);
    expect(once.some(k => k.contains(fold(s)))).toBe(false);
    for (const lang of ['nl', 'en']) {
      const t = (
        JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
          settings: { plan_settings: Record<string, string> };
        }
      ).settings.plan_settings;
      expect(String(t.intro) + String(t.once_intro)).toMatch(/drie|three/);
    }
    expect(fold(s).open).toBe(false);
    expect(text(fold(s))).toBe(mb('fold') + ' · ' + mb('sum_one'));
    expect(s.asked).not.toContain('GET /batteries');
    expect(s.byId('mbBody').textContent).toBe('');
  });

  it.each([
    ['the app on Uit', { lastRunAt: 1797681600000, steer: { mode: 'off' } }],
    ['no plan run yet', { lastRunAt: null, steer: { mode: 'shadow' } }],
    ['an empty status', {}],
  ])(
    '%s: no plan run read the batteries, so the closed line gives no verdict',
    (_name, status) => {
      // A Master with 2 Slaves is saved; "Nee: één losse accu" would be a guess.
      const s = openTab(pageOf([item('a', 'Thuisaccu', { stack: 3 })]), {
        status,
      });
      expect(text(fold(s))).toBe(mb('fold'));
      expect(s.asked).not.toContain('GET /batteries');
      open(s);
      expect(text(s.byId('mbSum'))).toBe(' · ' + mb('opt_master2'));
    }
  );

  it('one battery opened: its tick and kind, no own numbers, no total', () => {
    const s = openTab(pageOf([item('a', 'Thuisaccu')]));
    open(s);
    expect(s.asked.filter(a => a === 'GET /batteries')).toHaveLength(1);
    const body = text(s.byId('mbBody'));
    expect(body).toContain('Thuisaccu · 62 %');
    expect(body).toContain(mb('use'));
    expect(s.byId('mbUse-0').checked).toBe(true);
    expect(s.byId('mbKind-0').value).toBe('1');
    expect(
      s
        .byId('mbKind-0')
        .all()
        .map(o => o.textContent)
    ).toEqual([mb('kind_loose'), mb('opt_master1'), mb('opt_master2')]);
    expect(s.byId('mbBody').querySelector('#mbOwn-0')).toBeNull();
    expect(s.byId('mbTotal').hidden).toBe(true);
    expect(s.byId('mbLiveNote').hidden).toBe(true);
    expect(s.byId('mbOff-0').hidden).toBe(true);
  });

  it('no answer from the app: one calm line, no table and no error code', () => {
    const s = openTab(undefined);
    open(s);
    expect(s.byId('mbBody').textContent).toBe(nl('settings.data.starting'));
    s.api['GET /batteries'] = () => ({ ok: false, error: 'unavailable' });
    fold(s).fire('toggle');
    expect(s.byId('mbBody').textContent).toBe(mb('err_unavailable'));
    expect(s.byId('mbBody').querySelector('input')).toBeNull();
  });

  it('no battery paired: says so', () => {
    const s = openTab(pageOf([]));
    open(s);
    expect(s.byId('mbBody').textContent).toBe(mb('none'));
  });

  it('a list of 0.5.5 shape (no stack, no own numbers): one loose battery', () => {
    const s = openTab(
      pageOf([{ id: 'a', name: 'Thuisaccu', use: true, socPct: null }])
    );
    open(s);
    expect(s.byId('mbKind-0').value).toBe('1');
    expect(text(fold(s))).toContain(mb('sum_one'));
    // Nothing changed on screen: nothing to send.
    expect(s.byId('mbButtons').hidden).toBe(true);
    s.byId('mbSave').click();
    expect(s.asked).not.toContain('PUT /batteries');
  });

  it('two paired, one in use: summary says so; the other is "not in use"', () => {
    const s = openTab(
      pageOf([
        item('a', 'Accu 1'),
        item('b', 'Accu 2', { use: false, capKwh: 2.4, dischargeW: 800 }),
      ]),
      { status: { batteries: ONE_OF_TWO } }
    );
    expect(text(fold(s))).toBe(
      mb('fold') + ' · ' + mb('sum_paired').replace('{p}', '2')
    );
    open(s);
    expect(s.byId('mbOff-0').hidden).toBe(true);
    expect(s.byId('mbOff-1').hidden).toBe(false);
    expect(s.byId('mbOff-1').textContent).toBe(mb('not_used'));
    // Own numbers folded, with what is set in the summary line.
    const own = s.byId('mbOwn-1');
    expect(own.open).toBe(false);
    expect(text(own.querySelector('summary')!)).toBe(
      `${mb('own')} · 2,4 kWh ${mb('cap_short')}, 800 W ${mb('discharge_short')}`
    );
    expect(text(s.byId('mbOwn-0').querySelector('summary')!)).toBe(
      `${mb('own')} · ${mb('own_none')}`
    );
    expect(s.byId('mbF-capKwh-1').value).toBe('2,4');
    expect(s.byId('mbF-chargeW-1').value).toBe('');
    expect(s.byId('mbTotal').hidden).toBe(true);
  });

  it('two in use: the total the app counts with, and why Live cannot', () => {
    const s = openTab(
      pageOf(
        [item('a', 'Accu 1'), item('b', 'Accu 2', { dischargeW: 800 })],
        SET
      ),
      { status: { batteries: SET } }
    );
    expect(text(fold(s))).toBe(
      `${mb('fold')} · ${mb('count').replace('{n}', '2')}, 14,4 kWh`
    );
    open(s);
    expect(text(s.byId('mbTotal'))).toBe(
      "Zo rekent de app: 2 accu's samen, 14,4 kWh, laden tot 4.800 W, ontladen tot 1.600 W."
    );
    expect(s.byId('mbLiveNote').hidden).toBe(false);
    expect(s.byId('mbLiveNote').textContent).toBe(mb('live_many'));
  });

  it('the total follows the screen: untick one, choose Master', () => {
    const s = openTab(pageOf([item('a', 'Accu 1'), item('b', 'Accu 2')]));
    open(s);
    change(s, 'mbUse-1', f => (f.checked = false));
    expect(s.byId('mbTotal').hidden).toBe(true);
    expect(s.byId('mbLiveNote').hidden).toBe(true);
    change(s, 'mbKind-0', f => (f.value = '3'));
    expect(text(s.byId('mbTotal'))).toBe(
      'Zo rekent de app: 21,6 kWh, laden tot 7.200 W, ontladen tot 2.400 W.'
    );
    expect(text(s.byId('mbKindHelp-0'))).toBe(
      mb('kind_help').replace('{n}', '3')
    );
    expect(s.byId('mbLiveNote').textContent).toBe(mb('live_stack'));
    change(s, 'mbUse-0', f => (f.checked = false));
    expect(s.byId('mbTotal').textContent).toBe(mb('one_needed'));
  });
});

describe('Instellen, Accu: saving the batteries', () => {
  const two = (): object[] => [
    item('a', 'Accu 1'),
    item('b', 'Accu 2', { use: false }),
  ];
  function world(yes: boolean): {
    s: SettingsPage;
    asked: string[];
    put: unknown[];
  } {
    const s = openTab(pageOf(two()), { nested: true });
    const put: unknown[] = [];
    s.api['PUT /batteries'] = body => {
      put.push(body);
      const byId = (body as { byId: Record<string, Partial<Item>> }).byId;
      return pageOf(
        two().map(b => ({ ...b, ...byId[(b as Item).id] })),
        SET
      );
    };
    open(s);
    return { s, asked: answer(s, yes), put };
  }

  // 0.7.0: which batteries, and as what, is only right as a whole: this one
  // keeps a button.
  it('a change: what is open is said, with the button that does it', () => {
    const { s } = world(true);
    expect(s.page.dirtyTab).toBeNull();
    expect(s.byId('mbButtons').hidden).toBe(true);
    change(s, 'mbUse-1', f => (f.checked = true));
    expect(s.page.dirtyTab).toBe('settings');
    expect(s.byId('mbButtons').hidden).toBe(false);
    // 0.7.0: not hidden by Eenvoudig while it is open.
    expect(s.byId('mbFold').attrs['data-needed']).toBe('1');
    expect(said(s)).toBe(mb('open'));
    expect(s.byId('ux3BarSave').textContent).toBe(mb('put'));
    // Put back by hand: nothing is open any more.
    change(s, 'mbUse-1', f => (f.checked = false));
    expect(s.page.dirtyTab).toBeNull();
    expect(said(s)).toBe('');
  });

  it('“Ongedaan maken” at the list shows what is stored', () => {
    const { s, put } = world(true);
    change(s, 'mbUse-1', f => (f.checked = true));
    s.byId('mbUndo').click();
    expect(s.byId('mbUse-1').checked).toBe(false);
    expect(s.page.dirtyTab).toBeNull();
    expect(put).toEqual([]);
  });

  it('taking a second battery into use asks first; yes sends them all', () => {
    const { s, asked, put } = world(true);
    change(s, 'mbUse-1', f => (f.checked = true));
    s.byId('mbSave').click();
    expect(asked).toEqual([mb('ask_many').replace('{n}', '2')]);
    expect(put).toEqual([
      {
        byId: {
          a: {
            use: true,
            stack: 1,
            capKwh: null,
            chargeW: null,
            dischargeW: null,
          },
          b: {
            use: true,
            stack: 1,
            capKwh: null,
            chargeW: null,
            dischargeW: null,
          },
        },
      },
    ]);
    // The numbers of the sheet are not touched; the fold shows the new state.
    expect(s.settings.planSettings).toBeUndefined();
    expect(said(s)).toBe(mb('saved'));
    expect(s.page.dirtyTab).toBeNull();
    expect(text(fold(s))).toContain(mb('count').replace('{n}', '2'));
    expect(s.asked.filter(a => a === 'PUT /batteries')).toHaveLength(1);
    // Never to the battery itself.
    expect(s.asked).not.toContain('PUT /battery/limits');
  });

  // 0.6.0 (review): it is mostly pressed in the bar at the bottom, far from
  // the list. The question then stands in that bar.
  it('Save in the save bar: the question stands in that bar', () => {
    const { s } = world(false);
    change(s, 'mbUse-1', f => (f.checked = true));
    const bar = s.byId('ux3Bar');
    expect(bar.hidden).toBe(false);
    let where: FakeEl | null = null;
    (s.homey as { confirm: Confirm }).confirm = (_q, _icon, done) => {
      where = (s.page.document.body as FakeEl).querySelector(
        '.ask-box'
      )!.parent;
      done(null, false);
    };
    s.byId('ux3BarSave').fire('click');
    expect(where).toBe(bar);
    expect(bar.querySelector('.ask-box')).toBeNull();
  });

  it('no: nothing is sent or saved, the choice stays on screen', () => {
    const { s, asked, put } = world(false);
    change(s, 'mbUse-1', f => (f.checked = true));
    s.byId('mbSave').click();
    expect(asked).toHaveLength(1);
    expect(put).toEqual([]);
    expect(said(s)).toBe(mb('ask_no'));
    expect(s.byId('mbUse-1').checked).toBe(true);
    expect(s.page.dirtyTab).toBe('settings');
    // Its button is still there, to try again.
    expect(s.byId('ux3BarSave').hidden).toBe(false);
  });

  // 0.7.0: until 0.6.11 the whole sheet was saved with one button. Now the
  // numbers, the two limits and the batteries each go by themselves.
  describe('apart from the other things on the sheet', () => {
    /** Tick the second battery; the next questions get these answers. */
    function both(answers: boolean[]): ReturnType<typeof world> {
      const w = world(true);
      const left = answers.slice();
      w.asked.length = 0;
      (w.s.homey as { confirm: Confirm }).confirm = (q, _icon, done) => {
        w.asked.push(plain(q));
        done(null, left.shift() === true);
      };
      w.s.api['PUT /battery/limits'] = () => ({ ok: true });
      change(w.s, 'mbUse-1', f => (f.checked = true));
      return w;
    }
    const calls = (s: SettingsPage): string[] =>
      s.asked.filter(a => a.startsWith('PUT '));

    it('a number out of range is named; the batteries wait for their button', () => {
      const { s, asked, put } = both([]);
      typeIn(s.byId('ps-chargeW'), '999999');
      expect(said(s)).toContain(nl('settings.plan_settings.chargeW'));
      expect(asked).toEqual([]);
      expect(put).toEqual([]);
      expect(s.settings.planSettings).toBeUndefined();
      expect(s.page.dirtyTab).toBe('settings');
    });

    it('a number is saved, the choice of the batteries still open', () => {
      const { s, put } = both([]);
      typeIn(s.byId('ps-chargeW'), '1800');
      expect(s.settings.planSettings).toEqual({ chargeW: 1800 });
      expect(put).toEqual([]);
      s.timeouts();
      s.timeouts();
      expect(s.byId('mbUse-1').checked).toBe(true);
      expect(said(s)).toBe(mb('open'));
    });

    it('no to the limits: nothing goes to the battery, the choice still open', () => {
      const { s, asked, put } = both([false]);
      typeIn(s.byId('ps-minSocPct'), '20');
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('20');
      expect(calls(s)).toEqual([]);
      expect(put).toEqual([]);
      expect(s.byId('mbUse-1').checked).toBe(true);
    });

    it('yes to the limits: only those; then the batteries with their button', () => {
      const { s, asked } = both([true, true]);
      typeIn(s.byId('ps-minSocPct'), '20');
      expect(calls(s)).toEqual(['PUT /battery/limits']);
      s.byId('mbSave').click();
      expect(asked).toHaveLength(2);
      expect(asked[1]).toBe(mb('ask_many').replace('{n}', '2'));
      expect(calls(s)).toEqual(['PUT /battery/limits', 'PUT /batteries']);
      expect(s.settings.planSettings).toBeUndefined();
    });

    it('the battery refuses the limits: said, and the choice still open', () => {
      const { s } = both([true]);
      s.api['PUT /battery/limits'] = () => ({ ok: false, error: 'x' });
      typeIn(s.byId('ps-minSocPct'), '20');
      expect(said(s)).toBe(`${nl('settings.plan_settings.limits_failed')}: x.`);
      expect(s.byId('ps-minSocPct').value).toBe('10');
      expect(s.byId('mbUse-1').checked).toBe(true);
      expect(calls(s)).toEqual(['PUT /battery/limits']);
    });
  });

  it('a Master asks with its own sentence and sends the stack', () => {
    const { s, asked, put } = world(true);
    change(s, 'mbKind-0', f => (f.value = '2'));
    s.byId('mbSave').click();
    expect(asked).toEqual([mb('ask_stack1')]);
    expect((put[0] as { byId: Record<string, Item> }).byId.a!.stack).toBe(2);
  });

  it('only a number changed: saved without a question, every field sent', () => {
    const { s, asked, put } = world(true);
    const own = s.byId('mbF-dischargeW-1');
    own.value = '800';
    own.fire('input');
    s.byId('mbSave').click();
    expect(asked).toEqual([]);
    expect((put[0] as { byId: Record<string, Item> }).byId.b).toEqual({
      use: false,
      stack: 1,
      capKwh: null,
      chargeW: null,
      dischargeW: 800,
    });
  });

  it('a number outside its limits: named, nothing sent', () => {
    const { s, put } = world(true);
    const own = s.byId('mbF-capKwh-1');
    own.value = '500';
    own.fire('input');
    s.byId('mbSave').click();
    expect(put).toEqual([]);
    expect(said(s)).toBe(`${mb('err_invalid')} (Accu 2: ${mb('cap')})`);
    expect(s.settings.planSettings).toBeUndefined();
  });

  it('no battery ticked: refused on the page', () => {
    const { s, put } = world(true);
    change(s, 'mbUse-0', f => (f.checked = false));
    s.byId('mbSave').click();
    expect(put).toEqual([]);
    expect(said(s)).toBe(mb('one_needed'));
  });

  it.each([
    ['live', 'err_live'],
    ['owed', 'err_owed'],
    ['invalid', 'err_invalid'],
    ['unknown', 'err_unknown'],
    ['one_needed', 'one_needed'],
    ['unavailable', 'err_unavailable'],
    ['something_new', 'err_unavailable'],
  ])(
    'the app refuses with "%s": said in words, nothing else saved',
    (code, key) => {
      const { s } = world(true);
      s.api['PUT /batteries'] = () => ({ ok: false, error: code });
      change(s, 'mbUse-0', f => (f.checked = false));
      change(s, 'mbUse-1', f => (f.checked = true));
      s.byId('mbSave').click();
      expect(said(s)).toBe(mb(key));
      expect(s.settings.planSettings).toBeUndefined();
    }
  );

  it('nothing changed in the fold: no button, no question, nothing sent', () => {
    const { s, asked, put } = world(true);
    expect(s.byId('mbButtons').hidden).toBe(true);
    s.byId('mbSave').click();
    expect(asked).toEqual([]);
    expect(put).toEqual([]);
    expect(s.settings.planSettings).toBeUndefined();
  });
});

describe('tab Sturing', () => {
  const steer = (
    batteries: object | undefined,
    mode = 'shadow',
    reasons: string[] = []
  ): SettingsPage => {
    const s = openSettings();
    s.page.renderSteer(s.homey, {
      steer: {
        mode,
        selfMode: 'self',
        live: { interlock: { ok: reasons.length === 0, reasons } },
      },
      ...(batteries ? { batteries } : {}),
    });
    return s;
  };
  const status = (s: SettingsPage): string => text(s.byId('steerStatus'));

  it.each([
    ['many', SET],
    ['stack', MASTER],
    ['match', { ...ONE_OF_TWO, live: { ok: false, why: 'match' } }],
  ] as const)(
    'Live refused (%s): one sentence in the words of the page',
    (why, view) => {
      const core = liveBlockText(why)!;
      const s = steer(view, 'shadow', [core]);
      const said = s.byId('steerStatus').querySelectorAll('.mb-why');
      expect(said).toHaveLength(1);
      expect(text(said[0]!)).toContain(mb('live_' + why));
      // Not twice: the reason of the lock itself is not repeated.
      expect(status(s)).not.toContain(core);
      expect(status(s)).not.toContain(nl('settings.steer.lock_ok'));
    }
  );

  it('another reason of the lock stays, next to the sentence', () => {
    const s = steer(SET, 'shadow', [
      'de accu is niet verbonden',
      liveBlockText('many')!,
    ]);
    expect(status(s)).toContain(
      nl('settings.steer.lock_no') + ': de accu is niet verbonden'
    );
    expect(status(s)).toContain(mb('live_many'));
  });

  it('in Live with the lock closed the sentence stands there too', () => {
    const s = steer(SET, 'live', [liveBlockText('many')!]);
    expect(s.byId('steerStatus').querySelectorAll('.mb-why')).toHaveLength(1);
  });

  it('the Live button and its question are not touched by this part', () => {
    const from = html.indexOf('function mbT(');
    const to = html.indexOf('function mbBattMore(');
    const block = html.slice(from, html.indexOf('\n      }\n', to));
    expect(from).toBeGreaterThan(0);
    expect(block).not.toMatch(/emsMode|steerMode|\/ems\/mode|setMode/);
    expect(block.match(/Homey\.api\(/g)).toHaveLength(1);
    expect(block).toContain("Homey.api('GET', '/batteries'");
    expect(block.match(/saveApi\(/g)).toHaveLength(1);
    expect(block).toMatch(/saveApi\(\s*Homey,\s*'PUT',\s*'\/batteries'/);
  });

  it('per battery what it would do on paper, folded with its conclusion', () => {
    const s = steer(SET, 'shadow', [liveBlockText('many')!]);
    const det = s.byId('mbPaper');
    expect(det.open).toBe(false);
    expect(text(det.querySelector('summary')!)).toBe(
      `${mb('paper_title')} · Accu 1 ${mb('lead_short')} · Accu 2 zou laden met 1.200 W`
    );
    const body = text(det);
    expect(body).toContain('Accu 1: ' + mb('lead'));
    expect(body).toContain('Accu 2: zou laden met 1.200 W');
    expect(body).toContain(
      'Het plan rekent dan met het ontlaadvermogen van één accu (800 W)'
    );
    expect(body).toContain("Het plan rekent met alle accu's samen (14,4 kWh).");
    // The why behind "Meer uitleg".
    for (const part of mb('why_one').split('. ')) {
      expect(body).toContain(part);
    }
    expect(body).toContain(nl('settings.plan_settings.more'));
  });

  it('discharging, standing still with a reason, and the safe state', () => {
    const view = {
      ...SET,
      sure: false,
      restW: 300,
      notes: ['away', 'rest'],
      list: [
        { ...SET.list[0], paper: { kind: 'power', watts: -800, why: 'share' } },
        { ...SET.list[1], paper: { kind: 'power', watts: 0, why: 'full' } },
      ],
    };
    const body = text(steer(view).byId('mbPaper'));
    expect(body).toContain('Accu 1: zou 800 W leveren');
    expect(body).toContain(`Accu 2: ${mb('hold')} (${mb('why_full')})`);
    expect(body).toContain(mb('note_away'));
    expect(body).toContain("300 W van de opdracht kunnen de accu's niet aan.");
    expect(body).toContain(mb('note_unsure'));
  });

  it('a set without a plan yet: one calm line, no empty fold', () => {
    const s = steer({
      ...SET,
      list: SET.list.map(b => ({ ...b, paper: null })),
    });
    expect(s.byId('mbPaperWait').textContent).toBe(mb('paper_wait'));
    expect(s.byId('steerStatus').querySelector('#mbPaper')).toBeNull();
  });

  it('two paired, one in use: one line with a jump to Instellingen', () => {
    const s = steer(ONE_OF_TWO);
    const line = s.byId('mbSteerOne');
    expect(text(line)).toContain(
      "Er zijn 2 accu's gekoppeld; de app plant en stuurt alleen Accu 1."
    );
    expect(line.buttons()).toEqual(['Naar Instellen, Accu']);
    expect(s.byId('steerStatus').querySelector('.mb-why')).toBeNull();
    expect(status(s)).toContain(nl('settings.steer.lock_ok'));
  });
});

describe('tabs Overzicht and Accu: the total first, per battery folded', () => {
  const last = { a0: 'HOLD', soc: 60, soc0: 60, res: 30, min: 10 };
  const NOW = {
    at: Date.now(),
    socPct: 60,
    socketW: 1237,
    batteryW: 1237,
    p1W: 10,
    houseW: 300,
    batteries: [
      { id: 'a', name: 'Accu 1', socPct: 80, w: 37 },
      { id: 'b', name: 'Accu 2', socPct: 40, w: 1200 },
    ],
  };
  const nowCard = (batteries?: object, now: object | null = NOW): FakeEl => {
    const s = openSettings();
    if (now) s.page.ovNow = now;
    return s.page.nowCard(s.homey, {
      status: {
        lastRunAt: 1,
        last,
        steer: { mode: 'shadow', selfMode: 'self' },
        ...(batteries ? { batteries } : {}),
      },
    }) as FakeEl;
  };

  it('"Nu": the total charge, then one closed line with each battery', () => {
    const c = nowCard(SET);
    expect(text(c)).toContain('60 %');
    const det = c.querySelector('#mbNow-now')!;
    expect(det.open).toBe(false);
    expect(text(det.querySelector('summary')!)).toBe(
      "2 accu's samen · Accu 1 80 % · Accu 2 40 %"
    );
    expect(text(det)).toContain('Accu 1: 80 % · stil');
    expect(text(det)).toContain('Accu 2: 40 % · laadt 1.200 W');
  });

  it('0.6.3: both at the lower limit with their stand-by: still', () => {
    const at10 = (w: number, cells: number) => ({
      ...NOW,
      socPct: 10,
      socketW: w * 2,
      batteryW: cells,
      p1W: 640,
      batteries: [
        { id: 'a', name: 'Accu 1', socPct: 10, w },
        { id: 'b', name: 'Accu 2', socPct: 10, w },
      ],
    });
    expect(
      text(nowCard(SET, at10(65, 0)).querySelector('#mbNow-now')!)
    ).toMatch(/Accu 1: 10 % · stil.*Accu 2: 10 % · stil/);
    // The cells take in: charging.
    expect(
      text(nowCard(SET, at10(65, 110)).querySelector('#mbNow-now')!)
    ).toContain('Accu 1: 10 % · laadt 65 W');
    const s = openSettings();
    s.page.planCold = {};
    s.page.lastShadow = { status: { batteries: SET, last } };
    s.api['GET /ems/now'] = () => at10(65, 0);
    s.page.loadBatteryNow(s.homey);
    const box = s.byId('battNow');
    expect(text(box)).toContain('staat stil (stand-by 130 W)');
    expect(text(box.querySelector('#mbNow-batt')!)).toContain(
      'Accu 1: 10 % · stil'
    );
  });

  it('"Nu" without a fresh reading: from the last plan run', () => {
    const det = nowCard(SET, null).querySelector('#mbNow-now')!;
    expect(text(det)).toContain('Accu 2: 40 % · laadt 1.200 W');
  });

  it('a battery without a reading: a dash, no "undefined" or NaN', () => {
    const det = nowCard(SET, {
      ...NOW,
      batteries: [
        { id: 'a', name: 'Accu 1', socPct: null, w: null },
        { id: 'b', name: 'Accu 2', socPct: 40, w: -500 },
      ],
    }).querySelector('#mbNow-now')!;
    expect(text(det)).toContain('Accu 1: —');
    expect(text(det)).toContain('Accu 2: 40 % · levert 500 W');
    expect(text(det)).not.toMatch(/undefined|NaN|null/);
  });

  it('"Nu" with a Master or one of two in use: nothing extra', () => {
    expect(
      nowCard(MASTER, { ...NOW, batteries: undefined }).querySelector(
        '#mbNow-now'
      )
    ).toBeNull();
    expect(
      nowCard(ONE_OF_TWO, { ...NOW, batteries: undefined }).querySelector(
        '#mbNow-now'
      )
    ).toBeNull();
  });

  const accu = (batteries: object | undefined, now: object = NOW): FakeEl => {
    const s = openSettings();
    s.page.planCold = {};
    s.page.lastShadow = { status: batteries ? { batteries } : {} };
    s.api['GET /ems/now'] = () => now;
    s.page.loadBatteryNow(s.homey);
    return s.byId('battNow');
  };

  it('Inzicht, Accu: per battery folded, with its size and its part on paper', () => {
    const box = accu(SET);
    const det = box.querySelector('#mbNow-batt')!;
    expect(det.open).toBe(false);
    expect(text(det)).toContain('Samen: 14,4 kWh');
    expect(text(det)).toContain(
      `Accu 2: 40 % · laadt 1.200 W · 7,2 kWh · op papier: zou laden met 1.200 W`
    );
    expect(text(det)).toContain(
      `Accu 1: 80 % · stil · 7,2 kWh · op papier: ${mb('lead')}`
    );
    // What does not count for more than one battery yet is said in view.
    expect(box.querySelector('#mbBattEval')!.textContent).toBe(
      mb('eval_not_yet')
    );
  });

  it('Inzicht, Accu with a Master: one line with what the app counts', () => {
    const box = accu(MASTER, { ...NOW, batteries: undefined });
    expect(text(box.querySelector('#mbBattStack')!)).toBe(
      `${mb('opt_master2')} · 21,6 kWh`
    );
    expect(box.querySelector('#mbNow-batt')).toBeNull();
  });
});

describe('one battery in use: the page is as before, except the one line', () => {
  /** The same page with every hook of this part taken out. */
  const without = (s: SettingsPage): void => {
    s.page.mbFold = () => s.page.el('span');
    s.page.mbSaveFirst = () => false;
    s.page.mbLiveWhy = () => null;
    s.page.mbOtherReasons = (r: unknown) => r;
    s.page.mbSteerMore = () => undefined;
    s.page.mbNowFold = () => null;
    s.page.mbBattMore = () => undefined;
  };
  const NOW = {
    at: 1797681600000,
    socPct: 62,
    socketW: -404,
    p1W: 10,
    houseW: 414,
  };
  const STATUS = {
    lastRunAt: 1797681600000,
    last: { a0: 'HOLD', soc: 62, soc0: 62, res: 30, min: 10 },
    steer: {
      mode: 'shadow',
      selfMode: 'self',
      live: {
        interlock: { ok: false, reasons: ['de accu is niet verbonden'] },
      },
    },
  };
  /** The rendered text of the four places this part touches. */
  function render(
    stub: boolean,
    status: object
  ): Record<'settings' | 'line' | 'steer' | 'accu' | 'now', string> {
    const s = openSettings({ nowMs: 1797681660000 });
    if (stub) without(s);
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      ...readPlanSettings(undefined),
      device: { minSocPct: 10, maxSocPct: 100 },
      solarAdvice: null,
      cold: null,
    });
    s.api['GET /ems/now'] = () => NOW;
    s.page.lastShadow = { status };
    s.page.ovNow = NOW;
    s.page.showTab(s.homey, 'settings');
    s.page.renderSteer(s.homey, status);
    s.page.loadBatteryNow(s.homey);
    const now = s.page.nowCard(s.homey, { status }) as FakeEl;
    const settings = s.byId('psGroups');
    const line = settings.querySelector('#mbFold');
    return {
      settings: settings.textContent.replace(line ? line.textContent : '', ''),
      line: line ? line.textContent : '',
      steer: s.byId('steerStatus').textContent,
      accu: s.byId('battNow').textContent,
      now: now.textContent,
    };
  }

  it.each([
    ['a status of 0.5.5 (no batteries field)', STATUS],
    ['batteries: null', { ...STATUS, batteries: null }],
    ['a broken batteries field', { ...STATUS, batteries: { list: 'x' } }],
  ])('%s: equal text on every tab', (_name, status) => {
    const mine = render(false, status);
    const before = render(true, status);
    expect(mine.line).toBe(mb('fold') + ' · ' + mb('sum_one'));
    expect({ ...mine, line: '' }).toEqual({ ...before, line: '' });
    // And something was drawn at all.
    expect(mine.settings.length).toBeGreaterThan(500);
    expect(mine.steer).toContain('de accu is niet verbonden');
    expect(mine.now).toContain('62');
    expect(mine.accu).toContain('62');
  });

  it('no element of this part outside the one line', () => {
    const s = openSettings();
    s.page.lastShadow = { status: STATUS };
    s.page.ovNow = NOW;
    s.api['GET /ems/now'] = () => NOW;
    s.page.renderSteer(s.homey, STATUS);
    s.page.loadBatteryNow(s.homey);
    const now = s.page.nowCard(s.homey, { status: STATUS }) as FakeEl;
    const mine = (e: FakeEl): FakeEl[] =>
      e.all().filter(x => /^mb/.test(x.id) || /(^| )mb-/.test(x.className));
    expect(mine(s.byId('steerStatus'))).toEqual([]);
    expect(mine(s.byId('battNow'))).toEqual([]);
    expect(mine(now)).toEqual([]);
  });

  it('two paired but one in use: "Nu" and Inzicht, Accu stay as with one', () => {
    const status = { ...STATUS, batteries: ONE_OF_TWO };
    const mine = render(false, status);
    const before = render(true, status);
    expect(mine.now).toBe(before.now);
    expect(mine.accu).toBe(before.accu);
  });
});

describe('texts: both languages, plain words', () => {
  const nlT = locale('nl');
  const enT = locale('en');
  const used = [
    ...html.matchAll(/mbT\(\s*Homey,\s*'([a-z_0-9]+)'/g),
    ...html.matchAll(/'settings\.batteries\.([a-z_0-9]+)'/g),
  ]
    .map(m => m[1]!)
    .filter(k => !k.endsWith('_'));
  const built = [
    'live_many',
    'live_stack',
    'live_match',
    'note_soc',
    'note_old',
    'note_away',
    'why_full',
    'why_empty',
    'why_cap',
    'why_small',
    'why_away',
    'cap',
    'charge',
    'discharge',
    'cap_short',
    'charge_short',
    'discharge_short',
    'intro_one',
    'intro_many',
    'err_invalid',
    'err_unknown',
    'err_live',
    'err_owed',
    'err_unavailable',
  ];

  it('every text the page asks for exists in nl and en', () => {
    expect(used.length).toBeGreaterThan(30);
    for (const k of [...used, ...built]) {
      expect(typeof nlT[k], 'nl ' + k).toBe('string');
      expect(typeof enT[k], 'en ' + k).toBe('string');
    }
  });

  it('the same keys and placeholders in both, and no Dutch left in English', () => {
    expect(Object.keys(enT).sort()).toEqual(Object.keys(nlT).sort());
    const holes = (t: string): string[] => (t.match(/\{\w+\}/g) ?? []).sort();
    for (const k of Object.keys(nlT)) {
      expect(holes(enT[k]!), k).toEqual(holes(nlT[k]!));
      expect(enT[k], k).not.toMatch(/\b(accu|samen|laden|de app)\b/i);
    }
  });

  it('no internal codes or English terms in the Dutch texts', () => {
    for (const [k, t] of Object.entries(nlT)) {
      expect(t, k).not.toMatch(
        /\b(set|stack|lead|share|paper|battery|emsBatteries|setpoint)\b/i
      );
      expect(t, k).not.toMatch(/accuset/i);
    }
  });

  it('the page reads the reason of the lock as the core writes it', () => {
    for (const why of ['many', 'stack', 'match'] as const) {
      const start = new RegExp(why + ':\\s*(?:\'([^\']+)\'|"([^"]+)")').exec(
        html.slice(html.indexOf('var MB_BLOCK = {'))
      );
      const want = start![1] ?? start![2]!;
      expect(liveBlockText(why)!.startsWith(want), why).toBe(true);
    }
  });

  it('English: the cards draw with English texts', () => {
    const en = JSON.parse(
      readFileSync(path.join(root, 'locales/en.json'), 'utf8')
    ) as Record<string, unknown>;
    const __ = (key: string): string => {
      const v = key
        .split('.')
        .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], en);
      if (typeof v !== 'string') throw new Error('no text for ' + key);
      return v;
    };
    const s = openSettings();
    s.page.NUM_EN = true;
    const homey = { ...(s.homey as object), __ };
    s.page.renderSteer(homey, {
      steer: {
        mode: 'shadow',
        selfMode: 'self',
        live: {
          interlock: { ok: false, reasons: [liveBlockText('many')!] },
        },
      },
      batteries: SET,
    });
    const said = text(s.byId('steerStatus'));
    expect(said).toContain(enT.live_many);
    expect(said).toContain('Accu 2: would charge at 1,200 W');
    expect(said).not.toContain('meer dan één accu');
  });
});
