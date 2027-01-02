import { uptime } from 'node:os';
import Homey from 'homey';
import { appName } from './lib/app-name';
import { atStart, LIVE_BY_PAGE_KEY, startsPlain } from './lib/backup/change';
import { CORE, makeService } from './lib/backup/core';
import { folderOf } from './lib/backup/disk';
import type { Service, StartDid } from './lib/backup/inside';
import { OwnDevices, type PairedDevice } from './lib/backup/own';
import { liveByHandText } from './lib/backup/say';
import { BackupSide } from './lib/backup/side';
import { registerFlowCards } from './lib/homey/flow';
import { settingsFrom, type RawSettings } from './lib/homey/device-settings';
import { tileMode } from './lib/homey/ems-command';
import { SessionRegistry } from './lib/session-registry';
import { makeBreath, makeTidy, shrinkingCollect } from './lib/diag/breath';
import { DiagStore, type AppStartInfo } from './lib/diag/diag-store';
import {
  databaseProblems,
  parseAppStart,
  selfTestPassed,
  selfTestProblems,
  startNoticeReason,
  startNoticeText,
} from './lib/diag/start-notice';
import {
  liveOffReason,
  liveOffText,
  warningText,
} from './lib/diag/restart-text';
import { unexpected, type Begun, type Warning } from './lib/diag/restarts';
import { RestartWatch, type Proc } from './lib/homey/restart-watch';
import {
  formatSelfTestFailureLine,
  formatSelfTestLine,
  memoryNow,
  runSelfTest,
} from './lib/diag/self-test';
import {
  HomeyMemory,
  memHomeyId,
  MEM_HOMEY_URI,
  type MemHomey,
} from './lib/diag/mem-homey';
import { memProbe, memStepsIn, memStepText } from './lib/diag/mem-probe';
import {
  doneText,
  isBlip,
  isWaiting,
  resumeRun,
  waitingSince,
  watchStep,
  type RunDone,
  type WatchState,
} from './lib/ems/run-watch';
import type { GroupOverload } from './lib/ems/group-guard';
import { PLANNED_KEY } from './lib/ems/planned-runs';
import { AWAY_KEY, awayAt, awayDo, readAway } from './lib/ems/away';
import {
  AwayFlowLimit,
  AwayRun,
  flowLimitText,
  type AwayChange,
  type AwayDetails,
} from './lib/ems/away-run';
import { awayLang } from './lib/ems/away-text';
import { EmsFlows, type FlowHost } from './lib/homey/ems-flows';
import { messageEvent } from './lib/ems/message-event';
import { setTone, textLang, TONE_KEY } from './lib/ems/text-lang';
import { httpClient } from './lib/http-client';
import { describeError } from './lib/logger';
import { RecorderService, type StartReport } from './lib/recorder/service';
import { SELECTION_KEY } from './lib/recorder/selection';
import type { LiveNeed } from './lib/ems/live-needs';
import { formatDatabasePart } from './lib/recorder/start-line';
import { cellPowerNow } from './lib/recorder/cell-power';
import type { Scheduler } from './lib/session';
import { HomeyWebApi } from './lib/webapi/homey-web-api';
import {
  parseDevice,
  parseDevices,
  type DeviceSnapshot,
} from './lib/webapi/devices';
import { ShadowService } from './lib/ems/shadow';
import type { Tell } from './lib/ems/wording';
import type { LiveBattery } from './lib/ems/live';
import {
  BATTERIES_KEY,
  handleKey,
  matchHandle,
  type BatteryHandle,
} from './lib/ems/battery-set-read';
import {
  EMS_MODE_KEY,
  NO_OTHER_EMS_KEY,
  readEmsMode,
  SELF_MODE_KEY,
  type EmsMode,
  type LiveCommand,
} from './lib/ems/steer';
import { EMPTY_CHARGE_KEY } from './lib/ems/empty-charge';
import { SUN_HOLD_KEY } from './lib/ems/sun-hold';
import {
  SHAVE_HELP_KEY,
  SHAVE_KEY,
  SHAVE_W_KEY,
  shaveLimit,
} from './lib/ems/peak-shave';
import {
  LiveGate,
  SupportDesk,
  type SupportDevice,
} from './lib/homey/support-desk';
import { BATTERY_MODEL_KEY } from './lib/ems/battery-models';
import { SCHEDULE_KEY, withBase } from './lib/ems/schedule';
import { FEED_IN_KEY } from './lib/ems/feed-in';
import { SOLAR_LOCATION_KEY } from './lib/solar/location';
import { SOLAR_PLANES_KEY } from './lib/solar/planes';
import { keepOldDefaults, PLAN_SETTINGS_KEY } from './lib/ems/plan-settings';
import { PROFILE_KEY } from './lib/ems/profile-options';
import { fuseOpen } from './lib/ems/live-needs';
import { RESERVE_KEY, startReserve } from './lib/ems/reserve';
import { ranBefore } from './lib/ran-before';
import { SolarService } from './lib/solar/service';
import type { ReportKind } from './lib/report/period';
import type { ReportTokens } from './lib/report/text';
import {
  MESSAGE_KINDS,
  NOTIFY_KEY,
  readNotify,
  testMessageText,
  type MessageKind,
} from './lib/ems/messages';
import {
  APPLIANCES_KEY,
  readApplianceSettings,
  savingOnDearest,
  type ApplianceView,
} from './lib/ems/appliances';
import { LAMPS_KEY } from './lib/ems/lamps';
import { PEAK_NAMES_KEY } from './lib/ems/peak-names';
import { dayMeasured } from './lib/ems/day-view';
import { EVAL_KEY, EVAL_SOURCE, evaluationRows } from './lib/ems/evaluate-day';
import { EVAL_VERSION } from './lib/ems/evaluate';
import { measuredSolarKwh } from './lib/ems/pv-guard';
import { localTime } from './lib/ems/planner';
import { localDayStart } from './lib/db/time';
import { firstPageLevel, PAGE_LEVEL_KEY } from './lib/view/page-level';
import { withZone } from './lib/view/zone';
import {
  PAGE_QUIET_MS,
  PageChanges,
  RESERVE_CHANGE,
} from './lib/view/page-change';
import { readRoles, ROLES_KEY } from './lib/roles/roles';
import { withHouseSide } from './lib/roles/house-side';
import {
  appliancesWidgetShown,
  baseWidget,
  batteryWidget,
  energyWidget,
  costWidget,
  planWidget,
  pricesWidget,
  sunWidget,
  WIDGET_KINDS,
  widgetLang,
  type WidgetInput,
  type WidgetKind,
  type WidgetLang,
} from './lib/widgets/view';

// The shadow EMS (0.2.9): plans, steers nothing. false switches it off
// without other changes. 0.3.2: it reads only (the Power by the Hour data
// cards of 0.2.9–0.3.1 are gone).
const SHADOW_ENABLED = true;

/**
 * 0.7.2: where the back-up and the change to it have their files: beside the
 * database. A simulator puts another folder here, as for the others below.
 */
const FILES = { userdataDir: '/userdata' } as const;

/** 0.7.0: what a tap on the page can store that asks for a plan (planNow). */
const PLAN_KEYS: ReadonlySet<string> = new Set([
  SELF_MODE_KEY,
  SUN_HOLD_KEY,
  EMPTY_CHARGE_KEY,
  SHAVE_KEY,
  SHAVE_W_KEY,
  SHAVE_HELP_KEY,
  SCHEDULE_KEY,
  FEED_IN_KEY,
  APPLIANCES_KEY,
  LAMPS_KEY,
  PEAK_NAMES_KEY,
  ROLES_KEY,
  PROFILE_KEY,
  PLANNED_KEY,
  RESERVE_CHANGE,
]);

export default class AeccApp extends Homey.App {
  // 0.6.7: which batteries were tested with this app, and the tick that
  // Live asks for with any other. As the two below: a device may reach for
  // it before onInit has run.
  public readonly supportDesk = new SupportDesk({
    settings: () => this.homey.settings,
    devices: () =>
      (
        this.homey as unknown as {
          drivers: { getDriver(id: string): { getDevices(): unknown[] } };
        }
      ).drivers
        .getDriver('battery')
        .getDevices() as SupportDevice[],
    inUse: () => this.shadowService?.batteryInUse() ?? { id: null, stack: 1 },
    // 0.7.2: the fuse box, the grid meter and the rest (`live-needs.ts`).
    needs: () => this.liveNeeds(),
    language: () => textLang(this.language()),
    appVersion: () => this.appVersion(),
    now: () => Date.now(),
    error: (what, error) => this.error(what, describeError(error)),
  });
  private liveGate = new LiveGate('shadow');
  // 0.7.2: how the run before this one ended, and what Homey says before it
  // stops an app (`lib/diag/restarts.ts`).
  private readonly restarts = new RestartWatch({
    userdataDir: '/userdata',
    settings: () => this.homey.settings,
    now: () => Date.now(),
    uptimeS: () => uptime(),
    proc: process as unknown as Proc,
    later: (fn, ms) => this.homey.setTimeout(fn, ms),
    warned: (w, last) => this.homeyWarned(w, last),
    error: (what, error) => this.error(what, describeError(error)),
  });

  // A field initialiser, not an onInit assignment: a device's onInit may
  // reach for this before the app's own onInit has run, and the registry is
  // the one thing it cannot do without.
  public readonly sessions = new SessionRegistry();

  // Same reason. Diagnostics for the settings page (tab Data); the getter
  // defers to this.homey.settings until the first actual read or write.
  public readonly diag = new DiagStore(() => this.homey.settings);

  // Database + recorder (0.2.0); null until onInit has started it. The
  // settings page reaches it through api.ts, battery devices for their
  // register changes.
  public recorderService: RecorderService | null = null;
  // EMS in shadow (0.2.9); null until onInit started it.
  public shadowService: ShadowService | null = null;
  // Own solar forecast (0.3.1): Open-Meteo, learned from the own meter.
  public solarService: SolarService | null = null;
  private webApi: HomeyWebApi | null = null;
  // 0.6.3: this app's memory as Homey measures it, for tab Systeem.
  private readonly homeyMem = new HomeyMemory({
    read: resolution =>
      this.getWebApi().getInsightEntries(
        MEM_HOMEY_URI,
        memHomeyId(String(this.homey.manifest.id)),
        resolution
      ),
    now: () => Date.now(),
    log: text => this.log(text),
  });
  // 0.4.16: per device that can wait, its run so far.
  private readonly runWatch = new Map<string, WatchState>();
  /** 0.4.27: when it began after this start of the app (ms). */
  private watchingSince: number | null = null;
  // 0.4.27: per device that can wait, since when its plug
  // shows a machine waiting for its delayed start, and its last run's end.
  private readonly waitWatch = new Map<
    string,
    { since: number | null; endMs: number | null }
  >();

  // 0.7.0: what the page changes, a tap at a time (POST /page/change).
  readonly pageChanges = new PageChanges({
    settings: () => this.homey.settings,
    now: () => Date.now(),
    changed: (key, value) => {
      if (key === RESERVE_CHANGE) this.planSoon(key);
      if (key === ROLES_KEY) {
        const { current } = value as { current: unknown };
        this.recorderService?.noteEvent(
          'roles',
          'sources with roles saved',
          current
        );
      }
    },
  });
  // 0.7.2: the back-up of the app (M177). `backup`: what the page asks; the
  // side: what changes over at a start, and what the app does after it.
  public backup: Service | null = null;
  private backupSide: BackupSide | null = null;

  /** What was tapped while the plan waits (`planSoon`). */
  private readonly pageKeys = new Set<string>();
  private pageTimer: NodeJS.Timeout | null = null;

  async onInit(): Promise<void> {
    // 0.7.2 [S]: before anything else: a back-up that waits for this start, or
    // the way back (`lib/backup/change.ts`). Without one the app goes straight
    // on, as it always did.
    const change = {
      settings: this.homey.settings,
      dir: FILES.userdataDir,
      now: () => Date.now(),
      core: CORE,
      log: (...args: unknown[]) => this.log('[backup]', ...args),
      error: (...args: unknown[]) => this.error('[backup]', ...args),
    };
    const did = startsPlain(change) ? 'nothing' : await atStart(change);
    this.backupSide = this.makeSide(did);
    const appVersion = this.appVersion();
    const previousStart = this.previousAppStart();
    // 0.7.2: before the app writes anything itself, and before the first plan.
    this.keepReserve();
    // 0.7.2: unless the app was stopped too often: before anything runs.
    const begun = this.beginRun(appVersion);
    // 0.6.7: Live that was on stays on, whatever battery it is.
    const mode = readEmsMode(this.homey.settings.get(EMS_MODE_KEY));
    // [S] Nor can it be on while a back-up that was put back is on trial.
    const asked =
      mode === 'live' &&
      (did === 'trial' || this.askedAway(begun, previousStart));
    this.liveGate = new LiveGate(asked ? 'shadow' : mode);
    this.recordAppStart(appVersion);
    this.keepPlanDefaults(previousStart);
    this.startPageLevel(previousStart);

    registerFlowCards(this.homey, {
      logger: {
        log: (...args: unknown[]) => this.log(...args),
        error: (...args: unknown[]) => this.error(...args),
      },
    });
    try {
      // 0.6.10: the tone of the messages, before the first text is made.
      setTone(this.homey.settings.get(TONE_KEY));
      if (begun?.stopLive) {
        const lang = textLang(this.language());
        void this.message('problem', liveOffText(begun.count, begun.how, lang));
        this.fireFellBack(liveOffReason(lang));
      }
      if (asked && this.liveRefused()) this.keepMode();
      this.homey.settings.on('set', (key: string) => {
        // Only words: the plan stays, it is explained again.
        if (key === TONE_KEY && setTone(this.homey.settings.get(TONE_KEY))) {
          this.shadowService?.toneChanged();
        }
        this.diag.handleSettingSet(key);
        // 0.6.4: what is changed by hand after a replacement stays so.
        this.recorderService?.settingChanged(key);
        if (key === SOLAR_PLANES_KEY || key === SOLAR_LOCATION_KEY) {
          this.solarService?.kick();
        }
        // 0.6.7: Live for a battery that was never tested asks for a tick
        // first; without it the switch goes back before anything runs.
        if (key === EMS_MODE_KEY) {
          if (this.liveRefused()) return;
          this.keepMode();
          this.liveChosen();
        }
        // 0.6.7: the model belongs to the battery it was chosen for.
        if (key === BATTERY_MODEL_KEY) void this.supportDesk.modelChosen();
        // 0.7.0: a tap on the page waits for the next one; not the promise
        // that nothing else steers, the app may have to stop without it.
        if (this.pageChanges.fromPage(key) && key !== NO_OTHER_EMS_KEY) {
          this.planSoon(key);
        } else this.planNow(key);
        // 0.4.27: other ticks: the history of the new values now.
        if (key === SELECTION_KEY) this.recorderService?.backfillAgain();
      });
    } catch (error) {
      this.error('Could not listen to settings changes:', describeError(error));
    }
    this.log(`${appName('en')} ${appVersion ?? ''} initialised`);
    // 0.4.11: a task that raised the memory peak goes to the app log
    // and, once the database runs, to its events (tab Systeem, export).
    memProbe.onStep(step => {
      const text = memStepText(step);
      this.log(`memory: ${text}`);
      this.recorderService?.noteEvent('mem', text, step);
    });
    const selfTest = await memProbe.runAsync('start · zelftest', () =>
      this.runSelfTest(appVersion)
    );
    const database = await memProbe.runAsync('start · database', () =>
      this.startDatabase(appVersion)
    );
    // 0.7.2: how the run before this one ended (tab Systeem, export).
    if (begun && begun.how !== 'first') {
      this.recorderService?.noteEvent('app_end', `ended by: ${begun.how}`, {
        count: begun.count,
        ...(begun.stopLive ? { live: 'off' } : {}),
      });
    }
    memProbe.run('start · plan en zon', () => this.startShadow());
    if (begun && unexpected(begun.how)) this.shadowService?.handBackSoon();
    this.startBackup();
    this.startGc();
    this.startRunWatch();
    this.registerEmsFlowCards();
    // One line for the whole start: self test and database. Always in the
    // app log; on the timeline only when it says something (0.2.8).
    const language = this.language();
    const dbPart = formatDatabasePart(
      database.report,
      language,
      database.failure
    );
    const line = `${selfTest.line} · ${dbPart}`;
    const reason = startNoticeReason({
      previous: previousStart,
      appVersion,
      selfTestOk: selfTest.ok,
      database: database.report,
      databaseFailure: database.failure,
    });
    if (reason === null) {
      this.log(`start (restart, same version; no timeline line): ${line}`);
      return;
    }
    // 0.3.7: the technical line in the log, plain words on the timeline.
    this.log(`start (${reason}): ${line}`);
    // 0.4.6: as a message of the kind 'start' (tab Meldingen).
    await this.message(
      'start',
      startNoticeText({
        reason,
        previous: previousStart,
        appVersion,
        devices: database.report?.webApi.devices ?? null,
        batteries: this.liveBatteries().length,
        problems: [
          ...selfTest.problems,
          ...databaseProblems(database.report, database.failure, language),
        ],
        language,
      })
    );
  }

  /**
   * 0.7.2: how did the run before this one end? After three stops in a day
   * that nobody asked for Live goes off here, so the first plan run hands the
   * battery back. Listens from now on to the end of this one, and to what
   * Homey says before it stops an app. Never throws: without it the app
   * starts as it did.
   */
  private beginRun(appVersion: string | null): Begun | null {
    try {
      const { settings } = this.homey;
      const live = readEmsMode(settings.get(EMS_MODE_KEY)) === 'live';
      const begun = this.restarts.begin(appVersion, live);
      this.restarts.listen();
      const homey = this.homey as unknown as {
        on?(event: string, fn: (...args: unknown[]) => void): unknown;
      };
      homey.on?.('unload', () => this.restarts.stopping());
      homey.on?.('memwarn', (...a) => this.restarts.warning('memory', a));
      homey.on?.('cpuwarn', (...a) => this.restarts.warning('cpu', a));
      if (begun === null) return null;
      this.log(`the run before this one ended by: ${begun.how}`);
      if (begun.stopLive) settings.set(EMS_MODE_KEY, 'shadow');
      return begun;
    } catch (error) {
      this.error('Restart watch did not start:', describeError(error));
      return null;
    }
  }

  /**
   * 0.7.2: Live was only switched on while the app did not run: by a page that
   * was open during an update, say. Then nobody asked what Live has to know. Two
   * things have to be sure, for Live that was on stays on: the run before this
   * one was not in Live, and an answer about the fuse box is missing. Whoever
   * got past the gate has given that; whoever was on Live before there was a
   * gate was on Live in the run before this one.
   */
  private askedAway(
    begun: Begun | null,
    previous: AppStartInfo | null
  ): boolean {
    return (
      begun?.last?.live === false &&
      // An older version ran since: that one kept nothing of it.
      begun.last.version === (previous?.appVersion ?? null) &&
      fuseOpen(key => this.homey.settings.get(key) as unknown)
    );
  }

  /** 0.7.2: for the next start: is this run in Live? Never throws. */
  private keepMode(): void {
    try {
      const mode = readEmsMode(this.homey.settings.get(EMS_MODE_KEY));
      this.restarts.mode(mode === 'live');
    } catch (error) {
      this.error('Mode not kept for the next start:', describeError(error));
    }
  }

  /**
   * 0.7.2: Homey says that the app uses too much memory or processor time.
   * Written down, and told once a day when Homey is about to stop it while it
   * steers. The battery keeps its order: that it comes in ordinary use as well
   * cannot be ruled out (`restart-watch.ts`).
   */
  private homeyWarned(w: Warning, last: boolean): void {
    // 0.7.2: a back-up that is being made goes slower, or stops.
    this.backup?.warned(w.kind, w.count);
    const text = `Homey warns: ${w.kind} (${w.count ?? '?'} of ${w.limit ?? '?'})`;
    this.log(text);
    // They may come every few seconds: one a minute, and the last ones.
    if (last || w.atMs - (this.warnNoted[w.kind] ?? 0) >= 60_000) {
      this.warnNoted[w.kind] = w.atMs;
      this.recorderService?.noteEvent('homey_warn', text, w);
    }
    if (!last || readEmsMode(this.homey.settings.get(EMS_MODE_KEY)) !== 'live')
      return;
    if (!this.restarts.tell()) return;
    void this.message(
      'problem',
      warningText(w.kind, textLang(this.language()))
    );
  }

  /** 0.7.2: when such a warning was last kept, per kind (ms). */
  private readonly warnNoted: Partial<Record<Warning['kind'], number>> = {};

  /** 0.7.2: for GET /recorder/status (tab Systeem). */
  restartsView(): ReturnType<RestartWatch['view']> {
    return this.restarts.view();
  }

  // --- 0.7.2: the back-up, and the change at a start (lib/backup) -------------

  /**
   * 0.7.2: what is still open before Live can be switched on, for the question
   * of Live, the flow card and GET /ems/shadow: the trial after a back-up was
   * put back [S], and what the plan service asks. Null: it is not there yet.
   */
  liveNeeds(): LiveNeed[] | null {
    if (this.shadowService === null) return null;
    return [
      ...(this.backupSide?.needs?.() ?? []),
      ...(this.shadowService.liveNeeds?.() ?? []),
    ];
  }

  /** The running app beside that change; it only acts once it is asked. */
  private makeSide(did: StartDid): BackupSide {
    const { settings } = this.homey;
    return new BackupSide({
      storage: () => this.recorderService?.storageHandle() ?? null,
      disk: folderOf(FILES.userdataDir),
      settings,
      now: () => Date.now(),
      zone: () => this.timeZone(),
      lang: () => textLang(this.language()),
      core: CORE,
      did,
      own: new OwnDevices({
        devices: kind =>
          (
            this.homey as unknown as {
              drivers: { getDriver(id: string): { getDevices(): unknown[] } };
            }
          ).drivers
            .getDriver(kind)
            .getDevices() as PairedDevice[],
        listed: () => this.getWebApi().getDevices(),
        inUse: () => this.shadowService?.batteryInUse().id ?? null,
        now: () => Date.now(),
        error: (...args: unknown[]) => this.error('[backup]', ...args),
      }),
      holds: () => this.shadowService?.liveHolds() === true,
      other: () =>
        this.shadowService?.otherSteers() === true ||
        settings.get(NO_OTHER_EMS_KEY) === false,
      runs: () => {
        const minute = this.recorderService?.recorderBrief();
        const plan = this.shadowService?.status();
        return {
          minuteMs: minute?.lastGoodTs ? minute.lastGoodTs * 1000 : null,
          recording: minute?.enabled !== false,
          ranMs: plan?.lastRunAt ?? null,
          plan: (plan?.plan?.rows.length ?? 0) > 0 && plan?.lastError === null,
          code: plan?.errorCode ?? null,
          off: readEmsMode(settings.get(EMS_MODE_KEY)) === 'off',
        };
      },
      gone: () =>
        (this.shadowService?.status().staleDevices ?? []).filter(
          d => d.why === 'gone'
        ),
      message: (kind, text) => this.message(kind, text),
      log: (...args: unknown[]) => this.log('[backup]', ...args),
      error: (...args: unknown[]) => this.error('[backup]', ...args),
    });
  }

  /** Once the database is open and the plan runs. Never throws. */
  private startBackup(): void {
    try {
      const side = this.backupSide!;
      const sqlite = folderOf(FILES.userdataDir) !== null;
      side.begin();
      this.homey.setInterval(() => void side.minute(), 60_000);
      this.backup = makeService({
        // Null: this Homey has no SQLite. Undefined: it is not open (yet).
        storage: () =>
          sqlite ? (this.recorderService?.storageHandle() ?? undefined) : null,
        settings: this.homey.settings,
        dir: FILES.userdataDir,
        now: () => Date.now(),
        zone: () => this.timeZone(),
        version: () => this.appVersion() ?? '',
        homeyId: async () => this.homey.cloud.getHomeyId(),
        deviceIds: async () =>
          new Set(
            parseDevices(await this.getWebApi().getDevices()).map(d => d.id)
          ),
        side,
        later: (fn, ms) => this.homey.setTimeout(fn, ms),
        noteEvent: (text, data) =>
          this.recorderService?.noteEvent('backup', text, data),
        log: (...args: unknown[]) => this.log('[backup]', ...args),
        error: (...args: unknown[]) => this.error('[backup]', ...args),
      });
    } catch (error) {
      this.error('The back-up did not start:', describeError(error));
    }
  }

  /**
   * [S] After a back-up was put back, or after going back, the first Live is
   * by hand: until then the flow card says no.
   */
  private liveByHand(mode: EmsMode): string | null {
    const { settings } = this.homey;
    return mode === 'live' &&
      readEmsMode(settings.get(EMS_MODE_KEY)) !== 'live' &&
      settings.get(LIVE_BY_PAGE_KEY) === true
      ? liveByHandText(textLang(this.language()))
      : null;
  }

  /** The mode is set and stays so: with Live by hand the card works again. */
  private liveChosen(): void {
    const { settings } = this.homey;
    if (
      readEmsMode(settings.get(EMS_MODE_KEY)) === 'live' &&
      settings.get(LIVE_BY_PAGE_KEY) === true
    ) {
      settings.unset(LIVE_BY_PAGE_KEY);
    }
  }

  /** What the plan does with a setting that was stored. */
  private planNow(key: string): void {
    // 0.4.0: the EMS main switch acts within a second.
    if (
      key === EMS_MODE_KEY ||
      key === SELF_MODE_KEY ||
      key === NO_OTHER_EMS_KEY ||
      // 0.6.7: store the sun while holding, on or off.
      key === SUN_HOLD_KEY ||
      // 0.6.9: charge an empty battery a little, on or off.
      key === EMPTY_CHARGE_KEY ||
      // Peak shaving: on or off, and its limit.
      key === SHAVE_KEY ||
      key === SHAVE_W_KEY ||
      key === SHAVE_HELP_KEY ||
      key === SCHEDULE_KEY ||
      // 0.4.27: the supplier whose feed-in rule counts.
      key === FEED_IN_KEY
    ) {
      this.shadowService?.kick();
    }
    // 0.4.7: the plugs' roles changed: learn them again.
    if (key === APPLIANCES_KEY || key === LAMPS_KEY) {
      this.shadowService?.resetAppliances();
      this.shadowService?.kick();
    }
    if (key === PEAK_NAMES_KEY) this.shadowService?.peakNamesChanged();
    // 0.6.4: another meter or battery plug: a new plan with it now.
    if (key === ROLES_KEY) this.shadowService?.kick();
    // 0.5.6: which batteries the app uses: a new plan at once.
    if (key === BATTERIES_KEY) this.shadowService?.kick();
    // 0.5.6: the switch "Slim verbruiksprofiel": a new plan now.
    if (key === PROFILE_KEY) this.shadowService?.kick();
    // 0.4.27: "Ik zet hem klaar voor …" on tab Apparaten.
    if (key === PLANNED_KEY) this.shadowService?.plannedChanged();
    // 0.5.6: Not at home went on or off, or its options changed.
    if (key === AWAY_KEY) this.shadowService?.awayChanged();
    // 0.7.0: the reserve of tab Sturing, as the button on Vandaag does.
    if (key === RESERVE_CHANGE) this.shadowService?.kick();
  }

  /**
   * 0.7.0: one tap on the page saves (`lib/view/page-change.ts`). Until
   * 0.6.11 a sheet was saved in one go, with one plan run after it. Now the
   * run waits until nothing was tapped for a while: ten taps are one run,
   * and a tap that is taken back in time never reaches the battery. What was
   * chosen shows at once.
   */
  private planSoon(key: string): void {
    if (!PLAN_KEYS.has(key)) return;
    this.shadowService?.settingShown();
    this.pageKeys.add(key);
    if (this.pageTimer !== null) this.homey.clearTimeout(this.pageTimer);
    this.pageTimer = this.homey.setTimeout(() => {
      this.pageTimer = null;
      const keys = [...this.pageKeys];
      this.pageKeys.clear();
      for (const k of keys) this.planNow(k);
    }, PAGE_QUIET_MS);
  }

  // The EMS in shadow (0.2.9): plans every 5 minutes, steers nothing.
  // Never throws; a failed run shows on the Data page.
  private startShadow(): void {
    if (!SHADOW_ENABLED) {
      this.log('EMS shadow off in this build');
      return;
    }
    try {
      const solar = new SolarService({
        language: () => this.language(), // 0.6.7: the notes and the source
        settings: () => this.homey.settings,
        storage: () => this.recorderService?.storageHandle() ?? null,
        location: () => this.location(),
        // 0.4.27: not to learn from panels on a full battery.
        battery: () => {
          const st = this.shadowService?.status();
          const id = st?.sources?.batteryId;
          return id
            ? {
                socKey: `${id}/measure_battery`,
                maxSocPct: st?.last?.max ?? 100,
              }
            : null;
        },
        // 0.5.6: day temperatures for the consumption profile, while
        // the switch "Slim verbruiksprofiel" is on (on unless switched off).
        tempLog: () =>
          (
            this.homey.settings.get('profileOptions') as {
              smart?: unknown;
            } | null
          )?.smart !== false,
        fetch: httpClient.fetch,
        timeZone: () => this.timeZone(),
        now: () => Date.now(),
        setTimeout: (fn, ms) => this.homey.setTimeout(fn, ms),
        clearTimeout: handle =>
          this.homey.clearTimeout(handle as NodeJS.Timeout),
        log: (...args: unknown[]) => this.log('[solar]', ...args),
        error: (...args: unknown[]) => this.error('[solar]', ...args),
      });
      this.solarService = solar;
      solar.start();
    } catch (error) {
      this.error('Solar forecast did not start:', describeError(error));
    }
    try {
      const shadow = new ShadowService({
        settings: () => this.homey.settings,
        storage: () => this.recorderService?.storageHandle() ?? null,
        devices: async () => {
          const devices = parseDevices(await this.getWebApi().getDevices());
          // 0.7.1: a battery that was paired since is recorded from now on.
          this.recorderService?.seeDevices(devices);
          return this.withOwnValues(devices);
        },
        energy: () => this.getWebApi(),
        solar: () => this.solarService,
        timeZone: () => this.timeZone(),
        now: () => Date.now(),
        setTimeout: (fn, ms) => this.homey.setTimeout(fn, ms),
        clearTimeout: handle =>
          this.homey.clearTimeout(handle as NodeJS.Timeout),
        // 0.5.6: room between the heavy hourly steps of a plan run.
        breath: makeBreath({
          wait: ms =>
            new Promise<void>(resolve => {
              this.homey.setTimeout(() => resolve(), ms);
            }),
          collect: shrinkingCollect(),
        }),
        log: (...args: unknown[]) => this.log('[ems]', ...args),
        error: (...args: unknown[]) => this.error('[ems]', ...args),
        // 0.4.0: live steering through the app's own battery device.
        battery: () => this.liveBattery(),
        // 0.5.6: all of them, to find the one the plan reads.
        batteries: () => this.liveBatteries(),
        // 0.7.1: null for a device Homey has no longer for this app, or
        // that answer would break off the check of every minute.
        device: async id => {
          const device = parseDevice(await this.getWebApi().findDevice(id));
          return device && this.withOwnValues([device])[0]!;
        },
        // 0.7.2: gone, or only not shared with this app: for the words.
        sight: () => this.recorderService?.sight ?? null,
        notify: text => this.notify(text),
        // 0.4.6: per kind, as chosen on the tab Meldingen.
        message: (kind, text, mark) => this.message(kind, text, mark),
        fellBack: reason => this.fireFellBack(reason),
        // 0.4.7: "a good moment for … begins".
        applianceGood: (view, text) => this.fireApplianceGood(view, text),
        // 0.4.17: the flow card "the group of the battery is overloaded".
        groupOverload: o => this.fireGroupOverload(o),
        // Peak shaving: "the house goes over the limit".
        houseOver: (watts, limit) => this.fireHouseOver(watts, limit),
        // 0.7.7: the flow cards that look at the plan and at yesterday.
        ran: () => this.flows.ran(),
        dayReady: (day, text) => this.flows.dayReady(day, text),
        // 0.4.24: the plan reckons with a run in progress.
        running: id => this.runningNow(id),
        // 0.4.27: and with one waiting for its delayed start.
        waiting: id => this.waitingNow(id),
        // 0.5.6: the flow cards "Not at home went on / off".
        awayChanged: change => this.fireAway(change),
        // 0.6.2: the flow card "a report is ready", and the timeline.
        reportReady: (kind, tokens, timeline) =>
          this.fireReportReady(kind, tokens, timeline),
        language: () => this.language(),
        platform: () => this.homey.platformVersion,
      });
      this.shadowService = shadow;
      shadow.start();
    } catch (error) {
      this.error('EMS shadow did not start:', describeError(error));
    }
  }

  /**
   * 0.4.9 (owner, 12-12: still ± 146 MB): Homey apps may call
   * `globalThis.gc()` (SDK issue 371). Every 2 minutes a full collection
   * gives back what the plan runs, the page and the widgets left behind,
   * instead of letting the heap grow towards Homey's limit.
   *
   * 0.6.3: the stronger collection, that also gives back the room the young
   * objects grew into. On the Node of today's Homey it saves little; on
   * Node 26 a plain `gc()` kept 45 MB more (measured on a pc), so this is
   * for a Homey with a newer Node. Not during a plan run or the check of the
   * group, the two that steer the battery (`breath.ts` makeTidy).
   */
  private startGc(): void {
    const collect = shrinkingCollect();
    this.log(`memory: gc ${collect ? 'available' : 'not available'}`);
    if (collect === null) return;
    const tidy = makeTidy({
      collect,
      busy: () => memProbe.isRunning('planrun', 'groep bewaken'),
      later: (fn, ms) => this.homey.setTimeout(fn, ms),
    });
    this.homey.setInterval(tidy, 2 * 60_000);
  }

  /** 0.6.3: for GET /recorder/status (tab Systeem). Never throws. */
  homeyMemory(): Promise<MemHomey | null> {
    return this.homeyMem.get();
  }

  /**
   * 0.4.16: once a minute the plugs of the devices that can wait
   * (role 'shift'): when a run is done, the message of kind 'done' and the
   * flow card "A run of … is done" (`run-watch.ts`). Reads only.
   */
  private startRunWatch(): void {
    this.homey.setInterval(() => {
      memProbe.run('beurten volgen', () => this.watchRuns());
      // 0.4.17: the group of the battery, also in shadow.
      const shadow = this.shadowService;
      const recorder = this.recorderService;
      if (shadow !== null) {
        void memProbe.runAsync('groep bewaken', () =>
          shadow.groupMinute(key =>
            recorder === null ? undefined : recorder.currentOrUnknown(key)
          )
        );
      }
    }, 60_000);
  }

  private watchRuns(): void {
    try {
      const recorder = this.recorderService;
      if (recorder === null) return;
      const now = Date.now();
      const views = this.shadowService?.status().appliances ?? [];
      const shift = new Set<string>();
      if (views.length > 0) this.watchingSince ??= now;
      for (const v of views) {
        if (v.role !== 'shift') continue;
        shift.add(v.id);
        const w = recorder.currentValue(`${v.id}/measure_power`, now);
        // 0.4.27: a run in progress at a restart of the app goes on.
        const from = resumeRun(
          this.runWatch.get(v.id),
          v.learn?.last ?? null,
          w,
          now,
          now - (this.watchingSince ?? now)
        );
        const r = watchStep(from, w, now);
        this.runWatch.set(v.id, r.state);
        this.flows.watch(v, r.state, this.watchingSince ?? now); // 0.7.7
        const prev = this.waitWatch.get(v.id);
        const endMs = r.done?.endMs ?? prev?.endMs ?? null;
        this.waitWatch.set(v.id, {
          since: waitingSince(
            prev?.since ?? null,
            w,
            now,
            endMs,
            v.learn?.idleW ?? null,
            r.state.lastMs
          ),
          endMs,
        });
        if (r.done) {
          // 0.5.8: in Homey's language.
          const { done } = r;
          const say = (tell?: Tell): string =>
            doneText(v.name, done, awayLang(this.language()), tell);
          const text = this.shadowService?.words.message(say) ?? say();
          this.log(`run done: ${text}`);
          void this.message('done', text);
          this.fireApplianceDone(v, text, r.done);
        }
      }
      for (const id of [...this.runWatch.keys()]) {
        if (shift.has(id)) continue;
        this.runWatch.delete(id);
        this.waitWatch.delete(id);
      }
    } catch (error) {
      this.error('Run watch failed:', describeError(error));
    }
  }

  /**
   * 0.4.18 (owner, 13-12: the advice of a washing machine that is running):
   * a run in progress of a device that can wait, from the run watch.
   */
  runningNow(id: string): { sinceMs: number; kwh: number } | null {
    const s = this.runWatch.get(id);
    if (!s || !s.on || s.startMs === null || isBlip(s)) return null;
    return { sinceMs: s.startMs, kwh: Math.round(s.kwh * 100) / 100 };
  }

  /**
   * 0.4.27: a device whose plug shows that it waits for its
   * delayed start, and since when.
   */
  waitingNow(id: string): { sinceMs: number } | null {
    const since = this.waitWatch.get(id)?.since ?? null;
    return since !== null && isWaiting(since, Date.now())
      ? { sinceMs: since }
      : null;
  }

  private fireGroupOverload(o: GroupOverload): void {
    try {
      const flow = (
        this.homey as unknown as {
          flow: {
            getTriggerCard(id: string): {
              trigger(tokens: Record<string, unknown>): Promise<unknown>;
            };
          };
        }
      ).flow;
      void flow
        .getTriggerCard('group_overload')
        .trigger({
          amps: o.amps,
          watts: o.watts,
          battery_watts: o.batteryW,
          devices: o.devices,
          text: o.text,
        })
        .catch((error: unknown) =>
          this.error('Group trigger failed:', describeError(error))
        );
    } catch (error) {
      this.error('Group trigger failed:', describeError(error));
    }
  }

  private fireHouseOver(watts: number, limit: number): void {
    try {
      const flow = (
        this.homey as unknown as {
          flow: {
            getTriggerCard(id: string): {
              trigger(tokens: Record<string, unknown>): Promise<unknown>;
            };
          };
        }
      ).flow;
      void flow
        .getTriggerCard('shave_house_over')
        .trigger({ watts, limit })
        .catch((error: unknown) =>
          this.error('House over the limit:', describeError(error))
        );
    } catch (error) {
      this.error('House over the limit:', describeError(error));
    }
  }

  private fireApplianceDone(
    view: ApplianceView,
    text: string,
    done: RunDone
  ): void {
    try {
      const flow = (
        this.homey as unknown as {
          flow: {
            getTriggerCard(id: string): {
              trigger(
                tokens: Record<string, unknown>,
                state: Record<string, unknown>
              ): Promise<unknown>;
            };
          };
        }
      ).flow;
      void flow
        .getTriggerCard('appliance_done')
        .trigger(
          { device: view.name, text, kwh: done.kwh, minutes: done.minutes },
          { id: view.id }
        )
        .catch((error: unknown) =>
          this.error('Run done trigger failed:', describeError(error))
        );
    } catch (error) {
      this.error('Run done trigger failed:', describeError(error));
    }
  }

  /** 0.6.2: called after a plan run; never throws. */
  private fireReportReady(
    kind: ReportKind,
    tokens: ReportTokens,
    timeline: boolean
  ): void {
    this.log(`report ready (${kind}): ${tokens.text}`);
    if (timeline) void this.notify(tokens.text);
    try {
      const flow = (
        this.homey as unknown as {
          flow: {
            getTriggerCard(id: string): {
              trigger(
                tokens: Record<string, unknown>,
                state: Record<string, unknown>
              ): Promise<unknown>;
            };
          };
        }
      ).flow;
      void flow
        .getTriggerCard('report_ready')
        .trigger(tokens, { kind })
        .catch((error: unknown) =>
          this.error('Report trigger failed:', describeError(error))
        );
    } catch (error) {
      this.error('Report trigger failed:', describeError(error));
    }
  }

  /**
   * 0.4.8: a default of tab Instellingen changed (discharge 1 100 → 800 W).
   * An install that ran before keeps the old value: written in once.
   */
  private keepPlanDefaults(previous: AppStartInfo | null): void {
    const KEY = 'planDefaultsV';
    try {
      if (this.homey.settings.get(KEY) === 2) return;
      if (previous !== null) {
        const next = keepOldDefaults(
          this.homey.settings.get(PLAN_SETTINGS_KEY)
        );
        if (next !== null) this.homey.settings.set(PLAN_SETTINGS_KEY, next);
      }
      this.homey.settings.set(KEY, 2);
    } catch (error) {
      this.error('Plan defaults not kept:', describeError(error));
    }
  }

  /**
   * 0.7.2: the backup reserve as a stored number: who had the app keeps the
   * 30 % it counted with, a new installation begins with 0 % and a question
   * (`startReserve`). What fails here leaves the 30 % of "nothing stored".
   */
  private keepReserve(): void {
    try {
      const { settings } = this.homey;
      const get = (key: string): unknown => settings.get(key);
      const w = startReserve(
        get(PLAN_SETTINGS_KEY),
        get(RESERVE_KEY),
        ranBefore(get),
        Date.now()
      );
      if (w === null) return;
      if (w.kept !== undefined) settings.set(RESERVE_KEY, w.kept);
      settings.set(PLAN_SETTINGS_KEY, w.plan);
    } catch (error) {
      this.error('Backup reserve not kept:', describeError(error));
    }
  }

  /** 0.7.0: a new installation begins with the page on Eenvoudig. */
  private startPageLevel(previous: AppStartInfo | null): void {
    try {
      const level = firstPageLevel(
        this.homey.settings.get(PAGE_LEVEL_KEY),
        previous !== null
      );
      if (level !== null) this.homey.settings.set(PAGE_LEVEL_KEY, level);
    } catch (error) {
      this.error('Page level not kept:', describeError(error));
    }
  }

  private previousAppStart(): AppStartInfo | null {
    try {
      return parseAppStart(this.diag.appStartRaw());
    } catch {
      return null;
    }
  }

  private scheduler(): Scheduler {
    return {
      setTimeout: (handler, ms) => this.homey.setTimeout(handler, ms),
      clearTimeout: handle => this.homey.clearTimeout(handle as NodeJS.Timeout),
      now: () => Date.now(),
    };
  }

  // Read-only client for other devices. Built on first use; the
  // token it gets stays in memory.
  private getWebApi(): HomeyWebApi {
    if (this.webApi === null) {
      this.webApi = new HomeyWebApi({
        getLocalUrl: () => this.homey.api.getLocalUrl(),
        getOwnerApiToken: () => this.homey.api.getOwnerApiToken(),
        getHomeyId: () => this.homey.cloud.getHomeyId(),
      });
    }
    return this.webApi;
  }

  // Homey's location for the solar forecast (permission
  // homey:manager:geolocation). The solar service rounds it to ± 1 km
  // before it leaves Homey and never logs it.
  private location(): { lat: number; lon: number } | null {
    try {
      const lat = this.homey.geolocation.getLatitude();
      const lon = this.homey.geolocation.getLongitude();
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      if (lat === 0 && lon === 0) return null;
      return { lat, lon };
    } catch {
      return null;
    }
  }

  private timeZone(): string {
    try {
      return this.homey.clock.getTimezone();
    } catch {
      return 'UTC';
    }
  }

  // Database and recorder. Never throws: a failure is reported on the
  // timeline and the Data page, and the battery devices run on regardless.
  private async startDatabase(
    appVersion: string | null
  ): Promise<{ report: StartReport | null; failure: string | null }> {
    try {
      const service = new RecorderService({
        userdataDir: '/userdata',
        settings: () => this.homey.settings,
        webApi: () => this.getWebApi(),
        scheduler: this.scheduler(),
        timeZone: () => this.timeZone(),
        memory: () => memoryNow(),
        // 0.6.7: with the names of the tasks in the language of Homey.
        memSteps: () => memStepsIn(memProbe.steps(), textLang(this.language())),
        // 0.4.27: from the readings the app has already; no extra
        // contact with the battery.
        cells: () => cellPowerNow(this.sessions.snapshots(), Date.now()),
        ownValues: device => this.withOwnValues([device])[0]!,
        // 0.4.27: the plugs' runs from Insights show at once.
        historyAdded: () => {
          this.shadowService?.resetAppliances();
          this.shadowService?.kick();
        },
        // 0.6.4: a plug is replaced between two plan runs.
        replaceHost: () => this.shadowService,
        log: (...args: unknown[]) => this.log('[db]', ...args),
        error: (...args: unknown[]) => this.error('[db]', ...args),
      });
      this.recorderService = service;
      const report = await service.start(appVersion);
      this.log(`database: ${JSON.stringify(report)}`);
      return { report, failure: null };
    } catch (error) {
      const message = describeError(error);
      this.error('Database start failed:', message);
      return { report: null, failure: message };
    }
  }

  private appVersion(): string | null {
    try {
      return (this.homey.manifest?.version as string | undefined) ?? null;
    } catch {
      return null;
    }
  }

  private language(): string {
    try {
      return this.homey.i18n.getLanguage();
    } catch {
      return 'en';
    }
  }

  private recordAppStart(appVersion: string | null): void {
    try {
      this.diag.setAppStart({ at: new Date().toISOString(), appVersion });
    } catch (error) {
      this.error('Could not record the app start:', describeError(error));
    }
  }

  // Start-up self test (Node, memory, /userdata, node:sqlite): to the app
  // log and the settings page; returns the self-test part of the timeline
  // line. Each step is named, so a failure says where it happened, on the
  // timeline as well: that line is the one trace of a failing start that
  // needs no app log.
  private async runSelfTest(
    appVersion: string | null
  ): Promise<{ line: string; ok: boolean; problems: string[] }> {
    const language = this.language();
    let step = 'run';
    try {
      const result = await runSelfTest({
        userdataDir: '/userdata',
        now: () => Date.now(),
        appVersion,
        homeyVersion: this.homey.version ?? null,
        platform: this.homey.platform ?? null,
        platformVersion: this.homey.platformVersion ?? null,
      });
      step = 'log';
      this.log(`self test: ${JSON.stringify(result)}`);
      step = 'store';
      this.diag.setSelfTest(result);
      return {
        line: formatSelfTestLine(result, language),
        ok: selfTestPassed(result),
        problems: selfTestProblems(result, language),
      };
    } catch (error) {
      const message = describeError(error);
      this.error(`Self test failed at ${step}:`, message);
      return {
        line: formatSelfTestFailureLine(appVersion, step, message, language),
        ok: false,
        problems: [language === 'nl' ? 'de zelftest' : 'the self test'],
      };
    }
  }

  /**
   * 0.4.1 (wish of the owner, 09-12: flows or everything in the app): app cards to
   * set the steering and the default strategy, and to ask the steering.
   * They change the same settings as tab Plan and tab Schedule.
   */
  /** 0.4.1: the flow trigger "the app fell back to self-consumption". */
  private fireFellBack(reason: string): void {
    try {
      const flow = (
        this.homey as unknown as {
          flow: {
            getTriggerCard(id: string): {
              trigger(tokens: Record<string, unknown>): Promise<unknown>;
            };
          };
        }
      ).flow;
      void flow
        .getTriggerCard('ems_fell_back')
        .trigger({ reason })
        .catch((error: unknown) =>
          this.error('Fall-back trigger failed:', describeError(error))
        );
      this.flows.fellBack(reason); // 0.7.7
    } catch (error) {
      this.error('Fall-back trigger failed:', describeError(error));
    }
  }

  /** Review: how often flow cards changed Not at home lately. */
  private readonly awayFlows = new AwayFlowLimit();

  /** 0.7.7: the flow cards of the plan, the steering and the money. */
  private flowCards: EmsFlows | null = null;
  private get flows(): EmsFlows {
    return (this.flowCards ??= new EmsFlows({
      flow: () => (this.homey as unknown as { flow: FlowHost }).flow,
      settings: {
        get: key => this.homey.settings.get(key) as unknown,
        set: (key, value) => this.homey.settings.set(key, value),
        unset: key => this.homey.settings.unset(key),
      },
      plan: () => this.shadowService,
      mode: () => readEmsMode(this.homey.settings.get(EMS_MODE_KEY)),
      store: () => this.recorderService?.storageHandle() ?? null,
      choices: query => this.applianceChoices(query),
      plug: device => this.cardPlug(device),
      zone: () => this.timeZone(),
      lang: () => textLang(this.language()),
      now: () => Date.now(),
      log: (...args) => this.log(...args),
      error: (what, error) => this.error(what, describeError(error)),
    }));
  }

  /** 0.5.6: the flow triggers "Not at home was switched on / off". */
  private fireAway(change: AwayChange): void {
    try {
      const flow = (
        this.homey as unknown as {
          flow: {
            getTriggerCard(id: string): {
              trigger(tokens: Record<string, unknown>): Promise<unknown>;
            };
          };
        }
      ).flow;
      void flow
        .getTriggerCard(change.on ? 'away_started' : 'away_ended')
        .trigger(
          change.on
            ? { until: change.until, text: change.text }
            : { hours: change.hours, text: change.text }
        )
        .catch((error: unknown) =>
          this.error('Not-at-home trigger failed:', describeError(error))
        );
    } catch (error) {
      this.error('Not-at-home trigger failed:', describeError(error));
    }
  }

  /** 0.5.6: Not at home, for the page (GET /away). */
  awayStatus(): AwayDetails {
    return (
      this.shadowService?.awayStatus() ??
      new AwayRun(() => undefined).details({
        raw: this.homey.settings.get(AWAY_KEY),
        nowMs: Date.now(),
        zone: this.timeZone(),
        lang: awayLang(this.language()),
      })
    );
  }

  /**
   * 0.5.6: one change to Not at home, from the page (POST /away) or
   * a flow card: both change the same app setting. The app switches nothing
   * in the house; only the expected use in the plan changes. Review: a
   * flow card that would switch it on or off too often in a short time (two
   * flows that switch each other) throws, and changes nothing.
   */
  awayDo(body: unknown, by: 'page' | 'flow' = 'page'): AwayDetails {
    const now = Date.now();
    const before = readAway(this.homey.settings.get(AWAY_KEY), now);
    const r = awayDo(before, body, now, this.timeZone(), by);
    if (
      r.error === null &&
      JSON.stringify(r.settings) !== JSON.stringify(before)
    ) {
      if (by === 'flow' && !this.awayFlows.allows(before, r.settings, now)) {
        throw new Error(flowLimitText(awayLang(this.language())));
      }
      this.shadowService?.awayChanged(by);
      this.homey.settings.set(AWAY_KEY, r.settings);
    }
    return {
      ...this.awayStatus(),
      ...(r.error !== null ? { error: r.error } : {}),
    };
  }

  /**
   * 0.4.6: a message of a kind. On the timeline and/or through the
   * flow card "A message of the app" (for a push message in the user's own
   * flow), as chosen on the tab Meldingen; always in the app log and, for
   * that tab, in the database (event "notify").
   */
  private async message(
    kind: MessageKind,
    text: string,
    mark?: string
  ): Promise<void> {
    const s = readNotify(this.homey.settings.get(NOTIFY_KEY));
    const k = s.kinds[kind];
    this.log(`message (${kind}): ${text}`);
    // Where it went, for the list on the tab: "plan (tijdlijn): …".
    const where =
      [k.timeline ? 'tijdlijn' : '', k.flow ? 'flowkaart' : '']
        .filter(Boolean)
        .join(', ') || 'alleen in de app';
    try {
      this.recorderService
        ?.storageHandle()
        ?.writeEvent(
          messageEvent(
            { kind, where, text, ...(mark === undefined ? {} : { mark }) },
            Date.now()
          )
        );
    } catch (error) {
      this.error('Message not kept:', describeError(error));
    }
    if (k.timeline) await this.notify(text);
    if (k.flow) {
      try {
        const flow = (
          this.homey as unknown as {
            flow: {
              getTriggerCard(id: string): {
                trigger(
                  tokens: Record<string, unknown>,
                  state: Record<string, unknown>
                ): Promise<unknown>;
              };
            };
          }
        ).flow;
        void flow
          .getTriggerCard('ems_message')
          .trigger({ text, kind }, { kind })
          .catch((error: unknown) =>
            this.error('Message trigger failed:', describeError(error))
          );
      } catch (error) {
        this.error('Message trigger failed:', describeError(error));
      }
    }
  }

  /**
   * 0.6.7: the switch was set. True: it asked for Live with a battery the
   * app was not tested with and without the tick, and it is back where it
   * was, with one message. The page asks before it sets Live, so this is
   * for an old page or a script.
   */
  private liveRefused(): boolean {
    const no = this.liveGate.changed(
      readEmsMode(this.homey.settings.get(EMS_MODE_KEY)),
      () => this.supportDesk.liveRefusal()
    );
    if (no === null) return false;
    this.homey.settings.set(EMS_MODE_KEY, no.back);
    void this.message('steer', no.why);
    return true;
  }

  /** 0.6.7: a message of a battery device (lib/homey/message-host.ts). */
  deviceMessage(kind: MessageKind, text: string): Promise<void> {
    return this.message(kind, text);
  }

  /** 0.6.9: a battery is removed from Homey (lib/homey/steer-host.ts). */
  async batteryRemoved(b: LiveBattery, address: string): Promise<void> {
    await this.shadowService?.batteryRemoved(b, address);
  }

  /**
   * 0.4.7: a test message of a kind, from the tab Meldingen: along
   * the ways chosen there (timeline and/or flow card), so a push message
   * can be tried at once.
   */
  async testMessage(kindRaw: unknown): Promise<{ ok: boolean; kind: string }> {
    const kind = (MESSAGE_KINDS as readonly unknown[]).includes(kindRaw)
      ? (kindRaw as MessageKind)
      : 'problem';
    const hm = localTime(Date.now(), this.timeZone()).hm;
    // 0.5.8: in Homey's language.
    await this.message(
      kind,
      testMessageText(kind, hm, awayLang(this.language()))
    );
    return { ok: true, kind };
  }

  /**
   * 0.4.7: the data of one dashboard widget (widgets/<id>/api.ts).
   * Each widget asks only for its own part; reads only. 0.4.27: in
   * the language the widget asks for, else that of the Homey.
   */
  async widgetData(kindRaw: unknown, langRaw?: unknown): Promise<unknown> {
    const kind: WidgetKind = (WIDGET_KINDS as readonly unknown[]).includes(
      kindRaw
    )
      ? (kindRaw as WidgetKind)
      : 'battery';
    const lang = widgetLang(langRaw, this.language());
    // 0.4.11: what each widget costs in memory. 0.7.0: with the time zone.
    return withZone(
      await memProbe.runAsync(`widget · ${kind}`, () =>
        this.widgetFor(kind, lang)
      ),
      this.timeZone()
    );
  }

  private async widgetFor(
    kind: WidgetKind,
    lang: WidgetLang
  ): Promise<unknown> {
    const zone = this.timeZone();
    const nowMs = Date.now();
    const nowS = Math.floor(nowMs / 1000);
    const status = this.shadowService?.status() ?? null;
    const storage = this.recorderService?.storageHandle() ?? null;
    const input: WidgetInput = {
      lang,
      nowMs,
      timeZone: zone,
      status,
      mode: readEmsMode(this.homey.settings.get(EMS_MODE_KEY)),
      now: null,
      measured: [],
      evaluation: [],
      solar: null,
      solarMeasuredKwh: null,
    };
    try {
      if (kind === 'battery' || kind === 'energy' || kind === 'flows') {
        input.now = (await this.shadowService?.nowReading()) ?? null;
        if (kind === 'battery')
          return batteryWidget({ ...input, shape: this.supportDesk.shape() });
        // 0.4.9: the house split into its plugs now.
        const plugs =
          kind === 'flows'
            ? (status?.appliances ?? [])
                .filter(v => v.role !== 'off' && v.parent === null)
                .map(v => ({
                  name: v.name,
                  w:
                    this.recorderService?.currentValue(
                      `${v.id}/measure_power`
                    ) ?? 0,
                }))
            : [];
        return energyWidget(input, plugs);
      }
      if (kind === 'plan') {
        const batteryId = status?.sources?.batteryId;
        if (storage !== null && batteryId) {
          input.measured = dayMeasured(
            storage,
            batteryId,
            localDayStart(nowS, zone),
            nowS
          );
        }
        return planWidget(input);
      }
      if (kind === 'prices') return pricesWidget(input);
      if (kind === 'cost') {
        if (storage !== null) {
          input.evaluation = (
            evaluationRows(
              storage.readContextFor(
                [EVAL_SOURCE],
                nowS - 10 * 86400,
                nowS + 60,
                EVAL_KEY
              )
            ) as Array<{ v?: unknown }>
          ).filter(e => e.v === EVAL_VERSION);
        }
        return costWidget(input);
      }
      if (kind === 'sun') {
        input.solar = this.solarService?.status() ?? null;
        const roles = readRoles(this.homey.settings.get('roles'));
        const keys = [
          ...(roles?.current.pv_ac ?? []),
          ...(roles?.current.pv_dc ?? []),
        ].map(r => `${r.deviceId}/${r.capability}`);
        if (storage !== null && keys.length > 0) {
          const solar = this.solarService;
          input.solarMeasuredKwh = measuredSolarKwh(
            storage,
            keys,
            localDayStart(nowS, zone),
            nowS,
            solar ? (a: number, b: number) => solar.isDark(a, b) : undefined
          );
        }
        return sunWidget(input);
      }
      // 0.4.14: what the house always uses.
      if (kind === 'base')
        return baseWidget(status?.usage ?? null, undefined, lang);
      // 0.5.7: without the hidden devices and the ones without advice.
      return appliancesWidgetShown(
        status?.appliances ?? [],
        readApplianceSettings(this.homey.settings.get(APPLIANCES_KEY)),
        zone,
        nowMs,
        lang
      );
    } catch (error) {
      this.error('Widget data failed:', describeError(error));
      return { error: describeError(error) };
    }
  }

  /** 0.4.7: fire "a good moment for … begins" for one device. */
  private fireApplianceGood(view: ApplianceView, text: string): void {
    try {
      const flow = (
        this.homey as unknown as {
          flow: {
            getTriggerCard(id: string): {
              trigger(
                tokens: Record<string, unknown>,
                state: Record<string, unknown>
              ): Promise<unknown>;
            };
          };
        }
      ).flow;
      void flow
        .getTriggerCard('appliance_good')
        .trigger(
          {
            device: view.name,
            text,
            cost: view.advice?.cost ?? 0,
            // 0.7.7: was what waiting saves, and so always 0.
            saving: view.advice ? savingOnDearest(view.advice) : 0,
          },
          { id: view.id }
        )
        .catch((error: unknown) =>
          this.error('Appliance trigger failed:', describeError(error))
        );
    } catch (error) {
      this.error('Appliance trigger failed:', describeError(error));
    }
  }

  /** 0.4.7: the devices that can wait, for the cards' argument. */
  private applianceChoices(query: string): Array<{ id: string; name: string }> {
    const q = query.trim().toLowerCase();
    return (this.shadowService?.status().appliances ?? [])
      .filter(v => v.role === 'shift')
      .filter(v => q === '' || v.name.toLowerCase().includes(q))
      .map(v => ({ id: v.id, name: v.name }));
  }

  /**
   * 0.6.4: a flow card names the plug it was made with; when another one took
   * its place ("Vervangen door…" on tab Apparaten) it means that one now.
   */
  private cardPlug(device: { id?: unknown } | undefined): unknown {
    const id = device?.id;
    return this.recorderService?.aliasOf(id) ?? id;
  }

  private registerEmsFlowCards(): void {
    try {
      const flow = (
        this.homey as unknown as {
          flow: {
            getActionCard(id: string): {
              registerRunListener(fn: (args: never) => Promise<unknown>): void;
            };
            getConditionCard(id: string): {
              registerRunListener(fn: (args: never) => Promise<boolean>): void;
            };
            getTriggerCard(id: string): {
              registerRunListener(
                fn: (args: never, state: never) => Promise<boolean>
              ): void;
            };
          };
        }
      ).flow;
      // 0.4.7: the big consumers: "a good moment for … begins" and
      // "now is a good moment for …", with the device as an autocomplete.
      const auto = (
        card: unknown
      ): {
        registerArgumentAutocompleteListener(
          arg: string,
          fn: (query: string) => Promise<unknown>
        ): void;
      } =>
        card as {
          registerArgumentAutocompleteListener(
            arg: string,
            fn: (query: string) => Promise<unknown>
          ): void;
        };
      const good = flow.getTriggerCard('appliance_good');
      good.registerRunListener(
        async (args: { device?: { id?: unknown } }, state: { id?: unknown }) =>
          this.cardPlug(args.device) === state.id
      );
      auto(good).registerArgumentAutocompleteListener('device', async query =>
        this.applianceChoices(query)
      );
      // 0.4.16: "A run of [device] is done".
      const done = flow.getTriggerCard('appliance_done');
      done.registerRunListener(
        async (args: { device?: { id?: unknown } }, state: { id?: unknown }) =>
          this.cardPlug(args.device) === state.id
      );
      auto(done).registerArgumentAutocompleteListener('device', async query =>
        this.applianceChoices(query)
      );
      const goodNow = flow.getConditionCard('appliance_good_now');
      goodNow.registerRunListener(
        async (args: { device?: { id?: unknown } }) => {
          const id = this.cardPlug(args.device);
          return (
            (this.shadowService?.status().appliances ?? []).find(
              v => v.id === id
            )?.advice?.goodNow === true
          );
        }
      );
      auto(goodNow).registerArgumentAutocompleteListener(
        'device',
        async query => this.applianceChoices(query)
      );
      // 0.4.6: "A message of the app of kind …": every kind, or one.
      flow
        .getTriggerCard('ems_message')
        .registerRunListener(
          async (args: { kind: unknown }, state: { kind: unknown }) =>
            args.kind === 'any' || args.kind === state.kind
        );
      flow
        .getActionCard('ems_set_mode')
        .registerRunListener(async (args: { mode: unknown }) => {
          const mode = readEmsMode(args.mode);
          // 0.6.7: said by the card itself, so the flow shows why.
          const why =
            this.liveByHand(mode) ??
            this.liveGate.refusal(mode, () => this.supportDesk.liveRefusal());
          if (why !== null) throw new Error(why);
          this.homey.settings.set(EMS_MODE_KEY, mode);
          return true;
        });
      flow
        .getActionCard('ems_set_strategy')
        .registerRunListener(async (args: { strategy: unknown }) => {
          this.homey.settings.set(
            SCHEDULE_KEY,
            withBase(this.homey.settings.get(SCHEDULE_KEY), args.strategy)
          );
          return true;
        });
      flow
        .getConditionCard('ems_mode_is')
        .registerRunListener(
          async (args: { mode: unknown }) =>
            readEmsMode(this.homey.settings.get(EMS_MODE_KEY)) === args.mode
        );
      // 0.5.6: Not at home, the same as the card on the page. Last,
      // so a card Homey does not know yet cannot stop the ones above.
      const awayCard = (body: unknown): boolean => {
        const error = this.awayDo(body, 'flow').error;
        if (error !== undefined) throw new Error(`Not at home: ${error}`);
        return true;
      };
      flow
        .getActionCard('away_on')
        .registerRunListener(async () => awayCard({ do: 'on' }));
      flow
        .getActionCard('away_on_for')
        .registerRunListener(
          async (args: { amount: unknown; unit: unknown }) => {
            const amount = Number(args.amount);
            if (!Number.isFinite(amount) || amount < 1 || amount > 365) {
              throw new Error('Not at home: 1 to 365 hours or days');
            }
            return awayCard({
              do: 'on',
              untilMs:
                Date.now() +
                amount * (args.unit === 'days' ? 86_400_000 : 3_600_000),
            });
          }
        );
      flow
        .getActionCard('away_off')
        .registerRunListener(async () => awayCard({ do: 'off' }));
      flow.getConditionCard('away_is_on').registerRunListener(async () => {
        const now = Date.now();
        return (
          awayAt(readAway(this.homey.settings.get(AWAY_KEY), now), now) !== null
        );
      });
      // 0.6.2: "A report is ready": every kind, or one.
      flow
        .getTriggerCard('report_ready')
        .registerRunListener(
          async (args: { kind: unknown }, state: { kind: unknown }) =>
            args.kind === 'any' || args.kind === state.kind
        );
      // 0.6.7: store the sun while holding, to try it from a flow. Last,
      // so a card Homey does not know yet cannot stop the ones above.
      for (const on of [true, false]) {
        flow
          .getActionCard(on ? 'sun_hold_on' : 'sun_hold_off')
          .registerRunListener(async () => {
            this.homey.settings.set(SUN_HOLD_KEY, on);
            return true;
          });
      }
      // Peak shaving, for a limit that differs per hour or season.
      for (const on of [true, false]) {
        flow
          .getActionCard(on ? 'shave_on' : 'shave_off')
          .registerRunListener(async () => {
            this.homey.settings.set(SHAVE_KEY, on);
            return true;
          });
      }
      flow
        .getActionCard('shave_limit')
        .registerRunListener(async (args: { watts: unknown }) => {
          const watts = shaveLimit(args.watts);
          if (watts === null) throw new Error('Peak shaving: no number');
          this.homey.settings.set(SHAVE_W_KEY, watts);
          return true;
        });
      flow
        .getConditionCard('shave_is_on')
        .registerRunListener(
          async () => this.homey.settings.get(SHAVE_KEY) === true
        );
      this.flows.register(); // 0.7.7
    } catch (error) {
      this.error('EMS flow cards not registered:', describeError(error));
    }
  }

  /**
   * 0.7.2: devices as Homey gives them, and this app's batteries with what they
   * take at the side of the house (`house-side.ts`), from the last answer of
   * the battery itself. Never throws: without it Homey's values go on.
   */
  private withOwnValues(devices: DeviceSnapshot[]): DeviceSnapshot[] {
    try {
      return withHouseSide(devices, (battery, listed) => {
        const own = this.liveBatteries();
        const it = matchHandle(
          { ...battery, uniqueName: battery.name },
          own,
          Math.max(own.length, listed)
        );
        return it && (this.sessions.snapshotFor(it.key)?.telemetry ?? null);
      });
    } catch (error) {
      this.error('The own values of a battery:', describeError(error));
      return devices;
    }
  }

  /**
   * 0.4.0: the first battery device of the app, for live steering;
   * null while it is not there or not available.
   */
  private liveBattery(): LiveBattery | null {
    try {
      const drivers = (
        this.homey as unknown as {
          drivers: { getDriver(id: string): { getDevices(): unknown[] } };
        }
      ).drivers;
      const dev = drivers.getDriver('battery').getDevices()[0] as
        | {
            getAvailable(): boolean;
            getCapabilityValue(id: string): unknown;
            getData(): { id?: unknown };
            getSettings(): unknown;
            applyLiveCommand(
              cmd: LiveCommand
            ): Promise<{ ok: boolean; ms: number; error?: string }>;
            commandHolds?(sinceMs: number): boolean | null;
            controlOff?(): boolean;
            orderLost?(cmd: LiveCommand): boolean;
            orderUnanswered?(): boolean;
          }
        | undefined;
      if (!dev || !dev.getAvailable()) return null;
      return {
        id: String(dev.getData().id ?? ''),
        mode: () => tileMode(dev),
        targetPower: () => {
          const v = Number(dev.getCapabilityValue('target_power'));
          return Number.isFinite(v) ? v : null;
        },
        // 0.6.9: 90 % seen between two plan runs counts too (`near-full.ts`).
        shownSoc: () => {
          const v = Number(dev.getCapabilityValue('measure_battery'));
          return Number.isFinite(v) ? v : null;
        },
        // 0.4.27: the device's own limit on what the app may ask.
        maxDischargeW: () => {
          const w = settingsFrom(dev.getSettings() as RawSettings);
          return Number.isFinite(w.maxDischargePowerW)
            ? w.maxDischargePowerW
            : null;
        },
        maxChargeW: () => {
          const w = settingsFrom(dev.getSettings() as RawSettings);
          return Number.isFinite(w.maxChargePowerW) ? w.maxChargePowerW : null;
        },
        apply: cmd => dev.applyLiveCommand(cmd),
        // 0.6.7: what the battery holds of the last command, read back.
        holds: ms => dev.commandHolds?.(ms) ?? null,
        // 0.6.9: a battery that is back with its own control off.
        controlOff: () => dev.controlOff?.() === true,
        orderLost: cmd => dev.orderLost?.(cmd) === true,
        orderUnanswered: () => dev.orderUnanswered?.() === true,
      };
    } catch {
      return null;
    }
  }

  /**
   * 0.5.6: every battery device of the app, with its pairing id and
   * its address, so that with more than one paired the steering writes to
   * the battery the plan reads (`battery-set-read.ts`, `matchHandle`).
   */
  private liveBatteries(): BatteryHandle[] {
    try {
      const drivers = (
        this.homey as unknown as {
          drivers: { getDriver(id: string): { getDevices(): unknown[] } };
        }
      ).drivers;
      const devices = drivers.getDriver('battery').getDevices() as Array<{
        getAvailable(): boolean;
        getName(): string;
        getCapabilityValue(id: string): unknown;
        getData(): { id?: unknown };
        getSettings(): unknown;
        applyLiveCommand(
          cmd: LiveCommand
        ): Promise<{ ok: boolean; ms: number; error?: string }>;
        commandHolds?(sinceMs: number): boolean | null;
        controlOff?(): boolean;
        orderLost?(cmd: LiveCommand): boolean;
        orderUnanswered?(): boolean;
      }>;
      return devices.map(dev => {
        const raw = dev.getSettings() as RawSettings;
        return {
          id: String(dev.getData().id ?? ''),
          key: handleKey(raw.host, raw.port),
          name: dev.getName(),
          available: dev.getAvailable(),
          mode: () => tileMode(dev),
          targetPower: () => {
            const v = Number(dev.getCapabilityValue('target_power'));
            return Number.isFinite(v) ? v : null;
          },
          shownSoc: () => {
            const v = Number(dev.getCapabilityValue('measure_battery'));
            return Number.isFinite(v) ? v : null;
          },
          maxDischargeW: () => {
            const w = settingsFrom(dev.getSettings() as RawSettings);
            return Number.isFinite(w.maxDischargePowerW)
              ? w.maxDischargePowerW
              : null;
          },
          maxChargeW: () => {
            const w = settingsFrom(dev.getSettings() as RawSettings);
            return Number.isFinite(w.maxChargePowerW)
              ? w.maxChargePowerW
              : null;
          },
          apply: cmd => dev.applyLiveCommand(cmd),
          holds: ms => dev.commandHolds?.(ms) ?? null,
          controlOff: () => dev.controlOff?.() === true,
          orderLost: cmd => dev.orderLost?.(cmd) === true,
          orderUnanswered: () => dev.orderUnanswered?.() === true,
        };
      });
    } catch {
      return [];
    }
  }

  private async notify(excerpt: string): Promise<void> {
    try {
      await this.homey.notifications.createNotification({ excerpt });
    } catch (error) {
      this.error('Timeline notification failed:', describeError(error));
    }
  }

  // Devices release their own reference on teardown, but the order the SDK
  // tears app and devices down in is not guaranteed. Stopping whatever is
  // left keeps an app update from leaving a socket behind that still holds
  // the battery's only session slot. Releases arriving afterwards hit an
  // absent key and no-op.
  async onUninit(): Promise<void> {
    try {
      this.restarts.end(); // 0.7.2: first: there may be no time for the rest
    } catch (error) {
      this.error('Restart watch stop failed:', describeError(error));
    }
    try {
      this.shadowService?.stop();
      this.solarService?.stop();
    } catch (error) {
      this.error('EMS shadow stop failed:', describeError(error));
    }
    try {
      this.recorderService?.stop();
    } catch (error) {
      this.error('Database stop failed:', describeError(error));
    }
    await this.sessions.stopAll();
  }
}

module.exports = AeccApp;
