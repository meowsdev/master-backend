import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '@prisma/client';
import {
  CreatePartnerReviewDto,
  ReviewVisibilityDto,
  UpdatePartnerReviewDto,
} from './dto/partner-review.dto';
import { PartnerReviewService } from './partner-review.service';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Partner Review')
// Every route names who may use it: before, any signed-in user could read every review with the people's private
// details, change any review (stars, text, visibility) or delete it.
@Auth()
@Controller('partner-review')
export class PartnerReviewController {
  constructor(private readonly partnerReviewService: PartnerReviewService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create or update partner review for order' })
  create(@Req() req: any, @Body() data: CreatePartnerReviewDto) {
    return this.partnerReviewService.create(data, req.user?.id);
  }

  @Get('me/received')
  @ApiOperation({
    summary:
      "The signed-in person's profile summary: rating, latest reviews with who wrote each, completed orders, and total spent (client) or income (partner, specialist)",
  })
  findMine(@Req() req: { user: { id: string; role: string } }) {
    return this.partnerReviewService.receivedBy(req.user);
  }

  @CounselorMay('canViewMemberDetails')
  @Get()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  findAll() {
    return this.partnerReviewService.findAll();
  }

  @CounselorMay('canViewMemberDetails')
  @Get('partner/:partnerId')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  findByPartner(@Param('partnerId', new ParseUUIDPipe()) partnerId: string) {
    return this.partnerReviewService.findByPartner(partnerId);
  }

  @CounselorMay('canViewMemberDetails')
  @Get('client/:clientId')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  findByClient(@Param('clientId', new ParseUUIDPipe()) clientId: string) {
    return this.partnerReviewService.findByClient(clientId);
  }

  @CounselorMay('canViewMemberDetails')
  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.partnerReviewService.findOne(id);
  }

  @CounselorMay('canModerateReviews')
  @Patch(':id/visibility')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      'ADMIN: show or hide a review (new reviews are public); the partner rating follows',
  })
  setVisibility(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReviewVisibilityDto,
  ) {
    return this.partnerReviewService.setVisibility(id, dto.isPublic);
  }

  @CounselorMay('canModerateReviews')
  @Patch(':id')
  @Roles(UserRole.ADMIN)
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() data: UpdatePartnerReviewDto,
  ) {
    return this.partnerReviewService.update(id, data);
  }

  @CounselorMay('canModerateReviews')
  @Delete(':id')
  @Roles(UserRole.ADMIN)
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.partnerReviewService.remove(id);
  }
}
