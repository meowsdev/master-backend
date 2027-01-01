import {
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, UserStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { reviewerName } from '../catalog/catalog-view';
import { USER_PRESENCE } from '../chat/user-presence';
import type { UserPresence } from '../chat/user-presence';
import { newShareCode } from './share-code';
import {
  cleanPartnerShowcase,
  withoutContactLinks,
  type PartnerShowcase,
} from './partner-showcase';

/**
 * A partner's **public** profile page: the one they share to market themselves (owner, 2026-12-31).
 *
 * Not to be confused with `modules/public-profile`, which is the profile card **inside** the app -- that one
 * needs an account and only opens for somebody you share an order or a chat with. This one is the page an
 * address bar reaches with nobody signed in at all, which is why it carries far less.
 *
 * **It is open to anybody**, signed in or not -- a link that needs an account is a link nobody can share.
 * So it answers with **nothing private**: no mobile number, no address, no email, no due or wallet figure.
 * That is the same rule the partner directory was put under when the Inbox became its first caller.
 *
 * It does carry the **level badge** (owner, 2026-12-31): "New partner / Level 1 / Level 2 / Top rated" is
 * what a visitor is meant to read, and it was the one thing held back until he said so. The numbers behind
 * the level -- response rate, punctuality, success score -- stay where they were, out of sight.
 */
@Injectable()
export class PartnerPageService {
  constructor(
    private readonly prisma: PrismaService,
    /* Optional everywhere presence is read: with no sockets wired in, nobody is online -- the safe answer. */
    @Optional()
    @Inject(USER_PRESENCE)
    private readonly presence?: UserPresence,
  ) {}

  /** The card, by the name in the address bar. Only a partner whose partner side is open has one. */
  async byUsername(username: string) {
    return this.cardBy({ username });
  }

  /**
   * The same card, found by the account id: what the app's partner directory holds (owner, 2027-01-01).
   * A partner who has not set a username yet has no address-bar name, and the app must still be able to
   * open them. Nothing extra is answered here -- it is the one card, through a second door.
   *
   * It records no visit: an arrival is what a **shared link** brought in, and a tap inside the app is not
   * that. Counting it here would quietly change what the partner's own numbers mean.
   */
  async byUserId(userId: string) {
    return this.cardBy({ id: userId });
  }

  private async cardBy(who: { username: string } | { id: string }) {
    const user = await this.prisma.user.findFirst({
      where: {
        ...who,
        status: UserStatus.ACTIVE,
        partnerProfile: { is: { partnerStatus: UserStatus.ACTIVE } },
      },
      select: {
        id: true,
        name: true,
        username: true,
        profilePhoto: true,
        isVerified: true,
        isPayVerified: true,
        createdAt: true,
        partnerProfile: {
          select: {
            id: true,
            kind: true,
            bio: true,
            companyName: true,
            level: true,
            rating: true,
            totalCompletedOrders: true,
            experienceYears: true,
            isAvailable: true,
            showcase: true,
          },
        },
      },
    });
    if (!user?.partnerProfile) throw new NotFoundException('Profile not found');
    const profile = user.partnerProfile;

    const [skills, reviewCount, reviews] = await Promise.all([
      this.prisma.serviceAssignee.findMany({
        where: {
          userId: user.id,
          isActive: true,
          service: { isActive: true, isDeleted: false },
        },
        orderBy: { createdAt: 'asc' },
        select: {
          /*
           * The picture and the price as well (owner, 2027-01-01): the public page lists these down its left
           * side the way the app's catalogue does, and a row with only a name is not something a visitor can
           * choose from. All three are already public on the service pages; nothing private is added here.
           */
          service: {
            select: {
              id: true,
              name: true,
              nameBn: true,
              categoryId: true,
              imageUrl: true,
              basePrice: true,
              isFixedPrice: true,
            },
          },
        },
      }),
      this.prisma.orderReview.count({ where: publishedReviewsOf(profile.id) }),
      this.prisma.orderReview.findMany({
        where: publishedReviewsOf(profile.id),
        orderBy: { publishedAt: 'desc' },
        take: 5,
        select: {
          id: true,
          rating: true,
          comment: true,
          publishedAt: true,
          /*
           * Who said it and what it was for (owner, 2027-01-01): a review with no face and no name reads
           * like something we wrote ourselves. The same three the catalog's review list already publishes --
           * first name, picture, the work it was given on -- and nothing more of the client than that.
           */
          client: {
            select: { user: { select: { name: true, profilePhoto: true } } },
          },
          order: {
            select: {
              completedAt: true,
              category: { select: { name: true, nameBn: true } },
            },
          },
        },
      }),
    ]);

    return {
      // The partner profile id is deliberately absent: a public page hands out no internal id but the user's,
      // which is what opening a chat with them needs.
      userId: user.id,
      username: user.username,
      name: user.name,
      companyName: profile.companyName,
      profilePhoto: user.profilePhoto,
      bio: profile.bio,
      kind: profile.kind,
      rating: Number(profile.rating),
      // The badge clients read. What decided it is not published with it.
      level: profile.level,
      completedOrders: profile.totalCompletedOrders,
      experienceYears: profile.experienceYears,
      isAvailable: profile.isAvailable,
      isVerified: user.isVerified,
      isPayVerified: user.isPayVerified,
      // Whether an answer comes now or waits: the thing a visitor wants before they write (owner, 2026-12-31).
      isOnline: this.presence?.isUserOnline(user.id) ?? false,
      memberSince: user.createdAt,
      // Their own page, in their own words: cleaned on the way out as well, so a row saved by an older
      // shape of the editor can never reach the page as something it does not know how to draw -- and with
      // their outside links taken off it, because a public page gives no way to reach them beside the app
      // (owner, 2027-01-01; `withoutContactLinks`).
      showcase: withoutContactLinks(cleanPartnerShowcase(profile.showcase)),
      skills: skills.map(({ service }) => ({
        ...service,
        basePrice: Number(service.basePrice),
      })),
      reviewCount,
      /*
       * Who said it, their picture, the stars, the work it was for and when (owner, 2027-01-01). The name is
       * the first name alone (`reviewerName`), as every other review list in the app shows it: enough for a
       * visitor to see a real person wrote this, never the client's full name.
       */
      reviews: reviews.map((review) => ({
        id: review.id,
        rating: review.rating,
        comment: review.comment,
        at: review.publishedAt ?? review.order.completedAt,
        reviewerName: reviewerName(review.client.user.name),
        reviewerPicture: review.client.user.profilePhoto ?? null,
        // What the review was given on, so "where is this from" has an answer. Null on an older order.
        serviceName: review.order.category?.name ?? null,
        serviceNameBn: review.order.category?.nameBn ?? null,
      })),
    };
  }

  /**
   * This partner's own share link, made the first time they ask for it. A code is given out once and kept,
   * so a link already printed on a card or sitting in somebody's chat never stops working.
   */
  async linkForUser(userId: string) {
    const profile = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        shareCode: true,
        isDiscoverable: true,
        user: { select: { username: true } },
      },
    });
    if (!profile) throw new NotFoundException('You have no partner profile');

    const shareCode = profile.shareCode ?? (await this.giveCode(profile.id));
    return {
      shareCode,
      username: profile.user.username,
      isDiscoverable: profile.isDiscoverable,
    };
  }

  /**
   * The partner's own "find me" switch (owner, 2026-12-31). Off: clients do not find them in the directory
   * and cannot start a chat from it. Their public page still opens for anybody holding the link, and the
   * threads they already have are untouched -- somebody they are talking to is not somebody to disappear on.
   *
   * It is **not** `isAvailable`: that one is dispatch's, the system turns it off by itself (a wallet in the
   * red, a legal block), and it decides whether orders reach them at all. Switching off here costs a partner
   * no work that was already coming to them.
   */
  async setDiscoverable(userId: string, isDiscoverable: boolean) {
    const profile = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!profile) throw new NotFoundException('You have no partner profile');

    await this.prisma.partnerProfile.update({
      where: { id: profile.id },
      data: { isDiscoverable },
    });
    return { isDiscoverable };
  }

  /**
   * What this partner has written on their own page, for their editor to open. Cleaned on the way out as
   * well as on the way in, so the editor and the page are always shown the very same shape.
   */
  async showcaseForUser(userId: string): Promise<PartnerShowcase> {
    const profile = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: { showcase: true },
    });
    if (!profile) throw new NotFoundException('You have no partner profile');
    return cleanPartnerShowcase(profile.showcase);
  }

  /**
   * Save it. Whatever arrived is cleaned first and written **whole**, so the column never holds half of an
   * older shape beside half of a newer one -- the same way the company profile's showcase is saved.
   */
  async saveShowcase(
    userId: string,
    input: unknown,
  ): Promise<PartnerShowcase> {
    const profile = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!profile) throw new NotFoundException('You have no partner profile');

    const showcase = cleanPartnerShowcase(input);
    await this.prisma.partnerProfile.update({
      where: { id: profile.id },
      // A plain object of strings and arrays by construction, which is what Prisma's Json input means;
      // the interface simply has no index signature to say so.
      data: { showcase: showcase as unknown as Prisma.InputJsonObject },
    });
    return showcase;
  }

  /** This user's partner profile id, which the visit rows are filed under. */
  async partnerIdOf(userId: string): Promise<string> {
    const profile = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!profile) throw new NotFoundException('Profile not found');
    return profile.id;
  }

  /** Tries a fresh code until one is free. Eight characters of 32: a clash is rare, not impossible. */
  private async giveCode(partnerId: string): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const shareCode = newShareCode();
      const taken = await this.prisma.partnerProfile.findUnique({
        where: { shareCode },
        select: { id: true },
      });
      if (taken) continue;
      await this.prisma.partnerProfile.update({
        where: { id: partnerId },
        data: { shareCode },
      });
      return shareCode;
    }
    throw new NotFoundException('Could not make a link, please try again');
  }
}

/** A review the public may read: published, public, and not hidden by an admin. */
const publishedReviewsOf = (partnerId: string) => ({
  partnerId,
  side: 'OF_PARTNER' as const,
  isPublic: true,
  status: UserStatus.ACTIVE,
  publishedAt: { not: null },
});
