import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { getOtpConfig } from '../auth/otp.config';
import {
  describeGatewayStatus,
  FastSmsGateway,
  GatewayOutcome,
  RETRY_ON_OTHER_ACCOUNT,
} from './fastsms.gateway';
import { getSmsConfig, maskKey, SmsAccount, SmsConfig } from './sms.config';
import { otpSms } from './sms-templates';
import {
  measureSms,
  redact,
  SmsLength,
  toGatewayNumber,
} from './sms-text.util';

/**
 * Why an SMS is sent. Only purposes listed in SMS_ALLOWED_PURPOSES actually send (today: OTP); the rest are logged
 * as SKIPPED, so a new use can be built and tested before it is switched on. Add a name here when a new use comes.
 */
export type SmsPurpose =
  | 'OTP'
  /** An order exists for somebody the app cannot reach at all (re-engagement/app-reach.ts). */
  | 'ORDER_CREATED'
  /** An admin's offer or notice, sent by hand from the broadcast panel. */
  | 'BROADCAST'
  | 'PROMO'
  | 'SUPPORT'
  | 'ORDER_UPDATE'
  | 'DUE_REMINDER'
  | 'ALERT';

export interface SendSmsInput {
  purpose: SmsPurpose;
  /** One number or many, in any common form (+8801..., 8801..., 01...). Duplicates are sent once. */
  to: string | string[];
  /** The message. Plain English stays one cheap SMS up to 160 characters; Bangla is Unicode, 70 a part. */
  text: string;
  /** Parts of the text never to be stored or logged (the OTP): replaced by ****** in SmsLog and in log lines. */
  secrets?: string[];
}

/** How long one balance reading is reused before the gateway is asked again. */
const BALANCE_CACHE_MS = 60_000;

/** The sending account's balance in taka, as the gateway last reported it. */
export interface SmsBalance {
  /** Which account was asked (A or B), null when none is configured. */
  account: string | null;
  /** In taka; null when the gateway could not be read. */
  balance: number | null;
  error: string | null;
  checkedAt: Date;
}

/** Of a list of numbers, the ones an SMS would really reach, and why the others would not. */
export interface DeliverablePreview {
  /** Valid, allowed, de-duplicated numbers in the gateway's form (8801XXXXXXXXX). */
  ok: string[];
  /** Not a Bangladeshi mobile number. */
  invalid: number;
  /** SMS_TEST_NUMBERS is set and this number is not in it, so nothing would go out. */
  notInTestList: number;
}

export interface SendSmsResult {
  /** true when at least one number got it and none failed. */
  ok: boolean;
  sent: number;
  failed: number;
  skipped: number;
  /** The first failure or skip reason, e.g. "1000 Insufficient Balance", "SMS_DISABLED". */
  reason?: string;
}

type RowStatus = 'SENT' | 'FAILED' | 'SKIPPED';

interface LogRow {
  toNumber: string;
  status: RowStatus;
  account: string | null;
  isFallback: boolean;
  gatewayStatus: number | null;
  gatewayMessageId: string | null;
  reason: string | null;
}

/** Numbers per gateway request when one message goes to many people. */
const BATCH_SIZE = 100;

const maskNumber = (number: string) =>
  number.length > 8 ? `${number.slice(0, 5)}****${number.slice(-3)}` : '****';

/*
 * THE one way the app sends SMS (OTP today; promotions, support, order updates and reminders later). Every caller
 * uses send(); nothing else talks to the gateway. It never throws: a gateway or database problem is logged and comes
 * back as { ok: false }, so login, orders and payments never break because of SMS. Guide: docs/sms-gateway.md.
 */
@Injectable()
export class SmsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SmsService.name);

  /** The last balance read, kept for BALANCE_CACHE_MS so the admin panel does not call the gateway per keystroke. */
  private balanceCache: SmsBalance | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: FastSmsGateway,
  ) {}

  async send(input: SendSmsInput): Promise<SendSmsResult> {
    try {
      return await this.sendUnsafe(input);
    } catch (error) {
      this.logger.error(
        `SMS ${input.purpose} could not be processed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return {
        ok: false,
        sent: 0,
        failed: 0,
        skipped: 0,
        reason: 'INTERNAL_ERROR',
      };
    }
  }

  private async sendUnsafe({
    purpose,
    to,
    text,
    secrets = [],
  }: SendSmsInput): Promise<SendSmsResult> {
    const config = getSmsConfig();
    const length = measureSms(text);
    const rows: LogRow[] = [];
    const skip = (toNumber: string, status: RowStatus, reason: string) =>
      rows.push({
        toNumber,
        status,
        account: null,
        isFallback: false,
        gatewayStatus: null,
        gatewayMessageId: null,
        reason,
      });

    // 1. Numbers: one row each; an unusable number is logged as given and goes no further.
    const numbers: string[] = [];
    for (const raw of new Set(Array.isArray(to) ? to : [to])) {
      const number = toGatewayNumber(raw);
      if (!number) skip(String(raw).slice(0, 20), 'SKIPPED', 'INVALID_NUMBER');
      else if (!numbers.includes(number)) numbers.push(number);
    }

    // 2. Whether this message may go out at all.
    const blocked = this.blockReason(purpose, text, length, config);
    const testNumbers = new Set(
      [...config.testNumbers].map(
        (number) => toGatewayNumber(number) ?? number,
      ),
    );
    const toSend: string[] = [];
    for (const number of numbers) {
      if (blocked) skip(number, blocked.status, blocked.reason);
      else if (testNumbers.size && !testNumbers.has(number))
        skip(number, 'SKIPPED', 'NOT_IN_TEST_NUMBERS');
      else toSend.push(number);
    }

    // 3. The active account; numbers it certainly did not reach go to the other account (fallback), once.
    if (toSend.length && config.active) {
      const retry = await this.sendWith(
        config,
        config.active,
        toSend,
        text,
        length,
        false,
        rows,
      );
      if (retry.numbers.length && config.fallback) {
        this.logger.warn(
          `SMS account ${config.active.name} failed (${retry.reason}); trying account ${config.fallback.name} for ${retry.numbers.length} number(s)`,
        );
        const stillFailing = await this.sendWith(
          config,
          config.fallback,
          retry.numbers,
          text,
          length,
          true,
          rows,
          `${config.active.name}: ${retry.reason}`,
        );
        for (const number of stillFailing.numbers) {
          rows.push(
            this.failedRow(
              number,
              config.fallback,
              true,
              `${stillFailing.reason}; after ${config.active.name}: ${retry.reason}`,
            ),
          );
        }
      } else {
        for (const number of retry.numbers)
          rows.push(this.failedRow(number, config.active, false, retry.reason));
      }
    }

    await this.writeLog(purpose, redact(text, secrets), length, rows);
    return this.summarise(purpose, rows);
  }

  /** Why nothing may be sent for this message (the same for every number), or null. */
  private blockReason(
    purpose: SmsPurpose,
    text: string,
    length: SmsLength,
    config: SmsConfig,
  ): { status: RowStatus; reason: string } | null {
    if (!config.enabled) return { status: 'SKIPPED', reason: 'SMS_DISABLED' };
    if (!config.allowedPurposes.has(purpose))
      return { status: 'SKIPPED', reason: 'PURPOSE_NOT_ALLOWED' };
    if (!config.active)
      return {
        status: 'FAILED',
        reason: `NO_ACCOUNT (SMS_${process.env.SMS_ACTIVE_ACCOUNT?.trim().toUpperCase() === 'B' ? 'B' : 'A'}_API_KEY / _SENDER_ID missing)`,
      };
    if (!text.trim()) return { status: 'FAILED', reason: 'EMPTY_TEXT' };
    // An OTP is always one plain SMS (owner's rule: one SMS, as cheap as possible).
    if (purpose === 'OTP' && (length.isUnicode || length.segments > 1))
      return {
        status: 'FAILED',
        reason: `OTP_NOT_ONE_SMS (${length.units} chars${length.isUnicode ? ', Unicode' : ''})`,
      };
    if (length.segments > config.maxSegments)
      return {
        status: 'FAILED',
        reason: `TOO_LONG (${length.segments} parts > SMS_MAX_SEGMENTS ${config.maxSegments})`,
      };
    return null;
  }

  /**
   * Sends through one account, batch by batch, adding a row for every number that got a final answer. Returns the
   * numbers this account certainly did not send and the other account may try (with the first reason).
   */
  private async sendWith(
    config: SmsConfig,
    account: SmsAccount,
    numbers: string[],
    text: string,
    length: SmsLength,
    isFallback: boolean,
    rows: LogRow[],
    note?: string,
  ): Promise<{ numbers: string[]; reason: string }> {
    const retry: string[] = [];
    let retryReason = '';
    const withNote = (reason: string | null) =>
      (note ? `${reason ? `${reason}; ` : ''}after ${note}` : reason)?.slice(
        0,
        200,
      ) ?? null;

    for (let start = 0; start < numbers.length; start += BATCH_SIZE) {
      const batch = numbers.slice(start, start + BATCH_SIZE);
      const outcome: GatewayOutcome = await this.gateway.send(
        config.baseUrl,
        config.timeoutMs,
        {
          account,
          numbers: batch,
          text,
          isUnicode: length.isUnicode,
          segments: length.segments,
        },
      );

      if (outcome.kind === 'NOT_SENT') {
        retry.push(...batch);
        retryReason ||= outcome.reason;
        continue;
      }
      if (outcome.kind === 'UNKNOWN') {
        // Maybe sent: never repeated on the other account (no double OTP, no double cost).
        for (const number of batch)
          rows.push({
            ...this.failedRow(number, account, isFallback, outcome.reason),
            reason: withNote(outcome.reason),
          });
        continue;
      }

      for (const number of batch) {
        const result = outcome.results.find(
          (item) =>
            item.msisdn === number || item.msisdn.endsWith(number.slice(-10)),
        );
        if (!result) {
          rows.push({
            ...this.failedRow(
              number,
              account,
              isFallback,
              'NO_STATUS_IN_REPLY',
            ),
            reason: withNote('NO_STATUS_IN_REPLY'),
          });
        } else if (result.status === 0) {
          rows.push({
            toNumber: number,
            status: 'SENT',
            account: account.name,
            isFallback,
            gatewayStatus: 0,
            gatewayMessageId: result.messageId,
            reason: withNote(null),
          });
        } else if (RETRY_ON_OTHER_ACCOUNT.has(result.status)) {
          retry.push(number);
          retryReason ||= describeGatewayStatus(result.status);
        } else {
          rows.push({
            toNumber: number,
            status: 'FAILED',
            account: account.name,
            isFallback,
            gatewayStatus: result.status,
            gatewayMessageId: result.messageId,
            reason: withNote(describeGatewayStatus(result.status)),
          });
        }
      }
    }

    if (retry.length)
      this.logger.error(
        `SMS account ${account.name} (${maskKey(account.apiKey)}): ${retryReason}. Check its balance / key / sender ID, or switch SMS_ACTIVE_ACCOUNT.`,
      );
    return { numbers: retry, reason: retryReason };
  }

  private failedRow(
    toNumber: string,
    account: SmsAccount,
    isFallback: boolean,
    reason: string,
  ): LogRow {
    const code = Number(reason.split(' ')[0]);
    return {
      toNumber,
      status: 'FAILED',
      account: account.name,
      isFallback,
      gatewayStatus: Number.isInteger(code) ? code : null,
      gatewayMessageId: null,
      reason: reason.slice(0, 200),
    };
  }

  /** One SmsLog row per number. A database problem is logged and never fails the send. */
  private async writeLog(
    purpose: SmsPurpose,
    text: string,
    length: SmsLength,
    rows: LogRow[],
  ) {
    if (!rows.length) return;
    try {
      await this.prisma.smsLog.createMany({
        data: rows.map((row) => ({
          ...row,
          purpose,
          text,
          segments: length.segments,
          isUnicode: length.isUnicode,
        })),
      });
    } catch (error) {
      this.logger.error(
        `SmsLog could not be written: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private summarise(purpose: SmsPurpose, rows: LogRow[]): SendSmsResult {
    const count = (status: RowStatus) =>
      rows.filter((row) => row.status === status).length;
    const sent = count('SENT');
    const failed = count('FAILED');
    const skipped = count('SKIPPED');
    const firstProblem =
      rows.find((row) => row.status !== 'SENT')?.reason ?? undefined;
    for (const row of rows.filter((item) => item.status === 'FAILED')) {
      this.logger.warn(
        `SMS ${purpose} to ${maskNumber(row.toNumber)} failed: ${row.reason}`,
      );
    }
    return {
      ok: sent > 0 && failed === 0,
      sent,
      failed,
      skipped,
      ...(firstProblem ? { reason: firstProblem } : {}),
    };
  }

  /**
   * The sending account's balance in taka, read at most once a minute. The gateway call can take seconds, and the
   * admin's broadcast panel asks for it on every keystroke of the audience, so the answer is kept briefly. `force`
   * skips the cache for the moment before money is actually spent.
   */
  async activeBalance(force = false): Promise<SmsBalance> {
    const fresh =
      this.balanceCache &&
      Date.now() - this.balanceCache.checkedAt.getTime() < BALANCE_CACHE_MS;
    if (fresh && !force && this.balanceCache) return this.balanceCache;
    const config = getSmsConfig();
    if (!config.active) {
      return {
        account: null,
        balance: null,
        error: 'NO_ACCOUNT',
        checkedAt: new Date(),
      };
    }
    const read = await this.gateway.balance(
      config.baseUrl,
      config.timeoutMs,
      config.active,
    );
    const value: SmsBalance = {
      account: config.active.name,
      balance: read.balance,
      error: read.error ?? null,
      checkedAt: new Date(),
    };
    // A balance that could not be read is not cached: the next question asks the gateway again.
    if (read.balance !== null) this.balanceCache = value;
    return value;
  }

  /**
   * Of these numbers, which would really get an SMS, and why the rest would not. The same rules `send()` applies
   * (sms-text.util's normalising and SMS_TEST_NUMBERS), so the count shown before sending is the count sent.
   */
  deliverable(numbers: readonly string[]): DeliverablePreview {
    const config = getSmsConfig();
    const testNumbers = new Set(
      [...config.testNumbers].map(
        (number) => toGatewayNumber(number) ?? number,
      ),
    );
    const ok = new Set<string>();
    let invalid = 0;
    let notInTestList = 0;
    for (const raw of numbers) {
      const number = toGatewayNumber(raw);
      if (!number) {
        invalid += 1;
        continue;
      }
      if (testNumbers.size && !testNumbers.has(number)) {
        notInTestList += 1;
        continue;
      }
      ok.add(number);
    }
    return { ok: [...ok], invalid, notInTestList };
  }

  /** Both accounts' balances as the gateway reports them (null = could not be read). No SMS, no cost. */
  async balances(): Promise<
    Array<{ account: string; balance: number | null; error?: string }>
  > {
    const config = getSmsConfig();
    const accounts = [config.active, config.fallback].filter(
      (account): account is SmsAccount => Boolean(account),
    );
    return Promise.all(
      accounts.map(async (account) => ({
        account: account.name,
        ...(await this.gateway.balance(
          config.baseUrl,
          config.timeoutMs,
          account,
        )),
      })),
    );
  }

  /** At every start: which account is live, and whether the settings can work at all. Never stops the app. */
  onApplicationBootstrap() {
    const config = getSmsConfig();
    if (!config.enabled) {
      this.logger.log(
        'SMS is off (SMS_ENABLED is not true): no SMS is sent; OTPs only appear in the dev console.',
      );
      return;
    }
    if (!config.active) {
      this.logger.error(
        'SMS_ENABLED=true but the active account has no API key or sender ID: every SMS will fail. See docs/sms-gateway.md.',
      );
      return;
    }
    const otpExample = measureSms(
      otpSms(config.brandName, '123456', getOtpConfig().expiresInSeconds),
    );
    if (otpExample.isUnicode || otpExample.segments > 1) {
      this.logger.error(
        `The OTP SMS would not fit one plain SMS (${otpExample.units} chars): shorten SMS_BRAND_NAME (English letters only). OTPs will fail until then.`,
      );
    }
    this.logger.log(
      `SMS on: account ${config.active.name} (${maskKey(config.active.apiKey)}, sender ${config.active.senderId})` +
        `, fallback ${config.fallback ? `${config.fallback.name} (${maskKey(config.fallback.apiKey)})` : 'off'}` +
        `, purposes ${[...config.allowedPurposes].join(',') || 'none'}` +
        (config.testNumbers.size
          ? `, TEST: only ${config.testNumbers.size} number(s)`
          : ''),
    );
    void this.logBalances();
  }

  /** Each account's balance in the log, with a warning when it runs low (at start, and daily from SmsBalanceScheduler). */
  async logBalances() {
    const config = getSmsConfig();
    if (!config.enabled) return;
    for (const { account, balance, error } of await this.balances()) {
      if (balance === null)
        this.logger.error(
          `SMS account ${account}: balance could not be read (${error}).`,
        );
      else if (balance < config.lowBalanceWarning)
        this.logger.warn(
          `SMS account ${account}: balance ${balance} is low (below ${config.lowBalanceWarning}). Recharge it.`,
        );
      else this.logger.log(`SMS account ${account}: balance ${balance}`);
    }
  }
}
