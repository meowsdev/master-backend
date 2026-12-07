import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { SaveSitePageDto } from './dto/site-page.dto';
import {
  isSitePageKey,
  SITE_PAGE_KEYS,
  SitePageContact,
  SitePageKey,
  SitePageSection,
} from './site-pages.constants';

export interface SitePageView {
  key: SitePageKey;
  title: string;
  intro: string;
  sections: SitePageSection[];
  contact: SitePageContact | null;
  /** null: never saved yet. */
  updatedAt: Date | null;
}

type SitePageRow = {
  key: string;
  title: string;
  intro: string;
  sections: Prisma.JsonValue;
  contact: Prisma.JsonValue;
  updatedAt: Date;
};

const toView = (row: SitePageRow): SitePageView => ({
  key: row.key as SitePageKey,
  title: row.title,
  intro: row.intro,
  sections: Array.isArray(row.sections)
    ? (row.sections as unknown as SitePageSection[])
    : [],
  contact:
    row.contact && typeof row.contact === 'object'
      ? (row.contact as unknown as SitePageContact)
      : null,
  updatedAt: row.updatedAt,
});

/*
 * The website's information pages (About Us, Contact Us, Terms, Privacy, Refund, Delivery), written by an admin in
 * Settings. A page that was never saved has no row; reads say so (null), they never make up wording.
 */
@Injectable()
export class SitePagesService {
  constructor(private readonly prisma: PrismaService) {}

  private assertKey(key: string): SitePageKey {
    const upper = key.toUpperCase();
    if (!isSitePageKey(upper)) throw new NotFoundException('Page not found');
    return upper;
  }

  /** Admin: every page in Settings order, with whether it was saved. */
  async list(): Promise<
    { key: SitePageKey; title: string | null; updatedAt: Date | null }[]
  > {
    const rows = await this.prisma.sitePage.findMany({
      select: { key: true, title: true, updatedAt: true },
    });
    return SITE_PAGE_KEYS.map((key) => {
      const row = rows.find((item) => item.key === key);
      return {
        key,
        title: row?.title ?? null,
        updatedAt: row?.updatedAt ?? null,
      };
    });
  }

  /** One page as saved, or null when it was never written. */
  async get(key: string): Promise<SitePageView | null> {
    const row = await this.prisma.sitePage.findUnique({
      where: { key: this.assertKey(key) },
    });
    return row ? toView(row) : null;
  }

  async save(
    key: string,
    dto: SaveSitePageDto,
    adminId: string,
  ): Promise<SitePageView> {
    const pageKey = this.assertKey(key);
    // Empty sections (no heading and no text) are dropped; contact details only belong to Contact Us.
    const sections = dto.sections
      .map((section) => ({
        heading: section.heading.trim(),
        body: section.body.trim(),
      }))
      .filter((section) => section.heading || section.body);
    const contact =
      pageKey === 'CONTACT' && dto.contact
        ? {
            address: dto.contact.address.trim(),
            phone: dto.contact.phone.trim(),
            email: dto.contact.email.trim(),
            hours: dto.contact.hours.trim(),
          }
        : null;
    const data = {
      title: dto.title.trim(),
      intro: dto.intro.trim(),
      sections: sections as unknown as Prisma.InputJsonValue,
      contact: contact
        ? (contact as unknown as Prisma.InputJsonValue)
        : Prisma.DbNull,
      updatedById: adminId,
    };
    const row = await this.prisma.sitePage.upsert({
      where: { key: pageKey },
      create: { key: pageKey, ...data },
      update: data,
    });
    return toView(row);
  }
}
