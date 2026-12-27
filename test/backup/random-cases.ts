import { describe, expect, it } from 'vitest';
import { type Kind, randomCase } from './random';

/**
 * Per kind so many cases, 13 kinds: 208 together. In three files, side by side.
 * More of them: BACKUP_CASES=100, others: BACKUP_FROM=1000.
 */
const CASES = Number(process.env.BACKUP_CASES ?? 16);
const FROM = Number(process.env.BACKUP_FROM ?? 1);

export const randomCases = (kinds: readonly Kind[]): unknown =>
  describe('a back-up that is put back, against the same house never away', () => {
    it.each(kinds)(
      '%s',
      async kind => {
        const wrong: string[] = [];
        const went = new Set<string>();
        for (let seed = FROM; seed < FROM + CASES; seed++) {
          const { problems, did } = await randomCase(seed, kind);
          if (problems.length > 0)
            wrong.push(`${seed}: ${problems.join('\n')}`);
          for (const x of did) went.add(x);
        }
        expect(wrong).toEqual([]);
        // Were they all alike they would say little.
        if (CASES >= 16) expect([...went]).toContain('open');
      },
      // Each takes some tenths of a second; a busy computer ten times as much.
      Math.max(300_000, CASES * 20_000)
    );
  });
