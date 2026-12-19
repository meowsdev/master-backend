import { isLoggedIn, liveSessionCountSelect } from '../auth/session-presence';

/*
 * Can the app reach this person at all?
 *
 * Everything the platform says normally arrives in the app: the bell keeps it with its own read mark, and an open
 * app also gets the live popup. That only works for somebody who can actually open the app. Three things have to be
 * true at once (owner, 2026-12-19):
 *
 *  1. the number is in the database (no row at all means nothing was ever kept for them);
 *  2. the number is verified, so they have signed in with an OTP at least once. A number staff typed into the New
 *     order form has an account and a bell full of news, but nobody has ever proved they own the phone, so nobody
 *     has ever seen any of it;
 *  3. a session is still alive, i.e. they have not logged out and it has not expired (session-presence.ts).
 *
 * Miss any one of them and the app is a closed door: the only way left is an SMS to the phone.
 *
 * This is deliberately NOT the same question as the green dot (chat/user-presence.ts), which asks whether their app
 * is open this minute. Somebody logged in with the app shut is still reachable: the bell holds the news until they
 * open it, so they get no SMS.
 */

/** Drop this into a `user.select` to read everything isReachableInApp needs. */
export const appReachSelect = () => ({
  isVerified: true,
  ...liveSessionCountSelect(),
});

/** True when the app can still deliver to this person, so no SMS is needed. A missing person is never reachable. */
export const isReachableInApp = (
  person: { isVerified: boolean; _count?: { refreshTokens: number } } | null,
): boolean => Boolean(person && person.isVerified && isLoggedIn(person));
