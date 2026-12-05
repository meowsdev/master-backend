/**
 * Pure helpers for the SMS gateway: numbers, message length and cost, and hiding secrets in logs.
 * No I/O here, so every rule is unit-tested (sms-text.util.spec.ts).
 */

/**
 * A Bangladeshi mobile number in the gateway's form, 8801XXXXXXXXX (13 digits, operator 3-9), or null.
 * Accepts +8801..., 8801..., 008801..., 01... and 1... (10 digits), with spaces, dashes or brackets.
 */
export function toGatewayNumber(raw: string): string | null {
  let digits = raw.replace(/[\s\-().]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  if (!/^\d+$/.test(digits)) return null;
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('880')) digits = digits.slice(3);
  if (digits.startsWith('0')) digits = digits.slice(1);
  return /^1[3-9]\d{8}$/.test(digits) ? `880${digits}` : null;
}

/*
 * GSM-7: the plain alphabet an SMS carries 160 characters at a time. One character outside it (Bangla, an emoji, a
 * curly quote, an em dash, ৳) turns the whole message into Unicode: 70 characters a part.
 */
const GSM_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
/** These cost two GSM characters each (an escape plus the character). */
const GSM_EXTENDED = '^{}\\[~]|€\f';

export function isGsm7(text: string): boolean {
  for (const char of text)
    if (!GSM_BASIC.includes(char) && !GSM_EXTENDED.includes(char)) return false;
  return true;
}

export interface SmsLength {
  isUnicode: boolean;
  /** How many SMS the gateway will charge for. */
  segments: number;
  /** The message's length in the unit the limits count (GSM characters, or UTF-16 code units for Unicode). */
  units: number;
}

/** One part: 160 GSM / 70 Unicode. Longer messages are split into 153 / 67 per part (the rest is the joining header). */
export function measureSms(text: string): SmsLength {
  if (isGsm7(text)) {
    let units = 0;
    for (const char of text) units += GSM_EXTENDED.includes(char) ? 2 : 1;
    return {
      isUnicode: false,
      units,
      segments: units <= 160 ? 1 : Math.ceil(units / 153),
    };
  }
  const units = text.length;
  return {
    isUnicode: true,
    units,
    segments: units <= 70 ? 1 : Math.ceil(units / 67),
  };
}

/** The text with every secret (an OTP) replaced by ******, for logs and the SmsLog table. */
export function redact(text: string, secrets: readonly string[] = []): string {
  return secrets
    .filter(Boolean)
    .reduce((result, secret) => result.split(secret).join('******'), text);
}
