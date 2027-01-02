import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RecorderService } from '../lib/recorder/service';
import * as emsFlows from '../lib/homey/ems-flows';
import { appClass } from './app-class';

/**
 * 0.6.4: what app.ts and api.ts add to "Vervangen door…": our own flow cards
 * that name the old plug, and the two routes.
 */

interface AppParts {
  registerEmsFlowCards(): void;
}
type Listener = (
  args: Record<string, unknown>,
  state?: Record<string, unknown>
) => Promise<unknown>;

/** The lists of the cards that the app fills. */
const lists = new Set<string>();
function cards(alias: Record<string, string>) {
  const { prototype } = appClass<AppParts>({
    './lib/homey/ems-flows': emsFlows,
  });
  const listeners = new Map<string, Listener>();
  lists.clear();
  const card = (id: string) => ({
    registerRunListener: (fn: Listener) => void listeners.set(id, fn),
    registerArgumentAutocompleteListener: (arg: string) =>
      void lists.add(`${id}.${arg}`),
  });
  const self = Object.assign(Object.create(prototype) as AppParts, {
    log: vi.fn(),
    error: vi.fn(),
    recorderService: {
      aliasOf: (id: unknown) => alias[String(id)] ?? id,
    },
    shadowService: {
      status: () => ({
        appliances: [
          { id: 'new', role: 'shift', advice: { goodNow: true } },
          { id: 'other', role: 'shift', advice: { goodNow: false } },
        ],
      }),
    },
    homey: {
      flow: {
        getTriggerCard: card,
        getActionCard: card,
        getConditionCard: card,
      },
    },
  });
  self.registerEmsFlowCards();
  expect(self).toHaveProperty('error.mock.calls.length', 0);
  return (id: string): Listener => listeners.get(id)!;
}
const old = { device: { id: 'old', name: 'Vaatwasser' } };

describe('flow cards made with the old plug', () => {
  it.each(['appliance_good', 'appliance_done'])(
    '%s goes on for the new one',
    async id => {
      const run = cards({ old: 'new' })(id);
      await expect(run(old, { id: 'new' })).resolves.toBe(true);
      await expect(run(old, { id: 'other' })).resolves.toBe(false);
      await expect(run({ device: { id: 'new' } }, { id: 'new' })).resolves.toBe(
        true
      );
      // Without a replacement, as before.
      const bare = cards({})(id);
      await expect(bare(old, { id: 'new' })).resolves.toBe(false);
      await expect(bare(old, { id: 'old' })).resolves.toBe(true);
    }
  );

  it('"now is a good moment for" asks the new one', async () => {
    const run = cards({ old: 'new' })('appliance_good_now');
    await expect(run(old)).resolves.toBe(true);
    await expect(run({ device: { id: 'other' } })).resolves.toBe(false);
    await expect(cards({})('appliance_good_now')(old)).resolves.toBe(false);
    await expect(run({})).resolves.toBe(false);
  });
});

describe('the routes', () => {
  async function handler(name: string) {
    const file = 'api';
    const api = (await import(`../${file}.ts`)) as unknown as {
      default?: Record<string, unknown>;
    } & Record<string, unknown>;
    return (api.default ?? api)[name] as (a: {
      homey: unknown;
      body?: unknown;
    }) => Promise<unknown>;
  }
  const app = () => {
    const recorderService = Object.create(
      RecorderService.prototype
    ) as RecorderService;
    const calls: unknown[][] = [];
    Object.assign(recorderService, {
      replaceableMeters: async () => [{ id: 'p1' }],
      lastReplace: () => null,
      checkReplacement: async (...a: unknown[]) => {
        calls.push(['check', ...a]);
        return { ok: true };
      },
      replaceDevice: async (...a: unknown[]) => {
        calls.push(['do', ...a]);
        return { ok: true, state: 'done' };
      },
    });
    return { homey: { app: { recorderService } }, calls };
  };

  it('ask, and do only what was confirmed', async () => {
    const { homey, calls } = app();
    const check = await handler('postReplaceCheck');
    await expect(check({ homey })).resolves.toEqual({
      ok: true,
      meters: [{ id: 'p1' }],
      last: null,
    });
    await check({ homey, body: { from: 'a' } });
    await check({ homey, body: { from: 'a', to: 'b' } });
    const run = await handler('postReplace');
    await run({ homey, body: { from: 'a', to: 'b', code: 'c' } });
    await run({ homey, body: 'x' });
    expect(calls).toEqual([
      ['check', 'a', null],
      ['check', 'a', 'b'],
      ['do', 'a', 'b', 'c'],
      ['do', undefined, undefined, undefined],
    ]);
  });

  it('are in the manifest, not open to everyone', () => {
    const manifest = JSON.parse(
      readFileSync(path.join(__dirname, '../.homeycompose/app.json'), 'utf8')
    ) as { api: Record<string, unknown> };
    expect(manifest.api.postReplaceCheck).toEqual({
      method: 'POST',
      path: '/devices/replace/check',
    });
    expect(manifest.api.postReplace).toEqual({
      method: 'POST',
      path: '/devices/replace',
    });
  });

  it('app.ts plans again when a task bij Instellen, Meters en zon changes', () => {
    const source = readFileSync(path.join(__dirname, '../app.ts'), 'utf8');
    expect(source).toContain(
      'if (key === ROLES_KEY) this.shadowService?.kick();'
    );
    expect(source).toContain('replaceHost: () => this.shadowService,');
    // What the user corrects by hand stays so after a restart.
    expect(source).toContain('this.recorderService?.settingChanged(key);');
  });
});

// Review of 02-01-2027: without it the list in a card stays empty.
describe('every list in a flow card of the app', () => {
  it('is filled by the app', () => {
    cards({});
    const { flow } = JSON.parse(readFileSync('app.json', 'utf8')) as {
      flow: Record<
        string,
        Array<{ id: string; args?: Array<{ type: string; name: string }> }>
      >;
    };
    const wanted = Object.values(flow)
      .flat()
      .flatMap(c =>
        (c.args ?? [])
          .filter(a => a.type === 'autocomplete')
          .map(a => `${c.id}.${a.name}`)
      );
    expect(wanted).toHaveLength(4);
    expect([...lists].sort()).toEqual(wanted.sort());
  });
});
