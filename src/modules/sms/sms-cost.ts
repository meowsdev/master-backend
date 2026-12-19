import { measureSms } from './sms-text.util';

/**
 * What one send will cost, in money rather than in "SMS".
 *
 * The gateway charges per **part**, not per message: a plain English message up to 160 characters is one part, but
 * Bangla is Unicode, where one part is only 70 characters (sms-text.util.ts). So the same 200-character notice costs
 * one part each in English and three each in Bangla — the single biggest thing an admin needs to see before pressing
 * send, and the reason this is worked out and shown rather than guessed (owner, 2026-12-19).
 *
 * Pure arithmetic, no gateway and no database, so the numbers in the confirmation popup and the numbers the sender
 * enforces are the same numbers.
 */
export interface SmsCostPlan {
  /** How many people would get this SMS. */
  recipients: number;
  /** Parts one copy of the message costs. */
  segmentsPerMessage: number;
  isUnicode: boolean;
  /** The message's length, in the unit its limit counts (GSM characters, or UTF-16 units for Unicode). */
  units: number;
  /** recipients x segmentsPerMessage: what the gateway will actually charge for. */
  totalSms: number;
  costPerSms: number;
  /** In taka, rounded to the paisa. */
  totalCost: number;
}

/** Money rounded to the paisa, so 3 x 0.35 is 1.05 and not 1.0499999999999998. */
export const toPaisa = (amount: number) => Math.round(amount * 100) / 100;

export function planSmsCost(
  text: string,
  recipients: number,
  costPerSms: number,
): SmsCostPlan {
  const length = measureSms(text);
  const totalSms = recipients * length.segments;
  return {
    recipients,
    segmentsPerMessage: length.segments,
    isUnicode: length.isUnicode,
    units: length.units,
    totalSms,
    costPerSms,
    totalCost: toPaisa(totalSms * costPerSms),
  };
}

/** How many whole SMS a balance still pays for. */
export const affordableSms = (balance: number, costPerSms: number): number =>
  costPerSms > 0 ? Math.floor(balance / costPerSms) : 0;

/** How many whole copies of this message a balance still pays for (a 3-part message costs three). */
export const affordableMessages = (
  balance: number,
  costPerSms: number,
  segmentsPerMessage: number,
): number =>
  segmentsPerMessage > 0
    ? Math.floor(affordableSms(balance, costPerSms) / segmentsPerMessage)
    : 0;
