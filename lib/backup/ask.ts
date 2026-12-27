import type { BackupAsk } from './types';

type Line = (BackupAsk & { do: 'done' })['k'];
/** The lines of the list that can be answered. */
const LINES: Record<Line, true> = {
  limits: true,
  sets: true,
  missing: true,
  hidden: true,
  gone: true,
  unrecorded: true,
  intervene: true,
  planned: true,
  live: true,
};
const isLine = (k: unknown): k is Line =>
  typeof k === 'string' && Object.hasOwn(LINES, k);

/**
 * A question of the page (POST /backup), if it is one: what comes in from
 * outside is looked at here, and only what belongs to it goes on.
 */
export function asked(body: unknown): BackupAsk | null {
  if (typeof body !== 'object' || body === null) return null;
  const all = body as Record<string, unknown>;
  const { do: what, head, size, old, to, settings, k } = all;
  switch (what) {
    case 'make':
    case 'look':
    case 'undo':
    case 'stop':
    case 'forget':
    case 'self':
    case 'limits':
    case 'seen':
      return { do: what };
    case 'take':
      return typeof head === 'string' && Number.isSafeInteger(size)
        ? { do: what, head, size: size as number }
        : null;
    case 'link':
      return typeof old === 'string' && (typeof to === 'string' || to === null)
        ? { do: what, old, to }
        : null;
    case 'ask':
      return typeof old === 'string' ? { do: what, old } : null;
    case 'merge':
      if (settings !== 'backup' && settings !== 'now') return null;
      return all.without === true
        ? { do: what, settings, without: true }
        : { do: what, settings };
    case 'done':
      return isLine(k) ? { do: what, k } : null;
    default:
      return null;
  }
}
