/**
 * The company profile's showcase: the sections members see in the Support drawer, top to bottom, all edited by an
 * admin. Every text is short and every list capped, so a bad save can never break the drawer. Links must be http(s)
 * (a phone number is stored as digits and dialled by the app), and icons come from a fixed list.
 */

/** The icons an admin may pick for a "why choose us" point. The web maps each to a Hugeicon. */
export const SHOWCASE_ICONS = [
  'mask',
  'support',
  'sanitizer',
  'glove',
  'shield',
  'verified',
  'clock',
  'wallet',
  'star',
  'home',
  'tools',
  'thumbsUp',
] as const;
export type ShowcaseIcon = (typeof SHOWCASE_ICONS)[number];

export interface CompanyShowcase {
  /** Big numbers right under the name, e.g. "15,000+" "service partners". Up to 4. */
  stats: { value: string; label: string }[];
  /** Why choose us: a heading, up to 6 points with an icon, and one picture. */
  whyUs: {
    title: string;
    items: { icon: ShowcaseIcon; label: string }[];
    imageUrl: string | null;
  };
  /** How it works: a heading, up to 5 numbered steps, and an optional video (e.g. YouTube). */
  howItWorks: {
    title: string;
    steps: { title: string; text: string }[];
    videoUrl: string | null;
  };
  /** Client stories: a heading and up to 10 quotes, each with a name, a line about them, a photo and a video. */
  stories: {
    title: string;
    items: {
      quote: string;
      name: string;
      role: string;
      photoUrl: string | null;
      videoUrl: string | null;
    }[];
  };
  /** Get the app: a heading, one line, and the store links (either may be empty). */
  app: {
    title: string;
    text: string;
    playStoreUrl: string | null;
    appStoreUrl: string | null;
  };
  /**
   * The Support chat's own face for a member (owner, 2026-12-12): the picture, the headline and the sub-head a
   * client, partner or specialist sees on their Support chat. Any of them left empty falls back to the company
   * profile's logo, name and tagline, which is what the chat showed before.
   */
  support: {
    name: string;
    tagline: string;
    /** The same head and sub-head in Bangla (owner, 2026-12-29); empty = the English one is shown in both. */
    nameBn: string;
    taglineBn: string;
    logoUrl: string | null;
  };
  /** The hotline at the end: one line and the number to call. */
  hotline: { text: string; phone: string | null };
  /** Social media pages, shown as small icons beside the logo; an empty one is not shown. */
  social: Record<SocialNetwork, string | null>;
  /**
   * The Custom order card after the packages, the same on every main service: its two lines (empty = the app's
   * standard wording), its background (#RRGGBB; null = white) and its picture (an upload; null = the standard icon).
   */
  customCard: {
    title: string;
    subtitle: string;
    /**
     * The same two lines in Bangla (owner, 2026-12-29). The reader's language decides which pair the card shows;
     * an empty Bangla line falls back to the English one, so a card written in one language is never blank.
     */
    titleBn: string;
    subtitleBn: string;
    color: string | null;
    iconUrl: string | null;
  };
}

/** The social networks an admin may link, in the order their icons show. */
export const SOCIAL_NETWORKS = [
  'facebook',
  'youtube',
  'instagram',
  'tiktok',
  'linkedin',
  'x',
  'whatsapp',
  'telegram',
  'website',
] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];

const EMPTY_SOCIAL = Object.fromEntries(
  SOCIAL_NETWORKS.map((network) => [network, null]),
) as Record<SocialNetwork, string | null>;

export const EMPTY_SHOWCASE: CompanyShowcase = {
  stats: [],
  whyUs: { title: '', items: [], imageUrl: null },
  howItWorks: { title: '', steps: [], videoUrl: null },
  stories: { title: '', items: [] },
  app: { title: '', text: '', playStoreUrl: null, appStoreUrl: null },
  support: { name: '', tagline: '', nameBn: '', taglineBn: '', logoUrl: null },
  hotline: { text: '', phone: null },
  social: EMPTY_SOCIAL,
  customCard: {
    title: '',
    subtitle: '',
    titleBn: '',
    subtitleBn: '',
    color: null,
    iconUrl: null,
  },
};

export const CUSTOM_CARD_LIMITS = { title: 60, subtitle: 100 } as const;

/** How long the Support chat's headline and sub-head may be. */
export const SUPPORT_LIMITS = { name: 60, tagline: 120 } as const;

/** What Support calls itself to a member: the head, the sub-head and the picture. */
export interface SupportIdentity {
  name: string;
  tagline: string;
  /** The same two lines in Bangla; empty = the English one. The web picks the pair by the reader's language. */
  nameBn: string;
  taglineBn: string;
  logoUrl: string | null;
}

/**
 * The Support identity an admin set in Settings > Support, and nothing else (owner, 2026-12-18): Support and the
 * company profile are two separate identities, so the profile's name, tagline and logo never stand in for it.
 * Every place a member meets Support reads it from here: the chat header and chat list (web), and the call card,
 * the ring and the call's history line (calls/support-call.scope).
 */
export function supportIdentityOf(
  profile: { showcase: unknown } | null,
): SupportIdentity {
  const support = cleanShowcase(profile?.showcase).support;
  return {
    name: support.name,
    tagline: support.tagline,
    nameBn: support.nameBn,
    taglineBn: support.taglineBn,
    logoUrl: support.logoUrl,
  };
}

/** A #RRGGBB colour in capitals, or null. */
export function safeHexColor(value: unknown): string | null {
  const raw = text(value, 7);
  return /^#[0-9a-fA-F]{6}$/.test(raw) ? raw.toUpperCase() : null;
}

export const SHOWCASE_LIMITS = {
  stats: 4,
  whyUs: 6,
  steps: 5,
  stories: 10,
} as const;

/**
 * How long each typed line may be. One Bangla sentence takes two to three times the characters an English one does,
 * and a line longer than this used to be cut mid-word while saving, with nothing said (owner, 2026-12-29). The web
 * editor shows the same numbers as a counter under the field (`SHOWCASE_TEXT_LIMITS` in `lib/company-showcase.ts`).
 */
export const SHOWCASE_TEXT_LIMITS = {
  statValue: 20,
  statLabel: 60,
  /** The heading of a section (Why us, How it works, What clients say, Download the app). */
  heading: 120,
  whyUsItem: 120,
  stepTitle: 90,
  stepText: 300,
  storyQuote: 500,
  storyName: 60,
  storyRole: 80,
  appText: 200,
  hotlineText: 160,
} as const;

type Loose = Record<string, unknown>;
const asObject = (value: unknown): Loose =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Loose)
    : {};
const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

/** Trimmed text cut to `max` characters; anything that is not text becomes ''. */
const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

/**
 * An http(s) address (an upload, a store page, a video), or null. An address typed without its scheme
 * ("play.google.com/store/apps/...", "www.facebook.com/page") gets https:// instead of being dropped, which used to
 * leave the store badges and social icons silently unlinked.
 */
export function safeUrl(value: unknown): string | null {
  const raw = text(value, 500);
  if (!raw) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(raw); // "host:8080/..." is a port, not a scheme
  const withScheme = hasScheme ? raw : `https://${raw.replace(/^\/+/, '')}`;
  try {
    const url = new URL(withScheme);
    // Without a scheme it must still look like a web address (a dotted host), not a stray word.
    if (!hasScheme && !url.hostname.includes('.')) return null;
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

/** A phone number to dial: digits with an optional leading +, 3 to 20 long (e.g. 16516 or +8801700000000). */
export function safePhone(value: unknown): string | null {
  const digits = text(value, 40).replace(/[\s-]/g, '');
  return /^\+?\d{3,20}$/.test(digits) ? digits : null;
}

/** Whatever the admin sent, as a complete, safe showcase. Empty rows are dropped; unknown fields are ignored. */
export function cleanShowcase(input: unknown): CompanyShowcase {
  const source = asObject(input);
  const whyUs = asObject(source.whyUs);
  const howItWorks = asObject(source.howItWorks);
  const stories = asObject(source.stories);
  const app = asObject(source.app);
  const support = asObject(source.support);
  const hotline = asObject(source.hotline);
  const social = asObject(source.social);
  const customCard = asObject(source.customCard);

  return {
    stats: asArray(source.stats)
      .map((row) => asObject(row))
      .map((row) => ({
        value: text(row.value, SHOWCASE_TEXT_LIMITS.statValue),
        label: text(row.label, SHOWCASE_TEXT_LIMITS.statLabel),
      }))
      .filter((row) => row.value && row.label)
      .slice(0, SHOWCASE_LIMITS.stats),
    whyUs: {
      title: text(whyUs.title, SHOWCASE_TEXT_LIMITS.heading),
      items: asArray(whyUs.items)
        .map((row) => asObject(row))
        .map((row) => ({
          icon: (SHOWCASE_ICONS as readonly string[]).includes(
            row.icon as string,
          )
            ? (row.icon as ShowcaseIcon)
            : 'verified',
          label: text(row.label, SHOWCASE_TEXT_LIMITS.whyUsItem),
        }))
        .filter((row) => row.label)
        .slice(0, SHOWCASE_LIMITS.whyUs),
      imageUrl: safeUrl(whyUs.imageUrl),
    },
    howItWorks: {
      title: text(howItWorks.title, SHOWCASE_TEXT_LIMITS.heading),
      steps: asArray(howItWorks.steps)
        .map((row) => asObject(row))
        .map((row) => ({
          title: text(row.title, SHOWCASE_TEXT_LIMITS.stepTitle),
          text: text(row.text, SHOWCASE_TEXT_LIMITS.stepText),
        }))
        .filter((row) => row.title)
        .slice(0, SHOWCASE_LIMITS.steps),
      videoUrl: safeUrl(howItWorks.videoUrl),
    },
    stories: {
      title: text(stories.title, SHOWCASE_TEXT_LIMITS.heading),
      items: asArray(stories.items)
        .map((row) => asObject(row))
        .map((row) => ({
          quote: text(row.quote, SHOWCASE_TEXT_LIMITS.storyQuote),
          name: text(row.name, SHOWCASE_TEXT_LIMITS.storyName),
          role: text(row.role, SHOWCASE_TEXT_LIMITS.storyRole),
          photoUrl: safeUrl(row.photoUrl),
          videoUrl: safeUrl(row.videoUrl),
        }))
        .filter((row) => row.quote && row.name)
        .slice(0, SHOWCASE_LIMITS.stories),
    },
    app: {
      title: text(app.title, SHOWCASE_TEXT_LIMITS.heading),
      text: text(app.text, SHOWCASE_TEXT_LIMITS.appText),
      playStoreUrl: safeUrl(app.playStoreUrl),
      appStoreUrl: safeUrl(app.appStoreUrl),
    },
    support: {
      name: text(support.name, SUPPORT_LIMITS.name),
      tagline: text(support.tagline, SUPPORT_LIMITS.tagline),
      nameBn: text(support.nameBn, SUPPORT_LIMITS.name),
      taglineBn: text(support.taglineBn, SUPPORT_LIMITS.tagline),
      logoUrl: safeUrl(support.logoUrl),
    },
    hotline: {
      text: text(hotline.text, SHOWCASE_TEXT_LIMITS.hotlineText),
      phone: safePhone(hotline.phone),
    },
    social: Object.fromEntries(
      SOCIAL_NETWORKS.map((network) => [network, safeUrl(social[network])]),
    ) as Record<SocialNetwork, string | null>,
    customCard: {
      title: text(customCard.title, CUSTOM_CARD_LIMITS.title),
      subtitle: text(customCard.subtitle, CUSTOM_CARD_LIMITS.subtitle),
      titleBn: text(customCard.titleBn, CUSTOM_CARD_LIMITS.title),
      subtitleBn: text(customCard.subtitleBn, CUSTOM_CARD_LIMITS.subtitle),
      color: safeHexColor(customCard.color),
      iconUrl: safeUrl(customCard.iconUrl),
    },
  };
}
