import { createHmac } from 'crypto';

/** What the browser's RTCPeerConnection takes as `iceServers`. */
export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

const list = (value: string | undefined) =>
  (value ?? '')
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean);

const DEFAULT_STUN =
  'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302';
/** Life of a TURN password made from CALL_TURN_SECRET. */
const TURN_TTL_SECONDS = 12 * 60 * 60;

/*
 * STUN finds a person's public address; TURN relays the audio when two networks cannot reach each other directly
 * (common on mobile data behind carrier NAT). All optional, from .env (docs/calls.md):
 *
 *   CALL_STUN_URLS        comma list, default Google's public STUN
 *   CALL_TURN_URLS        comma list, e.g. turn:turn.example.com:3478,turns:turn.example.com:5349
 *   CALL_TURN_SECRET      coturn `static-auth-secret` (preferred): short-lived passwords per user
 *   CALL_TURN_USERNAME / CALL_TURN_CREDENTIAL   fixed login, when the TURN server has no shared secret
 *
 * No TURN set: calls still work on most networks, but some mobile connections will not get audio.
 */
export function iceServersFor(
  userId: string,
  env: NodeJS.ProcessEnv = process.env,
  now = Date.now(),
): IceServer[] {
  const servers: IceServer[] = [];
  const stun = list(env.CALL_STUN_URLS ?? DEFAULT_STUN);
  if (stun.length) servers.push({ urls: stun });

  const turn = list(env.CALL_TURN_URLS);
  if (turn.length) {
    const secret = env.CALL_TURN_SECRET?.trim();
    if (secret) {
      // The TURN REST API scheme coturn understands: username "<expiry>:<user>", password HMAC-SHA1 of it.
      const username = `${Math.floor(now / 1000) + TURN_TTL_SECONDS}:${userId}`;
      const credential = createHmac('sha1', secret)
        .update(username)
        .digest('base64');
      servers.push({ urls: turn, username, credential });
    } else if (env.CALL_TURN_USERNAME && env.CALL_TURN_CREDENTIAL) {
      servers.push({
        urls: turn,
        username: env.CALL_TURN_USERNAME,
        credential: env.CALL_TURN_CREDENTIAL,
      });
    }
  }
  return servers;
}
