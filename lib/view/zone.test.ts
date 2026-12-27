import { expect, it } from 'vitest';
import { withZone } from './zone';

const AMS = 'Europe/Amsterdam';

it('an answer gets the time zone of the Homey, and stays what it was', () => {
  const answer = { ok: true, list: [1] };
  const out = withZone(answer, AMS) as typeof answer;
  expect(out).toEqual({ ok: true, list: [1], timeZone: AMS });
  // The kept one is not touched, and nothing in it is copied.
  expect(answer).toEqual({ ok: true, list: [1] });
  expect(out.list).toBe(answer.list);
});

it('a list, a text and nothing stay as they are; so does an answer without a zone', () => {
  for (const x of [[{ a: 1 }], 'csv', 3, null, undefined])
    expect(withZone(x, AMS)).toBe(x);
  const answer = { ok: true };
  expect(withZone(answer, null)).toBe(answer);
});
