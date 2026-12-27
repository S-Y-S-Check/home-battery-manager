import { describe, expect, it, vi } from 'vitest';
import * as models from '../lib/ems/battery-models';
import * as emptyCharge from '../lib/ems/empty-charge';
import { liveNeeds, type NeedFacts } from '../lib/ems/live-needs';
import * as steer from '../lib/ems/steer';
import * as textLang from '../lib/ems/text-lang';
import * as desk from '../lib/homey/support-desk';
import * as pageChange from '../lib/view/page-change';
import { appClass } from './app-class';

/**
 * 0.6.7: app.ts itself, on a stand-in for Homey: the switch Off, Shadow or
 * Live (written by the page) and the flow card "Set the mode". Live for a
 * battery the app was not tested with asks for the tick first; whoever is
 * in Live when the app starts stays in Live; a S2400 notices nothing.
 */

interface AppParts {
  onInit(): Promise<void>;
  registerEmsFlowCards(): void;
}
type Card = (args: { mode: unknown }) => Promise<unknown>;

/** 0.7.2: a house in which nothing is open. */
const KNOWN: NeedFacts = {
  group: { shared: false },
  mains: '1x25',
  grid: { state: 'moves', w: null },
  money: null,
  platform: 2,
};

const SUNPURA = {
  brand: 'sunpura',
  model: 'GTSW0000',
  firmware: '1.4.9.9.9.3.8',
};

function start(o: {
  mode?: string;
  settings?: Record<string, unknown>;
  battery?: Record<string, unknown> | null;
  store?: Record<string, unknown>;
  /** 0.7.2: what the plan service says is open; null: it is not there yet. */
  needs?: Partial<NeedFacts> | null;
}) {
  const App = appClass<AppParts>({
    './lib/ems/battery-models': models,
    './lib/ems/empty-charge': emptyCharge,
    './lib/ems/steer': steer,
    './lib/ems/text-lang': textLang,
    './lib/homey/support-desk': desk,
    './lib/view/page-change': pageChange,
  });
  const saved: Record<string, unknown> = { ...o.settings };
  if (o.mode) saved.emsMode = o.mode;
  const store: Record<string, unknown> = { ...o.store };
  const battery = {
    getName: () => 'Thuisaccu',
    getData: () => ({ id: 'A' }),
    getSettings: () => o.battery ?? SUNPURA,
    getStoreValue: (k: string) => store[k] ?? null,
    setStoreValue: async (k: string, v: unknown) => void (store[k] = v),
  };
  let changed: (key: string) => void = () => undefined;
  const open: Partial<NeedFacts> = {}; // answered since
  const cards: Record<string, Card> = {};
  const card = (id: string) => ({
    registerRunListener: (fn: Card) => void (cards[id] = fn),
    registerArgumentAutocompleteListener: () => undefined,
  });
  const homey = {
    manifest: { version: '0.6.7' },
    i18n: { getLanguage: () => 'nl' },
    settings: {
      get: (k: string) => saved[k] ?? null,
      set: (k: string, v: unknown) => {
        saved[k] = v;
        changed(k);
      },
      on: (_event: string, fn: (key: string) => void) => void (changed = fn),
    },
    drivers: {
      getDriver: () => ({
        getDevices: () => (o.battery === null ? [] : [battery]),
      }),
    },
    flow: {
      getActionCard: card,
      getConditionCard: card,
      getTriggerCard: card,
    },
  };
  const kick = vi.fn();
  const message = vi.fn(async () => undefined);
  const app = Object.assign(new App(), {
    homey,
    log: vi.fn(),
    error: vi.fn(),
    message,
    diag: { handleSettingSet: () => undefined },
    language: () => 'nl',
    appVersion: () => '0.6.7',
    previousAppStart: () => null,
    recordAppStart: () => undefined,
    keepReserve: () => undefined,
    keepPlanDefaults: () => undefined,
    shadowService:
      o.needs === null
        ? null
        : {
            kick,
            batteryInUse: () => ({ id: null, stack: 1 }),
            ...(o.needs === undefined
              ? {}
              : {
                  liveNeeds: () =>
                    liveNeeds({ ...KNOWN, ...o.needs, ...open }, 'nl'),
                }),
          },
  });
  // The start goes on for ever on the stand-ins (the self test); what is
  // tested here is set up before it.
  void app.onInit();
  app.registerEmsFlowCards();
  return {
    saved,
    store,
    kick,
    message,
    diag: { handleSettingSet: () => undefined },
    /** As the page writes it. */
    set: (mode: string) => homey.settings.set('emsMode', mode),
    choose: (id: string) => homey.settings.set('batteryModel', id),
    put: (key: string, v: unknown) => homey.settings.set(key, v),
    flow: (mode: string) => cards.ems_set_mode!({ mode }),
    desk: (app as unknown as { supportDesk: desk.SupportDesk }).supportDesk,
    answer: (x: Partial<NeedFacts>) => void Object.assign(open, x),
  };
}
const tick = async (x: ReturnType<typeof start>): Promise<void> => {
  const { subject } = x.desk.view()!;
  expect(await x.desk.accept({ accept: true, subject })).toMatchObject({
    ok: true,
  });
};

describe('Live with a S2400', () => {
  it.each([
    ['chosen', { batteryModel: 'S2400' }],
    ['never chosen, an install from before', { planSettings: { capKwh: 7.2 } }],
  ])('%s: starts as before, no message', async (_name, settings) => {
    const x = start({ settings });
    x.set('live');
    expect(x.saved.emsMode).toBe('live');
    expect(x.kick).toHaveBeenCalledTimes(1);
    x.set('shadow');
    await expect(x.flow('live')).resolves.toBe(true);
    expect(x.saved.emsMode).toBe('live');
    expect(x.message).not.toHaveBeenCalled();
  });
});

// 0.7.1: other firmware, or one the app has not read, is not tested.
describe.each([
  ['other firmware', '1.4.9.9.9.4.0'],
  ['firmware that is not known', undefined],
])('Live with a S2400 with %s', (_name, firmware) => {
  const o = {
    settings: { batteryModel: 'S2400' },
    battery: { ...SUNPURA, firmware },
  };

  it('that is in Live at the update stays in Live', async () => {
    const x = start({ ...o, mode: 'live' });
    expect(x.saved.emsMode).toBe('live');
    expect(x.message).not.toHaveBeenCalled();
    x.set('live');
    await expect(x.flow('live')).resolves.toBe(true);
    expect(x.saved.emsMode).toBe('live');
    // The page asks for the tick meanwhile (Vandaag; Instellen, Accu).
    expect(x.desk.view()).toMatchObject({ ask: true, reason: 'firmware' });
  });

  it('asks for the one tick before Live is switched on', async () => {
    const x = start(o);
    await expect(x.flow('live')).rejects.toThrow('firmware');
    x.set('live');
    expect(x.saved.emsMode).toBe('shadow');
    await tick(x);
    x.set('live');
    expect(x.saved.emsMode).toBe('live');
  });
});

describe('Live with a battery that was not tested', () => {
  const settings = { batteryModel: 'S4800' };

  it('goes back to where it was, with one message, before anything runs', () => {
    const x = start({ settings });
    x.kick.mockImplementation(() => {
      // The plan run that follows must never read "live".
      expect(x.saved.emsMode).not.toBe('live');
    });
    x.set('live');
    expect(x.saved.emsMode).toBe('shadow');
    expect(x.message.mock.calls).toEqual([
      ['steer', expect.stringContaining('niet getest met een S4800')],
    ]);
    x.set('off');
    x.set('live');
    expect(x.saved.emsMode).toBe('off');
    x.set('shadow');
    expect(x.saved.emsMode).toBe('shadow');
    expect(x.message).toHaveBeenCalledTimes(2);
  });

  it('the flow card says why and changes nothing', async () => {
    const x = start({ settings });
    await expect(x.flow('live')).rejects.toThrow('niet getest met een S4800');
    expect(x.saved.emsMode).toBeUndefined();
    expect(x.message).not.toHaveBeenCalled();
    await expect(x.flow('off')).resolves.toBe(true);
    await expect(x.flow('shadow')).resolves.toBe(true);
  });

  it('starts once the tick was set, and asks again for another model', async () => {
    const x = start({ settings });
    await tick(x);
    x.set('live');
    expect(x.saved.emsMode).toBe('live');
    // Another model while it steers: Live stays on.
    x.choose('U6000');
    await Promise.resolve();
    expect(x.saved.emsMode).toBe('live');
    expect(x.desk.view()).toMatchObject({ ask: true, name: 'Sunpura U6000' });
    x.set('shadow');
    x.set('live');
    expect(x.saved.emsMode).toBe('shadow');
  });

  it('an install that is in Live at the update stays in Live', async () => {
    const x = start({ settings, mode: 'live' });
    expect(x.saved.emsMode).toBe('live');
    expect(x.message).not.toHaveBeenCalled();
    // It only sees the question; writing "live" once more is no start.
    expect(x.desk.view()!.ask).toBe(true);
    x.set('live');
    await x.flow('live');
    expect(x.saved.emsMode).toBe('live');
    // Fallen back or switched off: starting again asks.
    x.set('shadow');
    x.set('live');
    expect(x.saved.emsMode).toBe('shadow');
  });

  it('another brand as well', () => {
    const x = start({ battery: { brand: 'lunergy', model: 'Hub' } });
    x.set('live');
    expect(x.saved.emsMode).toBe('shadow');
  });

  it('no battery in Homey yet: Live waits for one, as before', () => {
    const x = start({ battery: null });
    x.set('live');
    expect(x.saved.emsMode).toBe('live');
  });
});

describe('0.7.2: what else is open before Live', () => {
  const settings = { batteryModel: 'S2400' };
  const NEW_USER = { group: null, mains: null };

  it('the switch goes back, with one message that says what is missing', () => {
    const x = start({ settings, needs: NEW_USER });
    x.kick.mockImplementation(() => {
      expect(x.saved.emsMode).not.toBe('live');
    });
    x.set('live');
    expect(x.saved.emsMode).toBe('shadow');
    expect(x.message.mock.calls).toEqual([
      ['steer', expect.stringContaining('eigen groep in de meterkast')],
    ]);
    x.answer({ group: { shared: false }, mains: 'unknown' });
    x.kick.mockReset();
    x.set('live');
    expect(x.saved.emsMode).toBe('live');
    expect(x.message).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the group', { group: null }, 'eigen groep'],
    ['the connection', { mains: null }, 'hoofdaansluiting'],
    [
      'a dead meter',
      { grid: { state: 'still' as const, w: 0 } },
      'stil op 0 W',
    ],
    ['a currency other', { money: 'NOK' }, 'in NOK'],
    ['an old Homey Pro', { platform: 1 }, '2016 tot 2019'],
  ])('the flow card says it too: %s', async (_name, needs, words) => {
    const x = start({ settings, needs });
    await expect(x.flow('live')).rejects.toThrow(words);
    expect(x.saved.emsMode).toBeUndefined();
    await expect(x.flow('off')).resolves.toBe(true);
    await expect(x.flow('shadow')).resolves.toBe(true);
    expect(x.message).not.toHaveBeenCalled();
  });

  it('Live that is on at the update stays on, whatever is open', async () => {
    const x = start({
      settings,
      mode: 'live',
      needs: { ...NEW_USER, money: 'NOK', platform: 1 },
    });
    x.set('live');
    await expect(x.flow('live')).resolves.toBe(true);
    expect(x.saved.emsMode).toBe('live');
    expect(x.message).not.toHaveBeenCalled();
    // Switched off by the user: starting it again asks.
    x.set('shadow');
    x.set('live');
    expect(x.saved.emsMode).toBe('shadow');
  });

  it('first the tick for the battery, then the rest', async () => {
    const x = start({ settings: { batteryModel: 'S4800' }, needs: NEW_USER });
    await expect(x.flow('live')).rejects.toThrow('niet getest met een S4800');
    await tick(x);
    await expect(x.flow('live')).rejects.toThrow('meterkast');
  });

  it('nothing is known in the first moments of the app: later', async () => {
    const x = start({ settings, needs: null });
    await expect(x.flow('live')).rejects.toThrow('net gestart');
  });
});

describe('a choice of tab Steering is a new plan at once', () => {
  it('0.6.9: the small charge for an empty battery', () => {
    const x = start({ battery: null } as never);
    x.kick.mockClear();
    x.put('emsEmptyCharge', false);
    expect(x.kick).toHaveBeenCalledTimes(1);
    x.put('emsEmptyBlock', null); // the app's own: no run for it
    expect(x.kick).toHaveBeenCalledTimes(1);
  });
});
