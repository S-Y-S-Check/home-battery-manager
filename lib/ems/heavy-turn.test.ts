import { describe, expect, it } from 'vitest';
import { HeavyTurn } from './heavy-turn';

describe('one heavy calculation per plan run (0.4.29)', () => {
  it('none before and in the first run, then one per run', () => {
    const t = new HeavyTurn();
    expect(t.free()).toBe(false);
    t.begin();
    expect(t.free()).toBe(false);
    t.begin();
    expect(t.free()).toBe(true);
    expect(t.free()).toBe(true); // asking is not taking
    t.take();
    expect(t.free()).toBe(false);
    t.begin();
    expect(t.free()).toBe(true);
  });
});
