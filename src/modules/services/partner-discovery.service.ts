import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma, ServiceKind, UserStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { USER_PRESENCE } from '../chat/user-presence';
import type { UserPresence } from '../chat/user-presence';
import { DiscoverPartnersQueryDto } from './dto/discover-partners.dto';

/**
 * The partner directory: who does this work, so a client can read them and start a chat (owner, 2026-12-31).
 *
 * It is open to a signed-out person, which is why it answers with nothing private -- no phone number, no
 * address, no email. The coordinates are read to measure the distance and are not passed on.
 *
 * **A partner who switched themselves off is not in it at all** (`isDiscoverable`, owner 2026-12-31). And the
 * ones who are show whether they are online this minute, which is also what puts them at the top: somebody
 * who can answer now is worth more to a client than somebody better rated who is asleep.
 */

/** One partner, as a card in the directory shows them. */
export interface DiscoveredPartner {
  /** Their user id: what a chat, a profile and an order are opened with. */
  userId: string;
  name: string | null;
  /** Shown instead of the name when they gave one. */
  companyName: string | null;
  profilePhoto: string | null;
  kind: ServiceKind;
  /** The stored average. 0 means nobody has rated them yet, and the card says "New". */
  rating: number;
  completedOrders: number;
  /** Taking work right now. Dispatch's own flag, not the partner's find-me switch. */
  isAvailable: boolean;
  /** Their app or page is open with working data, so a message reaches them now. */
  isOnline: boolean;
  /** What they do, in the order they set it: the line under their name. */
  skills: {
    id: string;
    name: string;
    nameBn: string | null;
    categoryId: string;
  }[];
  /** Kilometres from the coordinates the caller gave, or null when they gave none. */
  distanceKm: number | null;
}

const SKILLS = {
  where: { isActive: true, service: { isActive: true, isDeleted: false } },
  orderBy: { createdAt: 'asc' as const },
  select: {
    service: {
      select: { id: true, name: true, nameBn: true, categoryId: true },
    },
  },
};

@Injectable()
export class PartnerDiscoveryService {
  constructor(
    private readonly prisma: PrismaService,
    /*
     * Optional, as it is everywhere else presence is read: the directory must still answer when sockets are
     * not wired in (a test, a worker process). Nobody is online then, which is the safe answer, not an error.
     */
    @Optional()
    @Inject(USER_PRESENCE)
    private readonly presence?: UserPresence,
  ) {}

  async discover(
    query: DiscoverPartnersQueryDto,
  ): Promise<DiscoveredPartner[]> {
    const {
      serviceId,
      categoryId,
      kind,
      latitude,
      longitude,
      radiusKm = 25,
      search,
    } = query;

    const partners = await this.prisma.partnerProfile.findMany({
      where: {
        isBlockedForNegative: false,
        // The partner's own switch: off means clients do not find them here (owner, 2026-12-31).
        isDiscoverable: true,
        // Blocked or banned on the partner side: still a client, but not someone to hire or message.
        partnerStatus: UserStatus.ACTIVE,
        kind,
        user: {
          status: UserStatus.ACTIVE,
          name: search ? { contains: search, mode: 'insensitive' } : undefined,
          serviceAssignments: serviceId
            ? { some: { serviceId, isActive: true } }
            : categoryId
              ? { some: { service: { categoryId }, isActive: true } }
              : undefined,
        },
      },
      select: {
        kind: true,
        rating: true,
        companyName: true,
        totalCompletedOrders: true,
        isAvailable: true,
        user: {
          select: {
            id: true,
            name: true,
            profilePhoto: true,
            serviceAssignments: SKILLS,
            // Read to measure the distance below; never part of the answer.
            addresses: {
              select: { latitude: true, longitude: true, isDefault: true },
            },
          },
        },
      },
    });

    const here =
      latitude !== undefined && longitude !== undefined
        ? { latitude, longitude }
        : null;

    // One call for the whole list, never one question per partner.
    const online = this.presence
      ? this.presence.onlineUserIds(partners.map((partner) => partner.user.id))
      : new Set<string>();

    const cards = partners.map<DiscoveredPartner>((partner) => ({
      userId: partner.user.id,
      name: partner.user.name,
      companyName: partner.companyName,
      profilePhoto: partner.user.profilePhoto,
      kind: partner.kind,
      rating: Number(partner.rating),
      completedOrders: partner.totalCompletedOrders,
      isAvailable: partner.isAvailable,
      isOnline: online.has(partner.user.id),
      skills: partner.user.serviceAssignments.map((row) => row.service),
      distanceKm: here ? distanceTo(here, partner.user.addresses) : null,
    }));

    const near = here
      ? cards.filter((p) => p.distanceKm === null || p.distanceKm <= radiusKm)
      : cards;

    /*
     * Online first (owner, 2026-12-31), then still taking work, then the best rated, then the closest. The
     * order answers a client's real question in order: who can reply now, who is working at all, who is good,
     * who is near.
     */
    return near.sort((a, b) => {
      if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
      if (a.isAvailable !== b.isAvailable) return a.isAvailable ? -1 : 1;
      if (a.rating !== b.rating) return b.rating - a.rating;
      if (a.distanceKm !== null && b.distanceKm !== null) {
        return a.distanceKm - b.distanceKm;
      }
      return 0;
    });
  }
}

type Coordinates = { latitude: number; longitude: number };
type StoredAddress = {
  latitude: Prisma.Decimal | null;
  longitude: Prisma.Decimal | null;
  isDefault: boolean;
};

/** How far the partner's default address (or their first) is, to one decimal. Null when it has no coordinates. */
function distanceTo(
  here: Coordinates,
  addresses: StoredAddress[],
): number | null {
  const address = addresses.find((a) => a.isDefault) ?? addresses[0];
  if (!address?.latitude || !address?.longitude) return null;
  const km = haversineKm(here, {
    latitude: Number(address.latitude),
    longitude: Number(address.longitude),
  });
  return Number(km.toFixed(1));
}

/** The Haversine formula: the distance over the Earth's surface between two points, in kilometres. */
function haversineKm(a: Coordinates, b: Coordinates): number {
  const EARTH_RADIUS_KM = 6371;
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = radians(b.latitude - a.latitude);
  const dLon = radians(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.latitude)) *
      Math.cos(radians(b.latitude)) *
      Math.sin(dLon / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
