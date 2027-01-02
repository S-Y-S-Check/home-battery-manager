import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { batteryModelView } from '../../lib/ems/battery-models';
import {
  capacityStored,
  readPlanSettings,
  SETTING_DEFS,
} from '../../lib/ems/plan-settings';
import {
  choose,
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
 * 0.5.6: the three tabs a new user sets up, in the order of the row
 * "Instellen": Bronnen, Instellingen, Sturing en schema. What must be
 * checked once comes first, the fine tuning is closed with what is set in
 * its summary line, the two limits that go to the battery and "Alles terug
 * naar standaard" ask first. 0.7.0: every choice is saved when it is made;
 * the bar at the bottom says so, with a way back.
 */

const root = path.join(__dirname, '../..');
const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
const locale = (lang: string): Record<string, Record<string, string>> =>
  (
    JSON.parse(
      readFileSync(path.join(root, `locales/${lang}.json`), 'utf8')
    ) as {
      settings: Record<string, Record<string, string>>;
    }
  ).settings;

const NBSP = String.fromCharCode(160);
const plain = (s: string): string => s.split(NBSP).join(' ');
const ps = (k: string): string => nl('settings.plan_settings.' + k);

type Confirm = (
  text: string,
  icon: string,
  done: (e: null, yes: boolean) => void
) => void;
/** Every question the page asks, answered with `yes`. */
function answer(s: SettingsPage, yes: boolean): string[] {
  const asked: string[] = [];
  (s.homey as { confirm: Confirm }).confirm = (text, _icon, done) => {
    asked.push(plain(text));
    done(null, yes);
  };
  return asked;
}

function openTab(
  saved?: Record<string, unknown>,
  device: { minSocPct: number; maxSocPct: number } | null = {
    minSocPct: 10,
    maxSocPct: 100,
  },
  nested = false
): SettingsPage {
  const s = openSettings({ nested });
  if (saved) s.settings.planSettings = saved;
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
    capStored: capacityStored(s.settings.planSettings),
    device,
    solarAdvice: null,
    cold: null,
    // 0.5.7: the battery models, as the app answers.
    ...batteryModelView(
      s.settings.batteryModel,
      readPlanSettings(s.settings.planSettings).values.capKwh
    ),
  });
  s.api['PUT /battery/limits'] = () => ({ ok: true });
  s.page.showTab(s.homey, 'settings');
  return s;
}
const type = (s: SettingsPage, id: string, value: string): void => {
  const field = s.byId(id);
  field.value = value;
  field.fire('input');
  (s.byId('psGroups') as unknown as { oninput: () => void }).oninput();
};
const folds = (s: SettingsPage): FakeEl[] =>
  s
    .byId('psGroups')
    .children.filter(
      (c): c is FakeEl => typeof c !== 'string' && c.tag === 'details'
    );

describe('Instellen, Accu: check once, then fine tuning', () => {
  it('first the three that differ per house, the rest in closed groups', () => {
    const s = openTab({ dischargeW: 1100 });
    const box = s.byId('psGroups');
    const titles = box.children
      .filter((c): c is FakeEl => typeof c !== 'string' && c.tag === 'h3')
      .map(c => c.textContent);
    expect(titles).toEqual(['Eén keer nakijken', 'Fijnafstelling']);
    // 0.7.0: above them the question which model it is, while nobody said.
    expect((box.children[0] as FakeEl).id).toBe('psModelAsk');
    // Outside the folds: the three to check, and (final review 0.5.6) the
    // one tick of the profile, at the end of the fine tuning.
    const open = box.children
      .filter((c): c is FakeEl => typeof c !== 'string' && c.tag === 'div')
      .map(c => c.querySelector('.head')?.textContent)
      .filter(Boolean);
    expect(open).toEqual([
      'Bruikbare capaciteit (kWh)',
      'Laadvermogen (W)',
      'Ontlaadvermogen (W)',
      'Slim verbruiksprofiel',
    ]);
    // "Kijk de drie bovenste één keer na": exactly three blocks stand
    // between the two headings (page-12).
    const kids = box.children.filter((c): c is FakeEl => typeof c !== 'string');
    const heads = kids.filter(c => c.tag === 'h3');
    expect(
      kids
        .slice(kids.indexOf(heads[0]!) + 1, kids.indexOf(heads[1]!))
        .filter(c => c.tag !== 'p')
        .map(c => c.querySelector('.head')?.textContent)
    ).toEqual(open.slice(0, 3));
    expect(nl('settings.plan_settings.intro')).toContain('drie bovenste');
    // What must match the Sunpura app says so, in sight.
    expect(s.byId('ps-chargeW').closest('.device')!.textContent).toContain(
      'Vul hier hetzelfde getal in'
    );
    const groups = folds(s);
    expect(groups.map(g => g.id)).toEqual([
      'psTune', // final review 0.5.6: the recalculation is a fold too
      'psFold-limits',
      'psFold-eff',
      'psFold-plan',
      'psFold-solar',
      'psFold-trade',
      'psFold-cold',
    ]);
    // Final review 0.5.6 (page-6, page-12): around the groups, in order:
    // the recalculation (a fold too), the line for more batteries, the
    // switch of the profile on one line and where the tariff went.
    expect(
      box.children
        .filter((c): c is FakeEl => typeof c !== 'string')
        .map(c => c.id || c.className)
        .filter(id => !/^(title|muted|device)$/.test(id))
    ).toEqual([
      'psModelAsk',
      ...groups.map(g => g.id),
      'mb-wrap',
      'psProfile',
      'psMoved',
    ]);
    // The tariff note: a muted line with the jump button of every tab.
    const moved = s.byId('psMoved');
    expect(moved.tag).toBe('p');
    expect(moved.className).toBe('muted ux3-moved');
    expect(moved.buttons()).toEqual(['Naar Instellen, Stroomcontract']);
    expect(moved.querySelector('button')!.className).toBe(
      'btn ux1-go hy-nostyle'
    );
    expect(groups.every(g => g.open === false)).toBe(true);
    // Every field of the plan is still there (0.5.6: but for a number the
    // app checks itself until it matters, test/settings/tune-page.test.ts;
    // 0.6.9: but for the reserve, on tab Sturing: quick-page.test.ts).
    for (const d of SETTING_DEFS) {
      if (d.group === 'tariff' || d.offer === 'tune') continue;
      if (d.id === 'reservePct') continue;
      expect(s.byId('ps-' + d.id).id).toBe('ps-' + d.id);
    }
  });

  it('a closed group says what is set now', () => {
    const s = openTab({ ownW: 33, reservePct: 0, minProfitEur: 0.03 });
    const sum = (id: string): string =>
      plain(s.byId(id).querySelector('summary')!.textContent);
    expect(sum('psFold-limits')).toBe(
      'Grenzen van de accu zelf · 10 % tot 100 % · gaat naar de accu'
    );
    expect(sum('psFold-eff')).toBe(
      'Rendement en stand-by · laden 91 % · ontladen 91 % · stand-by 33 W · 1 aangepast'
    );
    expect(sum('psFold-plan')).toBe(
      'Plan · minimale winst € 0,03 · 1 aangepast'
    );
    expect(sum('psFold-cold')).toBe(
      // 0.6.0 (owner, 20-12): "de fabrikant", not the brand.
      'Kou · geen eigen grens: het plan volgt de gegevens van de fabrikant'
    );
  });

  it('an opened group stays open after saving, until the page closes', () => {
    const s = openTab();
    const eff = s.byId('psFold-eff');
    eff.open = true;
    eff.fire('toggle');
    typeIn(s.byId('ps-ownW'), '33');
    expect(s.byId('psFold-eff')).toBe(eff); // not at once
    s.timeouts();
    expect(s.byId('psFold-eff')).not.toBe(eff); // drawn again
    expect(plain(s.byId('psFold-eff').textContent)).toContain('1 aangepast');
    expect(s.byId('psFold-eff').open).toBe(true);
    expect(s.byId('psFold-plan').open).toBe(false);
  });

  it('a group with a warning opens itself', () => {
    const s = openTab(undefined, { minSocPct: 7, maxSocPct: 100 });
    expect(s.byId('psFold-limits').open).toBe(true);
    expect(s.byId('psFold-eff').open).toBe(false);
  });

  it('every explanation: the first sentence in sight, the rest folded', () => {
    const s = openTab();
    const card = s.byId('ps-switchEur').closest('.device')!;
    const more = card.querySelector('details')!;
    expect(more.open).toBe(false);
    expect(more.querySelector('summary')!.textContent).toBe('Meer uitleg');
    const first =
      'Een wissel tussen zelfconsumptie, bewaren en laden moet minstens dit bedrag opleveren.';
    expect(ps('switchEur_help').startsWith(first)).toBe(true);
    expect(plain((more.parent!.children[0] as FakeEl).textContent)).toBe(first);
    expect(plain(more.textContent)).toContain('Advies: € 0,01');
    // In both languages each field splits into a sentence that can stand
    // alone, and nothing of the text is lost.
    for (const lang of ['nl', 'en']) {
      const t = locale(lang).plan_settings!;
      for (const d of SETTING_DEFS) {
        if (d.group === 'tariff') continue;
        const text = t[d.id + '_help']!;
        const [head, rest] = s.page.ux3Split(text) as [string, string];
        expect(head.length, `${lang} ${d.id}`).toBeGreaterThanOrEqual(25);
        expect(/[.!?]$/.test(head), `${lang} ${d.id}: ${head}`).toBe(true);
        expect(rest ? head + ' ' + rest : head).toBe(text);
      }
    }
  });
});

describe('Instellen, Accu: the number of modules', () => {
  const note = (s: SettingsPage): FakeEl => s.byId('psCapNote');
  const OLD_LINE =
    'De app rekent met 7,2 kWh: dat zijn 3 modules. Klopt dat niet? Tik dan op wat jij hebt.';

  it('not chosen yet: says that 7,2 kWh is three modules, the app default', () => {
    const s = openTab();
    expect(note(s).className).toBe('info');
    expect(plain(note(s).textContent)).toBe(
      'Nog niet gekozen. De app rekent nu met zijn standaard van 7,2 kWh: een S2400 met 3 modules. Kies je model en tik op wat jij hebt.'
    );
    const card = s.byId('ps-capKwh').closest('.device')!;
    // 0.5.7: the model first (a S2400 fits the default), then its stack.
    expect(plain(card.textContent)).toContain('Welk model heb je?');
    expect(plain(card.textContent)).toContain(
      'Hoeveel modules staan er op elkaar?'
    );
    // 0.7.0: the suggestion is a question of its own, above the card.
    expect(s.byId('psModelAsk').hidden).toBe(false);
    expect(s.byId('psModelAsk').buttons().map(plain)).toEqual([
      'Ja, een S2400',
      'Nee, een ander model',
    ]);
    expect(card.buttons().map(plain)).toEqual([
      '1 module · 2,4 kWh',
      '2 modules · 4,8 kWh',
      '3 modules · 7,2 kWh',
      '4 modules · 9,6 kWh',
    ]);
    // No button looks chosen before the user chose.
    expect(
      card
        .querySelectorAll('button.ux3-mod')
        .some(b => b.classList.contains('on'))
    ).toBe(false);
    // The stored default is unchanged: an install keeps its value.
    expect(SETTING_DEFS.find(d => d.id === 'capKwh')!.def).toBe(7.2);
    expect(s.byId('ps-capKwh').value).toBe('7,2');
  });

  it('a tap fills the field, and is saved', () => {
    const s = openTab();
    const card = s.byId('ps-capKwh').closest('.device')!;
    card.querySelectorAll('button.ux3-mod')[0]!.fire('click');
    expect(s.byId('ps-capKwh').value).toBe('2,4');
    expect(plain(note(s).textContent)).toBe(
      'Gekozen: 2,4 kWh, dat is 1 module.'
    );
    expect(note(s).className).toBe('muted');
    expect(s.settings.planSettings).toEqual({ capKwh: 2.4 });
    expect(said(s)).toBe(
      'Bruikbare capaciteit: 2,4 kWh (was 7,2 kWh). ' +
        nl('settings.change.plan_next')
    );
    s.timeouts();
    expect(
      s
        .byId('ps-capKwh')
        .closest('.device')!
        .querySelectorAll('button.ux3-mod')
        .map(b => b.classList.contains('on'))
    ).toEqual([true, false, false, false]);
  });

  it('three modules chosen is remembered, though it equals the default', () => {
    const s = openTab();
    s.byId('ps-capKwh')
      .closest('.device')!
      .querySelectorAll('button.ux3-mod')[2]!
      .fire('click');
    expect(s.settings.planSettings).toEqual({ capKwh: 7.2 });
    expect(plain(note(s).textContent)).toBe(
      'Gekozen: 7,2 kWh, dat zijn 3 modules.'
    );
    // The plan reads it as before: nothing "changed" against the default.
    expect(readPlanSettings(s.settings.planSettings).changed).toEqual([]);
    // And it stays chosen at a later save of another field.
    typeIn(s.byId('ps-chargeW'), '2000');
    expect(s.settings.planSettings).toEqual({ capKwh: 7.2, chargeW: 2000 });
  });

  // 0.7.0
  it('taken back: not chosen again, with the note of before', () => {
    const s = openTab();
    const before = plain(note(s).textContent);
    s.byId('ps-capKwh')
      .closest('.device')!
      .querySelectorAll('button.ux3-mod')[2]!
      .fire('click');
    takeBack(s);
    expect(s.settings.planSettings).toBeUndefined();
    s.timeouts();
    expect(plain(note(s).textContent)).toBe(before);
    expect(note(s).className).toBe('info');
  });

  it('saving another field does not count as choosing the capacity', () => {
    const s = openTab();
    typeIn(s.byId('ps-chargeW'), '2000');
    expect(s.settings.planSettings).toEqual({ chargeW: 2000 });
    s.timeouts();
    // Final review 0.5.6 (page-1): settings are stored now, so no orange
    // "not chosen" any more; the capacity itself is still not stored.
    expect(note(s).className).toBe('muted');
    expect(plain(note(s).textContent)).toBe(OLD_LINE);
  });

  it('saved in 0.5.5 (only what differs from the default): no orange bar', () => {
    // 0.5.5 left the capacity out when it was the default of 7,2 kWh.
    const s = openTab({ dischargeW: 1100 });
    expect(note(s).className).toBe('muted');
    expect(plain(note(s).textContent)).toBe(OLD_LINE);
    expect(plain(note(s).textContent)).not.toContain('Nog niet gekozen');
    // The module the app counts with is lit.
    expect(
      s
        .byId('ps-capKwh')
        .closest('.device')!
        .querySelectorAll('button.ux3-mod')
        .map(b => b.classList.contains('on'))
    ).toEqual([false, false, true, false]);
    // Another number stores nothing new for the capacity.
    typeIn(s.byId('ps-ownW'), '33');
    expect(s.settings.planSettings).toEqual({ dischargeW: 1100, ownW: 33 });
    // English has the same line.
    expect(locale('en').plan_settings!.cap_old).toContain('Not right?');
  });

  it('another number is a number of the user', () => {
    const s = openTab({ capKwh: 5 });
    expect(plain(note(s).textContent)).toBe(
      'Gekozen: 5 kWh (een eigen getal).'
    );
  });
});

describe('Instellen, Accu: what goes to the battery asks first', () => {
  it('the two limits are marked', () => {
    const s = openTab();
    for (const id of ['ps-minSocPct', 'ps-maxSocPct']) {
      expect(s.byId(id).closest('.device')!.textContent).toContain(
        'Gaat naar de accu zelf, ook in Schaduw'
      );
    }
    expect(s.byId('ps-chargeW').closest('.device')!.textContent).not.toContain(
      'naar de accu zelf, ook in Schaduw'
    );
  });

  it('a changed limit: the question names the value; no = nothing goes', () => {
    const s = openTab();
    const asked = answer(s, false);
    s.asked = [];
    typeIn(s.byId('ps-minSocPct'), '14');
    expect(asked).toEqual([
      'Dit gaat nu naar de accu zelf, ook als de app in Schaduw staat: Ondergrens 10 % → 14 %. Doorgaan?',
    ]);
    expect(s.asked).not.toContain('PUT /battery/limits');
    expect(s.settings.planSettings).toBeUndefined();
    expect(said(s)).toBe('Niets opgeslagen; de accu houdt 10 % tot 100 %.');
    // The field shows what the battery has.
    expect(s.byId('ps-minSocPct').value).toBe('10');
    expect(s.page.dirtyTab).toBeNull();
  });

  it('yes: to the battery; the plan numbers go by themselves', () => {
    const s = openTab();
    const asked = answer(s, true);
    const sent: unknown[] = [];
    s.api['PUT /battery/limits'] = body => {
      sent.push(body);
      return { ok: true };
    };
    typeIn(s.byId('ps-minSocPct'), '14');
    typeIn(s.byId('ps-maxSocPct'), '95');
    typeIn(s.byId('ps-chargeW'), '2000');
    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain('Ondergrens 10 % → 14 %. Doorgaan?');
    expect(asked[1]).toContain('Bovengrens 100 % → 95 %. Doorgaan?');
    expect(sent).toEqual([
      { minSocPct: 14, maxSocPct: 100 },
      { minSocPct: 14, maxSocPct: 95 },
    ]);
    expect(s.settings.planSettings).toEqual({ chargeW: 2000 });
  });

  // 0.7.0
  const box = (s: SettingsPage): FakeEl =>
    s.page.document.querySelector('.ask-box') as FakeEl;
  const withBoxes = (): { s: SettingsPage; sent: unknown[] } => {
    const s = openSettings({ nested: true, askOpen: true });
    const sent: unknown[] = [];
    const device = { minSocPct: 10, maxSocPct: 100 };
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      ...readPlanSettings(s.settings.planSettings),
      device,
    });
    s.api['PUT /battery/limits'] = body => {
      sent.push(body);
      Object.assign(device, body);
      return { ok: true };
    };
    s.page.showTab(s.homey, 'settings');
    return { s, sent };
  };

  it('the other limit changed while it is asked: one question about both', () => {
    const { s, sent } = withBoxes();
    typeIn(s.byId('ps-minSocPct'), '14');
    const first = box(s);
    typeIn(s.byId('ps-maxSocPct'), '95');
    expect(box(s)).not.toBe(first);
    expect(plain(box(s).textContent)).toContain(
      'Ondergrens 10 % → 14 %; Bovengrens 100 % → 95 %'
    );
    // Nothing was refused by that: both numbers still stand there.
    expect(s.byId('ps-minSocPct').value).toBe('14');
    s.timeouts();
    box(s).press(nl('settings.ask.yes'));
    expect(sent).toEqual([{ minSocPct: 14, maxSocPct: 95 }]);
    expect(said(s)).toBe(
      'Ondergrens 10 % → 14 %; Bovengrens 100 % → 95 %. De accu heeft dit bevestigd.'
    );
  });

  it('typed back to what the battery has: the question is gone', () => {
    const { s, sent } = withBoxes();
    typeIn(s.byId('ps-minSocPct'), '14');
    typeIn(s.byId('ps-minSocPct'), '10');
    expect(box(s)).toBeNull();
    expect(sent).toEqual([]);
  });

  it('a wrong number after it: the question that is open still counts', () => {
    const { s, sent } = withBoxes();
    typeIn(s.byId('ps-minSocPct'), '14');
    typeIn(s.byId('ps-maxSocPct'), '9');
    expect(said(s)).toBe(
      'Niet opgeslagen. Bovengrens: kies 50 tot en met 100 %.'
    );
    box(s).press(nl('settings.ask.yes'));
    expect(sent).toEqual([{ minSocPct: 14, maxSocPct: 100 }]);
    expect(s.byId('ps-maxSocPct').value).toBe('100');
    expect(s.page.chg.typed()).toBe(false);
  });

  it('"Terug" sends the old limits, only while the battery has these', () => {
    const { s, sent } = withBoxes();
    typeIn(s.byId('ps-minSocPct'), '14');
    box(s).press(nl('settings.ask.yes'));
    takeBack(s);
    expect(sent.at(-1)).toEqual({ minSocPct: 10, maxSocPct: 100 });
    expect(said(s)).toBe(
      'Teruggezet. Ondergrens 14 % → 10 %. De accu heeft dit bevestigd.'
    );
    expect(s.byId('ps-minSocPct').value).toBe('10');
    // Changed elsewhere since (the battery in Homey, say): not over that.
    typeIn(s.byId('ps-minSocPct'), '14');
    box(s).press(nl('settings.ask.yes'));
    const n = sent.length;
    (s.api['PUT /battery/limits'] as (b: object) => unknown)({
      minSocPct: 30,
      maxSocPct: 100,
    });
    takeBack(s);
    expect(sent).toHaveLength(n + 1);
    expect(said(s)).toContain(nl('settings.change.why_changed'));
    expect(s.byId('ps-minSocPct').value).toBe('30');
  });

  it('limits as the battery has them: no question', () => {
    const s = openTab();
    const asked = answer(s, false);
    typeIn(s.byId('ps-minSocPct'), '10');
    typeIn(s.byId('ps-chargeW'), '2000');
    expect(asked).toEqual([]);
    expect(s.settings.planSettings).toEqual({ chargeW: 2000 });
  });

  it('"Alles terug naar standaard" asks first and names what is lost', () => {
    const s = openTab({
      dischargeW: 1100,
      ownW: 33,
      exportEur: 0.07,
      reservePct: 50,
    });
    const asked = answer(s, false);
    s.page.resetPlanSettings(s.homey);
    expect(asked).toEqual([
      'Alle getallen op deze pagina terugzetten naar de standaard? Je eigen waarden gaan verloren: Ontlaadvermogen 1.100 W, Stand-by van de accu (eigen verbruik) 33 W. De Ondergrens en de Bovengrens van de accu, de noodstroomreserve en het tarief blijven zoals ze zijn. Alleen meteen erna kun je dit met Terug ongedaan maken.',
    ]);
    expect(s.settings.planSettings).toEqual({
      dischargeW: 1100,
      ownW: 33,
      exportEur: 0.07,
      reservePct: 50,
    });
    expect(said(s)).toBe('Niets teruggezet.');
    // Yes: back to default; the tariff and (0.6.9) the reserve, each on
    // another tab, stay.
    answer(s, true);
    s.page.resetPlanSettings(s.homey);
    expect(s.settings.planSettings).toEqual({
      exportEur: 0.07,
      reservePct: 50,
    });
    expect(s.byId('ps-dischargeW').value).toBe('800');
    // 0.7.0: with a way back, all of it.
    takeBack(s);
    expect(s.settings.planSettings).toEqual({
      dischargeW: 1100,
      ownW: 33,
      exportEur: 0.07,
      reservePct: 50,
    });
    expect(s.byId('ps-dischargeW').value).toBe('1100');
  });

  it('the button stands at the end of the tab', () => {
    const tab = html.slice(
      html.indexOf('<section id="tab-settings"'),
      html.indexOf('<!-- Help, System')
    );
    expect(tab.indexOf('id="psReset"')).toBeGreaterThan(
      tab.indexOf('id="psGroups"')
    );
  });
});

describe('the bar at the bottom of the set-up sheets', () => {
  const bar = (s: SettingsPage): FakeEl => s.byId('ux3Bar');
  const msg = (s: SettingsPage): string =>
    plain(s.byId('ux3BarMsg').textContent);
  // The page's tags inside each other, so a change reaches the listeners
  // of its tab and of the body as in a browser.
  const openBar = (saved?: Record<string, unknown>): SettingsPage =>
    openTab(saved, undefined, true);
  const radio = (s: SettingsPage, name: string, value: string): FakeEl =>
    (
      s.page.document.querySelectorAll(`input[name="${name}"]`) as FakeEl[]
    ).find(i => i.value === value)!;

  it('says what was saved, for a moment, with a way back', () => {
    const s = openBar();
    expect(bar(s).hidden).toBe(true);
    // Being typed in: nothing is sent, and nothing asks for a button.
    type(s, 'ps-chargeW', '2000');
    expect(s.settings.planSettings).toBeUndefined();
    expect(bar(s).hidden).toBe(true);
    s.byId('ps-chargeW').fire('change');
    expect(s.settings.planSettings).toEqual({ chargeW: 2000 });
    expect(s.page.dirtyTab).toBe(null);
    expect(bar(s).hidden).toBe(false);
    expect(msg(s)).toBe(
      'Laadvermogen: 2.000 W (was 2.400 W). ' + nl('settings.change.plan_next')
    );
    expect(s.byId('ux3BarBack').hidden).toBe(false);
    expect(s.byId('ux3BarSave').hidden).toBe(true);
    expect(s.byId('ux3BarUndo').hidden).toBe(true);
    // The same words to who does not see the screen.
    expect(s.byId('ux3BarMsg').attrs.role).toBe('status');
    s.timeouts();
    expect(bar(s).hidden).toBe(true);
  });

  // The app forgets what it was asked when it starts again: the page does
  // not guess, it shows what is stored.
  it('the app started again meanwhile: not sure, and how it is now', () => {
    const s = openBar({ chargeW: 1800 });
    s.api['POST /page/change'] = () => ({
      ok: false,
      at: 1,
      error: 'lost',
      key: 'planSettings',
      value: { chargeW: 1500 },
    });
    typeIn(s.byId('ps-chargeW'), '2000');
    expect(msg(s)).toBe(
      nl('settings.change.unsure').replace('{name}', 'Laadvermogen')
    );
    expect(s.byId('ux3BarMsg').className).toBe('bad');
    expect(s.byId('ps-chargeW').value).toBe('1500');
  });

  it('stays when another sheet is opened: "Terug" works from there', () => {
    const s = openBar({ chargeW: 1800 });
    typeIn(s.byId('ps-chargeW'), '2000');
    s.page.showTab(s.homey, 'schedule');
    takeBack(s);
    expect(s.settings.planSettings).toEqual({ chargeW: 1800 });
    s.page.showTab(s.homey, 'settings');
    expect(s.byId('ps-chargeW').value).toBe('1800');
  });

  it('a value outside its limits: not saved, the bar stays with why', () => {
    const s = openBar({ chargeW: 1800 });
    typeIn(s.byId('ps-chargeW'), '-5');
    expect(s.settings.planSettings).toEqual({ chargeW: 1800 });
    const why = 'Niet opgeslagen. Laadvermogen: kies 100 tot en met';
    expect(msg(s)).toContain(why);
    s.timeouts();
    expect(msg(s)).toContain(why);
    expect(s.byId('ux3BarMsg').className).toBe('bad');
    expect(s.byId('ps-chargeW').classList.contains('bad-in')).toBe(true);
    // "Ongedaan maken" puts back what is stored.
    s.byId('ux3BarUndo').fire('click');
    expect(s.byId('ps-chargeW').value).toBe('1800');
    expect(s.byId('ps-chargeW').classList.contains('bad-in')).toBe(false);
    expect(bar(s).hidden).toBe(true);
    expect(s.settings.planSettings).toEqual({ chargeW: 1800 });
  });

  it('no answer of Homey: what was stored is back in the field, with why', () => {
    const s = openBar({ chargeW: 1800 });
    delete s.api['POST /page/change'];
    typeIn(s.byId('ps-chargeW'), '2000');
    s.timeouts(); // longer than a moment
    expect(msg(s)).toBe(nl('settings.change.slow'));
    giveUp(s);
    expect(s.byId('ps-chargeW').value).toBe('1800');
    expect(msg(s)).toContain('Niet opgeslagen: Laadvermogen.');
    expect(s.byId('ux3BarMsg').className).toBe('bad');
    s.timeouts();
    expect(bar(s).hidden).toBe(false); // until the next tap
  });

  it('what works at once is not "changed": mode, choice for Live, tick, group', () => {
    const s = openBar();
    answer(s, false); // the question before Live: no
    s.settings.emsSchedule = { base: 'ems', blocks: [] };
    s.page.showTab(s.homey, 'schedule');
    const taps: FakeEl[] = [
      radio(s, 'emsMode', 'off'),
      radio(s, 'emsMode', 'shadow'),
      radio(s, 'emsMode', 'live'),
      radio(s, 'emsSelfMode', 'device'),
      radio(s, 'emsSelfMode', 'self'),
      s.byId('emsNoOther'),
      s.byId('emsSunHold'),
      s.byId('emsShave'),
      radio(s, 'grpShared', 'shared'),
      s.byId('grpAmps'),
    ];
    for (const tap of taps) {
      tap.checked = true;
      tap.fire('change');
      expect(s.page.dirtyTab, tap.name || tap.id).toBe(null);
      expect(s.byId('ux3BarSave').hidden, tap.name || tap.id).toBe(true);
    }
    expect(s.settings).toMatchObject({
      emsMode: 'shadow',
      emsSelfMode: 'self',
      emsNoOther: true,
      emsSunHold: true,
      emsShave: true,
    });
    // 0.7.0: and so does the strategy.
    choose(s.byId('schBase'), 'self');
    expect(s.settings.emsSchedule).toEqual({ base: 'self', blocks: [] });
    expect(s.page.dirtyTab).toBe(null);
    // A block of the week is only one once it is whole: that has a button.
    s.byId('schAdd').fire('click');
    expect(s.page.dirtyTab).toBe('schedule');
    s.timeouts();
    expect(msg(s)).toBe(nl('settings.schedule.open'));
    expect(s.byId('ux3BarSave').hidden).toBe(false);
    expect(s.byId('ux3BarSave').textContent).toBe('Zet in het schema');
    // Ongedaan maken has something to undo here.
    s.byId('ux3BarUndo').fire('click');
    expect(s.page.dirtyTab).toBe(null);
    expect(s.settings.emsSchedule).toEqual({ base: 'self', blocks: [] });
  });

  it('the location bij Instellen, Meters en zon has its own button: not "changed"', () => {
    const s = openBar();
    s.page.showTab(s.homey, 'sources');
    const loc = s.byId('locInput');
    loc.value = 'Utrecht';
    loc.fire('input');
    expect(s.page.dirtyTab).toBe(null);
    expect(bar(s).hidden).toBe(true);
  });

  it('a limit typed and the tab left: asked, and refused is what the battery has', () => {
    const s = openBar();
    type(s, 'ps-maxSocPct', '90');
    const asked = answer(s, false);
    s.page.showTab(s.homey, 'schedule');
    s.timeouts();
    expect(asked).toHaveLength(1);
    expect(s.asked).not.toContain('PUT /battery/limits');
    expect(msg(s)).toBe('Niets opgeslagen; de accu houdt 10 % tot 100 %.');
    s.page.showTab(s.homey, 'settings');
    expect(s.byId('ps-maxSocPct').value).toBe('100');
    expect(s.page.dirtyTab).toBe(null);
    expect(s.byId('ux3BarSave').hidden).toBe(true);
    for (const lang of ['nl', 'en']) {
      expect(locale(lang).plan_settings!.limits_kept).not.toMatch(
        /scherm|screen/
      );
    }
  });

  it('Instellen, Meters en zon: the button of a new roof plane', () => {
    const s = openSettings();
    s.api['GET /roles'] = () => ({
      current: { grid: [{ deviceId: 'p1', capability: 'measure_power' }] },
      suggested: {},
      candidates: {
        grid: [{ deviceId: 'p1', capability: 'measure_power', name: 'P1' }],
      },
      meters: {},
      batteries: [],
    });
    s.page.showTab(s.homey, 'sources');
    s.byId('planeAdd').fire('click');
    expect(s.page.dirtyTab).toBe('sources');
    expect(bar(s).hidden).toBe(false);
    expect(s.byId('ux3BarSave').textContent).toBe('Voeg toe');
    // A plane without numbers is refused; the bar says why and stays.
    s.byId('ux3BarSave').fire('click');
    s.timeouts();
    expect(msg(s)).toBe(nl('settings.planes.invalid'));
    expect(s.byId('ux3BarSave').hidden).toBe(false);
    expect(s.settings.solarPlanes).toBeUndefined();
    const fields = s.byId('srcPlanes').querySelectorAll('input');
    typeIn(fields[1]!, '3,2');
    typeIn(fields[2]!, '35');
    s.byId('ux3BarSave').fire('click');
    expect(s.settings.solarPlanes).toMatchObject([
      { kwp: 3.2, tilt: 35, compass: 180, kind: 'ac' },
    ]);
    expect(msg(s)).toContain(nl('settings.planes.saved'));
    expect(s.page.dirtyTab).toBe(null);
  });
});

describe('tab Sturing', () => {
  const steerHtml = html.slice(
    html.indexOf('<section id="tab-schedule"'),
    html.indexOf('<section id="tab-appliances"')
  );
  const at = (needle: string): number => {
    const i = steerHtml.indexOf(needle);
    expect(i, needle).toBeGreaterThan(-1);
    return i;
  };

  it('mode, then the sentence that matters, then the strategy, then the two choices', () => {
    const order = [
      'id="steerModes"',
      'data-i18n="settings.steer.direct"',
      'id="steerStatus"',
      'id="schBaseCard"',
      'id="schBase"',
      'id="schTitle"',
      'id="schBlocks"',
      'id="schAdd"',
      // 0.7.0, the last round: the technical ones last.
      'name="emsSelfMode"',
      'id="steerSelfNote"',
      'id="emsNoOther"',
      'id="steerNoOtherNote"',
      'data-i18n="settings.steer.help"',
    ].map(at);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // The long texts are folded, not gone.
    for (const key of ['steer.help', 'schedule.help']) {
      const i = at(`data-i18n="settings.${key}"`);
      expect(steerHtml.lastIndexOf('<details', i)).toBeGreaterThan(
        steerHtml.lastIndexOf('</details>', i)
      );
    }
  });

  const live = (ok: boolean, reasons: string[] = []) => ({
    interlock: { ok, reasons },
    active: false,
    last: null,
    guard: null,
  });
  const draw = (s: SettingsPage, steer: object): string[] => {
    s.page.renderSteer(s.homey, { steer });
    return s
      .byId('steerStatus')
      .children.map(c => (typeof c === 'string' ? c : plain(c.textContent)));
  };

  it('"Live kan." or why not stands first under the buttons', () => {
    const s = openSettings();
    const ok = draw(s, { mode: 'shadow', selfMode: 'self', live: live(true) });
    expect(ok[0]).toBe(nl('settings.steer.lock_ok'));
    expect(ok[1]).toContain('Schaduw: de app plant');
    const no = draw(s, {
      mode: 'shadow',
      selfMode: 'self',
      live: live(false, ['de accu is niet verbonden']),
    });
    expect(no[0]).toBe('Live kan nu niet: de accu is niet verbonden');
    expect(
      (s.byId('steerStatus').children[0] as FakeEl).classList.contains('bad')
    ).toBe(true);
    // In Live the first line is what the app does now.
    const on = draw(s, {
      mode: 'live',
      selfMode: 'self',
      live: { ...live(true), active: true },
    });
    expect(on[0]).toContain('Live: de app stuurt de accu zelf');
    // Chosen, and not begun yet (after a start without a plan).
    const wait = draw(s, { mode: 'live', selfMode: 'self', live: live(true) });
    expect(wait[0]).toBe('Live · wacht, stuurt nu niet.');
    expect(on.join(' ')).not.toContain('Live kan.');
  });

  it('each of the two choices has one line', () => {
    const s = openSettings();
    draw(s, { mode: 'shadow', selfMode: 'self', live: live(true) });
    expect(s.byId('steerSelfNote').textContent).toBe(
      'Zelfconsumptie (zonder AI): de accu volgt alleen de meter en laadt niet zelf uit het net. Aanbevolen bij Live.'
    );
    expect(s.byId('steerNoOtherNote').textContent).toBe(
      nl('settings.steer.no_other_d')
    );
    draw(s, { mode: 'shadow', selfMode: 'device', live: live(true) });
    expect(s.byId('steerSelfNote').textContent).toContain(
      'kan zelf uit het net laden. Het plan houdt daar geen rekening mee'
    );
    // With a switch chosen on tab Bronnen the tick is not needed.
    s.page.srcView = { current: { ems_switch: [{ deviceId: 'x' }] } };
    draw(s, { mode: 'shadow', selfMode: 'self', live: live(true) });
    expect(s.byId('steerNoOtherNote').textContent).toContain('Nu niet nodig');
    expect(nl('settings.steer.no_other')).not.toContain('EMS');
  });

  it('Live still asks first; with a schedule of Sunpura AI it names that too', () => {
    const s = openSettings();
    s.page.lastShadow = { status: null }; // the app has answered
    s.page.load = () => undefined; // what it answers is drawn here
    const radio = s.page.document
      .querySelectorAll('input[name="emsMode"]')
      .find((i: FakeEl) => i.value === 'live') as FakeEl;
    const tap = (yes: boolean): string[] => {
      const asked = answer(s, yes);
      radio.checked = true;
      radio.fire('change');
      return asked;
    };
    draw(s, { mode: 'shadow', selfMode: 'self', live: live(true) });
    // 0.7.0: no other steering is on: its switch is not named.
    expect(tap(false)).toEqual([nl('settings.tell.live_alone')]);
    expect(s.settings.emsMode).toBeUndefined();
    const lines = draw(s, {
      mode: 'shadow',
      selfMode: 'self',
      live: live(true),
      schedule: { n: 3, sunpura: true, over: false, at: 0, until: null },
    });
    expect(lines[0]).toBe(
      // 0.6.0 (owner, 20-12): "de app van de fabrikant", not its name.
      'Live kan. Let op: Sunpura AI blijft ook sturen tot je hem in de app van de fabrikant uitzet. ' +
        // 0.7.7: and where that is (owner, 02-01).
        'Daar tik je op het beginscherm, onder het huis, op “Selecteer AUB Werkmodus”, “Stand-bymodus” en “Bevestigen”.'
    );
    const asked = tap(false);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(
      'zet Sunpura AI eerst uit in de app van de fabrikant'
    );
    // The question of before is still there, whole.
    expect(asked[0]!.endsWith(nl('settings.tell.live_alone'))).toBe(true);
    expect(s.settings.emsMode).toBeUndefined();
    expect(tap(true)).toHaveLength(1);
    expect(s.settings.emsMode).toBe('live');
    // 0.6.9: filled at once, and no word any more about Schaduw under it;
    // whether it steers already comes with the next look.
    expect(radio.checked).toBe(true);
    expect(s.byId('steerNow').textContent).toBe('');
  });

  it('0.7.0: the strategy is saved when it is chosen; the blocks are left alone', () => {
    const s = openSettings();
    const block = {
      days: ['ma'],
      from: '17:00',
      to: '20:00',
      action: { kind: 'strategy', strategy: 'hold' },
    };
    s.settings.emsSchedule = { base: 'ems', blocks: [block] };
    s.page.showTab(s.homey, 'schedule');
    const card = s.byId('schBlocks').querySelector('.device');
    choose(s.byId('schBase'), 'self');
    expect(s.settings.emsSchedule).toEqual({ base: 'self', blocks: [block] });
    expect(said(s)).toBe(
      `${nl('settings.schedule.base_title')}: ${nl('settings.schedule.st_self')}. ` +
        nl('settings.change.plan')
    );
    expect(s.byId('schBaseText').textContent).toBe(
      nl('settings.schedule.sd_self')
    );
    // Not drawn anew: somebody may be busy in it.
    expect(s.byId('schBlocks').querySelector('.device')).toBe(card);
    takeBack(s);
    expect(s.settings.emsSchedule).toEqual({ base: 'ems', blocks: [block] });
    expect(s.byId('schBase').value).toBe('ems');
  });

  describe('the circuit of the battery folds to one line', () => {
    const group = (
      s: SettingsPage,
      settings: object,
      view: object | null = null
    ): FakeEl => {
      s.api['GET /group'] = () => ({ settings, view, plugs: [] });
      s.page.loadGroup(s.homey);
      return s.byId('grpFold');
    };
    const own = { shared: false, amps: 16, plugs: [], intervene: false };
    const shared = {
      shared: true,
      amps: 16,
      plugs: ['a', 'b'],
      intervene: true,
    };
    const reading = {
      groupW: 3482,
      limitW: 3680,
      othersW: 2388,
      batteryW: 1094,
      at: 0,
      missing: [],
    };
    const sum = (s: SettingsPage): string =>
      plain(s.byId('grpSum').textContent);

    // 0.7.0: on a sheet of its own (Instellen, Meterkast) it stands open.
    it('never chosen: the question', () => {
      const s = openSettings();
      const fold = group(s, own);
      expect(fold.open).toBe(true);
      expect(sum(s)).toBe(
        'Nog niet gekozen: heeft de accu een eigen groep, of deelt hij er een?'
      );
    });

    it('chosen: what is set and what happens now', () => {
      const s = openSettings();
      s.settings.emsGroup = own;
      expect(group(s, own).open).toBe(true);
      expect(sum(s)).toBe('Eigen groep · de app bewaakt geen groep');
      const t = openSettings();
      t.settings.emsGroup = shared;
      expect(group(t, shared, { reading, plugs: [], mayAct: true }).open).toBe(
        true
      );
      expect(sum(t)).toBe(
        'Gedeelde groep · 16 A · 2 stekkers · nu 3.482 W (95 %)'
      );
    });

    it('while the app limits the charging: open, and in red in the line', () => {
      const s = openSettings();
      s.settings.emsGroup = shared;
      const fold = group(s, shared, {
        reading,
        plugs: [],
        mayAct: true,
        cap: { w: 1100, sinceMs: new Date(2026, 11, 18, 18, 43).getTime() },
      });
      expect(fold.open).toBe(true);
      expect(sum(s)).toContain(
        'De app begrenst het laden nu op 1.100 W (sinds 18:43).'
      );
      expect(s.byId('grpSum').querySelector('.bad')!.textContent).toContain(
        'begrenst'
      );
      // A tap of the user wins after that.
      fold.open = false;
      fold.fire('toggle');
      s.page.renderGroupStatus(s.homey);
      expect(fold.open).toBe(false);
      expect(sum(s)).toContain('De app begrenst het laden nu op 1.100 W');
    });

    it('before the first answer the line is not empty', () => {
      expect(html).toContain(
        '<summary id="grpSum" data-i18n="settings.group.sum_wait"></summary>'
      );
      const s = openSettings();
      expect(sum(s)).toBe(nl('settings.group.sum_wait'));
    });

    it('the group cannot be read: the error in the line, and the card open', () => {
      const s = openSettings();
      s.settings.emsGroup = own;
      s.page.loadGroup(s.homey); // no answer: "App Not Ready"
      const fold = s.byId('grpFold');
      expect(sum(s)).toBe(nl('settings.steady.part'));
      // What Homey said of it stands behind "Technisch".
      const tech = s.byId('grpStatus').querySelector('.es-tech')!;
      expect(tech.textContent).toContain('App Not Ready');
      expect(s.byId('grpSum').querySelector('.bad')).not.toBe(null);
      expect(fold.open).toBe(true);
      // Read after all: the line follows the answer again.
      expect(group(s, own).open).toBe(true);
      expect(sum(s)).toBe('Eigen groep · de app bewaakt geen groep');
    });

    it('shared without plugs: open, there is something to choose', () => {
      const s = openSettings();
      s.settings.emsGroup = { ...shared, plugs: [] };
      expect(group(s, { ...shared, plugs: [] }).open).toBe(true);
    });
  });
});

describe('Instellen, Meters en zon', () => {
  const open = (chosen: string[]): SettingsPage => {
    const s = openSettings();
    s.page.srcView = { current: {}, candidates: {}, meters: {}, batteries: [] };
    s.page.srcCurrent = Object.fromEntries(
      chosen.map(r => [r, [{ deviceId: r, capability: 'x' }]])
    );
    s.page.renderSources(s.homey);
    return s;
  };

  it('"Wat kan de app nu?" stays open while an important role is empty', () => {
    const s = open(['grid']);
    const can = s.byId('srcCan');
    expect(can.querySelector('details')).toBe(null);
    expect(can.textContent).toContain('⚠️');
  });

  it('everything important filled: one line with what is still open', () => {
    const s = open(['grid', 'pv_ac', 'pv_dc', 'temp_battery']);
    const fold = s.byId('srcCan').querySelector('details')!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector('summary')!.textContent).toBe(
      'Gekozen: 4 van de 4 belangrijke meters en 0 van de 4 optionele. Mag leeg blijven: Zonverwachting, Omgevingstemperatuur, Buitentemperatuur, Schakelaar van een andere sturing.'
    );
    // The lines are all still there, behind the summary.
    expect(fold.querySelectorAll('.can-line')).toHaveLength(8);
  });

  it('0.7.2: a price device only while one is still chosen', () => {
    const titles = (s: ReturnType<typeof open>): string[] =>
      (s.byId('srcRoles').children as FakeEl[]).map(
        x => x.querySelector('.head')!.textContent
      );
    expect(titles(open(['grid']))).not.toContain('Stroomprijs');
    const s = open(['grid', 'price']);
    expect(titles(s)).toContain('Stroomprijs');
    const line = s
      .byId('srcCan')
      .querySelectorAll('.can-line')
      .map(x => x.textContent)
      .find(x => x.includes('Stroomprijs'))!;
    expect(line).toContain('alleen nog voor oude dagen');
    // Taken away here: the list stays until the page is drawn again.
    s.page.srcCurrent = { grid: s.page.srcCurrent.grid };
    s.page.renderCan(s.homey);
    expect(titles(s)).toContain('Stroomprijs');
  });

  it('a role card: one sentence, the rest behind "Meer uitleg"', () => {
    const s = open(['grid']);
    const card = s.byId('srcRoles').children[0] as FakeEl;
    expect(card.querySelector('.head')!.textContent).toBe('Netmeting');
    const more = card.querySelector('details')!;
    expect(more.open).toBe(false);
    expect((more.parent!.children[0] as FakeEl).textContent).toBe(
      'Wat er van en naar het net gaat.'
    );
    expect(more.textContent).toContain('Meter 2 en 3 zijn reserve');
    for (const lang of ['nl', 'en']) {
      const t = locale(lang).sources!;
      expect(t.intro!.length).toBeLessThan(200);
      expect(t.intro_more).toContain('Power by the Hour');
    }
  });
});
