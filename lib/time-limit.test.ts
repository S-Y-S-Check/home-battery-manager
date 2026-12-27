import { describe, expect, it } from 'vitest';
import { withTimeLimit } from './time-limit';

describe('withTimeLimit', () => {
  it('gives the answer or the error of the call', async () => {
    await expect(withTimeLimit(async () => 5, 50, 'x')).resolves.toBe(5);
    await expect(
      withTimeLimit(() => Promise.reject(new Error('no')), 50, 'x')
    ).rejects.toThrow('no');
    await expect(
      withTimeLimit(
        () => {
          throw new Error('at once');
        },
        50,
        'x'
      )
    ).rejects.toThrow('at once');
  });

  it('ends a call that never answers', async () => {
    await expect(
      withTimeLimit(() => new Promise(() => undefined), 20, 'token')
    ).rejects.toThrow('token: no answer within 0.02 s');
  });
});
