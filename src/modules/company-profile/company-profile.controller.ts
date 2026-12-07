import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { CompanyProfileService } from './company-profile.service';
import { UpdateCompanyProfileDto } from './dto/update-company-profile.dto';
import {
  CreateCompanyReviewDto,
  UpdateCompanyReviewDto,
} from './dto/company-review.dto';

/**
 * The company's public face, open to guests too: the profile (the app's logo) and its store reviews, which a visitor
 * sees in the Support chat's company info before logging in. Writing to Support needs a sign-in.
 */
@ApiTags('Company profile')
@Controller('company-profile')
export class CompanyProfileController {
  constructor(private readonly profile: CompanyProfileService) {}

  @Get()
  @ApiOperation({
    summary:
      'Anyone, guests too: the company profile (logo, name, tagline, about); its logo is the app logo',
  })
  get() {
    return this.profile.get();
  }

  @Get('reviews')
  @ApiOperation({
    summary:
      'Anyone, guests too: the store reviews (Google Play / App Store) on the company profile, newest first',
  })
  listReviews() {
    return this.profile.listReviews();
  }
}

@ApiTags('Company profile')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@CounselorMay('canEditCompanyProfile')
@Controller('admin/company-profile')
export class AdminCompanyProfileController {
  constructor(private readonly profile: CompanyProfileService) {}

  @Patch()
  @ApiOperation({
    summary:
      'ADMIN: edit the company profile; a field left out stays, an empty one is cleared',
  })
  update(
    @Body() dto: UpdateCompanyProfileDto,
    @Req() req: { user: { id: string } },
  ) {
    return this.profile.update(dto, req.user.id);
  }

  @Post('reviews')
  @ApiOperation({
    summary:
      'ADMIN: add a store review (name, photo, stars, text, date, Play Store / App Store)',
  })
  createReview(
    @Body() dto: CreateCompanyReviewDto,
    @Req() req: { user: { id: string } },
  ) {
    return this.profile.createReview(dto, req.user.id);
  }

  @Patch('reviews/:id')
  @ApiOperation({ summary: 'ADMIN: edit a store review' })
  updateReview(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCompanyReviewDto,
  ) {
    return this.profile.updateReview(id, dto);
  }

  @Delete('reviews/:id')
  @ApiOperation({ summary: 'ADMIN: remove a store review' })
  deleteReview(@Param('id', ParseUUIDPipe) id: string) {
    return this.profile.deleteReview(id);
  }
}
