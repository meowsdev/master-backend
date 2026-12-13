import { UserStatus } from '@prisma/client';

/**
 * Why a partner may not be given an order — the one list, for both the automatic dispatch waves and an
 * admin's manual "Send to a partner".
 *
 * `order-reassignment.service` exported this and `order-assignment.service` kept a byte-identical private
 * copy of all 14 lines. Two copies of "who may be given work" is how an admin ends up able to hand an
 * order to a banned partner that dispatch would have skipped. Moved here so neither module owns it and
 * neither has to import the other.
 */
export interface PartnerEligibility {
  isAvailable: boolean;
  isBlockedForNegative: boolean;
  user: {
    id: string;
    status: UserStatus;
    isRestricted: boolean;
    serviceAssignments: Array<{ id: string }>;
  };
}

/** `null` means they may receive the order; a string is the reason they may not, shown to staff. */
export function partnerBlockedReason(
  partner: PartnerEligibility,
  clientUserId: string,
  isCustomService = false,
): string | null {
  if (partner.user.id === clientUserId)
    return 'This is the client themselves';
  if (partner.user.status !== UserStatus.ACTIVE)
    return partner.user.status === UserStatus.BANNED
      ? 'Banned'
      : 'Blocked or inactive';
  if (partner.user.isRestricted) return 'Restricted from new orders';
  if (partner.isBlockedForNegative) return 'Wallet is negative';
  if (!partner.isAvailable) return 'Not available for orders';
  if (!isCustomService && partner.user.serviceAssignments.length === 0)
    return 'Does not offer this service';
  return null;
}
