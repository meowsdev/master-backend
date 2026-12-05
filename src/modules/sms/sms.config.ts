/**
 * Every SMS gateway setting comes from `.env` (never from code): keys, sender IDs, which account is live, which
 * purposes may send. Read lazily, so ConfigModule has loaded `.env` first. A change needs a backend restart.
 * Full guide: docs/sms-gateway.md.
 */

export type SmsAccountName = 'A' | 'B';

export interface SmsAccount {
  name: SmsAccountName;
  apiKey: string;
  senderId: string;
}

export interface SmsConfig {
  /** Master switch: false = no SMS leaves the server (every send is logged as SKIPPED). */
  enabled: boolean;
  /** The account that sends first. */
  active: SmsAccount | null;
  /** The other account, used only when fallback is on and the active one certainly did not send. */
  fallback: SmsAccount | null;
  /** Purposes that may send (e.g. OTP). Anything else is SKIPPED, so a new use stays off until listed here. */
  allowedPurposes: Set<string>;
  /** When not empty, SMS go only to these numbers (8801XXXXXXXXX): for a safe first test on the live server. */
  testNumbers: Set<string>;
  /** The name in the OTP message ("Your <brand> OTP is ..."). */
  brandName: string;
  baseUrl: string;
  timeoutMs: number;
  /** Longest message allowed, in SMS parts, for purposes other than OTP (an OTP must always be one part). */
  maxSegments: number;
  /** The daily balance check warns below this. */
  lowBalanceWarning: number;
}

const DEFAULT_BASE_URL = 'https://smsapi.fastsmsbd.com';

function readPositiveInt(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

const readList = (name: string): string[] =>
  (process.env[name] ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

/** An account counts only with both its key and its sender ID set. */
function readAccount(name: SmsAccountName): SmsAccount | null {
  const apiKey = process.env[`SMS_${name}_API_KEY`]?.trim() ?? '';
  const senderId = process.env[`SMS_${name}_SENDER_ID`]?.trim() ?? '';
  return apiKey && senderId ? { name, apiKey, senderId } : null;
}

export function getSmsConfig(): SmsConfig {
  const activeName: SmsAccountName =
    process.env.SMS_ACTIVE_ACCOUNT?.trim().toUpperCase() === 'B' ? 'B' : 'A';
  const otherName: SmsAccountName = activeName === 'A' ? 'B' : 'A';
  const fallbackEnabled = process.env.SMS_FALLBACK_ENABLED?.trim() !== 'false';

  return {
    enabled: process.env.SMS_ENABLED?.trim() === 'true',
    active: readAccount(activeName),
    fallback: fallbackEnabled ? readAccount(otherName) : null,
    allowedPurposes: new Set(
      readList('SMS_ALLOWED_PURPOSES').map((purpose) => purpose.toUpperCase()),
    ),
    testNumbers: new Set(readList('SMS_TEST_NUMBERS')),
    brandName: process.env.SMS_BRAND_NAME?.trim() || 'SupeerApp',
    baseUrl: (process.env.SMS_API_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(
      /\/+$/,
      '',
    ),
    timeoutMs: readPositiveInt('SMS_TIMEOUT_MS', 10000),
    maxSegments: readPositiveInt('SMS_MAX_SEGMENTS', 3),
    lowBalanceWarning: readPositiveInt('SMS_LOW_BALANCE_WARNING', 50),
  };
}

/** The last 4 characters of a key, for logs: enough to tell the accounts apart, useless to anyone else. */
export const maskKey = (apiKey: string) => `…${apiKey.slice(-4)}`;
