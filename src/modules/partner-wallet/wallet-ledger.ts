import { Prisma } from '@prisma/client';
import { DAY_MS } from '../../common/time';

/**
 * The partner's wallet in one number (PartnerProfile.walletBalance):
 *   + their share of online money (online advance, online payment, online tip) when an order is settled
 *   − the platform's commission on every settled order, cash or online
 *   − withdrawals (held when requested, given back if rejected or cancelled)
 *   + dues they paid off
 * Negative = they owe the platform (cash jobs' commission) and get no new orders. Positive = theirs to withdraw
 * once the clearance period of each credit has passed.
 */

type Tx = Prisma.TransactionClient;

/** Days an online credit waits before it can be withdrawn. Matches the 7-day warranty: a job can still come back. */
export const clearanceDays = () => {
  const days = Number(process.env.WALLET_CLEARANCE_DAYS);
  return Number.isFinite(days) && days >= 0 ? days : 7;
};

/** The smallest withdrawal, in taka. */
export const minWithdrawalAmount = () =>
  Number(process.env.WITHDRAWAL_MIN_AMOUNT) || 500;

/** Moves the wallet by `delta` and keeps the negative-balance block in step with it. Returns the new balance. */
export async function changeWalletBalance(
  tx: Tx,
  partnerId: string,
  delta: number,
): Promise<number> {
  const { walletBalance } = await tx.partnerProfile.update({
    where: { id: partnerId },
    data: { walletBalance: { increment: delta } },
    select: { walletBalance: true },
  });
  const balance = Number(walletBalance);
  await tx.partnerProfile.update({
    where: { id: partnerId },
    data: { isBlockedForNegative: balance < 0, isAvailable: balance >= 0 },
  });
  return balance;
}

/**
 * Online money of one settlement reaches the partner: the whole online amount goes into the wallet (the
 * commission leaves it separately), and the part left after commission is recorded as a credit that clears
 * after clearanceDays().
 */
export async function creditOnlineMoney(
  tx: Tx,
  input: {
    partnerId: string;
    orderId: string;
    onlineAmount: number;
    commission: number;
    now?: Date;
  },
): Promise<void> {
  if (input.onlineAmount <= 0) return;
  await changeWalletBalance(tx, input.partnerId, input.onlineAmount);
  const net = input.onlineAmount - input.commission;
  if (net <= 0) return;
  const now = input.now ?? new Date();
  await tx.walletCredit.create({
    data: {
      partnerId: input.partnerId,
      orderId: input.orderId,
      amount: net,
      availableAt: new Date(now.getTime() + clearanceDays() * DAY_MS),
    },
  });
}

/** Credits still in their clearance period: in the wallet, not yet withdrawable. */
export async function pendingClearance(
  client: Pick<Tx, 'walletCredit'>,
  partnerId: string,
  now = new Date(),
): Promise<number> {
  const result = await client.walletCredit.aggregate({
    where: { partnerId, availableAt: { gt: now } },
    _sum: { amount: true },
  });
  return Number(result._sum.amount ?? 0);
}

/** What the partner can withdraw now: the balance less what is still clearing. Never below zero. */
export function withdrawableFrom(
  walletBalance: number,
  clearing: number,
): number {
  return Math.max(0, Math.min(walletBalance, walletBalance - clearing));
}

/** One step of the clearance: this much more becomes withdrawable at `availableAt`. */
export interface ClearanceStep {
  amount: number;
  availableAt: Date;
}

/**
 * When the money still held becomes withdrawable, earliest first. Worked out exactly as withdrawableFrom would see
 * it at each credit's date, so a due that already used part of a credit is never promised twice.
 */
export async function clearanceSchedule(
  client: Pick<Tx, 'walletCredit'>,
  partnerId: string,
  walletBalance: number,
  now = new Date(),
): Promise<ClearanceStep[]> {
  const credits = await client.walletCredit.findMany({
    where: { partnerId, availableAt: { gt: now } },
    orderBy: { availableAt: 'asc' },
    select: { amount: true, availableAt: true },
  });
  let stillClearing = credits.reduce(
    (sum, credit) => sum + Number(credit.amount),
    0,
  );
  let withdrawable = withdrawableFrom(walletBalance, stillClearing);
  const steps: ClearanceStep[] = [];
  for (const credit of credits) {
    stillClearing -= Number(credit.amount);
    const next = withdrawableFrom(walletBalance, stillClearing);
    if (next > withdrawable)
      steps.push({
        amount: next - withdrawable,
        availableAt: credit.availableAt,
      });
    withdrawable = next;
  }
  return steps;
}

const taka = (amount: number) =>
  `৳${Math.round(amount).toLocaleString('en-IN')}`;

/** "in 3 more days" / "today" for a step, counted in whole days from now. */
export function daysLeftText(availableAt: Date, now = new Date()): string {
  const days = Math.ceil((availableAt.getTime() - now.getTime()) / DAY_MS);
  return days <= 0 ? 'today' : `in ${days} more day${days === 1 ? '' : 's'}`;
}

/**
 * Why a withdrawal of `asked` is refused while part of the balance is still held, e.g. "You can withdraw at most
 * ৳500 now. You can withdraw the remaining ৳1,500 in 3 more days, because the revision period for that money has
 * not ended yet."
 */
export function heldWithdrawalMessage(input: {
  asked: number;
  walletBalance: number;
  available: number;
  schedule: ClearanceStep[];
  now?: Date;
}): string {
  const now = input.now ?? new Date();
  const balance = Math.max(0, input.walletBalance);
  if (input.asked > balance)
    return `Your balance is ${taka(balance)}, you cannot withdraw more than that.`;
  const nowPart =
    input.available > 0
      ? `You can withdraw at most ${taka(input.available)} now.`
      : 'No money can be withdrawn right now.';
  // Steps on the same day read as one.
  const byDay = new Map<string, number>();
  for (const step of input.schedule) {
    const label = daysLeftText(step.availableAt, now);
    byDay.set(label, (byDay.get(label) ?? 0) + step.amount);
  }
  const held = [...byDay.values()].reduce((sum, amount) => sum + amount, 0);
  if (held <= 0) return nowPart;
  const when =
    byDay.size === 1
      ? `You can withdraw the remaining ${taka(held)} ${[...byDay.keys()][0]}`
      : `You can withdraw the remaining ${taka(held)} as ${[...byDay.entries()].map(([label, amount]) => `${taka(amount)} ${label}`).join(', ')}`;
  return `${nowPart} ${when}, because the revision period for that money has not ended yet.`;
}
