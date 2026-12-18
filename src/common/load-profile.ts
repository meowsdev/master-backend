import { BadRequestException, NotFoundException } from '@nestjs/common';

/**
 * Fetch a partner / specialist / client profile by id, or refuse.
 *
 * The same lookup sat byte-identical in several services. The message and the status code differ
 * between callers, so both stay the caller's choice and only the lookup is shared.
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

/** Throws `NotFoundException`; callers that want a 400 wrap the result themselves. */
export async function requirePartnerExists(
  client: ProfileFinder<'partnerProfile'>,
  partnerId: string,
  message = 'Partner profile not found',
): Promise<void> {
  const partner = await client.partnerProfile.findUnique({
    where: { id: partnerId },
    select: { id: true },
  });
  if (!partner) throw new NotFoundException(message);
}

type ClientFinder = ProfileFinder<'clientProfile'>;

/**
 * `assertClient` existed byte-identical in `orders.helpers` and `partner-review`. One lookup now,
 * the message still the caller's choice.
 */
export async function assertClientExists(
  client: ClientFinder,
  clientId: string,
  message = 'Client profile not found',
): Promise<void> {
  // `client` is the Prisma client here, so the row it finds needs a name of its own.
  const found = await client.clientProfile.findUnique({
    where: { id: clientId },
    select: { id: true },
  });
  if (!found) throw new BadRequestException(message);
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
 * `orders.helpers` and `service-assignee`; if the rule ever changes, it changes here.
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
