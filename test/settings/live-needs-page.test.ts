import { describe, expect, it } from 'vitest';
import {
  liveNeeds,
  trialNeed,
  type LiveNeed,
  type NeedFacts,
} from '../../lib/ems/live-needs';
import { MAINS_USUAL, readMains } from '../../lib/ems/mains';
import { setupFacts } from '../../lib/view/setup-facts';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.2: what the app has to know before Live, on the page: the fuse box is
 * asked in the question of Live itself, in two taps; what cannot be answered
 * there says what is wrong and leads to its sheet; and Live that is on already
 * gets a line under "Moet ik iets doen?".
 */

const plain = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');
const N = (k: string): string => plain(nl(`settings.needs.${k}`));
const M = (k: string): string => plain(nl(`settings.mains.${k}`));
const YES = nl('settings.ask.yes_live');

const KNOWN: NeedFacts = {
  group: { shared: false },
  mains: '1x25',
  grid: { state: 'moves', w: null },
  money: null,
  platform: 2,
};
const NEW_USER = { group: null, mains: null };

/** The page on the app's own list of what is open; `first`: before it. */
function open(
  facts: Partial<NeedFacts>,
  mode = 'shadow',
  first: LiveNeed[] = []
) {
  const s = openSettings({ nested: true, askOpen: true });
  const set = s.settings;
  set.emsMode = mode;
  set.emsGroup = 'group' in facts ? facts.group : KNOWN.group;
  set.emsMains = 'mains' in facts ? facts.mains : KNOWN.mains;
  const needs = () => [
    ...first,
    ...liveNeeds(
      { ...KNOWN, ...facts, group: set.emsGroup, mains: set.emsMains },
      'nl'
    ),
  ];
  s.api['GET /ems/shadow'] = () => ({
    mode: set.emsMode,
    needs: needs(),
    setup: setupFacts({
      capStored: true,
      roles: { grid: [{ deviceId: 'p1' }] },
      group: set.emsGroup,
      mains: set.emsMains,
      feedIn: { supplier: 'zonneplan' },
      end: '2027-01-01',
      out: false,
    }),
    status: { steer: { mode: set.emsMode, selfMode: 'self' } },
  });
  s.api['GET /group'] = () => ({
    settings: {
      shared: false,
      amps: 16,
      plugs: [],
      intervene: false,
      ...(set.emsGroup as object | null),
    },
    plugs: [{ id: 'wash', name: 'Wasmachine', nowW: 3 }],
    view: null,
    mains: set.emsMains ?? null,
  });
  s.page.showTab(s.homey, 'schedule');
  const radio = (v: string): FakeEl =>
    (
      s.page.document.querySelectorAll('input[name="emsMode"]') as FakeEl[]
    ).find(i => i.value === v)!;
  radio('live').checked = true;
  radio('live').fire('change');
  s.timeouts();
  return { s, set };
}
const box = (s: SettingsPage): FakeEl | undefined =>
  (s.page.document.querySelectorAll('.ask-box') as FakeEl[])[0];
const text = (b: FakeEl | undefined): string =>
  plain(b?.textContent ?? '').replace(/\s+/g, ' ');
const yes = (s: SettingsPage): FakeEl | null =>
  box(s)?.querySelector('.ask-yes') ?? null;
const pickGroup = (s: SettingsPage, v: 'own' | 'shared'): void => {
  const all = box(s)!.querySelectorAll('input[name="askGroup"]') as FakeEl[];
  for (const i of all) i.checked = i.value === v;
  all.find(i => i.value === v)!.fire('change');
};
const pickMains = (s: SettingsPage, id: string, v: string): void => {
  const list = s.byId(id);
  list.value = v;
  list.fire('change');
};

describe('the question of Live asks for the fuse box', () => {
  it('two answers, two taps, and then Live is on', () => {
    const { s, set } = open(NEW_USER);
    const b = text(box(s));
    for (const k of ['two', 'group_q', 'group_hint', 'mains_q']) {
      expect(b).toContain(N(k));
    }
    // And what happens when the app goes down, in the question itself.
    expect(b).toContain('gaat de accu door met zijn laatste opdracht');
    expect(yes(s)!.disabled).toBe(true);
    pickGroup(s, 'own');
    expect(yes(s)!.disabled).toBe(true);
    pickMains(s, 'askMains', '3x25');
    expect(yes(s)!.disabled).toBe(false);
    expect(text(box(s))).toContain(M('three'));
    // Nothing is stored before "yes".
    expect(set.emsGroup).toBeNull();
    expect(set.emsMains).toBeNull();
    box(s)!.press(YES);
    expect(set.emsGroup).toMatchObject({ shared: false });
    expect(set.emsMains).toBe('3x25');
    expect(set.emsMode).toBe('live');
    expect(box(s)).toBeUndefined();
  });

  it('only what is open: the connection alone, and "Weet ik niet" is one', () => {
    const { s, set } = open({ mains: null });
    expect(text(box(s))).toContain(N('one'));
    expect(text(box(s))).not.toContain(N('group_q'));
    pickMains(s, 'askMains', 'unknown');
    expect(text(box(s))).toContain(M('dont_know'));
    box(s)!.press(YES);
    expect(set.emsMains).toBe('unknown');
    expect(set.emsMode).toBe('live');
  });

  it('a shared group: first what else is on it, on the sheet Meterkast', () => {
    const { s, set } = open(NEW_USER);
    pickMains(s, 'askMains', '1x35');
    pickGroup(s, 'shared');
    expect(text(box(s))).toContain(N('group_next'));
    expect(yes(s)!.disabled).toBe(true);
    box(s)!.press(nl('settings.needs.go_fuse'));
    expect(set.emsGroup).toMatchObject({ shared: true, plugs: [] });
    expect(set.emsMains).toBe('1x35'); // what was answered already is kept
    expect(set.emsMode).toBe('shadow');
    expect(s.page.activeTab).toBe('fuse');
  });

  it('“Annuleren” stores nothing', () => {
    const { s, set } = open(NEW_USER);
    pickGroup(s, 'own');
    pickMains(s, 'askMains', '1x25');
    box(s)!.press(nl('settings.ask.cancel'));
    expect(set).toMatchObject({
      emsGroup: null,
      emsMains: null,
      emsMode: 'shadow',
    });
  });

  it('an answer that is not saved: Live stays off, and it says so', () => {
    const { s, set } = open({ mains: null });
    pickMains(s, 'askMains', '1x25');
    s.api['POST /page/change'] = () => ({ ok: false, error: 'not_kept' });
    box(s)!.press(YES);
    expect(set.emsMode).toBe('shadow');
    const said = plain(s.byId('said-emsMode').textContent);
    expect(said).toContain('Live staat niet aan');
  });

  it('nothing is open: the question as it was', () => {
    const { s, set } = open({});
    expect(box(s)!.querySelector('.ask-form')).toBeNull();
    box(s)!.press(YES);
    expect(set.emsMode).toBe('live');
  });
});

describe('what cannot be answered in the question', () => {
  it('a grid meter that stands still: why, and the way to it', () => {
    const { s, set } = open({ grid: { state: 'still', w: 0 } });
    const b = text(box(s));
    expect(b).toContain(N('stop'));
    expect(b).toContain('staat al langer dan een uur stil op 0 W');
    expect(b).toContain('waterkoker');
    expect(b).not.toContain(nl('settings.ask.yes_live'));
    box(s)!.press(nl('settings.needs.go_sources'));
    expect(s.page.activeTab).toBe('sources');
    expect(set.emsMode).toBe('shadow');
  });

  it('a shared circuit without a device', () => {
    const { s } = open({ group: { shared: true, plugs: [] } });
    box(s)!.press(nl('settings.needs.go_fuse'));
    expect(s.page.activeTab).toBe('fuse');
  });

  it.each([
    ['a currency other', { money: 'NOK' }, 'in NOK'],
    ['an old Homey Pro', { platform: 1 }, '2016 tot 2019'],
  ])('%s: only told, there is no yes', (_name, facts, words) => {
    const { s, set } = open({ ...NEW_USER, ...facts });
    expect(text(box(s))).toContain(words);
    // Not "nu nog niet": it stays so.
    expect(text(box(s))).toContain(N('never'));
    expect(text(box(s))).not.toContain(N('stop'));
    expect(box(s)!.buttons()).toEqual([nl('settings.needs.close')]);
    // The fuse box is not asked for: it would be for nothing.
    expect(text(box(s))).not.toContain(N('group_q'));
    box(s)!.press(nl('settings.needs.close'));
    expect(set.emsMode).toBe('shadow');
  });
});

// "Live kan hier niet aan" stood above "Daarna kan Live aan".
describe('the ten minutes after a back-up was put back', () => {
  const TRIAL = [trialNeed('14:12', 'nl')];

  it('Live waits: not yet, and never "hier niet"', () => {
    const { s, set } = open(NEW_USER, 'shadow', TRIAL);
    const b = text(box(s));
    expect(b).toContain(N('stop'));
    expect(b).toContain('De app kijkt nog tot 14:12');
    expect(b).not.toContain(N('never'));
    // Nothing to go to, and nothing is asked before its time.
    expect(box(s)!.buttons()).toEqual([nl('settings.needs.close')]);
    expect(b).not.toContain(N('group_q'));
    box(s)!.press(nl('settings.needs.close'));
    expect(set.emsMode).toBe('shadow');
  });

  it('with a grid meter that stands still as well: both, and the way there', () => {
    const { s } = open({ grid: { state: 'still', w: 0 } }, 'shadow', TRIAL);
    const b = text(box(s));
    expect(b).toContain('De app kijkt nog tot 14:12');
    expect(b).toContain('staat al langer dan een uur stil op 0 W');
    box(s)!.press(nl('settings.needs.go_sources'));
    expect(s.page.activeTab).toBe('sources');
  });

  it('what nobody can change still stands alone', () => {
    const { s } = open({ money: 'NOK' }, 'shadow', TRIAL);
    expect(text(box(s))).toContain(N('never'));
    expect(text(box(s))).not.toContain('De app kijkt nog tot');
  });
});

// 0.7.2: a new user whose battery shares its group: the list there was empty and
// folded, and Live waited for a tick in it.
describe('a shared group of a new user: his plugs are not recorded yet', () => {
  it('they stand there with a button, and can be ticked after it', () => {
    const { s, set } = open(NEW_USER);
    set.pageLevel = 'simple';
    s.page.loadLevel(s.homey);
    const group = s.api['GET /group']!;
    const recorded = (): boolean =>
      JSON.stringify(set.recSelection ?? null).includes('wash');
    s.api['GET /group'] = () => ({
      ...(group(null) as object),
      plugs: recorded()
        ? [{ id: 'wash', name: 'Wasmachine', fresh: true }]
        : [],
      unrecorded: recorded() ? [] : [{ id: 'wash', name: 'Wasmachine' }],
    });
    pickGroup(s, 'shared');
    box(s)!.press(nl('settings.needs.go_fuse'));
    s.page.sheetRun();
    const list = s.byId('grpPlugs');
    // Eenvoudig says it in one sentence; all of it is one tap away.
    expect(plain(list.textContent)).toContain(
      plain(nl('settings.calm.grp_unrec'))
    );
    expect(plain(s.byId('grpCard').textContent)).toContain(
      plain(nl('settings.group.unrecorded'))
    );
    expect(plain(list.textContent)).not.toContain(
      plain(nl('settings.group.no_plugs'))
    );
    // The battery's own plug sits on this group as well, and stands in this
    // list when it was not chosen as such: it would count twice.
    expect(plain(s.byId('grpMore').textContent)).toContain(
      'maar niet de stekker van de accu zelf.'
    );
    expect(plain(s.byId('grpCard').textContent)).toContain(
      'Niet de stekker van de accu zelf: de accu telt altijd al mee.'
    );
    // In sight: Live waits for it.
    const part = list.closest('.sh-part');
    expect(part?.open).toBe(true);
    // Only just shared: nothing is wrong with a plug of the battery.
    expect(plain(s.byId('grpStatus').textContent)).not.toContain(
      plain(nl('settings.group.no_socket'))
    );
    list.press(nl('settings.appl.unrec_button'));
    expect(recorded()).toBe(true);
    expect(list.querySelectorAll('input')).toHaveLength(1);
    expect(plain(list.textContent)).not.toContain(
      plain(nl('settings.group.unrecorded'))
    );
  });
});

// "Live kan." stood there, and a tap said "Live kan nu nog niet aan".
describe('under the three modes, before a tap', () => {
  const page = (
    facts: Partial<NeedFacts>,
    start?: object,
    first?: LiveNeed[]
  ): SettingsPage => {
    const { s } = open(facts, 'shadow', first);
    const r = s.api['GET /ems/shadow']!(null) as { status: object };
    const interlock = { ok: true, reasons: [], codes: [] };
    s.api['GET /ems/shadow'] = () => ({
      ...r,
      ...(start ? { start } : {}),
      status: {
        ...r.status,
        steer: { mode: 'shadow', selfMode: 'self', live: { interlock } },
      },
    });
    s.page.load(s.homey);
    return s;
  };
  const says = (
    facts: Partial<NeedFacts>,
    start?: object,
    first?: LiveNeed[]
  ): string => {
    const s = page(facts, start, first);
    return plain(s.byId(start ? 'overview' : 'steerStatus').textContent);
  };
  const can = plain(nl('settings.steer.lock_ok'));

  it('all is known: Live kan; the fuse box: that it is asked first', () => {
    expect(says({})).toContain(can);
    expect(says({})).not.toContain(N('asks'));
    expect(says(NEW_USER)).toContain(can);
    expect(says(NEW_USER)).toContain(N('asks'));
  });

  it('answered: that line goes at once, not when the app is asked again', () => {
    const s = page(NEW_USER);
    const below = (): string => plain(s.byId('steerStatus').textContent);
    pickGroup(s, 'own');
    pickMains(s, 'askMains', '3x25');
    expect(below()).toContain(N('asks'));
    box(s)!.press(YES);
    expect(s.settings.emsMode).toBe('live');
    expect(below()).not.toContain(N('asks'));
  });

  it('red is for what is wrong, not for ten minutes that pass by themselves', () => {
    const red = (
      facts: Partial<NeedFacts>,
      first?: LiveNeed[]
    ): string | undefined => {
      const s = page(facts, undefined, first);
      const line = s
        .byId('steerStatus')
        .querySelectorAll('p.ux3-lock')
        .find(x =>
          /Live kan (nu nog|hier) niet aan/.test(plain(x.textContent))
        );
      return line!.className;
    };
    expect(red({}, [trialNeed('14:12', 'nl')])).toBe('ux3-lock');
    expect(red({ grid: { state: 'still', w: 0 } })).toBe('bad ux3-lock');
    expect(red({ money: 'NOK' })).toBe('bad ux3-lock');
    // A meter that says nothing now may come back, but it is a fault.
    expect(red({ grid: { state: 'gone', w: null } })).toBe('bad ux3-lock');
    // No plan with that back-up does not pass by itself.
    expect(red({}, [trialNeed(null, 'nl')])).toBe('bad ux3-lock');
  });

  it('no plan with the back-up: the way to the sheet where he goes back', () => {
    const s = page({}, undefined, [trialNeed(null, 'nl')]);
    const to = s
      .byId('steerStatus')
      .querySelectorAll('button')
      .find(b => b.attrs['data-go'] === 'backup')!;
    expect(plain(to.textContent)).toBe('Naar Instellen, Back-up');
    // And in the answer to a tap on Live.
    const x = open({}, 'shadow', [trialNeed(null, 'nl')]);
    expect(text(box(x.s))).toContain(N('stop'));
    box(x.s)!.press(nl('settings.needs.go_backup'));
    expect(x.s.page.activeTab).toBe('backup');
  });

  it('a meter that stands still, or another money: that it can not, and why', () => {
    const still = says({ ...NEW_USER, grid: { state: 'still', w: 0 } });
    expect(still).toContain(`${N('stop')} De netmeting staat al langer`);
    expect(still).toContain('Naar Instellen, Meters en zon');
    expect(still).not.toContain(can);
    expect(still).not.toContain(N('asks'));
    const money = says({ money: 'NOK' });
    expect(money).toContain(
      `${N('never')} Homey geeft de stroomprijzen in NOK`
    );
    expect(money).not.toContain('Naar Instellen');
  });

  it('ten minutes after a back-up was put back: that it can not yet', () => {
    const trial = says({}, undefined, [trialNeed('14:12', 'nl')]);
    expect(trial).toContain(`${N('stop')} De app kijkt nog tot 14:12`);
    expect(trial).not.toContain(N('never'));
    expect(trial).not.toContain(can);
  });

  it('Begin hier: the last step does not send you to Live either', () => {
    const start = {
      steps: [{ id: 'shadow', done: false }],
      shadow: { advice: 'ready', days: 5, need: 5, diff: -1 },
      sources: {},
    };
    const next = plain(nl('settings.firststeps.ready_next'));
    expect(says({}, start)).toContain(next);
    const still = says({ grid: { state: 'still', w: 0 } }, start);
    expect(still).toContain(`${N('stop')} De netmeting staat al langer`);
    expect(still).not.toContain(next);
  });
});

describe('the main connection on the sheet Meterkast', () => {
  it('one tap saves it, and it says what the app does with it', () => {
    const { s, set } = open({ mains: null });
    s.page.showTab(s.homey, 'fuse');
    expect(plain(s.byId('mainsCard').textContent)).toContain(M('none'));
    pickMains(s, 'mainsPick', '1x25');
    expect(set.emsMains).toBe('1x25');
    expect(plain(s.byId('mainsCard').textContent)).toContain(
      M('limit').replace('{kw}', '5,2')
    );
    // Another page finds it as it was left.
    set.emsMains = '1x57';
    s.page.loadGroup(s.homey);
    expect(s.byId('mainsPick').value).toBe('1x57');
    expect(plain(s.byId('mainsCard').textContent)).toContain('11,8 kW');
  });

  it('Eenvoudig: one line with the answer; open while it has none', () => {
    for (const [mains, shut] of [
      [null, false],
      ['3x25', true],
    ] as const) {
      const { s } = open({ mains });
      s.page.showTab(s.homey, 'fuse');
      const parts: Array<[string, { sum: string; open: boolean }]> = [];
      s.page.SHEET_PARTS.fuse(
        s.homey,
        (key: string, _at: unknown, o: { sum: string; open: boolean }) =>
          parts.push([key, o])
      );
      const [, part] = parts.find(([key]) => key === 'mains')!;
      expect(part.open).toBe(!shut);
      expect(plain(part.sum)).toBe(mains === null ? '' : '3 x 25 A');
    }
  });

  it('the list has what the app reads, and nothing else', () => {
    const { s } = open({});
    expect(s.page.MAINS_USUAL).toEqual([...MAINS_USUAL]);
    for (const v of [...s.page.MAINS_USUAL, ...s.page.MAINS_MORE]) {
      expect(readMains(v), v).toMatchObject({ known: true });
    }
  });
});

describe('Live that is on already', () => {
  const lines = (s: SettingsPage): string =>
    plain(
      (s.page.attentionLines(s.homey, s.page.lastShadow) as unknown[][])
        .map(a => `${String(a[0])} ${a[3] === null ? '' : String(a[3])}`)
        .join(' | ')
    );

  // In the look of 0.7.2: a question, counted in "1 vraag voor je".
  it('the main connection: a question with the way there', () => {
    const { s } = open({ mains: null }, 'live');
    s.page.lastShadow = s.api['GET /ems/shadow']!(null);
    const card = s.page.startCard(s.homey, s.page.lastShadow) as FakeEl;
    const ask = card.querySelector('.ux1-ask')!;
    expect(plain(ask.textContent)).toContain(N('mains_q'));
    expect(plain(ask.textContent)).toContain(
      plain(nl('settings.today_more.do_mains'))
    );
    expect(ask.buttons()).toEqual(['Naar Instellen, Meterkast']);
    expect(lines(s)).not.toContain('hoofdaansluiting');
  });

  it('a dead meter: that Live stays on, and what to do', () => {
    const { s } = open({ grid: { state: 'still', w: 0 } }, 'live');
    const all = lines(s);
    expect(all).toContain('staat al langer dan een uur stil op 0 W');
    expect(all).toContain('Live blijft gewoon aan.');
    expect(all).toContain('waterkoker');
  });

  it('a meter that was only just chosen: no line, it may move any moment', () => {
    const { s } = open({ grid: { state: 'new', w: 0 } }, 'live');
    expect(lines(s)).not.toContain('netmeting');
  });

  it('another money or an old Homey Pro: said in Schaduw as well', () => {
    const { s } = open({ money: 'NOK', platform: 1 }, 'shadow');
    const all = lines(s);
    expect(all).toContain('in NOK');
    expect(all).toContain('2016 tot 2019');
    expect(all).toContain('Live kan daarom niet aan');
    expect(all).not.toContain('Live blijft gewoon aan');
    expect(lines(open({ money: 'NOK' }, 'off').s)).not.toContain('NOK');
    expect(lines(open({ money: 'NOK' }, 'live').s)).toContain(
      'Live blijft gewoon aan'
    );
  });

  it('all known: no line', () => {
    for (const mode of ['live', 'shadow'])
      expect(lines(open({}, mode).s)).not.toMatch(/Meterkast|netmeting/);
  });

  // A new user with solar panels and without a P1 meter: his house seemed to
  // use what the panels gave, so nothing was said until he chose Live.
  it('a meter that stands still: in Schaduw as well, for the plan goes by it', () => {
    const still = { grid: { state: 'still', w: 0 } } as const;
    const { s } = open(still, 'shadow');
    expect(lines(s)).toContain('staat al langer dan een uur stil op 0 W');
    expect(lines(s)).toContain(plain(nl('settings.firststeps.att_still')));
    expect(lines(s)).toContain('waterkoker');
    // What a dead meter does in Live is no news to who only looks on.
    expect(lines(s)).not.toContain('laadt de accu door');
    // Not on Uit, not one that may still come, and not said twice.
    expect(lines(open(still, 'off').s)).not.toContain('netmeting');
    const fresh = open({ grid: { state: 'new', w: 0 } }, 'shadow');
    expect(lines(fresh.s)).not.toContain('netmeting');
    s.page.lastShadow.status.deadMeter = true;
    expect(lines(s)).toContain(plain(nl('settings.firststeps.att_dead')));
    expect(lines(s)).not.toContain('stil op 0 W');
    // Without any meter chosen the plan itself says so.
    s.page.lastShadow.status.deadMeter = false;
    s.page.lastShadow.setup.grid = false;
    expect(lines(s)).not.toContain('stil op 0 W');
  });
});
