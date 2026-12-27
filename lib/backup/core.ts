import type { CoreSide, Service, ServiceDeps } from './inside';
import { daysLeft, KEEP, RUN, settingsAfter, sumOf } from './lists';
import { merge } from './merge';
import { BackupService } from './service';

/**
 * 0.7.2: the core of the back-up (`lists.ts`, `merge.ts`, `service.ts`) for
 * app.ts, in one place: what the change at a start needs of it, and the service
 * behind the four endpoints.
 */
export const CORE: CoreSide = {
  KEEP,
  RUN,
  merge,
  settingsAfter,
  sumOf,
  daysLeft,
};

export const makeService = (deps: ServiceDeps): Service =>
  new BackupService(deps);
