import type { BrandId, Direction } from '../types';
import { scheduleModeCustom, type OrderBase } from './brands';
import { readRegister } from './frames';
import {
  MAX_REGISTER_POWER_DEFAULT,
  REG_AI_SMART_CHARGE,
  REG_AI_SMART_DISC,
  REG_CONTROL_TIME1,
  REG_CUSTOM_MODE,
  REG_EMS_ENABLE,
  REG_MAX_FEED_POWER,
  REG_MAX_SOC,
  REG_MIN_SOC,
  REG_SCHEDULE_MODE,
  SLOT_DISABLED,
} from './registers';
import { encodeSlot } from './slot';

export type ControlPayload = Record<string, string>;

export interface SetpointLimits {
  maxChargeW: number;
  maxDischargeW: number;
}

export interface PlanSetpointInput {
  /** Homey convention: positive = charge, negative = discharge, 0 = idle. */
  targetPowerW: number;
  brand: BrandId;
  limits: SetpointLimits;
  hasStorageList: boolean;
  minSoc: number;
  maxSoc: number;
  /** 0.7.1: 3020 with this order (`scheduleModeCustom`); absent: 6. */
  base?: OrderBase;
}

export interface SetpointPlan {
  payload: ControlPayload;
  direction: Direction;
  powerW: number;
  clamped: boolean;
  slot: string;
}

/**
 * What goes into register 3039, or null when it is not written: above 800 W
 * only, so a stock 800 W device never gets a redundant write.
 *
 * 0.6.7: for a Sunpura battery the charge limit alone. 3039 is the maximum
 * CHARGING power of the device, in watts, 4200 by default, and it does not hold
 * discharging back (the maker: the integration document of 22-12-2026, page 5,
 * and once more on 25-12-2026). So a charge limit of 800 W or less is not in
 * the battery, only in what the app asks.
 *
 * The other brands keep the larger of the two, as this did for all until
 * 0.6.6: the observations in docs/protocol.md, from those brands, say 3039 is
 * 800 W by default and caps the power of the slot whichever way it goes. The
 * charge limit alone could then hold discharging back while the plan counts on
 * more. Until one of them is measured.
 */
export function deviceChargeMaxW(
  limits: SetpointLimits,
  brand: BrandId
): number | null {
  const maxW = maxRegisterPowerW(limits, brand);
  return maxW > MAX_REGISTER_POWER_DEFAULT ? maxW : null;
}

/** What 3039 is derived from, also when it is too low to be written. */
export function maxRegisterPowerW(
  limits: SetpointLimits,
  brand: BrandId
): number {
  return brand === 'sunpura'
    ? limits.maxChargeW
    : Math.max(limits.maxChargeW, limits.maxDischargeW);
}

/**
 * 0.6.9: a power in whole watts, a half away from 0. A flow can give 1234.5;
 * the battery got it as it was, and the app could not read it back as an
 * order (`decodeSlot`), so the check whether the battery follows was silent.
 */
export function wholeWatts(watts: number): number {
  const w = Math.round(Math.abs(watts));
  return watts < 0 ? 0 - w : w;
}

export function planSetpoint(input: PlanSetpointInput): SetpointPlan {
  const { brand, limits, hasStorageList, minSoc, maxSoc } = input;
  const targetPowerW = wholeWatts(input.targetPowerW);

  const direction: Direction =
    targetPowerW > 0 ? 'charge' : targetPowerW < 0 ? 'discharge' : 'idle';
  const limit =
    direction === 'charge' ? limits.maxChargeW : limits.maxDischargeW;
  const magnitude = Math.abs(targetPowerW);
  const clamped = direction !== 'idle' && magnitude > limit;
  const powerW = clamped ? limit : magnitude;

  const field7 = hasStorageList ? 5 : 4;
  const slot = encodeSlot({
    direction,
    powerW,
    brand,
    field7,
    chargeSoc: maxSoc,
    dischargeSoc: minSoc,
  });

  const payload: ControlPayload = {
    [REG_EMS_ENABLE]: '1',
    [REG_SCHEDULE_MODE]: scheduleModeCustom(brand, input.base),
    [REG_AI_SMART_CHARGE]: '0',
    [REG_AI_SMART_DISC]: '0',
    [REG_CUSTOM_MODE]: '1',
    [REG_CONTROL_TIME1]: slot,
  };

  const maxRegisterPower = deviceChargeMaxW(limits, brand);
  if (maxRegisterPower !== null) {
    payload[REG_MAX_FEED_POWER] = String(maxRegisterPower);
  }

  return { payload, direction, powerW, clamped, slot };
}

// self_consumption: the vendor's AI schedule (3021 = 1), which may also charge
// from the grid in its own Off-Peak blocks. self_consumption_local: the
// battery's local meter-based control without AI, the full register set
// The maker (02-12-2026) gave for plain self-consumption: 3000 = 1,
// 3020 = 3, 3021 = 0, 3022 = 1, 3030 = 0 and existing time slots cleared.
// 3029 (zero export) is a user setting and is left alone.
export type WorkMode = 'self_consumption' | 'self_consumption_local' | 'custom';

export function planWorkMode(
  mode: WorkMode,
  brand: BrandId,
  base?: OrderBase
): ControlPayload {
  if (mode === 'self_consumption_local') {
    return {
      [REG_EMS_ENABLE]: '1',
      [REG_SCHEDULE_MODE]: '3',
      [REG_AI_SMART_CHARGE]: '0',
      [REG_AI_SMART_DISC]: '1',
      [REG_CUSTOM_MODE]: '0',
      [REG_CONTROL_TIME1]: SLOT_DISABLED,
    };
  }
  if (mode === 'self_consumption') {
    // Clearing 3003 here is mandatory: without it the firmware keeps running
    // the old manual setpoint instead of handing control back to the AI.
    return {
      [REG_EMS_ENABLE]: '1',
      [REG_SCHEDULE_MODE]: '3',
      [REG_AI_SMART_CHARGE]: '1',
      [REG_AI_SMART_DISC]: '1',
      [REG_CUSTOM_MODE]: '0',
      [REG_CONTROL_TIME1]: SLOT_DISABLED,
    };
  }
  return {
    [REG_EMS_ENABLE]: '1',
    [REG_SCHEDULE_MODE]: scheduleModeCustom(brand, base),
    [REG_AI_SMART_CHARGE]: '0',
    [REG_AI_SMART_DISC]: '0',
    [REG_CUSTOM_MODE]: '1',
  };
}

/**
 * The work mode a register read shows. 3021 is the AI switch (Sunpura,
 * 27-11-2026); AI off with the meter feedback (3022) on and the time mode
 * (3030) off is the local self-consumption of planWorkMode. Any other mix
 * with 3022 on keeps the pre-0.2.8 reading (AI), as before.
 */
export function workModeFromRegisters(
  aiCharge: string | undefined,
  aiDischarge: string | undefined,
  customMode: string | undefined
): WorkMode {
  if (aiCharge === '1') return 'self_consumption';
  if (aiDischarge === '1') {
    return customMode === '0' ? 'self_consumption_local' : 'self_consumption';
  }
  return 'custom';
}

/**
 * 0.6.10: the firmware that was measured (22 and 23-12-2026): one message
 * leaves its AI off. An AI that is on there was put on by somebody, or is an
 * old answer, so it is never written or asked anything extra.
 */
export const AI_STAYS_OFF_FIRMWARE = '1.4.9.9.9.3.8';

/**
 * 0.6.10: how long after an order an AI that is on counts as put on by the
 * firmware: that does it with the order itself. Later it may be a choice.
 */
export const AI_BY_FIRMWARE_MS = 45_000;

/**
 * 0.6.10: is the AI on after an order for self-consumption without AI? Null:
 * another order, or the battery did not say. The mode must read back as
 * asked, or this is an old answer.
 */
export function aiAfterOrder(
  asked: ControlPayload,
  found: readonly VerifyEntry[] | null
): boolean | null {
  if (asked[REG_CUSTOM_MODE] !== '0' || asked[REG_AI_SMART_CHARGE] !== '0') {
    return null;
  }
  const match = (register: string): boolean | null =>
    found?.find(entry => entry.register === register)?.match ?? null;
  if (match(REG_CUSTOM_MODE) !== true) return null;
  const off = match(REG_AI_SMART_CHARGE);
  return off === null ? null : !off;
}

/**
 * 0.6.10: the two switches alone, for a battery that took an order for
 * self-consumption without AI and put its AI on with it.
 *
 * The maker's page of 21-12-2026 (firmware 1.4.9.10.1, 1.9.3.10.5 and
 * 1.4.9.9.9.4.0): the mode (3030) changes the AI (3021) and the meter (3022)
 * with it, 0 puts both on, so set the mode first and then the two switches.
 * The app sends them in one message, the mode last.
 */
export const SWITCHES_AGAIN: ControlPayload = {
  [REG_AI_SMART_CHARGE]: '0',
  [REG_AI_SMART_DISC]: '1',
};

export function planMinSoc(value: number): ControlPayload {
  return { [REG_MIN_SOC]: String(value) };
}

export function planMaxSoc(value: number): ControlPayload {
  return { [REG_MAX_SOC]: String(value) };
}

export interface VerifyEntry {
  register: string;
  expected: string;
  actual: string | undefined;
  match: boolean | null;
}

// 3003 is log-only: the device normalises the slot string (whitespace,
// trailing zeros), so it is never compared character-for-character.
export function compareVerify(
  expected: ControlPayload,
  actual: Record<string, unknown>
): VerifyEntry[] {
  return Object.entries(expected).map(([register, expectedVal]) => {
    const actualVal = readRegister(actual, register);
    if (register === REG_CONTROL_TIME1) {
      return {
        register,
        expected: expectedVal,
        actual: actualVal,
        match: null,
      };
    }
    if (actualVal === undefined) {
      return {
        register,
        expected: expectedVal,
        actual: undefined,
        match: null,
      };
    }
    return {
      register,
      expected: expectedVal,
      actual: actualVal,
      match: actualVal.trim() === expectedVal.trim(),
    };
  });
}
