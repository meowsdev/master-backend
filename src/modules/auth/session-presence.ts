/*
 * Is this person still logged in anywhere?
 *
 * Staff need to tell a member who is in the app from one who has left it: the verification tick beside a name is
 * shown faded for someone logged out, so staff know to send an SMS instead of a chat message (owner, 2026-12-19).
 *
 * The answer is read from the refresh tokens rather than kept in a column of its own, because the tokens already
 * carry it and cannot drift from it:
 *  - pressing Log out revokes the whole token family (SessionsService.logout), so `revokedAt` is set;
 *  - a session nobody ended simply runs past its `expiresAt`.
 * A column would need somebody to flip it at expiry, and nobody is there at that moment.
 *
 * A person logged in on two devices stays logged in until the last of them is gone, which is what both sides of a
 * chat expect.
 */

/** A refresh token that still keeps a session alive: not revoked, not expired. */
export const liveSessionWhere = () => ({
  revokedAt: null,
  expiresAt: { gt: new Date() },
});

/** Drop this into a `user.select` to count that person's live sessions. */
export const liveSessionCountSelect = () => ({
  _count: { select: { refreshTokens: { where: liveSessionWhere() } } },
});

/** Reads the count back out. Anything above zero means they are still in the app. */
export const isLoggedIn = (user: {
  _count?: { refreshTokens: number };
}): boolean => (user._count?.refreshTokens ?? 0) > 0;
