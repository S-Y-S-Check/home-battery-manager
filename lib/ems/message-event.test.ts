import { describe, expect, it } from 'vitest';
import { APP_NAME } from '../app-name';
import { cutText, EVENT_CHARS, eventMark, messageEvent } from './message-event';
import { hasYearMark, yearKey } from './year-overview';

describe('a message as it is kept (0.6.10)', () => {
  const m = { kind: 'week', where: 'tijdlijn', text: 'x' };

  it('the kind and the way in fixed words, then the text', () => {
    expect(messageEvent(m, 5_999)).toEqual({
      ts: 5,
      kind: 'notify',
      text: 'week (tijdlijn): x',
    });
  });

  it('a mark next to it, found again whatever the words are', () => {
    const e = messageEvent({ ...m, mark: yearKey(2026) }, 0);
    expect(e.text).toBe('week (tijdlijn): x');
    expect(eventMark(e.data)).toBe('year:2026');
    expect(hasYearMark(e, 2026)).toBe(true);
    expect(hasYearMark(e, 2025)).toBe(false);
    expect(hasYearMark(messageEvent(m, 0), 2026)).toBe(false);
  });

  it('a message of an older version by its words, in both languages', () => {
    for (const words of ['Jaaroverzicht 2026', 'Year overview 2026'])
      expect(
        hasYearMark(
          {
            text: `week (tijdlijn): ${APP_NAME.nl} · ${words}.`,
            data: null,
          },
          2026
        )
      ).toBe(true);
  });

  it('other or broken data is no mark', () => {
    for (const d of [undefined, null, '', '{', 'null', '3', '{"mark":3}'])
      expect(eventMark(d)).toBeNull();
  });

  it('keeps the longest plan message whole', () => {
    // The longest of 28 simulated days: 1 394 characters.
    const text = `${'x'.repeat(1393)}!`;
    expect(messageEvent({ ...m, text }, 0).text.endsWith('x!')).toBe(true);
  });

  it('is cut at the limit, never through an emoji', () => {
    const head = 'week (tijdlijn): '.length;
    const at = (n: number): string =>
      messageEvent({ ...m, text: `${'x'.repeat(n - head)}🔋y` }, 0).text;
    expect(at(EVENT_CHARS - 2)).toHaveLength(EVENT_CHARS);
    expect(at(EVENT_CHARS - 2).endsWith('🔋')).toBe(true);
    expect(at(EVENT_CHARS - 1)).toHaveLength(EVENT_CHARS - 1);
    expect(at(EVENT_CHARS - 1).endsWith('x')).toBe(true);
    expect(cutText('ab', 2)).toBe('ab');
    expect(cutText('abc', 2)).toBe('ab');
  });
});
