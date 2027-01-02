import { afterEach, describe, expect, it } from 'vitest';
import * as messageEvents from '../lib/ems/message-event';
import * as textLang from '../lib/ems/text-lang';
import * as pageChange from '../lib/view/page-change';
import { appClass } from './app-class';

/**
 * 0.6.10: the tone of the messages (app setting `emsTone`) in app.ts: read at
 * the start, taken over at once when it changes (the plan is explained again,
 * without a new run), and what is kept of a message with a mark.
 */

interface AppParts {
  onInit(): Promise<void>;
  message(kind: string, text: string, mark?: string): Promise<void>;
}

function start(stored?: unknown) {
  const App = appClass<AppParts>({
    './lib/ems/text-lang': textLang,
    './lib/ems/message-event': messageEvents,
    './lib/view/page-change': pageChange,
    './lib/ems/messages': {
      readNotify: () => ({ kinds: { week: { timeline: true, flow: false } } }),
    },
  });
  const settings = new Map<string, unknown>([['emsTone', stored]]);
  let heard: ((key: string) => void) | null = null;
  const x = {
    kicks: 0,
    told: 0,
    events: [] as unknown[],
    shown: [] as string[],
  };
  const app = Object.assign(new App(), {
    homey: {
      i18n: { getLanguage: () => 'nl' },
      settings: {
        get: (k: string) => settings.get(k),
        set: () => undefined,
        on: (_: string, f: (key: string) => void) => (heard = f),
      },
    },
    log: () => undefined,
    error: () => undefined,
    diag: { handleSettingSet: () => undefined },
    shadowService: { kick: () => x.kicks++, toneChanged: () => x.told++ },
    recorderService: {
      settingChanged: () => undefined,
      storageHandle: () => ({ writeEvent: (e: unknown) => x.events.push(e) }),
    },
    notify: async (text: string) => void x.shown.push(text),
  });
  // Only the start of it matters here; the rest has no real libraries.
  void app.onInit().catch(() => undefined);
  return {
    app,
    x,
    set: (key: string, value: unknown) => {
      settings.set(key, value);
      heard!(key);
    },
  };
}

afterEach(() => void textLang.setTone('plain'));

describe('the tone of the messages in the app', () => {
  it('is the stored one from the start', () => {
    start('fun');
    expect(textLang.textTone()).toBe('fun');
    start('short');
    expect(textLang.textTone()).toBe('short');
    start('other');
    expect(textLang.textTone()).toBe('plain');
    start();
    expect(textLang.textTone()).toBe('plain');
  });

  it('a change counts at once, without a new plan run', () => {
    const a = start();
    a.set('emsTone', 'fun');
    expect(textLang.textTone()).toBe('fun');
    expect(a.x.told).toBe(1);
    // The same again (another phone): nothing to do.
    a.set('emsTone', 'fun');
    expect(a.x.told).toBe(1);
    a.set('emsTone', 'plain');
    expect(textLang.textTone()).toBe('plain');
    expect(a.x.told).toBe(2);
    expect(a.x.kicks).toBe(0);
  });

  it('a message is kept with its mark and shown without it', async () => {
    const a = start();
    await a.app.message('week', 'Het jaar van je accu 🔋', 'year:2026');
    expect(a.x.events).toEqual([
      {
        ts: expect.any(Number) as number,
        kind: 'notify',
        text: 'week (tijdlijn): Het jaar van je accu 🔋',
        data: '{"mark":"year:2026"}',
      },
    ]);
    expect(a.x.shown).toEqual(['Het jaar van je accu 🔋']);
  });
});
