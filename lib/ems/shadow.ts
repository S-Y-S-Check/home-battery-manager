import {
  localDate,
  localDateStart,
  localDayStart,
  nextLocalDayStart,
  parseLocalTimestamp,
} from '../db/time';
import { messageHead } from '../app-name';
import type { ContextRow, Storage } from '../db/types';
import { memProbe } from '../diag/mem-probe';
import { profileTune, profileView, type ProfileView } from './profile-view';
import {
  CALM_META,
  lessLayer,
  tuneProfile,
  type CalmResult,
} from './profile-calm';
import { PROFILE_KEY, readProfileOptions } from './profile-options';
import { temperatureInput, tempPlanDays } from './profile-temp';
import {
  countedPlugs,
  USAGE_DAYS,
  usageView,
  withBatteryBase,
  type UsageView,
  type UseSource,
} from './usage';
import { usageToday, type UsageToday } from './usage-today';
import {
  countedLamps,
  LAMPS_KEY,
  lampsView,
  readLampSettings,
  type LampsView,
} from './lamps';
import {
  PEAK_NAMES_KEY,
  type PeakName,
  readPeakNames,
  readPeakRows,
} from './peak-names';
import { UnknownPeaks, type PeakView } from './unknown-peaks';
import {
  energyToday,
  plugEnergyWh,
  splitHouseByPlugs,
  type EnergyTotals,
} from './day-energy';
import { describeError } from '../logger';
import {
  BATTERY_METER,
  batteriesOf,
  batterySide,
  HOUSE_SIDE,
  isMirror,
  OWN_APP,
  PLUG,
  readRoles,
  roleSince,
  type RoleRef,
  type Roles,
} from '../roles/roles';
import type { DeviceSight, Sight } from '../webapi/device-sight';
import {
  houseSideKeys,
  withHouseHistory,
  type HouseSideKeys,
} from '../roles/house-side-history';
import type { DeviceSnapshot } from '../webapi/devices';
import {
  energyQuarterPrices,
  importPrice,
  parseEnergyPrices,
  readUserCosts,
  type EnergyDay,
  type Formula,
} from '../webapi/homey-energy';
import { sdkErrorText, isNotThere } from '../webapi/homey-web-api';
import {
  aheadHours,
  aheadRuns,
  dueAhead,
  type AheadInput,
} from './appliance-ahead';
import { aheadText } from './appliance-ahead-text';
import { AWAY_KEY, awayAt, readAway } from './away';
import {
  AwayRun,
  type AwayChange,
  type AwayDetails,
  type AwayView,
} from './away-run';
import { awayLang } from './away-text';
import {
  parseDapPrices,
  pickDapDevice,
  quarterPrices,
} from '../webapi/pbth-api';
import {
  LEARN_B_CONFIG,
  learnProfile,
  withFallbackProfile,
  type LearnKeys,
  type LearnResult,
} from './learner';
import {
  energyTaxChange,
  energyTaxText,
  FORMULA_SEEN_META,
  readFormulaSeen,
  seeFormula,
  type EnergyTaxChange,
} from './energy-tax';
import { liveNeeds, needsToldText, type LiveNeed } from './live-needs';
import { gridSilent, SilentGrid, silentText } from './grid-silent';
import { GridWatch, type GridSeen } from './grid-moves';
import { PriceMoney } from './price-money';
import { MAINS_KEY, mainsExec } from './mains';
import { roofMaxW } from './measure-limits';
import {
  changedText,
  plannerConfig,
  PLAN_SETTINGS_KEY,
  readPlanSettings,
  withDeviceLimits,
} from './plan-settings';
import {
  actionCode,
  evaluateDay,
  EVAL_VERSION,
  withSplitKwh,
  type Action,
  type BatteryModel,
} from './evaluate';
import {
  collectDay,
  EVAL_KEY,
  EVAL_SOURCE,
  type EvalKeys,
} from './evaluate-day';
import {
  ACTUAL_LOG_KEY,
  actualRow,
  FORECAST_LOG_FROM,
  forecastRow,
  knownIn,
  PRICE_SOURCE,
} from './price-log';
import {
  chargePriceStale,
  keptMeans,
  meanDayPrice,
  refreshPrices,
} from './price-rework';
import {
  keptEnergy,
  keptRoute,
  keptRows,
  withKept,
  type KeptEnergy,
} from './price-kept';
import {
  localTime,
  planB,
  type PlanResult,
  type PlanTotals,
  type PlannerInput,
} from './planner';
import { formulaText, priceSummary, type PriceSummary } from './price-summary';
import {
  guessNotes,
  guessRoute,
  GuessRun,
  guessView,
  markGuessed,
  mayTrade,
  onlySureSales,
  type GuessView,
} from './price-guess-run';
import { EXEC_CONFIG, type ExecConfig, type ExecState } from './exec';
import { LiveSteer, type LiveBattery, type LiveStatus } from './live';
import {
  readSunHold,
  sunHoldNow,
  sunPaperLook,
  sunQuarters,
  SUN_HOLD_KEY,
} from './sun-hold';
import { minuteGridW, minuteMeters } from './minute-grid';
import {
  GONE_META,
  goneDevices,
  goneStep,
  goneText,
  keptGone,
  readGone,
} from './gone-devices';
import { AfterStop, stillDoesText, type StopLook } from './after-stop';
import {
  gridBackText,
  keptNoGrid,
  NO_GRID_META,
  type NoGrid,
  noGridStep,
  noGridText,
  readNoGrid,
  saidHere,
} from './no-grid';
import { readForSun, sunRoom } from './sun-hold-read';
import { sunHolds, SunHoldRun, type SunView } from './sun-hold-run';
import {
  middleOf,
  readShave,
  shaveRoom,
  type ShaveSettings,
} from './peak-shave';
import { PeakShaveRun, type ShaveView } from './peak-shave-run';
import {
  expectFrom,
  splitSet,
  wantOf,
  type SetMemory,
  type SetSplit,
} from './battery-set';
import {
  BATTERIES_KEY,
  batteriesView,
  choiceOf,
  inUse,
  liveBlockText,
  matchHandle,
  nowOfSet,
  ownValues,
  readMulti,
  setExecConfig,
  setPlannerConfig,
  setReadings,
  setValues,
  steerHandle,
  pinFrom,
  pinText,
  usedIn,
  type SteerPin,
  type BatteriesView,
  type BatteryHandle,
  type BatterySet,
  type BatteryUsed,
  type LiveBlock,
  type MultiRead,
  type NowBattery,
  type NowSetRef,
} from './battery-set-read';
import { constraintsFor, readSchedule, SCHEDULE_KEY } from './schedule';
import { guessAt, quarterPrices as allPrices, type QuickFacts } from './quick';
import { ownChanged, RESERVE_KEY } from './reserve';
import {
  readTonight,
  TONIGHT_KEY,
  TONIGHT_LATE_MS,
  tonightFull,
  tonightGoOn,
  tonightLate,
  tonightLateText,
  tonightOver,
  tonightSpan,
  withTonight,
  type Tonight,
} from './tonight';
import { chargeRoom } from './tonight-room';
import {
  chooseEmptyCharge,
  EMPTY_BLOCK_KEY,
  EMPTY_CHARGE_KEY,
  emptyChargeDue,
  emptyChargeStep,
  emptyChargeText,
  emptyNothingText,
  emptyQuarters,
  emptyWaitText,
  planInstead,
  planSoon,
  readEmptyBlock,
  readEmptyCharge,
  TAKES_W,
  tonightHelps,
  type EmptyBlock,
  type EmptyEnd,
} from './empty-charge';
import {
  STRAT_DAYS,
  STRAT_KEEP_DAYS,
  STRAT_KEY,
  STRAT_SOURCE,
  strategyDay,
  strategyDaySteps,
  strategyKey,
  strategyMissing,
  strategyRows,
  strategyView,
  type StrategyDay,
  type StrategyView,
} from './strategies';
import {
  TRADE_SHARED_SAFE_W,
  tradeExec,
  tradeFor,
  tradeInSchedule,
  tradeMinOf,
  tradeWatts,
} from './trade';
import {
  EMS_MODE_KEY,
  interlock,
  NO_OTHER_EMS_KEY,
  readEmsMode,
  readSelfMode,
  SELF_MODE_KEY,
  TILE_UNKNOWN,
  tileOf,
  type EmsMode,
  type SelfMode,
} from './steer';
import {
  EXEC_RUN_KEY,
  EXEC_SOURCE,
  PaperExec,
  saleText,
  type PaperRecord,
} from './exec-paper';
import { daysAgain } from './house-side-again';
import { hangingQuarters, measuredSolarKwh, meterKeyOf } from './pv-guard';
import {
  dayReportText,
  dueDay,
  dueEnergyTax,
  dueExportReminder,
  duePlanHour,
  dueWeek,
  dueYear,
  exportReminderSupplierText,
  exportReminderText,
  NOTIFY_KEY,
  planSummary,
  previousWhen,
  readNotify,
  readSent,
  weekReportText,
  type MessageKind,
  type SentState,
} from './messages';
// 0.5.5: the battery's own protection charge and a schedule of Sunpura.
import { foreignScheduleText, protectText } from './messages';
import { PROTECT_W, protectStep, type ProtectCharge } from './protect';
// 0.6.8: an empty battery that does not charge: two warnings, no steering.
import {
  BATTERY_OLD_S,
  BATTERY_WATCH_META,
  batteryWatchStep,
  emptyText,
  lowText,
  mayRest,
  readBatteryWatch,
  type BatteryWatch,
  type WatchLook,
} from './battery-watch';
import { readControlWatch } from '../diag/control-history';
import {
  foreignStep,
  readForeignMeta,
  scheduleNow,
  validOver,
  type ForeignMeta,
  type ScheduleStatus,
} from '../diag/control-foreign';
import { DIAG_KEYS, deviceDiagKey } from '../diag/diag-store';
import { evaluationRows } from './evaluate-day';
import {
  ENERGY_PER_RUN,
  fillEnergyDays,
  type YearEnergyKeys,
} from './year-energy';
import {
  errorIn,
  inPlain,
  messageLang,
  pick,
  TextError,
  type TextLang,
} from './text-lang';
import { capFailedText, capHomeyText, capOkText, withNote } from './cap-text';
import { liveStoppedText } from './live-say';
import { planReason, planReasonEn } from './live-text';
import {
  dapRoute,
  energyRoute,
  plannedLine,
  runsLine,
  scheduleLine,
} from './plan-lines';
import {
  hasYearMark,
  readYearOverview,
  yearKey,
  yearReportText,
} from './year-overview';
import {
  forecastDays,
  SolarReplay,
  type ReplayInput,
  type ReplayPrices,
} from './solar-replay';
import { EURO_WINDOW, type EuroAdvice } from '../solar/advice';
import { SOLAR_PLANES_KEY } from '../solar/planes';
import { noSunNote } from '../solar/resilience';
import type { WeatherNow } from '../solar/service';
import {
  planWeather,
  toldNow,
  weatherMessages,
  type WeatherRunInput,
} from './weather-run';
import type { WeatherLine } from './weather-plan';
import { saidToday } from './joke-once';
import { Wordings } from './wording';
import {
  etaToTake,
  measuredEtaPct,
  pointOf,
  TUNE_CATCH_UP,
  TUNE_WINDOW,
  tuneBase,
  TuneReplay,
  yardstickEta,
  type TuneView,
} from './tune';
import type { DayWorth, EvalDay } from './evaluate';
import { readSelection, SELECTION_KEY } from '../recorder/selection';
import {
  isNeverPlug,
  hiddenPlugs,
  plugTicked,
  tickedSince,
  unrecordedPlugs,
  type UnrecordedPlug,
} from './unrecorded';
import { ownLabel } from './app-steered';
import {
  awayDevices,
  newPlugMessageText,
  readIds,
  readSeen,
  readTold,
  seenStep,
  staleDevices,
  staleEpisodes,
  staleMessageText,
  staleScope,
  swapHints,
  trackUnavailable,
  type ReplaceHint,
  type StaleDevice,
} from './stale-devices';
import {
  APPLIANCES_KEY,
  applianceDevices,
  type ApplianceDevice,
  type ApplianceSettings,
  goodMomentText,
  readApplianceSettings,
  type ApplianceRole,
  type ApplianceView,
} from './appliances';
import { adviceOff, isHidden } from './appliance-show';
import {
  applianceViews,
  learnAppliances,
  rowDevices,
  type Learned,
} from './appliance-run';
import { HeavyTurn } from './heavy-turn';
import {
  fillReportDay,
  reportAgainFrom,
  reportFrom,
  type ReportFrom,
} from '../report/keeper';
import { REPORT_SETTINGS_KEY } from '../report/ready';
import type { ReportDaySource } from '../report/hours';
import { reportSignals, type ReportReady } from '../report/signal';
import { readWeekStart, WEEK_START_KEY } from '../week';
import {
  activeGrid,
  baseProblem,
  GridFailover,
  type GridChoice,
  type GridView,
  sampleOf,
  START_GRACE_MS,
} from './grid-failover';
import { firstPart, houseLoad, profilePartW } from './house-load';
import { shownNet, showPlan } from './plan-show';
import { completeDay, WHOLE_DAY_QUARTERS } from './steering';
import {
  dayKind,
  holidayDates,
  holidayNotes,
  type HolidayNote,
} from './holidays';
import { dayMoments } from './day-moments';
import { blockBecause, type Because } from './because';
import { planWhy, reasonTeller } from './reason-tell';
import {
  noCharge,
  planNotes,
  type NoCharge,
  type PlanNotes,
  type ReasonInput,
} from './reasons';
import { runLoad } from './run-load';
import { groupPlan, groupPlanText } from './group-plan';
import { findGroup } from './group-find';
import { chargePlanned, chargeSeen, groupStarts } from './group-start';
import { plugParents, type PlugParents } from './group-tree';
import {
  batteryOwnW,
  GOOD_META,
  SEEN_META,
  STALE_META,
} from './device-replace';
import {
  keptSocketChecks,
  missingSocketW,
  overloadSocketW,
  readSocketChecks,
  SOCKET_CHECK_META,
  socketCheckStep,
  socketDiffersText,
  type SocketCheck,
  type SocketChecks,
} from './socket-check';
import { GateBusy } from '../recorder/replace';
import type { Replaced, ReplaceHost } from '../recorder/service';
import {
  coldModel,
  coldView,
  emptyCold,
  parseCold,
  surroundings,
  type ColdLearned,
  type ColdManual,
  type ColdSeen,
  type ColdView,
} from './cold';
import { COLD_META, coldDue, learnCold } from './cold-learn';
import { coldNowInput, coldSeen, coldText, planWithCold } from './cold-plan';
import {
  PLANNED_KEY,
  plannedStep,
  readPlanned,
  type PlannedRun,
} from './planned-runs';
import type { ConsumptionProfile } from './planner';
import { exportRule, spotsFrom, type ExportRule } from './export-price';
import {
  exportWorth,
  FEED_IN_KEY,
  feedInUse,
  homeyFormula,
  paysMoreByDay,
  type ExportWorth,
  type FeedInUse,
} from './feed-in';
import { readSoldDays, soldLookup, type SoldDay } from './feed-in-sold';
import { quartersOfDay, type MissingDay } from './missing-days';
import { SocHighMemory } from './soc-high';
import { socTrack, type SocTrack } from './soc-track';
import {
  BATTERY_HIDDEN_MESSAGE,
  NO_GRID_MESSAGE,
  NO_SOURCES_MESSAGE,
  noPlanError,
  noPricesError,
  PROFILE_WAIT_MESSAGE,
  firstPlanAt,
  quartersToday,
  statusCodeOf,
  type ProfileWait,
  type StatusCode,
} from './profile-wait';
import {
  GROUP_IDLE,
  GROUP_KEY,
  believedParents,
  doubted,
  groupLimitW,
  groupPlugViews,
  groupStep,
  MARGIN_W,
  readGroupSettings,
  type GroupAction,
  type GroupOverload,
  type GroupPlugReading,
  type GroupPlugView,
  type GroupReading,
  type GroupSettings,
  type GroupState,
} from './group-guard';
import {
  giveBackCommand,
  giveBackText,
  GROUP_RESTORE_META,
  GROUP_RESUME_WAIT_MS,
  readGroupRestore,
  type GroupRestore,
} from './group-restore';

export { GOOD_META, SEEN_META, STALE_META };
/** 0.7.1: every battery of this app that Homey ever had (a list of ids). */
const OWN_BATTERIES_META = 'ownBatteries';

/** 0.4.7: expected house load (W) at time t, from the profile. */
export function profileAt(
  profile: ConsumptionProfile,
  t: number,
  zone: string
): number {
  const L = localTime(t, zone);
  return profile[dayKind(L, zone)][L.slot] ?? 0;
}

/** 0.4.6: what was sent when, in the meta table. */
export const SENT_META = 'notifySent';

/**
 * The EMS in shadow (0.2.9): every 5 minutes the app
 * makes its own quarter-hour plan, from the roles on the Sources tab, and
 * steers nothing. Each run is stored (context, source "ems:shadow"), so the
 * plan can be set against what the battery really did, quarter by quarter.
 *
 * Inputs as the script ems-plan-b reads them: prices and solar forecast from
 * the Power by the Hour cards (the one exception to read-only, the owner
 * 05-12), state of charge and its age, the battery's discharge limit, the
 * house load now, and a profile learned from the app's own database.
 *
 * 0.2.13: Homey refuses the cards to the app ("Missing
 * Scopes"). Prices now come from Power by the Hour's own app API
 * (`/dap-prices`, one GET, no flow); the card stays as a fallback. Solar:
 * the card (token, then the SDK route), else the device's own forecast
 * values for the coming 3 hours, then 0, until a direct source is built.
 *
 * 0.3.0: prices from Homey Energie itself (today and, once
 * published, tomorrow), with the user's cost formula; no price device or
 * other app needed. Power by the Hour's app API and the card remain only as
 * fallbacks. No forecast prices any more before tomorrow's are published
 * (they ran too high in cold weeks); the planner values what is
 * left in the battery at the end, as before. The run record now also keeps
 * the script's net cost (cost − value of the end charge).
 *
 * 0.3.1: solar from the app's own forecast (Open-Meteo,
 * several weather models, learned from the own meter; lib/solar). That
 * forecast is already measured against the panels, so the planner's fixed
 * factor 0.9 is not applied on top of it.
 *
 * 0.3.2: the Power by the Hour cards are gone (Homey refused
 * them on every route) and so is its solar forecast as a fallback
 * (3 hours, then 0). Without the own forecast (no planes, Open-Meteo down
 * for more than a day) the plan counts no sun and says so. Power by the
 * Hour's app API stays as a fallback for prices.
 *
 * 0.3.3: the planner's numbers come from the settings
 * (`plan-settings.ts`; defaults = the script's); the run record names what
 * differs. Each morning Power by the Hour's forecast prices for tomorrow are
 * kept, and Homey Energie's real ones once published (`price-log.ts`).
 *
 * 0.3.4 (phase B): every half hour the app works out, for each
 * past day of the last two weeks not done yet (two at a time), what the day
 * cost in euros with what the battery really did (0.4.19: from the meters),
 * with the app's plan, with only
 * self-consumption and without a home battery (`evaluate.ts`), and keeps it
 * (context `ems:eval`). Prices: the kept real prices, else Homey Energie
 * for that date, else Power by the Hour's price as recorded.
 *
 * Charge ceiling: the vendor's table is confidential, so the app uses what
 * was measured: below 10 °C cell temperature ± 1 600 W on the AC
 * side; the measured ceiling near full is part of the planner config.
 * 0.4.27: learned from the app's own minutes and per quarter of the
 * plan, with the temperature the battery will have then (`cold.ts`).
 */

export const SHADOW_SOURCE = 'ems:shadow';
export const RUN_KEY = 'run';
export const FORECAST_KEY = 'forecast';

export const COLD_CELL_C = 10;
export const COLD_CEILING_W = 1600;
export const TEMP_OFFSET_C = 0.3;
/** 0.5.5: the card's "now" from a plan run at most this old. */
const COLD_SEEN_MAX_MS = 30 * 60_000;
export const TEMP_MAX_AGE_MIN = 180;

export interface ShadowSources {
  battery: DeviceSnapshot;
  /** A Power by the Hour price device, only as a fallback (0.3.0). */
  priceId: string | null;
  houseKeys: { grid: RoleRef | null; pvAc: RoleRef[]; batteryAc: RoleRef[] };
  tempRef: RoleRef | null;
  learnKeys: LearnKeys;
  /** 0.7.2: the batteries without a meter of their own (`house-side.ts`). */
  sides: HouseSideKeys[];
  /** 0.7.2: the part of them without one (`EvalKeys.hiddenOwnW`). */
  noMeter: number;
  notes: string[];
}

const keyOf = (r: RoleRef): string => `${r.deviceId}/${r.capability}`;

/**
 * Which devices feed the shadow plan (solar: lib/solar, 0.3.1). 0.5.0:
 * the grid meter in use from the failover check (`gridChoice`,
 * `grid-failover.ts`); without it the first meter, as before.
 */
export function pickSources(
  roles: Roles | null,
  devices: readonly DeviceSnapshot[],
  signalKeys: ReadonlySet<string>,
  gridChoice?: GridChoice | null,
  // 0.5.6: the battery in use, and with a set every member's AC
  // meter in the house load and the profile. Absent: the first battery.
  multi?: { primaryId: string | null; set: BatterySet | null } | null,
  /** 0.6.7: the language of the notes; a reason (string) is a code. */
  lang: TextLang = 'nl'
): ShadowSources | string {
  if (roles === null) return NO_SOURCES_MESSAGE;
  const byId = new Map(devices.map(d => [d.id, d]));
  const battery = multi
    ? batteriesOf(devices).find(d => d.id === multi.primaryId)
    : batteriesOf(devices)[0];
  if (!battery) {
    return multi && batteriesOf(devices).length > 0
      ? 'geen accu in gebruik (Instellen, Accu, Meer dan één accu)'
      : 'geen accu-apparaat';
  }
  // 0.3.0: prices come from Homey Energie; a Power by the Hour price device
  // on the Sources tab is only a fallback, and may be absent.
  const price = roles.current.price?.[0];
  const priceDev = price ? byId.get(price.deviceId) : undefined;
  const priceId = priceDev && isMirror(priceDev) ? priceDev.id : null;
  const notes: string[] = [];
  const { live: grid, history } = activeGrid(roles, gridChoice);
  const pvAc = roles.current.pv_ac ?? [];
  const batteryAc: RoleRef[] = [batterySide(roles, battery)];
  if (batteryAc[0]!.deviceId === battery.id) {
    notes.push(
      pick(
        lang,
        'geen extra meter bij de accu: de app rekent met wat de accu zelf meldt',
        'no extra meter at the battery: the app works with what the battery itself reports'
      )
    );
  }
  for (const m of multi?.set?.members ?? []) {
    const member = m.id === battery.id ? undefined : byId.get(m.id);
    if (member) batteryAc.push(batterySide(roles, member));
  }
  const consumed = history ? `${history.deviceId}/meter_power.consumed` : null;
  const returned = history ? `${history.deviceId}/meter_power.returned` : null;
  const haveCounters =
    consumed !== null &&
    returned !== null &&
    signalKeys.has(consumed) &&
    signalKeys.has(returned);
  return {
    battery,
    priceId,
    houseKeys: { grid, pvAc, batteryAc },
    tempRef: roles.current.temp_battery?.[0] ?? null,
    learnKeys: {
      gridPower: history ? keyOf(history) : null,
      consumed: haveCounters ? consumed : null,
      returned: haveCounters ? returned : null,
      pvAc: pvAc.map(keyOf),
      // 0.5.6: the further batteries of a set apart: they have no
      // history from before they were taken into use (`learner.ts`).
      batteryAc: batteryAc.slice(0, 1).map(keyOf),
      ...(batteryAc.length > 1
        ? { batteryAcExtra: batteryAc.slice(1).map(keyOf) }
        : {}),
    },
    sides: houseSideKeys(
      batteryAc,
      roles.current.pv_dc ?? [],
      batteriesOf(devices).length
    ),
    // What a battery tells of itself is without its own use.
    noMeter:
      batteryAc.filter(r => batteriesOf(devices).some(d => d.id === r.deviceId))
        .length / batteryAc.length,
    notes,
  };
}

function capValue(
  byId: Map<string, DeviceSnapshot>,
  ref: RoleRef
): number | null {
  const v = Number(byId.get(ref.deviceId)?.capabilities[ref.capability]?.value);
  return Number.isFinite(v) ? v : null;
}

/**
 * 0.7.8: Homey has this plug of a battery but cannot reach it: it then keeps
 * its last value for as long as that lasts. The steering counts that as a plug
 * Homey no longer has (0.7.1). A battery without a meter is its own "plug":
 * there is nothing else to ask then.
 */
const plugAway = (d: DeviceSnapshot | null | undefined): boolean =>
  !!d && d.available === false && batteriesOf([d]).length === 0;

/** The reading of the plug of a battery (W), or null while it is away. */
const plugValue = (
  byId: Map<string, DeviceSnapshot>,
  ref: RoleRef
): number | null =>
  plugAway(byId.get(ref.deviceId)) ? null : capValue(byId, ref);

/**
 * 0.7.8: this battery does not report its power. That is no 0 W: without its
 * plug nobody then knows what it takes.
 */
const noPower = (d: DeviceSnapshot | null | undefined): boolean => {
  const caps = d?.capabilities;
  const own = caps?.[HOUSE_SIDE] ?? caps?.measure_power;
  return own !== undefined && own.value === null;
};

/** The battery's last data (ms), or NaN: when Homey says, else its value. */
function lastDataMs(
  d: DeviceSnapshot['capabilities'] | undefined,
  zone: string
): number {
  const c = d?.battery_last_update;
  return c?.lastUpdated
    ? Date.parse(c.lastUpdated)
    : parseLocalTimestamp(c?.value, zone);
}

/**
 * 0.7.0: when a battery that is away last answered, or null when nobody knows.
 * The device writes that moment itself, and after a failed poll it writes its
 * values once more (mapSnapshot): the time Homey keeps of the value may then
 * be of a moment ago, for as long as the battery is away.
 */
function lastAnswerMs(
  d: DeviceSnapshot['capabilities'] | undefined,
  zone: string
): number | null {
  const c = d?.battery_last_update;
  if (c && (c.value === null || c.value === undefined)) return null;
  const said = parseLocalTimestamp(c?.value, zone);
  const seen = lastDataMs(d, zone);
  const at = Number.isFinite(said) && !(seen < said) ? said : seen;
  return Number.isFinite(at) ? at : null;
}

/** A plug that gave no other value for longer says nothing about now. */
const PLUG_FRESH_MS = 10 * 60_000;

/**
 * 0.6.8: the battery (of a set: the first one) that cannot be reached, or
 * whose data are old; null when all is well. Its own plug may still show that
 * it charges: then the app cannot lower that.
 */
export function batteryAwayNow(
  ids: readonly string[],
  plugs: readonly RoleRef[],
  byId: ReadonlyMap<string, DeviceSnapshot>,
  nowMs: number,
  zone: string
): BatteryAway | null {
  for (const old of [false, true]) {
    for (const id of ids) {
      const d = byId.get(id);
      const at = lastDataMs(d?.capabilities, zone);
      const gone = d === undefined || d.available === false;
      // Without a moment nothing is known: that is not "old".
      if (old ? !(nowMs - at > BATTERY_OLD_S * 1000) : !gone) continue;
      let w = 0;
      for (const r of plugs) {
        const plug = ids.includes(r.deviceId)
          ? undefined
          : byId.get(r.deviceId);
        const cap = plug?.capabilities[r.capability];
        const x = Number(cap?.value ?? NaN);
        const seen = cap?.lastUpdated ? Date.parse(cap.lastUpdated) : nowMs;
        w +=
          plug?.available === false || nowMs - seen > PLUG_FRESH_MS ? NaN : x;
      }
      return {
        old,
        sinceMs: lastAnswerMs(d?.capabilities, zone),
        chargesW: w > PROTECT_W ? Math.round(w) : null,
        plugW: plugs.length > 0 && Number.isFinite(w) ? Math.round(w) : null,
      };
    }
  }
  return null;
}

/** House load now (W): grid + AC solar − battery AC side, or null. */
export function houseNow(
  sources: ShadowSources,
  devices: readonly DeviceSnapshot[],
  pvZero: readonly boolean[] = []
): number | null {
  // 0.7.8: with the last value of a plug that is away, what the battery charges
  // would count as the house, and the plan charges with less. The battery says
  // it itself; when it is away too (or in a set) the plan goes by the usual use.
  const keys = sources.houseKeys;
  if (
    devices.some(
      d => plugAway(d) && keys.batteryAc.some(r => r.deviceId === d.id)
    )
  ) {
    if (keys.batteryAc.length !== 1) return null;
    const { id, available, capabilities } = sources.battery;
    if (
      available === false ||
      (capabilities[HOUSE_SIDE]?.value ?? null) === null
    ) {
      return null;
    }
    const batteryAc = [{ deviceId: id, capability: HOUSE_SIDE }];
    return houseFrom({ ...keys, batteryAc }, devices, pvZero);
  }
  return houseFrom(keys, devices, pvZero);
}

/**
 * 0.4.4: per AC solar source, whether its reading now counts as 0 W:
 * the sun is down, or the reading has hung for the last hour (its value
 * now is the hanging one), from the recorded quarters (`pv-guard.ts`).
 */
export function pvZeroNow(
  storage: Storage | null,
  pvAc: readonly RoleRef[],
  devices: readonly DeviceSnapshot[],
  nowS: number,
  dark?: (startS: number, endS: number) => boolean
): boolean[] {
  const isDark = dark?.(nowS - 900, nowS) ?? false;
  if (isDark) return pvAc.map(() => true);
  const byId = new Map(devices.map(d => [d.id, d]));
  // 0.4.9 (owner, 12-12: "hoe kunnen we dat dynamisch oplossen?", also for
  // other inverters): a reading above 0 W that Homey has not seen change
  // for 30 minutes is stale, whatever the device. A real solar reading
  // moves by a few watts within minutes.
  const stale = pvAc.map(r => {
    const cap = byId.get(r.deviceId)?.capabilities[r.capability];
    const at = cap?.lastUpdated ? Date.parse(cap.lastUpdated) : NaN;
    return (
      Number.isFinite(at) &&
      nowS * 1000 - at > PV_STALE_MS &&
      (capValue(byId, r) ?? 0) > 0
    );
  });
  if (storage === null) return stale;
  const byKey = new Map(storage.listSignals().map(s => [s.key, s.id]));
  const last = nowS - (nowS % 900) - 900; // last complete quarter
  return pvAc.map((r, i) => {
    if (stale[i]) return true;
    const pid = byKey.get(keyOf(r));
    const mid = byKey.get(meterKeyOf(keyOf(r)));
    if (pid === undefined || mid === undefined) return false;
    // A day back: the meter's readings of a day show its resolution.
    const rows = storage.readAggregatesFor(
      'quarter',
      [pid, mid],
      last - 86400,
      last + 900
    );
    const power = rows.filter(a => a.signalId === pid);
    if (
      !hangingQuarters(
        power,
        rows.filter(a => a.signalId === mid)
      ).has(last)
    ) {
      return false;
    }
    const hung = power.find(a => a.ts === last)?.mean ?? null;
    return hung !== null && capValue(byId, r) === hung;
  });
}

/**
 * 0.4.3: the same from the meters alone (for "Nu" on tab Overzicht).
 * 0.4.4: `pvZero[i]` true = AC source i counts as 0 W (dark or a
 * hanging reading, `pv-guard.ts`).
 */
export function houseFrom(
  keys: ShadowSources['houseKeys'],
  devices: readonly DeviceSnapshot[],
  pvZero: readonly boolean[] = []
): number | null {
  const byId = new Map(devices.map(d => [d.id, d]));
  const { grid, pvAc, batteryAc } = keys;
  if (grid === null) return null;
  const parts = [
    capValue(byId, grid),
    ...pvAc.map(r => capValue(byId, r)),
    ...batteryAc.map(r => capValue(byId, r)),
  ];
  if (parts.some(p => p === null)) return null;
  const g = parts[0]!;
  const pv = pvAc.reduce((s, _r, i) => s + (pvZero[i] ? 0 : parts[1 + i]!), 0);
  const bat = batteryAc.reduce(
    (s, _r, i) => s + parts[1 + pvAc.length + i]!,
    0
  );
  return Math.max(0, g + pv - bat);
}

/** 0.4.27: a temperature sensor (°C) read within 3 hours, or null. */
export function sensorTemperature(
  ref: RoleRef | null,
  devices: readonly DeviceSnapshot[],
  nowMs: number
): number | null {
  if (ref === null) return null;
  const cap = devices.find(d => d.id === ref.deviceId)?.capabilities[
    ref.capability
  ];
  // A sensor without a value (null) is no reading, and not 0 °C.
  const v = cap?.value;
  const at = cap?.lastUpdated ? Date.parse(cap.lastUpdated) : NaN;
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  if (!Number.isFinite(at)) return null;
  if ((nowMs - at) / 60000 > TEMP_MAX_AGE_MIN) return null;
  return v;
}

/** Cell temperature (°C) from the battery temperature role, or null. */
export function cellTemperature(
  sources: ShadowSources,
  devices: readonly DeviceSnapshot[],
  nowMs: number
): number | null {
  const v = sensorTemperature(sources.tempRef, devices, nowMs);
  return v === null ? null : Math.round((v - TEMP_OFFSET_C) * 10) / 10;
}

/**
 * Measured charge ceiling: only when the cells are cold. 0.3.3:
 * threshold and ceiling are settings (defaults 10 °C and 1 600 W).
 * 0.4.27: only when the temperature per quarter cannot be said.
 */
export function measuredCeiling(
  cellT: number | null,
  coldC = COLD_CELL_C,
  coldW = COLD_CEILING_W
): ((socFraction: number) => number) | undefined {
  if (cellT === null || cellT >= coldC) return undefined;
  return () => coldW;
}

export interface ShadowRunRecord {
  a0: string; // action in the current quarter
  x0: number;
  soc0: number; // planned SoC at the end of the current quarter
  n: number;
  safe?: string;
  /**
   * "dd-mm hh:mm-hh:mm ACTION soc%" per block, joined by " · ". 0.3.6: day
   * before month (was "mm-dd") and the charge at the end of the block.
   * 0.4.27: a charging block the group of the battery holds back ends with
   * "c1100x4": in 4 quarters less, at the lowest 1 100 W. After it, the
   * same for the user's own limit (Peak shaving): "p1450x8".
   */
  blocks: string;
  /** 0.4.27: x0 held back by the group to this many W. */
  w0?: number;
  /** x0 held back by the user's own limit to this many W. */
  p0?: number;
  /** 0.3.6: backup reserve (%) the plan kept, when above the lower limit. */
  res?: number;
  /** 0.3.6: lower limit (%) the battery discharges to. */
  min?: number;
  /** 0.3.7: upper limit (%) the plan charges to. */
  max?: number;
  cost?: number;
  refCost?: number;
  /** 0.3.0: cost − value of the end charge, plan and self-consumption only. */
  net?: number;
  refNet?: number;
  soc: number | null;
  house: number | null;
  cellT: number | null;
  prof: string; // profile days used: "w5 e1", "w12 e4 (Insights 9)"
  /** 0.3.3: settings that differ from the script, e.g. "minProfitEur=0.03". */
  set?: string;
  /** 0.4.1: the weekly schedule: what holds now and how many quarters it fixes. */
  sch?: string;
  /** 0.4.27: the action the plan started from, when not SELF. */
  st?: string;
  /** 0.6.9: so many of its quarters are on a guessed price. */
  gq?: number;
  /**
   * 0.4.24: runs in progress the plan reckons with, e.g.
   * "Wasmachine: nog ± 0,8 kWh, klaar ± 12:30".
   */
  runs?: string;
  /**
   * 0.4.27: runs set ready for later that the plan reckons
   * with, e.g. "Wasmachine 04:15, ± 1,3 kWh".
   */
  plr?: string;
  /**
   * 0.4.25: a run on the group of the battery caps charging,
   * e.g. "in 4 kwartieren langzamer laden, op zijn laagst 1 100 W
   * (Wasmachine)".
   */
  grp?: string;
  /**
   * 0.4.27: the cold holds the charging back, e.g. "accu nu 9,6 °C,
   * bij het begin van het laden (03:45) naar verwachting 9,9 °C: de eerste
   * 2 kwartieren laden met hooguit 1 590 W, daarna 2 400 W".
   */
  cold?: string;
}

/**
 * Why there is no plan, for the page; the planner's own words in Dutch.
 * 0.6.10: it is kept in the record of the run, so always in the plain tone.
 */
const safeReason = (plan: PlanResult, lang: TextLang): string => {
  const reason = plan.reason ?? '?';
  return inPlain(() =>
    lang === 'en' ? planReasonEn(reason) : planReason(reason)
  );
};

export function runRecord(
  plan: PlanResult,
  learn: LearnResult,
  cellT: number | null,
  minPct: number | null = null,
  maxPct: number | null = null,
  lang: TextLang = 'nl',
  /** 0.6.9: for the net to show (`shownNet`); none = the planner's own. */
  config: Parameters<typeof shownNet>[2] | null = null
): ShadowRunRecord {
  const r0 = plan.rows[0];
  const r2 = (x: number): number => Math.round(x * 100) / 100;
  const dm = (d: string): string => `${d.slice(8, 10)}-${d.slice(5, 7)}`;
  const fairRef = plan.refRes ?? plan.ref;
  const net = (x: PlanTotals): number =>
    r2(config === null ? x.netEur : shownNet(plan, x, config));
  const guessedQ = plan.rows.filter(r => r.g === 1).length;
  return {
    a0: r0?.a ?? 'SELF',
    x0: r0?.x ?? 0,
    ...(r0?.w !== undefined ? { w0: r0.w } : {}),
    ...(r0?.pw !== undefined ? { p0: r0.pw } : {}),
    soc0: r0?.soc ?? plan.inp.soc ?? 0,
    n: plan.n,
    ...(plan.safe ? { safe: safeReason(plan, lang) } : {}),
    blocks: plan.blocks
      .map(
        b =>
          `${dm(b.date)} ${b.startHm}-${b.endHm} ${b.a} ${Math.round(b.socEnd)}%` +
          (b.cap ? ` c${b.cap.w}x${b.cap.n}` : '') +
          (b.lim ? ` p${b.lim.w}x${b.lim.n}` : '') +
          // 0.6.9: full (`plan-show.ts`); still a charge for what reads it.
          (b.full ? ' f' : '')
      )
      .join(' · '),
    ...(plan.inp.rs !== undefined ? { res: plan.inp.rs } : {}),
    ...(minPct !== null
      ? { min: Math.max(minPct, plan.inp.fd ?? minPct) }
      : {}),
    ...(maxPct !== null ? { max: maxPct } : {}),
    ...(plan.plan ? { cost: r2(plan.plan.costEur) } : {}),
    // 0.4.4: "without steering" keeps the backup reserve as the plan
    // does (refRes); without a reserve it is the script's comparison.
    ...(fairRef ? { refCost: r2(fairRef.costEur) } : {}),
    ...(plan.plan ? { net: net(plan.plan) } : {}),
    ...(fairRef ? { refNet: net(fairRef) } : {}),
    ...(plan.inp.st !== undefined ? { st: plan.inp.st } : {}),
    ...(guessedQ > 0 ? { gq: guessedQ } : {}),
    soc: plan.inp.soc,
    house: plan.inp.houseNow === null ? null : Math.round(plan.inp.houseNow),
    cellT,
    prof:
      `w${learn.n.werkdag} e${learn.n.weekend}` +
      (() => {
        const ins = learn.days.filter(
          d => d.source === 'insights' && learn.used.includes(d.date)
        ).length;
        return ins > 0 ? ` (Insights ${ins})` : '';
      })(),
  };
}

// --- comparison with what the battery really did ---------------------------

export type Category = 'SELF' | 'HOLD' | 'CHARGE' | 'OTHER';

export interface QuarterCompare {
  t: number; // quarter start, epoch s
  hm: string;
  app: string; // action of the shadow plan
  done: string; // what the battery was told (mode, setpoint)
  same: boolean;
}

export function categoryOf(action: string): Category {
  if (action === 'SELF') return 'SELF';
  if (action === 'HOLD') return 'HOLD';
  if (/^G\d+$/.test(action)) return 'CHARGE';
  return 'OTHER';
}

/**
 * A told action as category and words, for the comparison per quarter.
 * 0.5.0: `sale` = the app sold to the grid in this quarter (Live):
 * a discharge then is that sale (shadow-report.ts knows it).
 */
export function toldText(
  a: Action | null,
  sale = false
): { category: Category; text: string } | null {
  if (a === null) return null;
  if (a.kind === 'SELF') return { category: 'SELF', text: 'zelfconsumptie' };
  if (a.kind === 'HOLD') return { category: 'HOLD', text: 'bewaren' };
  if (a.kind === 'CHARGE') {
    return { category: 'CHARGE', text: `laden ${a.w} W` };
  }
  return {
    category: 'OTHER',
    text: sale ? saleText(a.w) : `ontladen ${a.w} W`,
  };
}

/**
 * Per quarter: the shadow plan's action (first run in the quarter) against
 * what the battery really did in that quarter (0.4.19: from the
 * meters, whoever steered; before, what the scripts told it).
 */
export function compareQuarters(
  runs: readonly ContextRow[],
  actual: ReadonlyMap<number, Action>,
  timeZone: string
): QuarterCompare[] {
  const firstRun = new Map<number, ShadowRunRecord>();
  for (const r of runs) {
    const q = r.ts - (r.ts % 900);
    if (firstRun.has(q) || r.value === null) continue;
    try {
      firstRun.set(q, JSON.parse(r.value) as ShadowRunRecord);
    } catch {
      // A broken row is skipped, never fatal.
    }
  }
  const out: QuarterCompare[] = [];
  for (const q of [...firstRun.keys()].sort((a, b) => a - b)) {
    const run = firstRun.get(q)!;
    if (run.safe) continue;
    const done = toldText(actual.get(q) ?? null);
    if (done === null) continue;
    // 0.4.27: held back by the group: the power it really had; also by the
    // user's own limit.
    const w0 = run.w0 ?? run.p0;
    const app = w0 === undefined ? run.a0 : w0 > 0 ? `G${w0}` : 'HOLD';
    out.push({
      t: q,
      hm: localTime(q * 1000, timeZone).hm,
      app,
      done: done.text,
      same: categoryOf(app) === done.category,
    });
  }
  return out;
}

// --- the service -----------------------------------------------------------

/** The app's own solar forecast (0.3.1, lib/solar/service.ts). */
export interface SolarQuarterSource {
  quarters(
    nowMs: number,
    n: number
  ): { ac: number[]; dc: number[]; route: string } | null;
  /** 0.4.4: the sun below the horizon at the panels in [startS, endS). */
  isDark?(startS: number, endS: number): boolean;
  /** 0.4.27: the outdoor temperature forecast (°C) per quarter. */
  outdoor?(nowMs: number, n: number): Array<number | null> | null;
  /** 0.5.6: date → day mean outdoor temperature, past and ahead. */
  dayTemps?(): ReadonlyMap<string, number>;
  /** 0.5.1: why there is no forecast (lib/solar/resilience.ts). */
  noSunNote?(nowMs: number): string;
  /** 0.6.10: for the messages about the weather (`weather-run.ts`). */
  weatherNow?(nowMs: number): WeatherNow;
}

/** The Homey Energie reads the shadow needs (HomeyWebApi has them). */
export interface EnergyPriceSource {
  getDynamicElectricityPrices(date: string): Promise<unknown>;
  getDynamicElectricityUserCosts(): Promise<unknown>;
  /** The feed-in formula, only to show it (0.3.2). */
  getDynamicElectricityExportedUserCosts?(): Promise<unknown>;
  /** 0.7.2: the money of this Homey (`price-money.ts`). */
  getCurrency?(): Promise<unknown>;
}

/** The local date after `date` (YYYY-MM-DD), calendar arithmetic only. */
export function nextDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + 1)).toISOString().slice(0, 10);
}

export interface EnergyPrices {
  prices: number[];
  route: string;
  /** What was read, for the Prices tab (0.3.2). */
  days: EnergyDay[];
  formula: Formula | null;
}

/**
 * The cost formula of the user; null without one. 0.7.2: `unset`: whether an
 * error only says that nobody filled one in. Then the prices count as they are,
 * as "Begin hier" says; a new user with a dynamic contract was told to switch
 * his prices on, for ever.
 */
async function costFormulaOf(
  energy: EnergyPriceSource,
  unset?: (error: unknown) => boolean
): Promise<Formula | null> {
  try {
    return readUserCosts(await energy.getDynamicElectricityUserCosts());
  } catch (error) {
    if (unset?.(error) === true) return null;
    throw error;
  }
}

/**
 * Import prices per quarter from now out of Homey Energie (0.3.0): today's
 * prices, tomorrow's when Homey has them (after ± 13:00), with the user's
 * cost formula. Throws when today's prices or the formula cannot be read.
 * 0.7.0: no `prices` within an hour that Homey left out; `days` has the rest.
 */
export async function loadEnergyPrices(
  energy: EnergyPriceSource,
  nowMs: number,
  zone: string,
  lang: TextLang = 'nl',
  /** 0.6.9: told the formula, also when the prices then fail. */
  seen?: (formula: Formula | null) => void,
  /** 0.7.2: see `costFormulaOf`. */
  unset?: (error: unknown) => boolean
): Promise<EnergyPrices> {
  const formula = await costFormulaOf(energy, unset);
  seen?.(formula);
  const today = localTime(nowMs, zone).date;
  const days: EnergyDay[] = [
    parseEnergyPrices(await energy.getDynamicElectricityPrices(today)),
  ];
  let tomorrowKnown = true;
  try {
    days.push(
      parseEnergyPrices(
        await energy.getDynamicElectricityPrices(nextDate(today))
      )
    );
  } catch {
    tomorrowKnown = false; // not published yet: Homey answers 500 NotFound
  }
  const q = energyQuarterPrices(days, formula, nowMs);
  const t0 = nowMs - (nowMs % 900_000);
  const tomorrowStart = days[1]?.slots[0]?.t;
  const nTomorrow =
    tomorrowStart === undefined
      ? 0
      : Math.max(
          0,
          q.prices.length - Math.round((tomorrowStart - t0) / 900_000)
        );
  return {
    prices: q.prices,
    route: energyRoute(
      {
        intervalMin: q.intervalMin,
        quarters: q.prices.length,
        tomorrow: tomorrowKnown ? nTomorrow : null,
        formula: formula === null ? null : formula.text,
      },
      lang
    ),
    days,
    formula,
  };
}

/** 0.7.2: what the battery itself reads from the grid meter is of now (ms). */
const OWN_GRID_FRESH_MS = 2 * 60_000;

export interface ShadowDeps {
  settings: () => {
    get(key: string): unknown;
    /** 0.4.0: back to shadow after a fall back (Homey's own settings). */
    set?(key: string, value: unknown): void;
  };
  /** 0.4.0: the app's battery device, for live steering. */
  battery?: () => LiveBattery | null;
  /**
   * 0.5.6: every battery device of the app, so that with more than
   * one paired the steering writes to the one the plan reads. Absent, or
   * one device: `battery`, as before.
   */
  batteries?: () => BatteryHandle[];
  /**
   * 0.4.0: one device, for the minute check (grid meter, socket). 0.7.1: null
   * when Homey has no such device for the app; it throws when Homey does not
   * answer.
   */
  device?: (id: string) => Promise<DeviceSnapshot | null>;
  /** 0.4.0: a message on Homey's timeline. */
  notify?: (text: string) => Promise<void>;
  /**
   * 0.4.6: a message of a kind, on the timeline and/or the flow card
   * as chosen on the tab Meldingen (app.ts); without it `notify`.
   * 0.6.10: `mark` when it has to be found again (`message-event.ts`).
   */
  message?: (kind: MessageKind, text: string, mark?: string) => Promise<void>;
  /** 0.4.1: fire the flow trigger "the app fell back to self-consumption". */
  fellBack?: (reason: string) => void;
  /**
   * 0.4.7: the cheapest start of the coming hours begins now for a
   * device that can wait (flow trigger "a good moment for … begins").
   */
  applianceGood?: (view: ApplianceView, text: string) => void;
  /** 0.4.17: fire the flow trigger "the group of the battery is overloaded". */
  groupOverload?: (o: GroupOverload) => void;
  /** Peak shaving: the house takes more than the user's limit (W). */
  houseOver?: (houseW: number, limitW: number) => void;
  /**
   * 0.4.24: a run in progress of a device that can wait, from the
   * app's run watch (null = not running), so the plan reckons with it.
   */
  running?: (id: string) => { sinceMs: number; kwh?: number } | null;
  /**
   * 0.4.27: the plug of a device that can wait shows that it
   * waits for its delayed start (null = it does not), from the run watch.
   */
  waiting?: (id: string) => { sinceMs: number } | null;
  /** 0.5.6: fire the flow trigger "Not at home went on / off". */
  awayChanged?: (change: AwayChange) => void;
  /** 0.6.2: fire the flow trigger "a report is ready" (and the timeline). */
  reportReady?: ReportReady;
  /** 0.7.7: after every plan run, also one without a plan (flow cards). */
  ran?: () => void;
  /** 0.7.7: the figures of yesterday are in: once a day (flow card). */
  dayReady?: (e: EvalDay, text: string) => void;
  /** 0.5.6: Homey's language, for the texts of Not at home. */
  language?: () => string;
  /** 0.7.2: `homey.platformVersion` (`live-needs.ts`); absent: a new Homey. */
  platform?: () => number | undefined;
  storage: () => Storage | null;
  devices: () => Promise<DeviceSnapshot[]>;
  /**
   * 0.7.2: what Homey says of a device that is not in its list: gone, or not
   * shared with this app (`webapi/device-sight.ts`). Only for the words.
   */
  sight?: () => Pick<DeviceSight, 'known' | 'look'> | null;
  /** Homey Energie's dynamic prices and cost formula (0.3.0). */
  energy?: () => EnergyPriceSource;
  /**
   * A second list of prices, in the shape of `pbth-api.ts`. 0.7.2: the app has
   * none (Power by the Hour is out); the simulations give the plan its prices
   * this way.
   */
  dapPrices?: () => Promise<unknown>;
  /** The own solar forecast (0.3.1). */
  solar?: () => SolarQuarterSource | null;
  timeZone: () => string;
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  /**
   * 0.5.6: room between the heavy steps of a plan run that learns
   * (`diag/breath.ts`): memory is given back and the run really waits a
   * moment, so those steps do not come on top of each other. Without it the
   * run goes on at once, as before; the plan is the same either way.
   */
  breath?: () => Promise<void>;
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

/** 0.4.17: the group of the battery, for the page. */
export interface GroupView {
  settings: GroupSettings;
  reading: GroupReading | null;
  /** Each plug on the group now (W, null = no reading). */
  plugs: GroupPlugView[];
  socketName: string | null;
  /**
   * The ceiling now (W, 0 = hold) and since when; 0.4.27: `failed` while
   * the battery has not confirmed it (the app tries every minute).
   */
  cap: { w: number; sinceMs: number; failed: boolean } | null;
  /** The app may lower the charging now (Live, or the option). */
  mayAct: boolean;
  whyNot: string | null;
  lastOver: { atMs: number; amps: number; capW: number | null } | null;
  out: { atMs: number; names: string[] } | null;
}

export interface GroupPlugName {
  id: string;
  name: string;
}

/** 0.4.27: the proposal "which plugs are on the group". */
export interface GroupFindView {
  /** The battery's plug and the grid meter are recorded (else no search). */
  socket: boolean;
  found: {
    fromS: number;
    toS: number;
    sure: GroupPlugName[];
    unsure: GroupPlugName[];
  } | null;
}

/** 0.4.3: "Nu" on tab Overzicht (W; socket and battery: + = charging). */
export interface NowReading {
  at: number;
  socPct: number | null;
  batteryW: number | null;
  p1W: number | null;
  socketW: number | null;
  pvAcW: number | null;
  /** 0.4.8: solar straight on the battery (DC, role pv_dc), W. */
  pvDcW?: number | null;
  houseW: number | null;
  /**
   * 0.4.4: the AC solar the meters claim but the app does not count
   * (the sun is down, or the reading hangs), W; absent when none.
   */
  pvIgnoredW?: number;
  /**
   * 0.5.6, only with a set: each battery; `socPct` and `batteryW`
   * above are then the set's (weighted by energy, added up).
   */
  batteries?: NowBattery[];
  /**
   * 0.6.8: absent while the battery can be reached and its data are fresh
   * (then the values above are of now).
   */
  batteryAway?: BatteryAway;
}

/** 0.6.8: the battery's own values are of an earlier moment. */
export interface BatteryAway {
  /** It answers, but its data are old; else it cannot be reached. */
  old: boolean;
  /** Its last data (ms), when known. */
  sinceMs: number | null;
  /** Its plug shows that it charges meanwhile (W); null: not, or not known. */
  chargesW: number | null;
  /**
   * 0.7.2: what its own plug measures now (W, + = in); null without a plug, or
   * when that says nothing of now either. Only for the words on the page.
   */
  plugW?: number | null;
}

export interface ShadowStatus {
  enabled: boolean;
  lastRunAt: number | null;
  /**
   * 0.6.9: when a run last made a plan, and when one last ran in Uit. A run
   * that fails sets `lastRunAt` too, so that says nothing about the plan
   * (`lib/view/app-faults.ts`).
   */
  lastOkAt?: number | null;
  lastOffAt?: number | null;
  /**
   * 0.6.9: the last run made an empty plan, because there are hardly any
   * prices left (`planner.ts`, minSlots): no good plan either.
   */
  pricesShort?: boolean;
  lastError: string | null;
  /**
   * P20 (first use): `lastError` as a code the page has words for
   * (`profile-wait.ts`); null or absent for any other text.
   */
  errorCode?: StatusCode | null;
  /** 0.7.2: the battery is added, but Homey does not let the app see it. */
  batteryHidden?: boolean;
  /** 0.7.2: the grid meter measured nothing yesterday, not even a fridge. */
  deadMeter?: boolean;
  /**
   * P20: with `errorCode` profile_wait, when the first plan is expected;
   * status only, the plan run is the same.
   */
  wait?: ProfileWait | null;
  notes: string[];
  last: ShadowRunRecord | null;
  plan: PlanResult | null;
  sources: {
    price: string | null;
    battery: string | null;
    /** 0.3.5: for the comparison on the Data page. */
    batteryId?: string;
  } | null;
  /** How prices and solar were read in the last run (0.2.13). */
  routes?: { price: string; solar: string[] } | null;
  /** Today's and tomorrow's prices in a few numbers (0.3.2). */
  prices?: PriceSummary | null;
  /** 0.6.9: the day the plan counts with guessed prices for; null: none. */
  guess?: GuessView | null;
  /**
   * 0.6.9: Homey Energie has a purchase formula, as last read or, while it
   * does not answer, as kept. Then there is a contract: without prices the
   * page does not ask to turn one on.
   */
  hasFormula?: boolean;
  /**
   * 0.3.9 (phase C, step 1): what the app would write to the battery now,
   * on paper (it writes nothing), and why.
   */
  paper?: { record: PaperRecord; state: ExecState } | null;
  /**
   * 0.4.2: grid (P1) and battery socket (W) as read in the last
   * run, for "Nu" on tab Overzicht; null when the role has no meter.
   */
  meters?: { at: number; p1W: number | null; socketW: number | null } | null;
  /** 0.4.0: the main switch and live steering. */
  steer?: {
    mode: EmsMode;
    selfMode: SelfMode;
    noOtherEms: boolean;
    live: LiveStatus;
    /**
     * 0.5.3 (review): the group guard may lower the charging now (a
     * shared group, and it may act), also in Off, Shadow or a Live that
     * waits; for the Nu card, as of the last group check.
     */
    groupMayAct?: boolean;
    /**
     * 0.5.5 (the maker, 18-12): the battery charges from the grid by
     * itself below 8 % (its protection, protect.ts), as of the last plan
     * run; null when not.
     */
    protect?: ProtectCharge | null;
    /**
     * 0.5.5: the battery's own schedule by the schedule watch (hourly),
     * and while Live steers one Sunpura sent meanwhile (control-foreign.ts).
     */
    schedule?: ScheduleStatus | null;
    /**
     * 0.6.9: the app stopped steering, and the battery did not go back to
     * self-consumption yet (the run that does it comes, or it is away).
     */
    pending?: true;
    /** 0.6.7: store the sun while the plan holds; absent: never used. */
    sun?: SunView;
    /** 0.6.9: the small charge set for an empty battery (ms). */
    emptyCharge?: { fromMs: number; toMs: number };
    /** 0.7.2: the empty battery waits for the plan, that charges then (ms). */
    emptyWait?: number;
    /** Peak shaving; absent: never used. */
    shave?: ShaveView;
  } | null;
  /** 0.4.7: why, per block of `plan.blocks`, in plain words. */
  reasons?: string[] | null;
  /** 0.7.0: the same as one reason with its numbers (`because.ts`). */
  because?: Array<Because | null> | null;
  /** 0.4.28: why the plan charges nothing from the grid, in numbers. */
  noCharge?: NoCharge | null;
  /** 0.5.4: the numbers behind the reasons, for the chart notes. */
  planNotes?: PlanNotes | null;
  /** 0.4.7: the big consumers, what they learned and the advice. */
  appliances?: ApplianceView[] | null;
  /**
   * 0.4.19: what the battery really did per quarter (meters), the
   * last three days: [epoch s, SELF | HOLD | G1200 | D800].
   */
  actual?: Array<[number, string]>;
  /** 0.4.21: Homey Energie's feed-in formula and whether it is used. */
  exportRule?: { text: string | null; usable: boolean; note: string | null };
  /** 0.6.9: last year's energy tax is still in the purchase formula. */
  energyTax?: EnergyTaxChange | null;
  /**
   * 0.4.27: the supplier whose feed-in rule the app uses after net
   * metering (tab Prijzen en kosten, Rekenhulp), or null. With a yearly
   * limit also the kWh fed back so far this year, counted since `soldFrom`
   * (epoch s); null when the grid meter's counter is not recorded.
   */
  feedIn?: FeedInStatus | null;
  /**
   * 0.4.8 (owner, 12-12: users forget to tick plugs): devices with a power
   * and an energy meter that the app does not record, by name.
   */
  appliancesUnrecorded?: UnrecordedPlug[] | null;
  /**
   * 0.6.10: the ones ticked that have no recorded minute yet, so in neither
   * list; absent when there is none.
   */
  appliancesWaiting?: UnrecordedPlug[];
  /** 0.5.7: the devices the user hid; absent when there is none. */
  appliancesHidden?: UnrecordedPlug[];
  /**
   * P20: the watched devices that stopped reporting
   * (`stale-devices.ts`); absent when there is none.
   */
  staleDevices?: StaleDevice[];
  /** 0.7.2: Live steers without any grid reading (`no-grid.ts`), as long as. */
  noGrid?: NoGrid | undefined;
  /** P20: new plugs that may replace one of those; absent when none. */
  plugHints?: ReplaceHint[];
  /**
   * 0.4.14: sluipverbruik and use per plug over the last
   * completed days (`usage.ts`), worked out once an hour.
   */
  usage?: UsageView | null;
  /** 0.4.29: the lamps in Homey without a meter. */
  lamps?: LampsView | null;
  /** 0.4.27: the consumption profile the plan counts with. */
  profile?: ProfileView | null;
  /**
   * 0.4.29: public holidays on a working day, from today up to the
   * end of the plan (at least tomorrow): the house then counts as in the
   * weekend.
   */
  holidays?: HolidayNote[];
  /**
   * 0.5.6: Not at home, on now or planned: the periods and the house
   * load the plan counts with in them (`away-run.ts`); null when none.
   */
  away?: AwayView | null;
  /** 0.4.15: today so far in kWh, self-sufficiency, own sun used. */
  today?: EnergyTotals | null;
  /**
   * 0.4.27: which percentage of the solar forecast would have earned
   * the most over the past days (`solar-replay.ts`).
   */
  solarEuro?: EuroAdvice | null;
  /** 0.4.27: what each strategy would have cost, last 7 days. */
  strategies?: StrategyView | null;
  /**
   * 0.5.6: what other values of the plan settings would have cost over the
   * past days (`tune.ts`), for tab Instellingen.
   */
  tune?: TuneView | null;
  /**
   * 0.5.6: the batteries, only with more than one paired or a
   * Master with Slaves (`battery-set-read.ts`); absent with one battery.
   */
  batteries?: BatteriesView | null;
  /**
   * P20 (question A): the charge counted from the battery's energy meters
   * (`soc-track.ts`), for "leeg om" on the page and in the widget only;
   * the plan keeps the shown charge. Null without an anchor, with a set,
   * and (0.6.3) when the count is not good for it: no empty moment since
   * the charge was last above 80 %, or not known after a restart.
   */
  socEst?: number | null;
  /**
   * 0.6.7: above 80 % since the battery was last empty (`soc-high.ts`), for
   * the words "niet eerder dan ±" only. Null = not known, or a set.
   */
  highSinceEmpty?: boolean | null;
}

/** 0.4.27: the feed-in rule in use, for the page. */
export interface FeedInStatus {
  supplier: string;
  name: string;
  yearKwh: number | null;
  soldKwh: number | null;
  soldFrom: number | null;
}

const RUN_EVERY_MS = 5 * 60 * 1000;
/** 0.4.27: the solar replay works between 01:00 and 06:00 local. */
const REPLAY_FROM_S = 3600;
const REPLAY_TO_S = 6 * 3600;
/** 0.4.9: a solar reading above 0 W unchanged this long is stale. */
export const PV_STALE_MS = 30 * 60_000;
/** 0.4.8: how long one "Nu" reading is shared (page and widgets). */
export const NOW_CACHE_MS = 8_000;
const RUN_OFFSET_MS = 90 * 1000; // after the scripts' run (1 min past)
/** 0.7.2: a number of the solar panels is one of now (`roofW`). */
const ROOF_FRESH_MS = 90_000;
/** 0.7.2: the battery had time to connect after a start (`handBackSoon`). */
const HAND_BACK_SOON_MS = 15_000;
/** 0.6.9: a battery (3.5 min) and its plug (5 min) may show it so late. */
const CHARGE_SETTLE_MS = 6 * 60 * 1000;
const LEARN_EVERY_MS = 60 * 60 * 1000;
// Phase B (0.3.4): how far back, how many days per run, how often.
export const EVAL_DAYS = 14;
// 0.4.4: 7 (was 2): after a new version all 14 days are worked out again
// within half an hour; a day takes a few hundred quarter rows.
const EVAL_PER_RUN = 7;
const EVAL_EVERY_MS = 30 * 60 * 1000;
// 0.6.9: days further back that were worked out by an older version are done
// again too, a few at a time after the last EVAL_DAYS, so that the sums of a
// month or a year never hold days counted in two ways. Once per version.
const EVAL_REDO_DAYS = 60;
const EVAL_REDO_PER_RUN = 2;
const EVAL_REDO_META = 'evalRedone';
/** 0.4.27: what Live still has to hand back (`LiveDeps.due`). */
const LIVE_DUE_META = 'liveDue';
/** 0.5.6: which battery device that was, with several paired. */
const LIVE_PIN_META = 'livePin';
/** 0.7.2: the battery the plan went by, for who never chose (`choiceOf`). */
const BATTERY_USED_META = 'batteryUsed';
// 0.7.2: the open questions of Live (`live-needs.ts`) that were told.
const NEEDS_TOLD_META = 'liveNeedsTold';
/** 0.7.2: the meter that was told to measure nothing (`grid-silent.ts`). */
const SILENT_TOLD_META = 'gridSilentTold';
/** 0.5.5: what the app keeps of Sunpura's schedules while Live steers. */
const FOREIGN_META = 'liveSchedule';
/** 0.5.6: the temperature part was on ('1') or off ('0') at the last run. */
export const TEMP_META = 'profileTempOn';
/** 0.4.27: a check of the group guard that hangs blocks the next this long. */
const GROUP_BUSY_MAX_MS = 5 * 60 * 1000;
/** 0.4.27: a day without prices or meters is tried again after this. */
const STRAT_RETRY_MS = 6 * 60 * 60 * 1000;
/** 0.6.2: the report step waits at most this long for the prices of a day. */
export const REPORT_PRICES_MS = 15_000;
/** 0.6.4: a replacement waits at most this long for a quiet moment. */
export const GATE_MAX_MS = 90_000;
const GATE_LOOK_MS = 250;
/** 0.6.2: no fault: this day of the report waits for a later run. */
class ReportLater extends Error {}

export class ShadowService implements ReplaceHost {
  private timer: unknown = null;
  private running = false;
  /** 0.6.2: `timer` was set by kick() (within a second). */
  private soon = false;
  /** 0.4.27: kick() during a run: once more right after it. */
  private again = false;
  private stopped = false;
  private learned: {
    at: number;
    result: LearnResult;
    profile?: ProfileView | null;
  } | null = null;
  // 0.5.6: the calm profile, per learn round, plug round, switch and
  // the quarters with nobody home.
  private tuned: {
    learn: LearnResult;
    appAt: number;
    smart: boolean;
    away: ((date: string, slot: number) => boolean) | undefined;
    result: CalmResult;
  } | null = null;
  // 0.5.6: the temperature part was on in the run before (hysteresis).
  private tempOn: boolean | undefined;
  // 0.4.8: the last "Nu" reading, shared for a few seconds.
  private nowCache: { at: number; value: NowReading | null } | null = null;
  // 0.4.7: what the plugs learned, once an hour.
  private appLearned: { at: number; map: Map<string, Learned> } | null = null;
  // 0.4.14: sluipverbruik and use per plug, once an hour.
  private usage: { at: number; view: UsageView | null } | null = null;
  // P20: since when each device is unavailable (memory only).
  private unavailableSince: Record<string, number> = {};
  /** 0.4.29: what counts as the use of a device, from the last plan run. */
  private useFrom: {
    keys: LearnKeys;
    plugs: ApplianceDevice[];
    lamps: UseSource[];
  } | null = null;
  /** 0.4.29: today so far, worked out when the page asks. */
  private useToday: { run: number | null; view: UsageToday | null } | null =
    null;
  /** 0.4.29: the peaks no plug explains, one day per run. */
  private readonly peaks = new UnknownPeaks();
  /** 0.7.2: the names of peaks as this app stored them itself. */
  private peakNamesKept: string | null = null;
  // 0.4.27: what the battery takes in the cold (meta `cold_learned`);
  // undefined = not read from the database yet.
  private cold: ColdLearned | null | undefined;
  /** 0.5.5: what the last plan run saw of the cold, for the card. */
  private coldLast: ColdSeen | null = null;
  // 0.3.3: what Homey Energie gave in the last run, and which dates'
  // forecast and real prices were kept already.
  /** 0.6.9: the cost formula as last read; undefined: not read yet. */
  private costFormula: Formula | null | undefined = undefined;
  /**
   * 0.6.9: the same with the kept real prices for a day Homey did not give
   * now (`price-kept.ts`): for this plan only, never kept again.
   */
  private planEnergy: KeptEnergy | null = null;
  private lastEnergy: { days: EnergyDay[]; formula: Formula | null } | null =
    null;
  private loggedForecast: string | null = null;
  private loggedActual: string | null = null;
  /** 0.6.9: of so many quarters of it. */
  private loggedN = 0;
  /** 0.6.9: the prices that are not there yet (`price-guess.ts`). */
  private readonly guess = new GuessRun();
  /** 0.7.0: those the last plan counts with; the page has the last one. */
  private planGuesses: GuessView[] = [];
  // 0.3.4 (phase B): when the past days were last looked at.
  private evaluatedAt = 0;
  /** 0.6.9: older days still to be done again (date → ts of its row). */
  private evalRedo: Array<{ date: string; ts: number }> | null = null;
  /** 0.7.0: days tried since the start for the kWh of their split. */
  private readonly bareTried = new Set<string>();
  /** 0.4.27: the strategies per day, read once a day; what failed when. */
  private strat: {
    today: number;
    days: Map<string, StrategyDay>;
    failed: Map<string, { at: number; day: MissingDay }>;
    /** 0.6.9: the mean price per day as kept, read again after a while. */
    means: { at: number; of: Map<string, number> } | null;
  } | null = null;
  private forecastDay: string | null = null;
  /** 0.4.29: the date up to which the energy per day is kept. */
  private energyKept: string | null = null;
  // 0.4.27: the past days planned again per percentage of the sun.
  private readonly replay = new SolarReplay();
  // 0.5.6: the past days planned again per value of a plan setting, and
  // the efficiency the app measured (read once a day).
  private readonly tune = new TuneReplay();
  private tuneEta: { day: string; pct: number | null } | null = null;
  /** 0.4.29: the strategies and the solar advice never in one run. */
  private readonly heavy = new HeavyTurn();
  /** 0.6.2: the meters of the last run, for a day of the report. */
  private reportFrom: ReportFrom | null = null;
  /** 0.7.7 (M178): the same of the last run that knew it, for `reportDaySource`. */
  private reportDayFrom: ReportFrom | null = null;
  private reportStarted = false;
  private reportBusy = false;
  private reportError: string | null = null;
  private signalError: string | null = null;
  /** 0.5.0: the grid meter in use, and its backups. */
  private readonly gridFo = new GridFailover();
  /** 0.7.2: does that meter measure at all, and in which money are prices. */
  private readonly gridWatch = new GridWatch();
  /** 0.7.2: … and gives 0 W all the time (`grid-silent.ts`). */
  private readonly silentGrid = new SilentGrid();
  /** … and the past days on which it did: they are not looked at again. */
  private readonly silentDays = new Set<string>();
  private readonly money = new PriceMoney(() => this.deps.storage());
  // 0.3.9 (phase C, step 1): the execution on paper.
  private readonly paper = new PaperExec(EXEC_CONFIG);
  /** P20: the charge counted from the energy meters (display only). */
  private socTrackState: SocTrack | null = null;
  /** 0.6.7: above 80 % since it was last empty (display only). */
  private readonly socHigh = new SocHighMemory();
  /** P20: the wait for the first plan, from the run that just failed. */
  private profileWait: ProfileWait | null = null;
  private state: ShadowStatus = {
    enabled: true,
    lastRunAt: null,
    lastError: null,
    notes: [],
    last: null,
    plan: null,
    sources: null,
  };

  // 0.4.0: live steering and its minute check.
  private readonly live: LiveSteer;
  private minuteTimer: unknown = null;
  /** 0.6.7: store the sun while holding, and the plan's quarters for it. */
  private readonly sun: SunHoldRun;
  private sunPlan: { at: number; quarters: number[] } | null = null;
  /**
   * Peak shaving, and what it needs of the plan: the quarters the plan holds
   * in by its own choice, those with a charge power the user fixed, and what
   * the house takes on an ordinary moment (W).
   */
  private readonly shave: PeakShaveRun;
  private shavePlan: {
    at: number;
    holds: number[];
    fixed: number[];
    usualW: number | null;
  } | null = null;
  private shaveBusyMs: number | null = null;
  /** 0.6.9: since when the block of "Laad vannacht" waits for a plan. */
  private tonightWaits: { id: string; sinceMs: number } | null = null;
  /**
   * 0.6.9: how the small charge for an empty battery just ended, until
   * `batteryWatch` has seen it.
   */
  private emptyEnd: EmptyEnd | null = null;
  /** 0.7.1: and what it brought into the cells (Wh), when measured. */
  private emptyWh: number | undefined;
  /** 0.6.9: its quarters in the last plan (ms). */
  private emptyPlan: number[] = [];
  /** 0.7.2: from when on the plan charges the empty battery itself (ms). */
  private emptyWait: number | null = null;
  /** 0.6.9: how much may be charged per quarter, by the last plan. */
  private room: QuickFacts['room'] = null;
  /** 0.6.9: when the last plan was made (ms). */
  private planAt: number | null = null;
  /** 0.6.10: its explanation again, in the tone of then (`toneChanged`). */
  private tellReasons: (() => string[]) | null = null;
  private lastExec: ExecConfig = EXEC_CONFIG;
  private minuteRefs: {
    p1: RoleRef | null;
    socket: RoleRef | null;
    soc?: RoleRef; // review: the battery's charge, during a sale
    roof?: readonly RoleRef[]; // 0.7.2: its solar panels, for three phases
  } = {
    p1: null,
    socket: null,
  };
  /** 0.7.2: the batteries without a meter of their own, as of the last run. */
  private sides: HouseSideKeys[] = [];
  /** 0.7.2: a day that was worked out before this (epoch s) is done again. */
  private sideSinceS = 0;
  /** 0.4.21: Homey Energie's feed-in formula, as the app reads it. */
  private exportRuleCur: ExportRule = exportRule(null);
  /** 0.4.27: the supplier chosen in the app, and what counts now. */
  private feedInCur: FeedInUse | null = null;
  private worth: ExportWorth = exportWorth(null, this.exportRuleCur, 0.05);
  /** 0.4.27: kWh fed back per day of this year, read once a day. */
  private sold: { day: string; days: SoldDay[] | null } | null = null;
  /** 0.4.17: the group guard, once a minute (also in shadow). */
  private group: GroupState | null = null;
  private groupView: GroupView | null = null;
  private ownSockets: ReadonlySet<string> = new Set();
  /**
   * 0.6.4: the plug of the battery was replaced and has not proved itself
   * yet (`socket-check.ts`); undefined = not read from the database yet.
   */
  private socketChecks: SocketChecks | undefined = undefined;
  /** 0.6.4: the minute check of Live is reading or writing. */
  private minuteBusy = false;
  /** 0.7.2: Live steers without any grid reading, at the last run. */
  private noGrid: NoGrid | null = null;
  /** 0.7.2: the grid meters the user does not share with this app (ids). */
  private gridHidden: ReadonlySet<string> = new Set();
  /** 0.7.2: … and that was told, and not yet that there is one again. */
  private noGridTold: ReadonlySet<string> = new Set();
  /** 0.7.2: does the battery do what it was asked after "Stop de app"? */
  private readonly afterStop: AfterStop;
  /** 0.7.1: the first run that looked for devices that are gone (ms). */
  private goneFromMs: number | null = null;
  /** 0.6.7: since when a look of `sunMinute` goes on. */
  private sunBusyMs: number | null = null;
  /** 0.6.4: what the plugs learned, held while one is replaced. */
  private held: {
    app: { at: number; map: Map<string, Learned> } | null;
    usage: { at: number; view: UsageView | null } | null;
  } = { app: null, usage: null };
  /**
   * What the battery did before the guard capped it in shadow (option).
   * 0.4.27: also in the meta table, so that a restart does not forget it.
   */
  private groupRestore: GroupRestore | null = null;
  /** When the guard first looked after a start; null = not yet read. */
  private groupReadMs: number | null = null;
  private groupBackFailed = false;
  /** 0.4.27: the ceiling did not get through (said once). */
  private capFailed = false;
  /** 0.4.27: the check in progress began then (a write can take a while). */
  private groupBusyMs: number | null = null;
  /** Since when a write of Live holds up the group guard. */
  private liveWriteMs: number | null = null;
  /** The tile at the end of the last group check (shadow). */
  private groupTile: string | null = null;
  /** 0.4.27: when the first run after the start was. */
  private firstRunMs: number | null = null;
  /** 0.5.5: the battery's own protection charge below 8 %, or null. */
  private protect: ProtectCharge | null = null;
  /** 0.6.9: when the app last had the battery charging (`sawCharge`). */
  private chargeMs: number | null = null;
  /** 0.5.5: the schedule watch while Live steers (meta FOREIGN_META). */
  private foreign: ForeignMeta | null = null;
  private schedNow: ScheduleStatus | null = null;
  /** 0.4.27: names for the group guard before the plugs are learned (Off). */
  private deviceNames = new Map<string, string>();
  private socketName: string | null = null;
  /** 0.4.27: the planned runs as this service wrote them (no second run). */
  private plannedSaved: string | null = null;
  /** 0.5.6: Not at home, from run to run. */
  private readonly away = new AwayRun((what, error) =>
    this.deps.error(`Not at home (${what}) failed:`, describeError(error))
  );
  /** 0.4.27: since when the plugs are watched after a start (run watch). */
  private watchFrom: number | null = null;
  private lastOtherSwitch: boolean | null | undefined = null;
  /** 0.4.3: what "Nu" on tab Overzicht reads, from the last run. */
  private nowRefs: {
    keys: ShadowSources['houseKeys'];
    batteryId: string;
    /** 0.4.8: the solar on the battery (DC), for "Zon" on Overzicht. */
    pvDc?: RoleRef[];
    /** 0.5.6: the members of a set. */
    set?: NowSetRef[];
  } | null = null;
  /** 0.5.6: the batteries as the last run read them. */
  private multi: MultiRead | null = null;
  private setMemory: SetMemory | null = null;
  private setSplit: SetSplit | null = null;
  private setQuarter: number | null = null;
  /**
   * 0.5.6: the battery device Live began with (pairing id and address),
   * kept beside "still to hand back"; undefined = not read yet.
   */
  private pin: SteerPin | null | undefined = undefined;
  private pinSwapped = false;
  /** Review: Live's battery is no device any more, others are. */
  private pinGone = false;

  /** 0.5.8: the language of the messages: Dutch or English. */
  private msgLang(): TextLang {
    return messageLang(this.deps.language);
  }

  /** 0.6.11: which words the messages used last (also those of app.ts). */
  readonly words = new Wordings(
    () => this.deps.storage(),
    () => localTime(this.deps.now(), this.deps.timeZone()).date
  );

  constructor(private readonly deps: ShadowDeps) {
    this.sun = new SunHoldRun({
      store: () => this.deps.storage(),
      error: (...a) => this.deps.error(...a),
    });
    this.shave = new PeakShaveRun({
      store: () => this.deps.storage(),
      error: (...a) => this.deps.error(...a),
    });
    this.afterStop = new AfterStop({
      look: askedMs => this.stopLook(askedMs),
      tell: (x, askedMs) => {
        const { hm } = localTime(askedMs, this.deps.timeZone());
        const text = stillDoesText(x, hm, this.msgLang());
        void (
          this.deps.message
            ? this.deps.message('problem', text)
            : (this.deps.notify?.(text) ?? Promise.resolve())
        ).catch(error =>
          this.deps.error('Message after Stop failed:', describeError(error))
        );
      },
      now: () => this.deps.now(),
      setTimeout: (fn, ms) => this.deps.setTimeout(fn, ms),
      clearTimeout: timer => this.deps.clearTimeout(timer),
      error: (...a) => this.deps.error(...a),
    });
    this.live = new LiveSteer({
      sun: this.sun,
      shave: this.shave,
      battery: () => this.steered(),
      notify: (text, kind) =>
        this.deps.message
          ? this.deps.message(kind ?? 'steer', text)
          : (this.deps.notify?.(text) ?? Promise.resolve()),
      toShadow: () => this.deps.settings().set?.(EMS_MODE_KEY, 'shadow'),
      left: () => this.leftLive(),
      fellBack: reason => this.deps.fellBack?.(reason),
      log: (...a) => this.deps.log(...a),
      error: (...a) => this.deps.error(...a),
      language: this.deps.language, // 0.5.9: the messages of live-away.ts
      words: this.words,
      gridless: () => this.gridFo.deaf() || this.noGrid !== null,
      store: () => this.deps.storage(), // review: the sale watch
      due: {
        read: () => {
          try {
            const st = this.deps.storage();
            // Never kept (the first start of this version): the tile says.
            return st === null ? null : st.getMeta(LIVE_DUE_META);
          } catch {
            return null;
          }
        },
        write: tile => {
          try {
            this.deps.storage()?.setMeta(LIVE_DUE_META, tile);
          } catch (error) {
            this.deps.error('Hand back not kept:', describeError(error));
          }
        },
      },
    });
  }

  /**
   * 0.5.6: the battery device the steering writes to: the one the
   * plan reads (`steerHandle`). One battery paired: the app's first, as in
   * 0.5.5.
   */
  private steered(): LiveBattery | null {
    const all = this.deps.batteries?.();
    const held = all !== undefined && this.liveHolds();
    // The battery kept from before (a restart, or when there were more).
    if (all !== undefined && this.pin === undefined) {
      this.pin = pinFrom(this.pinMeta());
    }
    // One device while Homey lists more batteries, or while another one
    // is steered or still to be handed back: not "the first".
    if (
      all === undefined ||
      (all.length <= 1 &&
        (!held || !this.pin) &&
        (this.multi === null || this.multi.paired <= 1))
    ) {
      // Review: nothing is held, so a battery kept from when there
      // were more says nothing about the one that is here now.
      if (all !== undefined && !held && this.pin) {
        this.pin = null;
        this.pinMeta('');
      }
      this.pinSwapped = false;
      this.pinGone = false;
      return this.deps.battery?.() ?? null;
    }
    const pin = this.pin ?? null;
    const r = steerHandle(
      this.multi?.pick ?? null,
      all,
      pin,
      held,
      this.multi?.paired
    );
    if (r.gone) {
      // Review (safety-2): the battery Live began with is no device
      // any more while others are: never one of those in its place.
      this.pinSwapped = false;
      this.pinGone =
        this.live.isActive() || this.steerSettings().mode === 'live';
      if (!this.pinGone && this.multi?.pick != null) {
        // Live has ended and another battery is in use: nothing is left
        // to hand back, and the tile of that other one is not looked at.
        this.live.forget();
        this.pin = null;
        this.pinMeta('');
      }
      return null;
    }
    if (r.pin !== null && (pin === null || pinText(r.pin) !== pinText(pin))) {
      this.pinMeta(pinText(r.pin));
    }
    this.pin = r.pin;
    this.pinSwapped = r.swapped;
    this.pinGone = false;
    return r.handle !== null && r.handle.available ? r.handle : null;
  }

  /** 0.6.9: the user removes this battery from Homey (`LiveSteer.removed`). */
  async batteryRemoved(b: LiveBattery, key: string): Promise<void> {
    // More than one battery: only the one Live steers.
    if (this.pin && (this.pin.id !== b.id || this.pin.key !== key)) return;
    const { selfMode } = this.steerSettings();
    if (!(await this.live.removed(b, selfMode, this.deps.now()))) return;
    this.stopMinute();
    this.setSteerStatus();
  }

  /** 0.5.6: Live steers a battery, or still has to hand one back. */
  liveHolds(): boolean {
    return this.live.isActive() || this.live.isDue();
  }

  /** 0.7.2: the switch of another steering is on: that one has the battery. */
  otherSteers(): boolean {
    return this.lastOtherSwitch === true;
  }

  /** 0.5.6: the kept pin (`LIVE_PIN_META`); with `text`, keep it. */
  private pinMeta(text?: string): string | null {
    try {
      const st = this.deps.storage();
      if (st === null) return null;
      if (text === undefined) return st.getMeta(LIVE_PIN_META);
      st.setMeta(LIVE_PIN_META, text);
    } catch (error) {
      this.deps.error('Live battery not kept:', describeError(error));
    }
    return null;
  }

  /** 0.5.6: the device's own discharge limit; a set has it in its totals. */
  private deviceMaxW(set: BatterySet | null): number | null {
    if (set !== null) return null;
    return this.steered()?.maxDischargeW?.() ?? null;
  }

  private readMultiNow(
    devices: readonly DeviceSnapshot[],
    roles: Roles | null,
    now: number
  ): MultiRead {
    const st = this.deps.settings();
    const v = readPlanSettings(st.get(PLAN_SETTINGS_KEY)).values;
    return readMulti(
      choiceOf(st.get(BATTERIES_KEY), this.usedNow(), batteriesOf(devices)),
      devices,
      roles,
      {
        capKwh: Number(v.capKwh),
        chargeW: Number(v.chargeW),
        dischargeW: Number(v.dischargeW),
      },
      now,
      this.deps.timeZone(),
      this.deps.batteries?.() ?? null
    );
  }

  /** 0.7.2: the battery that was used until now; null: none yet; undefined: the
   * database does not say so now, and then nothing is written over it. */
  private used: BatteryUsed | null | undefined = undefined;
  private usedNow(): BatteryUsed | null | undefined {
    if (this.used !== undefined) return this.used;
    try {
      const st = this.deps.storage();
      if (st !== null) {
        const kept = pinFrom(st.getMeta(BATTERY_USED_META));
        this.used = kept && { id: kept.id, dataId: kept.key };
      }
    } catch (error) {
      this.deps.error('Battery in use not read:', describeError(error));
    }
    return this.used;
  }

  /** 0.7.2: and kept for the next run. Not in Homey's list for a moment, while
   * the app still has it: then it stays the one. */
  private keepUsed(devices: readonly DeviceSnapshot[]): void {
    const own = batteriesOf(devices);
    const is = own.find(d => d.id === this.multi?.primaryId);
    const was = this.usedNow();
    if (is === undefined || was === undefined || is.id === was?.id) return;
    const away =
      was !== null &&
      usedIn(was, own) === undefined &&
      (this.deps.batteries?.() ?? []).some(h => h.id === was.dataId);
    if (away) return;
    try {
      const { id, dataId = '' } = is;
      this.deps
        .storage()
        ?.setMeta(BATTERY_USED_META, pinText({ id, key: dataId }));
      this.used = { id, dataId };
    } catch (error) {
      this.deps.error('Battery in use not kept:', describeError(error));
    }
  }

  /** 0.5.6: which batteries the app uses, at every run. */
  private readBatteries(
    devices: readonly DeviceSnapshot[],
    roles: Roles | null,
    now: number
  ): MultiRead {
    this.multi = this.readMultiNow(devices, roles, now);
    this.keepUsed(devices);
    if (this.multi.set === null) {
      this.setSplit = null;
      this.setMemory = null;
    }
    this.showBatteries(now);
    return this.multi;
  }

  /** 0.5.6: why Live is refused for the batteries, or null. */
  private liveBlockNow(): LiveBlock {
    return (
      this.multi?.block ??
      (this.pinSwapped ? 'match' : this.pinGone ? 'gone' : null)
    );
  }

  private blocked(): { blocked?: string } {
    // 0.6.0: in the language of Homey; the block itself is a code.
    const text = liveBlockText(this.liveBlockNow(), this.msgLang());
    return text === null ? {} : { blocked: text };
  }

  /** 0.5.6: `status.batteries`; nothing with one separate battery. */
  private showBatteries(now: number): void {
    if (this.multi === null) return;
    this.steered(); // is Live's battery still the one the plan reads?
    const view = batteriesView(
      this.multi,
      this.setSplit,
      now,
      this.liveBlockNow()
    );
    if (view !== null || this.state.batteries != null) {
      this.state.batteries = view;
    }
  }

  /**
   * 0.5.6: what the execution decided on paper, divided over the
   * batteries of a set (`splitSet`). On paper only: nothing is written.
   */
  private splitPaper(
    set: BatterySet | null,
    now: number,
    state: { mode: string; sp: number },
    p1W: number | null,
    reservePct: number
  ): void {
    if (set !== null) {
      const q = Math.floor(now / 900_000);
      this.setSplit = splitSet(wantOf(state), set.members, this.setMemory, {
        nowMs: now,
        newQuarter: q !== this.setQuarter,
        expect: expectFrom(p1W, set.totals.acW),
        floorPct: reservePct,
      });
      this.setQuarter = q;
      this.setMemory = this.setSplit.memory;
    }
    this.showBatteries(now);
  }

  /**
   * 0.5.6: the batteries for tab Instellingen (`getBatteries`), read
   * now; changes nothing in the service. Null when Homey's devices cannot
   * be read.
   */
  async batteriesInfo(): Promise<MultiRead | null> {
    try {
      return this.readMultiNow(
        await this.deps.devices(),
        readRoles(this.deps.settings().get('roles')),
        this.deps.now()
      );
    } catch (error) {
      this.deps.error('Batteries not read:', describeError(error));
      return null;
    }
  }

  /**
   * 0.6.7: the pairing id of the battery the last run planned with (null:
   * no run yet, or it cannot be told) and how many units it is set to have.
   */
  batteryInUse(): { id: string | null; stack: number } {
    const m = this.multi;
    if (m === null) return { id: null, stack: 1 };
    const first = inUse(m.settings)[0];
    const handle =
      m.pick === null
        ? null
        : matchHandle(m.pick, this.deps.batteries?.() ?? [], m.paired);
    return {
      id: handle?.id ?? null,
      stack: first === undefined ? 1 : (m.settings.byId[first]?.stack ?? 1),
    };
  }

  start(): void {
    this.stopped = false;
    // 0.6.9: the saved mode is known before the first plan run (minutes from
    // now); without it the page and the widgets said "Schaduw" in Live.
    this.showSteer();
    this.schedule();
  }

  /**
   * 0.7.2: the app stopped and nobody asked for it, Live is off, and the
   * battery still has the last order of it, to charge perhaps. The plan run
   * that hands it back comes within five minutes. An app that stops again and
   * again may not live that long: so once at the start as well, as soon as the
   * battery can be there. The same order as that run gives, only sooner.
   */
  handBackSoon(): void {
    if (!this.leftLive() || !this.live.isDue()) return;
    this.deps.setTimeout(() => this.kick(), HAND_BACK_SOON_MS);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.deps.clearTimeout(this.timer);
    this.timer = null;
    this.soon = false;
    this.stopMinute();
    this.afterStop.end();
  }

  /**
   * 0.6.10: another tone was chosen (text-lang.ts): the same plan, explained
   * again. No new run, so nothing changes for the battery.
   */
  toneChanged(): void {
    if (this.tellReasons === null) return;
    try {
      this.state = { ...this.state, reasons: this.tellReasons() };
    } catch (error) {
      this.deps.error('Reasons not told again:', describeError(error));
    }
  }

  /**
   * 0.7.0: a choice of the page was stored; its plan run comes when the page
   * is quiet (app.ts). What the page asks meanwhile has the new choice, or
   * the switch jumps back.
   */
  settingShown(): void {
    if (!this.stopped) this.showSteer();
  }

  /** 0.4.0: run soon (the main switch changed). */
  kick(): void {
    if (this.stopped) return;
    // 0.6.9: what was just saved shows at once, not only after the run that
    // this starts: the switch on the page jumped back meanwhile.
    this.showSteer();
    // 0.4.27: a run in progress has read the settings already.
    if (this.running) {
      this.again = true;
      return;
    }
    if (this.timer !== null) this.deps.clearTimeout(this.timer);
    // 0.6.2: also while the report step waits for prices: the switch may
    // have been set to Off.
    this.soon = true;
    this.timer = this.deps.setTimeout(() => {
      this.soon = false;
      void memProbe
        .runAsync('planrun', () => this.runOnce())
        .then(() => memProbe.runAsync('rapport', () => this.reportStep()))
        .finally(() => this.schedule());
    }, 1000);
  }

  /** 0.4.27: the planned runs changed on the page: a new plan soon. */
  plannedChanged(): void {
    const raw = this.deps.settings().get(PLANNED_KEY);
    if (JSON.stringify(readPlanned(raw)) === this.plannedSaved) return;
    this.plannedSaved = null;
    this.kick();
  }

  /**
   * 0.5.6: the setting of Not at home changed: a new plan soon.
   * `by`: who did it (the page gets no message about its own change).
   */
  awayChanged(by?: 'page' | 'flow'): void {
    if (by !== undefined) this.away.noteBy(by, this.deps.now());
    else this.kick();
  }

  /** 0.5.6: Not at home, for the page (GET and POST /away). */
  awayStatus(): AwayDetails {
    return this.away.details({
      raw: this.deps.settings().get(AWAY_KEY),
      nowMs: this.deps.now(),
      zone: this.deps.timeZone(),
      lang: awayLang(this.deps.language?.()),
    });
  }

  /**
   * 0.5.6 ("Slim verbruiksprofiel"): the profile the plan counts with
   * (`profile-calm.ts`): outliers cut off and given back, runs of devices
   * that can wait as a calm layer. Worked out again only after the learner
   * or the plugs learned, or the switch or the quarters with nobody home
   * changed. Switch off, too little data or an error: the learner's own
   * profile, as 0.5.5. `away`: the function the learner got, so
   * quarters with nobody home train this profile as little as the learner's.
   */
  private tunedProfile(
    learn: LearnResult,
    storage: Storage,
    now: number,
    zone: string,
    away?: (date: string, slot: number) => boolean
  ): CalmResult {
    const { smart } = readProfileOptions(this.deps.settings().get(PROFILE_KEY));
    const appAt = this.appLearned?.at ?? 0;
    const c = this.tuned;
    if (
      c?.learn === learn &&
      c.appAt === appAt &&
      c.smart === smart &&
      c.away === away
    ) {
      return c.result;
    }
    const views = this.state.appliances ?? [];
    let result: CalmResult;
    try {
      const was = smart ? storage.getMeta(CALM_META) : null;
      result = tuneProfile(learn, this.appLearned?.map ?? null, {
        smart,
        timeZone: zone,
        config: LEARN_B_CONFIG,
        parents: this.parentsNow(now),
        plugs: views.filter(v => v.role === 'shift').length,
        wasOn: was === '1',
        ...(away ? { away } : {}),
      });
      // Kept over a restart: on stays on until the self-check turns negative.
      // Not in the first run after a start: the plugs have not learned yet
      // (`appLearned`), so the self-check ran on the house with the runs
      // still in it and says nothing about what was kept.
      const on = result.info.cap.on ? '1' : '0';
      if (
        smart &&
        this.appLearned !== null &&
        result.info.cap.why !== 'few_days' &&
        was !== on
      ) {
        storage.setMeta(CALM_META, on);
      }
    } catch (error) {
      this.deps.error('Profile tuning failed:', describeError(error));
      result = tuneProfile(learn, null, {
        smart: false,
        timeZone: zone,
        config: LEARN_B_CONFIG,
      });
    }
    this.tuned = { learn, appAt, smart, away, result };
    if (this.learned?.result === learn) {
      this.learned.profile = profileView(learn, {
        profile: result.profile,
        tune: profileTune(
          smart,
          result.info,
          id => views.find(v => v.id === id)?.name
        ),
      });
    }
    return result;
  }

  /**
   * 0.5.6 ("Slim verbruiksprofiel"): what the outside temperature does
   * to the use of the house (`profile-temp.ts`), added to the planner input
   * as `loadAdjW`. Switch off, the gate closed or an error: the input is
   * left exactly as it is. Quarters with nobody home keep the away load: the
   * relation is learned on the quarters at home only (`isAway`, the function
   * the learner got; `tempDays` leaves away quarters and mostly-away days
   * out).
   */
  private temperature(
    input: PlannerInput,
    learn: LearnResult,
    zone: string,
    isAway?: (date: string, slot: number) => boolean
  ): void {
    const { smart } = readProfileOptions(this.deps.settings().get(PROFILE_KEY));
    const tune = this.learned?.profile?.tune;
    try {
      const t0 = input.nowMs - (input.nowMs % 900_000);
      // Read only with the switch on: the read is what starts the keeping.
      const dayTemp: ReadonlyMap<string, number> =
        (smart ? this.deps.solar?.()?.dayTemps?.() : null) ?? new Map();
      // Kept over a restart, as the outlier part (CALM_META): a house that
      // is on stays on until the self-check turns negative.
      const st = smart ? this.deps.storage() : null;
      const was = st?.getMeta(TEMP_META) ?? null;
      const wasOn = was === null ? this.tempOn : was === '1';
      const temp = temperatureInput({
        smart,
        learn,
        dayTemp,
        t0,
        n: input.prices.length,
        timeZone: zone,
        halfLifeDays: LEARN_B_CONFIG.halfLifeDays,
        profile: input.profile,
        ...(input.weekendDates ? { weekendDates: input.weekendDates } : {}),
        ...(wasOn === undefined ? {} : { wasOn }),
        ...(isAway ? { away: isAway } : {}),
      });
      this.tempOn = temp.fit.on;
      const on = temp.fit.on ? '1' : '0';
      if (st && temp.fit.why !== 'few_days' && was !== on) {
        st.setMeta(TEMP_META, on);
      }
      const away = input.profileOverrideW;
      const adj =
        temp.loadAdjW && away
          ? temp.loadAdjW.map((w, i) => (typeof away[i] === 'number' ? 0 : w))
          : temp.loadAdjW;
      if (adj?.some(w => w !== 0)) input.loadAdjW = adj;
      if (tune) {
        tune.temp =
          adj === temp.loadAdjW
            ? temp.view
            : { ...temp.view, days: tempPlanDays(adj, dayTemp, t0, zone) };
      }
    } catch (error) {
      this.deps.error('Profile temperature failed:', describeError(error));
      this.tempOn = undefined;
      delete input.loadAdjW;
      if (tune) delete tune.temp;
    }
  }

  /**
   * 0.4.29: what sits behind what, without the plugs the group guard
   * does not believe: the plan and the start advice count as it does.
   */
  private parentsNow(now: number): PlugParents {
    return believedParents(
      plugParents(
        readApplianceSettings(this.deps.settings().get(APPLIANCES_KEY))
      ),
      this.group?.doubt,
      now
    );
  }

  /**
   * 0.4.27: the runs set ready for later, one step further
   * (`planned-runs.ts`); the setting is written only when the list changed.
   */
  private plannedRuns(now: number): PlannedRun[] {
    const views = (this.state.appliances ?? []).filter(v => v.role === 'shift');
    const st = this.deps.settings();
    if (views.length === 0) return [];
    this.watchFrom ??= now;
    const step = plannedStep(readPlanned(st.get(PLANNED_KEY)), {
      nowMs: now,
      watchedMs: now - this.watchFrom,
      ids: views.map(v => v.id),
      running: id => this.deps.running?.(id) ?? null,
      waiting: id => this.deps.waiting?.(id) ?? null,
      adviceStart: id => views.find(v => v.id === id)?.advice?.startMs ?? null,
    });
    if (step.changed) {
      this.plannedSaved = JSON.stringify(step.list);
      st.set?.(PLANNED_KEY, step.list);
    }
    return step.list.filter(p => p.off !== true);
  }

  private steerSettings(): {
    mode: EmsMode;
    selfMode: SelfMode;
    noOtherEms: boolean;
  } {
    const st = this.deps.settings();
    return {
      mode: readEmsMode(st.get(EMS_MODE_KEY)),
      selfMode: readSelfMode(st.get(SELF_MODE_KEY)),
      noOtherEms: st.get(NO_OTHER_EMS_KEY) === true,
    };
  }

  /**
   * 0.7.2: what is still open before Live can be switched on
   * (`live-needs.ts`), in Homey's language. Reads settings and the database
   * only, and nothing of the steering goes by it. Never throws.
   */
  liveNeeds(): LiveNeed[] {
    const st = this.deps.settings();
    return liveNeeds(
      {
        group: st.get(GROUP_KEY),
        mains: st.get(MAINS_KEY),
        grid: this.gridSeen(),
        money: this.money.foreign(),
        platform: this.deps.platform === undefined ? 2 : this.deps.platform(),
        ...this.groupSeen(),
      },
      this.msgLang()
    );
  }

  /** Is one of the ticked devices of the group still there, at the last run? */
  private groupSeen(): { groupSeen?: boolean } {
    const { plugs } = readGroupSettings(this.deps.settings().get(GROUP_KEY));
    // No list yet, or an empty one: that says nothing about a plug.
    if (plugs.length === 0 || this.deviceNames.size === 0) return {};
    return { groupSeen: plugs.some(id => this.deviceNames.has(id)) };
  }

  /** 0.7.2: "<device>/<capability>" of the grid meter in use. */
  private gridKeyInUse(): string | null {
    const roles = readRoles(this.deps.settings().get('roles'));
    const ref = this.gridFo.inUse(roles, this.deps.storage());
    return ref === null ? null : keyOf(ref);
  }

  private gridSeen(): GridSeen {
    try {
      const key = this.gridKeyInUse();
      const now = this.deps.now();
      const seen = this.gridWatch.look(key, this.deps.storage(), now);
      // While Live steers a meter that hangs has a message and a line of its
      // own (`watchGrid`): then it is no open question of Live as well.
      if (
        key === null ||
        !(this.noGrid !== null || this.gridFo.gaveNothing(key, now))
      ) {
        return seen;
      }
      const id = key.slice(0, key.lastIndexOf('/'));
      return { ...seen, state: this.gridHidden.has(id) ? 'hidden' : 'gone' };
    } catch (error) {
      this.deps.error('Grid meter not looked at:', describeError(error));
      return { state: 'new', w: null };
    }
  }

  /**
   * 0.7.2: Live was on already when the app began to ask for this: one message
   * with all that is open, and the lines on tab Vandaag. What was answered is
   * forgotten, so it is told again when it opens again. A meter that was seen to
   * move and stops later is a fault, with a message of its own, and no question.
   * Never throws.
   */
  private tellNeeds(storage: Storage): void {
    try {
      const raw = storage.getMeta(NEEDS_TOLD_META) ?? '';
      const told = raw === '' ? [] : raw.split(' ');
      const open = this.liveNeeds();
      const meter = `grid=${this.gridKeyInUse() ?? ''}`;
      const idOf = (n: LiveNeed): string =>
        n.code === 'grid' ? meter : n.code;
      // A meter that hangs has its own message (`watchGrid`), not in the first
      // ten minutes after a start: before that no other one about it, and once
      // it was told that way it is no question any more.
      const settled =
        this.deps.now() - (this.firstRunMs ?? 0) >= START_GRACE_MS;
      const fresh = open.filter(
        n =>
          !told.includes(idOf(n)) &&
          n.soon !== true &&
          (settled || n.code !== 'grid')
      );
      const heard = this.noGrid !== null || !open.some(n => n.code === 'grid');
      const next = [
        ...told.filter(c => c === meter || open.some(n => idOf(n) === c)),
        ...fresh.map(idOf),
        ...(heard && !told.includes(meter) ? [meter] : []),
      ].join(' ');
      if (next === raw) return;
      // Kept first: rather no message than one every five minutes.
      storage.setMeta(NEEDS_TOLD_META, next);
      if (fresh.length === 0) return;
      const text = needsToldText(fresh, this.msgLang());
      void (
        this.deps.message
          ? this.deps.message('steer', text)
          : (this.deps.notify?.(text) ?? Promise.resolve())
      ).catch(error =>
        this.deps.error('Message failed:', describeError(error))
      );
    } catch (error) {
      this.deps.error('Open questions of Live:', describeError(error));
    }
  }

  /**
   * 0.7.2: in Schaduw, once: the grid meter measures nothing
   * (`grid-silent.ts`). Also before the first plan. Never throws.
   */
  private tellSilentGrid(now: number, zone: string): void {
    try {
      const storage = this.deps.storage();
      const key = this.gridKeyInUse();
      if (storage === null || key === null || !this.deps.message) return;
      const raw = storage.getMeta(SILENT_TOLD_META) ?? '';
      const step = this.silentGrid.step({
        key,
        seen: this.gridSeen(),
        told: raw,
        nowMs: now,
        hour: Number(localTime(now, zone).hm.slice(0, 2)),
      });
      // Kept first: rather no message than one every five minutes.
      if (step.told !== raw) storage.setMeta(SILENT_TOLD_META, step.told);
      if (!step.tell) return;
      const need = this.liveNeeds().find(n => n.code === 'grid');
      if (need === undefined) return;
      void this.deps
        .message('problem', silentText(need, this.msgLang()))
        .catch(error =>
          this.deps.error('Message failed:', describeError(error))
        );
    } catch (error) {
      this.deps.error('Silent grid meter not told:', describeError(error));
    }
  }

  /** 0.6.9: is another mode than Live chosen now? */
  private leftLive(): boolean {
    return this.steerSettings().mode !== 'live';
  }

  /**
   * 0.6.9: the block of "Laad vannacht" (`tonight.ts`) while it counts. One
   * that is over is cleared here; a value that is none is left alone.
   */
  private tonightNow(now: number): Tonight | null {
    const st = this.deps.settings();
    const t = readTonight(st.get(TONIGHT_KEY));
    if (t === null) return null;
    const zone = this.deps.timeZone();
    // Without Live it does not go on after its hours (`tonightGoOn`).
    const over =
      tonightOver(t, now, zone) ||
      (this.leftLive() && now >= (tonightSpan(t, zone)?.endMs ?? 0));
    if (!over) return t;
    this.keepTonight(null);
    return null;
  }

  /**
   * 0.6.9: the same, looked at once per run in Live: a battery that is not
   * full at the end of the block gets a quarter more, at the latest until
   * 07:00. `takesW`: what the battery takes (W), null when it is not known.
   */
  private tonightLook(
    now: number,
    soc: number | null,
    maxSocPct: number,
    takesW: number | null
  ): Tonight | null {
    const t = this.tonightNow(now);
    if (t === null || this.leftLive()) return t;
    const next = tonightGoOn(t, {
      nowMs: now,
      zone: this.deps.timeZone(),
      soc,
      maxSocPct,
      idle:
        takesW !== null && takesW <= TAKES_W && (this.live.powerW() ?? 0) > 0,
      nearFull: this.live.wasNearFull(soc),
    });
    if (JSON.stringify(next) !== JSON.stringify(t)) this.keepTonight(next);
    return next;
  }

  /** Never throws: a setting that is not kept must not stop a plan run. */
  private keepTonight(t: Tonight | null): void {
    try {
      this.deps.settings().set?.(TONIGHT_KEY, t);
    } catch (error) {
      this.deps.error('Charge tonight not kept:', describeError(error));
    }
  }

  /**
   * 0.6.9: the battery charges in that block: kept with it, so that a later
   * message (also after a restart) does not say that it never began. Once it
   * is as good as full there is nothing to say any more, also when it gives
   * some of that in the quarters in hand.
   */
  private tonightBegan(now: number, soc: number | null): void {
    const t = this.tonightNow(now);
    if (t === null || this.leftLive()) return;
    if (t.begun === 1) {
      if (t.told !== 1 && tonightFull(t, soc, this.lastExec.maxSoc * 100)) {
        this.keepTonight({ ...t, told: 1 });
      }
      return;
    }
    const span = tonightSpan(t, this.deps.timeZone());
    if (span === null || now < span.startMs) return;
    if ((this.live.powerW() ?? 0) > 0) this.keepTonight({ ...t, begun: 1 });
  }

  /**
   * 0.6.9: the small charge for an empty battery (`empty-charge.ts`) while it
   * counts, looked at once per run, before the plan is made: over, not needed
   * any more, or a battery that takes nothing. Never throws.
   */
  private emptyNow(
    now: number,
    live: boolean,
    watch: BatteryWatch,
    tonight: Tonight | null,
    l: {
      soc: number | null;
      floorPct: number;
      capKwh: number;
      socketW: number | null;
      cellsW: number | null;
      etaC: number;
    }
  ): EmptyBlock | null {
    try {
      const st = this.deps.settings();
      const kept = readEmptyBlock(st.get(EMPTY_BLOCK_KEY));
      if (kept === null) return null;
      const zone = this.deps.timeZone();
      const at = { watch, nowMs: now, ...l, soc: l.soc ?? l.floorPct };
      const step = emptyChargeStep(kept, {
        ...l,
        nowMs: now,
        zone,
        steers: live && this.emptyWanted(),
        tonight: tonightHelps(tonight, at, zone),
        askedW: this.live.powerW(),
        mine: this.live.smallCharge(),
      });
      const next = step.end === null ? step.block : null;
      if (JSON.stringify(next) !== JSON.stringify(kept)) {
        st.set?.(EMPTY_BLOCK_KEY, next);
      }
      if (step.end === null) return step.block;
      this.emptyEnd = step.end;
      this.emptyWh = step.block.wh;
      this.deps.log(`Charge for the empty battery: ${step.end}`);
      if (step.end === 'nothing') {
        const lang = this.msgLang();
        this.tell(emptyNothingText(localTime(now, zone).hm, lang));
      }
      return null;
    } catch (error) {
      this.deps.error('Charge for an empty battery:', describeError(error));
      return null;
    }
  }

  /** One message; never throws, nobody waits for it. */
  private tell(text: string, kind: 'problem' | 'steer' = 'problem'): void {
    void (
      this.deps.message
        ? this.deps.message(kind, text)
        : (this.deps.notify?.(text) ?? Promise.resolve())
    ).catch(error => this.deps.error('Message failed:', describeError(error)));
  }

  /** 0.7.1: what was kept of an empty battery (`battery-watch.ts`). */
  private watchKept(storage: Storage): BatteryWatch {
    try {
      return readBatteryWatch(storage.getMeta(BATTERY_WATCH_META));
    } catch {
      return {}; // it must not stop a plan run
    }
  }

  /** 0.6.9: Live is chosen, and the option is on. */
  private emptyWanted(): boolean {
    return (
      !this.leftLive() &&
      readEmptyCharge(this.deps.settings().get(EMPTY_CHARGE_KEY))
    );
  }

  /**
   * 0.6.9: after the steering: is the battery empty for long (0.7.1: 12
   * hours) with no charge to come? Then the hours are chosen and kept; the
   * next run plans with them. Returns whether it was set now, and (`said`)
   * whether the whole story went with it.
   *
   * 0.7.2: not when the plan itself charges soon after it (`planSoon`); then
   * that is to be told, once (`say`).
   */
  private emptySet(
    watch: BatteryWatch,
    look: WatchLook,
    zone: string
  ): {
    set: boolean;
    said?: Pick<BatteryWatch, 'told' | 'waits'>;
    say?: string;
  } {
    const st = this.deps.settings();
    const no = { set: false };
    this.emptyWait = null;
    if (
      !this.emptyHelps() ||
      !look.fresh ||
      look.soc === null ||
      look.floorPct === null
    ) {
      return no;
    }
    const now = look.nowMs;
    const f = this.quickFacts();
    const at = {
      ...look,
      watch,
      soc: look.soc,
      floorPct: look.floorPct,
      capKwh: f.capKwh,
    };
    const { hm } = localTime(now, zone);
    const lang = this.msgLang();
    const waits = (planMs: number, setMs?: number) => {
      this.emptyWait = planMs;
      if (watch.waits !== undefined) return no;
      this.deps.log('Charge for the empty battery: waits for the plan');
      const say = emptyWaitText(hm, planMs, watch, zone, lang, setMs);
      return { set: false, said: { waits: now }, say };
    };
    const was = readEmptyBlock(st.get(EMPTY_BLOCK_KEY));
    if (was !== null) {
      const planMs = planInstead(was, at, zone, this.emptyPlan);
      if (planMs === null) return no;
      st.set?.(EMPTY_BLOCK_KEY, null);
      return waits(planMs, tonightSpan(was, zone)?.startMs);
    }
    if (tonightHelps(this.tonightNow(now), at, zone)) return no;
    const due = emptyChargeDue(at);
    if (due === null) return no;
    const choice = chooseEmptyCharge({
      nowMs: now,
      zone,
      prices: allPrices(f),
      guess: guessAt(f),
      socPct: look.soc,
      etaC: f.etaC,
      chargeW: f.chargeW,
      ...due,
      ...(f.room === null ? {} : { capW: f.room }),
    });
    if (choice === null) return no;
    const soon = planSoon(at, choice.startMs);
    if (soon?.wait === true) return waits(soon.startMs);
    const { block, w } = choice;
    const kept: EmptyBlock = {
      id: `e${now.toString(36)}`,
      block,
      atMs: now,
      w,
      endSoc: null,
      soc0: look.soc,
      was: look.soc,
    };
    st.set?.(EMPTY_BLOCK_KEY, kept);
    // 0.7.2: the last word was that it waits for the plan.
    const gone = (watch.waits ?? 0) > (watch.missed ?? 0);
    // The app could not ask it before: what for was said then.
    if (watch.missed !== undefined && !gone) return { set: true };
    const short = watch.told !== undefined;
    const plan = soon !== null ? 'late' : gone ? 'gone' : 'none';
    this.tell(
      emptyChargeText(hm, choice, watch, due.byMs, zone, lang, short, plan),
      'steer'
    );
    return { set: true, ...(short ? {} : { said: { told: now } }) };
  }

  /** 0.6.9: would the app charge an empty battery a little, as it is now? */
  private emptyHelps(): boolean {
    return (
      this.live.isActive() &&
      this.live.view().awaySince === undefined &&
      this.emptyWanted()
    );
  }

  /**
   * 0.6.9: a run in Live without a plan (no prices, say) while that block
   * should charge: after 15 minutes one message, once per block. Not when
   * the battery is as good as full.
   */
  private async tonightMissed(now: number, noPrices: boolean): Promise<void> {
    const zone = this.deps.timeZone();
    const t = this.tonightNow(now);
    // A battery that is away has a message of its own (`live-away.ts`).
    const away = this.live.view().awaySince !== undefined;
    if (t === null || away || this.leftLive()) {
      this.tonightWaits = null;
      return;
    }
    const r = tonightLate(t, this.tonightWaits, now, zone);
    this.tonightWaits = r.late;
    if (!r.tell) return;
    // The charge at the last plan, when that was right before: nothing is
    // read for it, so a Homey that does not answer keeps nobody waiting.
    const age = this.planAt === null ? Infinity : now - this.planAt;
    const soc = this.state.plan?.inp.soc ?? null;
    const known = age <= 2 * TONIGHT_LATE_MS ? soc : null;
    if (tonightFull(t, known, this.lastExec.maxSoc * 100)) return;
    // Kept first: rather one message less than one every five minutes.
    this.keepTonight({ ...t, told: 1 });
    const lang = this.msgLang();
    const head = messageHead(localTime(now, zone).hm, lang);
    const charges = (this.live.heldW() ?? 0) > 0;
    const text = tonightLateText(head, t, noPrices, charges, lang);
    try {
      await (this.deps.message
        ? this.deps.message('problem', text)
        : (this.deps.notify?.(text) ?? Promise.resolve()));
    } catch (error) {
      this.deps.error('Message failed:', describeError(error));
    }
  }

  /**
   * 0.6.9: the guess of the plan, and one for tomorrow at an hour at which the
   * plan makes none yet. Never throws: without it the prices of today count.
   */
  private guessViews(): GuessView[] {
    const out = [...this.planGuesses];
    try {
      const storage = this.deps.storage();
      const g =
        storage === null
          ? null
          : this.guess.forTonight(
              storage,
              this.deps.now(),
              this.deps.timeZone(),
              this.lastEnergy
            );
      if (g !== null) out.push(guessView(g, g.startMs));
    } catch (error) {
      this.deps.error('Price guess failed:', describeError(error));
    }
    return out;
  }

  /** 0.6.9: what the card "Direct regelen" needs to know (`quick.ts`). */
  quickFacts(): QuickFacts {
    const c = this.lastExec;
    const b = this.steered();
    const ready = b !== null && b.mode() !== null;
    const g = readGroupSettings(this.deps.settings().get(GROUP_KEY));
    // The device lets through no more than its own setting; a set has it in
    // its totals.
    const own = (this.multi?.set ?? null) !== null ? null : b?.maxChargeW?.();
    return {
      plan: this.state.plan,
      planAt: this.planAt,
      lastError: this.state.lastError,
      errorCode: this.state.errorCode ?? null,
      prices: this.state.prices ?? null,
      guess: () => this.guessViews(),
      capKwh: c.capKwh,
      minSocPct: c.minSoc * 100,
      maxSocPct: c.maxSoc * 100,
      etaC: c.etaC,
      chargeW: Math.min(c.spMaxW, own != null && own > 0 ? own : Infinity),
      room: this.room,
      lock: interlock(
        {
          otherSwitch: this.lastOtherSwitch,
          noOtherEms: this.steerSettings().noOtherEms,
          batteryReady: ready,
          ...this.blocked(),
        },
        this.msgLang()
      ),
      active: this.live.isActive(),
      due: this.live.isDue(),
      away: !ready,
      unknown: b?.mode() === TILE_UNKNOWN,
      heldW: this.live.heldW(),
      // Storing the sun while it waits is self-consumption to the battery, and
      // holding to the user.
      ...(this.live.isActive()
        ? { orderW: this.sun.phase() === 'on' ? 0 : this.live.powerW() }
        : {}),
      groupMayAct: this.state.steer?.groupMayAct === true,
      groupShared: g.shared,
      baseW: this.usage?.view?.baseW ?? null,
    };
  }

  /** 0.6.7: more than one battery: the option stays off. */
  private sunBlocked(): boolean {
    return (this.multi?.paired ?? 1) > 1 || (this.multi?.set ?? null) !== null;
  }

  private sunOn(): boolean {
    return (
      readSunHold(this.deps.settings().get(SUN_HOLD_KEY)) && !this.sunBlocked()
    );
  }

  /** 0.6.7: on paper it needs the check of every minute too. */
  private sunPaper(): boolean {
    return (
      this.sunOn() &&
      !this.live.isActive() &&
      this.steerSettings().mode === 'shadow'
    );
  }

  /** 0.6.7: the look of every minute (`sun-hold.ts`). Never throws. */
  private async sunMinute(): Promise<void> {
    const enabled = this.sunOn();
    if ((!enabled && !this.sun.busy()) || !this.deps.device) return;
    // One at a time: a write without an answer takes half a minute.
    if (this.sunBusy()) return;
    const mine = this.deps.now();
    this.sunBusyMs = mine;
    try {
      const refs = this.minuteRefs;
      const zone = this.deps.timeZone();
      const read = await readForSun(
        refs,
        this.deps.device,
        () => this.deps.now(),
        zone
      );
      if (this.sunBusyMs !== mine) return; // took minutes: another look went on
      const now = this.deps.now();
      const c = this.lastExec;
      const look = {
        ...read,
        // 0.6.4: a new plug that has not proved itself measures nothing yet.
        ...(this.provingSocket(refs.socket) ? { socketW: null } : {}),
        nowMs: now,
        date: localTime(now, zone).date,
        enabled,
        hold: sunHoldNow(
          now,
          this.sunPlan?.at ?? null,
          this.sunPlan?.quarters ?? []
        ),
        ownW: c.ownW,
        maxSoc: c.maxSoc * 100,
        floorPct: Math.max(c.minSoc * 100, c.tradeFloorPct ?? 0),
        roomW: sunRoom(
          readGroupSettings(this.deps.settings().get(GROUP_KEY)).shared,
          this.groupView,
          now
        ),
      };
      const { selfMode } = this.steerSettings();
      if (this.live.isActive()) {
        await this.live.sunMinute({ look, selfMode, timeZone: zone });
      } else if (this.sunPaper() || this.sun.phase(true) !== 'idle') {
        const last = this.paper.last();
        const { act } = this.sun.look(
          sunPaperLook(
            {
              ...look,
              ...(last !== null && sunHolds(last)
                ? {}
                : { hold: 'no' as const }),
              ready: true,
              holds: null,
            },
            this.sun.phase(true),
            c.spMaxW,
            c.disMaxW ?? c.spMaxW
          ),
          true
        );
        // Nothing is written: on paper it always works at once.
        if (act === 'on') this.sun.wrote(act, true, now, now);
        else if (act === 'back') this.sun.over('off', now);
      }
      this.setSteerStatus();
    } catch (error) {
      this.deps.error('Sun while holding failed:', describeError(error));
    } finally {
      if (this.sunBusyMs === mine) this.sunBusyMs = null;
    }
  }

  private sunBusy(): boolean {
    const at = this.sunBusyMs;
    return at !== null && this.deps.now() - at < GROUP_BUSY_MAX_MS;
  }

  /** 0.6.7: for the page; null while the option was never used. */
  sunView(): SunView | null {
    return this.sun.view(
      readSunHold(this.deps.settings().get(SUN_HOLD_KEY)),
      this.sunBlocked(),
      this.deps.now()
    );
  }

  private shaveSettings(): ShaveSettings {
    return readShave(key => this.deps.settings().get(key));
  }

  /** On paper: Schaduw, with one battery (a set has no plug of its own). */
  private shavePaper(): boolean {
    return (
      this.shaveSettings().on &&
      !this.live.isActive() &&
      this.steerSettings().mode === 'shadow' &&
      (this.multi?.set ?? null) === null
    );
  }

  /** Peak shaving: the look of every minute. Never throws. */
  private async shaveMinute(): Promise<void> {
    const set = this.shaveSettings();
    if ((!set.on && !this.shave.busy()) || !this.deps.device) return;
    const mine = this.deps.now();
    if (
      this.shaveBusyMs !== null &&
      mine - this.shaveBusyMs < GROUP_BUSY_MAX_MS
    ) {
      return;
    }
    this.shaveBusyMs = mine;
    try {
      const refs = this.minuteRefs;
      const zone = this.deps.timeZone();
      const read = await readForSun(
        refs,
        this.deps.device,
        () => this.deps.now(),
        zone
      );
      if (this.shaveBusyMs !== mine) return; // took minutes: another went on
      const now = this.deps.now();
      const live = this.live.isActive();
      const paper = !live && this.shavePaper();
      if (!live && !paper) {
        this.shave.over('live', now);
        return;
      }
      const c = this.lastExec;
      const last = this.paper.last();
      const fixed =
        this.shavePlan === null ||
        this.shavePlan.fixed.includes(last?.q ?? NaN);
      const wantW =
        last !== null && last.mode === 'homey' && !fixed
          ? Math.max(0, Number(last.sp))
          : 0;
      const seen = live
        ? this.live.shaveSeen()
        : {
            wantW,
            freeW: wantW,
            spW: null,
            hold: last !== null && sunHolds(last),
          };
      const holds = sunHoldNow(
        now,
        this.shavePlan?.at ?? null,
        this.shavePlan?.holds ?? []
      );
      const { capW, again, overW } = this.shave.look({
        ...read,
        // 0.6.4: a new plug that has not proved itself measures nothing yet.
        ...(this.provingSocket(refs.socket) ? { socketW: null } : {}),
        ...seen,
        nowMs: now,
        date: localTime(now, zone).date,
        on: set.on,
        limitW: set.limitW,
        ownW: c.ownW,
        paper,
        help: set.help && !this.sunBlocked(),
        hold: seen.hold && holds !== 'no',
        floorPct: Math.max(c.minSoc * 100, c.tradeFloorPct ?? 0),
        giveW: c.disMaxW ?? c.spMaxW,
        capKwh: c.capKwh,
        etaD: c.etaC, // the plan loses as much giving power as taking it
        groupOk: this.shaveGroupOk(),
        sunSwitches: this.sun.switches(now),
      });
      if (live) await this.live.setShaveCap(capW, now, again);
      this.setSteerStatus();
      if (overW !== null) this.deps.houseOver?.(overW, set.limitW);
    } catch (error) {
      this.deps.error('Peak shaving failed:', describeError(error));
    } finally {
      if (this.shaveBusyMs === mine) this.shaveBusyMs = null;
    }
  }

  /**
   * Power from the battery hides what its group carries from the breaker: no
   * help while the devices on it fill it by themselves, or nothing is known.
   */
  private shaveGroupOk(): boolean {
    const { shared } = readGroupSettings(this.deps.settings().get(GROUP_KEY));
    if (!shared) return true;
    const g = this.groupView;
    if (!g?.reading || g.cap !== null || g.out !== null) return false;
    return g.reading.othersW <= g.reading.limitW - MARGIN_W;
  }

  /** Peak shaving, for the page; null while it was never used. */
  shaveView(): ShaveView | null {
    const c = this.lastExec;
    return this.shave.view(this.shaveSettings(), {
      blocked: this.sunBlocked(),
      paper: !this.live.isActive(),
      usualW: this.shavePlan?.usualW ?? null,
      fullW: c.spMaxW,
      giveW: c.disMaxW ?? c.spMaxW,
    });
  }

  private setSteerStatus(): void {
    const g = this.groupView;
    const sun = this.sunView();
    const shave = this.shaveView();
    const low = readEmptyBlock(this.deps.settings().get(EMPTY_BLOCK_KEY));
    const lowSpan = low && tonightSpan(low, this.deps.timeZone());
    this.state.steer = {
      ...this.steerSettings(),
      live: this.live.view(),
      groupMayAct: g !== null && g.settings.shared && g.mayAct,
      ...(this.leftLive() && this.liveHolds()
        ? { pending: true as const }
        : {}),
      ...this.batteryOwnStatus(),
      ...(sun === null ? {} : { sun }),
      ...(shave === null ? {} : { shave }),
      ...(lowSpan
        ? { emptyCharge: { fromMs: lowSpan.startMs, toMs: lowSpan.endMs } }
        : {}),
      ...(this.emptyWait === null ? {} : { emptyWait: this.emptyWait }),
    };
  }

  /** 0.6.9: the same outside a run; never in the way of the next plan. */
  private showSteer(): void {
    try {
      this.setSteerStatus();
    } catch (error) {
      this.deps.error('Steering status failed:', describeError(error));
    }
  }

  /**
   * 0.5.5: a plan run that failed (or Off) keeps no protection charge of an
   * older run: any later charge above 100 W would count as the battery's
   * protection. The next run that reaches
   * batteryOwn starts it again when the battery still charges below 8 %.
   */
  private forgetProtect(): void {
    this.protect = null;
  }

  /**
   * 0.6.9: when the app last had the battery charging: at every run, before
   * and after its order, and every minute. So the end of its own charge is no
   * charge of the battery's own protection.
   */
  private sawCharge(now: number): void {
    if ((this.live.powerW() ?? 0) >= PROTECT_W) this.chargeMs = now;
  }

  /** 0.5.5: for the steering status (`ShadowStatus.steer`). */
  private batteryOwnStatus(): {
    protect: ProtectCharge | null;
    schedule: ScheduleStatus | null;
  } {
    return { protect: this.protect, schedule: this.schedNow };
  }

  /**
   * 0.5.5 (the maker, 18-12): what the battery does by
   * itself, after the steering of a plan run. Never throws.
   *  - Below 8 % it charges from the grid by itself (protect.ts): one
   *    message per such charge, and the flag for the page and widgets.
   *  - It carries out the last valid plan it received: while Live steers,
   *    a schedule Sunpura sent meanwhile (the schedule watch, hourly) is
   *    told once (control-foreign.ts). A warning only: the steering and
   *    Live's lock stay as they are.
   */
  private batteryOwn(
    storage: Storage,
    now: number,
    zone: string,
    mode: EmsMode,
    soc: number | null,
    socketW: number | null,
    p1W: number | null
  ): void {
    try {
      const askW = this.live.isActive() ? this.live.powerW() : null;
      this.sawCharge(now);
      // 0.6.9: read before this run ended its charge, or shown late.
      const age = now - (this.chargeMs ?? -Infinity);
      const mine = age >= 0 && age < CHARGE_SETTLE_MS;
      const appW = mine ? Math.max(askW ?? 0, PROTECT_W) : askW;
      const before = this.protect;
      this.protect = protectStep(before, {
        nowMs: now,
        soc,
        socketW,
        appW,
        p1W,
      });
      if (before === null && this.protect !== null && socketW !== null) {
        const text = protectText(
          localTime(now, zone).hm,
          this.protect.soc,
          socketW,
          this.msgLang()
        );
        void (
          this.deps.message
            ? this.deps.message('steer', text)
            : (this.deps.notify?.(text) ?? Promise.resolve())
        ).catch(error =>
          this.deps.error('Protection message failed:', describeError(error))
        );
      }
      this.watchSchedule(storage, now, zone, mode);
    } catch (error) {
      this.deps.error('Battery check failed:', describeError(error));
    }
  }

  /**
   * 0.6.8: the two warnings about an empty battery (battery-watch.ts), in
   * Schaduw and Live. Words only; never throws.
   */
  private batteryWatch(storage: Storage, zone: string, look: WatchLook): void {
    try {
      const raw = storage.getMeta(BATTERY_WATCH_META);
      const ended = this.emptyEnd;
      const step = batteryWatchStep(
        readBatteryWatch(raw),
        ended === null || ended === 'dropped'
          ? look
          : { ...look, charged: ended, chargedWh: this.emptyWh }
      );
      const text = JSON.stringify(step.state);
      if (text !== (raw ?? '{}')) storage.setMeta(BATTERY_WATCH_META, text);
      this.emptyEnd = null;
      const lang = this.msgLang();
      const { set, said, say } = this.emptySet(step.state, look, zone);
      if (said !== undefined) {
        const state = { ...step.state, ...said };
        storage.setMeta(BATTERY_WATCH_META, JSON.stringify(state));
      }
      // Kept first: rather no message than one every five minutes.
      if (say !== undefined) this.tell(say, 'steer');
      const helps = this.emptyHelps() && step.state.tried === undefined;
      const lines = [
        step.low && lowText(localTime(look.nowMs, zone).hm, step.low.soc, lang),
        // The message about the small charge says it already.
        set
          ? null
          : step.empty && emptyText(step.empty, look.nowMs, zone, lang, helps),
      ];
      for (const line of lines) {
        if (line === null) continue;
        void (
          this.deps.message
            ? this.deps.message('problem', line)
            : (this.deps.notify?.(line) ?? Promise.resolve())
        ).catch(error =>
          this.deps.error('Battery warning failed:', describeError(error))
        );
      }
    } catch (error) {
      this.deps.error('Battery watch failed:', describeError(error));
    }
  }

  /** 0.5.5: the record of the schedule watch of the steered battery. */
  private scheduleRecord() {
    const raw = this.deps.settings().get(DIAG_KEYS.controlWatch);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const all = raw as Record<string, unknown>;
    const id = this.steered()?.id ?? null;
    const keys = Object.keys(all);
    const key =
      id !== null && id !== ''
        ? deviceDiagKey(id)
        : keys.length === 1
          ? keys[0]!
          : null;
    return key === null || !(key in all) ? null : readControlWatch(all[key]);
  }

  /** 0.5.5: the schedule for the page; while Live steers, Sunpura's. */
  private watchSchedule(
    storage: Storage,
    now: number,
    zone: string,
    mode: EmsMode
  ): void {
    const record = mode === 'off' ? null : this.scheduleRecord();
    const t = localTime(now, zone);
    const nowLocal = `${t.date} ${t.hm}`;
    const meta = (this.foreign ??= readForeignMeta(
      storage.getMeta(FOREIGN_META)
    ));
    const step = foreignStep(meta, record, this.live.isActive(), {
      nowLocal,
    });
    if (JSON.stringify(step.meta) !== JSON.stringify(meta)) {
      storage.setMeta(FOREIGN_META, JSON.stringify(step.meta));
    }
    this.foreign = step.meta;
    const told = step.meta.told;
    const base = scheduleNow(record, nowLocal);
    this.schedNow =
      base === null && told === null
        ? null
        : {
            ...(base ?? {
              at: told!.at,
              until: told!.until,
              over: validOver(told!.until, nowLocal),
              n: 0,
              sunpura: false,
            }),
            foreign:
              told !== null && validOver(told.until, nowLocal) !== true
                ? told
                : null,
          };
    if (step.tell !== null) {
      const text = foreignScheduleText(
        t.hm,
        localTime(Date.parse(step.tell.at), zone).hm,
        step.tell.validUntil,
        this.steerSettings().selfMode === 'device',
        this.msgLang()
      );
      this.deps.log('Live: the battery got a schedule of Sunpura meanwhile');
      void (
        this.deps.message
          ? this.deps.message('problem', text)
          : (this.deps.notify?.(text) ?? Promise.resolve())
      ).catch(error =>
        this.deps.error('Schedule message failed:', describeError(error))
      );
    }
  }

  /** 0.4.0: the minute check while the app steers. */
  private startMinute(): void {
    if (this.minuteTimer !== null || this.stopped) return;
    const tick = (): void => {
      this.minuteTimer = this.deps.setTimeout(() => {
        void this.minuteCheck().finally(() => {
          if (this.minuteTimer !== null) tick();
          // 0.6.9: first: a battery that is back without its order.
          void this.live.orderAgain(this.deps.now(), this.lastExec.timeZone);
          // 0.6.7: beside it, so that a slow write for the sun does not make
          // the next check late.
          void this.sunMinute();
          void this.shaveMinute();
        });
      }, 60_000);
    };
    tick();
  }

  private stopMinute(): void {
    if (this.minuteTimer !== null) this.deps.clearTimeout(this.minuteTimer);
    this.minuteTimer = null;
  }

  /**
   * 0.7.2: the numbers of the last plan run, with the main fuse as it is
   * stored now: another answer counts within the minute, and needs no plan run
   * of its own.
   */
  private minuteExec(): ExecConfig {
    const config = { ...this.lastExec };
    delete config.mainA;
    delete config.phases;
    return {
      ...config,
      ...mainsExec(this.deps.settings().get(MAINS_KEY)),
    };
  }

  private async minuteCheck(): Promise<void> {
    this.minuteBusy = true;
    try {
      if (!this.live.isActive() || !this.deps.device) {
        if (!this.sunPaper() && !this.shavePaper()) this.stopMinute();
        return;
      }
      this.sawCharge(this.deps.now());
      const read = async (
        r: RoleRef | null,
        plug = false
      ): Promise<number | null> => {
        if (r === null) return null;
        const d = await this.deps.device!(r.deviceId);
        if (plug && plugAway(d)) return null;
        const v = Number(d?.capabilities[r.capability]?.value);
        return d && Number.isFinite(v) ? v : null;
      };
      // A meter of the sun that is gone must not stop the overload check.
      const tryRead = (id: string, capability: string) =>
        read({ deviceId: id, capability }).catch(() => null);
      const battery = this.minuteRefs.soc?.deviceId ?? null;
      // 0.6.9: a grid meter that is away gives its last value for ever.
      const { p1 } = this.minuteRefs;
      const inUse: { meter: DeviceSnapshot | null } = { meter: null };
      const p1W = await minuteGridW(
        p1,
        () =>
          minuteMeters(
            readRoles(this.deps.settings().get('roles'))?.current.grid ?? [],
            battery
          ),
        async id => {
          const d = await this.deps.device!(id);
          if (id === p1?.deviceId) inUse.meter = d;
          return d;
        },
        () => this.deps.now()
      );
      let socketW = await read(this.minuteRefs.socket, true);
      // 0.6.4: only while a new plug of the battery has not proved itself, and
      // only for the overload check of a charge.
      const proving = this.provingSocket(this.minuteRefs.socket);
      if (proving !== null && (this.live.powerW() ?? 0) > 0) {
        const own = await this.ownAtPlug(proving.battery, tryRead);
        socketW = overloadSocketW(socketW, own.low);
      }
      // 0.7.1: no such plug in Homey any more. Before, this check then did
      // nothing, or failed, for as long as that lasted. 0.7.8: nor one that
      // Homey cannot reach.
      if (socketW === null) {
        socketW = missingSocketW(
          battery === null ? null : await this.ownNoPlug(battery, tryRead),
          this.live.powerW(),
          this.lastExec.ownW
        );
      }
      const config = this.minuteExec();
      // 0.7.2: three phases: the sun hides what the one of the battery carries.
      const roof = this.minuteRefs.roof ?? [];
      const three = config.phases === 3 && (this.live.powerW() ?? 0) > 0;
      const panels = three
        ? await Promise.all(
            roof.map(r => this.deps.device!(r.deviceId).catch(() => null))
          )
        : [];
      const roofW = three
        ? this.roofW(
            roof,
            panels.filter(d => d !== null),
            true
          )
        : undefined;
      await this.live.minute({
        nowMs: this.deps.now(),
        p1W,
        socketW,
        selfMode: this.steerSettings().selfMode,
        config,
        ...(roofW === undefined ? {} : { roofW }),
        ...(this.live.wantsSoc()
          ? { soc: await read(this.minuteRefs.soc ?? null) }
          : {}),
      });
      this.setSteerStatus();
      // 0.7.2: does the number of that meter still move? For the words of
      // `no-grid.ts` only, so after the check itself.
      if (p1 !== null && inUse.meter !== null) {
        this.gridFo.saw(p1, sampleOf(p1, [inUse.meter]), this.deps.now());
      }
    } catch (error) {
      this.deps.error('EMS minute check failed:', describeError(error));
    } finally {
      this.minuteBusy = false;
    }
  }

  status(): ShadowStatus {
    return this.state;
  }

  /** 0.4.27: the cold, for the card on tab Instellingen. */
  coldStatus(values: Record<string, number | string>): ColdView {
    const roles = readRoles(this.deps.settings().get('roles'))?.current;
    // 0.5.5: what the last plan run saw, when it is recent.
    const seen =
      this.coldLast !== null &&
      this.deps.now() - this.coldLast.at < COLD_SEEN_MAX_MS
        ? this.coldLast
        : null;
    return coldView(
      this.coldLearned(this.deps.storage()),
      coldManual(values),
      {
        sensor: (roles?.temp_battery ?? []).length > 0,
        ambient: (roles?.temp_ambient ?? []).length > 0,
      },
      seen
    );
  }

  private coldLearned(storage: Storage | null): ColdLearned | null {
    if (this.cold === undefined && storage !== null) {
      this.cold = parseCold(storage.getMeta(COLD_META));
    }
    return this.cold ?? null;
  }

  /**
   * 0.4.27: learn from the charging since yesterday (once a day; the
   * history at first in parts, a part per run). Never stops the plan.
   */
  private learnTheCold(
    storage: Storage,
    sources: ShadowSources,
    roles: Roles | null,
    now: number,
    zone: string,
    chargeW: number
  ): ColdLearned | null {
    const prev = this.coldLearned(storage);
    if (sources.tempRef === null || !coldDue(prev, now)) return prev;
    const id = sources.battery.id;
    const first = (role: string): string | null => {
      const r = roles?.current[role]?.[0];
      return r ? keyOf(r) : null;
    };
    try {
      this.cold = learnCold(
        storage,
        {
          power: `${id}/measure_power`,
          setpoint: `${id}/target_power`,
          soc: `${id}/measure_battery`,
          sensor: keyOf(sources.tempRef),
          ambient: first('temp_ambient'),
          outdoor: first('temp_outdoor'),
          dc: (roles?.current.pv_dc ?? []).map(keyOf),
        },
        prev,
        { nowMs: now, zone, chargeW }
      );
      storage.setMeta(COLD_META, JSON.stringify(this.cold));
    } catch (error) {
      this.deps.error('Learning the cold failed:', describeError(error));
      this.cold = { ...(prev ?? emptyCold()), at: now, busy: false };
    }
    return this.cold;
  }

  /**
   * 0.7.2: what the solar panels give (W), for a house with three phases
   * (`hiddenW` of exec.ts); 0 in the dark, whatever a meter that hangs says.
   * `fresh`: only numbers of now, for the check of every minute, that stops the
   * charging. Many inverters give a number every five or fifteen minutes: then
   * a cloud would look like a house that asks too much. The plan run counts
   * with such a number as well: there the battery only charges slower.
   */
  private roofW(
    refs: readonly RoleRef[],
    devices: readonly DeviceSnapshot[],
    fresh: boolean
  ): number | null {
    const now = this.deps.now();
    const nowS = Math.floor(now / 1000);
    if (this.darkFn()?.(nowS, nowS + 900) === true) return 0;
    const given = refs
      .map(r => sampleOf(r, devices))
      .filter(s => !fresh || now - (s.updatedMs ?? 0) <= ROOF_FRESH_MS)
      .map(s => s.value)
      .filter(w => w !== null);
    return given.length === 0
      ? null
      : given.reduce((sum, w) => sum + Math.max(0, w), 0);
  }

  /** 0.6.9: above this (W) the roof was measured wrong. */
  private roofMaxW(keys: Pick<LearnKeys, 'pvAc'>): number {
    return roofMaxW(this.deps.settings().get(SOLAR_PLANES_KEY), keys.pvAc);
  }

  /**
   * 0.7.2: the database for whatever reads the AC side of a battery: without a
   * meter at the battery also over the time that side was not recorded
   * (`house-side-history.ts`). With a meter it is the database itself.
   */
  private houseStorage(): Storage | null {
    const storage = this.deps.storage();
    return storage && withHouseHistory(storage, this.sides);
  }

  /** 0.4.29: the use per device today so far, for tab Apparaten. */
  usageToday(): UsageToday | null {
    const storage = this.houseStorage();
    const from = this.useFrom;
    if (storage === null || from === null) return null;
    const run = this.state.lastRunAt;
    if (this.useToday === null || this.useToday.run !== run) {
      let view: UsageToday | null = null;
      try {
        view = usageToday(
          storage,
          from.keys,
          from.plugs,
          from.lamps,
          this.deps.timeZone(),
          Math.floor(this.deps.now() / 1000),
          this.darkFn(),
          this.roofMaxW(from.keys)
        );
      } catch (error) {
        this.deps.error('Usage today failed:', describeError(error));
      }
      this.useToday = { run, view };
    }
    return this.useToday.view;
  }

  /** 0.4.29: the peaks no plug explains, for tab Apparaten. */
  unknownPeaks(): PeakView | null {
    const storage = this.deps.storage();
    if (storage === null) return null;
    try {
      const nowS = Math.floor(this.deps.now() / 1000);
      const rows = readPeakRows(this.deps.settings().get(PEAK_NAMES_KEY));
      const view = this.peaks.view(storage, nowS, this.deps.timeZone(), rows);
      const lost = view?.lost;
      if (!view || !lost) return view;
      if (this.state.appliancesUnrecorded?.some(p => p.id === lost.plug)) {
        return { ...view, lost: { ...lost, off: true } };
      }
      // 0.7.2: not in Homey's list: removed, or only not shared with this app,
      // and then it may well measure on. Asked beside it, never waited for: the
      // page has it the next time.
      const sight = this.deps.sight?.() ?? null;
      if (sight === null || this.deviceNames.has(lost.plug)) return view;
      void sight.look([lost.plug]);
      return sight.known(lost.plug) === 'hidden'
        ? { ...view, lost: { ...lost, hidden: true } }
        : view;
    } catch (error) {
      this.deps.error('Unknown peaks failed:', describeError(error));
      return null;
    }
  }

  /** 0.4.29: the names the user gave such peaks (`peak-names.ts`). */
  private peakNames(): PeakName[] {
    return readPeakNames(this.deps.settings().get(PEAK_NAMES_KEY));
  }

  /** 0.4.29: another name: the use per device again, the rest stays. */
  peakNamesChanged(): void {
    this.usageAgain();
    // 0.7.2: not for what the app itself stored: no plan run for a name.
    const now = JSON.stringify(this.deps.settings().get(PEAK_NAMES_KEY));
    if (now !== this.peakNamesKept) this.kick();
  }

  /** The next run works the use per device out; until then the old one. */
  private usageAgain(): void {
    if (this.usage !== null) this.usage = { ...this.usage, at: 0 };
  }

  private findPeaks(
    storage: Storage,
    now: number,
    zone: string,
    dark: ((startS: number, endS: number) => boolean) | undefined
  ): void {
    const from = this.useFrom;
    if (from === null) return;
    try {
      const nowS = Math.floor(now / 1000);
      const ids = [...countedPlugs(from.plugs), ...from.lamps].map(
        p => p.signalId
      );
      const day = this.peaks.step(storage, from.keys, ids, nowS, zone, dark);
      // A named peak of that day belongs in the use per device as well, as
      // far as the card goes back (else 28 times for nothing).
      const first = localDate(nowS - (USAGE_DAYS + 1) * 86_400, zone);
      if (day !== null && day >= first && this.peakNames().length > 0) {
        this.usageAgain();
      }
      // 0.6.4: is a new plug on one of the devices with a name?
      const hid = readApplianceSettings(
        this.deps.settings().get(APPLIANCES_KEY)
      );
      const plugs = countedPlugs(from.plugs).filter(p => !isHidden(hid, p.id));
      this.peaks.explain(storage, this.peakNames(), plugs, nowS, zone);
      // 0.7.2: does the device of a plug that stopped go on as a peak? And a
      // plug that is back ends the name its device had meanwhile.
      const kept = this.peaks.missing(
        storage,
        from.keys,
        readPeakRows(this.deps.settings().get(PEAK_NAMES_KEY)),
        plugs,
        ids,
        nowS,
        zone,
        dark
      );
      if (kept !== null) {
        this.peakNamesKept = JSON.stringify(kept);
        this.deps.settings().set?.(PEAK_NAMES_KEY, kept);
        this.usageAgain();
      }
    } catch (error) {
      this.deps.error('Unknown peaks failed:', describeError(error));
    }
  }

  /** Review 0.5.1 (DPM-1): ids of this app's own Smart Sockets, for the page. */
  ownSocketIds(): ReadonlySet<string> {
    return this.ownSockets;
  }

  /**
   * 0.7.2: one look at the battery after "Stop de app" (`after-stop.ts`): only
   * reads. Null when the user chose something else meanwhile.
   */
  private async stopLook(askedMs: number): Promise<StopLook | null> {
    const b = this.steered();
    const { mode } = this.steerSettings();
    const { p1, socket, soc } = this.minuteRefs;
    const device = this.deps.device;
    if (
      mode === 'live' ||
      this.liveHolds() ||
      b === null ||
      b.mode() !== 'self' ||
      !soc ||
      !device
    ) {
      return null;
    }
    const read = async (id: string, capability: string) => {
      const d = await device(id).catch(() => null);
      const v = d?.available ? d.capabilities[capability]?.value : null;
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    };
    // A meter that hangs says nothing about what the battery does.
    const alive = async (r: RoleRef | null) => {
      const d = r && (await device(r.deviceId).catch(() => null));
      const x = r && d ? sampleOf(r, [d]) : null;
      return x && !baseProblem(x, this.deps.now()) ? x.value : null;
    };
    const plugW = await alive(socket);
    return {
      batteryW: plugW ?? (await this.ownAtPlug(soc.deviceId, read)).w,
      ownW: await read(soc.deviceId, 'measure_power'),
      gridW: await alive(p1),
      soc: await read(soc.deviceId, soc.capability),
      holds: b.holds?.(askedMs) ?? null,
    };
  }

  /** 0.4.17: the group of the battery, for the page. */
  groupStatus(): GroupView | null {
    return this.groupView;
  }

  /**
   * 0.4.27: the plugs that fell silent together with the
   * battery's plug in the last outage of its group (`group-find.ts`).
   */
  findGroup(): GroupFindView {
    const storage = this.houseStorage();
    const { socket, p1 } = this.minuteRefs;
    if (storage === null || socket === null || p1 === null) {
      return { socket: false, found: null };
    }
    const byKey = new Map(storage.listSignals().map(s => [s.key, s.id]));
    const socketId = byKey.get(keyOf(socket));
    const p1Id = byKey.get(keyOf(p1));
    if (socketId === undefined || p1Id === undefined) {
      return { socket: false, found: null };
    }
    const views = this.state.appliances ?? [];
    const r = findGroup(
      storage,
      { socket: socketId, p1: p1Id },
      views.flatMap(v => {
        const id = byKey.get(`${v.id}/measure_power`);
        return id === undefined ? [] : [{ id: v.id, signalId: id }];
      }),
      Math.floor(this.deps.now() / 1000)
    );
    const named = (ids: readonly string[]): GroupPlugName[] =>
      ids.map(id => ({ id, name: views.find(v => v.id === id)?.name ?? id }));
    return {
      socket: true,
      found:
        r === null
          ? null
          : {
              fromS: r.fromS,
              toS: r.toS,
              sure: named(r.sure),
              unsure: named(r.unsure),
            },
    };
  }

  /**
   * 0.4.17: the group guard, once a minute (app.ts), whatever
   * the main switch: the plugs on the battery's group (recorded values,
   * or read when not recorded), the socket and the grid meter read fresh.
   * While the app steers it lowers the charging itself; in shadow only when
   * the user chose so and nobody else steers; else a message. Never throws.
   */
  async groupMinute(
    current: (key: string) => number | null | undefined
  ): Promise<void> {
    // 0.4.27: one check at a time, but never blocked for good.
    const startMs = this.deps.now();
    if (
      this.groupBusyMs !== null &&
      startMs - this.groupBusyMs < GROUP_BUSY_MAX_MS
    ) {
      return;
    }
    this.groupBusyMs = startMs;
    try {
      const st = this.deps.settings();
      const settings = readGroupSettings(st.get(GROUP_KEY));
      const now = this.deps.now();
      const zone = this.deps.timeZone();
      const views = this.state.appliances ?? [];
      const nameOf = new Map(views.map(v => [v.id, v.name] as const));
      const valueOf = async (
        deviceId: string,
        cap: string
      ): Promise<number | null> => {
        const v = current(`${deviceId}/${cap}`);
        if (v !== undefined) return v;
        if (!this.deps.device) return null;
        // 0.4.27: a plug that is gone or does not answer has no reading; the
        // guard goes on with the others.
        const d = await this.deps.device(deviceId).catch(() => null);
        const x = Number(d?.capabilities[cap]?.value);
        return d && d.available !== false && Number.isFinite(x) ? x : null;
      };
      // 0.4.28: what sits behind what, from the settings themselves:
      // the learned plugs are not there yet right after a restart.
      const parents = plugParents(
        readApplianceSettings(st.get(APPLIANCES_KEY))
      );
      // 0.7.1: is a device without a reading there at all? Only then asked.
      const isGone = async (r: RoleRef): Promise<boolean> => {
        const d = await this.deps.device?.(r.deviceId).catch(() => undefined);
        return (
          d === null || (!!d && d.capabilities[r.capability] === undefined)
        );
      };
      // 0.7.8: or is it there, and can Homey not reach it?
      const isAway = async (r: RoleRef): Promise<boolean> =>
        plugAway(await this.deps.device?.(r.deviceId).catch(() => null));
      const plugs: GroupPlugReading[] = [];
      if (settings.shared) {
        for (const id of settings.plugs) {
          const w = await valueOf(id, 'measure_power');
          const ref = { deviceId: id, capability: 'measure_power' };
          plugs.push({
            id,
            name: nameOf.get(id) ?? this.deviceNames.get(id) ?? id,
            w,
            ...(w === null && (await isGone(ref)) ? { gone: true } : {}),
          });
        }
      }
      const refs = this.minuteRefs;
      let batteryW =
        refs.socket === null
          ? null
          : await valueOf(refs.socket.deviceId, refs.socket.capability);
      const noPlug = settings.shared && batteryW === null ? refs.socket : null;
      const ownW = async (): Promise<number | null> =>
        refs.soc === undefined
          ? null
          : ((await this.ownNoPlug(refs.soc.deviceId, valueOf))?.w ?? null);
      // 0.7.1: without its plug the battery itself says what it takes.
      if (noPlug !== null && (await isGone(noPlug))) batteryW = await ownW();
      const away =
        noPlug !== null && batteryW === null && (await isAway(noPlug));
      // 0.6.4: only while a new plug of the battery has not proved itself.
      const proving = this.provingSocket(refs.socket);
      if (proving !== null) {
        batteryW = await this.provedW(proving, batteryW, valueOf, now);
      }
      // 0.7.8: after that: a plug that is away does not prove itself.
      if (away) batteryW = await ownW();
      const p1W =
        refs.p1 === null
          ? null
          : await valueOf(refs.p1.deviceId, refs.p1.capability);
      const inGroup = new Set(settings.plugs);
      let total = 0;
      let withValue = 0;
      for (const v of views) {
        if (inGroup.has(v.id)) continue;
        const x = current(`${v.id}/measure_power`);
        // 0.4.27: not recorded (unticked) says nothing about an outage.
        if (x === undefined) continue;
        total++;
        if (typeof x === 'number') withValue++;
      }
      const steer = this.steerSettings();
      const liveOn = this.live.isActive();
      const b = this.steered();
      const lock = interlock(
        {
          otherSwitch: this.lastOtherSwitch,
          noOtherEms: steer.noOtherEms,
          batteryReady: b !== null && b.mode() !== null,
          // 0.7.2: it could not put the battery back as it was.
          unknown: b?.mode() === TILE_UNKNOWN,
          ...this.blocked(), // 0.5.6: with a set the guard only reports
        },
        this.msgLang()
      );
      // Live is writing: the tile does not show it yet. The next minute.
      if (this.live.isWriting()) {
        this.liveWriteMs ??= now;
        if (now - this.liveWriteMs < GROUP_BUSY_MAX_MS) return;
      } else this.liveWriteMs = null;
      // 0.4.27: in Live only while the app gives the battery a power; there
      // is no ceiling for self-consumption.
      const selfNow = liveOn && b !== null && this.live.powerW() === null;
      const mayAct = liveOn ? !selfNow : settings.intervene && lock.ok;
      const whyNot = selfNow
        ? pick(
            this.msgLang(),
            'de accu staat op zelfconsumptie',
            'on self-consumption the battery runs itself'
          )
        : !liveOn && settings.intervene && !lock.ok
          ? lock.reasons.join('; ')
          : null;
      // 0.4.27: the tile is not as the guard left it (the user, a flow, or
      // Live that ended): that ceiling is over. Only a new overload sets one.
      if (
        !liveOn &&
        this.group !== null &&
        this.group.cap !== null &&
        b !== null &&
        b.mode() !== null &&
        this.groupRestore?.tile !== tileOf(b)
      ) {
        this.keepGroupRestore(null);
        this.group = { ...this.group, cap: null, roomSince: null };
      }
      const resumed = await this.groupResume(
        now,
        b,
        steer,
        settings.shared && mayAct
      );
      const tile = b === null ? null : tileOf(b);
      const moved =
        !liveOn &&
        (this.group?.cap ?? null) === null &&
        this.groupTile !== null &&
        this.groupTile !== tile;
      const r = this.words.message(
        tell =>
          groupStep(
            {
              nowMs: now,
              hmOf: ms => localTime(ms, zone).hm,
              settings,
              batteryW,
              ...(away ? { plugAway: true } : {}),
              batteryName:
                this.socketName ??
                pick(this.msgLang(), 'accu-stekker', 'battery plug'),
              plugs,
              parents,
              p1W,
              others: { withValue, total },
              mayAct: mayAct && !moved,
              whyNot,
              selfNow,
              lang: this.msgLang(), // 0.6.0: only the words of the messages
              tell,
              fullW: this.lastExec.spMaxW,
              wasW: liveOn ? null : (this.groupRestore?.wasW ?? null),
            },
            this.group
          ),
        true // kept below: the ceiling does not wait for the database
      );
      this.group = r.state;
      const cap = r.state.cap;
      if (cap === null) this.capFailed = false;
      // 0.4.27: the ceiling counts once the battery confirmed it; until then
      // again every minute. Live looks itself whether there is something to
      // write (also when it was switched on while a ceiling was set).
      const wanted: GroupAction | null =
        r.action ??
        (cap !== null &&
        (liveOn || (b !== null && tileOf(b) !== `homey/${cap.w}`))
          ? { kind: 'cap', w: cap.w }
          : null);
      // In shadow the battery goes on Homey control only while the group is
      // over its limit: a ceiling must not make it charge.
      const action =
        wanted?.kind === 'cap' &&
        !liveOn &&
        !r.reading.over &&
        b?.mode() !== 'homey'
          ? null
          : wanted;
      let note: string | null = resumed;
      if (action !== null) {
        note = await this.groupAct(action, {
          liveOn,
          selfMode: steer.selfMode,
          batteryW,
          why: settings.shared && mayAct ? 'room' : 'stopped',
          alone: r.message === null,
        });
      } else if (liveOn) {
        this.keepGroupRestore(null);
        await this.live.setGroupCap(null);
      }
      this.words.keep();
      const after = this.steered();
      this.groupTile = after === null ? null : tileOf(after);
      if (r.message) {
        // 0.6.10: a ceiling that did not get through: not "now charges at …".
        const refused = this.capFailed ? r.refused : undefined;
        const text = refused ?? withNote(r.message, note);
        if (refused !== undefined && r.overload) r.overload.text = refused;
        await (this.deps.message
          ? this.deps.message('group', text)
          : (this.deps.notify?.(text) ?? Promise.resolve()));
      } else if (note) {
        await (this.deps.message
          ? this.deps.message('group', note)
          : (this.deps.notify?.(note) ?? Promise.resolve()));
      }
      if (r.overload) this.deps.groupOverload?.(r.overload);
      this.groupView = {
        settings,
        reading: settings.shared ? r.reading : null,
        plugs: groupPlugViews(plugs, parents, doubted(r.state.doubt, now)),
        socketName: this.socketName,
        cap: cap
          ? { w: cap.w, sinceMs: cap.sinceMs, failed: this.capFailed }
          : null,
        mayAct,
        whyNot,
        lastOver: r.state.lastOver,
        out: r.state.out
          ? { atMs: r.state.out.atMs, names: r.state.out.names }
          : null,
      };
    } catch (error) {
      this.deps.error('Group guard failed:', describeError(error));
    } finally {
      this.groupBusyMs = null;
    }
  }

  /**
   * Carry out a ceiling of the group guard. Live: through the steering
   * (it keeps every setpoint under it). Shadow with the option: the battery
   * goes to Homey control at the ceiling, and back to what it did when the
   * ceiling is lifted. Returns a line for the message, or null.
   */
  private async groupAct(
    action: GroupAction,
    p: {
      liveOn: boolean;
      selfMode: SelfMode;
      batteryW: number | null;
      why: 'room' | 'stopped';
      /** No other message in this minute: the line must stand alone. */
      alone: boolean;
    }
  ): Promise<string | null> {
    if (p.liveOn) {
      this.keepGroupRestore(null);
      let ok =
        action.kind === 'cap'
          ? await this.live.setGroupCap(action.w, action.again)
          : await this.live.setGroupCap(null);
      // The battery is away: the new ceiling is not on it.
      if (ok === null && this.steered() === null) {
        ok = p.alone && !this.capFailed ? null : false;
      }
      return action.kind === 'cap' ? this.capNote(ok, action.w, p.alone) : null;
    }
    await this.live.setGroupCap(null);
    const b = this.steered();
    if (action.kind === 'release') {
      return this.groupGiveBack(b, p.selfMode, action.why ?? p.why);
    }
    if (b === null) return null;
    const now = this.deps.now();
    const back = this.groupRestore;
    const kept = back !== null && back.tile === tileOf(b) ? back : null;
    // 0.4.27: still to be handed back after Live: not to Live's setpoint.
    const due = this.live.owes(tileOf(b));
    const before = kept ?? {
      mode: due ? p.selfMode : b.mode(),
      tp: due ? 0 : b.targetPower(),
      wasW: p.batteryW,
      sinceMs: now,
    };
    // Kept before the write, so that a restart right after it knows.
    const next = { ...before, w: action.w, changedMs: now };
    this.keepGroupRestore({ ...next, tile: tileOf(b) });
    const w = await b.apply({ kind: 'power', watts: action.w });
    if (w.ok) this.keepGroupRestore({ ...next, tile: tileOf(b) });
    const note = this.capNote(w.ok, action.w, p.alone);
    return note !== null || kept !== null || before.mode === 'homey'
      ? note
      : this.words.message(tell =>
          capHomeyText(before.mode, this.msgLang(), tell)
        );
  }

  /**
   * 0.4.27: a ceiling that did not get through is said once, and once more
   * when it did after all. `ok` null (Live): there was nothing to write.
   */
  private capNote(
    ok: boolean | null,
    w: number,
    alone: boolean
  ): string | null {
    const failedBefore = this.capFailed;
    this.capFailed = ok === false;
    if (ok === null || ok !== failedBefore) return null;
    const { hm } = localTime(this.deps.now(), this.deps.timeZone());
    const lang = this.msgLang();
    return ok
      ? this.words.message(tell => capOkText(hm, w, lang, tell))
      : capFailedText(hm, alone, lang);
  }

  /** Keep (or clear) what the battery goes back to, also over a restart. */
  private keepGroupRestore(back: GroupRestore | null): void {
    if (back === null && this.groupRestore === null) return;
    this.groupRestore = back;
    this.groupBackFailed = false;
    try {
      this.deps
        .storage()
        ?.setMeta(
          GROUP_RESTORE_META,
          back === null ? '' : JSON.stringify(back)
        );
    } catch (error) {
      this.deps.error('Group restore not kept:', describeError(error));
    }
  }

  /**
   * 0.4.27: the battery back to what it did before the ceiling. Nothing when
   * someone else took over since; when the battery is away or does not
   * confirm, what to do is kept and tried again (`groupResume`).
   */
  private async groupGiveBack(
    b: LiveBattery | null,
    selfMode: SelfMode,
    why: 'room' | 'stopped' | 'idle'
  ): Promise<string | null> {
    const back = this.groupRestore;
    if (back === null || b === null || b.mode() === null) return null;
    if (back.tile !== tileOf(b)) {
      this.keepGroupRestore(null);
      return null;
    }
    const w = await b.apply(giveBackCommand(back, selfMode));
    const told = this.groupBackFailed;
    if (w.ok) this.keepGroupRestore(null);
    else this.groupBackFailed = true;
    const hm = localTime(this.deps.now(), this.deps.timeZone()).hm;
    return told && !w.ok
      ? null
      : this.words.message(tell =>
          giveBackText(hm, back, why, w.ok, this.msgLang(), tell)
        );
  }

  /**
   * 0.4.27: a ceiling set before a restart (or one whose lifting failed):
   * while the guard may act, it goes on with it and lifts it once there is
   * room; otherwise (also when the battery never confirmed the ceiling) the
   * battery goes back at once. The meters are known after the first plan
   * run; without one, or in Live as long as that does not start, it goes
   * back after 10 minutes. Returns a line for the message, or null.
   */
  private async groupResume(
    now: number,
    b: LiveBattery | null,
    steer: { mode: EmsMode; selfMode: SelfMode },
    mayGuard: boolean
  ): Promise<string | null> {
    const storage = this.deps.storage();
    if (this.groupReadMs === null) {
      if (storage === null) return null; // the database still opens
      this.groupReadMs = now;
      this.groupRestore ??= readGroupRestore(
        storage.getMeta(GROUP_RESTORE_META)
      );
    }
    const back = this.groupRestore;
    if (back === null || (this.group?.cap ?? null) !== null) return null;
    if (this.live.isActive()) {
      this.keepGroupRestore(null); // Live steers the battery itself
      return null;
    }
    if (b === null || b.mode() === null) return null;
    const known =
      this.minuteRefs.socket !== null || this.minuteRefs.p1 !== null;
    // Live is about to take over (or to refuse: then the mode is shadow).
    if (
      (!known || steer.mode === 'live') &&
      now - this.groupReadMs < GROUP_RESUME_WAIT_MS
    ) {
      return null;
    }
    const on = tileOf(b) === back.tile && back.tile === `homey/${back.w}`;
    if (!known || !mayGuard || !on) {
      return this.groupGiveBack(b, steer.selfMode, 'stopped');
    }
    this.group = {
      ...(this.group ?? GROUP_IDLE),
      cap: { w: back.w, sinceMs: back.sinceMs, changedMs: back.changedMs },
    };
    return null;
  }

  // --- 0.6.4: a plug or meter replaced ("Vervangen door…") ----------------------

  /** The new plugs of batteries that have not proved themselves yet. */
  private unproved(): SocketChecks {
    if (this.socketChecks === undefined) {
      const storage = this.deps.storage();
      if (storage === null) return {};
      try {
        this.socketChecks = readSocketChecks(
          storage.getMeta(SOCKET_CHECK_META)
        );
      } catch (error) {
        // Asked again next minute; the guard itself goes on.
        this.deps.error('Socket check not read:', describeError(error));
        return {};
      }
    }
    return this.socketChecks;
  }

  /** The check of a new plug of the battery, when `socket` is that plug. */
  private provingSocket(socket: RoleRef | null): SocketCheck | null {
    return socket === null ? null : (this.unproved()[keyOf(socket)] ?? null);
  }

  /** What the battery itself takes at its plug (`batteryOwnW`). */
  private async ownAtPlug(
    battery: string,
    valueOf: (deviceId: string, cap: string) => Promise<number | null>
  ): Promise<ReturnType<typeof batteryOwnW>> {
    // 0.7.2: the battery itself, without its panels: nothing to take apart.
    const side = await valueOf(battery, HOUSE_SIDE);
    if (side !== null) return { w: side, low: side, sure: true };
    const roles = readRoles(this.deps.settings().get('roles'));
    const watts = new Map<string, number | null>();
    for (const r of [
      { deviceId: battery, capability: 'measure_power' },
      ...(roles?.current.pv_dc ?? []),
    ]) {
      watts.set(keyOf(r), await valueOf(r.deviceId, r.capability));
    }
    return batteryOwnW(
      (deviceId, capability) =>
        watts.get(keyOf({ deviceId, capability })) ?? null,
      roles,
      battery,
      this.multi?.paired ?? 1
    );
  }

  /**
   * 0.7.8: the same while there is no plug to ask; null when the battery does
   * not report its power.
   */
  private async ownNoPlug(
    battery: string,
    valueOf: (deviceId: string, cap: string) => Promise<number | null>
  ): Promise<ReturnType<typeof batteryOwnW> | null> {
    const d = await this.deps.device?.(battery).catch(() => null);
    return noPower(d) ? null : this.ownAtPlug(battery, valueOf);
  }

  /**
   * What the group guard counts for the battery until its new plug and the
   * battery itself agree: the higher of the two (`socketCheckStep`).
   */
  private async provedW(
    check: SocketCheck,
    plugW: number | null,
    valueOf: (deviceId: string, cap: string) => Promise<number | null>,
    now: number
  ): Promise<number | null> {
    const own = await this.ownAtPlug(check.battery, valueOf);
    const step = socketCheckStep(check, {
      nowMs: now,
      plugW,
      ownW: own.w,
      sure: own.sure,
    });
    // Of this plug only: that of another battery is still to be proved.
    const before = this.unproved();
    const checks = { ...before };
    if (step.check === null) delete checks[check.key];
    else checks[check.key] = step.check;
    const kept = keptSocketChecks(checks);
    this.socketChecks = checks;
    if (kept !== keptSocketChecks(before)) {
      // A full disk must not stop the guard: this is only for a restart.
      try {
        this.deps.storage()?.setMeta(SOCKET_CHECK_META, kept);
      } catch (error) {
        this.deps.error('Socket check not kept:', describeError(error));
      }
    }
    if (step.check === null) {
      this.deps.log('The new plug of the battery agrees with the battery');
    }
    if (step.tell && own.w !== null) {
      const text = socketDiffersText(
        localTime(now, this.deps.timeZone()).hm,
        {
          name:
            this.socketName ??
            pick(this.msgLang(), 'accu-stekker', 'battery plug'),
          plugW,
          ownW: own.w,
        },
        this.msgLang()
      );
      void (
        this.deps.message
          ? this.deps.message('problem', text)
          : (this.deps.notify?.(text) ?? Promise.resolve())
      ).catch(error =>
        this.deps.error('Plug message failed:', describeError(error))
      );
    }
    return step.w;
  }

  /** Something reads the settings or writes to the battery now. */
  private busyNow(): boolean {
    const group = this.groupBusyMs;
    return (
      this.running ||
      this.reportBusy ||
      this.minuteBusy ||
      this.sunBusy() ||
      (group !== null && this.deps.now() - group < GROUP_BUSY_MAX_MS) ||
      this.live.isWriting()
    );
  }

  /**
   * Runs `work` between two plan runs. A run reads its settings at several
   * moments (the roles at the start, the group later on), so a change in the
   * middle would mix the old and the new plug; the check of the group and the
   * writes to the battery are left alone as well. `before` (the devices read
   * now, the recorder ready) may take a while: when something began
   * meanwhile, it waits again. `work` itself has no wait in it, so nothing
   * can come in between. Throws GateBusy after GATE_MAX_MS.
   */
  async betweenRuns<T>(
    work: () => T,
    before?: () => Promise<void>
  ): Promise<T> {
    const start = this.deps.now();
    for (;;) {
      if (!this.busyNow()) {
        await before?.();
        if (!this.busyNow()) {
          this.held = { app: this.appLearned, usage: this.usage };
          try {
            return work();
          } finally {
            this.held = { app: null, usage: null };
          }
        }
      }
      if (this.deps.now() - start >= GATE_MAX_MS) throw new GateBusy();
      await new Promise<void>(resolve => {
        this.deps.setTimeout(resolve, GATE_LOOK_MS);
      });
    }
  }

  applianceNow(id: string): { role: ApplianceRole; runs: number } | null {
    const v = (this.state.appliances ?? []).find(x => x.id === id);
    return v === undefined ? null : { role: v.role, runs: v.learn?.n ?? 0 };
  }

  replaceHints(): readonly ReplaceHint[] {
    return this.state.plugHints ?? [];
  }

  awaySince(id: string): number | null {
    return this.unavailableSince[id] ?? null;
  }

  /**
   * The settings and the database know the new device; now what is in memory,
   * in the same stretch. The checks of the coming minutes (the group, Live)
   * look at the new one right away, and a new plan follows within seconds.
   * A ceiling of the group stays: it is about the battery, not about a plug.
   */
  deviceReplaced(r: Replaced): void {
    const { from, to, toName } = r;
    const now = this.deps.now();
    const after = new Map(r.tasks.map(t => [t.before, t.after] as const));
    const next = <R extends RoleRef | null | undefined>(ref: R): R => {
      const key = ref ? after.get(keyOf(ref)) : undefined;
      if (key === undefined) return ref;
      const at = key.indexOf('/');
      return {
        deviceId: key.slice(0, at),
        capability: key.slice(at + 1),
      } as R;
    };
    const socket = this.minuteRefs.socket;
    this.minuteRefs = {
      ...this.minuteRefs,
      p1: next(this.minuteRefs.p1),
      socket: next(socket),
    };
    if (socket !== null && socket.deviceId === from) this.socketName = toName;
    if (this.nowRefs !== null) {
      const { grid, pvAc, batteryAc } = this.nowRefs.keys;
      this.nowRefs = {
        ...this.nowRefs,
        keys: {
          grid: next(grid),
          pvAc: pvAc.map(next),
          batteryAc: batteryAc.map(next),
        },
        ...(this.nowRefs.pvDc ? { pvDc: this.nowRefs.pvDc.map(next) } : {}),
      };
    }
    this.nowCache = null;
    this.energyKept = null; // 0.7.2: days that count with it are due again
    this.deviceNames.delete(from);
    this.deviceNames.set(to, toName);
    this.socketChecks = undefined;

    if (this.group !== null) {
      const g = this.group;
      const seen = { ...g.seen };
      const lastW = { ...(g.lastW ?? {}) };
      delete seen[from];
      delete lastW[from];
      const { plugs } = readGroupSettings(this.deps.settings().get(GROUP_KEY));
      if (plugs.includes(to) && r.w !== null) {
        // When it falls silent at once, the guard still counts this power.
        seen[to] = now;
        lastW[to] = [now, r.w];
      }
      this.group = {
        ...g,
        seen,
        lastW,
        // A doubt about the old plug goes with it. One about a plug in front
        // of it stays: what sits behind that one is the same.
        doubt: Object.fromEntries(
          Object.entries(g.doubt ?? {})
            .filter(([id]) => id !== from && id !== to)
            .map(([id, d]) => [
              id,
              {
                ...d,
                kids: d.kids
                  .split(',')
                  .map(kid => (kid === from ? to : kid))
                  .join(),
              },
            ])
        ),
      };
    }

    const view = (v: ApplianceView): ApplianceView => ({
      ...v,
      ...(v.id === from ? { id: to, name: toName } : {}),
      parent: v.parent === from ? to : v.parent,
    });
    const known = (this.state.appliances ?? []).some(v => v.id === from);
    this.state = {
      ...this.state,
      appliances: this.state.appliances
        ?.filter(v => v.id !== to || !known)
        .map(view),
      appliancesUnrecorded: this.state.appliancesUnrecorded?.filter(
        p => p.id !== to
      ),
      staleDevices: this.state.staleDevices?.filter(d => d.id !== from),
      plugHints: this.state.plugHints?.filter(
        h => h.id !== to && h.oldId !== from
      ),
    };
    // The next run learns again; until then what the old plug learned, or
    // that one plan would not know the runs in the consumption profile.
    const held = this.held.app ?? this.appLearned;
    if (held !== null) {
      const map = new Map(held.map);
      const was = map.get(from);
      map.delete(from);
      if (was !== undefined) map.set(to, was);
      this.appLearned = { at: 0, map };
    }
    this.usage = this.held.usage ?? this.usage;
    this.usageAgain();
    this.useFrom = null;
    this.useToday = null;
    this.peaks.askAgain();
    for (const t of r.tasks) {
      if (t.role === 'grid') this.gridFo.rename(t.before, t.after);
      if (
        t.role === 'grid' ||
        t.role === 'pv_ac' ||
        t.role === 'pv_dc' ||
        t.role.startsWith(BATTERY_METER)
      ) {
        this.learned = null;
      }
    }
    delete this.unavailableSince[from];
    this.kick();
  }

  /** 0.4.7: learn the plugs again (their settings changed). */
  resetAppliances(): void {
    // 0.6.4: 0 = the next run learns again already (`deviceReplaced`).
    if (this.appLearned?.at !== 0) this.appLearned = null;
    this.usage = null;
  }

  /**
   * 0.5.6: room after a heavy step, when the app gives the means
   * (`ShadowDeps.breath`). Never fails the plan run.
   */
  private async breathe(): Promise<void> {
    const breath = this.deps.breath;
    if (!breath) return;
    try {
      await memProbe.runAsync('planrun · adempauze', breath);
    } catch (error) {
      this.deps.error('Breath failed:', describeError(error));
    }
  }

  /** 0.4.4: the sun below the horizon, from the solar service. */
  private darkFn(): ((startS: number, endS: number) => boolean) | undefined {
    const solar = this.deps.solar?.() ?? null;
    if (solar === null || typeof solar.isDark !== 'function') return undefined;
    return (startS, endS) => solar.isDark!(startS, endS);
  }

  /**
   * 0.6.10: the sun is up now. False too when nobody knows: without a place
   * no quarter is dark, not even the one after midnight (`dayS`).
   */
  private sunIsUp(dayS: number, nowS: number): boolean {
    const dark = this.darkFn();
    return !!dark && dark(dayS, dayS + 900) && !dark(nowS, nowS + 900);
  }

  /**
   * 0.4.3: "Nu" on tab Overzicht, fresh instead of the
   * values of the last plan run (every 5 min): the grid meter, the AC
   * solar, the battery socket and the battery itself, each device read on
   * its own, as the minute check does. Null before the first run.
   */
  async nowReading(): Promise<NowReading | null> {
    // 0.4.8: the page (every 10 s) and the widgets (every 15 s) share one
    // reading of a few seconds old instead of each reading every device.
    const fresh = this.nowCache;
    if (fresh !== null && this.deps.now() - fresh.at < NOW_CACHE_MS) {
      return fresh.value;
    }
    const value = await memProbe.runAsync('nu (pagina, widgets)', () =>
      this.readNow()
    );
    this.nowCache = value === null ? null : { at: this.deps.now(), value };
    return value;
  }

  private async readNow(): Promise<NowReading | null> {
    const refs = this.nowRefs;
    if (refs === null || !this.deps.device) return null;
    const { grid, pvAc, batteryAc } = refs.keys;
    const ids = [
      ...new Set(
        [grid, ...pvAc, ...batteryAc, ...(refs.pvDc ?? [])]
          .filter((r): r is RoleRef => r !== null)
          .map(r => r.deviceId)
          .concat(refs.batteryId)
          .concat((refs.set ?? []).map(m => m.id))
      ),
    ];
    const devices: DeviceSnapshot[] = [];
    for (const id of ids) {
      const d = await this.deps.device(id);
      if (d) devices.push(d);
    }
    const byId = new Map(devices.map(d => [d.id, d]));
    const sum = (rs: readonly RoleRef[]): number | null => {
      const vs = rs.map(r => capValue(byId, r));
      return vs.length === 0 || vs.some(v => v === null)
        ? null
        : vs.reduce((t: number, v) => t + v!, 0);
    };
    const bat = byId.get(refs.batteryId)?.capabilities;
    // 0.6.9: no value is not 0 %.
    const soc = Number(bat?.measure_battery?.value ?? NaN);
    const batW = Number(bat?.measure_power?.value);
    const now = this.deps.now();
    // 0.4.4: no sun after dark and no hanging solar reading.
    const pvZero = pvZeroNow(
      this.deps.storage(),
      pvAc,
      devices,
      Math.floor(now / 1000),
      this.darkFn()
    );
    const pv = sum(pvAc);
    const away = batteryAwayNow(
      refs.set ? refs.set.map(m => m.id) : [refs.batteryId],
      batteryAc,
      byId,
      now,
      this.deps.timeZone()
    );
    return {
      at: now,
      socPct: Number.isFinite(soc) ? soc : null,
      batteryW: Number.isFinite(batW) ? batW : null,
      p1W: grid === null ? null : capValue(byId, grid),
      socketW: sum(batteryAc),
      pvAcW:
        pv === null
          ? null
          : pvAc.reduce(
              (s, r, i) => s + (pvZero[i] ? 0 : (capValue(byId, r) ?? 0)),
              0
            ),
      houseW: houseFrom(refs.keys, devices, pvZero),
      ...((refs.pvDc ?? []).length > 0 ? { pvDcW: sum(refs.pvDc!) } : {}),
      ...(pvZero.some(Boolean) && pv !== null && pv > 0
        ? { pvIgnoredW: pv }
        : {}),
      // 0.5.6: a set as one battery, and each member.
      ...(refs.set ? nowOfSet(refs.set, byId) : {}),
      ...(away === null ? {} : { batteryAway: away }),
    };
  }

  private schedule(): void {
    if (this.stopped) return;
    // 0.6.2: during a report step kick() may have started a run (which then
    // ends here itself) or set its timer, which must stay.
    if (this.again && !this.running) {
      this.again = false;
      this.kick();
      return;
    }
    if (this.soon) return;
    // 0.4.0: one timer at a time.
    if (this.timer !== null) this.deps.clearTimeout(this.timer);
    const now = this.deps.now();
    const next =
      now -
      (now % RUN_EVERY_MS) +
      RUN_OFFSET_MS +
      (now % RUN_EVERY_MS >= RUN_OFFSET_MS ? RUN_EVERY_MS : 0);
    this.timer = this.deps.setTimeout(() => {
      void memProbe
        .runAsync('planrun', () => this.runOnce())
        .then(() => memProbe.runAsync('rapport', () => this.reportStep()))
        .finally(() => this.schedule());
    }, next - now);
  }

  /**
   * 0.6.2: one finished day for the report (`lib/report/keeper.ts`), after
   * the plan run with its steering and messages, also when that run failed.
   * Not after the first run of a start, nor after a run that worked on past
   * days (memory). Never throws, and never waits long for Homey: the next
   * run is only planned after it. A day that cannot be finished now (prices
   * too slow, a run started meanwhile) is tried again after a later run.
   */
  private async reportStep(): Promise<void> {
    const from = this.reportFrom;
    this.reportFrom = null;
    const first = !this.reportStarted;
    this.reportStarted = true;
    // `again`: a switch was changed during the run; its run goes first.
    if (this.stopped || this.running || this.again || this.reportBusy) return;
    const storage = this.houseStorage();
    if (storage === null) return;
    // After a failed run `heavy` still tells of an older one.
    const pastDays = this.state.lastError === null && !this.heavy.free();
    if (first || from === null || pastDays) {
      await this.reportSignal(storage);
      return;
    }
    this.reportBusy = true;
    try {
      const now = this.deps.now();
      const zone = this.deps.timeZone();
      const settings = this.deps.settings();
      const { values } = readPlanSettings(settings.get(PLAN_SETTINGS_KEY));
      const fixed = Number(values.exportEur);
      const dark = this.darkFn();
      const filled = await fillReportDay(storage, from, {
        nowS: Math.floor(now / 1000),
        timeZone: zone,
        ...(dark ? { dark } : {}),
        appliances: readApplianceSettings(settings.get(APPLIANCES_KEY)),
        lamps: readLampSettings(settings.get(LAMPS_KEY)),
        salderingEnd: String(values.salderingEnd),
        // Again here: a run that failed on its prices did not get to it.
        worth: this.updateWorth(
          storage,
          from.learnKeys.returned,
          Number.isFinite(fixed) ? fixed : 0.05,
          now,
          zone
        ),
        prices: async (date, startS, endS) => {
          const prices = await this.inTime(
            this.pricesFor(storage, date, startS, endS, from.priceKey),
            REPORT_PRICES_MS
          );
          if (this.stopped || this.running) throw new ReportLater();
          return prices;
        },
      });
      this.reportError = null;
      await this.reportSignal(storage, filled);
    } catch (error) {
      if (this.stopped || error instanceof ReportLater) return;
      const message = describeError(error);
      if (this.reportError !== message) {
        this.deps.error('Report day failed:', message);
      }
      this.reportError = message;
    } finally {
      this.reportBusy = false;
    }
  }

  /**
   * 0.7.7 (M178): what the report of one day needs beyond the database
   * (`report/hours.ts`), as `reportStep` gives it to the keeper; null before
   * the first plan run. Reads only: the worth of power fed back is that of the
   * last run, nothing is worked out again here.
   */
  reportDaySource(): ReportDaySource | null {
    const from = this.reportDayFrom;
    const storage = this.houseStorage();
    if (from === null || storage === null) return null;
    const { values } = readPlanSettings(
      this.deps.settings().get(PLAN_SETTINGS_KEY)
    );
    const dark = this.darkFn();
    return {
      storage,
      from,
      salderingEnd: String(values.salderingEnd),
      worth: this.worth,
      ...(dark ? { dark } : {}),
      prices: (date, startS, endS) =>
        this.inTime(
          this.pricesFor(storage, date, startS, endS, from.priceKey),
          REPORT_PRICES_MS
        ),
    };
  }

  /** 0.6.2: what `work` gives, or an error after `ms`. */
  private inTime<T>(work: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = this.deps.setTimeout(
        () => reject(new Error(`no answer within ${ms / 1000} s`)),
        ms
      );
      void work
        .finally(() => this.deps.clearTimeout(timer))
        .then(resolve, reject);
    });
  }

  /**
   * 0.6.2: the signal "a report is ready", when one is due. Without `filled`
   * nothing goes out, only what needs no signal is marked. Never throws.
   */
  private async reportSignal(
    storage: Storage,
    filled?: 0 | 1 | null
  ): Promise<void> {
    const ready = this.deps.reportReady;
    if (ready === undefined) return;
    let message: string | null = null;
    const failed = (error: unknown): void => {
      message = describeError(error);
      if (this.signalError !== message) {
        this.deps.error('Report signal failed:', message);
      }
    };
    try {
      const settings = this.deps.settings();
      await reportSignals(
        storage,
        {
          nowMs: this.deps.now(),
          timeZone: this.deps.timeZone(),
          lang: this.msgLang(),
          settings: settings.get(REPORT_SETTINGS_KEY),
          weekStart: readWeekStart(settings.get(WEEK_START_KEY)),
          reportHour: readNotify(settings.get(NOTIFY_KEY)).reportHour,
          ...(filled === undefined ? {} : { filled }),
        },
        ready,
        failed
      );
    } catch (error) {
      failed(error);
    }
    this.signalError = message;
  }

  /** One shadow run. Never throws. */
  async runOnce(): Promise<PlanResult | null> {
    if (this.running) return null;
    this.running = true;
    this.emptyWait = null; // 0.7.2: until this run has looked at it
    this.reportFrom = null;
    const now = this.deps.now();
    let steer = this.steerSettings();
    const lang = this.msgLang(); // 0.6.7: of the notes and the lines
    try {
      this.firstRunMs ??= now;
      // 0.4.0: leaving live hands the battery back; off plans nothing.
      // 0.4.27: again until the battery confirmed, also after a restart.
      if (
        steer.mode !== 'live' &&
        (this.live.isActive() || this.live.isDue())
      ) {
        this.stopMinute();
        // Two steerings never: the other one has the battery by now.
        if (!this.live.isActive() && this.lastOtherSwitch === true) {
          this.live.forget();
        } else {
          const order = this.live.powerW();
          await this.live.handBack(now, steer.selfMode);
          // 0.7.2: does it do so? A look a few minutes later (after-stop.ts).
          if (!this.live.isDue() && steer.selfMode === 'self') {
            this.afterStop.begin(now, order);
          }
        }
        this.setSteerStatus(); // 0.6.9: the page waits for it
      }
      this.tonightNow(now); // 0.6.9: cleared once it is over
      // 0.6.7: nobody steers (any more): nothing is stored either.
      if (
        steer.mode === 'off' ||
        (steer.mode === 'shadow' && this.sun.phase() !== 'idle')
      ) {
        this.sun.over('live', now);
      }
      if (steer.mode === 'off') this.shave.over('live', now);
      // 0.5.6: Not at home: the periods of now; went on or off.
      const awayNow = this.away.begin({
        raw: this.deps.settings().get(AWAY_KEY),
        nowMs: now,
        zone: this.deps.timeZone(),
        lang: awayLang(this.deps.language?.()),
        store: this.deps.storage(),
        ...(this.deps.awayChanged ? { changed: this.deps.awayChanged } : {}),
        message: text => void this.deps.message?.('away', text),
      });
      // A finished day became away or home: learn again in the first run
      // that gets that far. Here, not below: the signal comes once, and a
      // run that stops before the learner (EMS off, no prices) would lose it.
      if (awayNow.relearn) this.learned = null;
      if (steer.mode === 'off') {
        this.forgetProtect(); // 0.5.5: no plan run to keep it
        this.forgetGrid(); // 0.7.2: nor to look at the grid meter
        // 0.4.27: the group guard goes on, with its meters and the switch of
        // the other steering as they are now.
        if (readGroupSettings(this.deps.settings().get(GROUP_KEY)).shared) {
          await this.offRefs();
        }
        this.state = {
          ...this.state,
          lastRunAt: now,
          lastOffAt: now,
          lastError: null,
          errorCode: null,
          wait: null,
          notes: [
            pick(
              this.msgLang(),
              'de app staat op Uit (tab Sturing): hij plant en stuurt niet',
              'Steering is off (Steering tab): the app does not plan and does not steer'
            ),
          ],
          noGrid: undefined,
        };
        this.setSteerStatus();
        await this.pricesWhileOff(now);
        return null;
      }
      const db = this.deps.storage();
      if (db === null) {
        throw new TextError('database niet gestart', 'database not started');
      }
      const devices = await memProbe.runAsync('planrun · apparaten', () =>
        this.deps.devices()
      );
      this.state.lamps = lampsView(devices); // 0.4.29
      const roles = readRoles(this.deps.settings().get('roles'));
      const signals = db.listSignals();
      const signalKeys = new Set(signals.map(s => s.key));
      const gridChoice = this.gridCheck(roles, devices, db, now, signals);
      const multi = this.readBatteries(devices, roles, now);
      // 0.7.2: the app has a battery, and Homey's list has none of the app: the
      // user does not share it. Known before any meter was chosen.
      const unseen = batteriesOf(devices).length === 0;
      this.state.batteryHidden =
        unseen && (this.deps.batteries?.() ?? []).length > 0;
      // Review (safety-2): the battery Live steered is no device any
      // more and another one is: Live ends here, as when the lock closes
      // (switch to Schaduw, one message), and this run goes on in Schaduw.
      if (steer.mode === 'live' && this.pinGone) {
        const why = liveBlockText('gone', this.msgLang()) ?? '';
        // Another battery is in use: nothing will be handed back later.
        if (multi.pick !== null) this.live.forget();
        // 0.6.0: `refused` instead of the first words of the text.
        await this.live.stop(
          now,
          steer.selfMode,
          liveStoppedText(why, this.msgLang()),
          false,
          true
        );
        this.deps.fellBack?.(why);
        this.stopMinute();
        steer = { ...steer, mode: 'shadow' };
      }
      const set = multi.set; // null: one separate battery, all as before
      const sources = pickSources(
        roles,
        devices,
        signalKeys,
        gridChoice,
        multi,
        lang
      );
      this.setRefs(sources, devices, roles);
      this.watchGrid(db, devices, steer.mode === 'live', now);
      if (typeof sources === 'string') {
        throw noPlanError(
          sources !== NO_SOURCES_MESSAGE && this.state.batteryHidden
            ? BATTERY_HIDDEN_MESSAGE
            : sources
        );
      }
      const storage = withHouseHistory(db, sources.sides);
      this.sideDays(storage, sources.sides, roles, now);
      this.reportFrom = reportFrom(
        sources,
        roles,
        devices,
        this.ownBatteries(storage, devices)
      );
      this.reportDayFrom = this.reportFrom;
      const names = new Map(devices.map(d => [d.id, d.name]));
      this.state.sources = {
        price:
          sources.priceId === null
            ? null
            : (names.get(sources.priceId) ?? sources.priceId),
        battery: sources.battery.name,
        batteryId: sources.battery.id,
      };

      // 0.3.3: the planner's numbers (defaults = the script's).
      const settings = readPlanSettings(
        this.deps.settings().get(PLAN_SETTINGS_KEY),
        lang
      );
      this.state.routes = null;
      // 0.6.9: without a price for now (they did not come) with a guess.
      const read = await memProbe.runAsync('planrun · prijzen', () =>
        this.loadPrices(
          sources.priceId === null ? '' : (names.get(sources.priceId) ?? ''),
          now
        ).catch((error: unknown) => ({ prices: [], route: null, error }))
      );
      const known = read.prices.length;
      const filled = this.guess.fill(
        storage,
        now,
        this.deps.timeZone(),
        read.prices,
        this.lastEnergy,
        this.planEnergy
      );
      const { prices, guesses } = filled;
      if ('error' in read && guesses.length === 0) throw read.error;
      const route =
        guesses.reduce<string | null>(
          (r, x) => guessRoute(x.guess, r, lang),
          read.route
        ) ?? '';
      const runNotes: string[] = [];
      // 0.3.1: the own forecast; 0.3.2: without it, no sun (and say so).
      const own = this.deps.solar?.()?.quarters(now, prices.length) ?? null;
      const zeros = Array<number>(prices.length).fill(0);
      const roofW = own?.ac ?? zeros;
      const dcW = own?.dc ?? zeros;
      if (own === null) {
        runNotes.push(
          this.deps.solar?.()?.noSunNote?.(now) ??
            noSunNote(null, now, this.deps.timeZone(), lang)
        );
      }
      this.state.routes = {
        price: route,
        solar: own === null ? [] : [own.route],
      };

      const zone = this.deps.timeZone();
      const dark = this.darkFn();
      // 0.5.6: this run did hourly work on weeks of rows.
      let hot = false;
      // 0.5.6: a finished day became away or home: learned again
      // now (`this.learned` was emptied right after `away.begin`).
      if (this.learned === null || now - this.learned.at >= LEARN_EVERY_MS) {
        this.learned = {
          at: now,
          result: memProbe.run('planrun · verbruiksprofiel', () =>
            learnProfile(storage, sources.learnKeys, Math.floor(now / 1000), {
              ...LEARN_B_CONFIG,
              timeZone: zone,
              // 0.6.9: what the roof of this house can give.
              roofMaxW: this.roofMaxW(sources.learnKeys),
              // 0.4.4: no solar after dark (a hanging reading).
              ...(dark ? { dark } : {}),
              // 0.5.6: quarters with nobody home do not train it.
              ...(awayNow.isAway ? { away: awayNow.isAway } : {}),
            })
          ),
        };
        // 0.4.27: the same profile, per hour, for tab Apparaten.
        this.learned.profile = profileView(this.learned.result);
        // 0.5.6: the rows of four weeks are done with; give them
        // back before the plan and the other hourly work begin.
        hot = true;
        await this.breathe();
      }
      const learn = this.learned.result;
      if (learn.used.length === 0) {
        // 0.6.9: without a grid meter no day will ever do.
        if (
          sources.learnKeys.gridPower === null &&
          sources.learnKeys.consumed === null
        ) {
          throw noPlanError(NO_GRID_MESSAGE);
        }
        // P20: for the page only, when the first plan comes.
        this.profileWait = this.waitFor(
          storage,
          sources.learnKeys,
          now,
          zone,
          this.learned.at
        );
        throw noPlanError(PROFILE_WAIT_MESSAGE);
      }
      // 0.5.6: the calm profile; the learner's own when switched off.
      const tuned = this.tunedProfile(
        learn,
        storage,
        now,
        zone,
        awayNow.isAway
      );

      this.nowRefs = {
        keys: sources.houseKeys,
        batteryId: sources.battery.id,
        pvDc: roles?.current.pv_dc ?? [],
        ...(set
          ? {
              set: set.members.map(m => ({
                id: m.id,
                name: m.name,
                capKwh: m.capKwh,
              })),
            }
          : {}),
      };
      this.nowCache = null;
      const bat = sources.battery.capabilities;
      // 0.5.6: of a set the charge, the age and the limits together.
      const setR = setReadings(set, now);
      const socV = setR?.socV ?? Number(bat.measure_battery?.value);
      // 0.4.2: when Homey gives no time of change, the value itself
      // is the time of the last good poll (local, set by the app's driver).
      const pollAt = setR?.pollAt ?? lastDataMs(bat, zone);
      const devMin = setR?.devMin ?? Number(bat.battery_min_soc?.value);
      const cellT = cellTemperature(sources, devices, now);
      // 0.4.27: what was learned about the cold, and how warm it will
      // be around the battery per quarter; null = only the temperature now.
      const coldMan = coldManual(settings.values);
      const coldL = memProbe.run('planrun · kou leren', () =>
        this.learnTheCold(storage, sources, roles, now, zone, coldMan.chargeW)
      );
      const sensorC = sensorTemperature(sources.tempRef, devices, now);
      const around = surroundings(
        {
          sensorC,
          ambientC: sensorTemperature(
            roles?.current.temp_ambient?.[0] ?? null,
            devices,
            now
          ),
          outdoorC: sensorTemperature(
            roles?.current.temp_outdoor?.[0] ?? null,
            devices,
            now
          ),
          outdoor: this.deps.solar?.()?.outdoor?.(now, prices.length) ?? null,
        },
        coldL,
        prices.length
      );
      // 0.4.21: feed-in after net metering per quarter (Homey
      // Energie's formula on the market price), else the fixed price.
      const fixedExport = Number(settings.values.exportEur);
      const spots =
        this.planEnergy === null
          ? []
          : spotsFrom(
              this.planEnergy.days,
              now - (now % 900_000),
              prices.length
            );
      // 0.6.9: and the guessed ones behind them.
      if (guesses.length > 0) {
        for (let k = 0; k < prices.length; k++) {
          spots[k] ??= filled.spots[k] ?? null;
        }
      }
      // 0.4.27: first the supplier chosen in the app (day and night,
      // the yearly limit, the legal floor).
      const worth = this.updateWorth(
        storage,
        sources.learnKeys.returned,
        Number.isFinite(fixedExport) ? fixedExport : 0.05,
        now,
        zone
      );
      const exportPrices =
        worth.key === null
          ? undefined
          : spots.map((sp, k) =>
              worth.at(sp, now - (now % 900_000) + k * 900_000)
            );
      // 0.4.24: what a run in progress (washing machine, dishwasher)
      // will still use, from the run watch and the learned run. 0.4.27:
      // and the runs set ready for later.
      const running = this.deps.running;
      const planned = running === undefined ? [] : this.plannedRuns(now);
      // 0.4.29: what sits behind what, counted as the group guard does.
      const parents = this.parentsNow(now);
      const runs =
        running === undefined
          ? null
          : runLoad(
              [
                ...(this.state.appliances ?? [])
                  .filter(v => v.role === 'shift')
                  .map(v => ({ id: v.id, r: running(v.id) }))
                  .filter(
                    (x): x is { id: string; r: { sinceMs: number } } =>
                      x.r !== null
                  )
                  .map(x => ({ id: x.id, sinceMs: x.r.sinceMs })),
                ...planned
                  .filter(p => running(p.id) === null)
                  .map(p => ({ id: p.id, sinceMs: p.startMs, planned: true })),
              ],
              this.state.appliances ?? [],
              now - (now % 900_000),
              prices.length,
              parents
            );
      // 0.4.25: a run on the group of the battery in the fuse
      // box leaves less room to charge in its quarters; 0.4.27 (part
      // 3): by the most the run may draw there, not by its mean.
      const groupCaps = (counts: (quarter: number) => boolean) =>
        groupPlan(
          readGroupSettings(this.deps.settings().get(GROUP_KEY)),
          Object.entries(runs?.heatById ?? {}).map(([id, w]) => ({
            id,
            name:
              (this.state.appliances ?? []).find(v => v.id === id)?.name ?? id,
            w: w.map((x, i) => (counts(i) ? x : 0)),
          })),
          prices.length,
          Number(settings.values.chargeW),
          parents
        );
      const grp = groupCaps(() => true);
      // 0.4.29: a public holiday in the plan counts as a weekend day.
      const planEnd = now - (now % 900_000) + prices.length * 900_000;
      const weekendDates = holidayDates(now, planEnd, zone);
      // 0.5.6: nobody home: the load of an empty house there.
      const awayW = this.away.plan({
        nowMs: now,
        startMs: now - (now % 900_000),
        n: prices.length,
        zone,
        lang: awayLang(this.deps.language?.()),
        days: learn.days,
        profile: withFallbackProfile(learn.profile, learn.n),
        baseW: this.usage?.view?.baseW ?? null,
        views: this.state.appliances ?? [],
        houseMaxW: LEARN_B_CONFIG.houseMaxW,
      });
      const input: PlannerInput = {
        nowMs: now,
        prices,
        ...(exportPrices ? { exportPrices } : {}),
        ...(runs && runs.w.length > 0
          ? {
              // 0.5.6: less the run layer that is in the profile; not
              // where the away load replaces the profile (no layer in it).
              extraLoadW: tuned.runLayer
                ? lessLayer(
                    runs.w,
                    withFallbackProfile(tuned.runLayer, learn.n),
                    now - (now % 900_000),
                    zone,
                    weekendDates,
                    awayW
                  )
                : runs.w,
            }
          : {}),
        ...(grp ? { chargeCapW: grp.caps } : {}),
        ...(weekendDates ? { weekendDates } : {}),
        ...(awayW ? { profileOverrideW: awayW } : {}),
        roofW,
        dcW,
        profile: withFallbackProfile(tuned.profile, learn.n),
        // 0.6.9: not known for a moment, near the end of a charge: go on
        // with the charge that was read last (an empty tile reads as 0).
        socPct:
          (Number.isFinite(socV) &&
          (setR !== null || bat.measure_battery?.value != null)
            ? null
            : this.live.nearlyFull()) ?? (Number.isFinite(socV) ? socV : null),
        socAgeMs: Number.isFinite(pollAt) ? now - pollAt : null,
        houseNowW: houseNow(
          sources,
          devices,
          pvZeroNow(
            storage,
            sources.houseKeys.pvAc,
            devices,
            Math.floor(now / 1000),
            dark
          )
        ),
        devMinSocPct: Number.isFinite(devMin) ? devMin : null,
        // 0.5.5: Sunpura's table at the temperature of now, when it
        // cannot be said per quarter (else per quarter, below).
        ...coldNowInput(around === null ? cellT : null, coldMan, prices.length),
      };
      // 0.5.6: the outside temperature, only with a proven relation.
      this.temperature(input, learn, zone, awayNow.isAway);
      // 0.3.3: the numbers from the settings (defaults = the script's). The
      // own forecast is measured already: by default no factor 0.9.
      // 0.3.7: lower and upper limit from the battery device in Homey.
      const devMax = setR?.devMax ?? Number(bat.battery_max_soc?.value);
      const values = setValues(
        withDeviceLimits(
          // Review (safety-1): one of several in use: its own numbers.
          ownValues(settings.values, multi),
          Number.isFinite(devMin) ? devMin : null,
          Number.isFinite(devMax) ? devMax : null
        ),
        set?.totals ?? null // 0.5.6: a set counts as one battery
      );
      const planConfig = setPlannerConfig(
        plannerConfig(values),
        set?.totals ?? null
      );
      // 0.4.1: the weekly schedule fixes quarters; the plan works around them.
      const sched = readSchedule(this.deps.settings().get(SCHEDULE_KEY), lang);
      runNotes.push(
        ...sched.notes.map(n =>
          pick(lang, `weekschema: ${n}`, `weekly schedule: ${n}`)
        )
      );
      // 0.6.9: "Laad vannacht" goes before every block of the week.
      const bySocket = sources.houseKeys.batteryAc[0] ?? null;
      const socketNow =
        bySocket === null
          ? null
          : plugValue(new Map(devices.map(d => [d.id, d])), bySocket);
      const powerNow = bat.measure_power?.value;
      const cellsNow =
        set === null && typeof powerNow === 'number' ? powerNow : null;
      const tonight = this.tonightLook(
        now,
        input.socPct,
        values.maxSocPct as number,
        socketNow === null && cellsNow === null
          ? null
          : Math.max(socketNow ?? -Infinity, cellsNow ?? -Infinity)
      );
      // 0.6.9: a little for a battery that is empty for long.
      const live = steer.mode === 'live';
      const watched = this.watchKept(storage);
      const low = this.emptyNow(now, live, watched, tonight, {
        soc: input.socPct,
        floorPct: values.minSocPct as number,
        capKwh: planConfig.battery.capKwh,
        socketW: socketNow,
        cellsW: cellsNow,
        etaC: planConfig.battery.etaC,
      });
      const lowWeek =
        low === null ? sched.schedule : withTonight(sched.schedule, low, true);
      const week = tonight === null ? lowWeek : withTonight(lowWeek, tonight);
      const free = week.blocks.length === 0 && week.base === 'ems';
      let constraints = free
        ? undefined
        : constraintsFor(week, now - (now % 900_000), prices.length, zone);
      const held = constraints; // as the week has them, for the page
      // 0.4.27: the plan starts from what the battery does now: live
      // from the app's last command, in shadow from the battery on paper.
      // 0.6.9: not from the small charge the battery did not take: going on
      // with that is no longer free.
      const startAction =
        this.emptyEnd === 'nothing'
          ? undefined
          : (steer.mode === 'live' ? this.live : this.paper).currentAction(
              input.socPct,
              values.maxSocPct as number
            );
      const shave = this.shaveSettings();
      const inputFor = (cons: typeof constraints): PlannerInput => {
        // 0.5.0: selling to the grid where the user chose it.
        const trade = tradeFor(cons, {
          tradeW: values.tradeW,
          dischargeW: values.dischargeW,
          deviceMaxW: this.deviceMaxW(set),
          minEur: values.tradeMinEur,
          capKwh: values.capKwh,
          minSocPct: values.minSocPct,
          reservePct: values.reservePct,
        });
        return {
          ...input,
          // The user's own limit for the grid: less room to charge beside
          // what the house is expected to take, so the plan chooses more
          // quarters.
          ...(shave.on
            ? { shaveRoomW: (w: number) => shaveRoom(shave.limitW, w) }
            : {}),
          ...(cons ? { constraints: cons } : {}),
          ...(trade ? { trade } : {}),
          ...(startAction !== undefined ? { startAction } : {}),
        };
      };
      // 0.4.27: the cold per quarter, next to the group's caps.
      const make = (inp: PlannerInput) =>
        memProbe.run('planrun · plan', () =>
          around === null || sensorC === null
            ? { plan: planB(inp, planConfig), cold: null, sensor: null }
            : planWithCold(inp, planConfig, {
                sensorC,
                ...around,
                learned: coldL,
                manual: coldMan,
              })
        );
      // 0.6.9: a guessed price never makes the plan sell.
      if (guesses.length > 0 && constraints && mayTrade(constraints)) {
        const sure = { ...inputFor(constraints), prices: read.prices };
        constraints = onlySureSales(
          constraints,
          known > 0 ? make(sure).plan : null
        );
      }
      const planInput = inputFor(constraints);
      const { plan, cold, sensor } = make(planInput);
      for (const x of guesses) markGuessed(plan, x.fromMs, x.guess);
      // 0.5.5: now and the coldest of the next 24 hours, for the
      // card on tab Instellingen.
      this.coldLast = coldSeen(plan, sensor, cellT, input.socPct, now, zone);
      try {
        this.room = chargeRoom(planInput, planConfig, cold?.lim ?? null);
      } catch {
        this.room = null; // for an estimate on the page only
      }
      // 0.6.9: a plan that says nothing (hardly any prices left) charges
      // nothing either.
      const short = plan.safe && /horizon|prijs/.test(plan.reason ?? '');
      if (tonight !== null && short) {
        await this.tonightMissed(now, true);
      } else this.tonightWaits = null;
      const coldLine = coldText(plan, cold, coldMan.chargeW, zone, lang);
      // 0.4.27: tab Plan names only the quarters that really charge slower.
      const slower = groupCaps(i => plan.rows[i]?.w !== undefined);
      const runsNow = runsLine(runs?.runs ?? [], zone, lang);
      const runsLater = plannedLine(runs?.runs ?? [], zone, lang);
      // 0.6.9: what is shown and told; the execution and the database keep
      // `plan` as it is.
      const shown = showPlan(plan, planConfig.battery, firstPart(now), zone);
      const ownSet = changedText(
        ownChanged(settings, this.deps.settings().get(RESERVE_KEY))
      );
      const recordOf = (
        p: PlanResult,
        net: typeof planConfig | null
      ): ShadowRunRecord => ({
        ...runRecord(
          p,
          learn,
          cellT,
          values.minSocPct as number,
          values.maxSocPct as number,
          lang,
          net
        ),
        ...(ownSet === '' ? {} : { set: ownSet }),
        ...(held ? { sch: scheduleLine(held, lang) } : {}),
        ...(runsNow !== undefined ? { runs: runsNow } : {}),
        ...(runsLater !== undefined ? { plr: runsLater } : {}),
        ...(slower ? { grp: groupPlanText(slower, lang) } : {}),
        ...(coldLine !== undefined ? { cold: coldLine } : {}),
      });
      const record = recordOf(shown, planConfig);
      storage.writeContext([
        {
          ts: Math.floor(now / 1000),
          source: SHADOW_SOURCE,
          key: RUN_KEY,
          value: JSON.stringify(recordOf(plan, null)),
        },
      ]);
      // 0.6.7: where the plan holds by its own choice, for `sunMinute`.
      this.sunPlan = this.sunOn()
        ? {
            at: now,
            quarters: plan.safe
              ? []
              : sunQuarters(plan.rows, constraints, awayW),
          }
        : null;
      this.emptyPlan = emptyQuarters(plan.rows, i => {
        const c = constraints?.[i];
        return c?.kind === 'charge' && c.empty === true;
      });
      this.shavePlan = shave.on
        ? {
            at: now,
            holds: plan.safe ? [] : sunQuarters(plan.rows, constraints, awayW),
            fixed: (constraints ?? []).flatMap((c, i) =>
              // 0.6.9: not a power the app chose itself ("Laad vannacht").
              c?.kind === 'charge' && c.own !== true
                ? [now - (now % 900_000) + i * 900_000]
                : []
            ),
            usualW: middleOf([
              ...input.profile.werkdag,
              ...input.profile.weekend,
            ]),
          }
        : null;
      // 0.3.9 (phase C, step 1): what the app would write, on paper.
      const paperNote = await memProbe.runAsync(
        'planrun · uitvoering op papier',
        () =>
          this.runPaper(storage, sources, devices, roles, {
            steer,
            now,
            plan,
            values,
            zone,
            pollAt,
            socV,
            multi,
            // Review: a grid reading that hangs may come now;
            // Only while a backup meter is really in use.
            skipSameP1: tradeInSchedule(sched.schedule) || gridChoice.slot > 0,
            // 0.7.2: and none that comes at all is no proof either.
            oldP1: this.noGrid !== null || this.gridFo.aged(),
          })
      );
      if (paperNote !== null) runNotes.push(paperNote);
      if (steer.mode === 'live') this.tonightBegan(now, input.socPct);
      memProbe.run('planrun · verwachting bewaren', () =>
        this.storeForecast(storage, input, plan, zone)
      );
      const logNote = await memProbe.runAsync('planrun · prijzen bewaren', () =>
        this.logPrices(
          storage,
          now,
          zone,
          sources.priceId === null ? '' : (names.get(sources.priceId) ?? '')
        )
      );
      if (logNote !== null) runNotes.push(logNote);
      // 0.6.9: kept prices after a change of the formula in Homey Energie.
      this.reworkPrices(storage, now, zone);
      // 0.4.7: big consumers and why the plan does what it does.
      const hourly = { app: this.appLearned, usage: this.usage };
      const extra = memProbe.run('planrun · grootverbruikers, redenen', () =>
        this.appliancesAndReasons(
          storage,
          devices,
          roles,
          sources.battery.id,
          planInput,
          shown,
          values,
          now,
          zone,
          runs?.heatById ?? {},
          sources.learnKeys,
          known
        )
      );
      // 0.5.6: four weeks per plug and the use per device were
      // worked out again in this run (once an hour): room before the next.
      if (this.appLearned !== hourly.app || this.usage !== hourly.usage) {
        hot = true;
        await this.breathe();
      }
      // P20: devices that stopped reporting, and new plugs. Read-only.
      const watch = memProbe.run('planrun · apparaten bewaken', () =>
        this.watchDevices(
          storage,
          devices,
          roles,
          sources.battery.id,
          now,
          zone,
          extra.unrecorded,
          gridChoice
        )
      );
      memProbe.run('planrun · onbekende pieken', () =>
        this.findPeaks(storage, now, zone, dark)
      );
      // 0.4.15: today in kWh.
      const today = memProbe.run('planrun · energie', () =>
        this.energyViews(storage, sources, roles, now, zone, dark)
      );
      // 0.5.6: and once more before the past days are valued.
      if (hot) await this.breathe();
      const hiddenOwnW = sources.noMeter * Number(settings.values.ownW);
      const evalNote = await memProbe.runAsync('planrun · evaluatie', () =>
        this.evaluateDays(
          storage,
          {
            learn: sources.learnKeys,
            dc: (roles?.current.pv_dc ?? []).map(keyOf),
            batteryId: sources.battery.id,
            temp: sources.tempRef === null ? null : keyOf(sources.tempRef),
            hiddenOwnW,
          },
          sources.priceId === null ? null : `${sources.priceId}/meter_price_h0`,
          settings.values,
          now,
          zone
        )
      );
      if (evalNote !== null) runNotes.push(evalNote);
      // 0.4.27: one past day under every strategy, per run.
      // 0.4.29: not in the first run after the start, and the solar
      // advice below then waits for the next run (memory).
      this.heavy.begin();
      const strategies = await memProbe.runAsync('planrun · strategieën', () =>
        this.compareStrategies(
          storage,
          {
            learn: sources.learnKeys,
            dc: (roles?.current.pv_dc ?? []).map(keyOf),
            batteryId: sources.battery.id,
            temp: sources.tempRef === null ? null : keyOf(sources.tempRef),
            hiddenOwnW,
          },
          sources.priceId === null ? null : `${sources.priceId}/meter_price_h0`,
          settings.values, // as the comparison per day
          now,
          zone
        )
      );
      const weather = this.weatherFor(storage, {
        now,
        zone,
        plan,
        input: planInput,
        config: planConfig,
        cold,
        sensor,
        manual: coldMan,
        reservePct: Number(values.reservePct) || 0,
        exportKnown:
          worth.key !== null || settings.changed.includes('exportEur'),
        roles,
      });
      // 0.4.6: the plan summary and the reports, when due.
      const msgNote = await memProbe.runAsync('planrun · meldingen', () =>
        this.sendMessages(
          storage,
          record,
          steer.mode,
          now,
          zone,
          roles,
          extra.why,
          String(settings.values.salderingEnd),
          Number.isFinite(fixedExport) ? fixedExport : 0.05,
          weather,
          extra.whyPlain,
          plan.rows.some(
            r =>
              r.g === 1 &&
              localTime(r.t, zone).date === localTime(now, zone).date
          )
        )
      );
      if (msgNote !== null) runNotes.push(msgNote);
      this.sendWeather(weather);
      // 0.7.2: not of a meter that was chosen since.
      this.state.deadMeter =
        this.away.deadYesterday(now, zone) &&
        roleSince(roles, 'grid') < localDayStart(Math.floor(now / 1000), zone);
      // 0.5.6: a day that looked empty; someone home while away.
      if (this.deps.message) {
        await this.away.messages({
          nowMs: now,
          zone,
          lang: awayLang(this.deps.language?.()),
          houseNowW: input.houseNowW,
          runBusy: runs?.runs.some(x => x.startMs === undefined) ?? false,
          hintHour: readNotify(this.deps.settings().get(NOTIFY_KEY)).reportHour,
          getSent: () => storage.getMeta(SENT_META),
          setSent: value => storage.setMeta(SENT_META, value),
          // Of a meter that measures nothing while Live steers there is a
          // message already (`watchGrid`), and in Schaduw as well
          // (`tellSilentGrid`): not one every morning on top of it.
          send: (text, kind) =>
            kind === 'problem' &&
            (this.noGrid !== null ||
              (storage.getMeta(SILENT_TOLD_META) ?? '') !== '')
              ? undefined
              : this.deps.message?.(kind ?? 'away', text),
        });
      }
      // P20: display only, the plan above used the shown charge. Only real
      // numbers: a null reading (Number(null) = 0) would look like a meter
      // reset; null keeps the previous track.
      const nv = (x: unknown): number | null =>
        typeof x === 'number' && Number.isFinite(x) ? x : null;
      const shownPct = nv(bat.measure_battery?.value);
      const floorPct = record.min ?? (Number.isFinite(devMin) ? devMin : null);
      const views = guesses.map(x => guessView(x.guess, x.fromMs));
      const track = set
        ? { track: null, socEst: null, emptyFrom: null }
        : socTrack(this.socTrackState, {
            at: now,
            socPct: shownPct,
            dischargedKwh: nv(bat['meter_power.discharged']?.value),
            chargedKwh: nv(bat['meter_power.charged']?.value),
            capKwh: nv(values.capKwh),
            floorPct,
            etaC: Number(values.etaCPct) / 100,
          });
      this.socTrackState = track.track;
      this.state = {
        ...this.state,
        lastRunAt: now,
        ...(short ? {} : { lastOkAt: now }),
        pricesShort: short,
        lastError: null,
        errorCode: null,
        wait: null,
        notes: [...sources.notes, ...settings.notes, ...runNotes],
        socEst: track.emptyFrom,
        highSinceEmpty: set
          ? null
          : this.socHigh.step(storage, {
              id: sources.battery.id,
              at: now,
              socPct: shownPct,
              floorPct,
            }),
        last: record,
        plan: shown,
        guess: views.at(-1) ?? null,
        reasons: extra.reasons,
        because: extra.because,
        noCharge: extra.noCharge,
        planNotes: extra.planNotes,
        appliances: extra.appliances,
        appliancesUnrecorded: extra.unrecorded,
        appliancesWaiting: extra.waiting.length > 0 ? extra.waiting : undefined,
        ...(extra.hidden.length > 0 ? { appliancesHidden: extra.hidden } : {}),
        // Always overwritten: a device that recovered leaves the list.
        staleDevices: watch.stale.length > 0 ? watch.stale : undefined,
        plugHints: watch.hints.length > 0 ? watch.hints : undefined,
        usage: this.usage?.view ?? null,
        profile: this.learned?.profile ?? null,
        holidays: holidayNotes(now, planEnd, zone),
        away: this.away.view,
        today,
        strategies,
      };
      // With the plan itself: what is said of it is of that plan.
      this.planAt = now;
      this.planGuesses = views;
      this.tellReasons = extra.tellReasons;
      // Before the wait below: the page keeps the status per run.
      this.setSteerStatus();
      if (steer.mode === 'live') this.tellNeeds(storage); // 0.7.2
      if (steer.mode === 'shadow') this.tellSilentGrid(now, zone);
      // 0.4.27: after the plan and the steering, a piece of one past
      // day per run.
      const night = await memProbe.runAsync('planrun · zonadvies', () =>
        this.solarAdviceStep(
          storage,
          sources,
          roles,
          values,
          withFallbackProfile(tuned.profile, learn.n),
          now,
          zone
        )
      );
      // 0.5.6: when the solar advice has nothing left this night, a piece
      // of yesterday with other plan settings (`tune.ts`), with the profile
      // the plan counts with, as the solar advice above.
      await memProbe.runAsync('planrun · terugrekenen', () =>
        this.tuneStep(
          storage,
          sources,
          roles,
          values,
          withFallbackProfile(tuned.profile, learn.n),
          now,
          zone,
          night
        )
      );
      return plan;
    } catch (error) {
      const message = describeError(error);
      // 0.6.7: the page gets it in the language of Homey; the log and the
      // code below keep the Dutch text.
      const shown = errorIn(error, this.msgLang(), describeError);
      if (this.state.lastError !== shown) {
        this.deps.error('EMS shadow run failed:', message);
      }
      // P20: the error as a code, and the wait for the first plan.
      const errorCode = statusCodeOf(message);
      this.state = {
        ...this.state,
        lastRunAt: now,
        lastError: shown,
        errorCode,
        deadMeter: false,
        pricesShort: false,
        wait: errorCode === 'profile_wait' ? this.profileWait : null,
      };
      this.profileWait = null;
      if (steer.mode === 'shadow' && errorCode === 'profile_wait') {
        this.tellSilentGrid(now, this.deps.timeZone()); // 0.7.2
      }
      this.forgetProtect(); // 0.5.5: not kept from an older run
      // 0.3.9: without a plan the steering would go to the safe state.
      this.paperWithoutPlan(now);
      // 0.4.0: live, it does so for real.
      if (this.live.isActive()) {
        await this.live.runWithoutPlan(now, steer.selfMode, this.lastExec);
      } else if (
        steer.mode === 'live' &&
        now - (this.firstRunMs ?? now) >= GROUP_RESUME_WAIT_MS
      ) {
        // 0.4.27: restarted while Live, and still no plan to go on with: not
        // hours on the setpoint from before. Live stays on.
        await this.live.handBack(now, steer.selfMode, true);
      }
      // 0.6.9: "Laad vannacht" cannot begin; after the steering above.
      if (steer.mode === 'live') {
        await this.tonightMissed(now, errorCode === 'no_prices');
      }
      this.keepPrices(now);
      return null;
    } finally {
      this.setSteerStatus();
      this.running = false;
      this.deps.ran?.(); // 0.7.7: the flow cards; it never throws
    }
  }

  /**
   * 0.4.27: the meters of the minute checks and the switch of the other
   * steering, on every run (also when the plan fails later on, and in Off).
   */
  private setRefs(
    sources: ShadowSources | string,
    devices: readonly DeviceSnapshot[],
    roles: Roles | null
  ): void {
    const byId = new Map(devices.map(d => [d.id, d]));
    this.deviceNames = new Map(devices.map(d => [d.id, d.name]));
    const sw = roles?.current.ems_switch?.[0] ?? null;
    const on =
      sw === null
        ? null
        : byId.get(sw.deviceId)?.capabilities[sw.capability]?.value;
    this.lastOtherSwitch =
      sw === null ? null : typeof on === 'boolean' ? on : undefined;
    if (typeof sources === 'string') return;
    this.sides = sources.sides;
    const socket = sources.houseKeys.batteryAc[0] ?? null;
    this.minuteRefs = {
      p1: sources.houseKeys.grid,
      socket,
      soc: { deviceId: sources.battery.id, capability: 'measure_battery' },
      roof: sources.houseKeys.pvAc,
    };
    this.socketName =
      socket === null ? null : (byId.get(socket.deviceId)?.name ?? null);
  }

  /** 0.4.27: the same in Off, where nothing is planned. Never throws. */
  private async offRefs(): Promise<void> {
    try {
      const devices = await this.deps.devices();
      const roles = readRoles(this.deps.settings().get('roles'));
      const grid = this.gridCheck(
        roles,
        devices,
        this.deps.storage(),
        this.deps.now()
      );
      this.setRefs(
        pickSources(
          roles,
          devices,
          new Set(),
          grid,
          this.readBatteries(devices, roles, this.deps.now())
        ),
        devices,
        roles
      );
    } catch (error) {
      this.deps.error('Group guard: no meters:', describeError(error));
    }
  }

  /**
   * 0.5.0: the grid meter to use, checked at every run
   * (`grid-failover.ts`); a switch goes to the timeline (kind 'meter').
   */
  private gridCheck(
    roles: Roles | null,
    devices: readonly DeviceSnapshot[],
    storage: Storage | null,
    nowMs: number,
    signals: ReadonlyArray<{ key: string; firstSeen: number }> = []
  ): GridChoice {
    const r = this.gridFo.step({
      roles,
      devices,
      nowMs,
      store: storage,
      signals,
      timeZone: this.deps.timeZone(),
      lang: this.msgLang(),
    });
    if (r.error) this.deps.error('Grid meter check:', r.error);
    for (const e of r.events) {
      this.deps.log(`Grid meter ${e.from + 1} -> ${e.to + 1} (${e.kind})`);
    }
    const grid = roles?.current.grid ?? [];
    for (const [i, text] of r.texts.entries()) {
      // 0.7.1: a meter that Homey no longer has: `watchGone` says that, and
      // which one counts now, in one message with whatever else is gone.
      const from = r.events[i]?.kind === 'switch' ? r.events[i]!.from : -1;
      const id = grid[from]?.deviceId;
      if (id !== undefined && !devices.some(d => d.id === id)) continue;
      void (
        this.deps.message
          ? this.deps.message('meter', text)
          : (this.deps.notify?.(text) ?? Promise.resolve())
      ).catch(error =>
        this.deps.error('Grid meter message failed:', describeError(error))
      );
    }
    return r.choice;
  }

  /**
   * 0.7.2: not one grid meter gives a number while Live steers
   * (`no-grid.ts`): one message, one when it is over, and for the page as long
   * as it lasts. On what this run read already; never throws, and never
   * changes what the battery is asked.
   */
  private watchGrid(
    storage: Storage,
    devices: readonly DeviceSnapshot[],
    live: boolean,
    now: number
  ): void {
    let gridless: NoGrid | null = null;
    try {
      // Homey gave no devices at all: that says nothing about a meter.
      if (devices.length > 0) {
        const id = this.minuteRefs.soc?.deviceId ?? null;
        const battery = devices.find(d => d.id === id);
        const own: RoleRef = {
          deviceId: id ?? '',
          capability: 'measure_power.grid',
        };
        const sample = sampleOf(own, devices);
        // Exactly 0 W is what a battery without a meter shows as well, and one
        // that reads the same meter stands still with it.
        const ownW =
          baseProblem(sample, now) === null &&
          now - (sample.updatedMs ?? 0) <= OWN_GRID_FRESH_MS
            ? sample.value || null
            : null;
        // What it takes from the house: the sun on its own panels charges it
        // too, and does not show on the grid meter (`house-side.ts`).
        const caps = battery?.capabilities;
        const charging = Number(
          (caps?.[HOUSE_SIDE] ?? caps?.measure_power)?.value
        );
        const here = new Set(devices.map(d => d.id));
        const names = this.goneNames(storage);
        // Of one that is gone: as it was recorded, but never this app's own
        // battery, whose name may hold its serial (`GridFailover.names`).
        const meters = this.gridFo.now().map(m => ({
          ...m,
          name: m.name ?? (m.battery || here.has(m.id) ? null : names(m.id)),
        }));
        // Homey is asked about them in `goneNow`: known from the next run on.
        const sight = this.deps.sight?.() ?? null;
        this.gridHidden = new Set(
          meters
            .map(m => m.id)
            .filter(x => !here.has(x) && sight?.known(x) === 'hidden')
        );
        const raw = storage.getMeta(NO_GRID_META);
        const step = noGridStep(readNoGrid(raw), {
          meters,
          here,
          hidden: this.gridHidden,
          chargeW: Math.min(this.live.powerW() ?? 0, charging || 0),
          ownW,
          live,
          nowMs: now,
          startMs: this.firstRunMs ?? now,
        });
        const kept = keptNoGrid(step.kept);
        if (kept !== (raw ?? '')) storage.setMeta(NO_GRID_META, kept);
        gridless = step.now;
        this.noGridTold = new Set(
          step.kept.toldMs === null ? [] : meters.map(m => m.id)
        );
        if (step.tell !== null) {
          const zone = this.deps.timeZone();
          const lang = this.msgLang();
          const text =
            gridless !== null
              ? noGridText(gridless, this.shaveSettings().on, now, zone, lang)
              : gridBackText(
                  meters.find(m => m.problem === null) ?? { name: null },
                  step.goodMs ?? now,
                  now,
                  zone,
                  lang,
                  live
                );
          void (
            this.deps.message
              ? this.deps.message('problem', text)
              : (this.deps.notify?.(text) ?? Promise.resolve())
          ).catch(error =>
            this.deps.error('Grid message failed:', describeError(error))
          );
        }
      }
    } catch (error) {
      this.deps.error('Grid reading watch failed:', describeError(error));
    }
    this.noGrid = gridless;
    this.state = { ...this.state, noGrid: gridless ?? undefined };
  }

  /**
   * 0.7.2: Off: the app does not look at the grid meter. Without this it said,
   * on the first day of Live again, that the reading was back since then.
   */
  private forgetGrid(): void {
    this.noGrid = null;
    this.noGridTold = new Set();
    try {
      const storage = this.deps.storage();
      if (storage?.getMeta(NO_GRID_META)) storage.setMeta(NO_GRID_META, '');
    } catch (error) {
      this.deps.error('Grid reading not forgotten:', describeError(error));
    }
  }

  /** The name a device had when it was recorded last, or null. */
  private goneNames(storage: Storage): (id: string) => string | null {
    let names: Map<string, string> | null = null;
    return id => {
      names ??= new Map(
        storage.listSignals().map(s => [s.deviceId, s.deviceName])
      );
      const name = names.get(id);
      return name === undefined || name === id ? null : name;
    };
  }

  /** 0.5.0: the grid meters for tab Bronnen (`grid-failover.ts`). */
  gridView(): GridView {
    return this.gridFo.view(
      readRoles(this.deps.settings().get('roles')),
      this.deps.storage(),
      this.deps.now()
    );
  }

  /**
   * 0.3.9 (phase C, step 1): the execution on paper (`exec-paper.ts`).
   * The meters as the script reads them: the grid meter, the battery's own
   * AC meter (socket; else the battery's power) and the DC solar. Stored in
   * context `ems:exec`; never writes to a device. A note only on failure.
   */
  private async runPaper(
    storage: Storage,
    sources: ShadowSources,
    devices: readonly DeviceSnapshot[],
    roles: Roles | null,
    p: {
      steer: { mode: EmsMode; selfMode: SelfMode; noOtherEms: boolean };
      now: number;
      plan: PlanResult;
      values: Record<string, number | string>;
      zone: string;
      pollAt: number;
      socV: number;
      /** 0.5.6: the batteries of this run. */
      multi?: MultiRead;
      skipSameP1?: boolean;
      oldP1?: boolean;
    }
  ): Promise<string | null> {
    try {
      this.sawCharge(p.now);
      const askedW = this.live.powerW() ?? 0; // 0.7.2: before this run
      const byId = new Map(devices.map(d => [d.id, d]));
      // 0.5.6: null = one separate battery, all as before.
      const set = p.multi?.set ?? null;
      const config = setPlannerConfig(
        plannerConfig(p.values),
        set?.totals ?? null
      );
      const execOne: ExecConfig = {
        capKwh: config.battery.capKwh,
        minSoc: config.battery.minSoc,
        maxSoc: config.battery.maxSoc,
        etaC: config.battery.etaC,
        etaDC: config.battery.etaDC,
        ownW: config.battery.ownW,
        spMaxW: p.values.chargeW as number,
        // 0.4.27: at most what the battery device lets the app ask, or the
        // guard would see a battery that does not follow.
        disMaxW: Math.min(
          p.values.dischargeW as number,
          this.deviceMaxW(set) ?? Infinity
        ),
        // 0.5.0: what a sale to the grid may ask, and where it stops.
        ...tradeExec({
          tradeW: p.values.tradeW,
          dischargeW: p.values.dischargeW,
          deviceMaxW: this.deviceMaxW(set),
          reservePct: p.values.reservePct,
        }),
        timeZone: p.zone,
        liveNotBefore: 0,
        // 0.7.2: the main fuse of this house, once the user gave it.
        ...mainsExec(this.deps.settings().get(MAINS_KEY)),
      };
      const exec = setExecConfig(execOne, set?.totals ?? null);
      this.paper.setConfig(exec);
      const grid = sources.houseKeys.grid;
      const socket = sources.houseKeys.batteryAc[0] ?? null;
      const plugW = socket === null ? null : plugValue(byId, socket);
      // 0.7.1: Homey has no such plug any more: the guard of the steering then
      // looks at what the battery itself says, or it would see nothing. 0.7.8:
      // nor can Homey reach it: its last value ended Live, or hid a battery
      // that did nothing.
      const own =
        plugW === null && !noPower(sources.battery)
          ? batteryOwnW(
              (deviceId, capability) =>
                capValue(byId, { deviceId, capability }),
              roles,
              sources.battery.id,
              p.multi?.paired ?? 1
            )
          : null;
      const dcRefs = roles?.current.pv_dc ?? [];
      const dcVals = dcRefs.map(r => capValue(byId, r));
      // 0.7.2: without a meter at the battery its panels as well from its own
      // answer, the same one as `plugW`: also when Homey has no solar device.
      const ownSide = sources.sides.length > 0 && !set;
      const { ownSunW } = sources.battery;
      const bat = sources.battery.capabilities;
      const tp = set
        ? (set.totals.targetW ?? NaN)
        : Number(bat.target_power?.value);
      const mode = set ? set.totals.realMode : bat.target_power_mode?.value;
      const runInput = {
        lang: this.msgLang(), // 0.6.7: only the words of the guard's line
        nowMs: p.now,
        plan: p.plan,
        battery: {
          mode: typeof mode === 'string' ? mode : null,
          targetPower: Number.isFinite(tp) ? tp : null,
          soc: Number.isFinite(p.socV) ? p.socV : null,
          dataAgeS: Number.isFinite(p.pollAt)
            ? Math.round((p.now - p.pollAt) / 1000)
            : null,
        },
        p1W: grid === null ? null : capValue(byId, grid),
        socketW: set
          ? set.totals.acW
          : (plugW ?? (own?.sure === true ? own.w : null)),
        pvW:
          ownSide && ownSunW !== undefined
            ? ownSunW
            : dcRefs.length === 0 || dcVals.some(v => v === null)
              ? null
              : dcVals.reduce((s: number, v) => s + v!, 0),
        ...(p.skipSameP1 ? { skipSameP1: true } : {}),
        ...(p.oldP1 ? { oldP1: true } : {}),
        ...(exec.phases === 3
          ? { roofW: this.roofW(sources.houseKeys.pvAc, devices, false) }
          : {}),
      };
      if (grid !== null) {
        // 0.7.2: a value that never came counts as 0 W elsewhere; as a reading
        // it made a meter that hangs seem to move once.
        const came = byId.get(grid.deviceId)?.capabilities[grid.capability];
        const w = (came?.value ?? null) === null ? null : runInput.p1W;
        this.gridWatch.saw(keyOf(grid), w, p.now);
      }
      const { record: paperRecord, result } = this.paper.run(runInput);
      let record: PaperRecord = paperRecord;
      let liveNote: string | null = null;
      // 0.4.0: live, the execution is done for real.
      this.lastExec = exec;
      const otherSwitch = this.lastOtherSwitch;
      // Whether live could start now, also while in shadow (for the page).
      const lb = this.steered();
      // 0.5.6: not with more than one battery in use, a Master with
      // Slaves, or batteries that cannot be told apart.
      const blocked = this.blocked();
      this.live.preview(
        interlock(
          {
            otherSwitch,
            noOtherEms: p.steer.noOtherEms,
            batteryReady: lb !== null && lb.mode() !== null,
            ...blocked,
          },
          this.msgLang()
        )
      );
      if (p.steer.mode === 'live' && blocked.blocked !== undefined) {
        // Live ends as when the lock closes: the battery it steered goes
        // back to self-consumption, the switch to Schaduw, one message.
        // 0.6.0: `refused` instead of the first words of the text.
        await this.live.stop(
          p.now,
          p.steer.selfMode,
          liveStoppedText(blocked.blocked, this.msgLang()),
          false,
          true
        );
        this.deps.fellBack?.(blocked.blocked);
        liveNote = pick(
          this.msgLang(),
          `live geweigerd: ${blocked.blocked}`,
          `live refused: ${blocked.blocked}`
        );
        this.stopMinute();
      } else if (p.steer.mode === 'live' && !this.leftLive()) {
        const out = await this.live.run({
          nowMs: p.now,
          plan: p.plan,
          config: exec,
          selfMode: p.steer.selfMode,
          soc: runInput.battery.soc,
          dataAgeS: runInput.battery.dataAgeS,
          p1W: runInput.p1W,
          socketW: runInput.socketW,
          pvW: runInput.pvW,
          otherSwitch,
          noOtherEms: p.steer.noOtherEms,
          ...(p.skipSameP1 ? { skipSameP1: true } : {}),
          ...(p.oldP1 ? { oldP1: true } : {}),
          ...(runInput.roofW === undefined ? {} : { roofW: runInput.roofW }),
          ...(this.sunPlan === null
            ? {}
            : { sun: { quarters: this.sunPlan.quarters } }),
          ...(this.shavePlan === null
            ? {}
            : {
                shave: {
                  limitW: this.shaveSettings().limitW,
                  fixed: this.shavePlan.fixed,
                },
              }),
          ...(this.emptyPlan.length > 0 ? { anyCharge: this.emptyPlan } : {}),
          ...(mayRest(this.watchKept(storage)) ? { mayRest: true } : {}),
        });
        if (out.record) record = out.record;
        liveNote = out.note;
        if (this.live.isActive()) this.startMinute();
        else this.stopMinute();
      } else if (this.sunPaper()) {
        // 0.6.7: the same on paper; the quarter may have ended it.
        const q = p.now - (p.now % 900_000);
        if (
          !sunHolds(result.state) ||
          this.sunPlan?.quarters.includes(q) !== true
        ) {
          this.sun.over('plan', p.now);
        }
        if (this.sun.phase(true) === 'on') record = { ...record, sun: 1 };
        this.startMinute();
      } else if (this.shavePaper()) this.startMinute();
      // 0.6.9: another mode than Live was chosen while this run was at work
      // ("Stop de app"): the battery goes back now, not at the next run.
      if (p.steer.mode === 'live' && this.leftLive() && this.live.isActive()) {
        this.stopMinute();
        await this.live.handBack(p.now, this.steerSettings().selfMode);
        this.setSteerStatus();
      }
      // 0.4.19: the second execution on paper (a plan starting from
      // the battery's own state) measured what it had to and
      // is gone.
      storage.writeContext([
        {
          ts: Math.floor(p.now / 1000),
          source: EXEC_SOURCE,
          key: EXEC_RUN_KEY,
          value: JSON.stringify(record),
        },
      ]);
      this.state.paper = { record: paperRecord, state: result.state };
      this.splitPaper(
        set,
        p.now,
        result.state,
        runInput.p1W,
        Number(p.values.reservePct)
      );
      // 0.4.2: the meters of this run, for "Nu" on tab Overzicht.
      this.state.meters = {
        at: p.now,
        p1W: runInput.p1W,
        socketW: runInput.socketW,
      };
      // 0.5.5: what the battery does by itself (protection, a schedule).
      this.batteryOwn(
        storage,
        p.now,
        p.zone,
        p.steer.mode,
        // 0.6.9: an empty tile (right after a start) is not 0 %. For the
        // message only; the plan and the guards read it as before.
        set === null && bat.measure_battery?.value == null
          ? null
          : runInput.battery.soc,
        runInput.socketW,
        runInput.p1W
      );
      const cellsW = set ? NaN : Number(bat.measure_power?.value);
      const takes =
        (runInput.socketW ?? 0) > TAKES_W || (set ? 0 : cellsW) > TAKES_W;
      // 0.7.2: for the small charge: since when the app is to give it.
      const offMs = this.emptyWanted() ? this.state.lastOffAt : p.now;
      this.batteryWatch(storage, p.zone, {
        nowMs: p.now,
        fresh:
          sources.battery.available !== false &&
          runInput.battery.dataAgeS !== null &&
          runInput.battery.dataAgeS <= BATTERY_OLD_S,
        soc: runInput.battery.soc,
        socketW: runInput.socketW,
        cellsW: Number.isFinite(cellsW) ? cellsW : null,
        floorPct: config.battery.minSoc * 100,
        rows: p.plan.rows ?? [],
        busy: (this.live.powerW() ?? 0) > 0 && (askedW <= 0 || takes),
        ...(offMs ? { offMs } : {}),
      });
      return liveNote;
    } catch (error) {
      this.state.paper = null;
      this.forgetProtect(); // 0.5.5: not kept from an older run
      return pick(
        this.msgLang(),
        `uitvoering op papier: ${errorIn(error, 'nl', describeError)}`,
        `execution on paper: ${errorIn(error, 'en', describeError)}`
      );
    }
  }

  /**
   * 0.4.6: the plan summary at the chosen hours, the day report and
   * after a week the week report, through deps.message (timeline and/or flow
   * card, as chosen on the tab Meldingen). What was sent is kept in the
   * meta table, so a restart does not send it twice. A note only on a
   * failure; never throws.
   */
  /**
   * 0.4.7: the plugs (learned once an hour), the advice for the
   * devices that can wait, and a reason per plan block. Never throws: the
   * plan stands without them.
   */
  private appliancesAndReasons(
    storage: Storage,
    devices: readonly DeviceSnapshot[],
    roles: Roles | null,
    batteryId: string,
    input: PlannerInput,
    plan: PlanResult,
    values: Record<string, number | string>,
    now: number,
    zone: string,
    /** 0.4.27: what running and planned runs draw at most, per quarter. */
    busy: Record<string, readonly number[]> = {},
    /** 0.4.29: the meters of the house, for the use of today. */
    keys: LearnKeys | null = null,
    /** 0.6.9: so many quarters have a real price; advice is on those only. */
    known = input.prices.length
  ): {
    reasons: string[];
    because: Array<Because | null>;
    tellReasons: (() => string[]) | null;
    noCharge: NoCharge | null;
    planNotes: PlanNotes | null;
    appliances: ApplianceView[];
    unrecorded: UnrecordedPlug[];
    waiting: UnrecordedPlug[];
    hidden: UnrecordedPlug[];
    why: string | null;
    whyPlain: string | null;
  } {
    try {
      const exclude = new Set<string>([batteryId]);
      for (const list of Object.values(roles?.current ?? {})) {
        for (const r of list) exclude.add(r.deviceId);
      }
      // 0.4.27: a recorded Power by the Hour device without a role
      // copies another meter: it would count that use twice.
      for (const d of devices) if (isNeverPlug(d)) exclude.add(d.id);
      // 0.7.1: nor a battery of this app that was removed (or paired anew):
      // its power is always recorded now.
      for (const id of this.ownBatteries(storage, devices)) exclude.add(id);
      // Review 0.5.1 (DPM-1): which plugs are this app's own Smart Socket.
      this.ownSockets = new Set(
        devices.filter(d => d.driverId === `${OWN_APP}${PLUG}`).map(d => d.id)
      );
      const appSettings = readApplianceSettings(
        this.deps.settings().get(APPLIANCES_KEY)
      );
      const list = applianceDevices(
        storage.listSignals(),
        new Map(devices.map(d => [d.id, d.className])),
        appSettings,
        exclude
      );
      // 0.4.29: the lamps with a number, next to the plugs.
      const lamps = countedLamps(
        storage.listSignals(),
        readLampSettings(this.deps.settings().get(LAMPS_KEY))
      );
      this.useFrom = keys === null ? null : { keys, plugs: list, lamps };
      // 0.4.8 (owner, 12-12: users forget to tick plugs); 0.4.27: by
      // the ticks of now, each with a button on tab Apparaten.
      const ticks = readSelection(this.deps.settings().get(SELECTION_KEY));
      const unrecorded = unrecordedPlugs(devices, ticks, exclude, appSettings);
      // 0.6.10: this run may come before the first minute of a new plug.
      const waiting = tickedSince(
        unrecordedPlugs(devices, { devices: {} }, exclude, appSettings),
        ticks,
        new Set(list.map(p => p.id))
      );
      // 0.5.7: the devices the user hid, for "Verborgen apparaten".
      const hidden = hiddenPlugs(devices, appSettings);
      if (
        this.appLearned === null ||
        now - this.appLearned.at >= LEARN_EVERY_MS
      ) {
        this.appLearned = {
          at: now,
          map: learnAppliances(storage, list, Math.floor(now / 1000), zone),
        };
      }
      if (this.usage === null || now - this.usage.at >= LEARN_EVERY_MS) {
        const learned = this.learned?.result.days ?? [];
        // 0.4.27: the nights are those before the day the learner read on
        // (an hour later it may be a new day it has not read yet).
        const short = this.learned?.result.short ?? [];
        const readOn =
          this.learned === null ? null : localTime(this.learned.at, zone).date;
        this.usage = {
          at: now,
          view: memProbe.run('planrun · sluipverbruik', () => {
            try {
              // 0.5.4: with the battery's own stand-by as a row.
              return withBatteryBase(
                usageView(
                  storage,
                  learned,
                  list,
                  zone,
                  short,
                  readOn,
                  lamps,
                  this.peakNames()
                ),
                storage,
                batteryId,
                plannerConfig(values).battery.ownW,
                Math.floor(now / 1000),
                (roles?.current[`${BATTERY_METER}${batteryId}`] ?? []).length >
                  0
              );
            } catch (error) {
              this.deps.error('Usage failed:', describeError(error));
              return null;
            }
          }),
        };
      }
      const Q = 900_000;
      const quarterMs = now - (now % Q);
      const factor = Number(values.solarPct) / 100;
      const salderingEnd = String(values.salderingEnd);
      const exportEur = Number(values.exportEur);
      const sure = input.prices.slice(0, known);
      const adviceIn =
        sure.length === 0
          ? null
          : {
              prices: sure,
              quarterMs,
              surplusKwh: sure.map(
                (_, k) =>
                  (Math.max(
                    0,
                    (input.roofW[k] ?? 0) *
                      (Number.isFinite(factor) ? factor : 1) -
                      // 0.5.6: nobody home and the share of
                      // the outside temperature: as the plan counts.
                      profilePartW(
                        input,
                        k,
                        profileAt(input.profile, quarterMs + k * Q, zone)
                      )
                  ) *
                    0.25) /
                  1000
              ),
              exportPrice: sure.map((p, k) =>
                localTime(quarterMs + k * Q, zone).date >= salderingEnd
                  ? (input.exportPrices?.[k] ??
                    (Number.isFinite(exportEur) ? exportEur : p))
                  : p
              ),
            };
      const views = applianceViews(list, this.appLearned.map, adviceIn);
      // 0.4.27: what else is on the battery's group then.
      const group = readGroupSettings(this.deps.settings().get(GROUP_KEY));
      if (group.shared && adviceIn !== null) {
        const live = this.live.isActive();
        const starts = groupStarts({
          views,
          plugs: group.plugs,
          parents: this.parentsNow(now),
          limitW: groupLimitW(group),
          prices: adviceIn.prices,
          quarterMs,
          opt: {
            surplusKwh: adviceIn.surplusKwh,
            exportPrice: adviceIn.exportPrice,
          },
          // Steering: the plan. Else (Sunpura AI): what the meters saw.
          chargeW: live
            ? chargePlanned(plan, plannerConfig(values).battery, now)
            : chargeSeen(
                this.state.actual ?? [],
                quarterMs,
                adviceIn.prices.length
              ),
          seen: !live,
          mayAct: live || (this.groupView?.mayAct ?? false),
          busy: Object.entries(busy).map(([id, heatW]) => ({ id, heatW })),
        });
        for (const v of views) {
          const g = starts.get(v.id);
          if (g) v.group = g;
        }
      }
      const rte =
        (Number(values.etaCPct) / 100) * (Number(values.etaDPct) / 100);
      const config = plannerConfig(values);
      const { battery, fc } = config;
      const reasonIn: ReasonInput = {
        rows: plan.rows,
        blocks: plan.blocks,
        // 0.4.28: what the plan counts, with the runs and the load of now.
        houseW: houseLoad(
          input,
          config,
          plan.rows.map(r => r.t)
        ),
        firstPart: firstPart(now),
        ...(input.constraints ? { constraints: input.constraints } : {}),
        res: plan.inp.rs ?? null,
        rte: Number.isFinite(rte) && rte > 0 ? rte : 0.83,
        zone,
        // 0.4.28: what the battery can still give.
        soc0: plan.inp.soc ?? 0,
        floorPct: plan.inp.fd ?? battery.minSoc * 100,
        battery,
        devices: rowDevices(
          views,
          plan.rows.map(r => r.t),
          zone
        ),
      };
      // 0.6.0: in the language of Homey.
      const lang = this.msgLang();
      const tellReasons = reasonTeller(reasonIn, lang);
      const reasons = tellReasons();
      const why = planWhy(reasonIn, lang);
      const whyPlain = inPlain(() => planWhy(reasonIn, lang));
      this.goodMoments(storage, views, now, zone, appSettings);
      this.tellAhead(storage, views, now, zone, appSettings, adviceIn, busy);
      return {
        reasons,
        because: becauseOf(reasonIn),
        tellReasons,
        noCharge: noCharge(plan, rte, fc, zone),
        // 0.5.4: never stops the reasons.
        planNotes: guessNotes(notesOf(reasonIn), plan.rows),
        appliances: views,
        unrecorded,
        waiting,
        hidden,
        why,
        whyPlain,
      };
    } catch (error) {
      this.deps.error('Appliances/reasons failed:', describeError(error));
      return {
        reasons: [],
        because: [],
        tellReasons: null,
        noCharge: null,
        planNotes: null,
        appliances: [],
        unrecorded: [],
        waiting: [],
        hidden: [],
        why: null,
        whyPlain: null,
      };
    }
  }

  /**
   * 0.7.1: the ids of the batteries of this app, those that Homey had before
   * too (meta `OWN_BATTERIES_META`).
   */
  private ownBatteries(
    storage: Storage,
    devices: readonly DeviceSnapshot[]
  ): string[] {
    const before = readIds(storage.getMeta(OWN_BATTERIES_META));
    const now = batteriesOf(devices).map(d => d.id);
    const all = [...new Set([...before, ...now])];
    if (all.length > before.length) {
      storage.setMeta(OWN_BATTERIES_META, JSON.stringify(all));
    }
    return all;
  }

  /**
   * P20 (devices A and C): the watched devices that stopped
   * reporting, at most one message per device per episode (kind 'stale';
   * plugs without a role and not on the group only with "staleAll"), and
   * one message the first time a plug appears that is not recorded (kind
   * 'newplug'). Reads the device list only; never changes the plan.
   */
  private watchDevices(
    storage: Storage,
    devices: readonly DeviceSnapshot[],
    roles: Roles | null,
    batteryId: string,
    now: number,
    zone: string,
    unrecorded: readonly UnrecordedPlug[],
    grid: GridChoice
  ): { stale: StaleDevice[]; hints: ReplaceHint[] } {
    try {
      this.unavailableSince = trackUnavailable(
        this.unavailableSince,
        devices,
        now
      );
      const selection = readSelection(this.deps.settings().get(SELECTION_KEY));
      const appSettings = readApplianceSettings(
        this.deps.settings().get(APPLIANCES_KEY)
      );
      const group = readGroupSettings(this.deps.settings().get(GROUP_KEY));
      const skip = new Set<string>();
      for (const [id, d] of Object.entries(appSettings.devices)) {
        if (d?.hidden === true || d?.role === 'off') skip.add(id);
      }
      const scope = staleScope({
        recorded: Object.keys(selection.devices).filter(id =>
          plugTicked(selection, id)
        ),
        roles: Object.values(roles?.current ?? {}).flatMap(list =>
          list.map(r => r.deviceId)
        ),
        group: group.shared ? group.plugs : [],
        skip,
        batteryId,
      });
      const quiet = staleDevices(devices, scope, this.unavailableSince, now);
      const gone = this.watchGone(
        storage,
        devices,
        roles,
        group.shared ? group.plugs : [],
        grid,
        now
      );
      const stale = [...quiet, ...gone];
      const notify = readNotify(this.deps.settings().get(NOTIFY_KEY));
      const lang = this.msgLang();
      const ep = staleEpisodes(
        readTold(storage.getMeta(STALE_META), now),
        quiet, // the ones that are gone have their own message
        devices,
        notify.staleAll,
        now
      );
      storage.setMeta(STALE_META, JSON.stringify(ep.notified));
      for (const d of ep.send) {
        // 0.7.2: said already (also when it was Live then, and is Schaduw now).
        if (saidHere(this.noGrid, d.id) || this.noGridTold.has(d.id)) continue;
        void this.deps
          .message?.('stale', staleMessageText(d, zone, lang))
          .catch(error =>
            this.deps.error('Stale message failed:', describeError(error))
          );
      }
      const seen = seenStep(readSeen(storage.getMeta(SEEN_META)), devices, now);
      storage.setMeta(SEEN_META, JSON.stringify(seen.seen));
      const away = awayDevices(devices, scope, this.unavailableSince, now);
      const open = new Set(unrecorded.map(p => p.id));
      const fresh = seen.added.filter(id => open.has(id));
      if (fresh.length > 0) {
        const names = unrecorded
          .filter(p => fresh.includes(p.id))
          .map(p => p.name);
        void this.deps
          .message?.('newplug', newPlugMessageText(names, lang))
          .catch(error =>
            this.deps.error('New plug message failed:', describeError(error))
          );
      }
      return {
        stale,
        hints: swapHints(
          unrecorded.map(p => p.id),
          seen.seen,
          stale,
          away
        ),
      };
    } catch (error) {
      this.deps.error('Device watch failed:', describeError(error));
      return { stale: [], hints: [] };
    }
  }

  /**
   * 0.7.1: the devices with a task that Homey no longer has for the app
   * (`gone-devices.ts`): one message, and for the page as devices that stopped
   * reporting. Never throws; never changes the plan.
   */
  private watchGone(
    storage: Storage,
    devices: readonly DeviceSnapshot[],
    roles: Roles | null,
    groupPlugs: readonly string[],
    grid: GridChoice,
    now: number
  ): StaleDevice[] {
    try {
      this.goneFromMs = Math.min(this.goneFromMs ?? now, now);
      if (devices.length === 0) return [];
      const nameOf = this.goneNames(storage);
      // 0.7.2: asked beside the run, never waited for: the next run knows it,
      // and nothing is said before the second one.
      const sight = this.deps.sight?.() ?? null;
      const sightOf = (id: string): Sight | null => sight?.known(id) ?? null;
      const gone = goneDevices({
        roles,
        group: groupPlugs,
        devices,
        nameOf,
        sightOf,
      });
      if (gone.length > 0) void sight?.look(gone.map(g => g.id));
      const raw = storage.getMeta(GONE_META);
      const step = goneStep(readGone(raw), gone, now, this.goneFromMs);
      const text = keptGone(step.kept);
      if (text !== (raw ?? '')) storage.setMeta(GONE_META, text);
      const lang = this.msgLang();
      // 0.7.2: the last grid meter has a message of its own (`watchGrid`).
      const tell = step.tell
        .map(g =>
          saidHere(this.noGrid, g.id)
            ? { ...g, tasks: g.tasks.filter(t => t !== 'grid') }
            : g
        )
        .filter(g => g.tasks.length > 0);
      if (tell.length > 0) {
        const inUse = grid.live?.deviceId;
        const there = devices.some(d => d.id === inUse);
        const said = goneText(
          tell,
          there
            ? (GridFailover.names(roles, devices)[grid.slot] ??
                `meter ${grid.slot + 1}`)
            : null,
          lang
        );
        void (
          this.deps.message
            ? this.deps.message('problem', said)
            : (this.deps.notify?.(said) ?? Promise.resolve())
        ).catch(error =>
          this.deps.error('Gone message failed:', describeError(error))
        );
      }
      return gone.flatMap(g => {
        const e = step.kept[g.id];
        return e === undefined || e.toldMs === null || e.sinceMs === null
          ? []
          : [
              {
                id: g.id,
                name: g.name ?? pick(lang, 'een apparaat', 'a device'),
                since: e.sinceMs,
                why: 'gone' as const,
                important: true,
                go: g.tasks.some(t => t !== 'group')
                  ? ('sources' as const)
                  : ('fuse' as const),
                ...(g.sight === 'hidden' ? { hidden: true as const } : {}),
              },
            ];
      });
    } catch (error) {
      this.deps.error('Gone devices failed:', describeError(error));
      return [];
    }
  }

  /**
   * 0.4.7: when the cheapest start of the coming hours begins now
   * for a device that can wait: the flow trigger, once a day per device
   * (kept in the meta table). The message comes ahead: `tellAhead`.
   * 0.5.8: not for a device the user took out of the advice (tab
   * Meldingen) or hid. Such a device is not marked as sent either, so
   * ticking the advice back on the same day still gives the trigger.
   */
  private goodMoments(
    storage: Storage,
    views: readonly ApplianceView[],
    now: number,
    zone: string,
    settings: ApplianceSettings = { devices: {} }
  ): void {
    const due = views.filter(
      v =>
        v.role === 'shift' &&
        v.advice !== null &&
        v.advice.startQ === 0 &&
        !adviceOff(settings, v.id)
    );
    if (due.length === 0) return;
    const date = localTime(now, zone).date;
    let sent: Record<string, string> = {};
    try {
      const raw = JSON.parse(storage.getMeta(GOOD_META) ?? '{}') as unknown;
      if (typeof raw === 'object' && raw !== null) {
        sent = raw as Record<string, string>;
      }
    } catch {
      sent = {};
    }
    let changed = false;
    for (const v of due) {
      if (sent[v.id] === date) continue;
      sent[v.id] = date;
      changed = true;
      // 0.5.8: in Homey's language.
      const lang = this.msgLang();
      const text = this.words.message(
        tell =>
          `${messageHead(null, lang)}${goodMomentText(v, zone, lang, tell)}`
      );
      this.deps.applianceGood?.(v, text);
    }
    if (changed) storage.setMeta(GOOD_META, JSON.stringify(sent));
  }

  /**
   * The message of the kind 'advice' (`appliance-ahead.ts`): in the evening
   * what to set ready for the night, in the morning for the day. Not while
   * nobody is home, and not for a device that runs or is set ready. Words
   * only; never throws.
   */
  private tellAhead(
    storage: Storage,
    views: readonly ApplianceView[],
    now: number,
    zone: string,
    settings: ApplianceSettings,
    prices: Pick<
      AheadInput,
      'prices' | 'quarterMs' | 'surplusKwh' | 'exportPrice'
    > | null,
    busy: Readonly<Record<string, readonly number[]>>
  ): void {
    if (!this.deps.message || prices === null) return;
    try {
      const st = this.deps.settings();
      const hours = aheadHours(readNotify(st.get(NOTIFY_KEY)));
      const sent = readSent(storage.getMeta(SENT_META));
      const L = localTime(now, zone);
      const due = dueAhead(
        hours,
        sent,
        L.date,
        Number(L.hm.slice(0, 2)),
        Number(L.hm.slice(3, 5))
      );
      if (due === null) return;
      const wanted = views.filter(
        v =>
          v.role === 'shift' && v.learn !== null && !adviceOff(settings, v.id)
      );
      if (wanted.length === 0) return;
      if (awayAt(readAway(st.get(AWAY_KEY), now), now) !== null) return;
      const planned = readPlanned(st.get(PLANNED_KEY));
      const group = readGroupSettings(st.get(GROUP_KEY));
      const runs = aheadRuns({
        ...prices,
        part: due.part,
        hours,
        zone,
        views: wanted.filter(
          v =>
            (this.deps.running?.(v.id) ?? null) === null &&
            (this.deps.waiting?.(v.id) ?? null) === null &&
            !planned.some(p => p.id === v.id && p.off !== true)
        ),
        group: group.shared
          ? {
              plugs: group.plugs,
              limitW: groupLimitW(group),
              parents: this.parentsNow(now),
            }
          : null,
        busy: Object.entries(busy).map(([id, heatW]) => ({
          id,
          name: views.find(v => v.id === id)?.name ?? id,
          heatW,
        })),
      });
      if (runs === null) return; // the next run may know the prices
      sent.ahead = due.key;
      storage.setMeta(SENT_META, JSON.stringify(sent));
      if (runs.length === 0) return;
      void this.deps
        .message(
          'advice',
          aheadText(runs, { part: due.part, nowMs: now, zone }, this.msgLang())
        )
        .catch(error =>
          this.deps.error('Advice message failed:', describeError(error))
        );
    } catch (error) {
      this.deps.error('Advice ahead failed:', describeError(error));
    }
  }

  /** 0.6.10: what the messages about the weather look at; null = nothing. */
  private weatherFor(
    storage: Storage,
    x: Pick<
      WeatherRunInput,
      | 'now'
      | 'zone'
      | 'plan'
      | 'input'
      | 'config'
      | 'cold'
      | 'sensor'
      | 'manual'
      | 'reservePct'
      | 'exportKnown'
    > & { roles: Roles | null }
  ): WeatherRunInput | null {
    if (!this.deps.message) return null;
    try {
      const weather = this.deps.solar?.()?.weatherNow?.(x.now) ?? null;
      if (weather === null) return null;
      const { roles, ...run } = x;
      const dayS = localDayStart(Math.floor(x.now / 1000), x.zone);
      return {
        ...run,
        storage,
        weather,
        lang: this.msgLang(),
        seen: this.coldLast,
        tempDays: this.learned?.profile?.tune?.temp?.days ?? [],
        solarKeys: [
          ...(roles?.current.pv_ac ?? []),
          ...(roles?.current.pv_dc ?? []),
        ].map(keyOf),
        dark: this.darkFn(),
        forecast: () => forecastOfDay(storage, dayS, x.now, x.zone),
        dayS,
      };
    } catch (error) {
      this.deps.error('Weather not read:', describeError(error));
      return null;
    }
  }

  /** 0.6.10: the sentence about the weather in the plan message. */
  private weatherSentence(
    x: WeatherRunInput | null,
    day: { gotKwh: number; wantKwh: number } | null
  ): WeatherLine | null {
    try {
      return x === null ? null : planWeather(x, day);
    } catch (error) {
      this.deps.error('Weather sentence failed:', describeError(error));
      return null;
    }
  }

  /** 0.6.10: the messages of the kind "weather"; nobody waits for them. */
  private sendWeather(x: WeatherRunInput | null): void {
    if (x === null) return;
    try {
      weatherMessages(x, text => {
        this.deps
          .message?.('weather', text)
          .catch((error: unknown) =>
            this.deps.error('Weather message failed:', describeError(error))
          );
      });
    } catch (error) {
      this.deps.error('Weather messages failed:', describeError(error));
    }
  }

  private async sendMessages(
    storage: Storage,
    record: ShadowRunRecord,
    mode: EmsMode,
    now: number,
    zone: string,
    roles: Roles | null,
    why: string | null = null,
    endDate = '2027-01-01',
    exportEur = 0.05,
    weather: WeatherRunInput | null = null,
    whyPlain: string | null = null,
    guessedToday = false
  ): Promise<string | null> {
    if (!this.deps.message) return null;
    try {
      const s = readNotify(this.deps.settings().get(NOTIFY_KEY));
      const sent = readSent(storage.getMeta(SENT_META));
      const L = localTime(now, zone);
      const hour = Number(L.hm.slice(0, 2));
      const minute = Number(L.hm.slice(3, 5));
      const nowS = Math.floor(now / 1000);
      const dayS = localDayStart(nowS, zone);
      let changed = false;
      const planKey = duePlanHour(s, sent, L.date, hour, minute);
      if (planKey !== null) {
        const keys = [
          ...(roles?.current.pv_ac ?? []),
          ...(roles?.current.pv_dc ?? []),
        ].map(keyOf);
        // The sun: in the morning what is expected today, from 17:00 also
        // what was measured (the forecast of 00:20, `storeForecast`).
        let expected: number | null = null;
        for (const r of storage.readContextFor(
          [SHADOW_SOURCE],
          dayS,
          nowS + 60,
          FORECAST_KEY
        )) {
          try {
            const f = JSON.parse(r.value ?? '') as {
              date?: string;
              roof?: number[];
              dc?: number[];
            };
            if (f.date !== L.date) continue;
            expected = [...(f.roof ?? []), ...(f.dc ?? [])].reduce(
              (t, w) => t + (w * 0.25) / 1000,
              0
            );
          } catch {
            // a broken row is skipped
          }
        }
        // Without panels in the app (no meter, no roof plane) that forecast is
        // zeros only: then there is no sun to tell of (owner, 01-01-2027).
        const panels = keys.length > 0 || weather?.weather.planesSet !== 0;
        const sun =
          expected === null || !panels || (hour >= 12 && hour < 17)
            ? null
            : {
                expectedKwh: expected,
                measuredKwh:
                  hour >= 17
                    ? measuredSolarKwh(storage, keys, dayS, nowS, this.darkFn())
                    : null,
                light: this.sunIsUp(dayS, nowS),
              };
        const got = sun?.measuredKwh ?? null;
        // 0.6.10: the day is over once the sun is down, and only then.
        const over = this.darkFn()?.(nowS, nowS + 900) === true;
        const line = this.weatherSentence(
          weather,
          sun !== null && got !== null && over
            ? { gotKwh: got, wantKwh: sun.expectedKwh }
            : null
        );
        const said = this.words.message(tell =>
          planSummary({
            tell,
            hm: L.hm,
            today: `${L.date.slice(8, 10)}-${L.date.slice(5, 7)}`,
            soc: record.soc,
            res: record.res ?? null,
            blocks: record.blocks,
            previousBlocks: sent.planBlocks ?? null,
            previousWhen: previousWhen(sent, L.date, this.msgLang()),
            withTomorrow: hour >= 16,
            mode,
            // Said by the sentence about the weather already.
            sun: line?.id === 'dag_terugblik' ? null : sun,
            weather: line?.text ?? null,
            sunDays: {
              today: sun,
              tomorrowKwh: weather?.weather.tomorrowKwh ?? null,
            },
            why,
            lang: this.msgLang(),
            min: record.min ?? null,
            guessed: record.gq !== undefined,
            guessedToday,
            whyPlain,
            jokes: saidToday(sent.jokes, L.date),
          })
        );
        await this.deps.message('plan', said.text);
        if (line !== null && said.weatherSaid)
          toldNow(storage, line.id, L.date);
        if (said.jokes.said.length > 0) sent.jokes = said.jokes;
        sent.plan = planKey;
        sent.planBlocks = record.blocks;
        sent.planHm = L.hm;
        changed = true;
      }
      const wantDay = dueDay(s, sent, L.date, hour);
      // 0.7.7: for the flow card, also when the day report is switched off.
      const wantFigures =
        this.deps.dayReady !== undefined &&
        hour >= s.reportHour &&
        sent.figures !== L.date;
      const wantWeek = dueWeek(
        s,
        sent,
        L.date,
        hour,
        readWeekStart(this.deps.settings().get(WEEK_START_KEY))
      );
      if (wantDay || wantFigures || wantWeek !== null) {
        const evals = (
          evaluationRows(
            storage.readContextFor(
              [EVAL_SOURCE],
              // The seven days of a week that is told three days late.
              nowS - 12 * 86400,
              nowS + 60,
              EVAL_KEY
            )
          ) as EvalDay[]
        ).filter(e => e.v === EVAL_VERSION);
        const late = hour >= s.reportHour + 3; // give up for today
        if (wantFigures) {
          const yesterday = localDate(dayS - 43200, zone);
          const ev = evals.find(e => e.date === yesterday);
          // A day that was measured whole needs no plan; the sums on paper do.
          const whole =
            ev !== undefined &&
            (ev.measured === null
              ? completeDay(ev)
              : ev.quarters >= WHOLE_DAY_QUARTERS);
          if (ev && whole)
            this.deps.dayReady?.(ev, dayReportText(ev, this.msgLang()));
          if (ev || late) {
            sent.figures = L.date;
            changed = true;
          }
        }
        if (wantDay) {
          const yesterday = localDate(dayS - 43200, zone);
          const ev = evals.find(e => e.date === yesterday);
          if (ev) {
            await this.deps.message('day', dayReportText(ev, this.msgLang()));
          }
          if (ev || late) {
            sent.day = L.date;
            changed = true;
          }
        }
        if (wantWeek !== null) {
          const { from, to } = wantWeek;
          const week = evals
            .filter(e => e.date >= from && e.date <= to)
            .reverse();
          // 0.7.2: "met de app was je" only when it steered.
          const steered = week.filter(e => {
            const d = localDateStart(e.date, zone);
            return (
              d !== null &&
              ownLabel(storage, [d, nextLocalDayStart(d, zone)]) !== null
            );
          }).length;
          const text = weekReportText(
            week,
            this.msgLang(),
            steered * 2 >= week.length
          );
          if (text !== null && week.length >= 5) {
            await this.deps.message('week', text);
          }
          if ((text !== null && week.length >= 5) || late || wantWeek.late) {
            sent.week = nextDate(to);
            changed = true;
          }
        }
      }
      // 0.4.22: net metering ended and Homey Energie still
      // values feed-in at the import price: once, a reminder to set it.
      const rule = this.exportRuleCur;
      // 0.6.9: with the new energy tax in it when that is due too: one
      // message on 1 January for everything to change in Homey Energie.
      const tax = this.state.energyTax ?? null;
      const taxDue = dueEnergyTax(sent, tax, hour, s.reportHour);
      const taxText = (after: boolean): string =>
        tax !== null && taxDue ? energyTaxText(tax, this.msgLang(), after) : '';
      let told = false;
      if (
        rule.text !== null &&
        dueExportReminder(sent, L.date, hour, s.reportHour, endDate, rule)
      ) {
        // 0.4.27: with the supplier chosen here the app counts right
        // already; only Homey Energie's own feed-in needs the change.
        const text = this.feedInCur
          ? exportReminderSupplierText(
              endDate,
              rule.text,
              this.feedInCur.supplier === 'other'
                ? pick(this.msgLang(), 'je leverancier', 'your supplier')
                : this.feedInCur.name,
              homeyFormula(this.feedInCur.rule),
              paysMoreByDay(this.feedInCur.rule),
              this.msgLang(),
              taxText(true)
            )
          : exportReminderText(
              endDate,
              rule.text,
              exportEur,
              this.msgLang(),
              taxText(true)
            );
        await this.deps.message('problem', text);
        sent.exportEnd = endDate;
        told = true;
        changed = true;
      }
      if (taxDue && tax !== null) {
        if (!told) {
          await this.deps.message(
            'problem',
            `${messageHead(null, this.msgLang())}${taxText(false)}`
          );
        }
        sent.energyTax = String(tax.year);
        changed = true;
      }
      if (changed) storage.setMeta(SENT_META, JSON.stringify(sent));
      // 0.4.29: after the marks above are kept, with a mark of its own.
      const year = dueYear(s, sent, L.date, hour);
      if (year !== null) {
        await this.sendYear(
          storage,
          year,
          sent,
          hour - s.reportHour,
          now,
          zone
        );
      }
      return null;
    } catch (error) {
      return pick(
        this.msgLang(),
        `meldingen: ${errorIn(error, 'nl', describeError)}`,
        `messages: ${errorIn(error, 'en', describeError)}`
      );
    }
  }

  /**
   * 0.4.29: the year overview, as soon as 31 December is worked out;
   * three hours after the report hour with the costs there are. Once: the
   * mark is kept right after the message, and after a restart in between
   * the message is found in the events (the app keeps each message there
   * just before it sends it).
   */
  private async sendYear(
    storage: Storage,
    year: number,
    sent: SentState,
    hoursLate: number,
    now: number,
    zone: string
  ): Promise<void> {
    const nowS = Math.floor(now / 1000);
    const L = localTime(now, zone);
    const newYear = `${year + 1}-01-01`;
    const fromS =
      localDateStart(newYear, zone) ?? localDayStart(nowS, zone) - 7 * 86_400;
    // The energy per day must be complete (a few days per run): the message
    // goes out once, so never with half of the kWh.
    const last = L.date === `${year + 1}-01-07` && L.hm >= '23:00';
    if (this.energyKept !== L.date && !last) return;
    if (L.date === newYear && hoursLate < 3) {
      const done = evaluationRows(
        storage.readContextFor([EVAL_SOURCE], fromS, nowS + 60, EVAL_KEY)
      ) as EvalDay[];
      if (!done.some(d => d.date === `${year}-12-31`)) return;
    }
    const o = readYearOverview(storage, year, nowS, zone);
    const said = storage
      .readEvents(fromS, nowS + 60)
      .some(e => e.kind === 'notify' && hasYearMark(e, year));
    if (o !== null && !said) {
      await this.deps.message?.(
        'week',
        yearReportText(o, this.msgLang()),
        yearKey(year)
      );
    }
    sent.year = String(year);
    storage.setMeta(SENT_META, JSON.stringify(sent));
  }

  /** 0.3.9: a run on paper when the shadow run failed. Never throws. */
  private paperWithoutPlan(now: number): void {
    try {
      const storage = this.deps.storage();
      const out = this.paper.runWithoutPlan(now, this.msgLang());
      if (storage === null || out === null) return;
      storage.writeContext([
        {
          ts: Math.floor(now / 1000),
          source: EXEC_SOURCE,
          key: EXEC_RUN_KEY,
          value: JSON.stringify(out.record),
        },
      ]);
      this.state.paper = { record: out.record, state: out.result.state };
    } catch {
      // the paper run is a view only; the error is already reported
    }
  }

  /**
   * 0.4.27: what a kWh fed back is worth after net metering: the
   * supplier chosen on tab Prijzen en kosten, else Homey Energie's formula,
   * else the fixed price. The kWh of this year only for a rule with a
   * yearly limit, read once a day (from 02:00, when yesterday's total is
   * there). When the user chooses another supplier or amount, the past
   * days are worked out again in this run.
   */
  private updateWorth(
    storage: Storage,
    counterKey: string | null,
    fixed: number,
    now: number,
    zone: string
  ): ExportWorth {
    const use = feedInUse(this.deps.settings().get(FEED_IN_KEY));
    let soldAt: ((tMs: number) => number) | null = null;
    let days: SoldDay[] | null = null;
    if (use !== null && use.rule.yearKwh !== null) {
      const day = localDate(Math.floor(now / 1000) - 7200, zone);
      if (this.sold === null || this.sold.day !== day) {
        try {
          days = readSoldDays(
            storage,
            counterKey,
            Math.floor(now / 1000),
            zone
          );
        } catch (error) {
          // Without the count the yearly limit does not count.
          this.deps.error('Feed-in of this year:', describeError(error));
        }
        this.sold = { day, days };
      }
      days = this.sold.days;
      if (days !== null) soldAt = soldLookup(days, zone);
    }
    const worth = exportWorth(use, this.exportRuleCur, fixed, soldAt);
    if ((use?.key ?? null) !== (this.feedInCur?.key ?? null)) {
      this.evaluatedAt = 0;
    }
    this.feedInCur = use;
    this.worth = worth;
    this.state.feedIn =
      use === null
        ? null
        : {
            supplier: use.supplier,
            name: use.name,
            yearKwh: use.rule.yearKwh,
            // 0.4.28: one decimal: "2 kWh" could be 1,5.
            soldKwh: soldAt === null ? null : Math.round(soldAt(now) * 10) / 10,
            soldFrom: days?.[0]?.startS ?? null,
          };
    return worth;
  }

  /**
   * 0.6.9: whether the purchase formula still has last year's energy tax
   * (`energy-tax.ts`), and since when the app knows this formula. Never
   * throws: the prices do not depend on it.
   */
  private energyTax(
    read: EnergyPrices,
    now: number,
    zone: string
  ): EnergyTaxChange | null {
    try {
      const formula = read.formula?.text ?? null;
      if (formula === null) return null;
      const storage = this.deps.storage();
      const date = localTime(now, zone).date;
      const was = readFormulaSeen(storage?.getMeta(FORMULA_SEEN_META) ?? null);
      const seen = seeFormula(was, formula, date);
      if (seen !== was)
        storage?.setMeta(FORMULA_SEEN_META, JSON.stringify(seen));
      return energyTaxChange({
        formula,
        date,
        priceZone: read.days[0]?.zoneId ?? null,
        timeZone: zone,
        seen,
        supplier:
          feedInUse(this.deps.settings().get(FEED_IN_KEY))?.supplier ?? null,
      });
    } catch (error) {
      this.deps.error('Energy tax check failed:', describeError(error));
      return null;
    }
  }

  /**
   * Prices per quarter from now. 0.3.0: Homey Energie first; then Power by
   * the Hour's app API (0.2.13) as the only fallback (0.3.2: the card is
   * gone), with its market prices only: no forecast prices. All
   * errors when none works. Keeps a summary for the Prices tab.
   */
  private async loadPrices(
    /** Null: the prices for the page only, so no second source (off). */
    priceName: string | null,
    now: number
  ): Promise<{ prices: number[]; route: string }> {
    const lang = this.msgLang();
    const errors: Array<Record<TextLang, string>> = [];
    // 0.6.9: `state.prices` stays what it was until this has an answer:
    // "Laad vannacht" may be pressed while Homey Energie is asked.
    if (!this.deps.energy) this.state.prices = null;
    this.lastEnergy = null;
    this.planEnergy = null;
    /** With the kept prices, when Homey Energie does not answer. */
    let kept: ReturnType<typeof this.keptPrices> = null;
    if (this.deps.energy) {
      try {
        const energy = this.deps.energy();
        const zone = this.deps.timeZone();
        const read = await loadEnergyPrices(
          energy,
          now,
          zone,
          lang,
          f => {
            this.state.hasFormula = f !== null;
          },
          this.noFormulaYet
        );
        this.costFormula = read.formula;
        // 0.7.2: both only for the question of Live; the plan waits for none.
        this.money.saw(read.days);
        void this.money.ask(energy.getCurrency?.bind(energy), now);
        let exportFormula: string | null = null;
        try {
          exportFormula = formulaText(
            await energy.getDynamicElectricityExportedUserCosts?.()
          );
        } catch {
          exportFormula = null; // only shown; its absence changes nothing
        }
        const more = this.keptPrices(read.days, now, zone);
        this.state.prices = priceSummary(
          more?.days ?? read.days,
          read.formula,
          now,
          zone,
          exportFormula
        );
        // 0.4.21: after net metering, feed-in as Homey Energie says.
        this.exportRuleCur = exportRule(exportFormula, lang);
        this.state.exportRule = {
          text: this.exportRuleCur.text,
          usable: this.exportRuleCur.usable,
          note: this.exportRuleCur.note,
        };
        this.lastEnergy = { days: read.days, formula: read.formula };
        this.planEnergy = more ?? this.lastEnergy;
        this.state.energyTax = this.energyTax(read, now, zone);
        const some = read.prices.length > 0;
        if (more !== null && more.prices.length > read.prices.length) {
          const route = some ? `${read.route}; ${more.route}` : more.route;
          return { prices: more.prices, route };
        }
        if (some) return read;
        // 0.7.0: Homey left this hour out of the day. That is no failure:
        // what it gave of the other hours stands (above), for the plan too;
        // only the price of now is looked for below.
        errors.push({
          nl: 'Homey Energie: geen prijzen vanaf nu',
          en: 'Homey Energy: no prices from now on',
        });
      } catch (error) {
        this.state.hasFormula ??= this.formulaKept();
        const zone = this.deps.timeZone();
        const all = this.keptPrices([], now, zone);
        const more = all !== null && all.prices.length > 0 ? all : null;
        // The feed-in formula did not change by itself either.
        const feedIn = this.state.prices?.exportFormula ?? null;
        this.state.prices =
          more === null
            ? null
            : priceSummary(more.days, more.formula, now, zone, feedIn);
        // 0.7.0: also what was kept of tomorrow alone, today having a hole.
        this.planEnergy = all;
        kept = more;
        this.state.energyTax = null;
        const words = (l: TextLang, name: string): string => {
          const m = errorIn(error, l, sdkErrorText);
          return m.startsWith(name) ? m : `${name}: ${m}`;
        };
        errors.push({
          nl: words('nl', 'Homey Energie'),
          en: words('en', 'Homey Energy'),
        });
      }
    }
    // The kept ones are Homey's own: only a list that knows more, tomorrow
    // too, goes before them.
    if (kept !== null && kept.days.length > 1) return kept;
    const fallback = errors.length > 0;
    if (this.deps.dapPrices && priceName !== null) {
      try {
        const devices = parseDapPrices(await this.deps.dapPrices());
        const dev = pickDapDevice(devices, priceName);
        if (dev === null) {
          throw new TextError(
            `geen prijsapparaat "${priceName}" (${devices.length} apparaten)`,
            `no price device "${priceName}" (${devices.length} devices)`
          );
        }
        const q = quarterPrices(dev, now, { marketOnly: true });
        if (q.prices.length === 0) {
          throw new TextError(
            'geen marktprijzen vanaf nu',
            'no market prices from now on'
          );
        }
        if (kept !== null && kept.prices.length >= q.prices.length) return kept;
        this.planEnergy = null;
        return {
          prices: q.prices,
          route: dapRoute(
            {
              fallback,
              name: dev.name || dev.driverType,
              intervalMin: dev.intervalMin,
              market: q.market,
            },
            lang
          ),
        };
      } catch (error) {
        errors.push({
          nl: `app-API: ${errorIn(error, 'nl', sdkErrorText)}`,
          en: `app API: ${errorIn(error, 'en', sdkErrorText)}`,
        });
      }
    }
    if (kept !== null) return kept;
    throw noPricesError(errors);
  }

  /** 0.6.9: was there ever a formula in Homey Energie? Never throws. */
  /**
   * 0.7.2: Homey has no formula, and this app never saw one. With one it knows,
   * the same answer is a fault, as before: without the tax the plan would be
   * another.
   */
  private readonly noFormulaYet = (error: unknown): boolean =>
    isNotThere(error) &&
    this.state.hasFormula !== true &&
    this.formulaKept() !== true;

  private formulaKept(): boolean | undefined {
    try {
      const kept = this.deps.storage()?.getMeta(FORMULA_SEEN_META) ?? null;
      return readFormulaSeen(kept) !== null || undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * 0.6.9: what Homey Energie gave now, with the real prices the app kept for
   * a day it did not give (`price-kept.ts`); null when that adds nothing.
   * Never throws.
   */
  private keptPrices(
    read: readonly EnergyDay[],
    now: number,
    zone: string
  ): (KeptEnergy & { prices: number[]; route: string }) | null {
    try {
      const storage = this.deps.storage();
      const kept = storage && keptEnergy(storage, now, zone, this.costFormula);
      if (!kept) return null;
      const { days, used } = withKept(read, kept.days);
      if (used.length === 0) return null;
      const { prices } = energyQuarterPrices(days, kept.formula, now);
      return {
        days,
        formula: kept.formula,
        prices,
        route: keptRoute(used, zone, this.msgLang()),
      };
    } catch (error) {
      this.deps.error('Kept prices not read:', describeError(error));
      return null;
    }
  }

  /**
   * 0.6.9: the app is off: the prices of Homey Energie are read all the same,
   * for the page and the widgets; nothing is planned with them. Not read:
   * what was known stays (pricesAt drops the days that are over).
   */
  private async pricesWhileOff(now: number): Promise<void> {
    if (!this.deps.energy) return;
    const had = this.state.prices ?? null;
    try {
      await this.loadPrices(null, now);
      this.keepPrices(now);
    } catch {
      // 0.7.0: Homey did answer, only without a price for this hour.
      if (this.lastEnergy === null) this.state.prices = had;
    }
  }

  /**
   * 0.3.3: keep tomorrow's prices twice. From 10:00, while Homey
   * Energie has no prices for tomorrow yet, once a day Power by the Hour's
   * forecast; once Homey Energie has them, the real ones. A note only when
   * reading the forecast fails.
   */
  private async logPrices(
    storage: Storage,
    now: number,
    zone: string,
    priceName: string
  ): Promise<string | null> {
    const L = localTime(now, zone);
    const tomorrow = nextDate(L.date);
    const startS = localDateStart(tomorrow, zone);
    const endS = localDateStart(nextDate(tomorrow), zone);
    if (startS === null || endS === null) return null;
    const startMs = startS * 1000;
    const endMs = endS * 1000;
    const real = this.logActual(storage, now, tomorrow, startMs, endMs);
    if (
      !real &&
      L.hm >= FORECAST_LOG_FROM &&
      this.loggedForecast !== tomorrow &&
      this.deps.dapPrices
    ) {
      this.loggedForecast = tomorrow; // once a day, also when it fails
      try {
        const dev = pickDapDevice(
          parseDapPrices(await this.deps.dapPrices()),
          priceName
        );
        const row =
          dev === null ? null : forecastRow(dev, tomorrow, startMs, endMs, now);
        if (row !== null) storage.writeContext([row]);
      } catch (error) {
        const lang = this.msgLang();
        const why = errorIn(error, lang, sdkErrorText);
        return pick(
          lang,
          `prijsvoorspelling niet gelezen: ${why}`,
          `price forecast not read: ${why}`
        );
      }
    }
    return null;
  }

  /** The real prices of tomorrow, kept once they are there; did they come? */
  private logActual(
    storage: Storage,
    now: number,
    tomorrow: string,
    startMs: number,
    endMs: number
  ): boolean {
    const e = this.lastEnergy;
    const real = e?.days.find(d => {
      const t = d.slots[0]?.t;
      return t !== undefined && t >= startMs && t < endMs;
    });
    if (!e || !real) return false;
    const first = this.loggedActual !== tomorrow;
    const had = first
      ? this.loggedBefore(storage, tomorrow, now)
      : this.loggedN;
    // 0.6.9: a day that came with a hole gives way to one that knows more,
    // never the other way round.
    if (first || had < Math.round((endMs - startMs) / 900_000)) {
      const row = actualRow(real, e.formula, tomorrow, startMs, endMs, now);
      const n = knownIn(row);
      if (first ? n >= had : n > had) storage.writeContext([row]);
      this.loggedActual = tomorrow;
      this.loggedN = Math.max(n, had);
    }
    return true;
  }

  /**
   * 0.7.2: the real prices of today and tomorrow are kept as well when a run
   * made no plan, and on Off. Before, only after a plan: somebody new waits a
   * day or more for his first one, and those days had no euros any more when
   * they were worked out again later. Never throws.
   */
  private keepPrices(now: number): void {
    const storage = this.deps.storage();
    if (storage === null || this.lastEnergy === null) return;
    try {
      const zone = this.deps.timeZone();
      const tomorrow = nextDate(localTime(now, zone).date);
      const startS = localDateStart(tomorrow, zone);
      const endS = localDateStart(nextDate(tomorrow), zone);
      if (startS !== null && endS !== null)
        this.logActual(storage, now, tomorrow, startS * 1000, endS * 1000);
      this.reworkPrices(storage, now, zone);
    } catch (error) {
      this.deps.error('Prices not kept:', describeError(error));
    }
  }

  /** 0.6.9: of how many quarters of `date` the price was kept already. */
  private loggedBefore(storage: Storage, date: string, now: number): number {
    const nowS = Math.floor(now / 1000);
    const row = keptRows(storage, nowS - 3 * 86_400, nowS + 60).findLast(
      r => r.date === date
    );
    return row?.prices.filter(p => p !== null).length ?? 0;
  }

  /**
   * 0.6.9: kept prices follow a change of the formula (`price-rework.ts`);
   * the days before today that changed are worked out again, for the costs
   * (`chargePriceStale`) and for the report. Never throws.
   */
  private reworkPrices(storage: Storage, now: number, zone: string): void {
    const e = this.lastEnergy;
    if (e === null) return;
    try {
      const today = localTime(now, zone).date;
      const [first] = refreshPrices(storage, e, today, now, zone);
      if (first === undefined) return;
      reportAgainFrom(storage, first);
      // The comparison too, also of the days before the last EVAL_DAYS.
      storage.setMeta(EVAL_REDO_META, `from ${first}`);
      this.evalRedo = null;
      this.evaluatedAt = 0;
      if (this.strat !== null) this.strat.means = null;
    } catch (error) {
      this.deps.error('Kept prices failed:', describeError(error));
    }
  }

  /** 0.7.2: the days of before, once (`house-side-again.ts`). Never throws. */
  private sideDays(
    storage: Storage,
    sides: readonly HouseSideKeys[],
    roles: Roles | null,
    now: number
  ): void {
    try {
      const nowS = Math.floor(now / 1000);
      const r = daysAgain(storage, sides, roles, nowS, EVAL_REDO_META);
      this.sideSinceS = r.sinceS;
      if (!r.again) return;
      this.evalRedo = null;
      this.evaluatedAt = 0;
      this.energyKept = null;
      this.strat = null;
    } catch (error) {
      this.deps.error('Days not done again:', describeError(error));
    }
  }

  /** 0.6.9: the mean import price of a past day or today, or null. */
  private async dayMean(
    storage: Storage,
    startS: number,
    priceKey: string | null,
    zone: string
  ): Promise<number | null> {
    const endS = nextLocalDayStart(startS, zone);
    const date = localDate(startS, zone);
    const p = await this.pricesFor(storage, date, startS, endS, priceKey);
    if (p === null) return null;
    const list: Array<number | null> = [];
    for (let t = startS; t < endS; t += 900) list.push(p.at(t));
    return meanDayPrice(list);
  }

  /**
   * 0.6.9: the days before the last EVAL_DAYS whose newest row is of an older
   * version, or from a date on whose prices changed (`reworkPrices`);
   * EVAL_REDO_DAYS back, oldest first. Looked for once; when none is left a
   * mark in the meta table says so.
   */
  private daysToRedo(
    storage: Storage,
    beforeS: number,
    nowS: number,
    zone: string
  ): Array<{ date: string; ts: number }> {
    if (this.evalRedo === null) {
      const list = new Map<string, { ts: number; v: unknown }>();
      const mark = storage.getMeta(EVAL_REDO_META);
      const again = mark?.startsWith('from ') ? mark.slice(5) : null;
      if (mark !== String(EVAL_VERSION)) {
        for (const r of storage.readContextFor(
          [EVAL_SOURCE],
          beforeS - EVAL_REDO_DAYS * 86400,
          nowS + 60,
          EVAL_KEY
        )) {
          try {
            const v = JSON.parse(r.value ?? '') as {
              v?: unknown;
              date?: unknown;
            };
            if (typeof v.date === 'string') {
              list.set(v.date, { ts: r.ts, v: v.v });
            }
          } catch {
            // a broken row says nothing
          }
        }
      }
      const before = localDate(beforeS, zone);
      this.evalRedo = [...list]
        .filter(
          ([date, x]) =>
            date < before &&
            (x.v !== EVAL_VERSION || (again !== null && date >= again))
        )
        .map(([date, x]) => ({ date, ts: x.ts }))
        .sort((a, b) => (a.date < b.date ? -1 : 1));
    }
    if (
      this.evalRedo.length === 0 &&
      storage.getMeta(EVAL_REDO_META) !== String(EVAL_VERSION)
    ) {
      storage.setMeta(EVAL_REDO_META, String(EVAL_VERSION));
    }
    return this.evalRedo;
  }

  /**
   * Phase B (0.3.4): the past days of the last EVAL_DAYS days that have no
   * evaluation of this version yet, EVAL_PER_RUN per run, every half hour.
   * A day needs shadow runs and prices; a note only when something fails.
   */
  private async evaluateDays(
    storage: Storage,
    keys: EvalKeys,
    priceKey: string | null,
    values: Record<string, number | string>,
    now: number,
    zone: string
  ): Promise<string | null> {
    if (now - this.evaluatedAt < EVAL_EVERY_MS) return null;
    this.evaluatedAt = now;
    const nowS = Math.floor(now / 1000);
    const todayS = localDayStart(nowS, zone);
    const config = plannerConfig(values);
    // 0.4.22: after net metering a kWh fed back is worth what
    // Homey Energie's feed-in formula makes of that quarter's market price
    // (else the fixed price); a day valued under another formula is done
    // again (the user changed it in Homey Energie). 0.4.27: or under
    // another supplier or other amounts chosen in the app.
    const worth = this.worth;
    const ruleKey = worth.key;
    const done = new Set<string>();
    // 0.7.0: days that are right, but whose amounts have no kWh yet.
    const bare = new Map<string, EvalDay>();
    // 0.5.4: yesterday once more when it has no moments yet.
    const yesterday = localDate(todayS - 43200, zone);
    // 0.6.9: a day whose charge counts at another price than is known now
    // (the prices of the next day came later, a new formula).
    const means = keptMeans(storage, todayS - (EVAL_DAYS + 1) * 86400, todayS);
    for (const r of storage.readContextFor(
      [EVAL_SOURCE],
      todayS - (EVAL_DAYS + 2) * 86400,
      nowS + 60,
      EVAL_KEY
    )) {
      if (r.value === null || r.ts < this.sideSinceS) continue;
      try {
        const v = JSON.parse(r.value) as {
          v?: unknown;
          date?: unknown;
          exportFormula?: unknown;
          moments?: unknown;
          dayP?: number;
          nextP?: number | null;
        };
        if (v.v !== EVAL_VERSION || typeof v.date !== 'string') continue;
        const sameExport =
          v.date < config.salderingEnd || (v.exportFormula ?? null) === ruleKey;
        const hasMoments = v.date !== yesterday || Array.isArray(v.moments);
        const price = chargePriceStale({ ...v, date: v.date }, means);
        if (sameExport && hasMoments && !price) done.add(v.date);
        else done.delete(v.date);
        const split = (v as Partial<EvalDay>).split;
        if (done.has(v.date) && split && split.kwh === undefined) {
          bare.set(v.date, v as EvalDay);
        } else bare.delete(v.date);
      } catch {
        // a broken row is done again
      }
    }
    const model: BatteryModel = {
      ...config.battery,
      // 0.4.4: every way keeps the backup reserve as the plan does.
      reserveSoc: config.noodSoc,
      coldC: values.coldC as number,
      coldW: values.coldW as number,
      chgTop: config.chgTop ?? [],
    };
    // 0.5.5 (review): Sunpura's table, as the plan counts it.
    model.coldMap = coldModel(coldManual(values));
    // 0.4.4: the cost of the stored power runs on from day to day.
    const stores = new Map<string, { endKwh: number; endCostEur: number }>();
    for (const r of storage.readContextFor(
      [EVAL_SOURCE],
      todayS - (EVAL_DAYS + 2) * 86400,
      nowS + 60,
      EVAL_KEY
    )) {
      try {
        const v = JSON.parse(r.value ?? '') as {
          v?: unknown;
          date?: unknown;
          store?: { endKwh?: unknown; endCostEur?: unknown } | null;
        };
        if (
          v.v === EVAL_VERSION &&
          r.ts >= this.sideSinceS &&
          typeof v.date === 'string' &&
          typeof v.store?.endKwh === 'number' &&
          typeof v.store?.endCostEur === 'number'
        ) {
          stores.set(v.date, {
            endKwh: v.store.endKwh,
            endCostEur: v.store.endCostEur,
          });
        }
      } catch {
        // a broken row carries nothing
      }
    }
    let count = 0;
    // Why a day with shadow runs could not be worked out (first reason).
    let skipped: string | null = null;
    const lang = this.msgLang();
    const perDay = (why: string): string =>
      pick(lang, `vergelijking per dag: ${why}`, `comparison per day: ${why}`);
    try {
      const starts: number[] = [];
      const firstS = localDayStart(todayS - EVAL_DAYS * 86400 + 3600, zone);
      for (let d = firstS; d < todayS; d = nextLocalDayStart(d, zone)) {
        if (!done.has(localDate(d, zone))) starts.push(d);
      }
      // 0.7.0: after those the ones without kWh, once.
      for (const date of [...bare.keys()].sort()) {
        const d = localDateStart(date, zone);
        if (d === null || d < firstS || this.bareTried.has(date)) continue;
        starts.push(d);
      }

      // 0.6.9: then the days before those, of an older version. Their rows
      // stay where they were, so a report of then finds them.
      const rowAt = new Map<string, number>();
      const window = starts.length;
      for (let k = 0; count < EVAL_PER_RUN; k++) {
        // Also when a day of the window can not be worked out (no plan).
        if (k === window && count === 0) {
          for (const x of this.daysToRedo(storage, firstS, nowS, zone).splice(
            0,
            EVAL_REDO_PER_RUN
          )) {
            const older = localDateStart(x.date, zone);
            if (older === null) continue;
            rowAt.set(x.date, x.ts + 1);
            starts.push(older);
          }
        }
        const d = starts[k];
        if (d === undefined) break;
        const date = localDate(d, zone);
        const next = nextLocalDayStart(d, zone);
        // Tried once per start of the app: the day itself is right already.
        const old = bare.get(date);
        if (old) this.bareTried.add(date);
        const runs = shadowRuns(storage, d, next);
        if (runs.length === 0) continue; // the app did not plan that day
        const silent = `${date} ${keys.learn.gridPower ?? ''}`; // 0.7.2
        if (this.silentDays.has(silent)) continue;
        const prices = await this.pricesFor(storage, date, d, next, priceKey);
        if (prices === null) {
          if (old) continue;
          skipped ??= pick(
            lang,
            `${date}: geen prijzen (niet bewaard, niet in Homey Energie en geen opgenomen stroomprijs)`,
            `${date}: no prices (not kept, not in Homey Energy and no recorded electricity price)`
          );
          continue;
        }
        const after = date >= config.salderingEnd;
        const day = collectDay(
          storage,
          keys,
          d,
          next,
          prices.at,
          (t, p) =>
            after ? worth.at(prices.spotAt?.(t) ?? null, t * 1000) : p,
          runs,
          this.darkFn(),
          {
            ownW: model.ownW,
            // 0.4.20: with a reserve of 0 % the battery's own floor counts.
            floorPct: Math.max(model.reserveSoc ?? 0, model.minSoc) * 100,
          },
          this.roofMaxW(keys.learn)
        );
        if (day.qs.length === 0) {
          if (old) continue;
          skipped ??= pick(
            lang,
            `${date}: geen volledige kwartieren (net, zon of accu-meter niet opgenomen?)`,
            `${date}: no complete quarter-hours (grid, solar or battery meter not recorded?)`
          );
          continue;
        }
        // 0.7.2: no reason in the notes: the page says that the meter stands
        // still, and what to do.
        if (gridSilent(day.qs)) {
          this.silentDays.add(silent);
          continue;
        }
        if (day.socStart === null) {
          if (old) continue;
          skipped ??= pick(
            lang,
            `${date}: de laadstand van de accu is toen niet de hele dag opgenomen`,
            `${date}: the charge of the battery was not recorded all of that day`
          );
          continue;
        }
        // 0.6.9: the charge at the end counts at the price of the next day.
        const dayP =
          means.get(date) ?? (await this.dayMean(storage, d, priceKey, zone));
        const nextP =
          means.get(localDate(next, zone)) ??
          (await this.dayMean(storage, next, priceKey, zone));
        // The day before, when worked out (by date: also over a gap).
        const before = localDate(d - 43200, zone);
        const result: EvalDay = {
          ...evaluateDay(
            date,
            day.qs,
            day.socStart,
            day.socEnd,
            model,
            prices.source,
            stores.get(before) ?? null,
            {
              ...(dayP === null ? {} : { dayP }),
              nextP,
              gapSoc: day.gapSoc,
              missing: day.missing,
            }
          ),
          // 0.4.22: under which feed-in formula (null = the fixed price).
          ...(after ? { exportFormula: ruleKey } : {}),
          ...(day.houseKwh === null ? {} : { houseKwh: day.houseKwh }),
          // 0.5.4: the moments for the card "Gisteren".
          moments: dayMoments(day.qs),
        };
        if (result.store && !old) {
          stores.set(date, {
            endKwh: result.store.endKwh,
            endCostEur: result.store.endCostEur,
          });
        }
        storage.writeContext([
          {
            ts: rowAt.get(date) ?? nowS,
            source: EVAL_SOURCE,
            key: EVAL_KEY,
            value: JSON.stringify(old ? withSplitKwh(old, result) : result),
          },
        ]);
        count++;
      }
    } catch (error) {
      return perDay(errorIn(error, lang, describeError));
    }
    // 0.4.19: what the battery really did per quarter, the last three
    // days up to now, for the comparison per quarter and the execution on
    // paper (tab Plan). Every half hour, with this pass.
    try {
      const fromQ = localDayStart(nowS - 2 * 86400, zone);
      const recent = collectDay(
        storage,
        keys,
        fromQ,
        nowS,
        () => 0,
        (_t, p) => p,
        [],
        this.darkFn(),
        {
          ownW: model.ownW,
          floorPct: Math.max(model.reserveSoc ?? 0, model.minSoc) * 100,
        },
        this.roofMaxW(keys.learn)
      );
      this.state.actual = recent.qs
        .filter(q => q.actual !== null)
        .map(q => [q.t, actionCode(q.actual!)] as [number, string]);
    } catch (error) {
      this.deps.error('Actual quarters failed:', describeError(error));
    }
    return count === 0 && skipped !== null ? perDay(skipped) : null;
  }

  /**
   * 0.4.27: the advice for "Zonverwachting meetellen voor … %": works
   * on one past day (`solar-replay.ts`) and keeps the answer in the status.
   * Never throws.
   */
  private async solarAdviceStep(
    storage: Storage,
    sources: ShadowSources,
    roles: Roles | null,
    values: Record<string, number | string>,
    profile: PlannerInput['profile'],
    now: number,
    zone: string
  ): Promise<boolean> {
    // 0.5.6: this run's heavy turn is taken here and the solar advice has
    // nothing left today: the recalculation may use it (`tuneStep`).
    let night = false;
    try {
      const nowS = Math.floor(now / 1000);
      const todayS = localDayStart(nowS, zone);
      this.replay.load(
        storage,
        Math.max(todayS - (EURO_WINDOW + 4) * 86400, this.sideSinceS),
        nowS + 60
      );
      const config = plannerConfig(values);
      const model: BatteryModel = {
        ...config.battery,
        reserveSoc: config.noodSoc,
        coldC: values.coldC as number,
        coldW: values.coldW as number,
        // 0.5.5 (review): Sunpura's table, as the plan counts it.
        coldMap: coldModel(coldManual(values)),
        chgTop: config.chgTop ?? [],
      };
      const keys: EvalKeys = {
        learn: sources.learnKeys,
        dc: (roles?.current.pv_dc ?? []).map(keyOf),
        batteryId: sources.battery.id,
        temp: sources.tempRef === null ? null : keyOf(sources.tempRef),
      };
      // From 01:00: today's forecast of 00:20 is in, for yesterday's plans.
      // Until 06:00: at night the settings page is closed, so this extra work
      // never comes on top of it (memory).
      // 0.4.29: nor on top of the strategies or the first run.
      if (
        nowS - todayS >= REPLAY_FROM_S &&
        nowS - todayS < REPLAY_TO_S &&
        this.heavy.free()
      ) {
        this.heavy.take();
        await this.replay.step(storage, {
          nowS,
          today: localDate(nowS, zone),
          dates: () => {
            const out: string[] = [];
            for (
              let d = localDayStart(todayS - EURO_WINDOW * 86400 + 3600, zone);
              d < todayS;
              d = nextLocalDayStart(d, zone)
            ) {
              out.push(localDate(d, zone));
            }
            return out;
          },
          load: date =>
            this.replayInput(
              storage,
              keys,
              sources.priceId === null
                ? null
                : `${sources.priceId}/meter_price_h0`,
              config.salderingEnd,
              model,
              date,
              zone
            ),
          model,
          config,
          profile,
          devMinSocPct: values.minSocPct as number,
        });
        night = this.replay.isIdle(localDate(nowS, zone));
      }
    } catch (error) {
      this.deps.error('Solar advice failed:', describeError(error));
    }
    // In place: the page may already hold this status (cached per run).
    this.state.solarEuro = this.replay.advice(Number(values.solarPct));
    return night;
  }

  /**
   * 0.5.6: the recalculation of the plan settings (`tune.ts`): at night,
   * when the solar advice is done, a piece of yesterday planned again with
   * one number changed; every run the view of the kept days in the status
   * (no plan is made for that). Never throws.
   */
  private async tuneStep(
    storage: Storage,
    sources: ShadowSources,
    roles: Roles | null,
    values: Record<string, number | string>,
    profile: PlannerInput['profile'],
    now: number,
    zone: string,
    night: boolean
  ): Promise<void> {
    try {
      const nowS = Math.floor(now / 1000);
      const todayS = localDayStart(nowS, zone);
      const today = localDate(nowS, zone);
      const yesterday = localDate(todayS - 43200, zone);
      const config = plannerConfig(values);
      if (this.tuneEta?.day !== today) {
        this.tuneEta = {
          day: today,
          pct: measuredEtaPct(
            storage,
            sources.battery.id,
            config.battery,
            nowS,
            zone
          ),
        };
      }
      const [etaC, etaD] = [Number(values.etaCPct), Number(values.etaDPct)];
      const fromS = Math.max(
        todayS - (TUNE_WINDOW + 4) * 86400,
        this.sideSinceS
      );
      // One yardstick for every way: the measured efficiency when it
      // differs 2 points or more from the settings.
      const yard = yardstickEta(
        etaC,
        etaD,
        this.tuneEta.pct,
        this.tune.keptYardstick(storage, fromS, nowS + 60)
      );
      const model: BatteryModel = {
        ...config.battery,
        etaC: yard.etaC,
        etaD: yard.etaD,
        reserveSoc: config.noodSoc,
        coldC: values.coldC as number,
        coldW: values.coldW as number,
        coldMap: coldModel(coldManual(values)),
        chgTop: config.chgTop ?? [],
      };
      const base = tuneBase(
        model,
        config,
        yesterday >= config.salderingEnd ? this.worth.key : null
      );
      this.tune.load(storage, fromS, nowS + 60, base);
      const cur = pointOf(values);
      if (night) {
        const keys: EvalKeys = {
          learn: sources.learnKeys,
          dc: (roles?.current.pv_dc ?? []).map(keyOf),
          batteryId: sources.battery.id,
          temp: sources.tempRef === null ? null : keyOf(sources.tempRef),
        };
        await this.tune.step(storage, {
          nowS,
          today,
          base,
          cur,
          etaPct: etaToTake(yard.measured ? yard.etaC * 100 : null, etaC, etaD),
          measured: yard.measured,
          dates: () => {
            const out: string[] = [];
            let d = todayS;
            for (let k = 0; k < TUNE_CATCH_UP; k++) {
              d = localDayStart(d - 43200, zone);
              out.unshift(localDate(d, zone));
            }
            return out;
          },
          before: date =>
            localDate((localDateStart(date, zone) ?? 0) - 43200, zone),
          load: date =>
            this.replayInput(
              storage,
              keys,
              sources.priceId === null
                ? null
                : `${sources.priceId}/meter_price_h0`,
              config.salderingEnd,
              model,
              date,
              zone,
              false
            ),
          model,
          config,
          profile,
          devMinSocPct: values.minSocPct as number,
        });
      }
      // In place: the page may already hold this status (cached per run).
      this.state.tune = this.tune.view(cur, yesterday, {
        etaPct: Math.round(yard.etaD * 1000) / 10,
        measured: yard.measured,
      });
    } catch (error) {
      this.deps.error('Recalculation failed:', describeError(error));
    }
  }

  /** 0.4.27: one past day for `solar-replay.ts`, or null. */
  private async replayInput(
    storage: Storage,
    keys: EvalKeys,
    priceKey: string | null,
    salderingEnd: string,
    model: BatteryModel,
    date: string,
    zone: string,
    /** 0.5.6: false for the recalculation: a house without panels counts. */
    needSun = true
  ): Promise<ReplayInput | null> {
    const d = localDateStart(date, zone);
    if (d === null) return null;
    const next = nextLocalDayStart(d, zone);
    const after = nextLocalDayStart(next, zone);
    const countOf = (a: number, b: number): number => Math.round((b - a) / 900);
    const kept = forecastDays(
      storage.readContextFor([SHADOW_SOURCE], d, after, FORECAST_KEY),
      x => localDateStart(x, zone),
      x => (x === date ? countOf(d, next) : countOf(next, after))
    );
    const forecast = kept.get(date);
    if (forecast === undefined) return null;
    if (needSun && ![...forecast.roof, ...forecast.dc].some(w => w > 0)) {
      return null;
    }
    const worth = this.worth;
    const read = async (
      day: string,
      fromS: number,
      toS: number
    ): Promise<ReplayPrices | null> => {
      const p = await this.pricesFor(storage, day, fromS, toS, priceKey);
      if (p === null) return null;
      const ts = Array.from(
        { length: countOf(fromS, toS) },
        (_, i) => fromS + i * 900
      );
      return {
        buy: ts.map(t => p.at(t)),
        ...(day >= salderingEnd
          ? {
              sell: ts.map(t => worth.at(p.spotAt?.(t) ?? null, t * 1000)),
            }
          : {}),
      };
    };
    const prices = await read(date, d, next);
    if (prices === null) return null;
    const idx = (t: number): number => Math.floor((t - d) / 900);
    const day = collectDay(
      storage,
      keys,
      d,
      next,
      t => prices.buy[idx(t)] ?? null,
      (t, p) => prices.sell?.[idx(t)] ?? p,
      [],
      this.darkFn(),
      {
        ownW: model.ownW,
        floorPct: Math.max(model.reserveSoc ?? 0, model.minSoc) * 100,
      },
      this.roofMaxW(keys.learn)
    );
    if (day.socStart === null) return null;
    const nextDate = localDate(next, zone);
    const nextForecast = kept.get(nextDate);
    const nextPrices =
      nextForecast === undefined ? null : await read(nextDate, next, after);
    return {
      date,
      startS: d,
      quarters: countOf(d, next),
      qs: day.qs,
      socStartPct: day.socStart,
      prices,
      forecast,
      next:
        nextForecast === undefined || nextPrices === null
          ? null
          : { prices: nextPrices, forecast: nextForecast },
    };
  }

  /**
   * 0.4.27 (`strategies.ts`): what the last 7 complete days
   * would have cost with each strategy. At most one day per plan run; a day
   * is kept (context `ems:strat`) and done again only when a number it was
   * worked out with changed. Needs the meters and the prices of that day, no
   * shadow runs. Never throws: the plan stands without it.
   */
  private async compareStrategies(
    storage: Storage,
    keys: EvalKeys,
    priceKey: string | null,
    values: Record<string, number | string>,
    now: number,
    zone: string
  ): Promise<StrategyView | null> {
    try {
      const nowS = Math.floor(now / 1000);
      const todayS = localDayStart(nowS, zone);
      const config = plannerConfig(values);
      const model: BatteryModel = {
        ...config.battery,
        reserveSoc: config.noodSoc,
        coldC: values.coldC as number,
        coldW: values.coldW as number,
        // 0.5.5 (review): Sunpura's table, as the plan counts it.
        coldMap: coldModel(coldManual(values)),
        chgTop: config.chgTop ?? [],
      };
      const disW = Math.round(config.battery.pDisKw * 1000);
      // "Vermogen bij handelen", as a sale of the plan that steers
      // (no longer 800 W on a shared group). The default 800 W gives a day
      // kept on a shared group the key it had (trade-power.test.ts).
      const tradeW = tradeWatts(values.tradeW, disW, null);
      const shared = readGroupSettings(
        this.deps.settings().get(GROUP_KEY)
      ).shared;
      if (this.strat === null || this.strat.today !== todayS) {
        this.strat = {
          today: todayS,
          days: strategyRows(
            storage
              .readContextFor(
                [STRAT_SOURCE],
                todayS - (STRAT_KEEP_DAYS + 1) * 86400,
                nowS + 60,
                STRAT_KEY
              )
              .filter(r => r.ts >= this.sideSinceS)
          ),
          failed: new Map(),
          means: null,
        };
      }
      const { days, failed } = this.strat;
      // 0.6.9: as in evaluateDays: the charge counts at the price of the
      // next day; a day that counted it at another one is done again.
      const known = this.strat.means;
      if (known === null || now - known.at >= EVAL_EVERY_MS) {
        this.strat.means = {
          at: now,
          of: keptMeans(
            storage,
            todayS - (STRAT_KEEP_DAYS + 1) * 86400,
            todayS
          ),
        };
      }
      const means = this.strat.means!.of;
      // What a kWh fed back is worth after net metering, as in evaluateDays.
      const worth = this.worth;
      const socId = storage
        .listSignals()
        .find(x => x.key === `${keys.batteryId}/measure_battery`)?.id;
      const list: StrategyDay[] = [];
      // 0.5.6: the days beyond the card's 7, kept for "how close to
      // perfect?" (`perfect.ts`); the card itself stays as it was.
      const older: StrategyDay[] = [];
      let olderTodo = 0;
      // 0.4.28: what does not count and why; days of other settings.
      const missing: MissingDay[] = [];
      let redo = false;
      let todo = 0;
      let tried = !this.heavy.free();
      // The newest day first: it says most about now.
      let d = todayS;
      for (let k = 0; k < STRAT_KEEP_DAYS; k++) {
        const next = d;
        d = localDayStart(d - 43200, zone);
        const date = localDate(d, zone);
        const after = date >= config.salderingEnd;
        const key = strategyKey(
          model,
          config,
          tradeW,
          after ? worth.key : null,
          tradeMinOf(values.tradeMinEur) // 0.5.0
        );
        let day = days.get(date);
        const other = day !== undefined && day.key !== key;
        if (day !== undefined && (other || chargePriceStale(day, means))) {
          day = undefined;
        }
        const lastTry = failed.get(date)?.at;
        if (
          day === undefined &&
          !tried &&
          // Yesterday: once its last quarter is surely summed up.
          (k > 0 || nowS - todayS >= 20 * 60) &&
          (lastTry === undefined || now - lastTry >= STRAT_RETRY_MS)
        ) {
          tried = true;
          this.heavy.take();
          // Without the battery's charge of that day nothing to ask for.
          const charge =
            socId !== undefined &&
            storage.readAggregatesFor('quarter', [socId], d, next).length > 0;
          const prices = charge
            ? await this.pricesFor(storage, date, d, next, priceKey)
            : null;
          const c =
            prices === null
              ? null
              : collectDay(
                  storage,
                  keys,
                  d,
                  next,
                  prices.at,
                  (t, p) =>
                    after ? worth.at(prices.spotAt?.(t) ?? null, t * 1000) : p,
                  [],
                  this.darkFn(),
                  undefined,
                  this.roofMaxW(keys.learn)
                );
          if (c === null || c.qs.length === 0 || c.socStart === null) {
            failed.set(date, {
              at: now,
              day: strategyMissing(
                date,
                charge,
                prices !== null,
                c?.qs.length ?? 0,
                quartersOfDay(date, zone)
              ),
            });
          } else {
            // 0.5.7 (memory): with the means to give memory back: what
            // the plan run left behind goes first, so the plans of this
            // day do not come on top of it, and a pause after each of the
            // day's plans. The same numbers either way.
            await this.breathe();
            // 0.6.9: what the charge counts at, and what was not measured.
            const dayP =
              means.get(date) ??
              (await this.dayMean(storage, d, priceKey, zone));
            const worthOf: DayWorth = {
              ...(dayP === null ? {} : { dayP }),
              nextP:
                means.get(localDate(next, zone)) ??
                (await this.dayMean(storage, next, priceKey, zone)),
              gapSoc: c.gapSoc,
            };
            day =
              this.deps.breath === undefined
                ? strategyDay(
                    date,
                    c.qs,
                    c.socStart,
                    c.socEnd,
                    model,
                    config,
                    tradeW,
                    key,
                    tradeMinOf(values.tradeMinEur), // 0.5.0
                    worthOf
                  )
                : await strategyDaySteps(
                    () => this.breathe(),
                    date,
                    c.qs,
                    c.socStart,
                    c.socEnd,
                    model,
                    config,
                    tradeW,
                    key,
                    tradeMinOf(values.tradeMinEur),
                    worthOf
                  );
            days.set(date, day);
            // 0.4.28: worked out after all, so the old reason is no longer
            // true when a changed setting has the day done again.
            failed.delete(date);
            storage.writeContext([
              {
                ts: nowS,
                source: STRAT_SOURCE,
                key: STRAT_KEY,
                value: JSON.stringify(day),
              },
            ]);
          }
        }
        const no = failed.get(date);
        if (k >= STRAT_DAYS) {
          if (day !== undefined) older.push(day);
          else if (no === undefined) olderTodo++;
          continue;
        }
        if (day !== undefined) list.push(day);
        else if (no !== undefined) missing.push(no.day);
        else {
          todo++;
          redo ||= other;
        }
      }
      return strategyView(
        list,
        todo,
        Math.round(Math.max(model.minSoc, config.noodSoc) * 100),
        tradeW,
        {
          redo,
          failed: missing,
          quartersOf: date => quartersOfDay(date, zone),
          ownW: model.ownW,
          tradeWarn: shared && tradeW > TRADE_SHARED_SAFE_W,
          perfect: [...list, ...older],
          perfectTodo: todo + olderTodo,
        }
      );
    } catch (error) {
      this.deps.error('Strategies failed:', describeError(error));
      return this.state.strategies ?? null;
    }
  }

  /**
   * Import prices of a past local day, per quarter: the real prices kept
   * by price-log, else Homey Energie for that date (❓ whether Homey keeps
   * past days), else Power by the Hour's price as the recorder kept it.
   * 0.4.22: with the market price per quarter (`spotAt`) when
   * known, for the feed-in formula after net metering.
   */
  /**
   * P20 (first use): when the first plan is expected, for the page only.
   * Never throws: without it the page shows the wait without a time.
   */
  private waitFor(
    storage: Storage,
    keys: LearnKeys,
    now: number,
    zone: string,
    learnedAt: number
  ): ProfileWait | null {
    try {
      const nowS = Math.floor(now / 1000);
      const roofW = this.roofMaxW(keys);
      const count = quartersToday(storage, keys, nowS, zone, roofW);
      const before = localDayStart(nowS, zone) - 1;
      const need = LEARN_B_CONFIG.minCoverage;
      const at = firstPlanAt({
        nowMs: now,
        timeZone: zone,
        quartersToday: count,
        quartersYesterday: quartersToday(storage, keys, before, zone, roofW),
        need,
        learnedAtMs: learnedAt,
        learnEveryMs: LEARN_EVERY_MS,
        runEveryMs: RUN_EVERY_MS,
      });
      return { code: 'profile_wait', ...at, quartersToday: count, need };
    } catch {
      return null;
    }
  }

  private async pricesFor(
    storage: Storage,
    date: string,
    dayS: number,
    nextS: number,
    priceKey: string | null
  ): Promise<{
    at: (tS: number) => number | null;
    spotAt?: (tS: number) => number | null;
    source: string;
  } | null> {
    const kept = storage
      .readContextFor([PRICE_SOURCE], dayS - 3 * 86400, nextS, ACTUAL_LOG_KEY)
      .map(r => {
        try {
          return JSON.parse(r.value ?? '') as {
            date?: string;
            prices?: Array<number | null>;
            spots?: Array<number | null>;
          };
        } catch {
          return {};
        }
      })
      .filter(v => v.date === date && Array.isArray(v.prices))
      .pop();
    if (kept?.prices) {
      const list = kept.prices;
      const spots = Array.isArray(kept.spots) ? kept.spots : null;
      const idx = (t: number): number => Math.floor((t - dayS) / 900);
      return {
        at: t => list[idx(t)] ?? null,
        ...(spots ? { spotAt: (t: number) => spots[idx(t)] ?? null } : {}),
        source: 'Homey Energie (bewaard)',
      };
    }
    if (this.deps.energy) {
      try {
        const energy = this.deps.energy();
        const formula = await costFormulaOf(energy, this.noFormulaYet);
        const day = parseEnergyPrices(
          await energy.getDynamicElectricityPrices(date)
        );
        const slot = (t: number) =>
          day.slots.find(x => x.t <= t * 1000 && t * 1000 < x.t + x.lenMs);
        return {
          at: t => {
            const s = slot(t);
            return s ? importPrice(s.spot, formula) : null;
          },
          spotAt: t => slot(t)?.spot ?? null,
          source: 'Homey Energie',
        };
      } catch {
        // past days may not be kept by Homey: try the recorder
      }
    }
    if (priceKey !== null) {
      const signal = storage.listSignals().find(x => x.key === priceKey);
      if (signal) {
        const map = new Map<number, number>();
        for (const a of storage.readAggregatesFor(
          'quarter',
          [signal.id],
          dayS,
          nextS
        )) {
          if (a.n > 0 && a.mean !== null) map.set(a.ts, a.mean);
        }
        if (map.size > 0) {
          return {
            at: t => map.get(t) ?? null,
            source: 'Power by the Hour (opgenomen)',
          };
        }
      }
    }
    return null;
  }

  /**
   * Once a day, after 00:20 (as the script's snapshot): today's solar
   * forecast per quarter (raw, before the factor), to set against what the
   * panels gave.
   */
  /**
   * 0.4.15: where today's energy went (each run, the quarters
   * so far). 0.4.29: also keeps the finished days (`year-energy.ts`).
   * Never throws.
   */
  private energyViews(
    storage: Storage,
    sources: ShadowSources,
    roles: Roles | null,
    now: number,
    zone: string,
    dark: ((startS: number, endS: number) => boolean) | undefined
  ): EnergyTotals | null {
    const keys: YearEnergyKeys = {
      grid: sources.learnKeys.gridPower,
      pvAc: sources.learnKeys.pvAc,
      pvDc: (roles?.current.pv_dc ?? []).map(keyOf),
      batteryAc: sources.learnKeys.batteryAc,
      cells: `${sources.battery.id}/measure_power`,
      returned: sources.learnKeys.returned,
      consumed: sources.learnKeys.consumed,
    };
    const nowS = Math.floor(now / 1000);
    const todayS = localDayStart(nowS, zone);
    let today: EnergyTotals | null = null;
    try {
      // 0.4.29: with the grid by the meter's own counters.
      today = energyToday(
        storage,
        { ...keys, consumed: sources.learnKeys.consumed },
        todayS,
        nowS,
        dark
      );
      // 0.4.17: the plugs today, as "now" has them.
      const plugs = (this.state.appliances ?? []).filter(
        v => v.role !== 'off' && v.parent === null
      );
      if (plugs.length > 0) {
        const wh = plugEnergyWh(
          storage,
          plugs.map(p => `${p.id}/measure_power`),
          todayS,
          nowS
        );
        today = {
          ...today,
          flows: splitHouseByPlugs(
            today.flows,
            plugs.map(p => ({
              name: p.name,
              wh: wh.get(`${p.id}/measure_power`) ?? 0,
            }))
          ),
        };
      }
    } catch (error) {
      this.deps.error('Energy today failed:', describeError(error));
    }
    // 0.4.29: the finished days, kept for the year overview.
    const date = localTime(now, zone).date;
    if (this.energyKept !== date) {
      try {
        const n = fillEnergyDays(storage, keys, nowS, zone, dark);
        if (n !== null && n < ENERGY_PER_RUN) this.energyKept = date;
      } catch (error) {
        this.energyKept = date; // tomorrow again
        this.deps.error('Energy per day failed:', describeError(error));
      }
    }
    return today;
  }

  private storeForecast(
    storage: Storage,
    input: PlannerInput,
    plan: PlanResult,
    zone: string
  ): void {
    const L = localTime(input.nowMs, zone);
    if (this.forecastDay === L.date || L.hm < '00:20' || L.hm >= '01:00')
      return;
    const roof: number[] = [];
    const dc: number[] = [];
    for (let i = 0; i < plan.n; i++) {
      const t = plan.start + i * 900_000;
      if (localTime(t, zone).date !== L.date) continue;
      roof.push(Math.round(input.roofW[i]!));
      dc.push(Math.round(input.dcW[i]!));
    }
    storage.writeContext([
      {
        ts: Math.floor(input.nowMs / 1000),
        source: SHADOW_SOURCE,
        key: FORECAST_KEY,
        value: JSON.stringify({ date: L.date, from: plan.start, roof, dc }),
      },
    ]);
    this.forecastDay = L.date;
  }
}

/** 0.6.10: the sun expected of today as `storeForecast` kept it. */
function forecastOfDay(
  storage: Storage,
  dayS: number,
  nowMs: number,
  zone: string
): { from: number; w: number[] } | null {
  const { date } = localTime(nowMs, zone);
  let out: { from: number; w: number[] } | null = null;
  for (const r of storage.readContextFor(
    [SHADOW_SOURCE],
    dayS,
    Math.floor(nowMs / 1000) + 60,
    FORECAST_KEY
  )) {
    try {
      const f = JSON.parse(r.value ?? '') as {
        date?: string;
        from?: number;
        roof?: number[];
        dc?: number[];
      };
      if (f.date !== date || typeof f.from !== 'number') continue;
      out = {
        from: f.from,
        w: (f.roof ?? []).map((w, k) => w + (f.dc?.[k] ?? 0)),
      };
    } catch {
      // a broken row is skipped
    }
  }
  return out;
}

/** Shadow runs of a period, from the context table. */
export function shadowRuns(
  storage: Storage,
  fromS: number,
  toS: number
): ContextRow[] {
  return storage.readContextFor([SHADOW_SOURCE], fromS, toS, RUN_KEY);
}

/** 0.4.27: the settings of group Kou, for `cold.ts`. */
function coldManual(values: Record<string, number | string>): ColdManual {
  return {
    coldC: values.coldC as number,
    coldW: values.coldW as number,
    chargeW: values.chargeW as number,
    // 0.5.5: for Sunpura's table (`cell-map.ts`).
    ...coldBattery(values),
  };
}

/** 0.5.5: the battery's numbers Sunpura's table needs. */
function coldBattery(
  values: Record<string, number | string>
): Pick<ColdManual, 'capKwh' | 'etaC' | 'etaD' | 'dischargeW'> {
  const n = (k: string): number | undefined => {
    const v = Number(values[k]);
    return Number.isFinite(v) && v > 0 ? v : undefined;
  };
  const pct = (k: string): number | undefined => {
    const v = n(k);
    return v === undefined ? undefined : v / 100;
  };
  const out: Pick<ColdManual, 'capKwh' | 'etaC' | 'etaD' | 'dischargeW'> = {};
  const cap = n('capKwh');
  const etaC = pct('etaCPct');
  const etaD = pct('etaDPct');
  const dis = n('dischargeW');
  if (cap !== undefined) out.capKwh = cap;
  if (etaC !== undefined) out.etaC = etaC;
  if (etaD !== undefined) out.etaD = etaD;
  if (dis !== undefined) out.dischargeW = dis;
  return out;
}

/** 0.5.4: the chart notes of the plan; a failure gives none. */
function notesOf(i: Parameters<typeof planNotes>[0]): PlanNotes | null {
  try {
    return planNotes(i);
  } catch {
    return null;
  }
}

/** 0.7.0: the reasons in one sentence; a failure gives none. */
function becauseOf(i: ReasonInput): Array<Because | null> {
  try {
    return blockBecause(i);
  } catch {
    return [];
  }
}
