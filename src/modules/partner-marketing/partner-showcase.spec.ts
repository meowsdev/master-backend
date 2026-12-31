import {
  cleanPartnerShowcase,
  isShowcaseEmpty,
  PARTNER_SHOWCASE_LIMITS,
  PARTNER_SHOWCASE_TEXT_LIMITS,
  safeYoutubeUrl,
  youtubeIdOf,
} from './partner-showcase';

/**
 * The cleaner is the only way into the column, so what it refuses is what the public page can never be
 * asked to draw. These are the ways a save goes wrong: a link that is not YouTube behind a video, a row
 * with nothing in it, a list longer than the page, and a column holding something from before this feature.
 */
describe('partner showcase', () => {
  describe('youtubeIdOf', () => {
    it.each([
      ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
      ['https://youtu.be/dQw4w9WgXcQ?si=abc', 'dQw4w9WgXcQ'],
      ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
      ['https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=30s', 'dQw4w9WgXcQ'],
      ['https://www.youtube.com/embed/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ])('reads %s', (url, id) => {
      expect(youtubeIdOf(url)).toBe(id);
    });

    it('is null for anything that is not a YouTube video', () => {
      expect(youtubeIdOf('https://vimeo.com/12345')).toBeNull();
      expect(youtubeIdOf('https://www.youtube.com/@somechannel')).toBeNull();
      expect(youtubeIdOf('not a link')).toBeNull();
      expect(youtubeIdOf(null)).toBeNull();
    });
  });

  it('writes every YouTube link back in the one shape a player takes', () => {
    expect(safeYoutubeUrl('youtu.be/dQw4w9WgXcQ')).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
  });

  it('gives an empty showcase for a column nothing was ever written to', () => {
    const showcase = cleanPartnerShowcase(null);
    expect(showcase).toEqual({
      about: '',
      introVideoUrl: null,
      works: [],
      links: [],
    });
    expect(isShowcaseEmpty(showcase)).toBe(true);
  });

  it('drops a video whose link is not a YouTube one, so the page can always show a preview', () => {
    const { works } = cleanPartnerShowcase({
      works: [
        { kind: 'VIDEO', title: 'My work', url: 'https://example.com/clip.mp4' },
        { kind: 'AUDIO', title: 'My voice', url: 'https://example.com/a.mp3' },
        { kind: 'VIDEO', title: 'AC fitting', url: 'https://youtu.be/dQw4w9WgXcQ' },
      ],
    });
    expect(works).toEqual([
      {
        kind: 'VIDEO',
        title: 'AC fitting',
        text: '',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      },
    ]);
  });

  it('keeps a project that has only words, and drops one that has nothing', () => {
    const { works } = cleanPartnerShowcase({
      works: [
        { kind: 'PROJECT', title: 'Shop fit-out', text: 'Ten units in a month' },
        { kind: 'PROJECT', title: '  ', text: '', url: 'not a link' },
      ],
    });
    expect(works).toHaveLength(1);
    expect(works[0]).toMatchObject({ kind: 'PROJECT', url: null });
  });

  it('treats an unknown kind as a project rather than refusing the row', () => {
    const { works } = cleanPartnerShowcase({
      works: [{ kind: 'HOLOGRAM', title: 'Something new' }],
    });
    expect(works[0]?.kind).toBe('PROJECT');
  });

  it('cuts a long story and caps the lists', () => {
    const showcase = cleanPartnerShowcase({
      about: 'ক'.repeat(5000),
      works: Array.from({ length: 50 }, (_, index) => ({
        kind: 'PROJECT',
        title: `Job ${index}`,
      })),
      links: Array.from({ length: 30 }, () => ({
        label: 'Portfolio',
        url: 'https://example.com',
      })),
    });
    expect(showcase.about).toHaveLength(PARTNER_SHOWCASE_TEXT_LIMITS.about);
    expect(showcase.works).toHaveLength(PARTNER_SHOWCASE_LIMITS.works);
    expect(showcase.links).toHaveLength(PARTNER_SHOWCASE_LIMITS.links);
  });

  it('keeps a link typed without its scheme, and drops one that is not an address', () => {
    const { links } = cleanPartnerShowcase({
      links: [
        { label: 'Facebook', url: 'facebook.com/sumon' },
        { label: 'Nothing', url: 'hello' },
      ],
    });
    expect(links).toEqual([
      { label: 'Facebook', url: 'https://facebook.com/sumon' },
    ]);
  });

  it('ignores a field it does not know instead of saving it', () => {
    const showcase = cleanPartnerShowcase({
      about: 'Ten years of AC work',
      secretPhone: '01700000000',
    });
    expect(showcase).not.toHaveProperty('secretPhone');
    expect(isShowcaseEmpty(showcase)).toBe(false);
  });
});
