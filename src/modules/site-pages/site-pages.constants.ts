/** The website's information pages (owner, 2026-12-07), in the order Settings lists them. */
export const SITE_PAGE_KEYS = [
  'ABOUT',
  'CONTACT',
  'TERMS',
  'PRIVACY',
  'REFUND',
  'DELIVERY',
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
