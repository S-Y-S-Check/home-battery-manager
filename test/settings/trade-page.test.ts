import { describe, expect, it } from 'vitest';
import { choose, nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.5.0: trading with the grid on tab Sturing en schema: a
 * strategy to choose, explained (folded) once chosen; the execution on
 * paper says when it sells and when it stops at the reserve.
 */

const NBSP = String.fromCharCode(160);
const plain = (s: string): string => s.split(NBSP).join(' ');

function open(sched: unknown) {
  const s = openSettings();
  s.settings.emsSchedule = sched;
  s.page.loadSchedule(s.homey);
  return s;
}

const options = (sel: FakeEl): FakeEl[] =>
  sel.all().filter(x => x.tag === 'option');

describe('tab Sturing: trading with the grid', () => {
  it('is the fourth whole way, and explains itself once chosen', () => {
    const s = open({ base: 'trade', blocks: [] });
    const base = s.byId('schBase');
    expect(options(base).map(o => o.value)).toEqual([
      'ems',
      'self',
      'self_charge',
      'trade',
      'hold',
      'no_grid_charge',
      'no_discharge',
    ]);
    expect(base.value).toBe('trade');
    // The power is a setting now.
    expect(plain(s.byId('schBaseText').textContent)).toContain(
      'Hij verkoopt met het Vermogen bij handelen (Instellen, Accu, standaard 800 W)'
    );
    const box = s.byId('schTrade');
    expect(box.hidden).toBe(false);
    const text = plain(box.textContent);
    expect(text).toContain('Meer over handelen met het net');
    expect(text).toContain('zolang de accu een groep in de meterkast deelt');
    // No promise it never ends below the reserve.
    expect(text).toContain('stopt met verkopen net boven de noodstroomreserve');
    expect(text).toContain('komt de accu iets onder de reserve uit');
    expect(text).not.toContain('nooit onder');
    expect(text).toContain('vanaf 1 januari 2027 is er geen saldering meer');
    expect(text).toContain('± € 0,07 per dag');
    expect(text).toContain('± € 0,01 per dag');
    expect(text).not.toMatch(/\{\w+\}/);
    // Folded until opened.
    expect(box.querySelector('details')!.open).toBe(false);
  });

  it('stays out of sight for every other strategy, and follows the choice', () => {
    const s = open({ base: 'ems', blocks: [] });
    const box = s.byId('schTrade');
    expect(box.hidden).toBe(true);
    expect(box.textContent).toBe('');
    const base = s.byId('schBase') as FakeEl & { onchange: () => void };
    base.value = 'trade';
    base.onchange();
    expect(box.hidden).toBe(false);
    base.value = 'self';
    base.onchange();
    expect(box.hidden).toBe(true);
  });

  it('shows with a block that trades, and saves the strategy', () => {
    const s = open({
      base: 'ems',
      blocks: [
        {
          days: ['vr'],
          from: '17:00',
          to: '21:00',
          action: { kind: 'strategy', strategy: 'trade' },
        },
      ],
    });
    expect(s.byId('schTrade').hidden).toBe(false);
    // The strategy is chosen; the block that trades stays as it is.
    choose(s.byId('schBase'), 'self');
    expect(s.byId('schTrade').hidden).toBe(false);
    expect(s.settings.emsSchedule).toEqual({
      base: 'self',
      blocks: [
        {
          days: ['vr'],
          from: '17:00',
          to: '21:00',
          action: { kind: 'strategy', strategy: 'trade' },
        },
      ],
    });
  });

  it('a schedule saved before 0.5.0 looks as it did', () => {
    const s = open({ base: 'self_charge', blocks: [] });
    expect(s.byId('schBase').value).toBe('self_charge');
    expect(s.byId('schTrade').hidden).toBe(true);
  });
});

describe('the execution on paper names a sale', () => {
  const said = (how: string): string => {
    const s = openSettings();
    const box = s.page.el('div') as FakeEl;
    s.page.renderPaper(
      s.homey,
      box,
      { record: { q: 1, a: 'D800', m: 'H', sp: -800, why: 'Q', how } },
      []
    );
    return plain(box.textContent);
  };

  it('selling, and stopping at the reserve', () => {
    expect(said('verkopen (handelen)')).toContain(
      'aan het net verkopen (handelen met het net)'
    );
    expect(said('reserve bereikt (handelen)')).toContain(
      'de accu zit bijna op de noodstroomreserve'
    );
    // Review: an unknown charge in its own words.
    expect(said('lading onbekend (handelen)')).toContain(
      'de lading van de accu is onbekend: hij verkoopt niets'
    );
    // The discharge of the weekly schedule as before.
    expect(said('ontladen (schema)')).toContain('volgens je weekschema');
  });
});

describe('Inzicht, Kosten: trading is no longer only worked out', () => {
  it('says that the strategy can be chosen', () => {
    const s = openSettings();
    s.page.renderStrategies(s.homey, {
      status: {
        strategies: {
          dates: ['2026-12-14'],
          todo: 0,
          redo: false,
          missing: [],
          reservePct: 30,
          tradeW: 800,
          tradeWarn: false,
          own: null,
          ways: [{ id: 'trade', eur: 2.1, diff: -0.3 }],
        },
      },
    });
    const text = plain(s.byId('strategies').textContent);
    expect(text).not.toContain('Alleen uitgerekend');
    expect(text).toContain('op tab Sturing');
    expect(text).toContain(
      '(hooguit 800 W, het vermogen bij handelen). Dat doet hij als'
    );
  });
});

describe('a sale Live stopped says why (tab Sturing)', () => {
  const last = (why: string): string => {
    const s = openSettings();
    s.page.renderSteer(s.homey, {
      steer: {
        mode: 'live',
        selfMode: 'device',
        live: {
          active: true,
          interlock: { ok: true, reasons: [] },
          last: { q: 1, a: 'D800', m: 'H', sp: 0, why, lv: 1 },
        },
      },
    });
    return plain(s.byId('steerStatus').textContent);
  };

  it('its own reason for the reserve and for a charge read that hangs', () => {
    expect(last('R')).toContain(nl('settings.trade.why_R'));
    expect(last('R')).toContain('verkoop gestopt: de reserve is bijna bereikt');
    expect(last('T')).toContain(nl('settings.trade.why_T'));
    expect(last('T')).toContain(
      'verkoop gestopt: de lading van de accu staat stil'
    );
    expect(last('T')).not.toMatch(/settings\.(trade|paper)\./);
  });

  it('older records keep their reason', () => {
    expect(last('U')).toContain(nl('settings.paper.why_U'));
    expect(last('K')).toContain(nl('settings.paper.why_K'));
  });
});
