import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { nl, openSettings, today, type FakeEl } from './page-runner';

/**
 * 0.5.3: the card "Nu" on tab Overzicht. In Schaduw another
 * steering (Sunpura AI) has the battery: the action there is the app's
 * plan, not what happens (owner, 18-12 14:10: the card said "accu levert
 * niet" while the tile under it said the battery gave 404 W). In Live
 * nothing changes; Uit plans nothing, so no old plan is shown as now.
 * Review: Live counts as steering only while the status says so
 * (`steer.live.active`); Live chosen but waiting shows the plan too.
 */

/** The text with plain spaces, as it reads. */
const read = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');

type Mode = 'off' | 'shadow' | 'live' | undefined;

interface Last {
  a0: string;
  soc: number;
  soc0: number;
  res: number | null;
  min: number;
  w0?: number;
  safe?: string;
}

const HOLD: Last = { a0: 'HOLD', soc: 62, soc0: 62, res: 30, min: 10 };

/** Live really steers (`LiveStatus.active`), the safety lock is open. */
const STEERS = { active: true, interlock: { ok: true, reasons: [] } };
/** 0.5.3 (review): Live chosen, but the battery is away: Live waits. */
const WAITS = {
  active: false,
  interlock: { ok: false, reasons: ['de accu is niet verbonden'] },
};

function card(
  last: Last,
  mode: Mode,
  opts: { __?: (k: string) => string; now?: object; live?: object } = {}
): FakeEl {
  const s = openSettings();
  if (opts.now) s.page.ovNow = opts.now;
  const homey = opts.__ ? { __: opts.__ } : s.homey;
  const live = opts.live ?? (mode === 'live' ? STEERS : undefined);
  return s.page.nowCard(homey, {
    status: {
      lastRunAt: 1,
      last,
      ...(mode === undefined
        ? {}
        : {
            steer: { mode, selfMode: 'device', ...(live ? { live } : {}) },
          }),
    },
  }) as FakeEl;
}

const text = (c: FakeEl): string => read(c.textContent);
const RESERVE = 'reserve voor stroomuitval (noodstroomreserve) 30 %';
const badge = (c: FakeEl): string | null => {
  const b = c.querySelector('.act');
  return b === null ? null : read(b.textContent);
};

describe('"Nu" in Schaduw: the plan of the app, not a fact', () => {
  it('the day of 18-12 14:10: hold in the plan, the battery gives 404 W', () => {
    const c = card(HOLD, 'shadow', {
      now: { at: Date.now(), socPct: 62, socketW: -404, p1W: 10, houseW: 414 },
    });
    const t = text(c);
    expect(t).toContain('Plan van de app: Bewaren');
    expect(t).toContain(
      'Zo zou de app nu sturen; in Schaduw voert hij dit plan niet uit.'
    );
    // No longer "accu levert niet" next to a tile that says it does.
    expect(t).not.toContain(nl('settings.shadow.act_hold_note'));
    expect(t).not.toContain('levert niet');
    expect(t).toContain('levert');
    expect(badge(c)).toBe('Bewaren');
  });

  it('without a steering in the status nothing is said of Schaduw (0.6.9)', () => {
    const t = text(card(HOLD, undefined));
    expect(t).toContain(nl('settings.overview.plan_label'));
    expect(t).not.toContain('Schaduw');
    expect(t).not.toContain(nl('settings.shadow.act_hold_note'));
  });

  it('the reserve stays, as what the plan holds', () => {
    const c = card({ ...HOLD, soc: 31, soc0: 31 }, 'shadow');
    const t = text(c);
    expect(badge(c)).toBe(nl('settings.shadow.act_res'));
    expect(t).toContain('Plan van de app: Noodstroomreserve');
    expect(t).toContain('30 % bewaren');
    expect(t).not.toContain(nl('settings.shadow.act_res_note'));
    expect(t).not.toContain('levert niet');
    // 0.7.2: the dashes in the battery and their words stay.
    expect(c.querySelectorAll('.bt-res')).toHaveLength(2);
    expect(t).toContain(RESERVE);
  });

  it('a power and the group stay: they are the plan too', () => {
    const charge = text(card({ ...HOLD, a0: 'G2400' }, 'shadow'));
    expect(charge).toContain('Plan van de app: Laden uit het net 2.400 W');
    const cap = text(card({ ...HOLD, a0: 'G2400', w0: 1100 }, 'shadow'));
    expect(cap).toContain(
      'Laden uit het net 1.100 W (' + nl('settings.shadow.cap_why') + ')'
    );
    expect(cap).toContain(nl('settings.overview.plan_shadow'));
    const self = text(
      card({ ...HOLD, a0: 'SELF', soc: 10, soc0: 10, res: null }, 'shadow')
    );
    // P20 (question A): at the limit and still, the plan reads "Leeg".
    expect(self).toContain('Plan van de app: Leeg minimum bereikt (10 %)');
  });

  it('a plan on the safe side: self-consumption, as the plan', () => {
    const t = text(card({ ...HOLD, safe: 'geen prijzen' }, 'shadow'));
    expect(t).toContain('Plan van de app: Levert aan het huis zelfconsumptie');
    expect(t).toContain(nl('settings.overview.plan_shadow'));
  });
});

describe('"Nu" in Live and Uit', () => {
  it('Live: as before, the action is what the app does', () => {
    const c = card(HOLD, 'live');
    const t = text(c);
    expect(badge(c)).toBe('Bewaren');
    expect(t).toContain('Bewaren ' + nl('settings.shadow.act_hold_note'));
    expect(t).not.toContain(nl('settings.overview.plan_label'));
    expect(t).not.toContain(nl('settings.overview.plan_shadow'));
    const res = text(card({ ...HOLD, soc: 31, soc0: 31 }, 'live'));
    expect(res).toContain(nl('settings.shadow.act_res_note') + ' 30 %)');
    expect(res).not.toContain('30 % bewaren');
  });

  it('Live chosen but waiting (battery away): the plan, and why', () => {
    const c = card(HOLD, 'live', {
      live: WAITS,
      now: { at: Date.now(), socPct: 62, socketW: -404, p1W: 10, houseW: 414 },
    });
    const t = text(c);
    expect(badge(c)).toBe('Bewaren');
    expect(t).toContain('Plan van de app: Bewaren');
    expect(t).not.toContain(nl('settings.shadow.act_hold_note'));
    expect(t).not.toContain('levert niet');
    expect(t).toContain(
      'Live staat aan, maar de app voert het plan nu niet uit: dit is alleen zijn plan.'
    );
    expect(t).toContain('Waarom: de accu is niet verbonden.');
    // Not the sentence of Schaduw: Live is what was chosen.
    expect(t).not.toContain(nl('settings.overview.plan_shadow'));
    const res = text(
      card({ ...HOLD, soc: 31, soc0: 31 }, 'live', { live: WAITS })
    );
    expect(res).toContain('30 % bewaren');
    expect(res).not.toContain(nl('settings.shadow.act_res_note'));
  });

  it('Live handed back (no reasons): the plan, without a "why" line', () => {
    for (const live of [
      { active: false, interlock: { ok: true, reasons: [] } },
      { active: false },
      undefined,
    ]) {
      const s = openSettings();
      const c = s.page.nowCard(s.homey, {
        status: {
          lastRunAt: 1,
          last: HOLD,
          steer: {
            mode: 'live',
            selfMode: 'device',
            ...(live ? { live } : {}),
          },
        },
      }) as FakeEl;
      const t = text(c);
      expect(t, JSON.stringify(live)).toContain(
        nl('settings.overview.plan_label')
      );
      expect(t).toContain(nl('settings.overview.plan_live_wait'));
      expect(t).not.toContain('Waarom:');
      expect(t).not.toContain(nl('settings.shadow.act_hold_note'));
    }
  });

  it('0.7.0: Live steers, or Live waits: above every sheet, not again here', () => {
    const top = (live: object): string => {
      const s = openSettings();
      const r = {
        status: {
          lastRunAt: 1,
          last: HOLD,
          steer: { mode: 'live', selfMode: 'device', live },
        },
      };
      s.page.shellMode(s.homey, r);
      s.page.renderShadow(s.homey, r);
      s.page.renderOverview(s.homey, r);
      const line = s.byId('shMode');
      expect(read(today(s).textContent)).not.toContain(read(line.textContent));
      return (
        read(line.textContent) + '|' + line.querySelector('.sh-lamp')!.className
      );
    };
    expect(top(STEERS)).toBe('Live · de app stuurt|sh-lamp sh-steers');
    expect(top(WAITS)).toBe('Live · wacht, stuurt nu niet|sh-lamp sh-waits');
  });

  it('Uit: no old plan as now, but that the app plans and steers nothing', () => {
    const c = card({ ...HOLD, a0: 'G2400', w0: 1100 }, 'off');
    const t = text(c);
    expect(badge(c)).toBeNull();
    expect(t).toContain(nl('settings.steer.now_off'));
    expect(t).not.toContain(nl('settings.overview.plan_label'));
    expect(t).not.toContain(nl('settings.overview.plan_shadow'));
    expect(t).not.toContain('2.400 W');
    expect(t).not.toContain('1.100 W');
    // The charge and the reserve line stay.
    expect(t).toContain('62 %');
    expect(t).toContain(RESERVE);
  });

  it('review: the group guard may still act; Uit says so, as tab Sturing does', () => {
    const off = (steer: object): string => {
      const s = openSettings();
      return text(
        s.page.nowCard(s.homey, {
          status: {
            lastRunAt: 1,
            last: HOLD,
            steer: { mode: 'off', selfMode: 'device', ...steer },
          },
        }) as FakeEl
      );
    };
    const exception = nl('settings.steer.now_group');
    expect(off({ groupMayAct: true })).toContain(
      nl('settings.steer.now_off') + ' ' + exception
    );
    for (const steer of [{ groupMayAct: false }, {}]) {
      expect(off(steer), JSON.stringify(steer)).toContain(
        nl('settings.steer.now_off')
      );
      expect(off(steer), JSON.stringify(steer)).not.toContain(exception);
    }
    // Schaduw and a Live that waits speak of the plan, not of the battery:
    // the group guard may write a ceiling there too.
    for (const key of ['plan_shadow', 'plan_live_wait']) {
      expect(nl('settings.overview.' + key), key).not.toMatch(/stuurt/);
    }
  });
});

describe('"Nu" in English', () => {
  const en = JSON.parse(readFileSync('locales/en.json', 'utf8')) as object;
  const __ = (key: string): string =>
    key
      .split('.')
      .reduce<unknown>(
        (o, k) => (o as Record<string, unknown>)?.[k],
        en
      ) as string;

  it('Shadow: the app’s plan, one plain sentence', () => {
    const t = text(card(HOLD, 'shadow', { __ }));
    expect(t).toContain("App's plan: Hold");
    expect(t).toContain(
      'What the app would do now; in Shadow it does not carry out this plan.'
    );
    expect(t).not.toContain(__('settings.shadow.act_hold_note'));
    expect(
      text(card({ ...HOLD, soc: 31, soc0: 31 }, 'shadow', { __ }))
    ).toContain('Backup reserve hold at 30 %');
  });

  it('Off and Live', () => {
    expect(text(card(HOLD, 'off', { __ }))).toContain(
      'Off: the app neither plans nor steers.'
    );
    const live = text(card(HOLD, 'live', { __ }));
    expect(live).toContain('Hold ' + __('settings.shadow.act_hold_note'));
    expect(live).not.toContain("App's plan");
    // 0.5.3 (review): Live chosen, but waiting.
    const waits = text(card(HOLD, 'live', { __, live: WAITS }));
    expect(waits).toContain("App's plan: Hold");
    expect(waits).toContain(
      'Live is on, but the app is not carrying out the plan right now: this is only its plan.'
    );
    expect(waits).toContain('Why: ');
    expect(waits).not.toContain(__('settings.shadow.act_hold_note'));
  });

  it('the new texts exist in both languages with the same placeholders', () => {
    const nlTexts = JSON.parse(readFileSync('locales/nl.json', 'utf8')) as {
      settings: { overview: Record<string, string> };
    };
    const enTexts = en as typeof nlTexts;
    for (const key of [
      'plan_label',
      'plan_shadow',
      'plan_res',
      'plan_live_wait',
      'plan_live_why',
      'steer_live_wait',
    ]) {
      const a = nlTexts.settings.overview[key]!;
      const b = enTexts.settings.overview[key]!;
      expect(a, key).toBeTruthy();
      expect(b, key).toBeTruthy();
      expect(b.match(/\{\w+\}/g) ?? [], key).toEqual(a.match(/\{\w+\}/g) ?? []);
    }
  });
});
