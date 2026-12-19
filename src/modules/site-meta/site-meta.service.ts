import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  SITE_META_SETTING_KEY,
  readSetting,
  writeSetting,
} from '../../common/setting-store';
import { UpdateSiteMetaDto } from './dto/update-site-meta.dto';

/** What is saved under the `siteMeta` key. A field missing from it was never set. */
interface StoredSiteMeta {
  shareTitle?: string | null;
  shareDescription?: string | null;
  shareImageUrl?: string | null;
  faviconUrl?: string | null;
}

export interface SiteMetaView extends Required<StoredSiteMeta> {
  /** When it last changed, so the web app can give a new picture a new address and beat the browser's cache. */
  updatedAt: Date | null;
}

const EMPTY: SiteMetaView = {
  shareTitle: null,
  shareDescription: null,
  shareImageUrl: null,
  faviconUrl: null,
  updatedAt: null,
};

/** Blank text is stored as nothing, so a cleared field reads back as null. */
const clean = (value: string | undefined) =>
  value === undefined ? undefined : value.trim() || null;

/**
 * What a shared link shows (owner, 2026-12-19): the title, the line under it, the big picture of the card, and the
 * browser tab's icon. Facebook, WhatsApp and the rest read these out of the page's HTML, so the web app puts them
 * there at render time; nothing here is shown inside the app itself.
 *
 * Every field is optional and starts empty: an empty one means "keep the built-in wording and pictures", so the
 * site that is live today looks exactly as it does until an admin fills one in.
 */
@Injectable()
export class SiteMetaService {
  constructor(private readonly prisma: PrismaService) {}

  async get(): Promise<SiteMetaView> {
    const saved = await readSetting<StoredSiteMeta>(
      this.prisma,
      SITE_META_SETTING_KEY,
    );
    if (!saved) return EMPTY;
    const meta = saved.value;
    return {
      shareTitle: meta.shareTitle ?? null,
      shareDescription: meta.shareDescription ?? null,
      shareImageUrl: meta.shareImageUrl ?? null,
      faviconUrl: meta.faviconUrl ?? null,
      updatedAt: saved.updatedAt,
    };
  }

  async update(dto: UpdateSiteMetaDto, adminId: string): Promise<SiteMetaView> {
    const saved = await readSetting<StoredSiteMeta>(
      this.prisma,
      SITE_META_SETTING_KEY,
    );
    // A field the page did not send keeps what was saved; one it did send replaces it by its cleaned copy.
    const value: StoredSiteMeta = {
      ...(saved?.value ?? {}),
      ...(dto.shareTitle === undefined
        ? {}
        : { shareTitle: clean(dto.shareTitle) }),
      ...(dto.shareDescription === undefined
        ? {}
        : { shareDescription: clean(dto.shareDescription) }),
      ...(dto.shareImageUrl === undefined
        ? {}
        : { shareImageUrl: clean(dto.shareImageUrl) }),
      ...(dto.faviconUrl === undefined
        ? {}
        : { faviconUrl: clean(dto.faviconUrl) }),
    };
    await writeSetting(this.prisma, SITE_META_SETTING_KEY, value, adminId);
    return this.get();
  }
}
