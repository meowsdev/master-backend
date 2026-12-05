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
 * The logged-out welcome banner: slides (image, video, or audio with a cover picture) uploaded by an admin. Guests
 * see the newest WELCOME_BANNER_PUBLIC_LIMIT; at most WELCOME_BANNER_MAX are kept, so an admin deletes one to add more.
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
  ) {
    if (!file?.buffer?.length)
      throw new BadRequestException('একটা ছবি, ভিডিও বা অডিও বেছে নিন।');
    const media = detectWelcomeMedia(file.buffer, file.mimetype);
    if (!media)
      throw new BadRequestException(
        'শুধু JPG/PNG/WebP ছবি, MP4/WebM ভিডিও বা MP3/M4A/OGG/WAV অডিও দেওয়া যাবে।',
      );
    if (file.size > WELCOME_MEDIA_MAX_BYTES[media.kind]) {
      throw new BadRequestException(
        `ফাইলটা বড়: সর্বোচ্চ ${WELCOME_MEDIA_MAX_BYTES[media.kind] / (1024 * 1024)} MB।`,
      );
    }
    let coverMedia: ReturnType<typeof detectWelcomeMedia> = null;
    if (cover?.buffer?.length) {
      if (media.kind !== 'AUDIO')
        throw new BadRequestException('কভার ছবি শুধু অডিওর জন্য।');
      coverMedia = detectWelcomeMedia(cover.buffer, cover.mimetype);
      if (
        coverMedia?.kind !== 'IMAGE' ||
        cover.size > WELCOME_MEDIA_MAX_BYTES.IMAGE
      )
        throw new BadRequestException(
          'কভার হবে 5 MB-এর মধ্যে একটা JPG/PNG/WebP ছবি।',
        );
    }
    const count = await this.prisma.welcomeBanner.count();
    if (count >= WELCOME_BANNER_MAX)
      throw new BadRequestException(
        `সর্বোচ্চ ${WELCOME_BANNER_MAX}টা রাখা যায়। নতুন দিতে একটা পুরোনো মুছুন।`,
      );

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

  private async save(buffer: Buffer, extension: string) {
    const name = `${randomUUID()}${extension}`;
    await writeFile(join(WELCOME_MEDIA_DIR, name), buffer);
    return `/uploads/welcome-media/${name}`;
  }
}
