import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { mkdir, unlink, writeFile } from 'fs/promises';
import { basename, join } from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import {
  detectWelcomeMedia,
  isWelcomeMediaUrl,
  parseYouTubeUrl,
  WELCOME_BANNER_MAX,
  WELCOME_BANNER_PUBLIC_LIMIT,
  WELCOME_MEDIA_DIR,
  WELCOME_MEDIA_MAX_BYTES,
} from './welcome-media';

export interface UploadedMedia {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

const SELECT = {
  id: true,
  kind: true,
  url: true,
  coverUrl: true,
  createdAt: true,
} as const;

/**
 * The logged-out welcome banner: slides added by an admin — an uploaded picture, an uploaded audio (with an optional
 * cover picture), or a YouTube link for a video (kind VIDEO, the watch URL in `url`; nothing is uploaded for it).
 * Guests see the newest WELCOME_BANNER_PUBLIC_LIMIT; at most WELCOME_BANNER_MAX are kept, so an admin deletes one to
 * add more. Video files uploaded before 2026-12-10 still play; only new video uploads are refused.
 */
@Injectable()
export class WelcomeBannerService {
  private readonly logger = new Logger(WelcomeBannerService.name);

  constructor(private readonly prisma: PrismaService) {}

  listPublic() {
    return this.prisma.welcomeBanner.findMany({
      orderBy: { createdAt: 'desc' },
      take: WELCOME_BANNER_PUBLIC_LIMIT,
      select: SELECT,
    });
  }

  listAll() {
    return this.prisma.welcomeBanner.findMany({
      orderBy: { createdAt: 'desc' },
      take: WELCOME_BANNER_MAX,
      select: SELECT,
    });
  }

  async create(
    adminId: string,
    file: UploadedMedia | undefined,
    cover: UploadedMedia | undefined,
    youtubeUrl?: string,
  ) {
    // A video is a YouTube link (no upload); pictures and audio are still files.
    if (youtubeUrl?.trim()) {
      const watchUrl = parseYouTubeUrl(youtubeUrl);
      if (!watchUrl)
        throw new BadRequestException(
          'Give a valid YouTube link (youtube.com/watch?v=... or youtu.be/...).',
        );
      await this.guardCount();
      return this.prisma.welcomeBanner.create({
        data: {
          kind: 'VIDEO',
          url: watchUrl,
          coverUrl: null,
          createdById: adminId,
        },
        select: SELECT,
      });
    }
    if (!file?.buffer?.length)
      throw new BadRequestException(
        'Choose an image, a video or an audio file.',
      );
    const media = detectWelcomeMedia(file.buffer, file.mimetype);
    if (!media)
      throw new BadRequestException(
        'Only a JPG/PNG/WebP image or an MP3/M4A/OGG/WAV audio file can be given.',
      );
    // Video is no longer uploaded (owner, 2026-12-10): a video slide is a YouTube link.
    if (media.kind === 'VIDEO')
      throw new BadRequestException(
        'A video cannot be uploaded; give a YouTube link.',
      );
    if (file.size > WELCOME_MEDIA_MAX_BYTES[media.kind]) {
      throw new BadRequestException(
        `The file is too big: at most ${WELCOME_MEDIA_MAX_BYTES[media.kind] / (1024 * 1024)} MB.`,
      );
    }
    let coverMedia: ReturnType<typeof detectWelcomeMedia> = null;
    if (cover?.buffer?.length) {
      if (media.kind !== 'AUDIO')
        throw new BadRequestException('A cover image is only for audio.');
      coverMedia = detectWelcomeMedia(cover.buffer, cover.mimetype);
      if (
        coverMedia?.kind !== 'IMAGE' ||
        cover.size > WELCOME_MEDIA_MAX_BYTES.IMAGE
      )
        throw new BadRequestException(
          'The cover has to be a JPG/PNG/WebP image under 5 MB.',
        );
    }
    await this.guardCount();

    await mkdir(WELCOME_MEDIA_DIR, { recursive: true });
    const url = await this.save(file.buffer, media.extension);
    const coverUrl =
      cover && coverMedia
        ? await this.save(cover.buffer, coverMedia.extension)
        : null;
    return this.prisma.welcomeBanner.create({
      data: { kind: media.kind, url, coverUrl, createdById: adminId },
      select: SELECT,
    });
  }

  async remove(id: string) {
    const banner = await this.prisma.welcomeBanner.findUnique({
      where: { id },
      select: SELECT,
    });
    if (!banner) throw new NotFoundException('Slide not found');
    await this.prisma.welcomeBanner.delete({ where: { id } });
    for (const url of [banner.url, banner.coverUrl]) {
      if (!isWelcomeMediaUrl(url)) continue;
      // The row is gone either way; a file left behind only takes disk space.
      await unlink(join(WELCOME_MEDIA_DIR, basename(url))).catch(
        (error: unknown) =>
          this.logger.warn(`Could not delete ${url}: ${String(error)}`),
      );
    }
    return { id };
  }

  /** At most WELCOME_BANNER_MAX slides are kept, whatever kind they are. */
  private async guardCount() {
    const count = await this.prisma.welcomeBanner.count();
    if (count >= WELCOME_BANNER_MAX)
      throw new BadRequestException(
        `At most ${WELCOME_BANNER_MAX} can be kept. Delete an old one to add a new one.`,
      );
  }

  private async save(buffer: Buffer, extension: string) {
    const name = `${randomUUID()}${extension}`;
    await writeFile(join(WELCOME_MEDIA_DIR, name), buffer);
    return `/uploads/welcome-media/${name}`;
  }
}
