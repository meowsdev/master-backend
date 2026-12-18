import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  COMPANY_SETTING_KEY,
  readSetting,
  writeSetting,
} from '../../common/setting-store';
import { UpdateCompanyProfileDto } from './dto/update-company-profile.dto';
import { CompanyShowcase, cleanShowcase } from './company-showcase';
import {
  CreateCompanyReviewDto,
  UpdateCompanyReviewDto,
} from './dto/company-review.dto';

/** What is saved under the `company` key. A field missing from it was never set. */
interface StoredCompanyProfile {
  name?: string | null;
  tagline?: string | null;
  bio?: string | null;
  logoUrl?: string | null;
  showcase?: unknown;
}

export interface CompanyProfileView {
  name: string | null;
  tagline: string | null;
  bio: string | null;
  logoUrl: string | null;
  /** The Support drawer's sections; null until an admin saves them (the drawer then shows only the basics). */
  showcase: CompanyShowcase | null;
  updatedAt: Date | null;
}

const EMPTY: CompanyProfileView = {
  name: null,
  tagline: null,
  bio: null,
  logoUrl: null,
  showcase: null,
  updatedAt: null,
};

/** Blank text is stored as nothing, so a cleared field reads back as null. */
const clean = (value: string | undefined) =>
  value === undefined ? undefined : value.trim() || null;

@Injectable()
export class CompanyProfileService {
  constructor(private readonly prisma: PrismaService) {}

  /** The company profile; every field null until an admin saves one. */
  async get(): Promise<CompanyProfileView> {
    const saved = await readSetting<StoredCompanyProfile>(
      this.prisma,
      COMPANY_SETTING_KEY,
    );
    if (!saved) return EMPTY;
    const profile = saved.value;
    return {
      name: profile.name ?? null,
      tagline: profile.tagline ?? null,
      bio: profile.bio ?? null,
      logoUrl: profile.logoUrl ?? null,
      // Cleaned on the way out too, so a value written by hand can never break the drawer.
      showcase:
        profile.showcase === undefined || profile.showcase === null
          ? null
          : cleanShowcase(profile.showcase),
      updatedAt: saved.updatedAt,
    };
  }

  async update(
    dto: UpdateCompanyProfileDto,
    adminId: string,
  ): Promise<CompanyProfileView> {
    const saved = await readSetting<StoredCompanyProfile>(
      this.prisma,
      COMPANY_SETTING_KEY,
    );
    /*
     * A field the page did not send keeps what was saved, and a field it did send replaces it whole by its
     * cleaned copy. The three text columns behaved exactly this way (Prisma left `undefined` alone); spelling it
     * out is what one saved payload costs, and it is the only behaviour anything depends on here.
     */
    const value: StoredCompanyProfile = {
      ...(saved?.value ?? {}),
      ...(dto.name === undefined ? {} : { name: clean(dto.name) }),
      ...(dto.tagline === undefined ? {} : { tagline: clean(dto.tagline) }),
      ...(dto.bio === undefined ? {} : { bio: clean(dto.bio) }),
      ...(dto.logoUrl === undefined ? {} : { logoUrl: clean(dto.logoUrl) }),
      ...(dto.showcase === undefined
        ? {}
        : { showcase: cleanShowcase(dto.showcase) }),
    };
    await writeSetting(this.prisma, COMPANY_SETTING_KEY, value, adminId);
    return this.get();
  }

  /** The store reviews on the company profile, newest review date first. */
  listReviews() {
    return this.prisma.companyReview.findMany({
      orderBy: [{ reviewedAt: 'desc' }, { createdAt: 'desc' }],
      take: 200,
      select: REVIEW_SELECT,
    });
  }

  createReview(dto: CreateCompanyReviewDto, adminId: string) {
    return this.prisma.companyReview.create({
      data: {
        reviewerName: dto.reviewerName.trim(),
        reviewerPhotoUrl: clean(dto.reviewerPhotoUrl) ?? null,
        rating: dto.rating,
        text: dto.text.trim(),
        source: dto.source,
        reviewedAt: dto.reviewedAt,
        createdById: adminId,
      },
      select: REVIEW_SELECT,
    });
  }

  async updateReview(id: string, dto: UpdateCompanyReviewDto) {
    await this.findReviewOrThrow(id);
    return this.prisma.companyReview.update({
      where: { id },
      data: {
        reviewerName: dto.reviewerName?.trim(),
        reviewerPhotoUrl: clean(dto.reviewerPhotoUrl),
        rating: dto.rating,
        text: dto.text?.trim(),
        source: dto.source,
        reviewedAt: dto.reviewedAt,
      },
      select: REVIEW_SELECT,
    });
  }

  async deleteReview(id: string) {
    await this.findReviewOrThrow(id);
    await this.prisma.companyReview.delete({ where: { id } });
    return { id };
  }

  private async findReviewOrThrow(id: string) {
    const review = await this.prisma.companyReview.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!review) throw new NotFoundException('Review not found');
    return review;
  }
}

/** What a member sees of a review; who typed it in stays on the server. */
const REVIEW_SELECT = {
  id: true,
  reviewerName: true,
  reviewerPhotoUrl: true,
  rating: true,
  text: true,
  source: true,
  reviewedAt: true,
} satisfies Prisma.CompanyReviewSelect;
