import { describe, expect, it } from 'vitest';
import { FEED_IN_PRESETS, readFeedIn } from '../../lib/ems/feed-in';
import { FakeEl, nl, openSettings, type SettingsPage } from './page-runner';

/**
 * 0.7.0, round 2 of the review: a Homey that takes seconds to answer.
 * Stroomcontract said "kies je leverancier" to someone who chose Zonneplan
 * long ago, and Apparaten was a row of titles with empty frames. What is not
 * known yet says so, and what was asked and is not there stays away.
 */

type Done = (err: string | null, v?: unknown) => void;
const WAIT = nl('settings.notice.wait');

/** The page with a Homey that answers when the test says so. */
function slow(api: Record<string, unknown>) {
  const s = openSettings();
  const held: Array<{ what: string; go: (err?: string) => void }> = [];
  (s.homey as { api: unknown }).api = (
    method: string,
    uri: string,
    _body: unknown,
    done: Done
  ) => {
    const what = `${method} ${uri}`;
    held.push({
      what,
      go: err =>
        err || !(what in api) ? done(err ?? 'Timeout') : done(null, api[what]),
    });
  };
  return {
    s,
    /** Everything asked so far is answered (what matches), or fails. */
    answer: (match = /./, err?: string): void => {
      for (let i = 0; i < 6; i++)
        held
          .splice(0)
          .filter(h => match.test(h.what) || !held.push(h))
          .forEach(h => h.go(err));
    },
  };
}
const text = (s: SettingsPage, id: string): string => s.byId(id).textContent;
const waits = (s: SettingsPage, ids: string[]): string[] =>
  ids.filter(id => text(s, id).includes(WAIT));

const SHADOW = {
  status: {
    steer: { mode: 'shadow' },
    last: {},
    prices: null,
    feedIn: { supplier: 'zonneplan', name: 'Zonneplan' },
  },
  report: null,
};
const FEEDIN = {
  presets: FEED_IN_PRESETS,
  choice: null,
  unclear: [],
  checked: '2026-12-15',
  rule: null,
  end: '2027-01-01',
  status: null,
};

describe('Stroomcontract: not "kies je leverancier" before it is known', () => {
  const chooses = nl('settings.pricehelp.supplier_choose');
  it('first that it is being read, then the list', () => {
    const { s, answer } = slow({
      'GET /ems/shadow': SHADOW,
      'GET /feedin': FEEDIN,
    });
    s.page.showTab(s.homey, 'contract');
    s.timeouts();
    expect(waits(s, ['priceHelp', 'tariff'])).toEqual(['priceHelp', 'tariff']);
    // The plan is in, the suppliers are still on their way.
    answer(/shadow/);
    s.timeouts();
    expect(text(s, 'priceHelp')).toContain(WAIT);
    expect(text(s, 'priceHelp')).not.toContain(chooses);
    expect(s.byId('priceHelp').querySelector('select')).toBeNull();
    answer(/feedin/);
    s.timeouts();
    expect(text(s, 'priceHelp')).not.toContain(WAIT);
    expect(text(s, 'priceHelp')).toContain(chooses);
  });

  // Right after a start of the app the plan does not know the supplier yet.
  it('nor in the sentence and the line above it', () => {
    const { s, answer } = slow({
      'GET /ems/shadow': {
        ...SHADOW,
        status: { ...SHADOW.status, feedIn: null },
      },
      'GET /plan/settings': { values: {}, defs: [{ id: 'exportEur' }] },
      'GET /feedin': {
        ...FEEDIN,
        choice: readFeedIn({ supplier: 'zonneplan', overrides: {} }),
      },
    });
    const says = () => text(s, 'tariff') + text(s, 'pxSetupSum');
    s.page.showTab(s.homey, 'contract');
    answer(/shadow/);
    answer(/settings/);
    expect(says()).toContain(WAIT);
    expect(says()).not.toContain(nl('settings.tariff.choose'));
    expect(says()).not.toContain(nl('settings.prices.setup_sum_none'));
    answer(/feedin/);
    s.timeouts();
    expect(says()).not.toContain(WAIT);
    expect(says()).toContain('Zonneplan');
  });

  it('it could not be read: then the list, not for ever "Even geduld"', () => {
    const { s, answer } = slow({ 'GET /ems/shadow': SHADOW });
    s.page.showTab(s.homey, 'contract');
    answer();
    s.timeouts();
    expect(text(s, 'priceHelp')).not.toContain(WAIT);
    expect(s.byId('priceHelp').querySelector('#phSupplier')).not.toBeNull();
  });
});

describe('a sheet says that it is loading, in place of empty frames', () => {
  const APPL = ['applAdvice', 'usageBase', 'usageUse', 'usageProfile'];
  const EMPTY = {
    ready: false,
    planned: [],
    views: [],
    settings: { devices: {} },
    unrecorded: [],
    hidden: [],
    groupPlugs: [],
    stale: [],
    plugHints: [],
    usage: null,
    peaks: null,
    peakNames: [],
    lamps: null,
    lampSettings: { devices: {} },
    profile: null,
    holidays: [],
  };

  it('Apparaten: every part, until the answer is in', () => {
    const { s, answer } = slow({ 'GET /appliances': EMPTY });
    s.page.showTab(s.homey, 'appliances');
    // Not at once: a quick answer needs no word.
    expect(waits(s, APPL)).toEqual([]);
    s.timeouts();
    expect(waits(s, APPL)).toEqual(APPL);
    answer();
    expect(waits(s, APPL)).toEqual([]);
    s.timeouts();
    expect(waits(s, APPL)).toEqual([]);
    // Opened again: there is something, so no word about loading.
    s.page.showTab(s.homey, 'prices');
    s.page.showTab(s.homey, 'appliances');
    s.timeouts();
    expect(waits(s, APPL)).toEqual([]);
  });

  it('a fault is said, and nothing next to it says "Even geduld"', () => {
    const { s, answer } = slow({});
    s.page.showTab(s.homey, 'appliances');
    s.timeouts();
    answer(/./, 'HTTP 500');
    s.timeouts();
    expect(text(s, 'applAdvice')).toContain('HTTP 500');
    expect(waits(s, APPL)).toEqual([]);
  });

  it('the other sheets as well, each on its own places', () => {
    for (const [name, ids] of [
      ['prices', ['prices', 'costs']],
      ['sun', ['solar', 'weather']],
      ['battery', ['battEff', 'balance']],
      ['plugs', ['applDevices', 'applLamps']],
      ['settings', ['psGroups']],
    ] as Array<[string, string[]]>) {
      const { s } = slow({});
      // What the page said when it began (the app was not there).
      for (const id of ids) s.byId(id).textContent = '';
      s.page.showTab(s.homey, name);
      s.timeouts();
      expect(waits(s, ids), name).toEqual(ids);
      // Gone from the sheet before the answer: no word is left behind.
      s.page.showTab(s.homey, 'help');
      s.timeouts();
      expect(waits(s, ids), name).toEqual([]);
    }
  });

  it('every sheet of Inzicht and Instellen has it, or says it itself', () => {
    const s = openSettings();
    const own = [
      'report',
      'setup',
      'sources',
      'fuse',
      'notify',
      'record',
      'view',
      'backup',
    ];
    const shell = s.page.HbmShell as { TABS: Array<[string, string[]]> };
    const sheets = shell.TABS.filter(t => /insight|setup/.test(t[0])).flatMap(
      t => t[1]
    );
    expect(
      [...sheets].filter(x => !(x in (s.page.WAITS as object))).sort()
    ).toEqual(own.sort());
    for (const [, ids] of Object.values(
      s.page.WAITS as Record<string, [unknown, string[]]>
    ))
      for (const id of ids) expect(s.byId(id)).toBeInstanceOf(FakeEl);
  });
});
