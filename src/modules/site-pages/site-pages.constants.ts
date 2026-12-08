/**
 * The website's information pages (owner, 2026-12-07), in the order Settings lists them. DELETE_ACCOUNT (owner,
 * 2026-12-08): how to have an account and its data deleted, the public page Google Play / App Store ask for.
 */
export const SITE_PAGE_KEYS = [
  'ABOUT',
  'CONTACT',
  'TERMS',
  'PRIVACY',
  'REFUND',
  'DELIVERY',
  'DELETE_ACCOUNT',
] as const;
export type SitePageKey = (typeof SITE_PAGE_KEYS)[number];

export const isSitePageKey = (value: string): value is SitePageKey =>
  (SITE_PAGE_KEYS as readonly string[]).includes(value);

export interface SitePageSection {
  heading: string;
  body: string;
}

export interface SitePageContact {
  address: string;
  phone: string;
  email: string;
  hours: string;
}
