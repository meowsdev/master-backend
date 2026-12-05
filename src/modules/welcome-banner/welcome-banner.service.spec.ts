import { BadRequestException } from '@nestjs/common';
import { detectWelcomeMedia, isWelcomeMediaUrl } from './welcome-media';
import { WelcomeBannerService } from './welcome-banner.service';

jest.mock('fs/promises', () => ({
  mkdir: jest.fn().mockResolvedValue(undefined),
  writeFile: jest.fn().mockResolvedValue(undefined),
  unlink: jest.fn().mockResolvedValue(undefined),
}));

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
const mp4 = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from('ftypisom'),
]);
const mp3 = Buffer.from('ID3\u0004\u0000\u0000');

function build(count = 0) {
  const prisma = {
    welcomeBanner: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(count),
      create: jest.fn(({ data }: { data: object }) =>
        Promise.resolve({ id: 'w1', ...data }),
      ),
      findUnique: jest.fn().mockResolvedValue({
        id: 'w1',
        url: '/uploads/welcome-media/00000000-0000-0000-0000-000000000000.mp4',
        coverUrl: null,
      }),
      delete: jest.fn().mockResolvedValue({}),
    },
  };
  return { prisma, service: new WelcomeBannerService(prisma as never) };
}

describe('welcome media', () => {
  it('tells pictures, video and audio apart by their bytes', () => {
    expect(detectWelcomeMedia(jpeg, 'image/jpeg')).toEqual({
      kind: 'IMAGE',
      extension: '.jpg',
    });
    expect(detectWelcomeMedia(mp4, 'video/mp4')).toEqual({
      kind: 'VIDEO',
      extension: '.mp4',
    });
    expect(detectWelcomeMedia(mp4, 'audio/mp4')).toEqual({
      kind: 'AUDIO',
      extension: '.m4a',
    });
    expect(detectWelcomeMedia(mp3, 'audio/mpeg')).toEqual({
      kind: 'AUDIO',
      extension: '.mp3',
    });
    expect(detectWelcomeMedia(Buffer.from('<html>'), 'image/png')).toBeNull();
  });

  it('only treats its own uploads as deletable files', () => {
    expect(
      isWelcomeMediaUrl(
        '/uploads/welcome-media/00000000-0000-0000-0000-000000000000.mp4',
      ),
    ).toBe(true);
    expect(isWelcomeMediaUrl('/uploads/welcome-media/../../.env')).toBe(false);
  });
});

describe('WelcomeBannerService', () => {
  it('shows guests only the newest five', async () => {
    const { service, prisma } = build();
    await service.listPublic();
    expect(prisma.welcomeBanner.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 5, orderBy: { createdAt: 'desc' } }),
    );
  });

  it('saves a video slide', async () => {
    const { service } = build();
    const slide = await service.create(
      'admin',
      { buffer: mp4, mimetype: 'video/mp4', size: mp4.length },
      undefined,
    );
    expect(slide).toMatchObject({ kind: 'VIDEO', coverUrl: null });
    expect((slide as { url: string }).url).toMatch(
      /^\/uploads\/welcome-media\/[0-9a-f-]{36}\.mp4$/,
    );
  });

  it('keeps at most ten and refuses a fake file or a cover on a video', async () => {
    await expect(
      build(10).service.create(
        'admin',
        { buffer: jpeg, mimetype: 'image/jpeg', size: 8 },
        undefined,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      build().service.create(
        'admin',
        { buffer: Buffer.from('nope'), mimetype: 'video/mp4', size: 4 },
        undefined,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      build().service.create(
        'admin',
        { buffer: mp4, mimetype: 'video/mp4', size: 12 },
        { buffer: jpeg, mimetype: 'image/jpeg', size: 8 },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses an image over 5 MB', async () => {
    await expect(
      build().service.create(
        'admin',
        { buffer: jpeg, mimetype: 'image/jpeg', size: 6 * 1024 * 1024 },
        undefined,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('deletes a slide', async () => {
    const { service, prisma } = build();
    await expect(service.remove('w1')).resolves.toEqual({ id: 'w1' });
    expect(prisma.welcomeBanner.delete).toHaveBeenCalled();
  });
});
