import { Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SmsService } from '../sms/sms.service';
import { getSmsConfig } from '../sms/sms.config';
import {
  affordableMessages,
  affordableSms,
  planSmsCost,
  toPaisa,
} from '../sms/sms-cost';

/*
 * The money side of an admin broadcast: what one send will cost, whether it may go out at all, and the sending
 * itself. Its own file because broadcast.service.ts is already long, and because the figures shown in the
 * confirmation popup and the rules the sender enforces must be worked out by the same code — a popup that says one
 * thing while the server does another is worse than no popup (owner, 2026-12-19).
 */

/** What the admin sees before pressing send, and what the server checks again when they do. */
export interface BroadcastSmsPlan {
  /** Numbers that would really get it, after bad numbers and SMS_TEST_NUMBERS are taken out. */
  recipients: number;
  /** Not a Bangladeshi mobile number. */
  invalidNumbers: number;
  /** Left out because SMS_TEST_NUMBERS is set and they are not in it. */
  notInTestList: number;
  /** Parts one copy costs: 1 for short English, 3 for the same length in Bangla. */
  segmentsPerMessage: number;
  isUnicode: boolean;
  /** recipients x segmentsPerMessage: what the gateway charges for. */
  totalSms: number;
  costPerSms: number;
  /** In taka. */
  totalCost: number;
  /** The sending account's balance in taka, null when the gateway could not be read. */
  balance: number | null;
  balanceAccount: string | null;
  balanceError: string | null;
  balanceCheckedAt: string;
  /** What the balance still pays for, before this send. */
  affordableSms: number;
  affordableMessages: number;
  /** The balance this send would leave behind, null when it is unknown. */
  balanceAfter: number | null;
  /** Below this, broadcast SMS stops so the login OTP keeps working. */
  minBalance: number;
  /** Empty when it may go out. Each line is shown to the admin as it is. */
  blockers: string[];
  canSend: boolean;
}

/** The outcome written to Broadcast.smsStatus. SmsLog keeps the per-number detail. */
export const BROADCAST_SMS_STATUS = {
  none: 'NONE',
  sent: 'SENT',
  partial: 'PARTIAL',
  failed: 'FAILED',
  lowBalance: 'LOW_BALANCE',
  blocked: 'BLOCKED',
} as const;

const taka = (amount: number) => `Tk ${toPaisa(amount)}`;

/**
 * Works out one send from the numbers it would go to. Reads the balance (cached for a minute inside SmsService), so
 * it is cheap enough for the admin's panel to ask on every change of the audience.
 */
export async function buildSmsPlan(
  sms: SmsService,
  message: string,
  numbers: readonly string[],
): Promise<BroadcastSmsPlan> {
  const config = getSmsConfig();
  const delivery = sms.deliverable(numbers);
  const cost = planSmsCost(message, delivery.ok.length, config.costPerSms);
  const { account, balance, error, checkedAt } = await sms.activeBalance();

  const blockers: string[] = [];
  if (!config.enabled)
    blockers.push('SMS is switched off on the server (SMS_ENABLED).');
  else if (!config.active)
    blockers.push('No SMS account is set up (API key or sender ID missing).');
  else if (!config.allowedPurposes.has('BROADCAST'))
    blockers.push(
      'Broadcast SMS is not switched on yet (SMS_ALLOWED_PURPOSES).',
    );
  if (delivery.ok.length === 0)
    blockers.push(
      delivery.notInTestList > 0
        ? 'The server only sends SMS to its test numbers (SMS_TEST_NUMBERS), and nobody chosen is on that list.'
        : 'No valid mobile number in this selection.',
    );
  if (cost.segmentsPerMessage > config.maxSegments)
    blockers.push(
      `The message is ${cost.segmentsPerMessage} SMS long; the limit is ${config.maxSegments}. Shorten it${cost.isUnicode ? ', or write it in English (Bangla costs one SMS per 70 characters)' : ''}.`,
    );
  if (balance === null)
    blockers.push(
      `The balance could not be read from the gateway (${error ?? 'unknown'}), so nothing is sent.`,
    );
  else if (balance < config.minBalance)
    blockers.push(
      `Balance ${taka(balance)} is below the ${taka(config.minBalance)} floor. Recharge first: below it only the login OTP keeps sending.`,
    );
  else if (cost.totalCost > balance)
    blockers.push(
      `This send costs ${taka(cost.totalCost)} but only ${taka(balance)} is left.`,
    );

  return {
    recipients: delivery.ok.length,
    invalidNumbers: delivery.invalid,
    notInTestList: delivery.notInTestList,
    segmentsPerMessage: cost.segmentsPerMessage,
    isUnicode: cost.isUnicode,
    totalSms: cost.totalSms,
    costPerSms: cost.costPerSms,
    totalCost: cost.totalCost,
    balance,
    balanceAccount: account,
    balanceError: error,
    balanceCheckedAt: checkedAt.toISOString(),
    affordableSms:
      balance === null ? 0 : affordableSms(balance, config.costPerSms),
    affordableMessages:
      balance === null
        ? 0
        : affordableMessages(
            balance,
            config.costPerSms,
            cost.segmentsPerMessage,
          ),
    balanceAfter: balance === null ? null : toPaisa(balance - cost.totalCost),
    minBalance: config.minBalance,
    blockers,
    canSend: blockers.length === 0,
  };
}

/**
 * Sends the SMS half of one broadcast and says what became of it.
 *
 * Numbers this very broadcast already reached are skipped, read back from SmsLog, so a server that restarted
 * half way through a send does not charge the owner twice for the same notice — the same guard the app half uses
 * against the Support messages it already wrote.
 *
 * The balance is read again, uncached, right before the money is spent: a confirmation popup from five minutes ago
 * is not proof that the balance is still above the floor.
 */
export async function sendBroadcastSms(
  deps: { prisma: PrismaService; sms: SmsService; logger: Logger },
  broadcast: { id: string; message: string; createdAt: Date },
  numbers: readonly string[],
): Promise<string> {
  const { prisma, sms, logger } = deps;
  const config = getSmsConfig();
  const { balance } = await sms.activeBalance(true);
  if (balance !== null && balance < config.minBalance) {
    logger.warn(
      `Broadcast ${broadcast.id}: SMS skipped, balance ${balance} is below the ${config.minBalance} floor.`,
    );
    return BROADCAST_SMS_STATUS.lowBalance;
  }

  const alreadySent = new Set(
    (
      await prisma.smsLog.findMany({
        where: {
          purpose: 'BROADCAST',
          text: broadcast.message,
          status: 'SENT',
          createdAt: { gte: broadcast.createdAt },
        },
        select: { toNumber: true },
      })
    ).map((row) => row.toNumber),
  );
  const { ok } = sms.deliverable(numbers);
  const pending = ok.filter((number) => !alreadySent.has(number));
  if (pending.length === 0) return BROADCAST_SMS_STATUS.sent;

  const result = await sms.send({
    purpose: 'BROADCAST',
    to: pending,
    text: broadcast.message,
  });
  if (result.sent === 0) return BROADCAST_SMS_STATUS.failed;
  return result.failed > 0 || result.skipped > 0
    ? BROADCAST_SMS_STATUS.partial
    : BROADCAST_SMS_STATUS.sent;
}
