import {
  EMPTY_SHOWCASE,
  SHOWCASE_LIMITS,
  cleanShowcase,
  safePhone,
  safeUrl,
} from './company-showcase';

describe('cleanShowcase: what an admin saves for the Support drawer', () => {
  it('turns nothing (or junk) into the empty showcase', () => {
    expect(cleanShowcase(undefined)).toEqual(EMPTY_SHOWCASE);
    expect(cleanShowcase('hello')).toEqual(EMPTY_SHOWCASE);
    expect(cleanShowcase({ stats: 'x', whyUs: [], app: 5 })).toEqual(
      EMPTY_SHOWCASE,
    );
  });

  it('keeps good rows, trims text, drops empty rows and caps every list', () => {
    const stats = Array.from({ length: 9 }, (_, index) => ({
      value: ` ${index}+ `,
      label: 'Orders',
    }));
    const result = cleanShowcase({
      stats: [{ value: '', label: 'no number' }, ...stats],
    });
    expect(result.stats).toHaveLength(SHOWCASE_LIMITS.stats);
    expect(result.stats[0]).toEqual({ value: '0+', label: 'Orders' });
  });

  it('allows only the known icons, falling back to "verified"', () => {
    const result = cleanShowcase({
      whyUs: {
        title: 'Why',
        items: [
          { icon: 'mask', label: 'Masks' },
          { icon: '<script>', label: 'Gloves' },
        ],
      },
    });
    expect(result.whyUs.items.map((item) => item.icon)).toEqual([
      'mask',
      'verified',
    ]);
  });

  it('keeps only http(s) links and dialable numbers', () => {
    expect(safeUrl('https://youtu.be/abc')).toBe('https://youtu.be/abc');
    expect(safeUrl('javascript:alert(1)')).toBeNull();
    expect(safeUrl('not a link')).toBeNull();
    // Typed without https:// (the admin's usual paste): https is added instead of the link being dropped.
    expect(safeUrl('play.google.com/store/apps/details?id=app.supeer')).toBe(
      'https://play.google.com/store/apps/details?id=app.supeer',
    );
    expect(safeUrl('www.facebook.com/supeer')).toBe(
      'https://www.facebook.com/supeer',
    );
    expect(safeUrl('apps.apple.com/app/id123')).toBe(
      'https://apps.apple.com/app/id123',
    );
    expect(safeUrl('www.supeer.app:8080/x')).toBe(
      'https://www.supeer.app:8080/x',
    );
    expect(safeUrl('justaword')).toBeNull();
    expect(safeUrl('ftp://example.com/file')).toBeNull();
    expect(safePhone('16516')).toBe('16516');
    expect(safePhone('+880 1700-000000')).toBe('+8801700000000');
    expect(safePhone('call us')).toBeNull();

    const result = cleanShowcase({
      app: {
        title: 'Get the app',
        playStoreUrl: 'javascript:void(0)',
        appStoreUrl: 'https://apps.apple.com/x',
      },
      stories: {
        items: [
          { quote: 'Great', name: 'Rina', videoUrl: 'data:text/html,hi' },
        ],
      },
    });
    expect(result.app.playStoreUrl).toBeNull();
    expect(result.app.appStoreUrl).toBe('https://apps.apple.com/x');
    expect(result.stories.items[0].videoUrl).toBeNull();
  });

  it('keeps only http(s) social links, one per known network', () => {
    const result = cleanShowcase({
      social: {
        facebook: ' https://facebook.com/superapp ',
        youtube: 'javascript:alert(1)',
        myspace: 'https://myspace.com/x',
      },
    });
    expect(result.social.facebook).toBe('https://facebook.com/superapp');
    expect(result.social.youtube).toBeNull();
    expect(result.social.instagram).toBeNull();
    expect(Object.keys(result.social)).not.toContain('myspace');
  });

  it('keeps the Custom card wording within its limits and only a #RRGGBB colour', () => {
    const result = cleanShowcase({
      customCard: {
        title: `  ${'A'.repeat(70)}  `,
        subtitle: 'Free visit',
        color: '#fffbe7',
        iconUrl: 'https://cdn.example.com/custom.png',
      },
    });
    expect(result.customCard.iconUrl).toBe(
      'https://cdn.example.com/custom.png',
    );
    expect(
      cleanShowcase({ customCard: { iconUrl: 'javascript:alert(1)' } })
        .customCard.iconUrl,
    ).toBeNull();
    expect(result.customCard.title).toHaveLength(60);
    expect(result.customCard.subtitle).toBe('Free visit');
    expect(result.customCard.color).toBe('#FFFBE7');
    expect(
      cleanShowcase({ customCard: { color: 'red; background:url(x)' } })
        .customCard.color,
    ).toBeNull();
    expect(cleanShowcase({}).customCard).toEqual({
      title: '',
      subtitle: '',
      titleBn: '',
      subtitleBn: '',
      color: null,
      iconUrl: null,
    });
    // The Bangla pair is cut to the same lengths, and an old saved card (no Bangla) reads back as empty.
    expect(
      cleanShowcase({
        customCard: {
          titleBn: `  ${'\u0995'.repeat(70)}  `,
          subtitleBn: ' ফ্রি ভিজিট ',
        },
      }).customCard,
    ).toMatchObject({ titleBn: '\u0995'.repeat(60), subtitleBn: 'ফ্রি ভিজিট' });
  });
});
