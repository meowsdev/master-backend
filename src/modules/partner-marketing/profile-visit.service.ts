import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { VisitSource } from './visitor-key';

/**
 * What a partner's shared link brings in (owner, 2026-12-31).
 *
 * Four different numbers, because they answer four different questions:
 *  - **clicks**: somebody pressed `supeer.app/r/<code>`. Counted on our own server, before the page exists;
 *    a link shared in WhatsApp cannot be counted any other way.
 *  - **arrivals**: the profile page was really served. Clicks minus arrivals is the people who gave up.
 *  - **views**: they were still there after 15 seconds, so they read it instead of bouncing.
 *  - **visitors**: different people, by `visitorKey` -- one person refreshing five times is one visitor.
 *
 * None of it ever reaches `PartnerDispatchStats` or the partner's level. Clicks can be bought; the order a
 * partner gets is not for sale (owner, 2026-12-31).
 */
@Injectable()
export class ProfileVisitService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The short link was pressed. Makes the visit row now, so the click is counted even if the page never
   * loads, and hands back the row's id for the page to finish.
   */
  async recordClick(
    code: string,
    visitor: { visitorKey: string; source: VisitSource; isRobot: boolean },
  ) {
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { shareCode: code },
      select: { id: true, user: { select: { username: true, id: true } } },
    });
    if (!partner) throw new NotFoundException('This link is not in use');

    // A preview fetcher or a browser's prefetch still gets sent on its way; it is simply not a click.
    const visit = visitor.isRobot
      ? null
      : await this.prisma.profileVisit.create({
          data: {
            partnerId: partner.id,
            visitorKey: visitor.visitorKey,
            source: visitor.source,
            clickedAt: new Date(),
          },
          select: { id: true },
        });

    return {
      visitId: visit?.id ?? null,
      username: partner.user.username,
      userId: partner.user.id,
    };
  }

  /**
   * The page was served. With a `visitId` from the click it finishes that row; without one the profile was
   * opened directly (a bookmark, a typed address, a search result) and the visit starts here.
   */
  async recordArrival(data: {
    partnerId: string;
    visitorKey: string;
    source: VisitSource;
    isRobot: boolean;
    visitId?: string;
  }) {
    if (data.isRobot) return { visitId: null };

    if (data.visitId) {
      const claimed = await this.prisma.profileVisit.updateMany({
        where: {
          id: data.visitId,
          partnerId: data.partnerId,
          arrivedAt: null,
        },
        data: { arrivedAt: new Date() },
      });
      // A reload of the same link, or somebody else's visit id: fall through and count a fresh arrival.
      if (claimed.count === 1)
        return { visitId: data.visitId as string | null };
    }

    const visit = await this.prisma.profileVisit.create({
      data: {
        partnerId: data.partnerId,
        visitorKey: data.visitorKey,
        source: data.source,
        arrivedAt: new Date(),
      },
      select: { id: true },
    });
    return { visitId: visit.id };
  }

  /** Fifteen seconds in, the page says so. Written once: a second beacon changes nothing. */
  async markViewed(visitId: string) {
    await this.prisma.profileVisit.updateMany({
      where: { id: visitId, viewedAt: null },
      data: { viewedAt: new Date() },
    });
    return { success: true };
  }
}
