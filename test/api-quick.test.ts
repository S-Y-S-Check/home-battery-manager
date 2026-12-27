import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { QuickAnswer, QuickView } from '../lib/ems/quick';
import { quickWorld } from './quick-world';
import { ID } from './set-world';

/**
 * 0.6.9: POST /ems/quick, and what GET /ems/shadow and /plan/settings tell
 * about the card "Direct regelen" and the reserve.
 */

type Handler = (args: { homey: unknown; body?: unknown }) => Promise<unknown>;

async function api(): Promise<Record<string, Handler>> {
  const file = 'api';
  const mod = (await import(`../${file}.ts`)) as unknown as {
    default?: Record<string, Handler>;
  } & Record<string, Handler>;
  return mod.default ?? mod;
}

function homeyOf(a: ReturnType<typeof quickWorld> | null, language = 'nl') {
  const settings = a?.x.settings ?? new Map<string, unknown>();
  return {
    settings: {
      get: (k: string) => settings.get(k) ?? null,
      set: (k: string, v: unknown) => void settings.set(k, v),
      unset: (k: string) => void settings.delete(k),
    },
    app: a === null ? {} : { shadowService: a.x.service },
    i18n: { getLanguage: () => language },
    clock: { getTimezone: () => 'Europe/Amsterdam' },
    drivers: { getDriver: () => ({ getDevices: () => [] }) },
  };
}

interface Shadow {
  mode: string;
  setup: { group: { mains: boolean } };
  needs: Array<{ code: string }>;
  quick: QuickView | null;
  start: { steps: Array<{ id: string; done: boolean }> };
}

describe('the card “Direct regelen” in the app', () => {
  it('is a route of the app, for who is logged in only', () => {
    for (const file of ['.homeycompose/app.json', 'app.json']) {
      const app = JSON.parse(readFileSync(file, 'utf8')) as {
        api: Record<string, object>;
      };
      expect(app.api.postEmsQuick).toEqual({
        method: 'POST',
        path: '/ems/quick',
      });
    }
  });

  it('a press counts at once in GET /ems/shadow, also before the next run', async () => {
    const h = await api();
    const a = quickWorld();
    await a.minutes(6);
    const homey = homeyOf(a);
    const look = async () => (await h.getEmsShadow!({ homey })) as Shadow;
    expect(await look()).toMatchObject({
      mode: 'live',
      quick: { ready: true, reserve: { pct: 30, was: null }, tonight: null },
    });
    const press = async (body: unknown) =>
      (await h.postEmsQuick!({ homey, body })) as QuickAnswer;
    expect((await press({ do: 'reserve', pct: 50 })).ok).toBe(true);
    expect((await look()).quick!.reserve).toMatchObject({ pct: 50, was: 30 });
    const stop = await press({ do: 'stop' });
    expect(stop).toMatchObject({ ok: true, state: { mode: 'shadow' } });
    expect(await look()).toMatchObject({
      mode: 'shadow',
      quick: { mode: 'shadow', steers: false },
    });
  });

  it('without the plan service: the stored mode, and an answer in words', async () => {
    const h = await api();
    const homey = homeyOf(null, 'en');
    homey.settings.set('emsMode', 'live');
    const r = (await h.getEmsShadow!({ homey })) as Shadow;
    expect(r).toMatchObject({ mode: 'live', quick: { ready: true } });
    const no = (await h.postEmsQuick!({
      homey,
      body: { do: 'charge' },
    })) as QuickAnswer;
    expect(no).toMatchObject({ ok: false, error: 'starting' });
    expect(no.ok ? '' : no.why).toMatch(/^The app has made no plan yet/);
    // Stop works without it: the mode is what a start of the app reads.
    await h.postEmsQuick!({ homey, body: { do: 'stop' } });
    expect(homey.settings.get('emsMode')).toBe('shadow');
  });

  it('the reserve alone is no choice of the battery, nor a step done', async () => {
    const h = await api();
    const a = quickWorld();
    await a.minutes(6);
    const homey = homeyOf(a);
    await h.postEmsQuick!({ homey, body: { do: 'reserve', pct: 50 } });
    const plan = (await h.getPlanSettings!({ homey })) as {
      capStored: boolean | null;
      values: { reservePct: number };
    };
    expect(plan.values.reservePct).toBe(50);
    expect(plan.capStored).toBeNull(); // as before the press
    const { start } = (await h.getEmsShadow!({ homey })) as Shadow;
    expect(start.steps.find(s => s.id === 'numbers')!.done).toBe(false);
  });

  it('0.7.0: GET /ems/shadow tells what is still to do on Instellen, at once', async () => {
    const h = await api();
    const a = quickWorld({ group: null, mains: null });
    await a.minutes(6);
    const homey = homeyOf(a);
    const look = async () => (await h.getEmsShadow!({ homey })) as Shadow;
    expect((await look()).setup).toEqual({
      capStored: null,
      grid: true,
      supplier: null,
      end: '2027-01-01',
      group: {
        chosen: false,
        shared: false,
        plugs: 0,
        out: false,
        mains: false,
      },
    });
    // 0.7.2: and what Live would ask for.
    const needs = async () => (await look()).needs.map(n => n.code);
    expect(await needs()).toEqual(['group', 'mains']);
    // The same words GET /feedin, /group and /plan/settings go by.
    homey.settings.set('feedIn', { supplier: 'zonneplan', overrides: {} });
    homey.settings.set('emsGroup', { shared: true, amps: 16, plugs: ['a'] });
    homey.settings.set('planSettings', { capKwh: 7.2 });
    expect((await look()).setup).toEqual({
      capStored: true,
      grid: true,
      supplier: 'zonneplan',
      end: '2027-01-01',
      group: { chosen: true, shared: true, plugs: 1, out: false, mains: false },
    });
    // That one is not in Homey (any more), so nothing of the group is counted.
    expect(await needs()).toEqual(['group_plugs', 'mains']);
    homey.settings.set('emsGroup', {
      shared: true,
      amps: 16,
      plugs: [ID.sock],
    });
    expect(await needs()).toEqual(['mains']);
    homey.settings.set('emsMains', '3x25');
    expect(await needs()).toEqual([]);
    expect((await look()).setup.group.mains).toBe(true);
    expect(await h.getGroup!({ homey })).toMatchObject({ mains: '3x25' });
  });
});
