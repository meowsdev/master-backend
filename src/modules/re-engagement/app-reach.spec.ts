import { isReachableInApp } from './app-reach';

const person = (isVerified: boolean, liveSessions: number) => ({
  isVerified,
  _count: { refreshTokens: liveSessions },
});

describe('isReachableInApp', () => {
  it('reaches a verified client who is still signed in', () => {
    expect(isReachableInApp(person(true, 1))).toBe(true);
  });

  it('does not reach a verified client who logged out', () => {
    expect(isReachableInApp(person(true, 0))).toBe(false);
  });

  it('does not reach a number staff typed in that nobody ever verified', () => {
    // The account and its bell exist, but nobody has proved they own the phone, so nobody has ever seen any of it.
    expect(isReachableInApp(person(false, 0))).toBe(false);
  });

  it('does not reach an unverified number even with a session somehow open', () => {
    expect(isReachableInApp(person(false, 1))).toBe(false);
  });

  it('does not reach a number that is not in the database', () => {
    expect(isReachableInApp(null)).toBe(false);
  });

  it('treats a missing session count as logged out', () => {
    expect(isReachableInApp({ isVerified: true })).toBe(false);
  });
});
