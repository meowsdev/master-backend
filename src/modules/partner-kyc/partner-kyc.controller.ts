import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { Response } from 'express';
import { mkdirSync } from 'fs';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { Roles } from '../auth/decorators/roles.decorator';
import {
  AdminVerifyPartnerKycDto,
  ApplyAsPartnerDto,
  ReviewPartnerKycDto,
  SaveKycDraftDto,
  SubmitPartnerKycDto,
} from './dto/partner-kyc.dto';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
import { SetServiceAreasDto } from '../partner-service-areas/dto/set-service-areas.dto';
import { PartnerServiceAreasService } from '../partner-service-areas/partner-service-areas.service';
import { SyncMySkillsDto } from '../service-assignee/dto/service-assignee.dto';
import { ServiceAssigneeService } from '../service-assignee/service-assignee.service';
import { KYC_FILE_DIR, KYC_FILE_EXTENSIONS } from './kyc-rules';
import { PartnerKycService } from './partner-kyc.service';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';

/*
 * Every route names who may use it. (Before, two routes only checked that someone was logged in: any user could
 * read another partner's KYC or approve their own.)
 */
@ApiTags('Partner KYC')
@Auth()
@Controller('partner-kyc')
export class PartnerKycController {
  constructor(
    private readonly kyc: PartnerKycService,
    private readonly areas: PartnerServiceAreasService,
    private readonly skills: ServiceAssigneeService,
  ) {}

  @Get('me')
  @Roles(UserRole.PARTNER, UserRole.CLIENT, UserRole.SPECIALIST)
  @ApiOperation({
    summary:
      'PARTNER: my verification, whether I may get orders, and my grace period',
  })
  findMine(@Req() req: AuthenticatedRequest) {
    return this.kyc.findMine(req.user.id);
  }

  @Post('apply')
  @Roles(UserRole.PARTNER, UserRole.CLIENT, UserRole.SPECIALIST)
  @ApiOperation({
    summary:
      'CLIENT: start becoming a partner on the same number (opens the KYC); nothing changes until an admin approves',
  })
  apply(@Req() req: AuthenticatedRequest, @Body() dto: ApplyAsPartnerDto) {
    return this.kyc.apply(req.user.id, dto.kind);
  }

  @Post('me/documents')
  @Roles(UserRole.PARTNER, UserRole.CLIENT, UserRole.SPECIALIST)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'PARTNER: upload one private picture (NID front / back, photo); returns its key',
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024 },
      storage: diskStorage({
        destination: (_req, _file, done) => {
          mkdirSync(KYC_FILE_DIR, { recursive: true });
          done(null, KYC_FILE_DIR);
        },
        // The uploader's id is part of the name, so a key proves who uploaded it; the rest is random.
        filename: (req, file, done) =>
          done(
            null,
            `${(req as unknown as AuthenticatedRequest).user.id}_${randomUUID()}${extname(file.originalname).toLowerCase()}`,
          ),
      }),
      fileFilter: (_req, file, done) => {
        const isAllowed = KYC_FILE_EXTENSIONS.includes(
          extname(file.originalname).toLowerCase(),
        );
        done(
          isAllowed
            ? null
            : new BadRequestException(
                'Only a JPG, PNG or WEBP picture, or a PDF for the CV, is allowed',
              ),
          isAllowed,
        );
      },
    }),
  )
  uploadDocument(@UploadedFile() file?: { filename: string }) {
    if (!file) throw new BadRequestException('Choose a picture');
    return { key: file.filename };
  }

  @Post('me/documents/from-profile-photo')
  @Roles(UserRole.PARTNER, UserRole.CLIENT, UserRole.SPECIALIST)
  @ApiOperation({
    summary:
      "PARTNER: use the picture already on my account as the verification's photo; returns its key",
  })
  photoFromProfilePicture(@Req() req: AuthenticatedRequest) {
    return this.kyc.photoFromProfilePicture(req.user.id);
  }

  @Patch('me/draft')
  @Roles(UserRole.PARTNER, UserRole.CLIENT, UserRole.SPECIALIST)
  @ApiOperation({
    summary:
      'PARTNER: save the verification form half way (one step at a time). Nothing is sent for review; the rules are checked when it is sent.',
  })
  saveDraft(@Req() req: AuthenticatedRequest, @Body() dto: SaveKycDraftDto) {
    return this.kyc.saveDraft(req.user.id, dto);
  }

  @Put('me')
  @Roles(UserRole.PARTNER, UserRole.CLIENT, UserRole.SPECIALIST)
  @ApiOperation({
    summary: 'PARTNER: send (or send again) my verification for admin review',
  })
  submitMine(
    @Req() req: AuthenticatedRequest,
    @Body() dto: SubmitPartnerKycDto,
  ) {
    return this.kyc.submitMine(req.user.id, dto);
  }

  @CounselorMay('canViewKyc')
  @Get('files/:key')
  @Roles(
    UserRole.PARTNER,
    UserRole.CLIENT,
    UserRole.SPECIALIST,
    UserRole.ADMIN,
    UserRole.MANAGER,
  )
  @ApiOperation({
    summary: 'A private KYC picture: only its owner or an admin / manager',
  })
  file(
    @Param('key') key: string,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(this.kyc.filePath(key, req.user));
  }

  @CounselorMay('canViewKyc')
  @Get('requests/count')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({
    summary:
      'ADMIN / MANAGER: how many verifications are sent and waiting for an admin (the rail badge)',
  })
  countRequests() {
    return this.kyc.countRequests();
  }

  @CounselorMay('canViewKyc')
  @Get('member/:userId')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({
    summary: "ADMIN / MANAGER: one partner's verification by their user id",
  })
  findForMember(@Param('userId', new ParseUUIDPipe()) userId: string) {
    return this.kyc.findForMember(userId);
  }

  @CounselorMay('canReviewKyc')
  @Post('member/:userId/apply')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "ADMIN: open a partner side for an existing account (a specialist or client), so the office can fill in and verify their partner form. Does not change the account's role.",
  })
  applyForMember(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: ApplyAsPartnerDto,
  ) {
    return this.kyc.applyForMember(userId, dto.kind);
  }

  @CounselorMay('canReviewKyc')
  @Patch('member/:userId/draft')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "ADMIN: save a member's verification form half way, one step at a time, while filling it in for them. Nothing is sent for review; the rules are checked when it is verified.",
  })
  saveDraftForMember(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: SaveKycDraftDto,
  ) {
    return this.kyc.saveDraftForMember(userId, dto);
  }

  /*
   * Step 3 of the form, done for a member: the same work areas and the same services the partner picks on their
   * own form, answered in the same shape, so one form serves both (owner, 2026-12-30). They are kept behind the
   * KYC permission, which is what lets a counselor fill the form in at all.
   */
  @CounselorMay('canReviewKyc')
  @Get('member/:userId/service-areas')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'ADMIN: the upazilas this partner takes orders in' })
  memberAreas(@Param('userId', new ParseUUIDPipe()) userId: string) {
    return this.areas.list(userId);
  }

  @CounselorMay('canReviewKyc')
  @Put('member/:userId/service-areas')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: 'ADMIN: replace the upazilas this partner takes orders in',
  })
  setMemberAreas(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: SetServiceAreasDto,
  ) {
    return this.areas.replace(userId, dto.areas);
  }

  @CounselorMay('canReviewKyc')
  @Get('member/:userId/skills')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'ADMIN: the services this partner works in' })
  memberSkills(@Param('userId', new ParseUUIDPipe()) userId: string) {
    return this.skills.findByUser(userId);
  }

  @CounselorMay('canReviewKyc')
  @Put('member/:userId/skills')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: 'ADMIN: replace the services this partner works in',
  })
  setMemberSkills(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: SyncMySkillsDto,
  ) {
    return this.skills.syncMySkills(userId, dto.serviceIds || []);
  }

  @CounselorMay('canReviewKyc')
  @Post('member/:userId/documents')
  @Roles(UserRole.ADMIN)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      "ADMIN: upload one KYC picture for a partner; it is the partner's file (they can see it too)",
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024 },
      storage: diskStorage({
        destination: (_req, _file, done) => {
          mkdirSync(KYC_FILE_DIR, { recursive: true });
          done(null, KYC_FILE_DIR);
        },
        // Named for the partner (from the path, checked to be a user id), so the file is theirs like their own upload.
        filename: (req, file, done) => {
          const userId = String(
            (req.params as { userId?: string }).userId ?? '',
          );
          if (!UUID_PATTERN.test(userId))
            return done(new BadRequestException('Invalid partner'), '');
          done(
            null,
            `${userId.toLowerCase()}_${randomUUID()}${extname(file.originalname).toLowerCase()}`,
          );
        },
      }),
      fileFilter: (_req, file, done) => {
        const isAllowed = KYC_FILE_EXTENSIONS.includes(
          extname(file.originalname).toLowerCase(),
        );
        done(
          isAllowed
            ? null
            : new BadRequestException(
                'Only a JPG, PNG or WEBP picture, or a PDF for the CV, is allowed',
              ),
          isAllowed,
        );
      },
    }),
  )
  uploadMemberDocument(
    @Param('userId', new ParseUUIDPipe()) _userId: string,
    @UploadedFile() file?: { filename: string },
  ) {
    if (!file) throw new BadRequestException('Choose a picture');
    return { key: file.filename };
  }

  @CounselorMay('canReviewKyc')
  @Put('member/:userId')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "ADMIN: fill in a partner's whole KYC and verify it at once (they accept the terms on first visit)",
  })
  verifyForMember(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: AdminVerifyPartnerKycDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.kyc.verifyForMember(userId, dto, req.user.id);
  }

  @CounselorMay('canReviewKyc')
  @Patch(':id/status')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: 'ADMIN: approve, or reject with a reason the partner sees',
  })
  review(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReviewPartnerKycDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.kyc.review(id, dto, req.user.id);
  }
}
