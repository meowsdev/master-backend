import { UserStatus } from '@prisma/client';

/**
 * Why a provider may not be given an order — the one list, for both the automatic dispatch waves and an
 * admin's manual "Send to a provider".
 *
 * `order-reassignment.service` exported this and `order-assignment.service` kept a byte-identical private
 * copy of all 14 lines. Two copies of "who may be given work" is how an admin ends up able to hand an
 * order to a banned provider that dispatch would have skipped. Moved here so neither module owns it and
 * neither has to import the other.
 */
export interface ProviderEligibility {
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
export function providerBlockedReason(
  provider: ProviderEligibility,
  customerUserId: string,
  isCustomService = false,
): string | null {
  if (provider.user.id === customerUserId)
    return 'This is the customer themselves';
  if (provider.user.status !== UserStatus.ACTIVE)
    return provider.user.status === UserStatus.BANNED
      ? 'Banned'
      : 'Blocked or inactive';
  if (provider.user.isRestricted) return 'Restricted from new orders';
  if (provider.isBlockedForNegative) return 'Wallet is negative';
  if (!provider.isAvailable) return 'Not available for orders';
  if (!isCustomService && provider.user.serviceAssignments.length === 0)
    return 'Does not offer this service';
  return null;
}
