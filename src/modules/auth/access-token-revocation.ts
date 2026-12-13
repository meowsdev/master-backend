import { Logger } from '@nestjs/common';

/** Redis key under which `logout` parks an access token until its own expiry. */
export const accessBlacklistKey = (accessToken: string) =>
  `auth:blacklist:access:${accessToken}`;

type RevocationStore = { exists(key: string): Promise<number> };

/**
 * Has this access token been logged out?
 *
 * The single place that asks Redis, for both the HTTP guard (`JwtStrategy`) and the socket handshake
 * (`ChatGateway`), which each had their own copy of this check — and disagreed about failure: the
 * socket skipped the check when Redis was down, HTTP threw, which signed every user out of a live app.
 *
 * Redis being unreachable now means "not revoked" everywhere. The trade is deliberate: a token someone
 * logged out of keeps working until it expires, instead of nobody being able to use the app at all
 * (AGENTS.md section 4 — a down external service must not take a core flow with it). Every other
 * protection still runs: the signature, the expiry and the `status === 'ACTIVE'` check on the user row.
 */
export async function isAccessTokenRevoked(
  store: RevocationStore,
  accessToken: string,
  logger?: Logger,
): Promise<boolean> {
  try {
    return Boolean(await store.exists(accessBlacklistKey(accessToken)));
  } catch (error) {
    logger?.warn(
      `Logout blacklist not checked (Redis unreachable): ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}
