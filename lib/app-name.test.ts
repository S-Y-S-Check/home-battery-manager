import { describe, expect, it } from 'vitest';
import { APP_NAME, appName, messageHead } from './app-name';

describe('app name', () => {
  // The only test that writes the name out, and how a message starts. Since 0.5.7
  // the name is the same fixed English name in Dutch and English (owner,
  // 19-12-2026; up to 0.5.6 Dutch had its own name). Change these lines together with lib/app-name.ts.
  it('is one fixed name in both languages (0.5.7)', () => {
    expect(APP_NAME).toEqual({
      nl: 'Home Battery Manager',
      en: 'Home Battery Manager',
    });
  });

  it('gives Dutch for nl and English for every other language', () => {
    expect(appName('nl')).toBe(APP_NAME.nl);
    expect(appName('en')).toBe(APP_NAME.en);
    expect(appName('de')).toBe(APP_NAME.en);
    expect(appName()).toBe(APP_NAME.en);
    expect(appName(null)).toBe(APP_NAME.en);
  });

  // 0.6.10 (owner, 24-12-2026): short, so the news itself is in view on a
  // phone. The same in every language.
  it('starts a message with its time and a dash, never with a name', () => {
    expect(messageHead('04:35')).toBe('04:35 – ');
    expect(messageHead('04:35', 'en')).toBe('04:35 – ');
  });

  it('leaves the time out when there is none', () => {
    expect(messageHead()).toBe('');
    expect(messageHead(null)).toBe('');
    expect(messageHead(undefined, 'en')).toBe('');
  });

  it('is short enough to start a notification', () => {
    for (const name of Object.values(APP_NAME)) {
      expect(name.trim()).toBe(name);
      expect(name.length).toBeGreaterThan(2);
      expect(name.split(/\s+/).length).toBeLessThanOrEqual(4);
    }
  });
});
