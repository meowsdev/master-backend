import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { UpdateCompanyProfileDto } from './dto/update-company-profile.dto';
import { CompanyShowcase, cleanShowcase } from './company-showcase';
import {
  CreateCompanyReviewDto,
  UpdateCompanyReviewDto,
} from './dto/company-review.dto';

const PROFILE_ID = 'default';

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
    const row = await this.prisma.companyProfile.findUnique({
      where: { id: PROFILE_ID },
    });
    if (!row) return EMPTY;
    return {
      name: row.name,
      tagline: row.tagline,
      bio: row.bio,
      logoUrl: row.logoUrl,
      // Cleaned on the way out too, so a row written by hand can never break the drawer.
      showcase: row.showcase === null ? null : cleanShowcase(row.showcase),
      updatedAt: row.updatedAt,
    };
  }

  async update(
    dto: UpdateCompanyProfileDto,
    adminId: string,
  ): Promise<CompanyProfileView> {
    const data = {
      name: clean(dto.name),
      tagline: clean(dto.tagline),
      bio: clean(dto.bio),
      logoUrl: clean(dto.logoUrl),
      // Left out = unchanged; sent = replaced whole by its cleaned copy.
      showcase:
        dto.showcase === undefined
          ? undefined
          : (cleanShowcase(dto.showcase) as unknown as Prisma.InputJsonValue),
      updatedById: adminId,
    };
    await this.prisma.companyProfile.upsert({
      where: { id: PROFILE_ID },
      create: { id: PROFILE_ID, ...data },
      update: data,
    });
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
