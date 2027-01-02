import { euroText } from './amount';
import type { GroupStart } from './group-start';
import { dayKind } from './holidays';
import { localTime } from './planner';
import { firstCapital, pick, type TextLang } from './text-lang';
import { usualWords, type Tell } from './wording';

/**
 * 0.4.7 (owner, 10-12 and 12-12): big consumers. From the smart plugs
 * the user records (tab Opnemen), the app learns per device what a run
 * ("beurt") is: how much energy, how long, and its shape per quarter. For
 * the devices that can wait (dishwasher, washing machine, dryer) it then
 * works out the cheapest start in the coming hours, on the price per
 * quarter and, after the end of net metering, on the expected solar
 * surplus. The other plugs only explain the house load.
 *
 * Read only: the app never switches a plug. Pure: no Homey, no
 * clock, no I/O; the shadow run (shadow.ts) feeds it.
 */

export const APPLIANCES_KEY = 'appliances';

/** shift: can wait for a better moment · fixed: only explains · off. */
export type ApplianceRole = 'shift' | 'fixed' | 'off';

export interface ApplianceSetting {
  role?: ApplianceRole;
  /** The plug this one sits behind (its use is in that one already). */
  parent?: string | null;
  /**
   * 0.5.7: the user hid this device (switched off for a long time, not
   * used): it leaves the lists, the counts and the advice of the page and
   * the widget. Only what is shown: the group guard, what sits behind
   * what and the plan read it as before. Stored only when true.
   */
  hidden?: true;
  /**
   * 0.5.7: no message "goed moment voor …" for this device, and not in
   * the start advice of the page and the widget. Stored only when true.
   * 0.5.8: the flow card "goed moment" does not fire for it either.
   */
  noAdvice?: true;
}

export interface ApplianceSettings {
  devices: Record<string, ApplianceSetting>;
}

const ROLES: readonly ApplianceRole[] = ['shift', 'fixed', 'off'];
const ID_RE = /^[A-Za-z0-9-]{1,64}$/;

/** Only well-formed entries; anything else is left out. */
export function readApplianceSettings(raw: unknown): ApplianceSettings {
  const out: ApplianceSettings = { devices: {} };
  if (typeof raw !== 'object' || raw === null) return out;
  const devices = (raw as { devices?: unknown }).devices;
  if (typeof devices !== 'object' || devices === null) return out;
  for (const [id, v] of Object.entries(devices as Record<string, unknown>)) {
    if (!ID_RE.test(id) || typeof v !== 'object' || v === null) continue;
    const { role, parent, hidden, noAdvice } = v as Record<string, unknown>;
    const entry: ApplianceSetting = {};
    if (typeof role === 'string' && (ROLES as string[]).includes(role)) {
      entry.role = role as ApplianceRole;
    }
    if (typeof parent === 'string' && ID_RE.test(parent) && parent !== id) {
      entry.parent = parent;
    }
    if (hidden === true) entry.hidden = true;
    if (noAdvice === true) entry.noAdvice = true;
    out.devices[id] = entry;
  }
  return out;
}

/** Homey device classes of machines that can wait for a better moment. */
const SHIFT_CLASSES = new Set([
  'dishwasher',
  'washer',
  'washer_and_dryer',
  'dryer',
  'tumble_dryer',
  'washingmachine',
]);

export function defaultRole(className: string | null): ApplianceRole {
  return className !== null && SHIFT_CLASSES.has(className) ? 'shift' : 'fixed';
}

export interface ApplianceSignal {
  id: number;
  key: string;
  deviceId: string;
  capability: string;
  deviceName: string;
}

export interface ApplianceDevice {
  id: string;
  name: string;
  className: string | null;
  signalId: number;
  role: ApplianceRole;
  parent: string | null;
}

/**
 * The recorded plugs with a power reading, without the devices that have a
 * role in the EMS (grid meter, solar, the battery and its socket).
 */
export function applianceDevices(
  signals: readonly ApplianceSignal[],
  classes: ReadonlyMap<string, string | null>,
  settings: ApplianceSettings,
  exclude: ReadonlySet<string>
): ApplianceDevice[] {
  const out: ApplianceDevice[] = [];
  const seen = new Set<string>();
  for (const s of signals) {
    if (s.capability !== 'measure_power') continue;
    if (exclude.has(s.deviceId) || seen.has(s.deviceId)) continue;
    if (s.deviceId === 'app' || !ID_RE.test(s.deviceId)) continue;
    seen.add(s.deviceId);
    const className = classes.get(s.deviceId) ?? null;
    const set = settings.devices[s.deviceId] ?? {};
    out.push({
      id: s.deviceId,
      name: s.deviceName,
      className,
      signalId: s.id,
      role: set.role ?? defaultRole(className),
      parent: set.parent ?? null,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'nl'));
}

// --- runs ---------------------------------------------------------------

export interface QuarterPower {
  /** Start of the quarter, epoch seconds. */
  ts: number;
  /** Mean power (W) over the minutes with a value; null when none. */
  mean: number | null;
}

export interface Run {
  /** Start of the first quarter, epoch seconds. */
  start: number;
  quarters: number;
  kwh: number;
  peakW: number;
  /** kWh per quarter, from the first to the last quarter of the run. */
  shape: number[];
  /** Still running at the end of the data (not used for learning). */
  open: boolean;
  /**
   * 0.4.27: missing data right before or after the run, so
   * only a piece of it was seen (the outage of 13-12): not learned.
   */
  cut?: true;
}

const Q_S = 900;
const r3 = (x: number): number => Math.round(x * 1000) / 1000;

/**
 * Runs in quarter means: a quarter is "on" from `onW`; a pause of at most
 * `maxGapQ` quarters (a washing machine soaking) stays one run. A missing
 * quarter (no data) ends a run, which is then marked `cut`, as is a run
 * that starts right after missing data. Runs under `minKwh` are dropped.
 */
export function detectRuns(
  qs: readonly QuarterPower[],
  onW = 10,
  maxGapQ = 2,
  minKwh = 0.05
): Run[] {
  const sorted = [...qs].sort((a, b) => a.ts - b.ts);
  const runs: Run[] = [];
  let cur: {
    start: number;
    shape: number[];
    peak: number;
    off: number;
    lastTs: number;
    cut: boolean;
  } | null = null;
  const close = (open: boolean, cut = false): void => {
    if (cur === null) return;
    const shape = cur.shape.slice(0, cur.shape.length - cur.off);
    const kwh = shape.reduce((s, x) => s + x, 0);
    if (kwh >= minKwh) {
      runs.push({
        start: cur.start,
        quarters: shape.length,
        kwh: r3(kwh),
        peakW: Math.round(cur.peak),
        shape: shape.map(r3),
        open,
        ...(cut || cur.cut ? { cut: true as const } : {}),
      });
    }
    cur = null;
  };
  let before: QuarterPower | null = null;
  for (const q of sorted) {
    const w = q.mean ?? 0;
    const known = q.mean !== null;
    const gap: boolean =
      before !== null && (before.mean === null || q.ts - before.ts !== Q_S);
    before = q;
    if (cur !== null && q.ts - cur.lastTs !== Q_S) close(false, true);
    const on = known && w >= onW;
    if (cur === null) {
      if (on) {
        cur = {
          start: q.ts,
          shape: [(w * 0.25) / 1000],
          peak: w,
          off: 0,
          lastTs: q.ts,
          cut: gap,
        };
      }
      continue;
    }
    if (!known) {
      close(false, true);
      continue;
    }
    cur.shape.push((w * 0.25) / 1000);
    cur.lastTs = q.ts;
    cur.peak = Math.max(cur.peak, w);
    if (on) cur.off = 0;
    else {
      cur.off += 1;
      if (cur.off > maxGapQ) close(false);
    }
  }
  close(true);
  return runs;
}

export interface ApplianceLearn {
  /** Completed runs seen. */
  n: number;
  /**
   * Median energy (kWh) and length (quarters) of a run. The length is the
   * number of quarters a run is on in, for the advice and the plan; how long
   * it takes is `runQ`.
   */
  kwh: number;
  quarters: number;
  /** 0.6.9: how long a run takes, in quarters, to show (`shownRunQ`). */
  runQ?: number;
  /** 0.6.9: the days with data the runs were seen in (whole, 1–28). */
  days?: number;
  /** The typical run, kWh per quarter (sums to `kwh`). */
  shape: number[];
  /**
   * The busiest quarter of a typical run (W, quarter mean). 0.4.28:
   * the middle value of the runs the shape is from; hour means from
   * Insights pulled it down (washing machine 1 546 W instead of 2 290 W).
   */
  peakW: number;
  /**
   * 0.4.28: no run in the app's own quarters yet, only hour means
   * from Insights: `peakW` is then no busiest quarter and is not shown.
   */
  hourly?: true;
  /**
   * 0.4.27: per quarter of the run the most it draws (W): the
   * highest quarter mean of the learned runs there and one quarter earlier
   * and later (heating shifts a little from run to run). The mean shape
   * smears the heating out: on 13-12 it left the battery 2 950 W while the
   * washing machine drew 2 295 W. For the cap on the group
   * (`group-plan.ts`); absent in views from before.
   */
  heatW?: number[];
  /**
   * 0.4.27: what the plug draws when still (W, `idlePower`), to tell a
   * machine waiting for its delayed start; absent with too little data.
   */
  idleW?: number;
  /** Runs per local start hour (0–23). */
  startHours: number[];
  /** Runs per week over the days with data. */
  perWeek: number;
  last: Run | null;
}

/**
 * 0.6.9: how long a run takes, in quarters, to show. A run that begins and
 * ends somewhere in a quarter is on in one quarter more than it lasts, so 45,
 * 60, 88 and 120 minutes were shown as 59, 74, 102 and 134 on average. With
 * only hour means from Insights it is an hour more. Not for the advice or the
 * plan: they need every quarter the machine draws power in.
 */
export const shownRunQ = (
  l: Pick<ApplianceLearn, 'quarters' | 'hourly'>
): number =>
  l.hourly ? Math.max(2, l.quarters - 4) : Math.max(1, l.quarters - 1);

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * 0.4.27: what a plug draws when the device is still (W): the
 * median of its quarter means below 10 W, from half a day of them on.
 */
export function idlePower(qs: readonly QuarterPower[]): number | null {
  const still = qs.flatMap(q =>
    q.mean !== null && q.mean < 10 ? [q.mean] : []
  );
  return still.length < 48 ? null : Math.round(median(still) * 10) / 10;
}

/**
 * What a typical run is, from the completed runs of `days` days (0.6.9: the
 * days with data).
 */
export function learnRuns(
  runs: readonly Run[],
  days: number,
  timeZone: string,
  /** 0.4.9: the runs to take length and shape from (fine data). */
  shapeFrom?: readonly Run[]
): ApplianceLearn | null {
  const whole = (r: Run): boolean => !r.open && r.cut !== true;
  const done = runs.filter(whole);
  if (done.length === 0) return null;
  const kwh = median(done.map(r => r.kwh));
  const forShape = (shapeFrom ?? done).filter(whole);
  const base = forShape.length > 0 ? forShape : done;
  const len = Math.max(1, Math.round(median(base.map(r => r.quarters))));
  const near = base.filter(r => Math.abs(r.quarters - len) <= 1);
  const use = near.length > 0 ? near : base;
  const shape = Array<number>(len).fill(0);
  for (const r of use) {
    for (let i = 0; i < len; i++) shape[i]! += (r.shape[i] ?? 0) / use.length;
  }
  const sum = shape.reduce((s, x) => s + x, 0);
  const scaled = shape.map(x => r3(sum > 0 ? (x / sum) * kwh : kwh / len));
  const heatW = shape.map((_, j) =>
    Math.round(
      4000 *
        Math.max(
          ...use.flatMap(r => [j - 1, j, j + 1].map(k => r.shape[k] ?? 0))
        )
    )
  );
  const startHours = Array<number>(24).fill(0);
  for (const r of done) {
    const hm = localTime(r.start * 1000, timeZone).hm;
    startHours[Number(hm.slice(0, 2))]! += 1;
  }
  return {
    n: done.length,
    kwh: r3(kwh),
    quarters: len,
    shape: scaled,
    peakW: Math.round(median(use.map(r => r.peakW))),
    heatW,
    startHours,
    perWeek: Math.round((done.length / Math.max(1, days)) * 7 * 10) / 10,
    last: runs.length > 0 ? runs[runs.length - 1]! : null,
  };
}

/**
 * Mean kWh per local hour (werkdag / weekend) of a plug that only
 * explains the house load, over the days with data. 0.4.29: a
 * holiday is a weekend day.
 */
export interface HourUse {
  werkdag: number[];
  weekend: number[];
}

export function hourlyUse(
  qs: readonly QuarterPower[],
  timeZone: string
): HourUse {
  const sum = {
    werkdag: Array<number>(24).fill(0),
    weekend: Array<number>(24).fill(0),
  };
  const days = { werkdag: new Set<string>(), weekend: new Set<string>() };
  for (const q of qs) {
    if (q.mean === null) continue;
    const L = localTime(q.ts * 1000, timeZone);
    const kind = dayKind(L, timeZone);
    sum[kind][Math.floor(L.slot / 4)]! += (q.mean * 0.25) / 1000;
    days[kind].add(L.date);
  }
  const avg = (xs: number[], n: number): number[] =>
    xs.map(x => r3(n > 0 ? x / n : 0));
  return {
    werkdag: avg(sum.werkdag, days.werkdag.size),
    weekend: avg(sum.weekend, days.weekend.size),
  };
}

// --- advice -------------------------------------------------------------

export interface StartOptions {
  /** Expected solar surplus per quarter (kWh), same index as prices. */
  surplusKwh?: readonly number[];
  /** What surplus power is worth per quarter (€/kWh) when exported. */
  exportPrice?: readonly number[];
  /** Latest start (quarters from now); default 95 (the coming 24 hours). */
  horizonQ?: number;
  /**
   * 0.4.27: only these starts count (not next to another
   * machine on the same group); null when none is left.
   */
  allowed?: (startQ: number) => boolean;
}

export interface StartAdvice {
  /** Quarters from the current quarter (0 = now). */
  startQ: number;
  cost: number;
  nowCost: number;
  /** nowCost − cost: what waiting for the best start saves. */
  saving: number;
  /** Most expensive start in the window, for the widget. */
  worstCost: number;
  /** Starting now costs at most € 0,02 or 5 % more than the best. */
  goodNow: boolean;
}

/**
 * The cheapest start for a run of `shape` (kWh per quarter) in the price
 * list (index 0 = the current quarter). Solar surplus, when given, is
 * valued at the export price instead of the import price (before the end
 * of net metering both are the same, so the sun changes nothing then).
 */
export function bestStart(
  shape: readonly number[],
  prices: readonly number[],
  opt: StartOptions = {}
): StartAdvice | null {
  const len = shape.length;
  if (len === 0) return null;
  const last = Math.min(opt.horizonQ ?? 95, prices.length - len);
  if (last < 0) return null;
  const costAt = (s: number): number => {
    let c = 0;
    for (let k = 0; k < len; k++) {
      const p = prices[s + k]!;
      const e = shape[k]!;
      const sun = Math.min(e, Math.max(0, opt.surplusKwh?.[s + k] ?? 0));
      const exp = opt.exportPrice?.[s + k] ?? p;
      c += e * p - sun * (p - exp);
    }
    return c;
  };
  const ok = opt.allowed ?? ((): boolean => true);
  let best = ok(0) ? 0 : -1;
  let bestCost = best === 0 ? costAt(0) : Infinity;
  let worst = costAt(0);
  for (let s = 1; s <= last; s++) {
    const c = costAt(s);
    if (c < bestCost - 1e-9 && ok(s)) {
      best = s;
      bestCost = c;
    }
    worst = Math.max(worst, c);
  }
  if (best < 0) return null;
  const nowCost = costAt(0);
  const saving = nowCost - bestCost;
  const r = (x: number): number => Math.round(x * 1000) / 1000;
  return {
    startQ: best,
    cost: r(bestCost),
    nowCost: r(nowCost),
    saving: r(saving),
    worstCost: r(worst),
    goodNow: saving <= 0.02 || saving <= 0.05 * Math.max(bestCost, 0.01),
  };
}

export interface ApplianceView {
  id: string;
  name: string;
  role: ApplianceRole;
  parent: string | null;
  className: string | null;
  learn: ApplianceLearn | null;
  /**
   * For 'shift' devices with a learned run and prices. 0.4.18: pricesEndMs
   * = the end of the last known price (today only, or tomorrow too).
   */
  advice:
    | (StartAdvice & { startMs: number; endMs: number; pricesEndMs?: number })
    | null;
  /** For 'fixed' devices: mean kWh per hour (werkdag / weekend). */
  hours: HourUse | null;
  /**
   * 0.4.27: what else runs on the group of the battery in the
   * fuse box at the advised start (`group-start.ts`); absent when nothing.
   */
  group?: GroupStart | null;
}

/**
 * 0.4.18: a moment in words: "vanmiddag 15:15", "vanavond
 * 19:00", "vannacht 03:30" (the coming night; before noon "komende nacht"),
 * "morgenochtend 07:15", "morgenmiddag 13:15", "morgenavond 19:00".
 * 0.4.27: for the widgets in English too ("tonight 03:30").
 */
export function whenText(
  ms: number,
  nowMs: number,
  timeZone: string,
  lang: TextLang = 'nl'
): string {
  const t = localTime(ms, timeZone);
  const n = localTime(nowMs, timeZone);
  const h = Math.floor(t.slot / 4);
  const nh = Math.floor(n.slot / 4);
  if (lang === 'en') {
    const tomorrowEn = localTime(nowMs + 24 * 3_600_000, timeZone).date;
    if (t.date !== n.date && t.date !== tomorrowEn) return t.hm;
    return `${dayPartEn(t.date === n.date, h, nh)} ${t.hm}`;
  }
  if (t.date === n.date) {
    const part =
      h < 6
        ? 'vannacht'
        : h < 12
          ? 'vanochtend'
          : h < 18
            ? 'vanmiddag'
            : 'vanavond';
    return `${part} ${t.hm}`;
  }
  const tomorrow = localTime(nowMs + 24 * 3_600_000, timeZone).date;
  if (t.date === tomorrow) {
    if (h < 6) return `${nh >= 12 ? 'vannacht' : 'komende nacht'} ${t.hm}`;
    const part =
      h < 12 ? 'morgenochtend' : h < 18 ? 'morgenmiddag' : 'morgenavond';
    return `${part} ${t.hm}`;
  }
  return t.hm;
}

/**
 * 0.4.27: the same parts of the day in English; h = the hour of the
 * moment, nowH = the hour now. In the small hours of today it is still
 * "tonight"; from the morning on the next night is "the coming night".
 */
function dayPartEn(today: boolean, h: number, nowH: number): string {
  if (h < 6) return today || nowH >= 12 ? 'tonight' : 'the coming night';
  const part = h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening';
  return `${today ? 'this' : 'tomorrow'} ${part}`;
}

/**
 * 0.4.28: what waiting for the best start saves, as the reader sees
 * it: the difference between the two amounts in whole cents; 0 when they
 * look the same.
 */
export const shownSaving = (a: Pick<StartAdvice, 'cost' | 'nowCost'>): number =>
  Math.max(
    0,
    Math.round((Number(a.nowCost.toFixed(2)) - Number(a.cost.toFixed(2))) * 100)
  ) / 100;

/**
 * 0.7.7 (M184): for the flow card of a good moment: what a run now saves
 * against the dearest start of the coming hours, in whole cents. What waiting
 * saves is always 0 there, for the card starts when waiting saves nothing.
 */
export const savingOnDearest = (
  a: Pick<StartAdvice, 'nowCost' | 'worstCost'>
): number =>
  Math.max(0, Math.round(a.worstCost * 100) - Math.round(a.nowCost * 100)) /
  100;

/**
 * 0.4.18 (owner, 13-12: "nu" after the cheapest moment of the day has
 * passed): with "now is a good moment", until when that holds: "de rest
 * van vandaag wordt het niet goedkoper; de prijzen van morgen komen in de
 * middag" while tomorrow's prices are not known, else "tot morgenmiddag
 * 13:00 wordt het niet goedkoper". Null without the end of the prices.
 * 0.4.28: a run of a few cents is nearly always a good moment, also
 * when later is a third cheaper (€ 0,06 against € 0,04): then what waiting
 * saves at most, not that it will not get cheaper.
 */
export function goodNowNote(
  v: ApplianceView,
  nowMs: number,
  timeZone: string,
  lang: TextLang = 'nl'
): string | null {
  const a = v.advice;
  if (a === null || !a.goodNow || a.pricesEndMs === undefined) return null;
  const endDate = localTime(a.pricesEndMs - 1, timeZone).date;
  const today = endDate === localTime(nowMs, timeZone).date;
  const saves = shownSaving(a);
  if (saves > 0) {
    if (lang === 'en') {
      return (
        `Waiting saves at most € ${saves.toFixed(2)} per run` +
        (today
          ? ' today; tomorrow’s prices arrive in the afternoon, then the app works it out again.'
          : '.')
      );
    }
    return today
      ? `Wachten scheelt vandaag hooguit ${eurText(saves)} per beurt; de prijzen van morgen komen in de middag, dan rekent de app opnieuw.`
      : `Wachten scheelt hooguit ${eurText(saves)} per beurt.`;
  }
  if (today) {
    if (lang === 'en') {
      return 'It will not get cheaper for the rest of today; tomorrow’s prices arrive in the afternoon, then the app works it out again.';
    }
    return 'De rest van vandaag wordt het niet goedkoper; de prijzen van morgen komen in de middag, dan rekent de app opnieuw.';
  }
  const horizon = Math.min(a.pricesEndMs, nowMs + 24 * 3_600_000);
  const until = whenText(horizon, nowMs, timeZone, lang);
  return lang === 'en'
    ? `It will not get cheaper until ${until}.`
    : `Tot ${until} wordt het niet goedkoper.`;
}

/** "€ 0,21", in English "€ 0.21". */
export const eurText = (v: number, lang: TextLang = 'nl'): string =>
  euroText(v, 2, lang);

/**
 * The text when the cheapest start of the coming hours begins, e.g.
 * "Goed moment voor Vaatwasser: nu starten kost ± € 0,28 per beurt (klaar
 * ± 14:45). Op het duurste moment …". The caller puts the head before it.
 * Only for the flow card; the message comes ahead (`appliance-ahead.ts`).
 */
export function goodMomentText(
  v: ApplianceView,
  timeZone: string,
  lang: TextLang = 'nl',
  tell: Tell = usualWords
): string {
  const a = v.advice;
  const { name } = v;
  if (a === null || v.learn === null) {
    const usual = pick(
      lang,
      `Nu is een goed moment om ${v.name} te starten.`,
      `Now is a good moment to start ${v.name}.`,
      `${v.name}, je moment is daar! De komende uren wordt het niet goedkoper dan nu. ⏰`,
      `${v.name}, this is your moment! It will not get any cheaper than now in the coming hours. ⏰`
    );
    return firstCapital(tell('advice.now_plain', lang, usual, { name }));
  }
  const cost = eurText(a.cost, lang);
  const worst = eurText(a.worstCost, lang);
  const hm = localTime(a.endMs, timeZone).hm;
  if (Number(a.cost.toFixed(2)) < 0) {
    // A price below zero: "costs ± −€ 0,10" is money that comes in.
    const gain = eurText(-a.cost, lang);
    const dear = Number(a.worstCost.toFixed(2)) > 0;
    const usual = pick(
      lang,
      `Goed moment voor ${v.name}: nu starten levert ± ${gain} per beurt op (klaar ± ${hm}).${dear ? ` Op het duurste moment van de komende uren kost dat ${worst}.` : ''}`,
      `Good moment for ${v.name}: starting now earns you ± ${gain} per run (done ± ${hm}).${dear ? ` At the most expensive moment of the coming hours it costs ${worst}.` : ''}`,
      `${v.name}, je moment is daar! Nu starten levert je zelfs ± ${gain} per beurt op (klaar ± ${hm})${dear ? `; op het duurste moment van de komende uren ben je ${worst} kwijt` : ''}. ⏰`,
      `${v.name}, this is your moment! Starting now even earns you ± ${gain} per run (done ± ${hm})${dear ? `; at the most expensive moment of the coming hours it sets you back ${worst}` : ''}. ⏰`
    );
    const later = pick(
      lang,
      `. Op het duurste moment van de komende uren kost dat ${worst}`,
      `. At the most expensive moment of the coming hours it costs ${worst}`,
      `; op het duurste moment van de komende uren ben je ${worst} kwijt`,
      `; at the most expensive moment of the coming hours it sets you back ${worst}`
    );
    const values = { name, gain, hm, dear: dear ? later : '' };
    return firstCapital(tell('advice.now_gain', lang, usual, values));
  }
  const usual = pick(
    lang,
    `Goed moment voor ${v.name}: nu starten kost ± ${cost} per beurt (klaar ± ${hm}). Op het duurste moment van de komende uren is dat ${worst}.`,
    `Good moment for ${v.name}: starting now costs ± ${cost} per run (done ± ${hm}). At the most expensive moment of the coming hours that is ${worst}.`,
    `${v.name}, je moment is daar! Nu starten kost ± ${cost} per beurt (klaar ± ${hm}); op het duurste moment van de komende uren ben je ${worst} kwijt. ⏰`,
    `${v.name}, this is your moment! Starting now costs ± ${cost} per run (done ± ${hm}); at the most expensive moment of the coming hours it sets you back ${worst}. ⏰`
  );
  return firstCapital(
    tell('advice.now', lang, usual, { name, cost, hm, worst })
  );
}

/**
 * One line of advice in words, e.g. "Vaatwasser: beste start 13:15
 * (klaar ± 14:45), € 0,41 tegen € 0,62 nu: € 0,21 goedkoper".
 */
export function adviceText(
  v: ApplianceView,
  timeZone: string,
  nowMs?: number,
  lang: TextLang = 'nl'
): string | null {
  const a = v.advice;
  if (a === null) return null;
  const hm = (ms: number): string => localTime(ms, timeZone).hm;
  if (lang === 'en') {
    // 0.6.0: the same line in English, for tab Devices.
    const eur = (x: number): string => eurText(x, 'en');
    if (a.goodNow) {
      const note =
        nowMs === undefined ? null : goodNowNote(v, nowMs, timeZone, 'en');
      const head =
        shownSaving(a) > 0 ? 'starting now is fine' : 'now is a good moment';
      return (
        `${v.name}: ${head} (${eur(a.nowCost)} per run; at the cheapest moment of the coming hours ${eur(a.cost)} per run).` +
        (note ? ` ${note}` : '')
      );
    }
    const delay =
      nowMs === undefined || a.startMs - nowMs < 15 * 60_000
        ? ''
        : ` Delayed start on the device: start in ${durText(a.startMs - nowMs, 'en')} (or ready in ${durText(a.endMs - nowMs, 'en')}).`;
    return (
      `${v.name}: best start ${nowMs === undefined ? hm(a.startMs) : whenText(a.startMs, nowMs, timeZone, 'en')} (done ± ${hm(a.endMs)}), ` +
      `${eur(a.cost)} per run against ${eur(a.nowCost)} if you start now: ${eur(shownSaving(a))} cheaper.` +
      delay
    );
  }
  if (a.goodNow) {
    const note = nowMs === undefined ? null : goodNowNote(v, nowMs, timeZone);
    // 0.4.28: "a good moment" only when later is not cheaper.
    const head =
      shownSaving(a) > 0 ? 'nu starten kan gewoon' : 'nu is een goed moment';
    return (
      `${v.name}: ${head} (${eurText(a.nowCost)} per beurt; op het goedkoopste moment van de komende uren ${eurText(a.cost)} per beurt).` +
      (note ? ` ${note}` : '')
    );
  }
  // 0.4.17: the app switches no plug; the machine's own
  // delayed start does it: "start in …" or "ready in …".
  const delay =
    nowMs === undefined || a.startMs - nowMs < 15 * 60_000
      ? ''
      : ` Uitgestelde start op het apparaat: start over ${durText(a.startMs - nowMs)} (of klaar over ${durText(a.endMs - nowMs)}).`;
  return (
    `${v.name}: beste start ${nowMs === undefined ? hm(a.startMs) : whenText(a.startMs, nowMs, timeZone)} (klaar ± ${hm(a.endMs)}), ` +
    // 0.4.28: the difference of the two amounts as shown, not its own rounding.
    `${eurText(a.cost)} per beurt tegen ${eurText(a.nowCost)} als je nu start: ${eurText(shownSaving(a))} goedkoper.` +
    delay
  );
}

/** "2 u", "3 u 30 min", "45 min" (rounded to 5 minutes). */
export function durText(ms: number, lang: TextLang = 'nl'): string {
  const min = Math.max(5, Math.round(ms / 300_000) * 5);
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m} min`;
  const u = lang === 'en' ? 'h' : 'u';
  return m === 0 ? `${h} ${u}` : `${h} ${u} ${m} min`;
}
