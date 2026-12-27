import { isDeviceHidden, isDeviceGone } from './homey-web-api';

/**
 * 0.7.2: a device that is not in the list Homey gives this app: is it gone, or
 * does the user not share it? Since Homey 13.7.1 he chooses which devices an app
 * may see. One he leaves out is missing from the list just as one that was
 * removed, and to the app they looked the same: "no longer in Homey", with a
 * button that moved its history to another device for good. Asked about that one
 * device, Homey does tell them apart (Athom, Permissions): 403 "Device Not
 * Allowed" against 404.
 *
 * What the user shares does not change while the app runs: Homey restarts the
 * app for it. So an answer stays; after a while it is asked again, for a device
 * that was removed after all. No answer: asked again the next time.
 *
 * Never throws, and says nothing when Homey does not: whoever needs to be sure
 * (merging for good) then waits.
 */
export type Sight = 'hidden' | 'gone';

/** After this long it is asked again. */
export const SIGHT_AGAIN_MS = 30 * 60_000;
/** Questions at the same time: a user can leave out a houseful. */
const AT_ONCE = 4;

export interface DeviceSightDeps {
  /** GET one device; throws as `HomeyWebApi.getDevice`. */
  ask: (id: string) => Promise<unknown>;
  now: () => number;
}

export class DeviceSight {
  private readonly seen = new Map<string, { sight: Sight; atMs: number }>();
  private readonly asking = new Map<string, Promise<Sight | null>>();

  constructor(private readonly deps: DeviceSightDeps) {}

  /** What Homey said of it last; null: not asked, no answer, or it is there. */
  known(id: string): Sight | null {
    return this.seen.get(id)?.sight ?? null;
  }

  private fresh(id: string): Sight | null {
    const s = this.seen.get(id);
    if (s === undefined) return null;
    const age = this.deps.now() - s.atMs;
    return age >= 0 && age < SIGHT_AGAIN_MS ? s.sight : null;
  }

  /**
   * Asks Homey about each of them that it did not say lately. In the answer only
   * those Homey said it of. `again`: about all, for who must be sure.
   */
  async look(
    ids: Iterable<string>,
    o: { again?: boolean } = {}
  ): Promise<Map<string, Sight>> {
    const out = new Map<string, Sight>();
    const todo = [...new Set(ids)];
    const work = async (): Promise<void> => {
      for (let id = todo.shift(); id !== undefined; id = todo.shift()) {
        const sight =
          (o.again === true ? null : this.fresh(id)) ?? (await this.one(id));
        if (sight !== null) out.set(id, sight);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    return out;
  }

  /** One question per device at a time, whoever asks. */
  private one(id: string): Promise<Sight | null> {
    const busy = this.asking.get(id);
    if (busy !== undefined) return busy;
    const asked = this.ask(id).finally(() => this.asking.delete(id));
    this.asking.set(id, asked);
    return asked;
  }

  private async ask(id: string): Promise<Sight | null> {
    let sight: Sight | null;
    try {
      // An answer without a device is no device either.
      sight = (await this.deps.ask(id)) == null ? 'gone' : null;
    } catch (error) {
      sight = isDeviceHidden(error)
        ? 'hidden'
        : isDeviceGone(error)
          ? 'gone'
          : null;
      if (sight === null) return null; // Homey did not say: what was known stays
    }
    if (sight === null) this.seen.delete(id);
    else this.seen.set(id, { sight, atMs: this.deps.now() });
    return sight;
  }
}
