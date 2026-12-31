import {
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { UserStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { USER_PRESENCE } from '../chat/user-presence';
import type { UserPresence } from '../chat/user-presence';
import { newShareCode } from './share-code';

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
    const user = await this.prisma.user.findFirst({
      where: {
        username,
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
          service: {
            select: { id: true, name: true, nameBn: true, categoryId: true },
          },
        },
      }),
      this.prisma.orderReview.count({ where: publishedReviewsOf(profile.id) }),
      this.prisma.orderReview.findMany({
        where: publishedReviewsOf(profile.id),
        orderBy: { publishedAt: 'desc' },
        take: 5,
        select: { id: true, rating: true, comment: true, publishedAt: true },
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
      skills: skills.map((skill) => skill.service),
      reviewCount,
      // The reviewer is never named: a public page says what was said, not who said it.
      reviews: reviews.map((review) => ({
        id: review.id,
        rating: review.rating,
        comment: review.comment,
        at: review.publishedAt,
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
