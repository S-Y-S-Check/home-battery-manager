import { batteryShape, type BatteryShape } from '../view/battery-shape';
import {
  BATTERY_MODEL_KEY,
  BATTERY_MODELS,
  OTHER_MODEL,
  readBatteryModel,
} from '../ems/battery-models';
import {
  listedSupport,
  liveAskText,
  liveStartingText,
  modelOf,
  mustAccept,
  readSupportKept,
  riskFor,
  SUPPORT_KEY,
  supportOf,
  supportView,
  type ModelSource,
  type Support,
  type SupportKept,
  type SupportView,
} from '../ems/battery-support';
import { needsRefusalText, type LiveNeed } from '../ems/live-needs';
import {
  capacityStored,
  readPlanSettings,
  SETTING_DEFS,
} from '../ems/plan-settings';
import { savedPlanSettings } from '../ems/reserve';
import type { EmsMode } from '../ems/steer';
import type { TextLang } from '../ems/text-lang';
import type { BrandId } from '../types';
import { batteryNameWithoutId } from './device-name';
import { settingsFrom, type RawSettings } from './device-settings';

/**
 * 0.6.7: reads the facts of `lib/ems/battery-support.ts` from the paired
 * batteries and keeps the answer of the user: the model and the tick live
 * in the store of the battery device itself (key `support`), so they go
 * when the battery goes and a new battery asks for itself.
 *
 * Nothing here is sent to a battery, and nothing here stops Live: it only
 * tells `LiveGate` whether Live may be started.
 */

/** What the desk needs of a battery device of Homey. */
export interface SupportDevice {
  getName(): string;
  getData(): { id?: unknown };
  getSettings(): unknown;
  getStoreValue(key: string): unknown;
  setStoreValue(key: string, value: unknown): Promise<unknown>;
}

export interface SupportDeskDeps {
  settings: () => { get(key: string): unknown };
  devices: () => SupportDevice[];
  /**
   * The battery the plan reads (its pairing id; null = not known, or there
   * is only one) and how many units it was set to have.
   */
  inUse: () => { id: string | null; stack: number };
  language: () => TextLang;
  appVersion: () => string | null;
  now: () => number;
  error: (...args: unknown[]) => void;
  /**
   * 0.7.2: what else is open before Live (`lib/ems/live-needs.ts`); null: the
   * part of the app that knows is not there yet. Absent: nothing is asked.
   */
  needs?: () => readonly LiveNeed[] | null;
}

/** One line for tab System. */
export interface SupportListed extends SupportView {
  device: string;
  /** Where the model comes from; `capacity` = worked out, not chosen. */
  from: ModelSource;
}

export type AcceptAnswer =
  | { ok: true; support: SupportView }
  | { ok: false; error: 'invalid' | 'no_battery' | 'changed' | 'not_kept' };

/** Saved from tab Prices and costs: says nothing about the battery. */
const TARIFF_IDS: ReadonlySet<string> = new Set(
  SETTING_DEFS.filter(d => d.group === 'tariff').map(d => d.id)
);

const idOf = (d: SupportDevice): string => String(d.getData().id ?? '');

export class SupportDesk {
  /**
   * What was written and may not be in the store of Homey yet: two answers
   * right after each other (the model, then the tick) build on each other.
   */
  private readonly written = new Map<string, SupportKept>();

  constructor(private readonly deps: SupportDeskDeps) {}

  private devices(): SupportDevice[] {
    try {
      return this.deps.devices();
    } catch {
      return []; // the driver is not there yet
    }
  }

  /** The battery the plan reads, or null (none, or it cannot be told). */
  private current(): SupportDevice | null {
    const all = this.devices();
    if (all.length <= 1) return all[0] ?? null;
    const { id } = this.deps.inUse();
    return id === null ? null : (all.find(d => idOf(d) === id) ?? null);
  }

  private isCurrent(d: SupportDevice): boolean {
    const cur = this.current();
    return cur !== null && idOf(cur) === idOf(d);
  }

  private kept(d: SupportDevice): SupportKept {
    return (
      this.written.get(idOf(d)) ?? readSupportKept(d.getStoreValue(SUPPORT_KEY))
    );
  }

  private async keep(d: SupportDevice, next: SupportKept): Promise<void> {
    const id = idOf(d);
    this.written.set(id, next);
    try {
      await d.setStoreValue(SUPPORT_KEY, next);
    } finally {
      // From here the store itself says it, or the write failed.
      if (this.written.get(id) === next) this.written.delete(id);
    }
  }

  /**
   * The capacity of tab Settings, once that tab was saved: before 0.5.6 a
   * save left the default (7.2 kWh) out, and it counts since then as well.
   * Null when nothing was saved, or only the tariff (its own tab), or only
   * the reserve (0.6.9: its own card).
   */
  capKwh(): number | null {
    const raw = savedPlanSettings(key => this.deps.settings().get(key));
    const stored = capacityStored(raw);
    if (stored === null) return null;
    const keys = Object.keys(raw as object);
    if (!stored && keys.length > 0 && keys.every(k => TARIFF_IDS.has(k))) {
      return null;
    }
    return Number(readPlanSettings(raw).values.capKwh);
  }

  private modelFor(d: SupportDevice): {
    model: string | null;
    from: ModelSource;
  } {
    const raw = d.getSettings() as RawSettings;
    // The choice of tab Settings and its capacity are about one battery.
    const mine = this.isCurrent(d);
    return modelOf({
      brand: settingsFrom(raw).brand,
      own: this.kept(d).model,
      tab: mine ? this.deps.settings().get(BATTERY_MODEL_KEY) : null,
      reported: raw.model,
      capKwh: mine ? this.capKwh() : null,
    });
  }

  /** The status with this model, or with the one the app knows. */
  private supportFor(d: SupportDevice, model?: string): Support {
    const raw = d.getSettings() as RawSettings;
    const { brand } = settingsFrom(raw);
    const kept = this.kept(d);
    return supportOf({
      brand,
      brandSaid: kept.brand === brand,
      model: model ?? this.modelFor(d).model,
      firmware: typeof raw.firmware === 'string' ? raw.firmware : null,
      parallel:
        kept.parallel || (this.isCurrent(d) && this.deps.inUse().stack > 1),
    });
  }

  private viewFor(d: SupportDevice, model?: string): SupportView {
    return supportView(
      this.supportFor(d, model),
      this.kept(d).risk,
      this.deps.language()
    );
  }

  /** The battery the plan reads, for the page; null without one. */
  view(): SupportView | null {
    const d = this.current();
    return d === null ? null : this.viewFor(d);
  }

  /** 0.7.2: what to draw of that battery: the model and its modules. */
  shape(): BatteryShape {
    const d = this.current();
    return batteryShape({
      model: d === null ? null : this.modelFor(d).model,
      capKwh: this.capKwh(),
    });
  }

  /** The model kept with that battery (null: only the app setting says). */
  modelNow(): string | null {
    const d = this.current();
    return d === null ? null : this.kept(d).model;
  }

  /**
   * What each choice of "Which model do you have?" would mean for that
   * battery. Without a battery: the words only, there is nothing to accept.
   */
  models(): Record<string, SupportView> {
    const d = this.current();
    const out: Record<string, SupportView> = {};
    for (const id of [...BATTERY_MODELS.map(m => m.id), OTHER_MODEL]) {
      out[id] =
        d !== null
          ? this.viewFor(d, id)
          : {
              ...supportView(
                listedSupport('sunpura', id),
                null,
                this.deps.language()
              ),
              ask: false,
            };
    }
    return out;
  }

  /** Every paired battery, for tab System. */
  list(): SupportListed[] {
    return this.devices().map(d => ({
      device: batteryNameWithoutId(d.getName(), idOf(d)) || '…',
      from: this.modelFor(d).from,
      ...this.viewFor(d),
    }));
  }

  /** One battery by its pairing id, for the diagnostics dump. */
  dump(id: string): Record<string, unknown> | null {
    const d = this.devices().find(x => idOf(x) === id);
    if (d === undefined) return null;
    const s = this.supportFor(d);
    const { risk } = this.kept(d);
    return {
      status: s.status,
      reason: s.reason,
      model: s.model,
      model_from: this.modelFor(d).from,
      risk_accepted:
        s.status !== 'tested' && !mustAccept(s, risk) && risk !== null
          ? { at: risk.at, app_version: risk.app }
          : null,
    };
  }

  /**
   * Why Live may not be started now, in words, or null. With more than one
   * battery and no telling which one it is about: any of them counts. No
   * battery at all: nothing to ask, Live then waits for one as before.
   */
  liveRefusal(): string | null {
    // Just after the start the driver is not there yet. That is not the same
    // as no battery: Live would then be on without the question.
    try {
      this.deps.devices();
    } catch {
      return liveStartingText(this.deps.language());
    }
    const cur = this.current();
    for (const d of cur !== null ? [cur] : this.devices()) {
      const s = this.supportFor(d);
      if (mustAccept(s, this.kept(d).risk)) {
        return liveAskText(s, this.deps.language());
      }
    }
    return this.needsRefusal();
  }

  /** 0.7.2: the same for the fuse box, the grid meter and the rest. */
  private needsRefusal(): string | null {
    if (this.deps.needs === undefined) return null;
    const lang = this.deps.language();
    let needs: readonly LiveNeed[] | null;
    try {
      needs = this.deps.needs();
    } catch (error) {
      this.deps.error('Open questions of Live not known:', error);
      needs = null;
    }
    if (needs === null) return liveStartingText(lang);
    return needs.length === 0 ? null : needsRefusalText(needs, lang);
  }

  /**
   * The tick of the page: `accept`, the `subject` the page showed, and the
   * model when it was just chosen. Kept with the date and the version.
   */
  async accept(body: unknown): Promise<AcceptAnswer> {
    const b = (typeof body === 'object' && body !== null ? body : {}) as Record<
      string,
      unknown
    >;
    const model = b.model === undefined ? undefined : readBatteryModel(b.model);
    if (b.accept !== true || model === null) {
      return { ok: false, error: 'invalid' };
    }
    const d = this.current();
    if (d === null) return { ok: false, error: 'no_battery' };
    const s = this.supportFor(d, model);
    // What was read on the page is what is accepted, nothing else.
    if (b.subject !== s.subject) return { ok: false, error: 'changed' };
    const kept = this.kept(d);
    try {
      await this.keep(d, {
        ...kept,
        model: model ?? kept.model,
        risk:
          s.status === 'tested'
            ? kept.risk
            : riskFor(s, this.deps.now(), this.deps.appVersion()),
      });
    } catch (error) {
      this.deps.error('Tick for the battery not kept:', error);
      return { ok: false, error: 'not_kept' };
    }
    return { ok: true, support: this.viewFor(d) };
  }

  /** Tab Settings saved a model: it belongs to the battery in use. */
  async modelChosen(): Promise<void> {
    const model = readBatteryModel(this.deps.settings().get(BATTERY_MODEL_KEY));
    const d = this.current();
    if (model === null || d === null) return;
    const kept = this.kept(d);
    if (kept.model === model) return;
    try {
      await this.keep(d, { ...kept, model });
    } catch (error) {
      this.deps.error('Model of the battery not kept:', error);
    }
  }

  /**
   * 0.7.1: the brand was chosen in the settings of the battery in Homey (`id`:
   * its pairing id): from then on "Other" is another brand, not a brand that
   * nobody filled in. Never throws: Homey saves the settings either way.
   */
  async brandChosen(id: string, brand: BrandId): Promise<void> {
    try {
      const d = this.devices().find(x => idOf(x) === id);
      if (d === undefined) return;
      const kept = this.kept(d);
      if (kept.brand !== brand) await this.keep(d, { ...kept, brand });
    } catch (error) {
      this.deps.error('Brand of the battery not kept:', error);
    }
  }
}

/**
 * Live is only refused at the moment it is switched on. What the app finds
 * switched on when it starts stays on: an update never stops an install
 * that steers already.
 */
export class LiveGate {
  constructor(private was: EmsMode) {}

  /** The reason not to switch to this mode, or null. */
  refusal(mode: EmsMode, why: () => string | null): string | null {
    return mode === 'live' && this.was !== 'live' ? why() : null;
  }

  /**
   * The switch was set to `mode`. Null: fine, and that is the mode now.
   * Else the mode to put back, and why.
   */
  changed(
    mode: EmsMode,
    why: () => string | null
  ): { back: EmsMode; why: string } | null {
    const no = this.refusal(mode, why);
    if (no === null) {
      this.was = mode;
      return null;
    }
    return { back: this.was, why: no };
  }
}

/** How a device or the API reaches the desk of the app. */
export function supportDeskOf(app: unknown): SupportDesk | null {
  const desk = (app as { supportDesk?: unknown } | null)?.supportDesk;
  return desk instanceof SupportDesk ? desk : null;
}
