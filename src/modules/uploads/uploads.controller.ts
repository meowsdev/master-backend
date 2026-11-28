import { BadRequestException, Controller, Post, Req, UploadedFile, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { randomUUID } from 'crypto';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { mkdirSync } from 'fs';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { publicUrl } from './service-pictures.controller';

export const ORDER_IMAGE_DIR = join(process.cwd(), 'uploads', 'order-images');
export const PROFILE_PHOTO_DIR = join(process.cwd(), 'uploads', 'profile-photos');
const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];

@ApiTags('Uploads')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('uploads')
export class UploadsController {
  @Post('order-images')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FilesInterceptor('images', 5, {
      limits: { fileSize: 5 * 1024 * 1024 },
      storage: diskStorage({
        destination: (_req, _file, done) => {
          mkdirSync(ORDER_IMAGE_DIR, { recursive: true });
          done(null, ORDER_IMAGE_DIR);
        },
        // A random name means a client can neither guess nor overwrite another upload.
        filename: (_req, file, done) =>
          done(null, `${randomUUID()}${extname(file.originalname).toLowerCase()}`),
      }),
      fileFilter: (_req, file, done) => {
        const isAllowed = ALLOWED_EXTENSIONS.includes(extname(file.originalname).toLowerCase());
        done(isAllowed ? null : new BadRequestException('Only JPG, PNG or WEBP images are allowed'), isAllowed);
      },
    }),
  )
  uploadOrderImages(@UploadedFiles() files: Array<{ filename: string }>) {
    return { urls: (files ?? []).map((file) => `/uploads/order-images/${file.filename}`) };
  }

  /** Any signed-in user: one picture for their own profile photo. Saving it on the profile is a separate call. */
  @Post('profile-photo')
  @ApiOperation({ summary: 'Upload a profile photo; returns the link to save as profilePhoto' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('image', {
      limits: { fileSize: 5 * 1024 * 1024 },
      storage: diskStorage({
        destination: (_req, _file, done) => {
          mkdirSync(PROFILE_PHOTO_DIR, { recursive: true });
          done(null, PROFILE_PHOTO_DIR);
        },
        // A random name means a client can neither guess nor overwrite another upload.
        filename: (_req, file, done) =>
          done(null, `${randomUUID()}${extname(file.originalname).toLowerCase()}`),
      }),
      fileFilter: (_req, file, done) => {
        const isAllowed = ALLOWED_EXTENSIONS.includes(extname(file.originalname).toLowerCase());
        done(isAllowed ? null : new BadRequestException('Only JPG, PNG or WEBP images are allowed'), isAllowed);
      },
    }),
  )
  uploadProfilePhoto(@UploadedFile() file: { filename: string } | undefined, @Req() req: Request) {
    if (!file) throw new BadRequestException('Choose an image to upload');
    return { url: publicUrl(req, `/uploads/profile-photos/${file.filename}`) };
  }
}
