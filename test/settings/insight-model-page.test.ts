import { describe, expect, it } from 'vitest';
import { intText } from '../../lib/ems/amount';
import {
  BATTERY_MODEL_KEY,
  BATTERY_MODELS,
  batteryModelView,
  OTHER_MODEL,
} from '../../lib/ems/battery-models';
import { listedSupport, supportView } from '../../lib/ems/battery-support';
import {
  capacityStored,
  readPlanSettings,
  SETTING_DEFS,
} from '../../lib/ems/plan-settings';
import type { BrandId } from '../../lib/types';
import {
  FakeEl,
  openSettings,
  said,
  takeBack,
  typeIn,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, round 2 of the review, Instellen, Accu. While nobody said which
 * model it is, the list said "S2400 (getest)", right under it stood "niet
 * getest" with half a screen of warning, and the button that solved it was
 * the smallest one: now that question comes first, and the risk after "Nee"
 * or with another model. And a power above what the model can is asked first,
 * with the number of the maker: 12000 W for a S2400 was kept without a word.
 */

const plain = (s: string): string => s.replace(/[\u00a0\u2060]/g, ' ');

interface Now {
  model?: string | null;
  brand?: BrandId;
}
function open(
  saved: Record<string, unknown> | null = null,
  now: Now = {},
  chosen?: string,
  askOpen = false
): SettingsPage {
  const s = openSettings({ nested: true, askOpen });
  if (saved) s.settings.planSettings = saved;
  if (chosen) s.settings[BATTERY_MODEL_KEY] = chosen;
  const view = (model: string | null) =>
    supportView(listedSupport(now.brand ?? 'sunpura', model), null, 'nl');
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
    capStored: capacityStored(s.settings.planSettings),
    device: { minSocPct: 10, maxSocPct: 100 },
    ...batteryModelView(
      s.settings[BATTERY_MODEL_KEY],
      (s.settings.planSettings as { capKwh?: number } | undefined)?.capKwh
    ),
    support: {
      now: view((s.settings[BATTERY_MODEL_KEY] as string) ?? now.model ?? null),
      models: Object.fromEntries(
        [...BATTERY_MODELS.map(m => m.id), OTHER_MODEL].map(id => [
          id,
          view(id),
        ])
      ),
    },
    mode: 'shadow',
  });
  s.page.showTab(s.homey, 'settings');
  return s;
}
const ask = (s: SettingsPage): FakeEl => s.byId('psModelAsk');
const sheet = (s: SettingsPage): string =>
  plain(s.byId('psGroups').textContent);
const maybe = (s: SettingsPage, id: string): FakeEl | null =>
  s.page.document.getElementById(id) as FakeEl | null;

describe('the model is not known: one question first', () => {
  it('a new user: “Is dit een S2400?”, and no word about a risk', () => {
    const s = open();
    expect(ask(s).hidden).toBe(false);
    expect(plain(ask(s).querySelector('h3')!.textContent)).toBe(
      'Is dit een S2400?'
    );
    expect(ask(s).buttons().map(plain)).toEqual([
      'Ja, een S2400',
      'Nee, een ander model',
    ]);
    // It is the first thing of the sheet.
    expect(s.byId('psGroups').children[0]).toBe(ask(s));
    // The list, its badge and the risk are not there yet.
    expect(s.byId('psModel').closest('label')!.hidden).toBe(true);
    expect(s.byId('psModelSup').textContent).toBe('');
    expect(sheet(s)).not.toContain('De app weet niet welk model');
    expect(maybe(s, 'psModelRisk')).toBeNull();
  });

  it('"Ja": the choice, tested, and the question is gone', () => {
    const s = open({ capKwh: 7.2 });
    s.byId('psModelOk').fire('click');
    expect(s.settings[BATTERY_MODEL_KEY]).toBe('S2400');
    expect(ask(s).hidden).toBe(true);
    expect(s.byId('psModel').closest('label')!.hidden).toBe(false);
    expect(plain(s.byId('psModelSup').textContent)).toMatch(/^getest/);
    expect(s.byId('psModelSup').querySelector('.sup-box')).toBeNull();
    s.timeouts();
    expect(ask(s).hidden).toBe(true);
  });

  it('"Nee": the list on "Kies je model", with what an unknown one means', () => {
    const s = open({ capKwh: 7.2 });
    s.byId('psModelNo').fire('click');
    expect(ask(s).hidden).toBe(true);
    expect(s.byId('psModel').value).toBe('');
    expect(s.byId('psModel').closest('label')!.hidden).toBe(false);
    expect(s.byId('psModel').focused).toBe(true);
    // Nothing is stored by a "no".
    expect(s.settings[BATTERY_MODEL_KEY]).toBeUndefined();
    const sup = plain(s.byId('psModelSup').textContent);
    expect(sup).toContain('niet getest');
    expect(sup).toContain('De app weet niet welk model');
    // Read again (every save does that): still answered.
    s.page.loadPlanSettings(s.homey);
    expect(ask(s).hidden).toBe(true);
  });

  it('never "getest" and “niet getest” at the same time', () => {
    for (const [saved, now] of [
      [null, {}],
      [{ capKwh: 7.2 }, { model: 'S2400' }],
      [{ capKwh: 4.8 }, {}],
      [{ capKwh: 5 }, {}],
    ] as Array<[Record<string, unknown> | null, Now]>) {
      const s = open(saved, now);
      const seen = (): string[] => {
        const list = s.byId('psModel');
        const words = s
          .byId('psModelSup')
          .querySelectorAll('.sup-badge')
          .map(b => b.textContent);
        if (!list.closest('label')!.hidden && list.value)
          words.push(
            /\((.*)\)$/.exec(
              list.querySelectorAll('option').find(o => o.value === list.value)!
                .textContent
            )![1]!
          );
        return [...new Set(words)];
      };
      expect(seen()).toEqual([]);
      s.byId('psModelNo').fire('click');
      expect(seen().length).toBeLessThanOrEqual(1);
      s.byId('psModel').value = 'S4800';
      s.byId('psModel').fire('change');
      expect(seen()).toEqual(['niet getest']);
    }
  });

  it('it asks about the model the battery says, or else the one that fits', () => {
    const name = (s: SettingsPage): string =>
      plain(ask(s).querySelector('h3')!.textContent);
    // 9.6 kWh fits a S2400 with four modules as well; the battery knows better.
    expect(name(open({ capKwh: 9.6 }, { model: 'S4800' }))).toContain('S4800');
    expect(name(open({ capKwh: 9.6 }))).toContain('S2400');
    expect(name(open({ capKwh: 8 }))).toContain('U8000 AC');
    // "Yes" to an untested one: now what that means, and its tick.
    const s = open({ capKwh: 8 });
    s.byId('psModelOk').fire('click');
    expect(maybe(s, 'psModelRisk')).not.toBeNull();
    expect(s.settings[BATTERY_MODEL_KEY]).toBeUndefined();
  });

  it('chosen already, or a battery of another brand: no question', () => {
    expect(ask(open(null, {}, 'S4800')).hidden).toBe(true);
    const other = open(null, { brand: 'lunergy', model: OTHER_MODEL });
    expect(ask(other).hidden).toBe(true);
    expect(plain(other.byId('psModelSup').textContent)).toContain(
      'niet ondersteund'
    );
  });
});

describe('a power above what the chosen model can: asked first', () => {
  const box = (s: SettingsPage): FakeEl | null =>
    (s.page.document.body as FakeEl).querySelector('.ask-box');
  const S2400 = { capKwh: 7.2, dischargeW: 1100 };

  it('12000 W for a S2400: the number of the maker, and "no" keeps the old one', () => {
    const s = open(S2400, {}, 'S2400', true);
    typeIn(s.byId('ps-dischargeW'), '12000');
    const text = plain(box(s)!.querySelector('p')!.textContent);
    expect(text).toContain('hooguit 2.400 W');
    expect(text).toContain('12.000 W');
    // Not one byte kept while it is asked.
    expect(s.settings.planSettings).toEqual(S2400);
    box(s)!.querySelector('.ask-no')!.fire('click');
    expect(s.settings.planSettings).toEqual(S2400);
    expect(s.byId('ps-dischargeW').value).toBe('1100');
    expect(said(s)).toBe('Niet gewijzigd: Ontlaadvermogen blijft 1.100 W.');
  });

  it('"yes" is no ban: kept as typed, with "Terug"', () => {
    const s = open(S2400, {}, 'S2400', true);
    typeIn(s.byId('ps-chargeW'), '3000');
    expect(plain(box(s)!.textContent)).toContain('hooguit 2.400 W');
    box(s)!.querySelector('.ask-yes')!.fire('click');
    expect(s.settings.planSettings).toEqual({ ...S2400, chargeW: 3000 });
    takeBack(s);
    expect(s.settings.planSettings).toEqual(S2400);
  });

  it('up to that number no question; the number is that of the model', () => {
    for (const [model, id, ok, over] of [
      ['S2400', 'dischargeW', '2400', '2450'],
      ['S2400', 'chargeW', '1800', '2450'],
      ['U6000', 'chargeW', '3500', '3600'],
      ['U6000', 'dischargeW', '2500', '2600'],
    ] as const) {
      const s = open(S2400, {}, model, true);
      typeIn(s.byId(`ps-${id}`), ok);
      expect(box(s), `${model} ${id} ${ok}`).toBeNull();
      typeIn(s.byId(`ps-${id}`), over);
      const m = BATTERY_MODELS.find(x => x.id === model)!;
      expect(plain(box(s)!.textContent)).toContain(
        `hooguit ${intText(id === 'chargeW' ? m.chargeW! : m.dischargeMaxW!, 'nl')} W`
      );
    }
  });

  it('no model chosen, or one without that figure: nothing to compare with', () => {
    const none = open(S2400, {}, undefined, true);
    typeIn(none.byId('ps-chargeW'), '3000');
    expect(box(none)).toBeNull();
    const ac = open(S2400, {}, 'S2400AC', true); // its page gives no discharge
    typeIn(ac.byId('ps-dischargeW'), '3000');
    expect(box(ac)).toBeNull();
    expect(ac.settings.planSettings).toEqual({ ...S2400, dischargeW: 3000 });
  });
});
