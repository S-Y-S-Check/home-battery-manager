import { describe, expect, it } from 'vitest';
import * as mem from '../lib/diag/mem-probe';
import { PLAN_SETTINGS_KEY } from '../lib/ems/plan-settings';
import * as textLang from '../lib/ems/text-lang';
import { appClass } from './app-class';

/**
 * 0.6.7: the app hands the language of Homey to what makes texts for the
 * settings page: the solar service (its notes and "Gelezen via"), the names
 * of the memory tasks (tab Systeem) and the notes of the plan settings.
 */

interface AppParts {
  startShadow(): void;
  startDatabase(version: string | undefined): Promise<unknown>;
}
type Deps = Record<string, unknown>;

/** What app.ts gives to a service it makes. */
function depsOf(
  language: string,
  start: (app: AppParts) => unknown
): { solar?: Deps; recorder?: Deps } {
  const seen: { solar?: Deps; recorder?: Deps } = {};
  const App = appClass<AppParts>({
    './lib/ems/text-lang': textLang,
    './lib/diag/mem-probe': {
      ...mem,
      memProbe: { steps: () => [STEP] },
    },
    './lib/solar/service': {
      SolarService: class {
        constructor(deps: Deps) {
          seen.solar = deps;
        }
        start(): void {}
      },
    },
    './lib/recorder/service': {
      RecorderService: class {
        constructor(deps: Deps) {
          seen.recorder = deps;
        }
        async start(): Promise<object> {
          return {};
        }
      },
    },
  });
  const app = Object.assign(new App(), {
    homey: { i18n: { getLanguage: () => language }, settings: new Map() },
    log: () => undefined,
    error: () => undefined,
  });
  void start(app);
  return seen;
}

const STEP: mem.MemStep = {
  at: 0,
  task: 'planrun · prijzen',
  fromMb: 100,
  toMb: 110,
  heapUsedMb: null,
  heapTotalMb: null,
  ms: 5,
  with: ['planrun'],
};

describe('the language of Homey reaches the texts of the page', () => {
  it('the solar service reads it each time', () => {
    for (const language of ['nl', 'en']) {
      const { solar } = depsOf(language, app => app.startShadow());
      expect((solar!.language as () => string)()).toBe(language);
    }
  });

  it('the memory tasks have their names in it', () => {
    const task = (language: string): string => {
      const { recorder } = depsOf(language, app => app.startDatabase('0'));
      return (recorder!.memSteps as () => mem.MemStep[])()[0]!.task;
    };
    expect(task('nl')).toBe('planrun · prijzen');
    expect(task('en')).toBe('plan run · prices');
    expect(task('de')).toBe('plan run · prices');
  });

  it('GET /plan/settings: a number that is not valid', async () => {
    type Handler = (args: { homey: unknown }) => Promise<{ notes: string[] }>;
    // As test/api-symbols.test.ts loads api.ts.
    const file = 'api';
    const api = (await import(`../${file}.ts`)) as unknown as {
      default?: Record<string, Handler>;
    } & Record<string, Handler>;
    const notes = async (language?: string): Promise<string[]> => {
      const homey = {
        app: { shadowService: null },
        settings: {
          get: (k: string) =>
            k === PLAN_SETTINGS_KEY ? { chargeW: 'x' } : undefined,
        },
        drivers: { getDriver: () => ({ getDevices: () => [] }) },
        ...(language ? { i18n: { getLanguage: () => language } } : {}),
      };
      return (await (api.default ?? api).getPlanSettings!({ homey })).notes;
    };
    expect(await notes('nl')).toEqual([
      'instelling chargeW ongeldig: standaard gebruikt',
    ]);
    expect(await notes('en')).toEqual([
      'setting chargeW not valid: default used',
    ]);
  });
});
