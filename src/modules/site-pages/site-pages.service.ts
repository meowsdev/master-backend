import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  readSetting,
  readSettings,
  SITE_PAGE_KEY_PREFIX,
  sitePageSettingKey,
  writeSetting,
} from '../../common/setting-store';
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

/** What is saved under a `page:<KEY>` key. Read defensively: a payload written by hand must not break the page. */
interface StoredSitePage {
  title?: string;
  intro?: string;
  sections?: unknown;
  contact?: unknown;
}

const toView = (
  key: SitePageKey,
  saved: { value: StoredSitePage; updatedAt: Date },
): SitePageView => ({
  key,
  title: saved.value.title ?? '',
  intro: saved.value.intro ?? '',
  sections: Array.isArray(saved.value.sections)
    ? (saved.value.sections as SitePageSection[])
    : [],
  contact:
    saved.value.contact && typeof saved.value.contact === 'object'
      ? (saved.value.contact as SitePageContact)
      : null,
  updatedAt: saved.updatedAt,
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
    const rows = await readSettings<StoredSitePage>(
      this.prisma,
      SITE_PAGE_KEY_PREFIX,
    );
    return SITE_PAGE_KEYS.map((key) => {
      const row = rows.find((item) => item.key === sitePageSettingKey(key));
      return {
        key,
        title: row?.value.title ?? null,
        updatedAt: row?.updatedAt ?? null,
      };
    });
  }

  /** One page as saved, or null when it was never written. */
  async get(key: string): Promise<SitePageView | null> {
    const pageKey = this.assertKey(key);
    const saved = await readSetting<StoredSitePage>(
      this.prisma,
      sitePageSettingKey(pageKey),
    );
    return saved ? toView(pageKey, saved) : null;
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
    const saved = await writeSetting<StoredSitePage>(
      this.prisma,
      sitePageSettingKey(pageKey),
      {
        title: dto.title.trim(),
        intro: dto.intro.trim(),
        sections,
        contact,
      },
      adminId,
    );
    return toView(pageKey, saved);
  }
}
