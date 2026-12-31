import { visitSourceOf, visitorKeyOf } from './visitor-key';
import { newShareCode, SHARE_CODE_LENGTH } from './share-code';
import { isRobotVisit } from './is-robot';

describe('visitorKeyOf', () => {
  it('gives the same key to the same visitor', () => {
    const a = visitorKeyOf('1.2.3.4', 'Chrome', 'salt');
    const b = visitorKeyOf('1.2.3.4', 'Chrome', 'salt');
    expect(a).toBe(b);
  });

  it('gives different keys to different visitors', () => {
    expect(visitorKeyOf('1.2.3.4', 'Chrome', 'salt')).not.toBe(
      visitorKeyOf('5.6.7.8', 'Chrome', 'salt'),
    );
  });

  it('never contains the address it was made from', () => {
    expect(visitorKeyOf('1.2.3.4', 'Chrome', 'salt')).not.toContain('1.2.3.4');
  });

  it('works when the browser sent nothing', () => {
    expect(visitorKeyOf(undefined, undefined, 'salt')).toHaveLength(64);
  });
});

describe('visitSourceOf', () => {
  it('reads the big ones', () => {
    expect(visitSourceOf('https://m.facebook.com/x')).toBe('facebook');
    expect(visitSourceOf('https://l.messenger.com/')).toBe('messenger');
    expect(visitSourceOf('https://wa.me/')).toBe('whatsapp');
    expect(visitSourceOf('https://youtu.be/abc')).toBe('youtube');
    expect(visitSourceOf('https://www.google.com/search')).toBe('google');
  });

  it('calls a missing referrer direct, which is the common case here', () => {
    expect(visitSourceOf(undefined)).toBe('direct');
    expect(visitSourceOf('')).toBe('direct');
  });

  it('calls anything else other', () => {
    expect(visitSourceOf('https://somebodys-blog.net/post')).toBe('other');
  });
});

describe('newShareCode', () => {
  it('is the right length and easy to read back', () => {
    const code = newShareCode();
    expect(code).toHaveLength(SHARE_CODE_LENGTH);
    expect(code).toMatch(/^[23456789abcdefghijkmnpqrstuvwxyz]+$/);
  });

  it('does not repeat itself', () => {
    const codes = new Set(Array.from({ length: 200 }, newShareCode));
    expect(codes.size).toBeGreaterThan(190);
  });
});

describe('isRobotVisit', () => {
  it('knows the preview fetchers that follow a shared link', () => {
    for (const agent of [
      'facebookexternalhit/1.1',
      'WhatsApp/2.23',
      'Twitterbot/1.0',
      'Slackbot-LinkExpanding 1.0',
      'TelegramBot (like TwitterBot)',
      'Mozilla/5.0 (compatible; Googlebot/2.1)',
    ]) {
      expect(isRobotVisit({ userAgent: agent })).toBe(true);
    }
  });

  it('knows a browser fetching a link before it is opened', () => {
    expect(
      isRobotVisit({
        userAgent: 'Mozilla/5.0 Chrome/120',
        secPurpose: 'prefetch',
      }),
    ).toBe(true);
    expect(
      isRobotVisit({ userAgent: 'Mozilla/5.0 Safari/17', purpose: 'prefetch' }),
    ).toBe(true);
  });

  it('counts a request with no user agent as a robot, because every browser sends one', () => {
    expect(isRobotVisit({})).toBe(true);
  });

  it('lets a real phone and a real desktop through', () => {
    expect(
      isRobotVisit({
        userAgent:
          'Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537.36',
      }),
    ).toBe(false);
    expect(
      isRobotVisit({
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/121 Safari/537.36',
      }),
    ).toBe(false);
  });
});
