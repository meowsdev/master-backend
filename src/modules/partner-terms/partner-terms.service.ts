import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { KycStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { TermsSection } from './terms-section';

export interface PartnerTerms {
  version: number;
  title: string;
  sections: TermsSection[];
  publishedAt: Date;
}

type Client =
  | Pick<PrismaService, 'partnerTermsAcceptance' | 'partnerKyc'>
  | Prisma.TransactionClient;

/*
 * The partner terms (conduct and liability). An admin publishes new versions; nothing is ever edited or deleted,
 * so what each partner accepted can always be shown. Partners accept them with their KYC, and an approved
 * partner is asked once to accept each newer version. Every acceptance is recorded (PartnerTermsAcceptance).
 */
@Injectable()
export class PartnerTermsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The version partners must accept now, or null when an admin has published none (owner, 2026-12-17: the terms
   * are the office's own text and come only from the database; nothing is shown before they are written).
   */
  async current(): Promise<PartnerTerms | null> {
    const row = await this.prisma.partnerTermsVersion.findFirst({
      orderBy: { version: 'desc' },
    });
    return row
      ? {
          version: row.version,
          title: row.title,
          sections: row.sections as unknown as TermsSection[],
          publishedAt: row.createdAt,
        }
      : null;
  }

  /** Admin: every version an admin has published, newest first. */
  async versions(): Promise<PartnerTerms[]> {
    const rows = await this.prisma.partnerTermsVersion.findMany({
      orderBy: { version: 'desc' },
    });
    return rows.map((row) => ({
      version: row.version,
      title: row.title,
      sections: row.sections as unknown as TermsSection[],
      publishedAt: row.createdAt,
    }));
  }

  /** Admin: a new version from the edited text. Approved partners are asked to accept it on their next visit. */
  async publish(
    input: { title: string; sections: TermsSection[] },
    adminId: string,
  ): Promise<PartnerTerms> {
    const title = input.title.trim();
    const sections = input.sections
      .map((section) => ({
        heading: section.heading.trim(),
        points: section.points.map((point) => point.trim()).filter(Boolean),
      }))
      .filter((section) => section.heading && section.points.length > 0);
    if (!title) throw new BadRequestException('Write a title');
    if (sections.length === 0)
      throw new BadRequestException(
        'Add at least one section with a heading and a point',
      );

    // The first text an admin writes is version 1; there is no built-in one before it.
    const next = ((await this.current())?.version ?? 0) + 1;
    try {
      const row = await this.prisma.partnerTermsVersion.create({
        data: {
          version: next,
          title,
          sections: sections,
          createdById: adminId,
        },
      });
      return {
        version: row.version,
        title: row.title,
        sections,
        publishedAt: row.createdAt,
      };
    } catch (error) {
      // Two admins saving at once: the second gets the same number and must look at the new version first.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'Someone published a new version just now. Reload and check it before saving.',
        );
      }
      throw error;
    }
  }

  /** The partner's side: the current terms and whether they still have to accept them. */
  async mine(userId: string) {
    const [terms, partner] = await Promise.all([
      this.current(),
      this.partnerOf(userId),
    ]);
    const acceptedVersion = partner.kyc?.termsVersion
      ? Number(partner.kyc.termsVersion)
      : null;
    return {
      terms,
      acceptedVersion,
      // Only a verified partner is asked again; everyone else accepts with their KYC. With no terms published,
      // nobody is asked for anything.
      needsAcceptance:
        terms !== null &&
        partner.kyc?.status === KycStatus.APPROVED &&
        acceptedVersion !== terms.version,
    };
  }

  /** The partner accepts the version on their screen. It must still be the current one. */
  async accept(userId: string, version: number) {
    const [terms, partner] = await Promise.all([
      this.current(),
      this.partnerOf(userId),
    ]);
    if (!terms)
      throw new ConflictException(
        'No partner terms have been published yet. The office must publish them first.',
      );
    if (version !== terms.version)
      throw new ConflictException(
        'The terms changed again. Read the new version and accept it.',
      );
    await this.prisma.$transaction(async (tx) =>
      this.recordAcceptance(tx, partner.id, version),
    );
    return this.mine(userId);
  }

  /** Keeps an acceptance as proof, and on the KYC the latest version accepted. */
  async recordAcceptance(client: Client, partnerId: string, version: number) {
    await client.partnerTermsAcceptance.create({
      data: { partnerId, version },
    });
    await client.partnerKyc.updateMany({
      where: { partnerId },
      data: { termsVersion: String(version), termsAcceptedAt: new Date() },
    });
  }

  private async partnerOf(userId: string) {
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        kyc: { select: { status: true, termsVersion: true } },
      },
    });
    if (!partner) throw new NotFoundException('Partner profile not found');
    return partner;
  }
}
