import { safeUrl } from '../company-profile/company-showcase';

/**
 * A partner's own showcase: what they put on their public page beside the facts the system already knows
 * (owner, 2027-01-01). Their story, their self-introduction, their finished work and the places their work
 * lives.
 *
 * It is stored exactly as the company's showcase is -- one cleaned `Json` column, never a table of rows --
 * because it is the same kind of thing: a handful of short typed fields with no money in them, read whole
 * and written whole, that nothing else joins to. `cleanPartnerShowcase` is the only way in, so a bad save
 * can never break the page: a row missing its link is dropped, a long line is cut, an unknown field ignored.
 *
 * **A video or a recording is a YouTube link and nothing else** (owner, 2027-01-01). Nothing is uploaded to
 * our own disk: a partner's 10-minute interview would cost storage and bandwidth every time the page is
 * opened, and YouTube already gives the player, the thumbnail and the streaming away. So a VIDEO or AUDIO
 * row whose link is not a YouTube one is not saved at all -- the page can then always draw a preview.
 */

/** What one piece of work is. AUDIO is a recording that happens to live on YouTube: voice, not pictures. */
export const PARTNER_WORK_KINDS = ['VIDEO', 'AUDIO', 'PROJECT'] as const;
export type PartnerWorkKind = (typeof PARTNER_WORK_KINDS)[number];

export interface PartnerWork {
  kind: PartnerWorkKind;
  title: string;
  text: string;
  /** VIDEO and AUDIO: always a YouTube link. PROJECT: any web address, or none at all. */
  url: string | null;
}

export interface PartnerShowcase {
  /** Their own words about themselves, longer than the one-line bio the profile already holds. */
  about: string;
  /** The partner talking about themselves to camera: one YouTube link. */
  introVideoUrl: string | null;
  /** The work itself: videos of jobs done, recordings, and projects with a link. */
  works: PartnerWork[];
  /** Where else their work lives: a portfolio, a Facebook page, a Behance. */
  links: { label: string; url: string }[];
}

export const EMPTY_PARTNER_SHOWCASE: PartnerShowcase = {
  about: '',
  introVideoUrl: null,
  works: [],
  links: [],
};

/**
 * The same showcase with every way out of the app taken off it (owner, 2027-01-01): a Facebook page, a
 * website, a project's own address. A client who reads a partner's own contact can hire them next time
 * without us, and the partner then works with none of the platform's cover -- no order, no agreed price, no
 * record if it goes wrong. So a public page carries their **work**, never a way to reach them beside it.
 *
 * Nothing is deleted. What a partner saved stays in their own editor and in the column; it is simply not
 * published, so the rule can be loosened again without anybody having to type their links a second time.
 */
export const withoutContactLinks = (
  showcase: PartnerShowcase,
): PartnerShowcase => ({
  ...showcase,
  works: showcase.works.map((work) =>
    work.kind === 'PROJECT' ? { ...work, url: null } : work,
  ),
  links: [],
});

/** How many rows of each kind may be saved. A page nobody scrolls to the end of markets nothing. */
export const PARTNER_SHOWCASE_LIMITS = { works: 24, links: 8 } as const;

/**
 * How long each typed line may be. One Bangla sentence takes two to three times the characters an English
 * one does, so these are generous; the editors show the same numbers as a counter under the field.
 */
export const PARTNER_SHOWCASE_TEXT_LIMITS = {
  about: 2000,
  workTitle: 90,
  workText: 400,
  linkLabel: 40,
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
 * The YouTube video id of a youtu.be / youtube.com link (watch, shorts, embed, live; the extras Share adds,
 * `?si=`, `&t=` and `&list=`, are ignored), or null.
 *
 * The same reading as the web's `youtubeId` (`master-web/lib/company-showcase.ts`) and the app's
 * `lib/video-url.ts`. It is repeated here and not imported because this is the one copy that decides what
 * is **saved**: the two in front of it only decide what is drawn.
 */
export function youtubeIdOf(url: string | null | undefined): string | null {
  const id = rawYoutubeId(url);
  return id && /^[\w-]{6,20}$/.test(id) ? id : null;
}

function rawYoutubeId(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\.|^m\./, '');
    if (host === 'youtu.be')
      return parsed.pathname.slice(1).split('/')[0] || null;
    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      const fromQuery = parsed.searchParams.get('v');
      if (fromQuery) return fromQuery;
      const match = /^\/(shorts|embed|live)\/([\w-]+)/.exec(parsed.pathname);
      return match?.[2] ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

/** A YouTube link, written back in the one plain shape the players take, or null for anything else. */
export function safeYoutubeUrl(value: unknown): string | null {
  const id = youtubeIdOf(safeUrl(value));
  return id ? `https://www.youtube.com/watch?v=${id}` : null;
}

const cleanWork = (row: unknown): PartnerWork | null => {
  const source = asObject(row);
  const kind = PARTNER_WORK_KINDS.includes(source.kind as PartnerWorkKind)
    ? (source.kind as PartnerWorkKind)
    : 'PROJECT';
  const title = text(source.title, PARTNER_SHOWCASE_TEXT_LIMITS.workTitle);
  const body = text(source.text, PARTNER_SHOWCASE_TEXT_LIMITS.workText);
  // A video or a recording with no YouTube link behind it is not a row: there is nothing to play.
  const url = kind === 'PROJECT' ? safeUrl(source.url) : safeYoutubeUrl(source.url);
  if (kind !== 'PROJECT' && !url) return null;
  // A project with neither words nor a link is an empty card.
  if (kind === 'PROJECT' && !title && !body && !url) return null;
  return { kind, title, text: body, url };
};

const cleanLink = (row: unknown): { label: string; url: string } | null => {
  const source = asObject(row);
  const url = safeUrl(source.url);
  if (!url) return null;
  return {
    label: text(source.label, PARTNER_SHOWCASE_TEXT_LIMITS.linkLabel),
    url,
  };
};

const isWork = (row: PartnerWork | null): row is PartnerWork => row !== null;
const isLink = (
  row: { label: string; url: string } | null,
): row is { label: string; url: string } => row !== null;

/** Whatever the partner sent, as a complete, safe showcase. Empty rows are dropped; unknown fields ignored. */
export function cleanPartnerShowcase(input: unknown): PartnerShowcase {
  const source = asObject(input);
  return {
    about: text(source.about, PARTNER_SHOWCASE_TEXT_LIMITS.about),
    introVideoUrl: safeYoutubeUrl(source.introVideoUrl),
    works: asArray(source.works)
      .map(cleanWork)
      .filter(isWork)
      .slice(0, PARTNER_SHOWCASE_LIMITS.works),
    links: asArray(source.links)
      .map(cleanLink)
      .filter(isLink)
      .slice(0, PARTNER_SHOWCASE_LIMITS.links),
  };
}

/** True when nothing has been written yet, so the page can leave the whole section out. */
export const isShowcaseEmpty = (showcase: PartnerShowcase) =>
  !showcase.about &&
  !showcase.introVideoUrl &&
  showcase.works.length === 0 &&
  showcase.links.length === 0;
