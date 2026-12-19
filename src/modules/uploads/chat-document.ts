import { join } from 'path';

/*
 * PDF documents sent in the Support chat (receipts, papers). Uploaded first (POST /uploads/chat-document), then sent
 * as a FILE message whose fileUrl is the path the upload returned. The file is checked by its bytes ("%PDF-") and
 * saved under a random name, so only real PDFs are ever served from this folder.
 */
export const CHAT_DOCUMENT_DIR = join(
  process.cwd(),
  'uploads',
  'chat-documents',
);

export const CHAT_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

const CHAT_DOCUMENT_URL = /^\/uploads\/chat-documents\/[0-9a-f-]{36}\.pdf$/;

export const isChatDocumentUrl = (url: string | null | undefined): boolean =>
  Boolean(url && CHAT_DOCUMENT_URL.test(url));

/** A PDF starts with "%PDF-" (a few writers put up to 1 KB of junk before it, which PDF readers accept). */
export const isPdf = (bytes: Buffer): boolean =>
  bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'));
