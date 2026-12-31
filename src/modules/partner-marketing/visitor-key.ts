import { createHash } from 'crypto';

/**
 * Who a visitor is, as far as this app is ever allowed to know.
 *
 * A partner marketing their profile is told how many **different** people came, which needs some way to tell
 * one visitor from another. It does not need, and must not keep, their address: so the address and the
 * browser string are hashed together with a secret and only the hash is stored (`ProfileVisit.visitorKey`).
 * From the hash nobody can work back to the person, and two visits from the same phone still match.
 */
export const visitorKeyOf = (
  ip: string | undefined,
  userAgent: string | undefined,
  secret: string,
): string =>
  createHash('sha256')
    .update(`${ip ?? 'unknown'}|${userAgent ?? 'unknown'}|${secret}`)
    .digest('hex')
    .slice(0, 64);

/** The places a shared link is opened from, as the partner's numbers name them. */
export const VISIT_SOURCES = [
  'facebook',
  'messenger',
  'whatsapp',
  'youtube',
  'instagram',
  'tiktok',
  'google',
  'direct',
  'other',
] as const;

export type VisitSource = (typeof VISIT_SOURCES)[number];

const HOSTS: [string, VisitSource][] = [
  ['facebook.', 'facebook'],
  ['fb.', 'facebook'],
  ['messenger.', 'messenger'],
  ['whatsapp.', 'whatsapp'],
  ['wa.me', 'whatsapp'],
  ['youtube.', 'youtube'],
  ['youtu.be', 'youtube'],
  ['instagram.', 'instagram'],
  ['tiktok.', 'tiktok'],
  ['google.', 'google'],
];

/**
 * Where this visit came from, read from the referrer the browser sent. No referrer at all is `direct`:
 * a link pasted into WhatsApp or typed by hand arrives with nothing, and that is the common case here.
 */
export function visitSourceOf(referrer: string | undefined): VisitSource {
  if (!referrer) return 'direct';
  const host = referrer.toLowerCase();
  for (const [needle, source] of HOSTS) {
    if (host.includes(needle)) return source;
  }
  return 'other';
}
