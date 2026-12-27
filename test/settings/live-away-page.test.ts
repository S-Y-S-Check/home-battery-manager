import { describe, expect, it } from 'vitest';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.5.9: Live steers (`steer.live.active`), but the battery is not connected
 * since a moment (`steer.live.awaySince`): the app waits and writes nothing.
 * Every place that shows the Live state then says "wacht, stuurt nu niet"
 * and since when, instead of "de app stuurt": tab Sturing, and tab Vandaag.
 * 0.7.0, round 2: on tab Vandaag the heading says that there is no contact,
 * and "Moet ik iets doen?" the sentence itself, once.
 */

const read = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');

const SINCE = Date.parse('2026-12-20T13:05:00Z');
/** The moment as the page writes it (the clock of this computer). */
const HM = ((d: Date): string =>
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`)(
  new Date(SINCE)
);
const AWAY_TEXT = nl('settings.overview.live_away').replace('{hm}', HM);
/** The clock of the page: that same day. */
const NOW = SINCE + 21 * 60_000;
const page = (): SettingsPage => openSettings({ nowMs: NOW });

/** The heading of tab Vandaag. */
const HEAD = `Geen contact met je accu sinds ${HM}`;

const STEERS = { active: true, interlock: { ok: true, reasons: [] } };
/** `active` stays true: Live did not let go, it waits for the battery. */
const AWAY = {
  active: true,
  interlock: { ok: false, reasons: ['de accu is niet verbonden'] },
  awaySince: SINCE,
};
const LAST = { a0: 'G2400', soc: 62, soc0: 62, res: 30, min: 10 };

const status = (live: object, mode = 'live'): object => ({
  lastRunAt: SINCE + 20 * 60_000,
  last: LAST,
  steer: { mode, selfMode: 'device', live },
});

/** The words of the mode, as they stand above every sheet (0.7.0). */
const words = (s: SettingsPage, st: object): string => {
  s.page.shellMode(s.homey, { status: st });
  return read(s.byId('shMode').textContent);
};

describe('the sentence itself', () => {
  it('names the fact, since when, and where to look', () => {
    expect(AWAY_TEXT).toContain(`De accu is sinds ${HM} niet verbonden.`);
    expect(AWAY_TEXT).toContain('laatste opdracht');
    // 0.6.0 (owner, 20-12): "de app van de fabrikant", not its name.
    expect(AWAY_TEXT).toContain('de app van de fabrikant');
    expect(AWAY_TEXT).not.toContain('{');
  });

  it('only while Live is chosen and the status has the moment', () => {
    const s = openSettings();
    expect(s.page.liveAwaySince(status(AWAY))).toBe(SINCE);
    expect(s.page.liveAwaySince(status(STEERS))).toBeNull();
    expect(s.page.liveAwaySince(status(AWAY, 'shadow'))).toBeNull();
    expect(s.page.liveAwaySince({})).toBeNull();
    expect(
      s.page.liveAwaySince(status({ ...AWAY, awaySince: 'x' }))
    ).toBeNull();
    expect(s.page.steeringNow(status(STEERS))).toBe(true);
    expect(s.page.steeringNow(status(AWAY))).toBe(false);
  });
});

describe('tab Sturing', () => {
  const steer = (live: object): { text: string; now: FakeEl } => {
    const s = page();
    s.page.renderSteer(s.homey, status(live));
    return {
      text: read(s.byId('steerStatus').textContent),
      now: s.byId('steerNow'),
    };
  };

  it('Live steers: as before', () => {
    const r = steer(STEERS);
    expect(read(r.now.textContent)).toBe(read(nl('settings.steer.now_live')));
    expect(r.now.classList.contains('ok')).toBe(true);
    expect(r.text).not.toContain('niet verbonden');
  });

  it('the battery is away: waits, the reason and since when', () => {
    const r = steer(AWAY);
    expect(read(r.now.textContent)).toBe(
      read(`${nl('settings.overview.steer_live_wait')}. ${AWAY_TEXT}`)
    );
    expect(r.now.classList.contains('bad')).toBe(true);
    expect(r.now.classList.contains('ok')).toBe(false);
    expect(r.text).toContain('Live · wacht, stuurt nu niet');
    expect(r.text).toContain(`de accu is niet verbonden`);
    expect(r.text).toContain(`sinds ${HM} niet verbonden`);
    expect(r.text).not.toContain(read(nl('settings.steer.now_live')));
  });

  it('stays so when the group is drawn after it', () => {
    const s = page();
    s.page.renderSteer(s.homey, status(AWAY));
    s.page.steerNowText(s.homey);
    expect(read(s.byId('steerNow').textContent)).toContain(
      `sinds ${HM} niet verbonden`
    );
  });
});

describe('tab Plan', () => {
  const mode = (live: object): string => {
    const s = page();
    s.page.ux4PlanMode(s.homey, { status: status(live) }, SINCE + 20 * 60_000);
    return read(s.byId('planMode').textContent);
  };

  it('Live steers: nothing to say at the plan (the mode stands above)', () => {
    expect(mode(STEERS)).toBe('');
  });

  it('the battery is away: why this plan is not carried out, in short', () => {
    expect(mode(AWAY)).toBe(read(nl('settings.notice.plan_away')));
  });
});

describe('away for so long that the plan is empty as well', () => {
  // After ten minutes the charge is too old to plan with (`planner.ts`).
  const old = {
    ...(status(AWAY) as object),
    last: { ...LAST, safe: 'SoC 12 min oud' },
  };
  it('it is still the battery that is said, not that there is no plan', () => {
    const s = page();
    expect(words(s, old)).toBe('Live · wacht, stuurt nu niet');
    const line = s.page.ovModeLine(s.homey, old) as FakeEl;
    expect(read(line.textContent)).toContain(read(AWAY_TEXT));
    s.page.renderSteer(s.homey, old);
    expect(read(s.byId('steerNow').textContent)).toContain(read(AWAY_TEXT));
    const now = s.page.nowCard(s.homey, { status: old }) as FakeEl;
    expect(read(now.textContent)).toContain(HEAD);
    // And under "Moet ik iets doen?", also without the steps: one line.
    const lines = s.page.attentionLines(s.homey, { status: old }) as Array<
      [string]
    >;
    expect(lines.map(l => read(l[0]))).toEqual([read(AWAY_TEXT)]);
  });
  it('also when it went away since the last look at the safety lock', () => {
    const live = { ...STEERS, awaySince: SINCE };
    const just = { ...(status(live) as object), lastError: 'x' };
    expect(words(openSettings(), just)).toBe('Live · wacht, stuurt nu niet');
  });
});

describe('tab Vandaag', () => {
  it('the mode above every sheet waits; what it means says since when', () => {
    const s = page();
    const why = (live: object): string =>
      read(
        (s.page.ovModeLine(s.homey, status(live)) as FakeEl).querySelector(
          '.ux1-mode-why'
        )!.textContent
      );
    expect(words(s, status(STEERS))).toBe('Live · de app stuurt');
    expect(why(STEERS)).not.toContain('niet verbonden');
    expect(words(s, status(AWAY))).toBe('Live · wacht, stuurt nu niet');
    expect(why(AWAY)).toBe(read(AWAY_TEXT));
  });

  it('0.7.0: said once on the tab: in what to do, not again in the top', () => {
    const s = page();
    s.page.renderOverview(s.homey, { status: status(AWAY) });
    const all = read(s.byId('overview').textContent);
    expect(all.split(read(AWAY_TEXT))).toHaveLength(2);
    expect(read(s.byId('ovStartCard').textContent)).toContain(read(AWAY_TEXT));
    expect(read(s.byId('ovNowCard').textContent)).toContain(HEAD);
  });

  it('the card Nu: the plan is not carried out, why and since when', () => {
    const card = (live: object): string => {
      const s = page();
      return read(
        (s.page.nowCard(s.homey, { status: status(live) }) as FakeEl)
          .textContent
      );
    };
    const on = card(STEERS);
    expect(on).not.toContain('niet verbonden');
    expect(on).not.toContain(read(nl('settings.overview.plan_live_wait')));
    const away = card(AWAY);
    expect(away).toContain(read(nl('settings.overview.plan_live_wait')));
    expect(away).toContain('Waarom: de accu is niet verbonden.');
    expect(away).toContain(HEAD);
  });
});

describe('review: nobody else is named while the battery is away', () => {
  // The socket meter is its own device: it keeps measuring the charge.
  const withMeter = (live: object): object => ({
    ...status(live),
    meters: { socketW: 2438, p1W: 2838, at: SINCE + 20 * 60_000 },
  });
  const WHO = read(nl('settings.overview.who_other')).toLowerCase();

  it('card Nu: no line of who steers under "Geen contact met je accu"', () => {
    const card = (live: object): FakeEl => {
      const s = page();
      return s.page.nowCard(s.homey, { status: withMeter(live) }) as FakeEl;
    };
    const away = card(AWAY);
    expect(read(away.textContent)).toContain(HEAD);
    // Its own meter goes on, but what the battery does is not known.
    expect(read(away.textContent)).not.toContain('2438');
    expect(read(away.textContent).toLowerCase()).not.toContain(WHO);
    expect(away.querySelector('.ux1-who')).toBeNull();
    // Live let go for another reason: the line of who steers as before.
    const other = card({ active: false, interlock: { ok: true, reasons: [] } });
    expect(other.querySelector('.ux1-who')).not.toBeNull();
    expect(card(STEERS).querySelector('.ux1-who')).toBeNull();
  });

  it('Inzicht, Accu, Nu: the same', () => {
    const more = (live: object): string => {
      const s = openSettings({ nowMs: SINCE + 21 * 60_000 });
      s.page.lastShadow = { status: withMeter(live) };
      const card = s.page.el('div') as FakeEl;
      s.page.ux4BattNowMore(s.homey, card);
      return read(card.textContent).toLowerCase();
    };
    expect(more(AWAY)).not.toContain(WHO);
    expect(
      more({ active: false, interlock: { ok: true, reasons: [] } })
    ).toContain(WHO);
  });
});
