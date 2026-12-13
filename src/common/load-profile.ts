import { BadRequestException, NotFoundException } from '@nestjs/common';

/**
 * Fetch a provider / technician / customer profile by id, or refuse.
 *
 * `assertProvider` existed twice, byte-identical, in `active-chat-slot` and `customer-retention`, and
 * `provider-review` had a third near-copy. The message and the status code differ between callers, so
 * both stay the caller's choice and only the lookup is shared.
 */

type ProfileFinder<K extends string> = Record<
  K,
  {
    findUnique: (args: {
      where: { id: string };
      select: { id: true };
    }) => Promise<{ id: string } | null>;
  }
>;

/** Throws `BadRequestException` — the wording and status the existing copies used. */
export async function assertProviderExists(
  client: ProfileFinder<'providerProfile'>,
  providerId: string,
  message = 'Provider profile not found',
): Promise<void> {
  const provider = await client.providerProfile.findUnique({
    where: { id: providerId },
    select: { id: true },
  });
  if (!provider) throw new BadRequestException(message);
}

/** Same lookup, for callers that answer 404 rather than 400. */
export async function requireProviderExists(
  client: ProfileFinder<'providerProfile'>,
  providerId: string,
  message = 'Provider profile not found',
): Promise<void> {
  const provider = await client.providerProfile.findUnique({
    where: { id: providerId },
    select: { id: true },
  });
  if (!provider) throw new NotFoundException(message);
}

type CustomerFinder = ProfileFinder<'customerProfile'>;

/**
 * `assertCustomer` existed byte-identical in four services (`active-chat-slot`, `customer-retention`,
 * `orders.helpers`, `provider-review`). One lookup now, the message still the caller's choice.
 */
export async function assertCustomerExists(
  client: CustomerFinder,
  customerId: string,
  message = 'Customer profile not found',
): Promise<void> {
  const customer = await client.customerProfile.findUnique({
    where: { id: customerId },
    select: { id: true },
  });
  if (!customer) throw new BadRequestException(message);
}

type ServiceFinder = {
  service: {
    findFirst: (args: {
      where: { id: string; isActive: true; isDeleted: false };
      select: { id: true };
    }) => Promise<{ id: string } | null>;
  };
};

/**
 * "A service you may still order from": active and not deleted. The same three-condition lookup sat in
 * `active-chat-slot`, `orders.helpers` and `service-assignee`; if the rule ever changes, it changes here.
 */
export async function assertServiceAvailable(
  client: ServiceFinder,
  serviceId: string,
  message = 'Service is unavailable',
): Promise<void> {
  const service = await client.service.findFirst({
    where: { id: serviceId, isActive: true, isDeleted: false },
    select: { id: true },
  });
  if (!service) throw new BadRequestException(message);
}
