import { createHash } from 'node:crypto';
import type { LinkOwn, OwnDevice } from './inside';
import type { BackupOwn } from './types';

/**
 * 0.7.2 [S]: the devices of this app after they were added again: which device
 * of the back-up is which one of now (M177).
 *
 * A battery, its panels and the P1 meter may be linked one on one: there is
 * one of each, or the user gave it the name of then. A plug never: not by its
 * name, not because it is the only one left. Replayed: with the plug of the
 * washing machine taken for the one at the battery, the app counted a house of
 * 1 833 W in place of 322 and Live stopped after twelve minutes with a story
 * that was not true. A plug is linked by a code of the plug itself, or the user
 * is asked.
 *
 * Pure: no Homey, no clock, no I/O.
 */

/** Tells a thing apart without its number: 12 figures of SHA-256. */
export const codeOf = (what: string): string =>
  createHash('sha256').update(what).digest('hex').slice(0, 12);

export const linkOwn: LinkOwn = (then, now, said, atBattery) => {
  const ids = new Map<string, string>();
  const own = new Map<string, BackupOwn>();
  const left = new Set(now);
  const open = new Set(then);

  const put = (o: OwnDevice, more: Partial<BackupOwn>): void =>
    void own.set(o.id, {
      id: o.id,
      name: o.name,
      kind: o.kind,
      state: 'missing',
      ...more,
      ...(atBattery.has(o.id) ? { atBattery: true as const } : {}),
    });
  const link = (
    o: OwnDevice,
    n: OwnDevice,
    more: Partial<BackupOwn> = {}
  ): void => {
    open.delete(o);
    left.delete(n);
    if (n.id !== o.id) ids.set(o.id, n.id);
    put(o, {
      state: n.id === o.id ? 'same' : 'linked',
      ...(n.name !== o.name ? { now: n.name } : {}),
      ...more,
    });
  };
  /** Those that fit one on one: on both sides no second one that fits. */
  const pairs = (
    kinds: (o: OwnDevice) => boolean,
    fits: (o: OwnDevice, n: OwnDevice) => boolean
  ): void => {
    for (const o of [...open]) {
      if (!kinds(o)) continue;
      const like = [...left].filter(n => n.kind === o.kind && fits(o, n));
      const [n] = like;
      if (n === undefined || like.length > 1) continue;
      const back = [...open].filter(x => x.kind === n.kind && fits(x, n));
      if (back.length === 1) link(o, n);
    }
  };

  // 1. The same number: it never left.
  for (const o of [...open]) {
    const n = now.find(x => x.id === o.id);
    if (n !== undefined) link(o, n);
  }
  // 2. The thing itself says so.
  pairs(
    () => true,
    (o, n) => o.codes.some(c => n.codes.includes(c))
  );
  // 3. One on one, and then the only one with that name; never a plug.
  const free = (o: OwnDevice): boolean => o.kind !== 'plug';
  pairs(free, () => true);
  pairs(free, (o, n) => o.name === n.name);
  // 4. A plug: what the user said, and it is still there.
  for (const o of [...open]) {
    const n = [...left].find(x => x.kind === 'plug' && x.id === said.get(o.id));
    if (o.kind === 'plug' && n !== undefined) link(o, n, { said: true });
  }

  for (const o of open) {
    const choices =
      o.kind === 'plug' && said.get(o.id) !== null
        ? [...left].filter(n => n.kind === 'plug')
        : [];
    if (choices.length === 0) {
      put(o, { state: 'missing' });
      continue;
    }
    // The same name first: the likeliest, no proof.
    const far = (n: OwnDevice): number => (n.name === o.name ? 0 : 1);
    choices.sort((a, b) => far(a) - far(b) || (a.name < b.name ? -1 : 1));
    put(o, {
      state: 'ask',
      choices: choices.map(n => ({ id: n.id, name: n.name })),
    });
  }

  // Not one battery: there is nothing to go on with.
  const batteries = then.filter(o => o.kind === 'battery');
  if (batteries.every(o => own.get(o.id)?.state === 'missing')) {
    for (const o of batteries) own.get(o.id)!.must = true;
  }
  return { ids, own: then.map(o => own.get(o.id)!) };
};
