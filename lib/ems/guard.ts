import type { ExecState } from './exec';
import { NEAR_FULL_SOC, nearFullNow } from './near-full';
import { localTime } from './planner';
import { protectStep, type ProtectCharge } from './protect';

/**
 * The guard (phase C, 0.3.9): a port of the EMS script ems-guard
 * v2.3 (the owner's earlier Homey script, flow "EMS · Terugval", every 5 minutes),
 * which stays the source of truth. It says whether the battery must fall
 * back to self-consumption (`trip`): only when the battery is under Homey
 * control and there is a problem.
 *
 * Always: the plan the steering uses is missing, older than 15 min or safe;
 * the battery cannot be read or its data are older than 120 s.
 * Only while the steering is live and the main switch on:
 *  - trip: the steering has not run for 15 min; Homey control while the
 *    steering wants device, ≥ 8 min; the socket differs more than 150 W
 *    from setpoint + 38 W, ≥ 8 min (not from 97 %; while charging only when
 *    it charges more, or does not follow at all, v2.2);
 *  - warn: device while the steering wants Homey control, ≥ 8 min; it
 *    charges less than the setpoint but the right way (the cold ceiling),
 *    once a day; zero on the meter does not work in device, ≥ 10 min.
 * "≥ N min": seen at every check since N minutes (start time kept in
 * `since`). At most one warning an hour.
 *
 * Not ported: reading the devices and the timeline/push itself (the text is
 * returned). Pure: no Homey, no clock, no I/O.
 *
 * 0.4.27, beside the script (which never discharges at a power): a battery
 * that gives less than a discharge setpoint asks, but does give, is a
 * warning once a day, as charging too little is; and `disMaxW` is what the
 * battery can give at most (without it the script's 1 100 W).
 *
 * 0.5.5, beside the script, with `protect` (Live passes it): below 8 % the
 * battery charges from the grid by itself (the maker, 18-12; protect.ts).
 * Charging more than asked during such a charge is no deviation. Such a
 * charge ends as protectStep says: the charge stops, reaches
 * PROTECT_END_PCT, lasts PROTECT_MAX_MS, or the app asks to charge itself.
 *
 * 0.6.8, also with `protect`: a nearly empty battery that takes less than
 * 300 W starts slowly, for at most SLOW_MAX_MIN in a row; then it is a
 * battery that does not follow. The start of that hour is one of the times in
 * `since`: kept as long as the others, in memory, so a restart of the app
 * starts all of them again.
 *
 * 0.6.8, for Live after the battery was out of reach: `guardAfterAway` leaves
 * that time out of the times in `since`, and `back` lets protect.ts know a
 * protection charge whose begin the app missed. During such a charge the
 * warning "zero on the meter does not work" is not given either.
 *
 * 0.6.9, with `nearFull` (Live passes it; owner, 23-12-2026: "echt vol moet
 * ook echt vol zijn"): from NEAR_FULL_SOC on a battery that takes little or
 * nothing while it is asked to charge is no deviation. It may pause to
 * balance its cells and then go on to a real 100 %, so the order stays. One
 * that delivers is still a deviation (not what its own panels give). Once it
 * was seen there it stays nearly full (`top`, near-full.ts), also when the %
 * falls back or is not known, and over a rest of the app itself.
 *
 * 0.6.9, beside the script: `chgMaxW` (Live passes it) is what the battery
 * can take at most, and with it that warning asks for no charging from
 * NOM_FULL on: there a battery takes in less and less, and a full one in the
 * sun does what it should. `timeZone` is Homey's, for the times in the text.
 */

export const GUARD_SCRIPT_VERSION = '2.3';

const PLAN_MAX_MIN = 15;
const DATA_MAX_S = 120;
const EXEC_MAX_MIN = 15;
const WARN_EVERY_MIN = 60;
const HOLD_MIN = 8;
const NOM_MIN = 10;
const DEV_W = 150;
const CHG_W = 100;
const FOLLOW_W = 300;
const OWN_W = 38;
const NOM_W = 300;
/** 0.6.9: from this charge (%) on, a surplus to the grid is no fault. */
const NOM_FULL = 96;
const SOC_FULL = 97;
export { NEAR_FULL_SOC };
const MAX_DIS_W = 1100;
const MAX_CHG_W = 2400;
const ACC_W = 100;
/**
 * 0.6.8: a nearly empty battery may start slowly, but not for longer than
 * this. On 23-12-2026 a battery at 0 % had a fault that its own answers did
 * not show; such a battery must not keep Live asking all night.
 */
export const SLOW_MAX_MIN = 60;
/** Up to this charge (%) a battery counts as nearly empty. */
const SLOW_SOC = 10;

/** What the guard keeps between checks (the script's global `ems.guard`). */
export interface GuardState {
  since?: Record<string, number>;
  lastWarn?: number;
  capDay?: string;
  /** 0.4.27: the day of the last warning "gives less than asked". */
  disDay?: string;
  /** 0.5.5: the battery's own protection charge in progress (protect.ts). */
  prot?: ProtectCharge;
  /** 0.6.9: 1 = the battery was nearly full (`near-full.ts`). */
  top?: 1;
}

export interface GuardInput {
  nowMs: number;
  /** The steering's state (`ems.exec.state`), or null. */
  exec: ExecState | null;
  /** The plan the steering uses, or null when missing. */
  plan: {
    createdMs: number | null;
    safe: boolean;
    reason: string | null;
  } | null;
  /** null: the battery cannot be read. */
  battery: {
    mode: string | null;
    soc: number | null;
    dataAgeS: number | null;
  } | null;
  emsOn: boolean;
  p1W: number | null;
  socketW: number | null;
  /**
   * Check how the battery follows (mode, socket, meter; default true). On
   * paper the app passes false: the real battery follows another steering
   * (the AI of the battery, an app, flows), not the app.
   */
  checkBattery?: boolean;
  /** 0.4.27: the most the battery can give (W); default the script's. */
  disMaxW?: number;
  /** 0.6.9: the most the battery can take in (W); default the script's. */
  chgMaxW?: number;
  /** 0.6.9: Homey's time zone; default the script's. */
  timeZone?: string;
  /**
   * 0.5.5: know the battery's own protection charge below 8 % (default
   * false: as the script).
   */
  protect?: boolean;
  /** 0.6.8, with `protect`: the battery was away until shortly before. */
  back?: boolean;
  /**
   * 0.6.9: a battery that is nearly full may take less than asked, or
   * nothing (default false: as the script).
   */
  nearFull?: boolean;
  /**
   * 0.6.9, with `nearFull`: its own panels (W); what they give is no fault.
   * 0.7.2: nor is it while the battery has to hold: at its own upper limit it
   * passes that sun on to the house, and its cells keep what they have.
   */
  pvW?: number | null;
  /**
   * 0.6.9: the charge asked now is the small one for an empty battery
   * (`empty-charge.ts`): taking less, nothing or more (its own protection) is
   * no deviation. Delivering is. A battery that takes nothing is looked at
   * there: that ends the charge, not Live.
   */
  anyCharge?: boolean;
  /**
   * 0.7.1: it was empty, is not really charged since and gave nothing since
   * (`mayRest` of battery-watch.ts): then "zero on the meter does not work"
   * says nothing about its meter. Unless it says itself that its control is
   * off (below): that is worth telling.
   */
  mayRest?: boolean;
  /** 0.6.9: the battery itself says that its own control is off. */
  controlOff?: boolean;
}

export interface GuardResult {
  problems: string[];
  warnings: string[];
  /** Fall back to self-consumption now. */
  trip: boolean;
  live: boolean;
  src: string;
  /** The timeline text the script would send, or null. */
  text: string | null;
  state: GuardState;
  /** 0.5.5 (with `protect`): the battery's own protection charge runs. */
  protect?: boolean;
}

const ZONE = 'Europe/Amsterdam';
const numOr = (v: number | null | undefined): number =>
  v === null || v === undefined ? NaN : Number(v);

export function guardCheck(
  input: GuardInput,
  prev: GuardState | null
): GuardResult {
  const now = input.nowMs;
  const problems: string[] = [];
  const warnings: string[] = [];
  const zone = input.timeZone ?? ZONE;
  const today = localTime(now, zone).date;
  const hm = (t: number): string => localTime(t, zone).hm;

  const exec = input.exec;
  const src = exec && (exec.src === 'A' || exec.src === 'B') ? exec.src : 'A';
  const plan = input.plan;
  if (!plan || plan.createdMs === null) {
    problems.push(`er is geen EMS-plan (${src})`);
  } else {
    const ageMin = Math.round((now - plan.createdMs) / 60000);
    if (ageMin > PLAN_MAX_MIN) {
      problems.push(`het plan (${src}) is ${ageMin} min oud`);
    }
    if (plan.safe) {
      problems.push(
        `het plan (${src}) staat in de veilige stand (${plan.reason || 'reden onbekend'})`
      );
    }
  }

  let mode: string | null = null;
  let soc = NaN;
  const bat = input.battery;
  if (!bat) problems.push('de accu is niet uit te lezen');
  else {
    mode = bat.mode;
    soc = numOr(bat.soc);
    const ageS = bat.dataAgeS;
    if (ageS === null || ageS > DATA_MAX_S) {
      problems.push(
        `de accu-gegevens zijn ${ageS === null ? 'onbekend' : `${ageS} s`} oud`
      );
    }
  }
  const emsOn = input.emsOn;
  const p1 = numOr(input.p1W);
  const sock = numOr(input.socketW);
  const live = emsOn && !!(exec && exec.live === true);
  const prot = guardProtect(input, prev, soc, sock);
  let capTxt: string | null = null;
  let disTxt: string | null = null;
  const disMaxW = input.disMaxW ?? MAX_DIS_W;
  const chgMaxW = input.chgMaxW ?? MAX_CHG_W;
  const nomFull = input.chgMaxW !== undefined && soc >= NOM_FULL;

  const state: GuardState = { ...(prev ?? {}) };
  const since: Record<string, number> = { ...(prev?.since ?? {}) };
  const held = (key: string, cond: boolean, minutes: number): boolean => {
    if (!cond) {
      delete since[key];
      return false;
    }
    if (!since[key]) since[key] = now;
    return now - since[key]! >= minutes * 60000;
  };
  const fmtSince = (key: string): string =>
    since[key] ? ` (sinds ${hm(since[key]!)})` : '';
  const nomText = (): string => {
    const socTxt = Number.isFinite(soc) ? ` (${Math.round(soc)} %)` : '';
    const imp = p1 > 0;
    const head = imp
      ? `nul op de meter werkt niet. Het huis haalt ${Math.round(p1)} W uit het net, terwijl de accu${socTxt} had kunnen bijspringen`
      : `nul op de meter werkt niet. Het huis levert ${Math.round(-p1)} W terug, terwijl de accu${socTxt} dat had kunnen opvangen`;
    const self =
      imp && sock > ACC_W
        ? `de accu laadde zelf ${Math.round(sock)} W`
        : !imp && sock < -ACC_W
          ? `de accu leverde zelf ${Math.round(-sock)} W`
          : null;
    if (input.controlOff === true) {
      return `${head}; ${self ?? 'de accu deed niets'}${fmtSince('nom')}. Homey stuurde op dat moment niet (de accu stond op zelfconsumptie): de eigen regeling van de accu staat uit.`;
    }
    if (self) {
      return (
        `${head}; ${self}${fmtSince('nom')}. Homey stuurde op dat moment niet (de accu stond op zelfconsumptie), dus de oorzaak ligt buiten de EMS: ` +
        'een eigen laad- of ontlaadactie van de accu, de Sunpura-app of de Sunpura-cloud?'
      );
    }
    const doing =
      sock > ACC_W
        ? `de accu laadde ${Math.round(sock)} W`
        : sock < -ACC_W
          ? `de accu leverde ${Math.round(-sock)} W`
          : 'de accu deed niets';
    return (
      `${head}; ${doing}${fmtSince('nom')}. Homey stuurde op dat moment niet (de accu stond op zelfconsumptie): de accu volgt de meter niet. ` +
      'Controleer de P1-koppeling van de accu en de Sunpura-app.'
    );
  };
  const endDot = (s: string): string => (/[.?!]$/.test(s) ? s : `${s}.`);

  // 0.6.9: asked to charge, and nearly full: then it may pause.
  const asksCharge = live && exec?.mode === 'homey' && Number(exec.sp) > 0;
  const top =
    input.nearFull === true &&
    nearFullNow(prev?.top === 1, {
      soc,
      rests: live && exec?.mode === 'homey' && Number(exec.sp) >= 0,
      socketW: input.socketW,
      pvW: input.pvW ?? null,
    });
  if (top) state.top = 1;
  else delete state.top;
  const nearFull = top && asksCharge;
  const anyCharge = input.anyCharge === true && asksCharge;

  if (live && exec) {
    const execAge = exec.t
      ? Math.round((now - Date.parse(exec.t)) / 60000)
      : null;
    if (execAge === null || execAge > EXEC_MAX_MIN) {
      problems.push(
        `Flow 3 (ems-exec) heeft ${execAge === null ? 'onbekend lang' : `${execAge} min`} niet gedraaid`
      );
    }
    if (input.checkBattery !== false) {
      if (held('mm', mode === 'homey' && exec.mode === 'device', HOLD_MIN)) {
        problems.push(
          `de accu staat op Homey control terwijl Flow 3 device wil${fmtSince('mm')}`
        );
      }
      const exp = Number(exec.sp) + OWN_W;
      const steer =
        mode === 'homey' &&
        exec.mode === 'homey' &&
        Number.isFinite(sock) &&
        !(soc >= SOC_FULL);
      // 0.6.8: less than that, but something: a nearly empty battery that
      // starts slowly. Its hour goes on while it takes nothing at all for a
      // moment, or its plug gives no value; it ends when it follows, has some
      // charge, or is no longer asked to charge.
      const follows = Math.min(FOLLOW_W, Number(exec.sp) / 2);
      const nearlyEmpty =
        input.protect === true && !(soc > SLOW_SOC) && !nearFull && !anyCharge;
      const slow =
        steer &&
        nearlyEmpty &&
        Number(exec.sp) >= CHG_W &&
        sock > OWN_W + 20 &&
        sock < follows &&
        sock < exp - DEV_W;
      if (
        !nearlyEmpty ||
        exec.mode !== 'homey' ||
        !(Number(exec.sp) >= CHG_W) ||
        sock >= follows
      ) {
        delete since.slow;
      } else if (slow && !since.slow) since.slow = now;
      const tooSlow =
        steer &&
        !!since.slow &&
        now - since.slow >= SLOW_MAX_MIN * 60000 &&
        sock >= 0;
      if (tooSlow) {
        problems.push(
          `de accu laadt al langer dan ${SLOW_MAX_MIN} min bijna niet: ${Math.round(sock)} W in plaats van het setpoint ${exec.sp} W + eigen verbruik${fmtSince('slow')}`
        );
      }
      // Only its own sun goes out, or nothing at all.
      const keeps = sock + Math.max(0, input.pvW ?? 0) >= -ACC_W;
      const holds = Number(exec.sp) === 0;
      const pauses =
        keeps && (anyCharge || (nearFull && sock < exp) || (holds && sock < 0));
      const capCond =
        steer &&
        !pauses &&
        Number(exec.sp) >= CHG_W &&
        (sock >= follows || (slow && !tooSlow)) &&
        sock < exp - DEV_W;
      // 0.4.27: the same for discharging: less than asked, the right way.
      const disCond =
        steer &&
        Number(exec.sp) <= -CHG_W &&
        sock <= -Math.min(FOLLOW_W, -Number(exec.sp) / 2) &&
        sock > exp + DEV_W;
      const devCond =
        steer &&
        Math.abs(sock - exp) > DEV_W &&
        !capCond &&
        !disCond &&
        !tooSlow &&
        !pauses &&
        !(prot !== null && sock > exp);
      if (held('cap', capCond, HOLD_MIN) && state.capDay !== today) {
        capTxt =
          `de accu laadt ${Math.round(sock)} W in plaats van het setpoint ${exec.sp} W + eigen verbruik${fmtSince('cap')}; ` +
          'waarschijnlijk de laadgrens van de accu bij kou. Geen terugval: de sturing laadt gewoon door';
        warnings.push(capTxt);
      }
      if (held('dis', disCond, HOLD_MIN) && state.disDay !== today) {
        disTxt =
          `de accu levert ${Math.round(-sock)} W in plaats van het setpoint ${-Number(exec.sp)} W${fmtSince('dis')}; ` +
          'waarschijnlijk staat het uitgangsvermogen van de accu zelf lager. Geen terugval: de sturing ontlaadt gewoon door';
        warnings.push(disTxt);
      }
      if (held('dev', devCond, HOLD_MIN)) {
        problems.push(
          `de socket (${Math.round(sock)} W) wijkt meer dan ${DEV_W} W af van setpoint ${exec.sp} W + eigen verbruik${fmtSince('dev')}`
        );
      }
      if (held('nh', mode === 'device' && exec.mode === 'homey', HOLD_MIN)) {
        warnings.push(
          `de accu staat op device terwijl Flow 3 Homey control wil${fmtSince('nh')}`
        );
      }
      const rests = input.mayRest === true && input.controlOff !== true;
      const canFix =
        Number.isFinite(p1) &&
        Number.isFinite(sock) &&
        prot === null &&
        soc >= 12 &&
        soc <= 98 &&
        ((p1 > NOM_W && sock > -(disMaxW - 50) && !rests) ||
          (p1 < -NOM_W && !nomFull && sock < chgMaxW - 50));
      if (held('nom', mode === 'device' && canFix, NOM_MIN)) {
        warnings.push(nomText());
      }
    } else {
      for (const k of ['mm', 'dev', 'dis', 'nh', 'nom', 'cap', 'slow'])
        delete since[k];
    }
  } else {
    for (const k of ['mm', 'dev', 'dis', 'nh', 'nom', 'cap', 'slow'])
      delete since[k];
  }

  const trip = mode === 'homey' && problems.length > 0;
  let text: string | null = null;
  const all = problems.concat(warnings);
  if (trip) {
    text = `EMS-terugval naar device (de accu regelt zelf): ${problems.join('; ')}.`;
  } else if (
    all.length > 0 &&
    (!state.lastWarn || now - state.lastWarn >= WARN_EVERY_MIN * 60000)
  ) {
    text = `EMS-waarschuwing${emsOn ? '' : ' (EMS staat uit, Homey stuurt niet)'}: ${endDot(all.join('; '))}`;
    state.lastWarn = now;
    if (capTxt) state.capDay = today;
    if (disTxt) state.disDay = today;
  }
  state.since = since;
  if (input.protect === true) {
    if (prot === null) delete state.prot;
    else state.prot = prot;
    return {
      problems,
      warnings,
      trip,
      live,
      src,
      text,
      state,
      protect: !!prot,
    };
  }
  return { problems, warnings, trip, live, src, text, state };
}

/**
 * 0.6.8: nobody looked for `gapMs`, because the battery was away. What was
 * seen before goes on from there as if that time had not been: a deviation
 * must be seen again before it counts as one that lasts, and a battery that
 * comes and goes does not start anew every time.
 */
export function guardAfterAway(
  prev: GuardState | null,
  gapMs: number
): GuardState | null {
  if (!prev?.since || !(gapMs > 0)) return prev;
  return {
    ...prev,
    since: Object.fromEntries(
      Object.entries(prev.since).map(([k, t]) => [k, t + gapMs])
    ),
  };
}

/**
 * 0.5.5: the battery's own protection charge below 8 % (protect.ts), kept
 * in the guard's state; null without `protect` (the script's guard).
 */
function guardProtect(
  input: GuardInput,
  prev: GuardState | null,
  soc: number,
  sock: number
): ProtectCharge | null {
  if (input.protect !== true || !input.battery) return null;
  // 0.6.9: much more than the small charge asks: its own protection, which
  // goes on when that charge is over.
  const askW = guardAppW(input) ?? 0;
  const more =
    input.anyCharge === true && askW >= CHG_W && sock > askW + OWN_W + DEV_W;
  return protectStep(prev?.prot ?? null, {
    nowMs: input.nowMs,
    soc: Number.isFinite(soc) ? soc : null,
    socketW: Number.isFinite(sock) ? sock : null,
    appW: more ? null : guardAppW(input),
    ...(input.back === true || more ? { back: true, p1W: input.p1W } : {}),
  });
}

/**
 * 0.5.5: what the app asks the battery now (W, + = charging), as
 * ShadowService gives protectStep: the setpoint while the app steers in
 * Homey control (Live, the EMS on); null when it does not. A charge the app
 * asks itself is no protection charge: it ends one in progress.
 */
function guardAppW(input: GuardInput): number | null {
  const exec = input.exec;
  if (!input.emsOn || !exec || exec.live !== true || exec.mode !== 'homey') {
    return null;
  }
  const sp = Number(exec.sp);
  return Number.isFinite(sp) ? sp : null;
}
