import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { memProbe } from './lib/diag/mem-probe';
import { httpClient } from './lib/http-client';
import { GROUP_KEY, readGroupSettings } from './lib/ems/group-guard';
import { plugParents } from './lib/ems/group-tree';
import { groupStartText } from './lib/ems/group-start';
import {
  readTone,
  textLang,
  TONE_KEY,
  type TextLang,
} from './lib/ems/text-lang';
import { tradeView } from './lib/ems/trade';
import { PLANNED_KEY, readPlanned } from './lib/ems/planned-runs';
import { WIDGET_KINDS } from './lib/widgets/view';
import { STEERING_KEY, type DayLike } from './lib/ems/steering';
import { perfectView } from './lib/ems/perfect';
import type { ShadowService, ShadowStatus } from './lib/ems/shadow';
import {
  BATTERIES_KEY,
  batteriesPage,
  checkBatteries,
  handleKey,
  matchHandle,
} from './lib/ems/battery-set-read';
import {
  EMS_MODE_KEY,
  NO_OTHER_EMS_KEY,
  readEmsMode,
  type EmsMode,
} from './lib/ems/steer';
import {
  quickDo,
  quickView,
  type QuickDeps,
  type QuickView,
} from './lib/ems/quick';
import { outageOf } from './lib/ems/outage';
import { RESERVE_KEY, reserveView, savedPlanSettings } from './lib/ems/reserve';
import { settingsFrom, type RawSettings } from './lib/homey/device-settings';
import { supportDeskOf } from './lib/homey/support-desk';
import { limitsFrom } from './lib/homey/battery-limits';
import { parseLocationInput, SOLAR_LOCATION_KEY } from './lib/solar/location';
import { roundLocation } from './lib/solar/open-meteo';
import type { SolarService } from './lib/solar/service';
import {
  BATTERY_MODEL_KEY,
  batteryModelView,
  readBatteryModel,
} from './lib/ems/battery-models';
import {
  capacityStored,
  PLAN_SETTINGS_KEY,
  plannerConfig,
  readPlanSettings,
  SETTING_DEFS,
  withDeviceLimits,
} from './lib/ems/plan-settings';
import { PROFILE_KEY, readProfileOptions } from './lib/ems/profile-options';
import { pricesAt } from './lib/ems/price-summary';
import { shadowReport } from './lib/ems/shadow-report';
import { SENT_META } from './lib/ems/shadow';
import { readWeekStart, WEEK_START_KEY } from './lib/week';
import { localTime } from './lib/ems/planner';
import {
  FEED_IN_CHECKED,
  FEED_IN_KEY,
  FEED_IN_PRESETS,
  FEED_IN_UNCLEAR,
  feedInUse,
  readFeedIn,
} from './lib/ems/feed-in';
import {
  DEFAULT_NOTIFY,
  nextWeekReport,
  NOTIFY_KEY,
  readNotify,
  readSent,
} from './lib/ems/messages';
import {
  APPLIANCES_KEY,
  adviceText,
  readApplianceSettings,
} from './lib/ems/appliances';
import { LAMP_CAP, LAMPS_KEY, readLampSettings } from './lib/ems/lamps';
import { MAINS_KEY, mainsAnswer } from './lib/ems/mains';
import { PEAK_NAMES_KEY, readPeakRows } from './lib/ems/peak-names';
import { freshView, plugTicked, tickedSince } from './lib/ems/unrecorded';
import { isHidden } from './lib/ems/appliance-show';
import { readSelection, SELECTION_KEY } from './lib/recorder/selection';
import { dayMeasured } from './lib/ems/day-view';
import { sunToday } from './lib/ems/sun-today';
import {
  pageSymbols,
  PRICE_DAY_SHOWN_DAYS,
  PRICE_DAY_WINDOW,
  priceDays,
} from './lib/view/symbols';
import { keptPrices } from './lib/ems/usage';
import { localDate, localDateStart, localDayStart } from './lib/db/time';
import type { Storage } from './lib/db/types';
import { addDays } from './lib/roles/battery-periods';
import { EVAL_KEY, EVAL_SOURCE, evaluationRows } from './lib/ems/evaluate-day';
import { readPageSettings } from './lib/view/page-settings';
import type { PageChanges } from './lib/view/page-change';
import { setupFacts } from './lib/view/setup-facts';
import { ASKS_LATER_KEY, type OpenAsk, openAsks } from './lib/view/open-asks';
import { startHidden, startSteps } from './lib/view/start-steps';
import { appFaults, type AppFault } from './lib/view/app-faults';
import { steerNow } from './lib/view/steer-now';
import { withZone } from './lib/view/zone';
import type { Service as BackupService } from './lib/backup/inside';
import type { BackupGot, BackupPart, BackupView } from './lib/backup/types';
import { readCurrent, readRoles, ROLES_KEY } from './lib/roles/roles';
import { activeGrid } from './lib/ems/grid-failover';
import { OneAtATime, reportAnswer, type ReportAnswer } from './lib/report/read';
import { ExportError } from './lib/recorder/export';
import type { MemHomey } from './lib/diag/mem-homey';
import { memoryLine, type MemLine } from './lib/diag/mem-line';
import { describeError } from './lib/logger';
import {
  MergeError,
  recorderHost,
  type RecorderService,
} from './lib/recorder/service';

/**
 * The app's own Web API, for the settings page (tabs Data and Record).
 * Declared in .homeycompose/app.json under "api" without "public", so only
 * signed-in users of this Homey can call it (Athom: "All endpoints are
 * protected by default"). The database export goes through here, never
 * through /userdata, which Homey serves without a login.
 *
 * Read-only towards devices: these handlers read the database and, through
 * the read-only Web API client, the device list. One exception (0.3.8):
 * PUT /battery/limits sets the charge limits of the app's own battery
 * devices, as their slider and flow card do, when the user saves them.
 */

interface ApiArgs {
  homey: { app: unknown };
  params?: Record<string, unknown>;
  body?: unknown;
}

/** The language of Homey as one of the two the app writes. */
const langOf = (homey: ApiArgs['homey']): TextLang =>
  textLang(
    (
      homey as unknown as { i18n?: { getLanguage?(): string } }
    ).i18n?.getLanguage?.()
  );

/** 0.7.0: the time zone of this Homey, for the clock of the page. */
function zoneOf(homey: ApiArgs['homey']): string | null {
  try {
    return (
      homey as unknown as { clock: { getTimezone(): string } }
    ).clock.getTimezone();
  } catch {
    return null;
  }
}

function service(homey: ApiArgs['homey']): RecorderService {
  const found = recorderHost(homey.app);
  if (found === null) throw new Error('Database not started');
  return found;
}

/**
 * 0.4.8 (crash 12-12 14:59): the settings page asks every 30–60 s;
 * the heavy answers are worked out at most once per plan run (shadow) or
 * per minute (database) and then handed out again. Every new answer costs
 * memory, and the app runs close to Homey's limit.
 */
const cache: Record<string, { key: unknown; at: number; value: unknown }> = {};
function cached<T>(
  name: string,
  key: unknown,
  ttlMs: number,
  make: () => T
): T {
  const c = cache[name];
  const now = Date.now();
  if (c && c.key === key && now - c.at < ttlMs) return c.value as T;
  const value = make();
  cache[name] = { key, at: now, value };
  return value;
}

/**
 * 0.6.1: the memory line of the last 48 hours (tab Systeem), read at most
 * every 5 minutes: the quarter summaries change once a quarter. Only
 * asked with the recorder status, so only while tab Systeem or Accu is
 * open. Never throws: without it the page shows the numbers as before.
 */
function memLineOf(recorder: RecorderService): MemLine | null {
  return cached('memLine', null, 5 * 60_000, () => {
    const storage = recorder.storageHandle();
    if (storage === null) return null;
    try {
      return memoryLine(storage, Date.now() / 1000);
    } catch {
      return null;
    }
  });
}

/**
 * 0.6.3: the app's memory as Homey measures it. The app keeps it for 5
 * minutes itself (`lib/diag/mem-homey.ts`); null when Homey does not tell.
 */
async function memHomeyOf(homey: ApiArgs['homey']): Promise<MemHomey | null> {
  const app = homey.app as { homeyMemory?(): Promise<MemHomey | null> };
  try {
    return (await app.homeyMemory?.()) ?? null;
  } catch {
    return null;
  }
}

/** 0.6.9: the part that plans and steers; null until the database is open. */
const shadowOf = (homey: ApiArgs['homey']): ShadowService | null =>
  (homey.app as { shadowService?: ShadowService | null }).shadowService ?? null;

/** 0.7.2: making and putting back a back-up; null until the app has started. */
const backupOf = (homey: ApiArgs['homey']): BackupService | null =>
  (homey.app as { backup?: BackupService | null }).backup ?? null;

/** The answer of an app that is still starting: ask again in a moment. */
const NO_BACKUP_YET: BackupView = {
  can: 'starting',
  now: null,
  last: null,
  steers: null,
  job: null,
  result: null,
  previous: null,
  cost: null,
};

/** 0.6.9: Uit, Schaduw or Live as it is saved, whatever has run since. */
const modeOf = (homey: ApiArgs['homey']): EmsMode =>
  readEmsMode(
    (
      homey as unknown as { settings: { get(key: string): unknown } }
    ).settings.get(EMS_MODE_KEY)
  );

/** What the last plan run left; null without the part that plans. */
const statusOf = (homey: ApiArgs['homey']): ShadowStatus | null =>
  shadowOf(homey)?.status?.() ?? null;

/** 0.6.9: what is wrong with the app itself (tabs Overview and System). */
const faultsOf = (homey: ApiArgs['homey']): AppFault[] =>
  appFaults({
    nowMs: Date.now(),
    mode: modeOf(homey),
    recorder: recorderHost(homey.app)?.recorderBrief?.() ?? null,
    plan: statusOf(homey),
  });

function text(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, 40) : '';
}

/** 0.6.9: what the card "Direct regelen" works with (`lib/ems/quick.ts`). */
function quickDeps(homey: ApiArgs['homey']): QuickDeps {
  const h = homey as unknown as {
    settings: QuickDeps['settings'];
    clock: { getTimezone(): string };
  };
  return {
    settings: h.settings,
    host: shadowOf(homey),
    zone: h.clock.getTimezone(),
    lang: langOf(homey),
    now: () => Date.now(),
  };
}

/** The state of that card; null when it cannot be told: no card then. */
function quickOf(homey: ApiArgs['homey']): QuickView | null {
  try {
    return quickView(quickDeps(homey));
  } catch {
    return null;
  }
}

/** The app's own battery devices (0.3.8), for their charge limits. */
interface BatteryDevice {
  getCapabilityValue(id: string): unknown;
  setSocLimits(minSoc: number, maxSoc: number): Promise<void>;
  /** 0.5.6: to tell the devices apart. */
  getData?(): { id?: unknown };
  getSettings?(): { host?: unknown; port?: unknown };
  getName?(): unknown;
}

/**
 * 0.5.6: of several battery devices those the app uses (tab
 * Instellingen, "Meer dan één accu"); null when it cannot be told which
 * device is which, so that nothing is written to a battery not in use.
 */
async function usedBatteries(
  homey: ApiArgs['homey'],
  list: BatteryDevice[]
): Promise<BatteryDevice[] | null> {
  const shadow = (homey.app as { shadowService?: ShadowService | null })
    .shadowService;
  if (!shadow) return list;
  const info = await shadow.batteriesInfo();
  if (info === null) return null;
  const handles = list.map(d => ({
    id: String(d.getData?.().id ?? ''),
    key: handleKey(d.getSettings?.().host, d.getSettings?.().port),
    name: String(d.getName?.() ?? ''),
    d,
  }));
  const used: BatteryDevice[] = [];
  for (const pick of info.usePicks) {
    const h = matchHandle(pick, handles, info.paired);
    if (h === null) return null;
    used.push(h.d);
  }
  return used.length === 0 ? null : used;
}

function batteries(homey: ApiArgs['homey']): BatteryDevice[] {
  return devicesOf(homey, 'battery') as BatteryDevice[];
}

interface PlugOnHttp {
  repeatsOnHttp?: boolean;
  getName(): string;
}

/** The devices of one driver of this app; none when it cannot say. */
function devicesOf(homey: ApiArgs['homey'], driver: string): unknown[] {
  try {
    const drivers = (
      homey as unknown as {
        drivers: { getDriver(id: string): { getDevices(): unknown[] } };
      }
    ).drivers;
    return drivers.getDriver(driver).getDevices();
  } catch {
    return [];
  }
}

const asked = (body: unknown): Record<string, unknown> =>
  typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>)
    : {};

const isObject = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * 0.7.2: the most this app may ask of the battery, by its settings in Homey.
 * The plan does not know it: with a lower one the battery charges slower than
 * the plan says. Null with more than one battery: then it is about which.
 */
function devicePowers(
  list: readonly BatteryDevice[]
): { chargeW: number; dischargeW: number } | null {
  const raw = list.length === 1 ? list[0]!.getSettings?.() : undefined;
  if (typeof raw !== 'object' || raw === null) return null;
  const s = settingsFrom(raw as RawSettings);
  return { chargeW: s.maxChargePowerW, dischargeW: s.maxDischargePowerW };
}

function pctOrNull(value: unknown): number | null {
  const n = Number(value);
  return value !== null && value !== '' && Number.isFinite(n) ? n : null;
}

/**
 * 0.6.3: can a week still get the five worked-out days its report needs
 * (`sendMessages`, shadow.ts)? Not when a new user began in the middle of
 * it. Counted: the days worked out so far, today and the days to come.
 */
function weekCanFill(
  storage: Storage | null,
  week: { from: string; to: string },
  today: string,
  zone: string
): boolean {
  const fromS = localDateStart(week.from, zone);
  const rows =
    storage === null || fromS === null
      ? []
      : storage.readContextFor(
          [EVAL_SOURCE],
          fromS,
          Math.floor(Date.now() / 1000) + 60,
          EVAL_KEY
        );
  const days = new Set(
    (evaluationRows(rows) as Array<{ date: string }>).map(e => e.date)
  );
  let n = 0;
  for (let d = week.from; d <= week.to; d = addDays(d, 1)) {
    if (d >= today || days.has(d)) n += 1;
  }
  return n >= 5;
}

// The CSV export; 0.4.3: with :part one time slice (see export.ts).
function runExport(homey: ApiArgs['homey'], params: ApiArgs['params']) {
  try {
    return service(homey).exportCsv({
      table: text(params?.table),
      from: text(params?.from),
      to: text(params?.to),
      ...(params?.part === undefined ? {} : { part: text(params.part) }),
    });
  } catch (error) {
    if (error instanceof ExportError) {
      throw new Error(error.message, { cause: error });
    }
    throw error;
  }
}

/**
 * 0.6.2: the reports, one at a time and never kept: `cached()` above holds
 * its last answer for good, and a year is tens of kilobytes.
 */
const reports = new OneAtATime<ReportAnswer>();

const handlers = {
  async getRecorderStatus({ homey }: ApiArgs) {
    // 0.6.3: another first day of the week gives other weeks at once.
    const { settings } = homey as unknown as {
      settings: { get(key: string): unknown };
    };
    const week = readWeekStart(settings.get(WEEK_START_KEY));
    const status = cached('recorder', week, 60_000, () => {
      const recorder = service(homey);
      return { ...recorder.status(), memLine: memLineOf(recorder) };
    });
    const plan = statusOf(homey);
    // Apart: `cached` keeps an answer, it cannot wait for one.
    return {
      ...status,
      // 0.6.9: what is wrong, by the same rule as on tab Overview, and the
      // last good plan (this tab does not read the plan itself).
      faults: faultsOf(homey),
      plan: plan && {
        lastRunAt: plan.lastRunAt,
        lastOkAt: plan.lastOkAt ?? null,
      },
      memHomey: await memHomeyOf(homey),
      // 0.7.2: how the last runs ended, and the warnings of Homey.
      restarts:
        (homey.app as { restartsView?(): unknown }).restartsView?.() ?? null,
      http: httpClient.status(),
      // 0.6.7: storing the sun while holding, for tab Systeem.
      sunHold:
        (
          homey.app as { shadowService?: ShadowService | null }
        ).shadowService?.sunView?.() ?? null,
      // Peak shaving, for tab Systeem.
      shave:
        (
          homey.app as { shadowService?: ShadowService | null }
        ).shadowService?.shaveView?.() ?? null,
      // 0.6.7: per battery whether the app was tested with it (tab System).
      support: supportDeskOf(homey.app)?.list() ?? [],
      mode: modeOf(homey), // 0.6.9: with Live on the tick asks nothing new
    };
  },

  // EMS in shadow (0.2.9): the last plan, the comparison with what the
  // battery was told, and solar forecast against measured. Reads only.
  async getEmsShadow({ homey }: ApiArgs) {
    const app = homey.app as {
      shadowService?: ShadowService | null;
      solarService?: SolarService | null;
    };
    const shadow = app.shadowService;
    const recorder = recorderHost(homey.app);
    const storage = recorder?.storageHandle() ?? null;
    const status = shadow ? shadow.status() : null;
    // 0.4.19: a new period of who steered counts at once.
    const kept = (
      homey as unknown as { settings: { get(key: string): unknown } }
    ).settings;
    const steering = JSON.stringify(kept.get(STEERING_KEY) ?? null);
    // 0.6.3: so does another first day of the week.
    const weekStart = readWeekStart(kept.get(WEEK_START_KEY));
    const stored = cached(
      'shadow',
      // 0.6.9: with what is there yet: an answer from before the database
      // was open stayed for 5 minutes, without a plan and without a report.
      `${status?.lastRunAt ?? null}|${weekStart}|${steering}` +
        `|${shadow ? 1 : 0}${storage ? 1 : 0}` +
        // 0.6.9: another quarter, another price of now; midnight is the start
        // of a quarter in every zone, so "today" and "tomorrow" move on too.
        `|${Math.floor(Date.now() / 900_000)}`,
      5 * 60_000,
      () => {
        const settings = (
          homey as unknown as {
            settings: { get(key: string): unknown };
          }
        ).settings;
        const zone = (
          homey as unknown as {
            clock: { getTimezone(): string };
          }
        ).clock.getTimezone();
        // 0.3.1: the own solar forecast and its look back; 0.3.2: with the
        // weather and the location used (rounded to ± 1 km), only here.
        const solar = app.solarService?.status() ?? null;
        const report =
          storage === null
            ? null
            : shadowReport(
                storage,
                settings.get('roles'),
                Date.now(),
                zone,
                status?.sources?.batteryId ?? null,
                7,
                // 0.4.4: solar after dark counts as 0 (hanging reading).
                app.solarService
                  ? (a: number, b: number) => app.solarService!.isDark(a, b)
                  : undefined,
                // 0.4.19: what the battery did, and who steered.
                status?.actual ?? [],
                settings.get(STEERING_KEY),
                // 0.5.4: the price ruler, with today's and
                // tomorrow's prices and the plan's own battery numbers.
                {
                  prices: status?.prices ?? null,
                  plan: settings.get(PLAN_SETTINGS_KEY),
                },
                weekStart
              );
        return {
          status,
          solar,
          // 0.5.6: "how close to perfect?": the kept day table joined with
          // the kept plans with perfect knowledge; no plan is made here.
          perfect:
            report === null || !status?.strategies?.perfect
              ? null
              : perfectView(
                  report.evaluation as DayLike[],
                  status.strategies.perfect,
                  localDate(
                    localDayStart(Math.floor(Date.now() / 1000), zone) - 43200,
                    zone
                  ),
                  status.strategies.perfectTodo ?? 0
                ),
          // 0.5.0: which symbol the page shows for the sun of today
          // and tomorrow, the price now and the weather (as the widgets);
          // D3b: and for each day and hour of the weather forecast.
          symbols: {
            ...pageSymbols({
              solar,
              prices: status?.prices,
              nowMs: Date.now(),
              timeZone: zone,
            }),
            // How dear each listed day is against the four weeks
            // up to it, from the prices the app kept (price-log.ts).
            priceDays: priceDays({
              kept:
                storage === null
                  ? null
                  : keptPrices(
                      storage,
                      Math.floor(Date.now() / 1000) -
                        (PRICE_DAY_SHOWN_DAYS + PRICE_DAY_WINDOW) * 86400,
                      Math.floor(Date.now() / 1000)
                    ),
              prices: status?.prices,
              from: localDate(
                Math.floor(Date.now() / 1000) - PRICE_DAY_SHOWN_DAYS * 86400,
                zone
              ),
            }),
          },
          report,
          // 0.4.3: what the battery did so far today, per
          // quarter, for the chart of the whole day on tab Overzicht.
          today:
            storage === null || !status?.sources?.batteryId
              ? []
              : dayMeasured(
                  storage,
                  status.sources.batteryId,
                  localDayStart(Math.floor(Date.now() / 1000), zone),
                  Math.floor(Date.now() / 1000)
                ),
          // 0.5.0: the sun measured so far today, per quarter, for
          // the same chart (the expected sun is in the plan rows).
          sun:
            storage === null
              ? []
              : sunToday(
                  storage,
                  settings.get('roles'),
                  localDayStart(Math.floor(Date.now() / 1000), zone),
                  Math.floor(Date.now() / 1000),
                  app.solarService
                    ? (a: number, b: number) => app.solarService!.isDark(a, b)
                    : undefined
                ),
        };
      }
    );
    // 0.6.9: the price of now, not of the last plan run (that is minutes old,
    // or days while the app is off).
    const answer = {
      ...stored,
      status: stored.status && {
        ...stored.status,
        prices: pricesAt(
          stored.status.prices,
          Date.now(),
          (
            homey as unknown as { clock: { getTimezone(): string } }
          ).clock.getTimezone()
        ),
      },
    };
    // 0.5.6: "Begin hier" on tab Overzicht: the six steps of a first
    // use, ticked from the settings and the answer above (no reading), and
    // the ceiling of the group guard now (for the card "Nu"). Outside the
    // kept answer: a step counts as soon as its setting is saved.
    const live = (
      homey as unknown as { settings: { get(key: string): unknown } }
    ).settings;
    // 0.6.9: the mode as it is saved. The one in the status is that of the
    // last look of the app: absent right after a start, and old for a moment
    // after a change.
    const mode = modeOf(homey);
    const roles = live.get('roles') as { current?: unknown } | null;
    const current = readCurrent(roles?.current);
    // 0.6.9: not by the reserve alone (its own card).
    const planSaved = isObject(savedPlanSettings(key => live.get(key)));
    const planValues = readPlanSettings(live.get(PLAN_SETTINGS_KEY)).values;
    const groupView = shadow?.groupStatus?.() ?? null;
    const cap = groupView?.cap ?? null;
    // P20 (first use): the Insights catch-up with the wait for the first
    // plan, read now (it moves while the plan run waits).
    const wait = answer.status?.wait ?? null;
    const withWait =
      wait === null
        ? answer
        : {
            ...answer,
            status: {
              ...answer.status!,
              wait: { ...wait, backfill: recorder?.backfillBrief() ?? null },
            },
          };
    // 0.7.2: is something on the backup outlet: part of the third step.
    const { ask } = reserveView(
      live.get(PLAN_SETTINGS_KEY),
      live.get(RESERVE_KEY)
    );
    const capStored = capacityStored(savedPlanSettings(key => live.get(key)));
    const desk = supportDeskOf(homey.app);
    // 0.7.2: the questions that wait on a sheet. From what the app knows, and
    // never in the way of the rest of this answer.
    const asks = (): OpenAsk[] => {
      try {
        const group = readGroupSettings(live.get(GROUP_KEY));
        return openAsks({
          mode,
          peaks: shadow?.unknownPeaks?.() ?? null,
          away: shadow?.awayStatus?.().hints ?? [],
          replacing: recorder?.openReplace?.() ?? null,
          group: groupView?.plugs ?? [],
          ticked: group.shared ? group.plugs : [],
          parents: plugParents(readApplianceSettings(live.get(APPLIANCES_KEY))),
          support: desk?.view() ?? null,
          model: readBatteryModel(
            desk?.modelNow() ?? live.get(BATTERY_MODEL_KEY)
          ),
          capStored,
          noOther: live.get(NO_OTHER_EMS_KEY),
          roles: current,
          feedIn: {
            date: localDate(
              Math.floor(Date.now() / 1000),
              (
                homey as unknown as { clock: { getTimezone(): string } }
              ).clock.getTimezone()
            ),
            end: String(
              readPlanSettings(live.get(PLAN_SETTINGS_KEY)).values.salderingEnd
            ),
            supplier: readFeedIn(live.get(FEED_IN_KEY))?.supplier ?? null,
            rule: status?.exportRule ?? null,
          },
          later: live.get(ASKS_LATER_KEY),
        });
      } catch (error) {
        (homey.app as { error?: (...args: unknown[]) => void }).error?.(
          'Open questions failed:',
          describeError(error)
        );
        return [];
      }
    };
    const start = () =>
      startSteps({
        batteries: batteries(homey).length,
        batteryHidden: status?.batteryHidden === true,
        roles: current,
        rolesFit: recorder?.rolesFit?.() ?? null,
        planSaved,
        ...(ask === undefined ? {} : { reserveAsk: ask }),
        // 0.6.9: also while its prices are not there.
        priceFormula:
          status?.prices?.formula ??
          (status?.hasFormula ? 'in Homey Energie' : null),
        // P20: whether prices arrive, as far as the last run knows.
        pricesRead:
          status?.errorCode === 'no_prices'
            ? false
            : (status?.prices?.days.length ?? 0) > 0 || !!status?.routes?.price
              ? true
              : null,
        planesSet: app.solarService?.status()?.planesSet ?? null,
        profileWait: status?.errorCode === 'profile_wait',
        // A plan exists only once a run got through (no_prices, no_sources
        // or no run yet leave `last` empty).
        firstPlan: status?.last != null,
        groupSaved: isObject(live.get(GROUP_KEY)),
        mode,
        periods: answer.report?.periods ?? null,
      });
    // 0.7.2: the last run stopped for want of a meter, and it is chosen since.
    const code = status?.errorCode;
    const metersSince =
      (code === 'no_sources' || code === 'no_grid') &&
      (current.grid ?? []).length > 0;
    return {
      ...withWait,
      ...(metersSince
        ? { status: { ...withWait.status!, metersSince: true } }
        : {}),
      mode,
      faults: faultsOf(homey),
      start: startHidden({
        planSaved,
        roles: current,
        status,
        days: answer.report?.evaluation?.length ?? 0,
      })
        ? null
        : start(),
      // 0.7.0: what is still to do on Instellen, by the same facts as there.
      setup: setupFacts({
        capStored,
        roles: current,
        group: live.get(GROUP_KEY),
        mains: live.get(MAINS_KEY),
        feedIn: live.get(FEED_IN_KEY),
        out: !!groupView?.out,
        asks: {
          chargeW: Number(planValues.chargeW),
          dischargeW: Number(planValues.dischargeW),
        },
        most: devicePowers(batteries(homey)),
      }),
      asks: asks(),
      groupCap: cap && !cap.failed ? { w: cap.w, sinceMs: cap.sinceMs } : null,
      // 0.6.9: the card "Direct regelen", fresh: a press counts at once.
      quick: quickOf(homey),
      // 0.6.7: the plugs that are on "http" while the app reads them through
      // the battery, by their names in Homey (drivers/plug/device.ts).
      plugsOnHttp: (devicesOf(homey, 'plug') as PlugOnHttp[])
        .filter(plug => plug.repeatsOnHttp === true)
        .map(plug => plug.getName()),
      // 0.6.7: whether the app was tested with this battery, and whether
      // Live still asks for the tick.
      support: supportDeskOf(homey.app)?.view() ?? null,
      // 0.7.2: what else is open before Live can be switched on; the app adds
      // what a back-up that was put back asks for.
      needs:
        (
          homey.app as { liveNeeds?: ShadowService['liveNeeds'] }
        ).liveNeeds?.() ??
        shadow?.liveNeeds?.() ??
        [],
      // 0.7.2: the one line about the back-up on Vandaag, or null.
      backup: backupOf(homey)?.line() ?? null,
      // 0.7.2: what the drawing of the battery on Vandaag shows.
      battery: supportDeskOf(homey.app)?.shape() ?? null,
    };
  },

  // 0.6.9: asked by the page after a save: does the app steer now, and if
  // not, what does it wait for (`lib/view/steer-now.ts`). Small and fresh:
  // from the saved mode and what the app knows, no reading.
  async getEmsSteer({ homey }: ApiArgs) {
    return steerNow(modeOf(homey), statusOf(homey));
  },

  // 0.4.6: tab Meldingen: the settings per kind and the last messages
  // the app gave (events "notify" of the last 14 days, newest first).
  async getMessages({ homey }: ApiArgs) {
    const settings = (
      homey as unknown as { settings: { get(key: string): unknown } }
    ).settings;
    const storage = recorderHost(homey.app)?.storageHandle() ?? null;
    const nowS = Math.floor(Date.now() / 1000);
    const told =
      storage === null
        ? []
        : storage
            .readEvents(nowS - 14 * 86400, nowS + 60)
            .filter(e => e.kind === 'notify')
            .sort((a, b) => b.ts - a.ts);
    const recent = told.slice(0, 40).map(e => ({ ts: e.ts, text: e.text }));
    // 0.5.7: per device that can wait whether it gets the advice "goed
    // moment voor …" (kept with the devices, app setting `appliances`).
    const applSet = readApplianceSettings(settings.get(APPLIANCES_KEY));
    const shadow = (homey.app as { shadowService?: ShadowService | null })
      .shadowService;
    const notify = readNotify(settings.get(NOTIFY_KEY));
    const zone = (
      homey as unknown as { clock: { getTimezone(): string } }
    ).clock.getTimezone();
    const now = localTime(Date.now(), zone);
    // With the EMS off no message goes out at all (`runOnce`, shadow.ts).
    const next =
      readEmsMode(settings.get(EMS_MODE_KEY)) === 'off'
        ? null
        : nextWeekReport(
            notify,
            readSent(storage?.getMeta(SENT_META) ?? null),
            now.date,
            Number(now.hm.slice(0, 2)),
            readWeekStart(settings.get(WEEK_START_KEY))
          );
    return {
      settings: notify,
      // 0.6.10: the tone (saved by itself, not with the kinds).
      tone: readTone(settings.get(TONE_KEY)),
      defaults: DEFAULT_NOTIFY,
      recent,
      // 0.6.7: how many there were in those 14 days; `recent` has at most 40.
      recentTotal: told.length,
      // 0.6.3: when the next week report comes and what it is about, for
      // the sentence under "Week begint op"; null = none is coming.
      nextWeek:
        next && weekCanFill(storage, next, now.date, zone) ? next : null,
      advice: (shadow?.status().appliances ?? [])
        .filter(v => v.role === 'shift' && !isHidden(applSet, v.id))
        .map(v => ({
          id: v.id,
          name: v.name,
          on: applSet.devices[v.id]?.noAdvice !== true,
        })),
    };
  },

  // 0.4.7: a test message of a kind, along the ways chosen on the
  // tab Meldingen (timeline and/or the flow card, for a push message).
  async postMessageTest({ homey, body }: ApiArgs) {
    const app = homey.app as {
      testMessage?: (kind: unknown) => Promise<unknown>;
    };
    if (!app.testMessage) return { ok: false };
    return app.testMessage((body as { kind?: unknown } | null)?.kind);
  },

  // 0.5.6: the card "Niet thuis" on tab Sturing en schema: the
  // periods, the away level and what stays on; and one change to it. The
  // page sends local dates and times as text; the app reads them in the
  // time zone of the Homey.
  async getAway({ homey }: ApiArgs) {
    const app = homey.app as { awayStatus?: () => unknown };
    return app.awayStatus ? app.awayStatus() : { ready: false };
  },

  async postAway({ homey, body }: ApiArgs) {
    const app = homey.app as { awayDo?: (body: unknown) => unknown };
    return app.awayDo ? app.awayDo(body) : { ready: false, error: 'format' };
  },

  // 0.4.7: tab Apparaten: the plugs, what they learned, the advice
  // and the saved roles. Saving goes through the app setting itself.
  async getAppliances({ homey }: ApiArgs) {
    const app = homey.app as {
      shadowService?: ShadowService | null;
      runningNow?: (id: string) => { sinceMs: number; kwh: number } | null;
      waitingNow?: (id: string) => { sinceMs: number } | null;
    };
    const settings = (
      homey as unknown as { settings: { get(key: string): unknown } }
    ).settings;
    const zone = (
      homey as unknown as { clock: { getTimezone(): string } }
    ).clock.getTimezone();
    const views = app.shadowService?.status().appliances ?? null;
    const ticks = readSelection(settings.get(SELECTION_KEY));
    // 0.4.14: the plugs now (last recorded value, at most 5 min old).
    const recorder = recorderHost(homey.app);
    // 0.4.27: the runs set ready for later, and the group.
    const planned = readPlanned(settings.get(PLANNED_KEY));
    const groupSet = readGroupSettings(settings.get(GROUP_KEY));
    const amps = groupSet.amps;
    // 0.5.7: as saved now (a device hidden since the last plan run).
    const applSet = readApplianceSettings(settings.get(APPLIANCES_KEY));
    // 0.6.0: the advice and the group tip in the language of Homey.
    const lang = langOf(homey);
    // 0.7.8: and the ones ticked since that plan run, as for the group.
    const st = app.shadowService?.status();
    const fresh =
      views === null
        ? []
        : tickedSince(
            [
              ...(st?.appliancesUnrecorded ?? []),
              ...(st?.appliancesWaiting ?? []),
            ],
            ticks,
            new Set(views.map(v => v.id))
          ).map(p => freshView(p, applSet));
    const all = [...(views ?? []), ...fresh];
    if (fresh.length > 0)
      all.sort((a, b) => a.name.localeCompare(b.name, 'nl'));
    return {
      ready: views !== null,
      planned,
      views: all.map(v => ({
        ...v,
        text: adviceText(v, zone, Date.now(), lang),
        nowW: recorder?.currentValue(`${v.id}/measure_power`) ?? null,
        // 0.4.18: a run in progress (run watch, 0.4.16).
        running: app.runningNow?.(v.id) ?? null,
        // 0.4.27: what else is on the group then; waiting for its start.
        tip: groupStartText(v.group, amps, Date.now(), zone, lang),
        waiting: app.waitingNow?.(v.id) ?? null,
        planned: planned.find(p => p.id === v.id && p.off !== true) ?? null,
      })),
      settings: applSet,
      // 0.4.27: not the ones ticked since the last plan run.
      // 0.5.7: nor the ones hidden since.
      unrecorded: (
        app.shadowService?.status().appliancesUnrecorded ?? []
      ).filter(p => !plugTicked(ticks, p.id) && !isHidden(applSet, p.id)),
      // 0.5.7: the hidden devices by name ("Verborgen apparaten"), and the
      // plugs ticked on the battery's group: hiding one of those changes
      // nothing for the group guard, and the page says so.
      hidden: (app.shadowService?.status().appliancesHidden ?? []).filter(p =>
        isHidden(applSet, p.id)
      ),
      groupPlugs: groupSet.shared ? groupSet.plugs : [],
      // P20: a group is set up (the question after recording a plug).
      groupShared: groupSet.shared,
      // P20: the devices that stopped reporting (not the ones hidden
      // since), and new plugs that may replace one of them.
      stale: (app.shadowService?.status().staleDevices ?? []).filter(
        d => !isHidden(applSet, d.id)
      ),
      plugHints: app.shadowService?.status().plugHints ?? [],
      // 0.6.4: "Vervangen door…": one that did not finish yet.
      replacing: recorder?.openReplace() ?? null,
      // 0.4.14: sluipverbruik and use per plug.
      usage: app.shadowService?.status().usage ?? null,
      // 0.4.29: today so far;: the peaks no plug explains.
      today: app.shadowService?.usageToday?.() ?? null,
      peaks: app.shadowService?.unknownPeaks?.() ?? null,
      peakNames: readPeakRows(settings.get(PEAK_NAMES_KEY)),
      // 0.4.29: the lamps without a meter, what the user filled in and
      // what the app counts now; null before the first plan run.
      lamps:
        app.shadowService?.status().lamps?.list.map(l => ({
          ...l,
          nowW: recorder?.currentValue(`${l.id}/${LAMP_CAP}`) ?? null,
        })) ?? null,
      lampSettings: readLampSettings(settings.get(LAMPS_KEY)),
      // 0.4.27: the consumption profile the plan counts with.
      profile: app.shadowService?.status().profile ?? null,
      // 0.4.29: today or tomorrow a public holiday.
      holidays: app.shadowService?.status().holidays ?? [],
    };
  },

  // 0.4.17: the card Group of the battery (tab Sturing en schema):
  // the saved choice, the plugs to choose from and the group now. Saving
  // goes through the app setting itself. Reads only.
  async getGroup({ homey }: ApiArgs) {
    const app = homey.app as { shadowService?: ShadowService | null };
    const settings = (
      homey as unknown as { settings: { get(key: string): unknown } }
    ).settings;
    const recorder = recorderHost(homey.app);
    const views = app.shadowService?.status().appliances ?? [];
    const group = readGroupSettings(settings.get(GROUP_KEY));
    const applSet = readApplianceSettings(settings.get(APPLIANCES_KEY));
    // 0.6.10: and the ones ticked since that plan run, or just before it.
    const st = app.shadowService?.status();
    const ticks = readSelection(settings.get(SELECTION_KEY));
    const fresh = tickedSince(
      [...(st?.appliancesUnrecorded ?? []), ...(st?.appliancesWaiting ?? [])],
      ticks,
      new Set(views.map(v => v.id))
    );
    return {
      settings: group,
      // The power of a sale, for the trade explanation and warning.
      trade: tradeView(
        readPlanSettings(settings.get(PLAN_SETTINGS_KEY)).values,
        group.shared
      ),
      // 0.5.7: a hidden plug is not offered; one that is ticked on the
      // group stays (it keeps counting) and says that it is hidden.
      plugs: [...views, ...fresh]
        .filter(v => !isHidden(applSet, v.id) || group.plugs.includes(v.id))
        .map(v => ({
          id: v.id,
          name: v.name,
          ...(fresh.some(f => f.id === v.id) ? { fresh: true } : {}),
          ...(isHidden(applSet, v.id) ? { hidden: true } : {}),
          nowW: recorder?.currentValue(`${v.id}/measure_power`) ?? null,
          // Review 0.5.1 (DPM-1): this app's own Smart Socket (read through the battery).
          own: app.shadowService?.ownSocketIds().has(v.id) === true,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      // 0.7.2: the plugs that measure and are not recorded. Only a recorded one
      // can be ticked here, and Live asks for what is on a shared group.
      unrecorded: (st?.appliancesUnrecorded ?? []).filter(
        p => !plugTicked(ticks, p.id) && !isHidden(applSet, p.id)
      ),
      view: app.shadowService?.groupStatus() ?? null,
      // 0.7.2: the main connection of the house; null: never answered.
      mains: mainsAnswer(settings.get(MAINS_KEY)) ?? null,
    };
  },

  // 0.4.27: which plugs fell silent together with the battery's
  // plug the last time its group was out (28 days back). Only when the user
  // presses the button; a proposal, nothing is saved. Reads only.
  async getGroupFind({ homey }: ApiArgs) {
    const app = homey.app as { shadowService?: ShadowService | null };
    return app.shadowService?.findGroup() ?? { socket: false, found: null };
  },

  // 0.4.22: the nine dashboard widgets as examples, for
  // the help card "Widgets op het dashboard". 0.4.23 (the live widgets
  // in frames stayed empty in the Homey app on the phone; the owner: "beter
  // statische afbeeldingen, die dan ook kleiner zijn"): pictures of the
  // widgets with the example numbers of lib/widgets/examples.ts, light or
  // dark (assets/help, ± 130 kB per theme), as data URLs: the Athom docs
  // say nothing about other files next to the settings page, the app's own
  // API is known to work there. Only when the card is reached; nothing kept.
  async getWidgetExamples({ params }: ApiArgs) {
    const theme = params?.theme === 'dark' ? 'dark' : 'light';
    const list = await Promise.all(
      WIDGET_KINDS.map(async kind => {
        const file = path.join(
          __dirname,
          'assets',
          'help',
          `wx-${kind}-${theme}.webp`
        );
        const data = await readFile(file).catch(() => null);
        return {
          kind,
          src:
            data === null
              ? null
              : `data:image/webp;base64,${data.toString('base64')}`,
        };
      })
    );
    return { theme, list };
  },

  // 0.4.3: "Nu" on tab Overzicht, read fresh (the page asks
  // every 10 s while the tab is open): grid, solar, socket, battery.
  async getEmsNow({ homey }: ApiArgs) {
    const app = homey.app as { shadowService?: ShadowService | null };
    return (await app.shadowService?.nowReading()) ?? null;
  },

  // 0.6.9: the three buttons of the card "Direct regelen" on tab Overzicht
  // (lib/ems/quick.ts). Changes a setting and asks for a plan run; the run
  // steers. Nothing here writes to the battery.
  async postEmsQuick({ homey, body }: ApiArgs) {
    return quickDo(quickDeps(homey), body);
  },

  // 0.3.3: the planner's numbers for the Settings tab: what each is, its
  // default (the script's) and the current value. Saving goes through the
  // app setting itself (Homey.set on the page); the shadow reads it.
  /** 0.6.6: the page's settings in one, always fresh (page-settings.ts). */
  async getPageSettings({ homey }: ApiArgs) {
    return readPageSettings(
      (homey as unknown as { settings: { get(key: string): unknown } }).settings
    );
  },

  // 0.7.0: one tap on the page: one place of one setting, and the way back
  // (lib/view/page-change.ts). With whether the app steers now, for the
  // sentence that goes with it (as GET /ems/steer).
  async postPageChange({ homey, body }: ApiArgs) {
    const app = homey.app as { pageChanges?: PageChanges };
    if (!app.pageChanges) return { ok: false, error: 'starting' };
    const answer = app.pageChanges.do(body);
    return { ...answer, steer: steerNow(modeOf(homey), statusOf(homey)) };
  },

  async getPlanSettings({ homey }: ApiArgs) {
    const settings = (
      homey as unknown as { settings: { get(key: string): unknown } }
    ).settings;
    const read = readPlanSettings(
      settings.get(PLAN_SETTINGS_KEY),
      langOf(homey)
    );
    // 0.3.8: the battery's own limits in Homey, which the plan follows.
    const paired = batteries(homey);
    const first = paired[0];
    const device = first
      ? {
          minSocPct: pctOrNull(first.getCapabilityValue('battery_min_soc')),
          maxSocPct: pctOrNull(first.getCapabilityValue('battery_max_soc')),
        }
      : null;
    // 0.4.27: the advice under "Zonverwachting meetellen voor … %".
    const solarAdvice =
      (
        homey.app as { shadowService?: ShadowService | null }
      ).shadowService?.status().solarEuro ?? null;
    // 0.4.27: what the app measured in the cold, for group Kou.
    const cold =
      (
        homey.app as { shadowService?: ShadowService | null }
      ).shadowService?.coldStatus(read.values) ?? null;
    // The warning next to "Vermogen bij handelen" needs the group.
    const trade = tradeView(
      read.values,
      readGroupSettings(settings.get(GROUP_KEY)).shared
    );
    // 0.5.6: what other values would have cost over the past days, for the
    // advice and the example before saving; worked out at night, read here.
    const tune =
      (
        homey.app as { shadowService?: ShadowService | null }
      ).shadowService?.status().tune ?? null;
    // 0.5.6: the switch "Slim verbruiksprofiel" (its own app setting).
    const profile = readProfileOptions(settings.get(PROFILE_KEY));
    // 0.6.7: what each model means (tested or not), and the model kept with
    // the battery itself: chosen while pairing, or on this tab.
    const desk = supportDeskOf(homey.app);
    return {
      defs: SETTING_DEFS,
      ...read,
      capStored: capacityStored(savedPlanSettings(key => settings.get(key))),
      device,
      powers: devicePowers(paired),
      solarAdvice,
      cold,
      trade,
      tune,
      profile,
      // 0.7.2: the question about the backup outlet, on the same sheet, and
      // how long a reserve lasts in this house.
      reserve: {
        ...reserveView(
          settings.get(PLAN_SETTINGS_KEY),
          settings.get(RESERVE_KEY)
        ),
        outage: outageOf(
          withDeviceLimits(read.values, device?.minSocPct ?? null, null),
          (
            homey.app as { shadowService?: ShadowService | null }
          ).shadowService?.status().usage?.baseW ?? null
        ),
      },
      // 0.5.7: the Sunpura models for the capacity card, the stored choice
      // and (without one) what the stored capacity fits: the same one as
      // for the badge, so not the app's own default. Reads only.
      ...batteryModelView(
        desk?.modelNow() ?? settings.get(BATTERY_MODEL_KEY),
        desk === null ? read.values.capKwh : desk.capKwh()
      ),
      support:
        desk === null ? null : { now: desk.view(), models: desk.models() },
      mode: modeOf(homey), // 0.6.9: what the tick is for, with Live on
    };
  },

  // 0.4.27: the calculator on tab Prijzen en kosten: the suppliers
  // with their feed-in rules from 2027, the saved choice, and the kWh fed
  // back this year for a yearly limit. Saving goes through the app setting
  // itself. Reads only.
  async getFeedIn({ homey }: ApiArgs) {
    const app = homey.app as { shadowService?: ShadowService | null };
    const settings = (
      homey as unknown as { settings: { get(key: string): unknown } }
    ).settings;
    const raw = settings.get(FEED_IN_KEY);
    return {
      presets: FEED_IN_PRESETS,
      checked: FEED_IN_CHECKED,
      unclear: FEED_IN_UNCLEAR,
      choice: readFeedIn(raw),
      rule: feedInUse(raw)?.rule ?? null,
      end: String(
        readPlanSettings(settings.get(PLAN_SETTINGS_KEY)).values.salderingEnd
      ),
      status: app.shadowService?.status().feedIn ?? null,
    };
  },

  // 0.3.8: the Ontlaadlimiet and Oplaadlimiet from tab
  // Instellingen. The same as moving the device's slider or the flow card
  // "set charge limits": the app sends both to every battery it manages.
  // Started by the user only; the plan in shadow never calls this.
  // 0.5.6: with more than one battery paired, only to those in use.
  async putBatteryLimits({ homey, body }: ApiArgs) {
    const limits = limitsFrom(body);
    if (limits === null) return { ok: false, error: 'invalid' };
    const list = batteries(homey);
    if (list.length === 0) return { ok: false, error: 'no battery' };
    const used = list.length === 1 ? list : await usedBatteries(homey, list);
    if (used === null) return { ok: false, error: 'match' };
    for (const d of used) {
      await d.setSocLimits(limits.minSocPct, limits.maxSocPct);
    }
    return { ok: true, ...limits };
  },

  // 0.6.7: the tick "I accept the risk" for a battery the app was not
  // tested with (lib/homey/support-desk.ts): kept with the battery, with
  // the date and the version. Nothing goes to the battery, and Live is not
  // switched on by it.
  async postBatterySupport({ homey, body }: ApiArgs) {
    const desk = supportDeskOf(homey.app);
    if (desk === null) return { ok: false, error: 'unavailable' };
    return desk.accept(body);
  },

  // 0.5.6: the batteries for tab Instellingen ("Meer dan één accu,
  // of een Master met Slaves?"): which are there, which the app uses, and
  // what it counts with. Reads Homey's device list once; nothing goes to a
  // battery.
  async getBatteries({ homey }: ApiArgs) {
    const app = homey.app as { shadowService?: ShadowService | null };
    const info = (await app.shadowService?.batteriesInfo()) ?? null;
    if (info === null) return { ok: false, error: 'unavailable' };
    return batteriesPage(info, Date.now());
  },

  // 0.5.6: save that choice (app setting `emsBatteries`) and plan
  // again. Never writes to a battery. While the app steers (Live) the
  // battery it steers cannot be swapped for another: first to Schaduw; nor
  // while that battery is still to be handed back (error 'owed').
  async putBatteries({ homey, body }: ApiArgs) {
    const app = homey.app as { shadowService?: ShadowService | null };
    const settings = (
      homey as unknown as {
        settings: {
          get(key: string): unknown;
          set(key: string, value: unknown): void;
        };
      }
    ).settings;
    const shadow = app.shadowService;
    const info = (await shadow?.batteriesInfo()) ?? null;
    if (!shadow || info === null) return { ok: false, error: 'unavailable' };
    const checked = checkBatteries(
      body,
      info.settings,
      readEmsMode(settings.get(EMS_MODE_KEY)) === 'live',
      shadow.liveHolds()
    );
    if (!checked.ok) return checked;
    settings.set(BATTERIES_KEY, checked.settings);
    shadow.kick();
    const after = await shadow.batteriesInfo();
    return after === null
      ? { ok: false, error: 'unavailable' }
      : batteriesPage(after, Date.now());
  },

  // 0.3.2: the location for sun and weather. Empty text: Homey's own
  // again. Coordinates or a Google Maps link; stored as numbers only.
  async postSolarLocation({ homey, body }: ApiArgs) {
    const settings = (
      homey as unknown as {
        settings: { set(key: string, value: unknown): void };
      }
    ).settings;
    const text =
      typeof (body as { text?: unknown } | null)?.text === 'string'
        ? (body as { text: string }).text.slice(0, 500)
        : '';
    if (text.trim() === '') {
      settings.set(SOLAR_LOCATION_KEY, null);
      return { ok: true, location: null };
    }
    const loc = parseLocationInput(text);
    if (loc === null) return { ok: false, location: null };
    settings.set(SOLAR_LOCATION_KEY, { lat: loc.lat, lon: loc.lon });
    return { ok: true, location: roundLocation(loc) };
  },

  async getRecorderDevices({ homey }: ApiArgs) {
    return service(homey).deviceOptions();
  },

  // 0.5.0: with the grid meters: which one is in use, since when and
  // why, and how the backups compare (null before the plan service runs).
  async getRoles({ homey }: ApiArgs) {
    const app = homey.app as { shadowService?: ShadowService | null };
    const view = await service(homey).rolesView();
    return { ...view, grid: app.shadowService?.gridView() ?? null };
  },

  // Which device fills which role (Sources tab). Nothing goes to devices.
  async postRoles({ homey, body }: ApiArgs) {
    return service(homey).saveRoles(body);
  },

  async getRecorderOrphans({ homey }: ApiArgs) {
    return service(homey).orphanDevices();
  },

  // Changes the database for good (the owner's choice, 03-12); the page asks for
  // confirmation first. Devices are not touched: this only rewrites which
  // recorded device the stored values belong to.
  async postRecorderMerge({ homey, body }: ApiArgs) {
    const request =
      typeof body === 'object' && body !== null
        ? (body as Record<string, unknown>)
        : {};
    try {
      return await service(homey).mergeDevices(request.from, request.to);
    } catch (error) {
      if (error instanceof MergeError) {
        throw new Error(error.message, { cause: error });
      }
      throw error;
    }
  },

  // 0.6.4: "Vervangen door…" (tab Apparaten, and tab Opnemen for a device
  // Homey no longer has). Asks only: without `from` which meters with a task
  // there are, and how the last one ended; without `to` which device it could be, with both what moves
  // and whether it may.
  async postReplaceCheck({ homey, body }: ApiArgs) {
    const { from, to } = asked(body);
    const recorder = service(homey);
    return from == null
      ? {
          ok: true,
          meters: await recorder.replaceableMeters(),
          last: recorder.lastReplace(),
        }
      : recorder.checkReplacement(from, to ?? null);
  },

  // 0.6.4: does it, once the user confirmed that list (`code`). Changes the
  // database for good, and which plug the app reads; writes to no device.
  async postReplace({ homey, body }: ApiArgs) {
    const { from, to, code } = asked(body);
    return service(homey).replaceDevice(from, to, code);
  },

  // Path parameters (documented: "params"), not a query string: the
  // settings page calls /export/<table>/<from>/<to>.
  async getExport({ homey, params }: ApiArgs) {
    return runExport(homey, params);
  },

  // 0.4.3: the same, one part at a time (memory).
  async getExportPart({ homey, params }: ApiArgs) {
    return runExport(homey, params);
  },

  // 0.6.2: the report (tab Rapport): /report/list/all, /report/week/2026-W50,
  // /report/month/2026-12, /report/year/2026. Reads only the rows per day.
  // 0.7.7 (M178): /report/day/2026-12-10: also the quarters of that one day.
  async getReport({ homey, params }: ApiArgs): Promise<ReportAnswer> {
    const kind = text(params?.kind);
    const key = text(params?.key);
    const h = homey as unknown as {
      app: { error?(...args: unknown[]): void };
      manifest?: { version?: unknown };
      settings: { get(key: string): unknown };
      clock: { getTimezone(): string };
    };
    // 0.6.3: in the name too: the list and the drawings follow it.
    const weekStart = readWeekStart(h.settings.get(WEEK_START_KEY));
    return reports.run(`${kind}/${key}/${weekStart}`, () => {
      const grid = activeGrid(readRoles(h.settings.get(ROLES_KEY))).history;
      const { values } = readPlanSettings(h.settings.get(PLAN_SETTINGS_KEY));
      return reportAnswer(
        recorderHost(homey.app)?.storageHandle() ?? null,
        kind,
        key,
        {
          nowMs: Date.now(),
          timeZone: h.clock.getTimezone(),
          app: String(h.manifest?.version ?? ''),
          weekStart,
          capKwh: plannerConfig(values).battery.capKwh,
          gridKey: grid === null ? null : `${grid.deviceId}/${grid.capability}`,
          off: readEmsMode(h.settings.get(EMS_MODE_KEY)) === 'off',
          daySource: () =>
            (
              homey.app as { shadowService?: ShadowService | null }
            ).shadowService?.reportDaySource?.() ?? null,
        },
        error => h.app.error?.('Report failed:', error)
      );
    });
  },

  // 0.7.2: the back-up (`lib/backup/service.ts`): how it stands, and what the
  // user asks. Every answer comes at once, the work goes on behind it. The
  // file goes in parts, both ways: Homey takes no big requests.
  async getBackup({ homey }: ApiArgs): Promise<BackupView> {
    return backupOf(homey)?.view() ?? NO_BACKUP_YET;
  },

  async postBackup({ homey, body }: ApiArgs): Promise<BackupView> {
    return (await backupOf(homey)?.ask(body)) ?? NO_BACKUP_YET;
  },

  async getBackupPart({ homey, params }: ApiArgs): Promise<BackupPart> {
    const id = text(params?.id);
    return (
      (await backupOf(homey)?.part(id, Number(params?.at))) ?? {
        id,
        gone: true,
      }
    );
  },

  async postBackupPart({ homey, body }: ApiArgs): Promise<BackupGot> {
    return (
      (await backupOf(homey)?.put(body)) ?? {
        id: text((body as { id?: unknown } | null)?.id),
        got: null,
      }
    );
  },
};

/**
 * 0.4.11: every request of the settings page runs inside the memory
 * probe, so a request that raises the app's memory peak shows by name on
 * tab Systeem (the page opened on 12-12 18:55 cost 21 MB). 0.7.0: with the
 * time zone.
 */
module.exports = Object.fromEntries(
  Object.entries(handlers).map(([name, handler]) => [
    name,
    async (args: ApiArgs) =>
      withZone(
        await memProbe.runAsync(`pagina · ${name}`, () =>
          (handler as (a: ApiArgs) => Promise<unknown>)(args)
        ),
        zoneOf(args.homey)
      ),
  ])
);
