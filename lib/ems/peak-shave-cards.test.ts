import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appClass } from '../../test/app-class';
import * as emsFlows from '../homey/ems-flows';
import {
  SHAVE_HELP_KEY,
  SHAVE_KEY,
  SHAVE_W_KEY,
  shaveLimit,
} from './peak-shave';

/** Peak shaving: the five flow cards, and the settings that start a plan. */
const root = path.join(__dirname, '../..');
const read = (file: string): string =>
  readFileSync(path.join(root, file), 'utf8');
interface Card {
  title: { nl: string; en: string };
  hint: { nl: string; en: string };
  args?: Array<{ name: string; min: number; max: number; step: number }>;
  tokens?: Array<{ name: string }>;
}
const card = (file: string): Card =>
  JSON.parse(read(`.homeycompose/flow/${file}.json`)) as Card;

function app() {
  const run = new Map<string, (args?: unknown) => Promise<unknown>>();
  const settings = new Map<string, unknown>();
  const fired: unknown[] = [];
  const errors: unknown[] = [];
  const get = (id: string) => ({
    registerRunListener(fn: (args?: unknown) => Promise<unknown>) {
      run.set(id, fn);
      return this;
    },
    registerArgumentAutocompleteListener: () => undefined,
    trigger: async (tokens: unknown) => void fired.push([id, tokens]),
  });
  const App = appClass<object>({
    './lib/homey/ems-flows': emsFlows,
    './lib/ems/peak-shave': {
      SHAVE_HELP_KEY,
      SHAVE_KEY,
      SHAVE_W_KEY,
      shaveLimit,
    },
  });
  const self = Object.assign(Object.create(App.prototype), {
    log: () => undefined,
    error: (...a: unknown[]) => void errors.push(a),
    homey: {
      settings: {
        get: (k: string) => settings.get(k),
        set: (k: string, v: unknown) => void settings.set(k, v),
      },
      flow: { getTriggerCard: get, getActionCard: get, getConditionCard: get },
    },
  }) as {
    registerEmsFlowCards(): void;
    fireHouseOver(watts: number, limit: number): void;
  };
  return { self, run, settings, fired, errors };
}

describe('peak shaving: the flow cards', () => {
  it.each([
    'actions/shave_on',
    'actions/shave_off',
    'actions/shave_limit',
    'conditions/shave_is_on',
    'triggers/shave_house_over',
  ])('%s: in both languages, known to the app and the manifest', file => {
    const c = card(file);
    for (const text of [c.title, c.hint]) {
      expect(text.nl).toBeTruthy();
      expect(text.en).toBeTruthy();
      expect(text.nl).not.toBe(text.en);
    }
    const id = file.split('/')[1]!;
    expect(read('app.ts')).toContain(`'${id}'`);
    expect(read('app.json')).toContain(`"id": "${id}"`);
    for (const f of ['README.md', 'README.nl.md']) {
      expect(read(f)).toContain(`\`${id}\``);
    }
  });

  it('on, off and the limit: each changes its own setting only', async () => {
    const a = app();
    a.self.registerEmsFlowCards();
    expect(a.errors).toEqual([]);
    expect(await a.run.get('shave_is_on')!()).toBe(false);
    await a.run.get('shave_on')!();
    expect([...a.settings]).toEqual([['emsShave', true]]);
    expect(await a.run.get('shave_is_on')!()).toBe(true);
    await a.run.get('shave_limit')!({ watts: 2580 });
    expect([...a.settings]).toEqual([
      ['emsShave', true],
      ['emsShaveW', 2500],
    ]);
    await a.run.get('shave_off')!();
    expect(a.settings.get('emsShave')).toBe(false);
    expect(a.settings.get('emsShaveW')).toBe(2500);
    await expect(a.run.get('shave_limit')!({ watts: 'x' })).rejects.toThrow();
  });

  it('the card offers the range the app takes', () => {
    expect(card('actions/shave_limit').args![0]).toMatchObject({
      name: 'watts',
      min: shaveLimit(0),
      max: shaveLimit(1e6),
      step: 100,
    });
  });

  it('the house over the limit: with both powers', () => {
    const a = app();
    a.self.fireHouseOver(3400, 3000);
    expect(a.fired).toEqual([
      ['shave_house_over', { watts: 3400, limit: 3000 }],
    ]);
    expect(card('triggers/shave_house_over').tokens!.map(t => t.name)).toEqual([
      'watts',
      'limit',
    ]);
  });

  it('each of the three settings starts a plan run', () => {
    for (const k of ['SHAVE_KEY', 'SHAVE_W_KEY', 'SHAVE_HELP_KEY']) {
      expect(read('app.ts')).toContain(`key === ${k} ||`);
    }
  });
});
