/**
 * 0.5.6: the one switch "Slim verbruiksprofiel" on tab Instellingen,
 * stored as an app setting of its own. On unless switched off: each part
 * (outliers, runs, temperature) first proves itself on the user's own days
 * and otherwise changes nothing; off, the plan counts with the plain mean
 * of 0.5.5.
 */

export const PROFILE_KEY = 'profileOptions';

export interface ProfileOptions {
  smart: boolean;
}

export function readProfileOptions(raw: unknown): ProfileOptions {
  const src =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  return { smart: src.smart !== false };
}
