import { describe, expect, it, vi } from 'vitest';
import { isEuro, MONEY_META, PriceMoney } from './price-money';

function meta(start: Record<string, string> = {}) {
  const kept: Record<string, string> = { ...start };
  return {
    kept,
    getMeta: (k: string) => kept[k] ?? null,
    setMeta: vi.fn((k: string, v: string) => void (kept[k] = v)),
  };
}
const day = (priceUnit: string | null) => ({ priceUnit });

describe('the money of the prices', () => {
  it('euro in every spelling Homey may use', () => {
    for (const x of ['EUR', 'eur', ' € ', 'Euro']) expect(isEuro(x)).toBe(true);
    for (const x of ['NOK', 'kr', '£', '']) expect(isEuro(x)).toBe(false);
  });

  it('euro: nothing is said, and nothing is written', async () => {
    const store = meta();
    const m = new PriceMoney(() => store);
    expect(m.foreign()).toBeNull();
    m.saw([day('EUR'), day('EUR')]);
    await m.ask(async () => 'EUR', 0);
    expect(m.foreign()).toBeNull();
    expect(store.setMeta).not.toHaveBeenCalled();
  });

  it('another money, by the prices or by Homey itself', async () => {
    const a = new PriceMoney(() => null);
    a.saw([day('NOK')]);
    expect(a.foreign()).toBe('NOK');
    const b = new PriceMoney(() => null);
    b.saw([day('EUR')]);
    await b.ask(async () => 'SEK', 0);
    expect(b.foreign()).toBe('SEK');
  });

  it.each([
    [{ currency: 'NOK' }],
    [null],
    [42],
    ['not found'],
    ['Internal server error'],
    [''],
  ])('an answer that names no money says nothing: %j', async answer => {
    const m = new PriceMoney(() => null);
    m.saw([day(null)]);
    await m.ask(async () => answer, 0);
    expect(m.foreign()).toBeNull();
  });

  it('is asked once a day, and an error is no answer', async () => {
    const get = vi.fn(async () => {
      throw new Error('404');
    });
    const m = new PriceMoney(() => null);
    for (let min = 0; min < 1440; min += 5) await m.ask(get, min * 60_000);
    expect(get).toHaveBeenCalledTimes(1);
    await m.ask(get, 1441 * 60_000);
    expect(get).toHaveBeenCalledTimes(2);
    expect(m.foreign()).toBeNull();
    await m.ask(undefined, 9e9);
  });

  it('holds over a restart, until Homey says otherwise', () => {
    const store = meta();
    new PriceMoney(() => store).saw([day('DKK')]);
    expect(store.kept[MONEY_META]).toBe('DKK');
    const after = new PriceMoney(() => store);
    expect(after.foreign()).toBe('DKK');
    after.saw([day('EUR')]);
    expect(after.foreign()).toBeNull();
    expect(new PriceMoney(() => store).foreign()).toBeNull();
  });
});
