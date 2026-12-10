import { BadRequestException, Controller, Post, Req, UploadedFile, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { randomUUID } from 'crypto';
import { diskStorage, memoryStorage } from 'multer';
import { extname, join } from 'path';
import { mkdirSync } from 'fs';
import { writeFile } from 'fs/promises';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { publicUrl } from './service-pictures.controller';
import { CHAT_IMAGE_DIR, CHAT_IMAGE_MAX_BYTES, chatImageExtension } from './chat-image';
import { VOICE_MESSAGE_DIR, VOICE_MESSAGE_EXTENSIONS, VOICE_MESSAGE_MAX_BYTES } from './voice-message';
import { CHAT_DOCUMENT_DIR, CHAT_DOCUMENT_MAX_BYTES, isPdf } from './chat-document';

export const ORDER_IMAGE_DIR = join(process.cwd(), 'uploads', 'order-images');
export const PROFILE_PHOTO_DIR = join(process.cwd(), 'uploads', 'profile-photos');
export const PAYMENT_PROOF_DIR = join(process.cwd(), 'uploads', 'payment-proofs');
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

  /**
   * Any signed-in user: the screenshot of a bKash "send money", sent with the TrxID as the proof of a manual
   * payment (see the manual-payment module). Returns the link to send as screenshotUrl.
   */
  @Post('payment-proof')
  @ApiOperation({ summary: 'Upload the screenshot of a bKash send money' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('image', {
      limits: { fileSize: 5 * 1024 * 1024 },
      storage: diskStorage({
        destination: (_req, _file, done) => {
          mkdirSync(PAYMENT_PROOF_DIR, { recursive: true });
          done(null, PAYMENT_PROOF_DIR);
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
  uploadPaymentProof(@UploadedFile() file: { filename: string } | undefined, @Req() req: Request) {
    if (!file) throw new BadRequestException('পেমেন্টের স্ক্রিনশটটি দিন');
    return { url: publicUrl(req, `/uploads/payment-proofs/${file.filename}`) };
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

  /**
   * Any signed-in user: one recorded voice message (up to 10 MB). Returns its path, to send as an AUDIO message's
   * fileUrl (see voice-message.ts). The chat checks who may write where, as for any message.
   */
  @Post('voice-message')
  @ApiOperation({ summary: 'Upload a recorded voice message; returns the path to send as an AUDIO message' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('audio', {
      limits: { fileSize: VOICE_MESSAGE_MAX_BYTES },
      storage: diskStorage({
        destination: (_req, _file, done) => {
          mkdirSync(VOICE_MESSAGE_DIR, { recursive: true });
          done(null, VOICE_MESSAGE_DIR);
        },
        // A random name means a client can neither guess nor overwrite another upload.
        filename: (_req, file, done) => done(null, `${randomUUID()}${extname(file.originalname).toLowerCase()}`),
      }),
      fileFilter: (_req, file, done) => {
        const isAllowed =
          VOICE_MESSAGE_EXTENSIONS.includes(extname(file.originalname).toLowerCase()) &&
          /^(audio|video)\//.test(file.mimetype);
        done(isAllowed ? null : new BadRequestException('Only a recorded voice message can be uploaded'), isAllowed);
      },
    }),
  )
  uploadVoiceMessage(@UploadedFile() file: { filename: string } | undefined) {
    if (!file) throw new BadRequestException('Record a voice message first');
    return { url: `/uploads/voice-messages/${file.filename}` };
  }

  /**
   * Any signed-in user: one chat photo (JPEG, PNG or WebP, already shrunk by the browser, up to 2 MB). Returns its
   * path, to send as an IMAGE message's fileUrl (see chat-image.ts). The file is checked by its bytes and saved under
   * a random name with the matching extension. The chat checks who may write where, as for any message.
   */
  @Post('chat-image')
  @ApiOperation({ summary: 'Upload a chat photo; returns the path to send as an IMAGE message' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('image', {
      limits: { fileSize: CHAT_IMAGE_MAX_BYTES },
      storage: memoryStorage(),
      fileFilter: (_req, file, done) => {
        const isAllowed = /^image\/(jpeg|png|webp)$/.test(file.mimetype);
        done(isAllowed ? null : new BadRequestException('Only JPG or PNG photos can be sent'), isAllowed);
      },
    }),
  )
  async uploadChatImage(@UploadedFile() file: { buffer: Buffer } | undefined) {
    if (!file?.buffer) throw new BadRequestException('Choose a photo to send');
    const extension = chatImageExtension(file.buffer);
    if (!extension) throw new BadRequestException('Only JPG or PNG photos can be sent');
    const name = `${randomUUID()}${extension}`;
    mkdirSync(CHAT_IMAGE_DIR, { recursive: true });
    await writeFile(join(CHAT_IMAGE_DIR, name), file.buffer);
    return { url: `/uploads/chat-images/${name}` };
  }

  /**
   * Any signed-in user: one PDF for the Support chat (up to 10 MB). Returns its path, to send as a FILE message's
   * fileUrl (see chat-document.ts). Checked by its bytes and saved under a random name. The chat checks who may write
   * where, as for any message.
   */
  @Post('chat-document')
  @ApiOperation({ summary: 'Upload a PDF for the Support chat; returns the path to send as a FILE message' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: CHAT_DOCUMENT_MAX_BYTES },
      storage: memoryStorage(),
      fileFilter: (_req, file, done) => {
        const isAllowed = file.mimetype === 'application/pdf' || extname(file.originalname).toLowerCase() === '.pdf';
        done(isAllowed ? null : new BadRequestException('Only PDF documents can be sent'), isAllowed);
      },
    }),
  )
  async uploadChatDocument(@UploadedFile() file: { buffer: Buffer } | undefined) {
    if (!file?.buffer) throw new BadRequestException('Choose a PDF to send');
    if (!isPdf(file.buffer)) throw new BadRequestException('Only PDF documents can be sent');
    const name = `${randomUUID()}.pdf`;
    mkdirSync(CHAT_DOCUMENT_DIR, { recursive: true });
    await writeFile(join(CHAT_DOCUMENT_DIR, name), file.buffer);
    return { url: `/uploads/chat-documents/${name}` };
  }
}
