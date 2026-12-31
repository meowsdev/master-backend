import {
  isLoggedIn,
  liveSessionCountSelect,
  liveSessionWhere,
} from './session-presence';

describe('session presence', () => {
  it('counts only tokens that are neither revoked nor expired', () => {
    const where = liveSessionWhere();
    expect(where.revokedAt).toBeNull();
    expect(where.expiresAt.gt.getTime()).toBeLessThanOrEqual(Date.now());
  });

  /*
   * The clock is held still for this one. Both helpers call `new Date()` themselves, so comparing what two
   * separate calls built is comparing two different moments: whenever the millisecond turned over between
   * them, this failed in CI with a one-millisecond difference and nothing wrong with the code.
   */
  it('asks Prisma for a filtered count of refresh tokens', () => {
    jest.useFakeTimers().setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
    try {
      expect(liveSessionCountSelect()).toEqual({
        _count: { select: { refreshTokens: { where: liveSessionWhere() } } },
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('reads one live session as logged in', () => {
    expect(isLoggedIn({ _count: { refreshTokens: 1 } })).toBe(true);
  });

  it('reads two devices as logged in: the last one out ends the session', () => {
    expect(isLoggedIn({ _count: { refreshTokens: 2 } })).toBe(true);
  });

  it('reads no live session as logged out', () => {
    expect(isLoggedIn({ _count: { refreshTokens: 0 } })).toBe(false);
  });

  it('treats a missing count as logged out rather than throwing', () => {
    expect(isLoggedIn({})).toBe(false);
  });
});
