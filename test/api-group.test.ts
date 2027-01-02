import { describe, expect, it } from 'vitest';
import { RecorderService } from '../lib/recorder/service';

/**
 * 0.6.10: GET /group, the list of the card Group of the battery: a plug that
 * was ticked to be recorded since the last plan run is in it at once.
 */

type Plug = { id: string; name: string; nowW: number | null; fresh?: true };
interface Answer {
  plugs: Plug[];
  unrecorded: Array<{ id: string; name: string }>;
}
type Handler = (args: { homey: unknown }) => Promise<Answer>;

const getGroup = async (
  settings: Record<string, unknown>,
  status: Record<string, unknown> | null,
  nowW: Record<string, number> = {}
): Promise<Plug[]> => (await answer(settings, status, nowW)).plugs;

async function answer(
  settings: Record<string, unknown>,
  status: Record<string, unknown> | null,
  nowW: Record<string, number> = {}
): Promise<Answer> {
  // As test/api-symbols.test.ts loads the app's api.ts.
  const file = 'api';
  const api = (await import(`../${file}.ts`)) as unknown as {
    default?: Record<string, Handler>;
  } & Record<string, Handler>;
  const homey = {
    settings: { get: (k: string) => settings[k] ?? null },
    app: {
      recorderService: Object.assign(
        Object.create(RecorderService.prototype) as RecorderService,
        { currentValue: (k: string) => nowW[k.split('/')[0]!] ?? null }
      ),
      shadowService: status && {
        status: () => status,
        ownSocketIds: () => new Set<string>(),
        groupStatus: () => null,
      },
    },
  };
  return (api.default ?? api).getGroup!({ homey });
}

const ticked = (...ids: string[]) => ({
  devices: Object.fromEntries(ids.map(id => [id, { caps: ['measure_power'] }])),
});
const STATUS = {
  appliances: [{ id: 'wm', name: 'Washer' }],
  appliancesUnrecorded: [
    { id: 'boiler', name: 'Boiler' },
    { id: 'tv', name: 'TV' },
  ],
};

describe('GET /group: the plugs to choose from (0.6.10)', () => {
  it('a plug ticked since the last plan run, not one that is not ticked', async () => {
    const list = await getGroup(
      { recSelection: ticked('wm', 'boiler') },
      STATUS,
      { wm: 5 }
    );
    expect(list.map(p => [p.name, p.nowW, p.fresh])).toEqual([
      ['Boiler', null, true],
      ['Washer', 5, undefined],
    ]);
  });

  it('with its power as soon as there is one', async () => {
    const list = await getGroup(
      { recSelection: ticked('wm', 'boiler') },
      STATUS,
      { boiler: 7 }
    );
    expect(list[0]).toMatchObject({ id: 'boiler', nowW: 7 });
  });

  it('still there after a plan run that came before its first minute', async () => {
    const status = {
      appliances: STATUS.appliances,
      appliancesUnrecorded: [{ id: 'tv', name: 'TV' }],
      appliancesWaiting: [{ id: 'boiler', name: 'Boiler' }],
    };
    const ids = async (sel: unknown) =>
      (await getGroup({ recSelection: sel }, status)).map(p => [p.id, p.fresh]);
    expect(await ids(ticked('wm', 'boiler'))).toEqual([
      ['boiler', true],
      ['wm', undefined],
    ]);
    // Unticked again since.
    expect(await ids(ticked('wm'))).toEqual([['wm', undefined]]);
  });

  it('once the plan knows it: one row', async () => {
    const list = await getGroup(
      { recSelection: ticked('wm', 'boiler') },
      {
        ...STATUS,
        appliances: [...STATUS.appliances, { id: 'boiler', name: 'Boiler' }],
      }
    );
    expect(list.map(p => [p.id, p.fresh])).toEqual([
      ['boiler', undefined],
      ['wm', undefined],
    ]);
  });

  it('hidden, or nothing ticked: as before; no plan yet: an empty list', async () => {
    const ids = async (
      set: Record<string, unknown>,
      status: Record<string, unknown> | null
    ) => (await getGroup(set, status)).map(p => p.id);
    expect(
      await ids(
        {
          recSelection: ticked('wm', 'boiler'),
          appliances: { devices: { boiler: { hidden: true } } },
        },
        STATUS
      )
    ).toEqual(['wm']);
    expect(await ids({}, STATUS)).toEqual(['wm']);
    const all = { recSelection: ticked('boiler') };
    expect(await ids(all, { appliances: null })).toEqual([]);
    expect(await ids(all, null)).toEqual([]);
  });
});

// 0.7.2: Live asks for what is on a shared group, and a new user found an empty
// list there: his plugs measure, but nobody had them recorded yet.
describe('GET /group: the plugs that can not be ticked yet', () => {
  it('those that measure and are not recorded, not a hidden one', async () => {
    const ids = async (set: Record<string, unknown>, status: unknown) =>
      (
        await answer(set, status as Record<string, unknown> | null)
      ).unrecorded.map(p => p.name);
    expect(await ids({}, STATUS)).toEqual(['Boiler', 'TV']);
    // Recorded with one tap: then it is among the others.
    const one = { recSelection: ticked('wm', 'boiler') };
    expect(await ids(one, STATUS)).toEqual(['TV']);
    const hidden = { appliances: { devices: { tv: { hidden: true } } } };
    expect(await ids(hidden, STATUS)).toEqual(['Boiler']);
    // Before the first plan nobody knows them.
    expect(await ids({}, { appliances: null })).toEqual([]);
    expect(await ids({}, null)).toEqual([]);
  });
});

// 0.7.8: the owner recorded a plug and did not find it under Apparaten en
// lampen until the page was opened again.
describe('GET /appliances: a plug that was just ticked (0.7.8)', () => {
  type View = { id: string; role: string; fresh?: true };
  const views = async (
    recSelection: unknown,
    status: Record<string, unknown>
  ): Promise<{ ready: boolean; views: View[] }> => {
    const file = 'api';
    const api = (await import(`../${file}.ts`)) as unknown as {
      default?: Record<string, unknown>;
    } & Record<string, unknown>;
    const get = (api.default ?? api).getAppliances as (a: {
      homey: unknown;
    }) => Promise<{ ready: boolean; views: View[] }>;
    const settings: Record<string, unknown> = { recSelection };
    return get({
      homey: {
        settings: { get: (k: string) => settings[k] ?? null },
        clock: { getTimezone: () => 'Europe/Amsterdam' },
        i18n: { getLanguage: () => 'nl' },
        app: { shadowService: { status: () => status } },
      },
    });
  };
  const known = {
    id: 'wm',
    name: 'Washer',
    role: 'shift',
    parent: null,
    className: null,
    learn: null,
    advice: null,
    hours: null,
  };
  const appliancesUnrecorded = [
    { id: 'boiler', name: 'Boiler' },
    { id: 'dry', name: 'Zdryer', shift: true },
    { id: 'tv', name: 'TV' },
  ];

  it('stands in the list at once, by name; what is not ticked does not', async () => {
    const r = await views(ticked('wm', 'boiler', 'dry'), {
      appliances: [known],
      appliancesUnrecorded,
    });
    expect(r.views.map(v => [v.id, v.role, v.fresh])).toEqual([
      ['boiler', 'fixed', true],
      ['wm', 'shift', undefined],
      ['dry', 'shift', true],
    ]);
  });

  it('not before the first plan run', async () => {
    const r = await views(ticked('boiler'), { appliancesUnrecorded });
    expect(r).toMatchObject({ ready: false, views: [] });
  });
});
