import { Injectable } from '@nestjs/common';
import type { SmsAccount } from './sms.config';

/**
 * The fastsmsbd.com HTTP API, and nothing else: the only file that knows its URLs, field names and reply shapes.
 * Another partner later = another class with the same two methods. Docs: https://sms.fastsmsbd.com/developer
 * (summary in docs/sms-gateway.md).
 *
 * - One-part plain-English SMS: POST /smsapiv4 (JSON), the documented request and reply.
 * - Unicode (Bangla) or longer SMS: POST /smsapiv3 with smsformat=8 / type=long, the only API documenting those.
 * - Balance: GET /getbalancev3.
 */

/** The gateway's status codes (its "Status Code Meaning" table). */
export const GATEWAY_STATUS_TEXT: Record<number, string> = {
  0: 'Success',
  101: 'Invalid Message Length',
  102: 'Sender Not Valid',
  103: 'Authentication Failed',
  104: 'Invalid User',
  105: 'Invalid MSISDN',
  106: 'Incorrect API Key',
  107: 'User Account Suspended',
  108: 'IP Address Not Allowed',
  109: 'API Access Not Allowed',
  110: 'Do Not Disturb (DND)',
  111: 'Spam Word Detected in Message',
  1000: 'Insufficient Balance',
  2000: 'Destination Partner Unavailable',
  2300: 'Destination Route Issue',
  2400: 'Destination Route Not Permitted',
  3000: 'Destination Partner Unavailable',
  3300: 'System Error',
  4000: 'Destination Partner Unavailable',
};

/**
 * Codes after which this account certainly sent nothing and the other account may well succeed: the account's own
 * problems (balance, key, sender, IP, access) and the gateway's (system, routes). Not 101 / 105 / 110 / 111: the
 * message or the number is the problem, the other account would fail the same way.
 */
export const RETRY_ON_OTHER_ACCOUNT = new Set([
  102, 103, 104, 106, 107, 108, 109, 1000, 2000, 2300, 2400, 3000, 3300, 4000,
]);

export const describeGatewayStatus = (status: number) =>
  `${status} ${GATEWAY_STATUS_TEXT[status] ?? 'Unknown status'}`;

export interface GatewayRecipientResult {
  /** The number as the request had it (8801XXXXXXXXX). */
  msisdn: string;
  status: number;
  messageId: string | null;
}

/**
 * What one request came to.
 * - REPLIED: the gateway answered with a status per number.
 * - NOT_SENT: it certainly never reached the gateway (no connection, DNS) or was refused outright (HTTP error).
 * - UNKNOWN: no usable answer (timeout, a reply we cannot read). It may have been sent, so it is never retried on the
 *   other account: a person must not get two OTPs, and the cost must not double.
 */
export type GatewayOutcome =
  | { kind: 'REPLIED'; results: GatewayRecipientResult[] }
  | { kind: 'NOT_SENT'; reason: string }
  | { kind: 'UNKNOWN'; reason: string };

export interface GatewaySendInput {
  account: SmsAccount;
  /** 8801XXXXXXXXX each. */
  numbers: string[];
  text: string;
  isUnicode: boolean;
  segments: number;
}

const CONNECTION_NEVER_MADE = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

@Injectable()
export class FastSmsGateway {
  async send(
    baseUrl: string,
    timeoutMs: number,
    input: GatewaySendInput,
  ): Promise<GatewayOutcome> {
    const { account, numbers, text, isUnicode, segments } = input;
    const isSimple = !isUnicode && segments === 1;

    const request: RequestInit = isSimple
      ? {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            api_key: account.apiKey,
            senderid: account.senderId,
            type: 'text',
            scheduledDateTime: '',
            msg: text,
            contacts: numbers.join('+'),
          }),
        }
      : {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: new URLSearchParams({
            apikey: account.apiKey,
            sender: account.senderId,
            msisdn: numbers.join(','),
            smstext: text,
            ...(segments > 1 ? { type: 'long' } : {}),
            ...(isUnicode ? { smsformat: '8' } : {}),
          }).toString(),
        };

    let response: Response;
    try {
      response = await fetch(
        `${baseUrl}/${isSimple ? 'smsapiv4' : 'smsapiv3'}`,
        { ...request, signal: AbortSignal.timeout(timeoutMs) },
      );
    } catch (error) {
      return describeFetchError(error);
    }

    const body = await response.text().catch(() => '');
    const parsed = parseSendReply(body, numbers);
    if (parsed) return { kind: 'REPLIED', results: parsed };
    if (!response.ok)
      return { kind: 'NOT_SENT', reason: `HTTP ${response.status}` };
    return { kind: 'UNKNOWN', reason: `UNREADABLE_REPLY ${body.slice(0, 80)}` };
  }

  /** The account's balance as the gateway reports it, or null when it cannot be read. Sends no SMS, costs nothing. */
  async balance(
    baseUrl: string,
    timeoutMs: number,
    account: SmsAccount,
  ): Promise<{ balance: number | null; error?: string }> {
    try {
      const response = await fetch(
        `${baseUrl}/getbalancev3?apikey=${encodeURIComponent(account.apiKey)}`,
        {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
        },
      );
      const body = await response.text();
      const reply = safeJson(body) as { response?: unknown } | null;
      const raw = reply?.response;
      const text = (
        typeof raw === 'string' || typeof raw === 'number' ? String(raw) : body
      ).trim();
      // The balance comes as "10.0". A whole number that is one of the gateway's error codes (106, 108...) is an error.
      if (
        /^\d+$/.test(text) &&
        Number(text) !== 0 &&
        GATEWAY_STATUS_TEXT[Number(text)]
      )
        return { balance: null, error: describeGatewayStatus(Number(text)) };
      const value = Number(text);
      return text && Number.isFinite(value)
        ? { balance: value }
        : { balance: null, error: `UNREADABLE_REPLY ${body.slice(0, 80)}` };
    } catch (error) {
      return { balance: null, error: describeFetchError(error).reason };
    }
  }
}

function safeJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function describeFetchError(
  error: unknown,
): Extract<GatewayOutcome, { reason: string }> {
  const name = (error as { name?: string })?.name;
  if (name === 'TimeoutError' || name === 'AbortError')
    return { kind: 'UNKNOWN', reason: 'TIMEOUT' };
  const code = (error as { cause?: { code?: string } })?.cause?.code;
  if (code && CONNECTION_NEVER_MADE.has(code))
    return { kind: 'NOT_SENT', reason: `NETWORK ${code}` };
  return {
    kind: 'UNKNOWN',
    reason:
      `NETWORK ${code ?? (error instanceof Error ? error.message : 'error')}`.slice(
        0,
        120,
      ),
  };
}

/**
 * A status per number from the gateway's reply, or null when the reply has none we can read.
 * Documented: {"response":[{"status":0,"id":296334,"msisdn":"8801..."}]}. Also read: a bare code for the whole
 * request ({"response":1000}, {"response":"106"} or "106"), applied to every number.
 */
export function parseSendReply(
  body: string,
  numbers: string[],
): GatewayRecipientResult[] | null {
  const json = safeJson(body) as
    { response?: unknown } | unknown[] | number | string | null;
  /*
   * The same list of results arrives in two shapes, and both are real: /smsapiv4 answers with the array on its own
   * (`[{"status":0,"id":5465680,"msisdn":"88018..."}]`), while the documentation and /smsapiv3 wrap it in
   * `response`. An array is checked first because `typeof [] === 'object'`: without that test a bare array fell
   * through to `.response`, came back undefined, and a perfectly delivered SMS was recorded as failed
   * (seen in production, 2026-12-19).
   */
  const reply = Array.isArray(json)
    ? json
    : json !== null && typeof json === 'object'
      ? json.response
      : (json ?? body.trim());

  if (Array.isArray(reply)) {
    const items = reply as Array<{
      status?: unknown;
      id?: unknown;
      sid?: unknown;
      msisdn?: unknown;
    }>;
    const results = items
      .map((item, index) => ({
        msisdn:
          typeof item?.msisdn === 'string' && item.msisdn
            ? item.msisdn
            : numbers[index],
        status: Number(item?.status),
        messageId:
          (item?.id ?? item?.sid)
            ? String(item.id ?? item.sid).slice(0, 50)
            : null,
      }))
      .filter(
        (item): item is GatewayRecipientResult =>
          Boolean(item.msisdn) && Number.isFinite(item.status),
      );
    return results.length ? results : null;
  }

  const code =
    typeof reply === 'number' || typeof reply === 'string'
      ? Number(reply)
      : NaN;
  if (Number.isInteger(code) && code in GATEWAY_STATUS_TEXT)
    return numbers.map((msisdn) => ({ msisdn, status: code, messageId: null }));
  return null;
}
