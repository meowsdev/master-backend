import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { memoryStorage } from 'multer';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { UploadedMedia, WelcomeBannerService } from './welcome-banner.service';
import { WELCOME_MEDIA_MAX_BYTES } from './welcome-media';

/** Anyone, guests too: the welcome banner's slides, newest first (at most 5). */
@ApiTags('Welcome banner')
@Controller('welcome-banners')
export class WelcomeBannerController {
  constructor(private readonly banners: WelcomeBannerService) {}

  @Get()
  @ApiOperation({ summary: 'The logged-out welcome banner slides (newest 5)' })
  list() {
    return this.banners.listPublic();
  }
}

/** Admin only: add and delete the welcome banner's slides. */
@ApiTags('Welcome banner')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@CounselorMay('canManageWelcomeBanner')
@Controller('admin/welcome-banners')
export class AdminWelcomeBannerController {
  constructor(private readonly banners: WelcomeBannerService) {}

  @Get()
  @ApiOperation({ summary: 'Every kept slide (up to 10), newest first' })
  list() {
    return this.banners.listAll();
  }

  @Post()
  @ApiOperation({
    summary:
      'Add a slide: file = image / audio (cover = optional picture for audio), or youtubeUrl = a YouTube link for a video',
  })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'file', maxCount: 1 },
        { name: 'cover', maxCount: 1 },
      ],
      {
        limits: { fileSize: WELCOME_MEDIA_MAX_BYTES.VIDEO },
        storage: memoryStorage(),
        fileFilter: (_req, file, done) => {
          // Video is not uploaded any more (it is a YouTube link), so only pictures and audio are taken.
          const isAllowed = /^(image|audio)\//.test(file.mimetype);
          done(
            isAllowed
              ? null
              : new BadRequestException('শুধু ছবি বা অডিও দেওয়া যাবে।'),
            isAllowed,
          );
        },
      },
    ),
  )
  create(
    @UploadedFiles()
    files: { file?: UploadedMedia[]; cover?: UploadedMedia[] } | undefined,
    @Body() body: { youtubeUrl?: string } | undefined,
    @Req() req: { user: { id: string } },
  ) {
    return this.banners.create(
      req.user.id,
      files?.file?.[0],
      files?.cover?.[0],
      body?.youtubeUrl,
    );
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a slide and its files' })
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.banners.remove(id);
  }
}
