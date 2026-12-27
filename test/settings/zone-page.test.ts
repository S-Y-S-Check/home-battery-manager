import { beforeAll, describe, expect, it } from 'vitest';
import { localDayStart, nextLocalDayStart } from '../../lib/db/time';
import { priceSummary } from '../../lib/ems/price-summary';
import type { ShadowStatus } from '../../lib/ems/shadow';
import type { SolarStatus } from '../../lib/solar/service';
import {
  planWidget,
  pricesWidget,
  sunWidget,
  type WidgetInput,
  type WidgetKind,
} from '../../lib/widgets/view';
import { deviceIn, ELSEWHERE, HOME } from '../device-zone';
import { AMS, world } from '../set-world';
import { pageHtml, runPage, type FakeNode } from '../widgets/page-runner';
import { openSettings, type FakeEl, type SettingsPage } from './page-runner';

/**
 * 0.7.0: the page and the widgets show the clock of the Homey. Somebody in
 * New York, in Sydney or with a laptop on UTC has to see what he sees at
 * home: every word, every hour under a chart, every bar in its place. Drawn
 * here from the answers of the real plan service, around midnight and around
 * both moments the clock changes, and compared as a whole.
 */

type Handler = (args: { homey: unknown }) => Promise<unknown>;
type Answers = Record<string, unknown>;

const HOUR = 3_600_000;
const [NY, SYDNEY, UTC] = ELSEWHERE as [string, string, string];
/** The moment, and from where the page is looked at then. */
const MOMENTS: Array<[string, string, string]> = [
  ['an evening, 23:50', '2026-12-15T22:50:00Z', NY],
  ['that night, 00:10', '2026-12-15T23:10:00Z', SYDNEY],
  ['28 March 00:10, the clock will go on', '2027-03-27T23:10:00Z', NY],
  ['28 March 03:10, it just did', '2027-03-28T01:10:00Z', UTC],
  ['31 October 00:10, the clock will go back', '2027-10-30T22:10:00Z', SYDNEY],
  ['31 October 02:10 for the second time', '2027-10-31T01:10:00Z', NY],
  ['31 October 23:50', '2027-10-31T22:50:00Z', UTC],
];
/** The sheets that show a time or a date. */
const SHEETS = [
  'overview',
  'sun',
  'prices',
  'appliances',
  'schedule',
  'notify',
  'help',
];

/** The prices of today and tomorrow: 92, 96 or 100 quarters a day. */
function pricesAt(at: number) {
  const today = localDayStart(at / 1000, AMS);
  const days = [today, nextLocalDayStart(today, AMS)].map(from => {
    const n = (nextLocalDayStart(from, AMS) - from) / 900;
    return {
      intervalMin: 15,
      slots: Array.from({ length: n }, (_, i) => ({
        t: (from + i * 900) * 1000,
        lenMs: HOUR / 4,
        spot: 0.1 + 0.08 * Math.sin(i / 9),
      })),
    };
  });
  const given = days as unknown as Parameters<typeof priceSummary>[0];
  return priceSummary(given, null, at, AMS);
}

/** What the app and the widgets get to see at that moment: plain data. */
async function answersAt(
  at: number
): Promise<{ page: Answers; widgets: Partial<Record<WidgetKind, unknown>> }> {
  const x = world({ mode: 'live', at, plan: { capKwh: 4.8 } });
  await x.run(0);
  const status = x.service.status.bind(x.service);
  x.service.status = (): ShadowStatus => ({
    ...status(),
    prices: pricesAt(at),
  });
  const nowS = Math.floor(at / 1000);
  for (const k of [1, 5, 30])
    x.s.writeEvent({
      ts: nowS - k * 3600,
      kind: 'notify',
      text: `plan (tijdlijn): ${k}`,
    });
  const day = (k: number): string =>
    new Intl.DateTimeFormat('en-CA', { timeZone: AMS }).format(
      at + k * 24 * HOUR
    );
  const solar = {
    location: { source: 'homey', lat: 52.1, lon: 5.2 },
    planes: [
      {
        name: 'Dak',
        kind: 'ac',
        kwp: 2,
        tilt: 30,
        compass: 180,
        todayKwh: 2.5,
        tomorrowKwh: 3.5,
      },
    ],
    planesSet: 1,
    weather: {
      at: at - 2 * HOUR,
      days: [0, 1].map(k => ({
        date: day(k),
        code: 61,
        tMin: 3,
        tMax: 8,
        cloud: 60,
        rain: 1,
      })),
      // Per hour, over the change of the clock.
      hours: Array.from({ length: 48 }, (_, k) => ({
        t: at - (at % HOUR) + (k - 6) * HOUR,
        code: 3,
        temp: 5,
        cloud: 60,
        rain: 0,
      })),
    },
    forecastAt: at - 1.5 * HOUR,
    backtest: {
      list: [-3, -2, -1].map(k => ({ date: day(k), meas: 4, pred: 3.8 })),
    },
  };
  const homey = {
    app: {
      shadowService: x.service,
      solarService: { status: () => solar, isDark: () => false },
      awayStatus: () => x.service.awayStatus(),
      recorderService: {
        storageHandle: () => x.s,
        backfillBrief: () => null,
        currentValue: () => 12,
        openReplace: () => null,
        recorderBrief: () => ({
          startedAt: at - 24 * HOUR,
          storageError: null,
          enabled: true,
          offMs: null,
          lastTs: nowS - 30,
          lastGoodTs: nowS - 30,
        }),
      },
    },
    settings: { get: (k: string) => x.settings.get(k) ?? null },
    clock: { getTimezone: () => AMS },
    drivers: {
      getDriver: () => ({
        getDevices: () => [{ getCapabilityValue: () => 10 }],
      }),
    },
  };
  const file = 'api';
  const m = (await import(`../../${file}.ts`)) as {
    default?: Record<string, Handler>;
  };
  const api = m.default ?? (m as unknown as Record<string, Handler>);
  const clock = Date.now;
  Date.now = () => at;
  try {
    const page: Answers = {};
    for (const [uri, name] of [
      ['/ems/shadow', 'getEmsShadow'],
      ['/ems/now', 'getEmsNow'],
      ['/ems/steer', 'getEmsSteer'],
      ['/messages', 'getMessages'],
      ['/away', 'getAway'],
      ['/appliances', 'getAppliances'],
      ['/group', 'getGroup'],
      ['/plan/settings', 'getPlanSettings'],
    ])
      page[`GET ${uri}`] = await api[name!]!({ homey });
    // An advice, a run set ready and one that is busy.
    const startMs = at + 4 * HOUR;
    (page['GET /appliances'] as { views: unknown[] }).views = [
      {
        id: 'wash',
        name: 'Wasmachine',
        role: 'shift',
        parent: null,
        learn: { n: 4, kwh: 1.2, quarters: 6, shape: [], perWeek: 2 },
        advice: {
          startMs,
          endMs: startMs + 1.5 * HOUR,
          cost: 0.2,
          nowCost: 0.5,
          saving: 0.3,
          goodNow: false,
        },
        planned: { id: 'wash', startMs, src: 'page' },
        text: 'x',
        nowW: 1900,
        running: { sinceMs: at - HOUR / 3, kwh: 0.3 },
      },
    ];
    const input: WidgetInput = {
      nowMs: at,
      timeZone: AMS,
      status: x.service.status(),
      now: null,
      measured: [],
      evaluation: [],
      solar: solar as unknown as SolarStatus,
      solarMeasuredKwh: 1.2,
    };
    const widgets = {
      plan: planWidget(input),
      prices: pricesWidget(input),
      sun: sunWidget(input),
    };
    return JSON.parse(JSON.stringify({ page, widgets })) as {
      page: Answers;
      widgets: typeof widgets;
    };
  } finally {
    Date.now = clock;
  }
}

/** All there is of a node: its words, its place in a chart, its fields. */
function whole(n: FakeEl | FakeNode | string): string {
  if (typeof n === 'string') return n;
  const f = n as Partial<FakeEl>;
  const own = [f.id, n.className, f.hidden, f.open, f.checked, f.value];
  return (
    `<${n.tag} ${own.join()} ${JSON.stringify(n.attrs)} ` +
    `${JSON.stringify(n.style)}>${n.children.map(whole).join('')}</${n.tag}>`
  );
}
const words = (html: string): string =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ');
/** The words where the two part, then the marks there: not a megabyte. */
function same(got: string, want: string, what: string): void {
  for (const f of [words, (x: string) => x]) {
    const [a, b] = [f(got), f(want)];
    let k = 0;
    while (k < a.length && a[k] === b[k]) k++;
    const near = (x: string) => x.slice(Math.max(0, k - 200), k + 100);
    if (a !== b) expect(near(a), what).toBe(near(b));
  }
}

const charge = { action: { kind: 'charge', w: 2000 } };
function openPage(at: number, answers: Answers): SettingsPage {
  const s = openSettings({ nowMs: at, nested: true });
  s.settings.emsSchedule = {
    base: 'ems',
    blocks: [
      { ...charge, days: ['ma', 'vr'], from: '02:00', to: '05:00' },
      { ...charge, days: ['za', 'zo'], from: '22:00', to: '07:00' },
    ],
  };
  for (const [k, v] of Object.entries(answers)) s.api[k] = () => v;
  return s;
}

/** The page after every sheet was opened, as this device draws it. */
function drawn(at: number, answers: Answers): string {
  const s = openPage(at, answers);
  // Elsewhere the page looks twice at the start (the zone comes with the
  // first answer). Some marks are only right the second time: at home too.
  for (let i = 0; i < 2; i++) {
    s.page.load(s.homey);
    s.timeouts();
  }
  for (const name of SHEETS) {
    s.page.showTab(s.homey, name);
    for (let i = 0; i < 3; i++) s.timeouts();
  }
  // What a sheet drew stays in the page when the next one opens.
  return whole(s.page.document.body as FakeEl);
}

async function widget(kind: string, at: number, data: object) {
  const day = kind === 'plan' ? 'next24' : 'both';
  const run = await runPage(
    pageHtml(kind as WidgetKind),
    {
      __: key => (key as Record<string, string>).nl,
      api: () => Promise.resolve({ ...data }),
      getSettings: () => ({ day }),
    },
    { nowMs: at }
  );
  return whole(run.root);
}

describe.each(MOMENTS)('%s', (_name, iso, device) => {
  const at = Date.parse(iso);
  let app: Awaited<ReturnType<typeof answersAt>>;
  beforeAll(async () => {
    app = await answersAt(at);
  });

  it(`the page in ${device} is the page at home`, async () => {
    const there = await deviceIn(device, () => drawn(at, app.page));
    same(there, drawn(at, app.page), device);
  });

  it('and so are the widgets with hours', async () => {
    for (const [kind, data] of Object.entries(app.widgets)) {
      const told = { ...(data as object), timeZone: HOME };
      const want = await widget(kind, at, told);
      expect(words(want)).toMatch(/ 0[06] /); // hours under the bars
      for (const place of ELSEWHERE) {
        const got = await deviceIn(place, () => widget(kind, at, told));
        same(got, want, `${kind} in ${place}`);
      }
    }
  });
});

describe('a page that was just opened in New York', () => {
  // Sunday 28 March 03:10 at home; there Saturday 21:10.
  const at = Date.parse('2027-03-28T01:10:00Z');
  let answers: Answers;
  beforeAll(async () => {
    answers = (await answersAt(at)).page;
  });
  it('goes to the clock of the Homey with the first answer', async () => {
    await deviceIn(NY, () => {
      const s = openSettings({ nowMs: at, nested: true });
      const { byId, page } = s;
      s.settings.diagDevices = {};
      // No answer yet: the app still starts. The settings are there.
      page.showTab(s.homey, 'overview');
      expect(page.HbmZone.name()).toBeNull();
      // Nothing read, so no time when it was.
      expect(byId('refreshed').textContent).toBe('');
      expect(byId('exportFrom').value).toBe('2027-03-27');
      // The user picks a day of his own for the end.
      byId('exportTo').value = '2027-03-20';
      s.asked = [];
      s.api['GET /ems/shadow'] = () => answers['GET /ems/shadow'];
      page.load(s.homey);
      expect(page.HbmZone.name()).toBe(HOME);
      s.timeouts();
      expect(byId('refreshed').textContent).toMatch(/ 0?3:10/);
      expect(byId('exportFrom').value).toBe('2027-03-28');
      expect(byId('exportTo').value).toBe('2027-03-20');
      // Once more for what was drawn too early, and that is all.
      const looks = () => s.asked.filter(x => /shadow/.test(x)).length;
      expect(looks()).toBe(2);
      page.load(s.homey);
      s.timeouts();
      expect(looks()).toBe(3);
    });
  });

  it('the week of the schedule is the week at home', async () => {
    // Monday 29 March 00:10 at home; there still Sunday, in the week before.
    const monday = Date.parse('2027-03-28T22:10:00Z');
    const grids = (): string[] => {
      const s = openPage(monday, {});
      s.settings.emsSchedule = {
        base: 'ems',
        blocks: [
          {
            ...charge,
            days: [],
            date: '2027-03-30',
            from: '10:00',
            to: '12:00',
          },
        ],
      };
      // The schedule comes from the settings, before the app says anything.
      s.page.showTab(s.homey, 'schedule');
      const first = words(whole(s.byId('schWeek')));
      s.api['GET /ems/shadow'] = () => answers['GET /ems/shadow'];
      s.page.load(s.homey);
      s.timeouts();
      return [first, words(whole(s.byId('schWeek')))];
    };
    const [home] = grids();
    expect(home).toContain('di Blok 1 · 2027-03-30 · 10:00–12:00');
    const [first, then] = await deviceIn(NY, grids);
    expect(first).not.toContain('Blok 1');
    expect(then).toBe(home);
  });

  it('reads the hours the app writes in its texts as those of the Homey', async () => {
    const blocks = [
      '28-03 01:45-03:30 HOLD 32%', // over the hour that is skipped
      '28-03 02:30-04:00 HOLD 32%',
      '31-10 01:00-02:15 G2400 80%',
      '31-10 02:30-02:15 G2400 80%', // into the hour that comes again
      '31-10 23:45-00:00 HOLD 60%',
      '31-12 22:00-06:00 HOLD 60%',
    ];
    const read = (s: SettingsPage, now: number) =>
      blocks.map(b => s.page.dsBlockTimes(b, now));
    const spring = Date.parse('2027-03-27T23:10:00Z');
    const autumn = Date.parse('2027-10-30T22:10:00Z');
    const s = openPage(at, answers);
    const want = [read(s, spring), read(s, autumn)];
    expect(want[1]![3]).toEqual({
      start: Date.parse('2027-10-31T00:30:00Z'),
      end: Date.parse('2027-10-31T01:15:00Z'),
    });
    for (const device of ELSEWHERE) {
      const got = await deviceIn(device, () => {
        const there = openPage(at, answers);
        there.page.load(there.homey);
        return [read(there, spring), read(there, autumn)];
      });
      expect(got, device).toEqual(want);
    }
  });

  it('dsIso gives the day at home for a plain date too', async () => {
    await deviceIn(NY, () => {
      const s = openPage(at, answers);
      s.page.load(s.homey);
      expect(s.page.dsIso(new Date(at))).toBe('2027-03-28');
      expect(s.page.dsIso(s.page.HbmZone.date(at))).toBe('2027-03-28');
    });
  });

  it('the report says when it was made at home', async () => {
    const made = (s: SettingsPage) =>
      s.page.HbmReport.moment(at, (k: string) =>
        k === 'months' ? 'jan,feb,maart' : k
      ).replace(/\u00a0/g, ' ');
    await deviceIn(NY, () => {
      const s = openPage(at, answers);
      expect(made(s)).toBe('27 maart 2027 21:10');
      s.page.load(s.homey);
      expect(made(s)).toBe('28 maart 2027 03:10');
    });
  });

  it('an app that does not tell its zone: the clock of the device, as before', async () => {
    const mute = JSON.parse(
      JSON.stringify(answers, (k, v: unknown) =>
        k === 'timeZone' ? undefined : v
      )
    ) as Answers;
    await deviceIn(NY, () => {
      const s = openPage(at, mute);
      s.page.load(s.homey);
      s.timeouts();
      expect(s.page.HbmZone.name()).toBeNull();
      expect(s.page.hhmm(at)).toBe('21:10');
      expect(s.page.today()).toBe('2027-03-27');
      expect(s.byId('refreshed').textContent).toMatch(/ (21|9):10/);
    });
  });
});
