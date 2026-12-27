import { describe, expect, it } from 'vitest';
import { BRAND_LABELS } from '../protocol/brands';
import type { BrandId } from '../types';
import { BATTERY_MODELS, OTHER_MODEL } from './battery-models';
import {
  firmwareFamily,
  listedSupport,
  liveAskText,
  modelOf,
  mustAccept,
  readSupportKept,
  riskFor,
  supportName,
  supportOf,
  supportText,
  supportView,
  TESTED_FIRMWARES,
  type ModelFacts,
  type Support,
  type SupportInput,
} from './battery-support';

/** 0.6.7: what was tested with this app, and what was not. */

const s2400: SupportInput = {
  brand: 'sunpura',
  model: 'S2400',
  firmware: '1.4.9.9.9.3.8',
};
const short = (s: Support): string => `${s.status}/${s.reason}`;

describe('supportOf', () => {
  it('only one S2400 on its own is tested', () => {
    expect(short(supportOf(s2400))).toBe('tested/single');
    const others = BATTERY_MODELS.filter(m => m.id !== 'S2400');
    expect(others.length).toBeGreaterThan(4);
    for (const m of others) {
      const s = supportOf({ brand: 'sunpura', model: m.id });
      expect(short(s), m.id).toBe('untested/model');
      expect(s.model).toBe(m.name);
    }
  });

  it('an unknown model is untested, not tested', () => {
    for (const model of [null, OTHER_MODEL, 'S9999']) {
      expect(short(supportOf({ brand: 'sunpura', model }))).toBe(
        'untested/unknown'
      );
    }
  });

  it('every other brand is unsupported, whatever model was chosen', () => {
    for (const brand of Object.keys(BRAND_LABELS) as BrandId[]) {
      if (brand === 'sunpura' || brand === 'other') continue;
      for (const model of [null, 'S2400', OTHER_MODEL]) {
        expect(short(supportOf({ brand, model })), brand).toBe(
          'unsupported/brand'
        );
      }
    }
  });

  it('brand "other" that nobody chose says nothing: the model does', () => {
    // The default of the device setting before 0.6.7.
    const never = { ...s2400, brand: 'other' as const };
    expect(short(supportOf(never))).toBe('tested/single');
    expect(short(supportOf({ ...never, model: null }))).toBe(
      'untested/unknown'
    );
    expect(short(supportOf({ ...never, model: OTHER_MODEL }))).toBe(
      'unsupported/brand'
    );
  });

  // 0.7.1: "Overig" at the pairing, S2400 later on the page.
  it('brand "other" that the user chose is never tested, whatever the model', () => {
    for (const model of [null, 'S2400', 'S4800', OTHER_MODEL]) {
      const s = supportOf({ ...s2400, brand: 'other', brandSaid: true, model });
      expect(short(s), String(model)).toBe('unsupported/brand');
      expect(s.subject).toBe('brand:other');
    }
    // Said to be a Sunpura: then the model counts again.
    expect(short(supportOf({ ...s2400, brandSaid: true }))).toBe(
      'tested/single'
    );
  });

  it('Master with Slaves is untested', () => {
    expect(short(supportOf({ ...s2400, parallel: true }))).toBe(
      'untested/parallel'
    );
  });

  // 0.7.1: until then every version that starts with 1.4.9.9, and a
  // battery that never said which one it has.
  it('only the firmware the app really ran on is tested', () => {
    expect(TESTED_FIRMWARES).toEqual(['1.4.9.9.9.3.8']);
    expect(short(supportOf({ ...s2400, firmware: ' 1.4.9.9.9.3.8 ' }))).toBe(
      'tested/single'
    );
    for (const firmware of [
      '1.4.9.9.9.2.212', // had it until 19-11-2026: ten days before this app
      '1.4.9.9.9.4.0', // these three are named in the maker's document
      '1.4.9.10.1',
      '1.9.3.10.5',
      '1.4.9.9.9.3.80',
    ]) {
      const s = supportOf({ ...s2400, firmware });
      expect(short(s), firmware).toBe('untested/firmware');
      expect(s.firmware).toBe(firmware);
      for (const lang of ['nl', 'en'] as const) {
        const t = supportText(s, lang)!;
        expect(t.known).toContain(`${firmware}.`);
        expect(t.known).toContain(TESTED_FIRMWARES[0]);
        expect(t.live).toContain(firmware);
      }
    }
    // Not told, or no version: nobody knows, so it is not "tested".
    for (const firmware of [undefined, null, '', '  ', '?']) {
      const s = supportOf({ ...s2400, firmware });
      expect(short(s), String(firmware)).toBe('untested/firmware');
      expect(s).toMatchObject({
        firmware: null,
        subject: 'model:S2400/firmware:?',
      });
      expect(supportText(s, 'nl')!.title).toBe(
        'De app weet niet welke firmware deze S2400 heeft'
      );
      expect(supportText(s, 'nl')!.tick).toContain('misschien');
      expect(liveAskText(s, 'nl')).toContain('firmware');
      expect(liveAskText(s, 'nl')).not.toContain('is niet getest');
    }
  });

  it('a tick for other firmware counts for its family, as before 0.7.1', () => {
    const of = (firmware: string | null) =>
      supportOf({ ...s2400, firmware }).subject;
    expect(of('1.4.9.10.1')).toBe('model:S2400/firmware:1.4.9.10');
    expect(of('1.4.9.9.9.4.0')).toBe('model:S2400/firmware:1.4.9.9');
    const risk = riskFor(
      supportOf({ ...s2400, firmware: '1.4.9.10.1' }),
      0,
      ''
    );
    expect(
      mustAccept(supportOf({ ...s2400, firmware: '1.4.9.10.2' }), risk)
    ).toBe(false);
    expect(
      mustAccept(supportOf({ ...s2400, firmware: '1.9.3.10.5' }), risk)
    ).toBe(true);
  });

  it('a list says it of the model, before the battery itself is known', () => {
    expect(listedSupport('sunpura', 'S2400').status).toBe('tested');
    expect(listedSupport('sunpura', 'S4800').status).toBe('untested');
    expect(listedSupport('other', OTHER_MODEL).status).toBe('unsupported');
  });

  it('the family is the first four numbers, not a piece of one', () => {
    expect(firmwareFamily('1.4.9.9.9.3.8')).toBe('1.4.9.9');
    expect(firmwareFamily('1.4.9.99')).toBe('1.4.9.99');
    expect(firmwareFamily('1.4.9')).toBeNull();
    expect(firmwareFamily('V2')).toBeNull();
  });
});

describe('modelOf: where the model comes from', () => {
  const facts = (f: Partial<ModelFacts>): ModelFacts => ({
    brand: 'sunpura',
    own: null,
    tab: null,
    reported: 'GTSW0000',
    capKwh: null,
    ...f,
  });

  it('an install without a choice whose battery is a S2400', () => {
    // Three modules: only a S2400 has 7.2 kWh.
    expect(modelOf(facts({ capKwh: 7.2 }))).toEqual({
      model: 'S2400',
      from: 'capacity',
    });
    // Or the device setting names it.
    for (const reported of ['S2400', 'Sunpura S2400', ' s2400 ']) {
      expect(modelOf(facts({ reported })).model).toBe('S2400');
    }
    expect(modelOf(facts({ reported: 'S2400 AC' })).model).toBe('S2400AC');
  });

  it('0.7.2: who never chose stays "tested" beside a S2400 AC of three', () => {
    const { model } = modelOf(facts({ capKwh: 7.2 }));
    expect(short(supportOf({ ...s2400, model }))).toBe('tested/single');
    // Who did choose the S2400 AC has that one, with any number of modules.
    for (const capKwh of [2.4, 4.8, 7.2, 9.6]) {
      const ac = modelOf(facts({ own: 'S2400AC', capKwh })).model;
      expect(ac).toBe('S2400AC');
      expect(short(supportOf({ ...s2400, model: ac }))).toBe('untested/model');
    }
  });

  it('the code of the network module proves nothing', () => {
    expect(modelOf(facts({}))).toEqual({ model: null, from: null });
    expect(modelOf(facts({ brand: 'other', capKwh: 7.2 })).model).toBeNull();
  });

  it('a capacity that fits more models is no answer', () => {
    // 2.4: S2400 or S2400 AC; 4.8 and 9.6: S2400 or S4800.
    for (const capKwh of [2.4, 4.8, 9.6, 5]) {
      expect(modelOf(facts({ capKwh })).model, String(capKwh)).toBeNull();
    }
  });

  it('what the user chose goes first, with the battery before the tab', () => {
    expect(
      modelOf(facts({ own: 'S4800', tab: 'S2400', capKwh: 7.2 })).model
    ).toBe('S4800');
    expect(modelOf(facts({ tab: 'U6000', capKwh: 7.2 })).model).toBe('U6000');
    expect(modelOf(facts({ own: OTHER_MODEL, capKwh: 7.2 })).model).toBe(
      OTHER_MODEL
    );
  });

  it('a name of a model the app does not know is not a S2400', () => {
    expect(modelOf(facts({ reported: 'S9999', capKwh: 7.2 })).model).toBe(
      OTHER_MODEL
    );
  });
});

describe('the tick', () => {
  const s4800 = supportOf({ brand: 'sunpura', model: 'S4800' });
  const at = Date.UTC(2026, 11, 22, 12);

  it('is never asked for the tested battery', () => {
    expect(mustAccept(supportOf(s2400), null)).toBe(false);
    expect(supportText(supportOf(s2400), 'nl')).toBeNull();
    expect(supportView(supportOf(s2400), null, 'nl').ask).toBe(false);
  });

  it('counts for one model; another untested one asks again', () => {
    const risk = riskFor(s4800, at, '0.6.7');
    expect(risk).toMatchObject({
      model: 'S4800',
      at: '2026-12-22T12:00:00.000Z',
      app: '0.6.7',
    });
    expect(mustAccept(s4800, null)).toBe(true);
    expect(mustAccept(s4800, risk)).toBe(false);
    const u6000 = supportOf({ brand: 'sunpura', model: 'U6000' });
    expect(mustAccept(u6000, risk)).toBe(true);
    expect(supportView(u6000, risk, 'nl').accepted).toBeNull();
    expect(supportView(s4800, risk, 'nl').accepted).toEqual({
      at: '2026-12-22T12:00:00.000Z',
      app: '0.6.7',
    });
  });

  it('survives the store, and garbage in it is no tick', () => {
    const risk = riskFor(s4800, at, '0.6.7');
    const kept = {
      model: 'S4800',
      brand: 'sunpura' as const,
      parallel: false,
      risk,
    };
    expect(readSupportKept(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    for (const raw of [
      null,
      7,
      [],
      { risk: true },
      { risk: { at: 'x' } },
      { brand: 'acme' },
      { brand: 3 },
    ]) {
      expect(readSupportKept(raw)).toEqual({
        model: null,
        brand: null,
        parallel: false,
        risk: null,
      });
    }
  });

  it('0.7.1: a tick for "another brand" of before says who chose that brand', () => {
    const other = supportOf({ brand: 'other', model: OTHER_MODEL });
    const old = {
      model: 'S2400',
      parallel: false,
      risk: riskFor(other, at, ''),
    };
    expect(readSupportKept(old).brand).toBe('other');
    expect(
      readSupportKept({ ...old, risk: riskFor(s4800, at, '') }).brand
    ).toBeNull();
    // What was said later goes first.
    expect(readSupportKept({ ...old, brand: 'sunpura' }).brand).toBe('sunpura');
  });
});

describe('the words', () => {
  const cases: SupportInput[] = [
    { brand: 'sunpura', model: 'S4800' },
    { brand: 'sunpura', model: 'U6000ACPRO' },
    { brand: 'sunpura', model: null },
    { ...s2400, firmware: '1.4.9.10.1' },
    { ...s2400, firmware: null },
    { ...s2400, parallel: true },
    { brand: 'lunergy', model: OTHER_MODEL },
    { brand: 'other', model: OTHER_MODEL },
  ];

  it('both languages say everything, and differ', () => {
    for (const input of cases) {
      const s = supportOf(input);
      const nl = supportText(s, 'nl')!;
      const en = supportText(s, 'en')!;
      for (const k of [
        'title',
        'known',
        'unknown',
        'advice',
        'tick',
        'live',
      ] as const) {
        expect(nl[k].length, `${s.subject} ${k}`).toBeGreaterThan(20);
        expect(en[k], `${s.subject} ${k}`).not.toBe(nl[k]);
        expect(nl[k] + en[k]).not.toMatch(/undefined|null|\[object|\?\?/);
      }
      expect(nl.tick).toContain('ik accepteer het risico');
      expect(en.tick).toContain('I accept the risk');
      // The battery it is about: its model or brand, or what is unknown.
      const about =
        s.reason === 'unknown'
          ? /welk model|which battery model/
          : s.reason === 'parallel'
            ? /Master en Slave|Master and Slave/
            : s.reason === 'firmware'
              ? /firmware/
              : s.brand === 'other'
                ? /ander merk|another brand/
                : new RegExp(
                    s.reason === 'brand' ? BRAND_LABELS[s.brand] : s.model!
                  );
      expect(liveAskText(s, 'nl')).toContain('Live staat nog niet aan');
      expect(liveAskText(s, 'nl')).toMatch(about);
      expect(liveAskText(s, 'en')).toMatch(about);
    }
  });

  it('names the battery, and the better app for another brand', () => {
    const say = (i: SupportInput) => supportText(supportOf(i), 'nl')!;
    expect(say(cases[0]!).title).toBe('Een S4800 is niet getest met deze app');
    expect(supportText(supportOf(cases[0]!), 'en')!.title).toBe(
      'An S4800 is not tested with this app'
    );
    expect(supportText(supportOf(cases[1]!), 'en')!.title).toBe(
      'A U6000 AC Pro is not tested with this app'
    );
    // Nobody knows that a battery without a model is not tested.
    const unknown = say({ brand: 'sunpura', model: null });
    expect(unknown.tick).toContain('kent het model van mijn accu niet');
    expect(unknown.tick).toContain('misschien is het niet getest');
    expect(say(cases[0]!).tick).toContain('niet getest is');
    expect(say(cases[6]!).title).toContain('Lunergy');
    expect(say(cases[6]!).advice).toContain('AECC Battery');
    expect(say(cases[7]!).advice).toContain('toch een Sunpura');
    expect(supportName(supportOf(cases[6]!), 'nl')).toBe('Lunergy');
    expect(supportName(supportOf(cases[7]!), 'nl')).toBe('Ander merk');
    expect(supportName(supportOf(cases[2]!), 'nl')).toBe(
      'Sunpura, model onbekend'
    );
  });

  // What the owner decided on 25-12-2026.
  it('says everywhere that only the S2400 was really tested', () => {
    for (const input of cases) {
      const s = supportOf(input);
      const nl = supportText(s, 'nl')!;
      const en = supportText(s, 'en')!;
      const id = `${s.subject} ${s.reason}`;
      expect(nl.known, id).toMatch(/alleen de Sunpura S2400 is echt getest/);
      expect(en.known, id).toMatch(/only the Sunpura S2400 was really tested/);
      // Whoever set the tick before reads this one when Live is switched on.
      expect(nl.live, id).toMatch(/S2400.*op eigen risico/);
      expect(en.live, id).toMatch(/S2400.*at your own risk/);
      // Other brands: only after Sunpura, and only told to those.
      for (const text of [nl.advice, nl.live]) {
        expect(text.includes('pas overwogen'), id).toBe(s.reason === 'brand');
      }
      for (const text of [en.advice, en.live]) {
        expect(text.includes('only be considered'), id).toBe(
          s.reason === 'brand'
        );
      }
    }
  });

  it('"tested" says of which version, and that the app cannot see it', () => {
    const nl = supportView(supportOf(s2400), null, 'nl');
    expect(nl.note).toContain('eerste uitvoering');
    expect(nl.note).toContain(TESTED_FIRMWARES[0]);
    expect(nl.note).toContain('6.31-1.20');
    expect(supportView(supportOf(s2400), null, 'en').note).toContain(
      'first version'
    );
    for (const input of cases) {
      expect(supportView(supportOf(input), null, 'nl').note).toBeUndefined();
    }
  });
});
