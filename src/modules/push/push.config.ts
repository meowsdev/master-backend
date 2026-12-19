/**
 * The VAPID key pair that proves to a browser's push server that the push came from this site. Generate a pair
 * once with `node -e "console.log(require('web-push').generateVAPIDKeys())"` and keep both in `.env`; the public
 * one also reaches the browser (through `GET /push/public-key`), the private one never leaves the server.
 *
 * With either value missing, push is simply off: everything else — the stored notification, the live socket
 * alert, the toast — keeps working exactly as before.
 */
export interface PushConfig {
  publicKey: string;
  privateKey: string;
  /** Who to contact about a misbehaving push, as the standard asks. */
  subject: string;
}

export function pushConfig(): PushConfig | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  return {
    publicKey,
    privateKey,
    subject: process.env.VAPID_SUBJECT?.trim() || 'mailto:support@supeer.app',
  };
}
