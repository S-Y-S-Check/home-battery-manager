/**
 * 0.7.2: the money of the power prices. The app counts in euro, the thresholds
 * the plan decides by as well, so with another money its plan is not right and
 * Live cannot be switched on (`live-needs.ts`).
 *
 * Homey says it in two places, and both were seen to say EUR on a Dutch Homey
 * (06-12-2026): `priceUnit` of the prices of a day, and the money of the Homey
 * itself (GET /api/manager/energy/currency, a text). Another money in either of
 * them counts. Anything else it answers says nothing, and no answer neither:
 * then all is as it was.
 *
 * The second is asked once a day and never waited for: a plan run must not get
 * later by it. A money other than the euro is kept over a restart.
 *
 * No Homey: how to ask and where to keep it come in.
 */

export const MONEY_META = 'priceMoney';
const ASK_EVERY_MS = 24 * 3_600_000;

interface Store {
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
}

/** "EUR", "eur" or "€". */
export const isEuro = (money: string): boolean =>
  /^(?:eur|euro|€)$/i.test(money.trim());

/** "EUR" or "NOK"; null for anything that names no money. */
function moneyOf(said: unknown): string | null {
  const text = typeof said === 'string' ? said.trim() : '';
  return /^(?:[A-Za-z]{3,4}|\p{Sc}|[A-Za-z]{0,2}\p{Sc}|kr\.?)$/u.test(text)
    ? text
    : null;
}

export class PriceMoney {
  private days: string | null = null;
  private homey: string | null = null;
  private askedMs: number | null = null;

  constructor(private readonly store: () => Store | null) {}

  /** The prices of these days came in. */
  saw(days: ReadonlyArray<{ priceUnit: string | null }>): void {
    const said = days.map(d => moneyOf(d.priceUnit)).filter(m => m !== null);
    if (said.length === 0) return;
    this.days = said.find(m => !isEuro(m)) ?? said[0]!;
    this.keep();
  }

  /** Asks Homey, once a day. Never throws; nobody has to wait for it. */
  async ask(
    get: (() => Promise<unknown>) | undefined,
    nowMs: number
  ): Promise<void> {
    const last = this.askedMs;
    if (!get || (last !== null && Math.abs(nowMs - last) < ASK_EVERY_MS))
      return;
    this.askedMs = nowMs;
    try {
      const money = moneyOf(await get());
      if (money === null) return;
      this.homey = money;
      this.keep();
    } catch {
      // Homey does not say: as if it was never asked.
    }
  }

  /** The money when it is not the euro, else null (also when not known). */
  foreign(): string | null {
    const now = this.seen();
    if (now !== undefined) return now;
    try {
      return moneyOf(this.store()?.getMeta(MONEY_META) ?? null);
    } catch {
      return null;
    }
  }

  /** By what Homey said since the start; undefined when it said nothing. */
  private seen(): string | null | undefined {
    const said = [this.days, this.homey].filter(m => m !== null);
    if (said.length === 0) return undefined;
    return said.find(m => !isEuro(m)) ?? null;
  }

  private keep(): void {
    try {
      const store = this.store();
      if (store === null) return;
      const now = this.seen() ?? '';
      if ((store.getMeta(MONEY_META) ?? '') !== now) {
        store.setMeta(MONEY_META, now);
      }
    } catch {
      // Not kept: it is asked again after a restart.
    }
  }
}
