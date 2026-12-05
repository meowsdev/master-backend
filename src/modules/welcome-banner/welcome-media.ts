import { join } from 'path';

/** Where the welcome banner's files are saved and served from (/uploads/welcome-media/<uuid>.<ext>). */
export const WELCOME_MEDIA_DIR = join(
  process.cwd(),
  'uploads',
  'welcome-media',
);

/** Guests see the newest few; an admin keeps at most this many. */
export const WELCOME_BANNER_PUBLIC_LIMIT = 5;
export const WELCOME_BANNER_MAX = 10;

export type WelcomeMediaKind = 'IMAGE' | 'VIDEO' | 'AUDIO';

export const WELCOME_MEDIA_MAX_BYTES: Record<WelcomeMediaKind, number> = {
  IMAGE: 5 * 1024 * 1024,
  VIDEO: 30 * 1024 * 1024,
  AUDIO: 10 * 1024 * 1024,
};

/**
 * What the file really is, from its first bytes (never its name or the browser's claim), and the extension it is
 * saved with: JPEG / PNG / WebP pictures, MP4 / WebM video, MP3 / M4A / OGG / WAV audio. Anything else: null.
 * MP4 and M4A share a container; the browser's type (video/ or audio/) decides which of the two it is.
 */
export function detectWelcomeMedia(
  bytes: Buffer,
  mimetype: string,
): { kind: WelcomeMediaKind; extension: string } | null {
  const ascii = (start: number, end: number) =>
    bytes.length >= end ? bytes.toString('ascii', start, end) : '';
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  )
    return { kind: 'IMAGE', extension: '.jpg' };
  if (
    bytes.length >= 8 &&
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return { kind: 'IMAGE', extension: '.png' };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP')
    return { kind: 'IMAGE', extension: '.webp' };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE')
    return { kind: 'AUDIO', extension: '.wav' };
  if (ascii(4, 8) === 'ftyp')
    return mimetype.startsWith('audio/')
      ? { kind: 'AUDIO', extension: '.m4a' }
      : { kind: 'VIDEO', extension: '.mp4' };
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  )
    return mimetype.startsWith('audio/')
      ? { kind: 'AUDIO', extension: '.webm' }
      : { kind: 'VIDEO', extension: '.webm' };
  if (ascii(0, 4) === 'OggS') return { kind: 'AUDIO', extension: '.ogg' };
  if (
    ascii(0, 3) === 'ID3' ||
    (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
  )
    return { kind: 'AUDIO', extension: '.mp3' };
  return null;
}

const OWN_FILE =
  /^\/uploads\/welcome-media\/[0-9a-f-]{36}\.(jpg|png|webp|mp4|webm|m4a|ogg|wav|mp3)$/;
/** Only our own uploads are ever deleted from disk. */
export const isWelcomeMediaUrl = (
  url: string | null | undefined,
): url is string => Boolean(url && OWN_FILE.test(url));
