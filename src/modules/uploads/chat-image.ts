import { join } from 'path';

/*
 * Photos sent in the order chats. The browser shrinks the photo first (about 200-400 KB, see master-web
 * lib/image-compress.ts), uploads it (POST /uploads/chat-image), then sends an IMAGE message whose fileUrl is the path
 * the upload returned. Only such paths are accepted for IMAGE, so a chat photo always comes from our server.
 */
export const CHAT_IMAGE_DIR = join(process.cwd(), 'uploads', 'chat-images');

/** Already shrunk by the browser; a little room above its ~400 KB target, never a raw 4 MB camera photo. */
export const CHAT_IMAGE_MAX_BYTES = 2 * 1024 * 1024;

const CHAT_IMAGE_URL =
  /^\/uploads\/chat-images\/[0-9a-f-]{36}\.(jpg|png|webp)$/;

export const isChatImageUrl = (url: string | null | undefined): boolean =>
  Boolean(url && CHAT_IMAGE_URL.test(url));

/**
 * What the file really is, from its first bytes (not its name or the browser's claim): JPEG, PNG or WebP, else null.
 * The saved file takes this extension, so nothing else is ever served from the chat photos folder.
 */
export function chatImageExtension(
  bytes: Buffer,
): '.jpg' | '.png' | '.webp' | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  )
    return '.jpg';
  if (
    bytes.length >= 8 &&
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return '.png';
  if (
    bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  )
    return '.webp';
  return null;
}
