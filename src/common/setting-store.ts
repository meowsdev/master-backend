import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/*
 * The saved settings, read and written by key.
 *
 * The company profile, the dispatch ranking weights and every written site page used to be three tables of the
 * same shape, so they are one `Setting` table now (owner, 2026-12-19). Only the reading and writing is shared
 * here: what each payload looks like, and what a missing one falls back to, stays with the service that owns it.
 * Money rates are not settings in this sense: they stay typed columns on `PlatformSetting` (AGENTS.md rule 9).
 */

/** The company profile shown in the Support drawer. */
export const COMPANY_SETTING_KEY = 'company';
/** The title, wording and pictures a shared link shows, and the browser tab's icon. */
export const SITE_META_SETTING_KEY = 'siteMeta';
/** The admin's dispatch ranking switch and weights. */
export const DISPATCH_SETTING_KEY = 'dispatch';
/** Every site page's key starts with this, so one query lists them all. */
export const SITE_PAGE_KEY_PREFIX = 'page:';
/** One written site page (About Us, Contact Us, Terms and the rest). */
export const sitePageSettingKey = (pageKey: string) =>
  `${SITE_PAGE_KEY_PREFIX}${pageKey}`;

export interface SavedSetting<T> {
  value: T;
  updatedAt: Date;
}

/** Every payload here is a JSON object; anything else is treated as not saved. */
const asObject = <T>(value: Prisma.JsonValue): T | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as unknown as T)
    : null;

/** What was saved under this key, or null when nothing was: the caller supplies the defaults. */
export async function readSetting<T>(
  prisma: PrismaService,
  key: string,
): Promise<SavedSetting<T> | null> {
  const row = await prisma.setting.findUnique({ where: { key } });
  if (!row) return null;
  const value = asObject<T>(row.value);
  return value === null ? null : { value, updatedAt: row.updatedAt };
}

/** Every setting whose key starts with `prefix`, as saved. */
export async function readSettings<T>(
  prisma: PrismaService,
  prefix: string,
): Promise<{ key: string; value: T; updatedAt: Date }[]> {
  const rows = await prisma.setting.findMany({
    where: { key: { startsWith: prefix } },
  });
  return rows.flatMap((row) => {
    const value = asObject<T>(row.value);
    return value === null
      ? []
      : [{ key: row.key, value, updatedAt: row.updatedAt }];
  });
}

/** Saves the whole payload for this key, replacing what was there, and says who saved it. */
export async function writeSetting<T>(
  prisma: PrismaService,
  key: string,
  value: T,
  adminId: string,
): Promise<SavedSetting<T>> {
  const stored = value as unknown as Prisma.InputJsonValue;
  const row = await prisma.setting.upsert({
    where: { key },
    create: { key, value: stored, updatedById: adminId },
    update: { value: stored, updatedById: adminId },
  });
  return { value: asObject<T>(row.value) ?? value, updatedAt: row.updatedAt };
}
