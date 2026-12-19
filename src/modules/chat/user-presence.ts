/**
 * Who is reachable right now.
 *
 * "Online" here means one thing: this person has an open chat socket. That is true only while their app or the web
 * page is running and their phone actually has data or wifi, which is exactly the question staff are asking — will
 * a notification reach them now, or do they need an SMS (owner, 2026-12-19).
 *
 * It is a different question from `isLoggedIn` (auth/session-presence.ts): someone can be logged in for months and
 * be offline this minute. Logged out = no session at all; offline = a session, no connection.
 *
 * An interface rather than the gateway class, like UserEventPublisher next to it, so the services that ask stay
 * independent of sockets and easy to test.
 */
export interface UserPresence {
  /** Of the people asked about, the ones with an open socket. Ask about a whole list in one call. */
  onlineUserIds(candidateIds: string[]): Set<string>;
  isUserOnline(userId: string): boolean;
}

export const USER_PRESENCE = Symbol('USER_PRESENCE');

/** The socket.io room every connection joins, one per person. Presence is simply "does this room exist". */
export const userRoom = (userId: string) => `user:${userId}`;
