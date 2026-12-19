import {
  BadRequestException,
  Controller,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import type { Request } from 'express';
import { join } from 'path';
import { Auth } from '../auth/decorators/auth.decorator';
import { diskUpload } from './upload-options';

export const SERVICE_PICTURE_DIR = join(
  process.cwd(),
  'uploads',
  'service-pictures',
);

/**
 * The address a stored picture is reached at. It is a full URL so every screen (and the Next image
 * component) can show it as it is. Set PUBLIC_API_URL behind a proxy or load balancer; otherwise the
 * address the request came in on is used.
 */
export function publicUrl(req: Request, path: string): string {
  const base =
    process.env.PUBLIC_API_URL?.replace(/\/+$/, '') ||
    `${req.protocol}://${req.get('host')}`;
  return `${base}${path}`;
}

@ApiTags('Uploads')
@Auth([UserRole.ADMIN, UserRole.MANAGER])
@Controller('uploads')
export class ServicePicturesController {
  @CounselorMay('canManageServices', 'canEditCompanyProfile')
  @Post('service-pictures')
  @ApiOperation({
    summary: 'ADMIN: upload an image for a service or main service',
  })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('image', diskUpload({ directory: SERVICE_PICTURE_DIR })),
  )
  uploadImage(
    @UploadedFile() file: { filename: string } | undefined,
    @Req() req: Request,
  ) {
    if (!file) throw new BadRequestException('Choose an image to upload');
    return {
      url: publicUrl(req, `/uploads/service-pictures/${file.filename}`),
    };
  }
}
