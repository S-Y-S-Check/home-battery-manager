import { describe, expect, it } from 'vitest';
import {
  AGAIN_MS,
  ControlOff,
  controlOn,
  MAX_FAILED,
  MAX_ORDERS,
} from './control-off';

const T = Date.parse('2026-12-23T16:07:00Z');
const MIN = 60_000;
const looks = (c: ControlOff, conn: number, ...on: (boolean | null)[]): void =>
  on.forEach(v => c.look(conn, v));

describe('controlOn', () => {
  it('reads 0 and 1, and nothing else', () => {
    const of = (v: unknown): boolean | null =>
      controlOn({ SSumInfoList: { ControlEnableStatus: v } });
    expect([1, '1', 0, '0'].map(of)).toEqual([true, true, false, false]);
    for (const v of [undefined, null, '', 2, 'on', false]) {
      expect(of(v)).toBeNull();
    }
    for (const raw of [null, undefined, 5, {}, { SSumInfoList: 'x' }]) {
      expect(controlOn(raw)).toBeNull();
    }
  });
});

describe('ControlOff', () => {
  it('due after three polls that say 0 on a new connection, not before', () => {
    const c = new ControlOff();
    looks(c, 1, true, true);
    looks(c, 2, false, false);
    expect([c.off, c.due(T)]).toEqual([true, false]);
    c.look(2, false);
    expect(c.due(T)).toBe(true);
    c.look(2, true);
    expect([c.off, c.due(T)]).toEqual([false, false]);
  });

  it('one other answer among the first three, or an unknown one: nothing', () => {
    for (const odd of [true, null]) {
      const c = new ControlOff();
      looks(c, 1, false, odd, false, false, false, false);
      expect(c.due(T)).toBe(false);
    }
  });

  it('0 on a connection that said 1 is a choice, also after a new connection', () => {
    const c = new ControlOff();
    looks(c, 1, true, false, false, false, false);
    expect([c.off, c.due(T)]).toEqual([true, false]);
    looks(c, 2, false, false, false, false);
    expect(c.due(T)).toBe(false);
    // Until it says 1 again: then a power cut counts as always.
    c.look(2, true);
    looks(c, 3, false, false, false);
    expect(c.due(T)).toBe(true);
  });

  it('any confirmed order will do; when it did not help, once more later', () => {
    const c = new ControlOff();
    looks(c, 1, false, false);
    c.ordered(true, false, T);
    c.look(1, false);
    expect(c.due(T + AGAIN_MS[0]! - 1)).toBe(false);
    expect(c.due(T + AGAIN_MS[0]!)).toBe(true);
  });

  it('an order of the plan in between does not put the next one off', () => {
    const c = new ControlOff();
    looks(c, 1, false, false, false);
    const at: number[] = [];
    for (let m = 0; m < 60; m++) {
      const now = T + m * MIN;
      c.look(1, false);
      if (c.due(now)) {
        at.push(m);
        c.ordered(true, true, now);
      } else if (m % 5 === 2) {
        c.ordered(true, false, now);
      }
    }
    expect(at).toEqual([0, 5, 10]);
  });

  it('a battery that says 0 for ever is told a few times, whatever its connection does', () => {
    const c = new ControlOff();
    let sent = 0;
    for (let m = 0; m < 3 * 24 * 60; m++) {
      const now = T + m * MIN;
      c.look(1 + Math.floor(m / 7), false);
      if (c.due(now)) {
        sent++;
        c.ordered(true, true, now);
      }
    }
    expect(sent).toBe(MAX_ORDERS);
    expect(MAX_ORDERS).toBe(3);
  });

  it('an order without an answer: again after 1, 2 ... 5 minutes, and not for ever', () => {
    const c = new ControlOff();
    looks(c, 1, false, false, false);
    const at: number[] = [];
    for (let m = 0; m < 24 * 60; m++) {
      if (c.due(T + m * MIN)) {
        at.push(m);
        c.ordered(false, true, T + m * MIN);
      }
    }
    expect(at.slice(0, 7)).toEqual([0, 1, 3, 6, 10, 15, 20]);
    expect(at).toHaveLength(MAX_FAILED);
    c.look(1, true);
    looks(c, 2, false, false, false);
    expect(c.due(T)).toBe(true);
  });
});
