import { Prisma, UserStatus } from '@prisma/client';

/**
 * Why a partner may not be given an order — the one list, for both the automatic dispatch waves and an
 * admin's manual "Send to a partner".
 *
 * `order-reassignment.service` exported this and `order-assignment.service` kept a byte-identical private
 * copy of all 14 lines. Two copies of "who may be given work" is how an admin ends up able to hand an
 * order to a banned partner that dispatch would have skipped. Moved here so neither module owns it and
 * neither has to import the other.
 */
/** Everyone's due limit in taka until an admin changes it (PlatformSetting.partnerDueLimit). */
export const DEFAULT_PARTNER_DUE_LIMIT = 2400;

/** The least a reader of the global limit must be able to do; PrismaService and a transaction both satisfy it. */
type DueLimitReader = {
  platformSetting: {
    findUnique: (args: {
      where: { id: string };
      select: { partnerDueLimit: true };
    }) => Promise<{ partnerDueLimit: number } | null>;
  };
};

/**
 * How much a partner may owe and still accept work, in taka: the one number every partner starts from. It
 * lives here, beside the rule that uses it, so the wallet guard and the assignment guard read the same thing.
 */
export async function readPartnerDueLimit(
  client: DueLimitReader,
): Promise<number> {
  const row = await client.platformSetting.findUnique({
    where: { id: 'default' },
    select: { partnerDueLimit: true },
  });
  const limit = Number(row?.partnerDueLimit);
  // No settings row, or one written before this column existed: everyone's default, never NaN.
  return Number.isFinite(limit) ? limit : DEFAULT_PARTNER_DUE_LIMIT;
}

export interface PartnerEligibility {
  isAvailable: boolean;
  isBlockedForNegative: boolean;
  /** Negative = they owe the platform. */
  walletBalance: Prisma.Decimal | number;
  /** A company employee's cash goes to a counselor, so a due never stops them (owner, 2026-12-09). */
  isCompanyEmployee: boolean;
  /** This partner's own limit in taka; null = the one everyone shares. */
  dueLimit: number | null;
  user: {
    id: string;
    status: UserStatus;
    isRestricted: boolean;
    serviceAssignments: Array<{ id: string }>;
  };
}

/** `null` means they may receive the order; a string is the reason they may not, shown to staff. */
/** What the partner owes the platform, in taka: 0 when their wallet is not in the red. */
export const dueOf = (partner: { walletBalance: Prisma.Decimal | number }) =>
  Math.max(0, -Number(partner.walletBalance));

/** The limit that applies to this partner: their own if an admin set one, else everyone's. */
export const dueLimitOf = (
  partner: { dueLimit: number | null },
  globalDueLimit: number,
) => partner.dueLimit ?? globalDueLimit;

/**
 * Whether a due stops this partner taking work (owner, 2026-12-13). Below the limit nothing changes; AT the
 * limit or over it they may no longer accept. A company employee is never stopped: their cash goes to a
 * counselor, so the wallet is not theirs to clear.
 */
export function dueStopsWork(
  partner: Pick<
    PartnerEligibility,
    'walletBalance' | 'isCompanyEmployee' | 'dueLimit'
  >,
  globalDueLimit: number,
): boolean {
  if (partner.isCompanyEmployee) return false;
  return dueOf(partner) >= dueLimitOf(partner, globalDueLimit);
}

export function partnerBlockedReason(
  partner: PartnerEligibility,
  clientUserId: string,
  isCustomService = false,
  globalDueLimit: number = DEFAULT_PARTNER_DUE_LIMIT,
): string | null {
  if (partner.user.id === clientUserId)
    return 'This is the client themselves';
  if (partner.user.status !== UserStatus.ACTIVE)
    return partner.user.status === UserStatus.BANNED
      ? 'Banned'
      : 'Blocked or inactive';
  if (partner.user.isRestricted) return 'Restricted from new orders';
  const due = dueOf(partner);
  if (dueStopsWork(partner, globalDueLimit))
    return `Owes ৳${due} — at or over the ৳${dueLimitOf(partner, globalDueLimit)} limit`;
  /*
   * A wallet in the red also turns `isAvailable` off (wallet-ledger). That alone must not stop a partner who is
   * still inside their limit, so only an unavailability with some OTHER cause counts here — the same reading
   * the dispatch query uses when it keeps offering orders to a partner who owes.
   */
  if (!partner.isAvailable && !partner.isBlockedForNegative)
    return 'Not available for orders';
  if (!isCustomService && partner.user.serviceAssignments.length === 0)
    return 'Does not offer this service';
  return null;
}
