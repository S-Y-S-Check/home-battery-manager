import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BATTERY_MODEL_KEY,
  batteryModelView,
} from '../../lib/ems/battery-models';
import {
  capacityStored,
  readPlanSettings,
  SETTING_DEFS,
} from '../../lib/ems/plan-settings';
import {
  giveUp,
  nl,
  openSettings,
  said,
  takeBack,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.5.7: the capacity card on tab Instellingen asks the model
 * first (the Sunpura models of lib/ems/battery-models.ts), then what belongs
 * to that model, always with the free field. The model is its own setting
 * and names things only: nothing of the plan settings changes by choosing
 * it. And the save bar: where it goes in a frame higher than the screen.
 */

const root = path.join(__dirname, '../..');
const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
const NBSP = String.fromCharCode(160);
const plain = (s: string): string => s.split(NBSP).join(' ');

function openTab(
  saved?: Record<string, unknown>,
  model?: string,
  powers: { chargeW: number; dischargeW: number } | null = null
): SettingsPage {
  const s = openSettings();
  if (saved) s.settings.planSettings = saved;
  if (model) s.settings[BATTERY_MODEL_KEY] = model;
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
    capStored: capacityStored(s.settings.planSettings),
    device: { minSocPct: 10, maxSocPct: 100 },
    powers,
    solarAdvice: null,
    cold: null,
    ...batteryModelView(
      s.settings[BATTERY_MODEL_KEY],
      readPlanSettings(s.settings.planSettings).values.capKwh
    ),
  });
  s.page.showTab(s.homey, 'settings');
  return s;
}
const card = (s: SettingsPage): FakeEl =>
  s.byId('ps-capKwh').closest('.device')!;
const chips = (s: SettingsPage): string[] =>
  card(s)
    .querySelectorAll('button')
    .filter(b => b.classList.contains('ux3-mod'))
    .map(b => plain(b.textContent));
const pick = (s: SettingsPage, id: string): void => {
  const sel = s.byId('psModel');
  sel.value = id;
  sel.fire('change');
};
const sync = (s: SettingsPage): void =>
  (s.byId('psGroups') as unknown as { oninput: () => void }).oninput();
const note = (s: SettingsPage): string =>
  plain(s.byId('psCapNote').textContent);

describe('Instellen, Accu: which battery model (0.5.7)', () => {
  it('offers every model, "kies" and another brand', () => {
    const s = openTab();
    const options = s
      .byId('psModel')
      .querySelectorAll('option')
      .map(o => plain(o.textContent));
    expect(options).toEqual([
      'Kies je model',
      'S2400',
      'S2400 AC',
      'S4800',
      'U6000',
      'U6000 AC Pro',
      'U8000 AC',
      'Ander model of merk',
    ]);
  });

  // 0.7.2: "tap what you have" stood there without anything to tap.
  it('another brand: fill in the number, also when it is the default', () => {
    const s = openTab(undefined, 'other');
    expect(note(s)).toContain('Vul hierboven in wat jouw accu kan opslaan.');
    expect(note(s)).not.toContain('tik op wat jij hebt');
    // Its battery is 7.2 kWh as well: one tap, and the step is done.
    expect(chips(s)).toEqual(['Klopt: 7,2 kWh']);
    card(s)
      .querySelectorAll('button')
      .find(b => b.classList.contains('ux3-mod'))!
      .click();
    expect(s.settings.planSettings).toMatchObject({ capKwh: 7.2 });
    expect(chips(openTab({ capKwh: 7.2 }, 'other'))).toEqual([]);
    expect(note(openTab(undefined, 'S2400'))).toContain('tik op wat jij hebt');
  });

  it('an install that never chose sees a suggestion, stored nowhere', () => {
    const s = openTab({ capKwh: 7.2, dischargeW: 1100 });
    expect(s.byId('psModel').value).toBe('S2400');
    expect(plain(s.byId('psModelGuess').textContent)).toContain(
      'de app denkt aan een S2400'
    );
    // No proposal for the powers by itself, and another save stores no model.
    expect(s.byId('psModelProp').hidden).toBe(true);
    typeIn(s.byId('ps-dischargeW'), '900');
    expect(s.settings[BATTERY_MODEL_KEY]).toBeUndefined();
    expect(s.settings.planSettings).toEqual({ capKwh: 7.2, dischargeW: 900 });
  });

  it('0.6.6: the tariff stays; 0.7.0: the page reads nothing before it saves', () => {
    const s = openTab({ capKwh: 7.2, exportEur: 0.031 });
    const homey = s.homey as {
      get: (k: string, cb: (e: string | null, v?: unknown) => void) => void;
    };
    homey.get = (_key, cb) => cb('Timeout');
    typeIn(s.byId('ps-chargeW'), '1800');
    expect(s.settings.planSettings).toEqual({
      capKwh: 7.2,
      exportEur: 0.031,
      chargeW: 1800,
    });
  });

  // 0.7.2: the app asks no more of the battery than its settings in Homey
  // allow (800 W for whoever went on at the pairing without looking), and said
  // so nowhere; the plan counted with 2400 W all the same.
  it('says when Homey allows less than the plan uses', () => {
    const s = openTab({ capKwh: 7.2 }, 'S2400', {
      chargeW: 800,
      dischargeW: 800,
    });
    const less = (id: string): string =>
      s.byId(`psLess-${id}`).hidden
        ? ''
        : plain(s.byId(`psLess-${id}`).textContent);
    expect(less('chargeW')).toMatch(
      /^In Homey staat bij deze accu hooguit 800 W\. .* met 2\.400 W rekent\./
    );
    expect(less('dischargeW')).toBe('');
    // As the number changes, before it is saved.
    s.byId('ps-chargeW').value = '800';
    sync(s);
    expect(less('chargeW')).toBe('');
    s.byId('ps-dischargeW').value = '1000';
    sync(s);
    expect(less('dischargeW')).toContain('hooguit 800 W');
    // Not known (more than one battery), or enough: nothing.
    for (const powers of [null, { chargeW: 2400, dischargeW: 800 }]) {
      const x = openTab({ capKwh: 7.2 }, 'S2400', powers);
      expect(x.byId('psLess-chargeW').hidden).toBe(true);
      expect(x.byId('psLess-dischargeW').hidden).toBe(true);
    }
  });

  it('a capacity that fits no model: no model, only the free field', () => {
    const s = openTab({ capKwh: 5 });
    expect(s.byId('psModel').value).toBe('');
    expect(chips(s)).toEqual([]);
    expect(plain(card(s).textContent)).toContain('Kies hierboven je model');
    expect(note(s)).toBe('Gekozen: 5 kWh (een eigen getal).');
  });

  // Owner's readers, 26-12: "dan tel ik de blokken".
  it('on each button the battery itself, with that many modules', () => {
    const s = openTab({ capKwh: 7.2 });
    const row = (): Array<[string, number, number]> =>
      card(s)
        .querySelectorAll('button.ux3-mod')
        .map(b => [
          plain(b.querySelector('.ux3-mod-t > span')!.textContent),
          b.querySelectorAll('.bt-room').length,
          Number(b.querySelector('.bt')!.attrs.height),
        ]);
    const four = row();
    expect(four.map(x => x.slice(0, 2))).toEqual([
      ['1 module', 1],
      ['2 modules', 2],
      ['3 modules', 3],
      ['4 modules', 4],
    ]);
    // In one scale: each one higher than the one before it.
    for (let i = 1; i < 4; i++)
      expect(four[i]![2]).toBeGreaterThan(four[i - 1]![2]);
    // Only a drawing: the words on the button say it.
    const pic = card(s).querySelector('button.ux3-mod > .bt')!;
    expect(pic.attrs['aria-hidden']).toBe('true');
    pick(s, 'S4800');
    expect(row().map(x => x[1])).toEqual([1, 2, 3]);
    pick(s, 'U8000AC');
    expect(row().map(x => x.slice(0, 2))).toEqual([['1 U8000 AC', 1]]);
  });

  it('a model brings its own stack; the field changes only on a tap', () => {
    const s = openTab({ capKwh: 7.2 });
    pick(s, 'S4800');
    expect(chips(s)).toEqual([
      '1 module · 4,8 kWh',
      '2 modules · 9,6 kWh',
      '3 modules · 14,4 kWh',
    ]);
    // Choosing the model did not touch the number.
    expect(s.byId('ps-capKwh').value).toBe('7,2');
    // 0.6.0 (owner, 20-12): "de fabrikant", not the brand.
    expect(note(s)).toContain(
      'Dat past niet bij wat de fabrikant voor een S4800'
    );
    card(s)
      .querySelectorAll('button')
      .filter(b => b.classList.contains('ux3-mod'))[2]!
      .fire('click');
    sync(s);
    expect(s.byId('ps-capKwh').value).toBe('14,4');
    expect(note(s)).toBe('Gekozen: 14,4 kWh, dat zijn 3 modules.');
  });

  // 0.7.2: it knew one module of the S2400 AC, and said of three that they do
  // not fit what the maker gives.
  it('the S2400 AC stacks to four modules, and three of them fit', () => {
    const s = openTab({ capKwh: 7.2 }, 'S2400AC');
    expect(chips(s)).toEqual([
      '1 module · 2,4 kWh',
      '2 modules · 4,8 kWh',
      '3 modules · 7,2 kWh',
      '4 modules · 9,6 kWh',
    ]);
    expect(note(s)).toBe('Gekozen: 7,2 kWh, dat zijn 3 modules.');
    expect(plain(s.byId('psModelBox').textContent)).toContain(
      'er passen er 4 op elkaar (9,6 kWh)'
    );
  });

  it('a model without a stated stack offers one unit and the free field', () => {
    const s = openTab({ capKwh: 7.2 });
    pick(s, 'U8000AC');
    expect(chips(s)).toEqual(['1 U8000 AC · 8 kWh']);
    pick(s, 'U6000');
    expect(chips(s)).toEqual(['1 U6000 · 6 kWh']);
    expect(plain(card(s).textContent)).toContain('uit te breiden tot 24 kWh');
    pick(s, 'other');
    expect(chips(s)).toEqual([]);
    expect(s.byId('psModelProp').hidden).toBe(true);
  });

  it('the powers of the maker are a proposal: stored only on the button', () => {
    const s = openTab({ capKwh: 7.2, dischargeW: 1100 });
    pick(s, 'U8000AC');
    const prop = s.byId('psModelProp');
    expect(prop.hidden).toBe(false);
    expect(plain(prop.textContent)).toContain(
      'laadt een U8000 AC met hooguit 3.680 W en levert hij 800 W'
    );
    expect(plain(prop.textContent)).toContain(
      'laden 2.400 W en ontladen 1.100 W'
    );
    // Nothing changed yet.
    expect(s.byId('ps-chargeW').value).toBe('2400');
    expect(s.byId('ps-dischargeW').value).toBe('1100');
    expect(s.settings.planSettings).toEqual({ capKwh: 7.2, dischargeW: 1100 });
    // 0.7.0: the choice of the model reads the sheet again; it stays there.
    s.timeouts();
    expect(s.byId('psModelProp').hidden).toBe(false);
    s.byId('psModelPropBtn').fire('click');
    expect(s.byId('ps-chargeW').value).toBe('3680');
    expect(s.byId('ps-dischargeW').value).toBe('800');
    // Both at once (800 W is the default, so it is not kept), and one "Terug".
    expect(s.settings.planSettings).toEqual({ capKwh: 7.2, chargeW: 3680 });
    takeBack(s);
    expect(s.settings.planSettings).toEqual({ capKwh: 7.2, dischargeW: 1100 });
    expect(s.byId('ps-chargeW').value).toBe('2400');
    expect(s.byId('ps-dischargeW').value).toBe('1100');
  });

  it('left and opened again: no proposal any more', () => {
    const s = openTab({ capKwh: 7.2, dischargeW: 1100 });
    pick(s, 'U8000AC');
    s.page.showTab(s.homey, 'overview');
    s.page.showTab(s.homey, 'settings');
    expect(s.byId('psModel').value).toBe('U8000AC');
    expect(s.byId('psModelProp').hidden).toBe(true);
  });

  it('powers that are the same already: said, no button', () => {
    const s = openTab({ capKwh: 2.4 });
    pick(s, 'S2400');
    expect(plain(s.byId('psModelProp').textContent)).toContain(
      'Dat staat hieronder al.'
    );
    expect(
      s
        .byId('psModelProp')
        .querySelectorAll('button')
        .filter(b => !b.hidden)
    ).toEqual([]);
  });

  it('a model is stored at once as its own setting, the plan settings as before', () => {
    const s = openTab({ capKwh: 7.2, dischargeW: 1100 });
    pick(s, 'S2400');
    expect(s.settings[BATTERY_MODEL_KEY]).toBe('S2400');
    expect(said(s)).toBe('Model: S2400. Opgeslagen.');
    // There was none: nothing to go back to (the battery keeps it too).
    expect(s.byId('ux3BarBack').hidden).toBe(true);
    expect(s.settings.planSettings).toEqual({ capKwh: 7.2, dischargeW: 1100 });
    // Opened again: chosen, no suggestion line.
    const again = openTab({ capKwh: 7.2, dischargeW: 1100 }, 'S2400');
    expect(again.byId('psModel').value).toBe('S2400');
    expect(again.byId('psModelAsk').hidden).toBe(true);
    // Another one, and back.
    pick(again, 'U8000AC');
    expect(again.settings[BATTERY_MODEL_KEY]).toBe('U8000AC');
    takeBack(again);
    expect(again.settings[BATTERY_MODEL_KEY]).toBe('S2400');
    expect(again.byId('psModel').value).toBe('S2400');
  });

  it('no answer of Homey: the model that was there is back on the screen', () => {
    const s = openTab({ capKwh: 7.2 }, 'S2400');
    delete s.api['POST /page/change'];
    pick(s, 'U8000AC');
    giveUp(s);
    expect(s.byId('psModel').value).toBe('S2400');
    expect(said(s)).toContain(nl('settings.change.why_no_answer'));
    expect(s.settings[BATTERY_MODEL_KEY]).toBe('S2400');
  });

  it('“Ja” at the question makes the suggestion the choice', () => {
    const s = openTab({ capKwh: 7.2, dischargeW: 1100 });
    expect(s.byId('psModelOk').textContent).toBe('Ja, een S2400');
    s.byId('psModelOk').click();
    // The question is gone.
    expect(s.byId('psModelAsk').hidden).toBe(true);
    expect(s.byId('psModel').value).toBe('S2400');
    expect(s.settings[BATTERY_MODEL_KEY]).toBe('S2400');
    expect(s.settings.planSettings).toEqual({ capKwh: 7.2, dischargeW: 1100 });
  });

  it('a charge power near all a 16 A group gives: the group is named', () => {
    const s = openTab({ capKwh: 7.2 });
    const text = (): string => plain(s.byId('psModelProp').textContent);
    pick(s, 'U8000AC');
    expect(text()).toContain('Een groep van 16 A in de meterkast');
    expect(text()).toContain('voordat je 3.680 W invult');
    pick(s, 'U6000');
    expect(text()).toContain('voordat je 3.500 W invult');
    // 3 000 W and lower: no such line.
    pick(s, 'U6000ACPRO');
    expect(text()).not.toContain('16 A');
    pick(s, 'S4800');
    expect(text()).not.toContain('16 A');
  });

  it('both languages have every text of the card', () => {
    // The part of the page that draws the card.
    const part = html.slice(
      html.indexOf('function psModelNow('),
      html.indexOf('// One field as a card.')
    );
    const keys = [...part.matchAll(/'((?:cap|model)_[a-z0-9_]+)'/g)].map(
      m => m[1]!
    );
    expect(keys.length).toBeGreaterThan(15);
    for (const lang of ['nl', 'en']) {
      const texts = (
        JSON.parse(
          readFileSync(path.join(root, `locales/${lang}.json`), 'utf8')
        ) as { settings: { plan_settings: Record<string, string> } }
      ).settings.plan_settings;
      for (const k of keys) expect(texts[k], `${lang} ${k}`).toBeTruthy();
    }
  });
});

describe('the save bar in a frame higher than the screen (0.5.7)', () => {
  const s = openSettings();
  const top = (
    viewH: number,
    scrollY: number,
    seenBottom: number | null,
    barH: number,
    flowTop: number
  ): number | null =>
    s.page.ux3FloatTop(viewH, scrollY, seenBottom, barH, flowTop) as
      number | null;

  it('a window in view to its lower edge keeps the sticky bar', () => {
    expect(top(760, 1200, 760, 80, 5000)).toBeNull();
    expect(top(760, 0, 757, 80, 5000)).toBeNull();
  });

  it('a frame as high as the page: the bar lies at the lower edge in view', () => {
    // Frame of 6 000 px, the screen shows its part up to 1 700.
    expect(top(6000, 0, 1700, 80, 5900)).toBe(1700 - 80 - 8);
    // Only the first 300 px in view.
    expect(top(6000, 0, 300, 80, 5900)).toBe(212);
    // Less in view than the bar is high: never above the page.
    expect(top(6000, 0, 40, 80, 5900)).toBe(0);
  });

  it('the end of the page in view: the bar stands where it belongs', () => {
    expect(top(6000, 0, 5995, 80, 5900)).toBeNull();
  });

  it('nothing known (no answer yet, or nothing in view): left alone', () => {
    expect(top(6000, 0, null, 80, 5900)).toBeNull();
    expect(top(6000, 0, NaN, 80, 5900)).toBeNull();
  });

  it('a frame that scrolls itself but is cut off below counts its scroll', () => {
    expect(top(2000, 500, 700, 80, 9000)).toBe(500 + 700 - 88);
  });

  it('a browser without the watch keeps the old bar (no error)', () => {
    expect(() => s.page.ux3Float()).not.toThrow();
    expect(html).toContain('.ux3-bar.ux3-float');
  });

  it('the window grows while the bar shows: the bar follows the new lower edge', () => {
    // As in a browser: a piece gets word when it is watched (again), not
    // when only its height changes while it stays wholly in view.
    const p = openSettings();
    const bar = p.byId('ux3Bar') as unknown as Record<string, unknown>;
    const body = p.page.document.body as Record<string, unknown>;
    bar.hidden = false;
    bar.offsetHeight = 70;
    bar.getBoundingClientRect = () => ({ top: 5000, bottom: 5070 });
    body.getBoundingClientRect = () => ({ top: 0, bottom: 5070 });
    body.removeChild = () => undefined;
    p.page.addEventListener = () => undefined;
    p.page.scrollY = 0;
    p.page.innerHeight = 400;
    type Rail = {
      style: Record<string, string>;
      getAttribute(k: string): string;
    };
    type Entry = {
      target: Rail;
      isIntersecting: boolean;
      intersectionRect: { height: number; bottom: number };
    };
    let watched = 0;
    p.page.IntersectionObserver = class {
      constructor(private readonly cb: (e: Entry[]) => void) {}
      observe(r: Rail): void {
        watched++;
        // Asked later, as a browser does: the height is set by then.
        p.page.setTimeout(() => {
          const top = parseFloat(r.style.top ?? '0');
          const h = parseFloat(r.style.height ?? '0');
          this.cb([
            {
              target: r,
              isIntersecting: true,
              intersectionRect: { height: h, bottom: top + h },
            },
          ]);
        });
      }
      unobserve(): void {}
      disconnect(): void {}
    };
    const cls = (): string => String(bar.className);
    const style = bar.style as Record<string, string>;
    p.page.ux3Float();
    p.timeouts();
    expect(cls()).not.toContain('ux3-float');
    // 400 to 560: one piece of 600 px before and after.
    p.page.innerHeight = 560;
    p.page.ux3Float();
    p.timeouts();
    expect(watched).toBe(2);
    expect(cls()).not.toContain('ux3-float');
    expect(style.top ?? '').toBe('');
    // The same height again: nothing is asked twice.
    p.page.ux3Float();
    expect(watched).toBe(2);
  });

  // 0.5.8 (owner, 19-12: the bar hung at two thirds of the phone screen): the
  // page asks again by itself what is in view. A frame of 6 000 px of which
  // the screen shows the part up to `seen.bottom`.
  function tallFrame(viewport?: Record<string, unknown>): {
    p: SettingsPage;
    bar: Record<string, unknown>;
    style: Record<string, string>;
    seen: { bottom: number };
    asked: () => number;
  } {
    const p = openSettings();
    const bar = p.byId('ux3Bar') as unknown as Record<string, unknown>;
    const body = p.page.document.body as Record<string, unknown>;
    bar.hidden = false;
    bar.offsetHeight = 80;
    bar.getBoundingClientRect = () => ({ top: 5900, bottom: 5980 });
    body.getBoundingClientRect = () => ({ top: 0, bottom: 5980 });
    body.removeChild = () => undefined;
    p.page.addEventListener = () => undefined;
    p.page.scrollY = 0;
    p.page.innerHeight = 6000;
    if (viewport) p.page.visualViewport = viewport;
    const seen = { bottom: 1000 };
    let asked = 0;
    type Rail = { style: Record<string, string> };
    type Entry = {
      target: Rail;
      isIntersecting: boolean;
      intersectionRect: { height: number; bottom: number };
    };
    p.page.IntersectionObserver = class {
      constructor(private readonly cb: (e: Entry[]) => void) {}
      observe(r: Rail): void {
        asked++;
        p.page.setTimeout(() => {
          const top = parseFloat(r.style.top ?? '0');
          const low = Math.min(
            top + parseFloat(r.style.height ?? '0'),
            seen.bottom
          );
          this.cb([
            {
              target: r,
              isIntersecting: low > top,
              intersectionRect: { height: low - top, bottom: low },
            },
          ]);
        });
      }
      unobserve(): void {}
      disconnect(): void {}
    };
    return {
      p,
      bar,
      style: bar.style as Record<string, string>,
      seen,
      asked: () => asked,
    };
  }

  it('what is in view changes without any event: the bar follows within a second', () => {
    const { p, bar, style, seen } = tallFrame();
    p.page.ux3Float();
    p.timeouts();
    expect(String(bar.className)).toContain('ux3-float');
    expect(style.top).toBe('912px');
    // The keyboard closed, say: more is in view, nobody tells the page.
    seen.bottom = 1700;
    p.intervals();
    // The old place stays until the fresh answer is in (no jump).
    expect(style.top).toBe('912px');
    expect(String(bar.className)).toContain('ux3-float');
    p.timeouts();
    expect(style.top).toBe('1612px');
  });

  it('the bar hidden again: the heartbeat stops', () => {
    const { p, bar, asked } = tallFrame();
    p.page.ux3Float();
    p.timeouts();
    p.intervals();
    const before = asked();
    expect(before).toBeGreaterThan(10);
    bar.hidden = true;
    p.page.ux3Float();
    p.intervals();
    p.timeouts();
    expect(asked()).toBe(before);
    // Shown again: one heartbeat, not two.
    bar.hidden = false;
    p.page.ux3Float();
    p.page.ux3Float();
    const shown = asked();
    p.intervals();
    expect(asked()).toBe(shown + 10);
  });

  it('the visible part changes (keyboard of the phone): asked again', () => {
    const saved: Record<string, () => void> = {};
    const { p, style, seen, asked } = tallFrame({
      addEventListener: (type: string, f: () => void) => {
        saved[type] = f;
      },
    });
    p.page.ux3Float();
    p.timeouts();
    expect(style.top).toBe('912px');
    const before = asked();
    seen.bottom = 1700;
    saved.resize!();
    expect(asked()).toBe(before + 10);
    p.timeouts();
    expect(style.top).toBe('1612px');
    seen.bottom = 1300;
    saved.scroll!();
    p.timeouts();
    expect(style.top).toBe('1212px');
  });

  it('a browser without visualViewport: no error, the bar still placed', () => {
    const { p, style } = tallFrame();
    expect(p.page.visualViewport).toBeUndefined();
    expect(() => p.page.ux3Float()).not.toThrow();
    p.timeouts();
    expect(style.top).toBe('912px');
  });
});
