import { join } from 'path';

/*
 * Voice messages of the order chats. The recording is uploaded first (POST /uploads/voice-message), then sent as an
 * AUDIO message whose fileUrl is the path the upload returned, with the length in seconds after it: e.g.
 * "/uploads/voice-messages/<uuid>.webm?d=12". Browsers cannot always read a recording's length (Chrome's webm says
 * "Infinity"), so the sender's own count travels with it. Only such paths are accepted for AUDIO, so a voice message
 * always plays from our server.
 */
export const VOICE_MESSAGE_DIR = join(
  process.cwd(),
  'uploads',
  'voice-messages',
);
export const VOICE_MESSAGE_EXTENSIONS = [
  '.webm',
  '.ogg',
  '.m4a',
  '.mp4',
  '.mp3',
  '.aac',
];
export const VOICE_MESSAGE_MAX_BYTES = 10 * 1024 * 1024;

const VOICE_MESSAGE_URL =
  /^\/uploads\/voice-messages\/[0-9a-f-]{36}\.(webm|ogg|m4a|mp4|mp3|aac)(\?d=\d{1,4})?$/;

export const isVoiceMessageUrl = (url: string | null | undefined): boolean =>
  Boolean(url && VOICE_MESSAGE_URL.test(url));
