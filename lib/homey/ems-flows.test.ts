import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ApplianceView } from '../ems/appliances';
import type { EvalDay } from '../ems/evaluate';
import type { PlanAction, PlanRow } from '../ems/planner';
import { PLAN_SETTINGS_KEY } from '../ems/plan-settings';
import { reserveNow } from '../ems/reserve';
import { IDLE, watchStep } from '../ems/run-watch';
import { SCHEDULE_KEY } from '../ems/schedule';
import type { EmsMode } from '../ems/steer';
import type { TextLang } from '../ems/text-lang';
import { EmsFlows, STOPPED_AFTER_MS, type FlowsDeps } from './ems-flows';

/** 0.7.7 (owner, 02-01-2027): the flow cards of the plan and the steering. */

const Q = 900_000;
const MIN = 60_000;
const T = Date.parse('2026-12-20T01:00:00Z'); // 02:00 local
const ZONE = 'Europe/Amsterdam';
const rows = (...a: PlanAction[]): PlanRow[] =>
  a.map((x, i) => ({
    t: T + i * Q,
    a: x,
    x: 0,
    soc: 50 + i,
    p: 0.2,
    rw: 0,
    dw: 0,
  }));

type Fired = [string, Record<string, unknown>, Record<string, unknown>];

function world() {
  const settings = new Map<string, unknown>();
  const meta = new Map<string, string>();
  const fired: Fired[] = [];
  const errors: unknown[] = [];
  const listeners = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  const lists = new Map<string, (query: string) => Promise<unknown>>();
  const w = {
    now: T + 90_000,
    mode: 'live' as EmsMode,
    lang: 'nl' as TextLang,
    plan: rows('G2400', 'G2400', 'SELF') as PlanRow[] | null,
    planAt: (T + 90_000) as number | null,
    soc: 62 as number | null,
    away: false,
    active: true,
    awaySince: undefined as number | undefined,
    lastError: null as string | null,
    there: true,
    /** What Live ordered; 'plan' = just what the plan says. */
    order: 'plan' as number | null | 'plan',
    db: true,
    kicks: 0,
    settings,
    meta,
    fired,
    errors,
  };
  const card = (id: string) => ({
    registerRunListener: (fn: (...args: never[]) => Promise<unknown>) =>
      void listeners.set(id, fn as never),
    registerArgumentAutocompleteListener: (
      arg: string,
      fn: (query: string) => Promise<unknown>
    ) => void lists.set(`${id}.${arg}`, fn),
    trigger: async (
      tokens: Record<string, unknown>,
      state: Record<string, unknown> = {}
    ) => void fired.push([id, tokens, state]),
  });
  const planned = (): number | null => {
    const q = (w.planAt ?? 0) - ((w.planAt ?? 0) % Q);
    const a = w.plan?.find(r => r.t === q)?.a ?? 'SELF';
    const n = Number(a.slice(1));
    return a === 'SELF' ? null : a === 'HOLD' ? 0 : a[0] === 'D' ? -n : n;
  };
  const host = {
    quickFacts: () => ({
      ...(w.active && w.mode === 'live'
        ? { orderW: w.order === 'plan' ? planned() : w.order }
        : {}),
      plan:
        w.plan === null
          ? null
          : { rows: w.plan, blocks: [], safe: false, inp: { soc: w.soc } },
      planAt: w.planAt,
      lastError: w.lastError,
      errorCode: null,
      prices: null,
      capKwh: 7.2,
      minSocPct: 10,
      maxSocPct: 100,
      etaC: 0.91,
      chargeW: 2400,
      room: null,
      lock: { ok: true, reasons: [] },
      active: w.active,
      due: false,
      away: w.away,
      heldW: null,
      groupMayAct: false,
      groupShared: false,
    }),
    nowReading: async () => ({
      at: w.now,
      socPct: w.soc,
      ...(w.away ? { batteryAway: {} } : {}),
    }),
    kick: () => void w.kicks++,
    status: () => ({
      lastRunAt: w.planAt,
      lastError: w.lastError,
      reasons: ['Stroom is nu goedkoop.'],
      steer: {
        live: {
          active: w.active,
          ...(w.awaySince === undefined ? {} : { awaySince: w.awaySince }),
          interlock: { ok: true, reasons: [] },
        },
      },
    }),
  };
  const make = (): EmsFlows =>
    new EmsFlows({
      flow: () =>
        ({
          getTriggerCard: card,
          getConditionCard: card,
          getActionCard: card,
        }) as never,
      settings: {
        get: k => settings.get(k),
        set: (k, v) => void settings.set(k, v),
        unset: k => void settings.delete(k),
      },
      plan: () => (w.there ? (host as never) : null),
      mode: () => w.mode,
      store: () =>
        w.db
          ? {
              getMeta: k => meta.get(k) ?? null,
              setMeta: (k, v) => void meta.set(k, v),
            }
          : null,
      choices: query => [{ id: 'plug-1', name: `Droger ${query}` }],
      plug: d => d?.id,
      zone: () => ZONE,
      lang: () => w.lang,
      now: () => w.now,
      log: () => undefined,
      error: (...e) => void errors.push(e),
    } as FlowsDeps);
  const flows = make();
  flows.register();
  const ask = (id: string, args: unknown = {}, state?: unknown) =>
    listeners.get(id)!(args, state);
  const ids = (): string[] => fired.map(f => f[0]);
  return Object.assign(w, { flows, make, ask, ids, listeners, lists });
}
let w: ReturnType<typeof world>;
beforeEach(() => {
  w = world();
});

describe('the cards Homey shows are the cards the app answers', () => {
  it('each new condition and action has its listener, and its argument', () => {
    for (const [kind, ids] of [
      ['conditions', ['plan_within', 'battery_has', 'steers_now']],
      ['actions', ['reserve_set', 'reserve_back', 'charge_tonight']],
      ['triggers', ['plan_step', 'appliance_dear_start']],
    ] as const)
      for (const id of ids) {
        expect(w.listeners.has(id), id).toBe(true);
        const d = JSON.parse(
          readFileSync(`.homeycompose/flow/${kind}/${id}.json`, 'utf8')
        ) as {
          tokens?: unknown[];
          args?: Array<{ type: string; name: string }>;
        };
        // Without a listener the list in the card stays empty.
        for (const a of d.args ?? [])
          expect(w.lists.has(`${id}.${a.name}`), `${id}.${a.name}`).toBe(
            a.type === 'autocomplete'
          );
        // An action with tags disappears from the ordinary flow editor.
        if (kind === 'actions') expect(d.tokens, id).toBeUndefined();
      }
  });

  it('a trigger gives just the tags that are in its description', async () => {
    w.flows.ran(); // the first step is only kept
    w.now += 2 * Q;
    w.planAt = w.now;
    w.flows.ran();
    w.flows.dayReady(day(), 'Gisteren …');
    w.active = false;
    w.flows.ran();
    w.now += STOPPED_AFTER_MS;
    w.planAt = w.now;
    w.flows.ran();
    w.active = true;
    w.flows.ran();
    dear();
    expect(new Set(w.ids())).toEqual(
      new Set([
        'plan_step',
        'day_result',
        'steering_stopped',
        'steering_back',
        'appliance_dear_start',
      ])
    );
    for (const [id, tokens] of w.fired) {
      const d = JSON.parse(
        readFileSync(`.homeycompose/flow/triggers/${id}.json`, 'utf8')
      ) as { tokens: Array<{ name: string; type: string }> };
      expect(Object.keys(tokens).sort(), id).toEqual(
        d.tokens.map(t => t.name).sort()
      );
      for (const t of d.tokens)
        expect(typeof tokens[t.name], `${id}.${t.name}`).toBe(t.type);
    }
  });
});

describe('the battery begins a new step', () => {
  it('once per step, with what a flow needs', () => {
    w.flows.ran();
    expect(w.fired).toEqual([]); // nothing began: the app was just updated
    w.now += 5 * MIN;
    w.planAt = w.now;
    w.flows.ran();
    expect(w.fired).toEqual([]);
    w.now = T + 2 * Q + 90_000;
    w.planAt = w.now;
    w.flows.ran();
    w.flows.ran();
    expect(w.fired).toHaveLength(1);
    expect(w.fired[0]).toEqual([
      'plan_step',
      {
        step: 'het huis helpen',
        code: 'help',
        watts: 0,
        until: 'het eind van het plan',
        minutes: 14,
        soc_end: 52,
        price: 0.2,
        text: 'De accu helpt nu het huis. Stroom is nu goedkoop.',
      },
      { step: 'help' },
    ]);
  });

  it('the choice of the card: every step, or one', async () => {
    const state = { step: 'charge' };
    expect(await w.ask('plan_step', { step: 'any' }, state)).toBe(true);
    expect(await w.ask('plan_step', { step: 'charge' }, state)).toBe(true);
    expect(await w.ask('plan_step', { step: 'hold' }, state)).toBe(false);
  });

  it('another power is no new step; a restart of the app neither', () => {
    w.flows.ran();
    w.plan = rows('G800', 'SELF');
    w.flows.ran();
    const again = w.make(); // what it told is kept in the database
    again.ran();
    expect(w.fired).toEqual([]);
  });

  it('not in Schaduw, nor with an old plan or none', () => {
    w.flows.ran();
    w.plan = rows('HOLD');
    w.mode = 'shadow';
    w.flows.ran();
    w.mode = 'live';
    w.planAt = w.now - 21 * MIN;
    w.flows.ran();
    w.planAt = w.now;
    w.lastError = 'geen prijzen';
    w.flows.ran();
    w.lastError = null;
    w.there = false;
    w.flows.ran();
    expect(w.fired).toEqual([]);
    expect(w.errors).toEqual([]);
    w.there = true;
    w.flows.ran();
    expect(w.ids()).toEqual(['plan_step']);
  });
});

describe('the app no longer steers, and steers again', () => {
  const wait = (ms: number): void => {
    w.now += ms;
    w.planAt = w.now;
    w.flows.ran();
  };
  it('after a quarter of an hour, once, and how long it took', () => {
    w.plan = rows(...Array<PlanAction>(20).fill('HOLD'));
    w.flows.ran();
    w.awaySince = w.now;
    wait(0);
    wait(10 * MIN);
    expect(w.fired).toEqual([]); // a hiccup is no news
    wait(5 * MIN);
    wait(5 * MIN);
    expect(w.fired).toEqual([
      [
        'steering_stopped',
        { reason: 'De accu is niet bereikbaar.', since: '02:01' },
        {},
      ],
    ]);
    // A restart in between: not told again.
    w.make().ran();
    expect(w.fired).toHaveLength(1);
    w.awaySince = undefined;
    wait(10 * MIN);
    expect(w.fired[1]).toEqual(['steering_back', { minutes: 30 }, {}]);
    wait(5 * MIN);
    expect(w.fired).toHaveLength(2);
  });

  it('a hiccup that is over before that tells nothing', () => {
    w.awaySince = w.now;
    wait(0);
    w.awaySince = undefined;
    wait(10 * MIN);
    w.awaySince = w.now;
    wait(0);
    wait(10 * MIN);
    expect(w.fired).toEqual([]);
  });

  it('not when the user chose Schaduw or Uit', () => {
    for (const mode of ['shadow', 'off'] as const) {
      w.mode = mode;
      w.active = false;
      wait(0);
      wait(STOPPED_AFTER_MS);
      wait(STOPPED_AFTER_MS);
    }
    expect(w.fired).toEqual([]);
  });

  it('the guard ended Live: at once, with its reason, and once', () => {
    w.plan = rows(...Array<PlanAction>(20).fill('HOLD'));
    w.flows.ran();
    w.mode = 'shadow';
    w.active = false;
    w.flows.fellBack('De accu volgt niet.');
    wait(5 * MIN);
    expect(w.ids()).toEqual(['steering_stopped']);
    expect(w.fired[0]![1].reason).toBe('De accu volgt niet.');
    w.mode = 'live';
    w.active = true;
    wait(60 * MIN);
    expect(w.fired[1]).toEqual(['steering_back', { minutes: 65 }, {}]);
  });
});

describe('conditions', () => {
  it('the plan, now or within some hours', async () => {
    const ask = (when: string, step: string) =>
      w.ask('plan_within', { when, step });
    expect(await ask('now', 'charge')).toBe(true);
    expect(await ask('now', 'help')).toBe(false);
    expect(await ask('1', 'help')).toBe(true);
    // The plan ends before that: no "no", for the other way round is a yes.
    await expect(ask('12', 'supply')).rejects.toThrow('prijzen van morgen');
    w.plan = rows(...Array<PlanAction>(60).fill('HOLD'));
    expect(await ask('12', 'supply')).toBe(false);
  });

  it('"now" is what the battery was told, not what the plan wants', async () => {
    const now = (step: string) => w.ask('plan_within', { when: 'now', step });
    w.plan = rows('SELF', 'SELF');
    w.order = 2400; // the order to stop got lost
    expect(await now('charge')).toBe(true);
    expect(await now('help')).toBe(false);
    w.mode = 'shadow'; // there the plan is all there is
    expect(await now('help')).toBe(true);
  });

  it('what it cannot know is an error, never "no"', async () => {
    const ask = () => w.ask('plan_within', { when: '2', step: 'charge' });
    w.mode = 'off';
    await expect(ask()).rejects.toThrow('De app staat op Uit');
    w.mode = 'shadow';
    expect(await ask()).toBe(true); // what it would do
    w.planAt = w.now - 21 * MIN;
    await expect(ask()).rejects.toThrow('nu geen plan');
    w.planAt = w.now;
    w.lastError = 'x';
    await expect(ask()).rejects.toThrow('nu geen plan');
    w.lastError = null;
    w.plan = null;
    await expect(ask()).rejects.toThrow('nu geen plan');
    w.there = false;
    await expect(ask()).rejects.toThrow('nu geen plan');
  });

  it('what the battery can still give: down to the reserve', async () => {
    const has = (kwh: number) => w.ask('battery_has', { kwh });
    // 62 % of 7.2 kWh, down to 10 % or the reserve, with the loss off.
    w.settings.set(PLAN_SETTINGS_KEY, reserveOf(0));
    expect(await has(3)).toBe(true);
    expect(await has(3.5)).toBe(false);
    w.settings.set(PLAN_SETTINGS_KEY, reserveOf(50));
    expect(await has(1)).toBe(false);
    // Nor below it in a block of the week that does not look at it.
    const block = (strategy: string) => ({
      days: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'],
      from: '00:00',
      to: '24:00',
      action: { kind: 'strategy', strategy },
    });
    w.settings.set(SCHEDULE_KEY, { base: 'ems', blocks: [block('self')] });
    expect(await has(3)).toBe(true);
    w.settings.set(SCHEDULE_KEY, { base: 'self', blocks: [block('ems')] });
    expect(await has(3)).toBe(false);
    // An empty field is no 0, or the answer would always be yes.
    for (const kwh of [null, '', 0, undefined] as unknown as number[])
      await expect(has(kwh)).rejects.toThrow('Vul een getal in');
    // Nul op de meter does not look at the reserve.
    w.settings.set(SCHEDULE_KEY, { base: 'self', blocks: [] });
    expect(await has(3)).toBe(true);
    w.away = true;
    await expect(has(1)).rejects.toThrow('niet uitlezen');
    w.away = false;
    w.soc = null;
    await expect(has(1)).rejects.toThrow('niet uitlezen');
  });

  it('whether it steers now', async () => {
    expect(await w.ask('steers_now')).toBe(true);
    w.awaySince = w.now;
    expect(await w.ask('steers_now')).toBe(false);
    w.awaySince = undefined;
    w.mode = 'shadow';
    expect(await w.ask('steers_now')).toBe(false);
  });
});

/** A stored setting that holds just the reserve. */
function reserveOf(pct: number): Record<string, unknown> {
  return { reservePct: pct };
}

describe('actions: what the page can do as well, and nothing else', () => {
  const now = () => reserveNow(w.settings.get(PLAN_SETTINGS_KEY));
  const set = (pct: number) => w.ask('reserve_set', { pct });

  it('the reserve up, and back to what it was', async () => {
    const was = now();
    expect(await set(80)).toBe(true);
    expect(now()).toBe(80);
    expect(await set(90)).toBe(true);
    expect(await w.ask('reserve_back')).toBe(true);
    expect(now()).toBe(was); // not 80: what it was before the flows
    const kicks = w.kicks;
    expect(await w.ask('reserve_back')).toBe(true); // nothing left to do
    expect(w.kicks).toBe(kicks);
  });

  it('the same number again costs nothing: no write, no new plan', async () => {
    await set(80);
    const kicks = w.kicks;
    for (let i = 0; i < 100; i++) await set(80);
    expect(w.kicks).toBe(kicks);
  });

  it('two flows against each other: it ends on the safe side', async () => {
    const tries: string[] = [];
    for (let i = 0; i < 8; i++) {
      await set(80);
      await w.ask('reserve_back').then(
        () => tries.push('back'),
        (e: Error) => tries.push(e.message.slice(0, 27))
      );
    }
    expect(tries.slice(0, 4)).toEqual(Array(4).fill('back'));
    expect(tries[4]).toBe('Flows hebben de reserve al ');
    expect(now()).toBe(80);
    w.now += 10 * MIN + 1;
    expect(await w.ask('reserve_back')).toBe(true);
  });

  it('refuses what has no effect, or is no percentage', async () => {
    for (const bad of [-5, 101, 12.5, NaN, null, ''] as number[])
      await expect(set(bad)).rejects.toThrow('heel getal');
    w.settings.set(SCHEDULE_KEY, { base: 'self', blocks: [] });
    await expect(set(80)).rejects.toThrow('telt de reserve niet');
    w.lang = 'en';
    await expect(set(80)).rejects.toThrow('does not count');
    expect(w.kicks).toBe(0);
  });

  it('charge tonight: outside Live it says why, and sets nothing', async () => {
    w.mode = 'shadow';
    w.settings.set('emsMode', 'shadow');
    await expect(w.ask('charge_tonight')).rejects.toThrow(
      'stuurt de accu nu niet'
    );
    expect(w.settings.has('emsTonight')).toBe(false);
    // Nor "done" while a block of before still waits.
    w.settings.set('emsTonight', { id: 'n1' });
    await expect(w.ask('charge_tonight')).rejects.toThrow('Live aan');
  });
});

describe('found in the review of 02-01-2027', () => {
  const run = (ms = 0): void => {
    w.now += ms;
    w.planAt = w.now;
    w.flows.ran();
  };
  const steps = (): unknown[] =>
    w.fired.filter(f => f[0] === 'plan_step').map(f => f[1].code);

  it('an order that is lost is no new step: the battery still charges', () => {
    w.plan = rows('G2400', 'SELF', 'SELF', 'SELF');
    run();
    w.order = 2400; // not answered
    run(Q);
    expect(steps()).toEqual([]);
    w.order = 'plan'; // the next run gets through
    run(5 * MIN);
    expect(steps()).toEqual(['help']);
  });

  it('a plan that changes its mind within the quarter tells nothing', () => {
    w.plan = rows('SELF', 'SELF');
    run();
    w.plan = rows('G2400', 'G2400');
    w.order = null; // Live waits for the next quarter
    run(5 * MIN);
    expect(steps()).toEqual([]);
  });

  it('out of Live and back: charging again is a new step', () => {
    for (const away of ['shadow', 'off'] as const) {
      w = world();
      w.plan = rows(...Array<PlanAction>(20).fill('G2400'));
      run();
      w.mode = away;
      run(5 * MIN);
      w.mode = 'live';
      run(5 * MIN);
      run(5 * MIN);
      expect(steps(), away).toEqual(['charge']);
    }
  });

  it('a battery that was only away goes on without a new step', () => {
    w.plan = rows(...Array<PlanAction>(20).fill('G2400'));
    run();
    w.awaySince = w.now;
    run(5 * MIN);
    w.awaySince = undefined;
    run(5 * MIN);
    expect(steps()).toEqual([]);
  });

  it('full, and 99 %, and full: one message', () => {
    w.plan = rows('G2400', 'G2400', 'G2400', 'G2400');
    w.plan.forEach(r => (r.soc = 98));
    run();
    for (const [soc, f] of [
      [100, 1],
      [99, 0],
      [100, 1],
      [99, 0],
    ] as const) {
      w.plan.forEach(r => {
        r.soc = soc;
        if (f) r.f = 1;
        else delete r.f;
      });
      run(5 * MIN);
    }
    expect(steps()).toEqual(['hold']);
  });

  it('the guard ends Live after the battery was away: that is told too', () => {
    w.awaySince = w.now;
    run();
    run(STOPPED_AFTER_MS);
    w.awaySince = undefined;
    w.mode = 'shadow';
    w.active = false;
    w.flows.fellBack('De accu volgt niet.');
    run(5 * MIN);
    // And once more, after the user switched Live on again.
    w.now += 60 * MIN;
    w.flows.fellBack('De andere sturing staat aan.');
    expect(w.fired.map(f => f[1].reason)).toEqual([
      'De accu is niet bereikbaar.',
      'De accu volgt niet.',
      'De andere sturing staat aan.',
    ]);
  });

  it('told before the database was there: kept as soon as it is', () => {
    w.meta.set('flow.cards', JSON.stringify({ step: 'charge' }));
    w.db = false;
    const f = w.make();
    w.mode = 'shadow';
    w.active = false;
    f.fellBack('de app stopte drie keer in 24 uur onverwacht');
    w.db = true;
    f.ran();
    expect(JSON.parse(w.meta.get('flow.cards')!)).toMatchObject({
      step: 'none',
      stop: { told: 2 },
    });
    const next = w.make(); // the app starts again
    w.mode = 'live';
    w.active = true;
    next.ran();
    expect(w.ids()).toContain('steering_back');
  });

  it('the advice of hours ago is no advice', () => {
    w.planAt = w.now - 3 * 60 * MIN;
    dear();
    w.planAt = w.now;
    w.lastError = 'geen netmeter';
    dear();
    expect(w.fired).toEqual([]);
  });

  it('a reason belongs to the quarter of the plan', () => {
    w.plan = rows('G2400', 'SELF', 'HOLD');
    run();
    w.planAt = T + 2 * Q - 3000; // three seconds before the quarter
    w.now = T + 2 * Q + 2000;
    w.flows.ran();
    expect(w.fired.map(f => f[1].text)).toEqual([
      'De accu helpt nu het huis tot 02:30. Stroom is nu goedkoop.',
    ]);
  });

  it('charging a full battery once a night, whatever the flow does', async () => {
    const night = { from: T - Q, to: T + 16 * Q };
    w.meta.set('flow.cards', JSON.stringify({ night }));
    const kicks = w.kicks;
    expect(await w.make().chargeTonight()).toBe(true); // 02:01 that night
    expect(w.kicks).toBe(kicks);
    expect(w.settings.has('emsTonight')).toBe(false);
  });
});

const view = (over: object = {}) =>
  ({
    id: 'plug-1',
    name: 'Droger',
    role: 'shift',
    advice: {
      startQ: 17,
      cost: 0.31,
      nowCost: 0.52,
      saving: 0.21,
      worstCost: 0.6,
      goodNow: false,
      startMs: T + 17 * Q,
      endMs: T + 23 * Q,
    },
    ...over,
  }) as unknown as ApplianceView;

/** The dryer is switched on, one reading a minute. */
function dear(watts = [0, 300, 2000, 2000, 2000, 2000], v = view()): void {
  let s = { ...IDLE };
  const from = w.now - 60 * MIN;
  for (const x of watts) {
    s = watchStep(s, x, w.now).state;
    // While it runs there is no advice for it any more.
    w.flows.watch(s.on ? { ...v, advice: null } : v, s, from);
    w.now += MIN;
  }
}

describe('a device begins at an expensive moment', () => {
  it('once per run, and only from the cents of the card on', async () => {
    dear([0, 300, ...Array<number>(15).fill(2000)]);
    expect(w.fired).toHaveLength(1);
    const [id, tokens, state] = w.fired[0]!;
    expect(id).toBe('appliance_dear_start');
    expect(tokens).toMatchObject({ device: 'Droger', saving: 0.21 });
    expect(tokens.text).toContain('Wachten scheelt € 0,21');
    const ask = (cents: number, plug = 'plug-1') =>
      w.ask(id, { device: { id: plug }, cents }, state);
    expect(await ask(10)).toBe(true);
    expect(await ask(21)).toBe(true);
    expect(await ask(22)).toBe(false);
    expect(await ask(10, 'plug-2')).toBe(false);
  });

  it('not in Uit, not for a light that blinks, not when now is fine', () => {
    dear([0, 33, 33, 33, 33, 33]);
    dear(undefined, view({ advice: null }));
    w.mode = 'off';
    dear();
    expect(w.fired).toEqual([]);
  });
});

function day(over: Partial<EvalDay> = {}): EvalDay {
  return {
    date: '2026-12-19',
    measured: { net: 2.406, cost: 2.4, socEnd: 66 },
    app: { net: 2.17, cost: 2.2, socEnd: 66 },
    none: { cost: 2.24 },
    houseKwh: 10.6,
    meanPrice: 0.2143,
    store: { outKwh: 1.62 },
    ...over,
  } as unknown as EvalDay;
}

describe('the figures of yesterday', () => {
  it('as numbers to count with; costs that came out higher are below 0', () => {
    w.flows.dayReady(day(), 'Gisteren …');
    w.flows.dayReady(day({ measured: null, houseKwh: 0 }), 'x');
    expect(w.fired.map(f => f[1])).toEqual([
      {
        date: '2026-12-19',
        cost: 2.41,
        saved: -0.17,
        cost_kwh: 0.227,
        price: 0.214,
        house_kwh: 10.6,
        battery_kwh: 1.62,
        measured: true,
        text: 'Gisteren …',
      },
      expect.objectContaining({ cost: 2.17, cost_kwh: 0, measured: false }),
    ]);
  });
});

describe('found in the second review', () => {
  const now = (step: string) => w.ask('plan_within', { when: 'now', step });
  it('"now" is an error while Live does not steer', async () => {
    w.awaySince = w.now; // it may still follow its last order
    w.order = null;
    await expect(now('charge')).rejects.toThrow('stuurt de accu nu niet');
    w.awaySince = undefined;
    w.active = false;
    await expect(now('charge')).rejects.toThrow('stuurt de accu nu niet');
  });

  it('Live for the first time, and after a run without a plan', () => {
    w.plan = rows(...Array<PlanAction>(20).fill('G2400'));
    w.mode = 'shadow';
    w.flows.ran();
    w.mode = 'live';
    w.flows.ran();
    expect(w.ids()).toEqual(['plan_step']);
    w.lastError = 'geen prijzen'; // the battery was handed back
    w.flows.ran();
    w.lastError = null;
    w.flows.ran();
    expect(w.ids()).toEqual(['plan_step', 'plan_step']);
  });

  it('a plan that holds at 100 % and tops up at 99 %: one message', () => {
    w.plan = rows('G2400');
    w.plan[0]!.soc = 97;
    w.flows.ran();
    for (const [a, soc] of [
      ['HOLD', 100],
      ['G600', 99],
      ['HOLD', 100],
      ['G600', 99],
    ] as const) {
      w.plan = rows(a);
      w.plan[0]!.soc = soc;
      w.flows.ran();
    }
    expect(w.fired.map(f => f[1].code)).toEqual(['hold']);
  });
});
