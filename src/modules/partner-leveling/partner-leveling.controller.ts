import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PartnerLevelingService } from './partner-leveling.service';
import { UserRole } from '@prisma/client';
import {
  SetManyPartnersLevelDto,
  SetMetricTargetsDto,
  SetPartnerLevelDto,
} from './dto/level-admin.dto';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Partner Leveling')
@Controller('partner-leveling')
export class PartnerLevelingController {
  constructor(
    private readonly partnerLevelingService: PartnerLevelingService,
  ) {}

  @ApiOperation({
    summary:
      'Manually trigger monthly partner leveling evaluation (Admin/Manager)',
  })
  @Auth([UserRole.ADMIN, UserRole.MANAGER], 'canManageLevels')
  @Post('trigger')
  triggerLeveling() {
    return this.partnerLevelingService.runLevelingProcess();
  }

  @ApiOperation({
    summary:
      "The signed-in partner's level, progress and what the next level needs",
  })
  @Auth([UserRole.PARTNER])
  @Get('me')
  myLevel(@Req() req: { user: { id: string } }) {
    return this.partnerLevelingService.getMyLevel(req.user.id);
  }

  @ApiOperation({
    summary:
      'Every partner with their level, for the Levels tab (Admin/Manager)',
  })
  @Auth([UserRole.ADMIN, UserRole.MANAGER], 'canViewLevels')
  @Get('partners')
  listPartners() {
    return this.partnerLevelingService.listPartners();
  }

  @ApiOperation({
    summary:
      'Give many partners the same level at once; locked, the monthly evaluation leaves them (Admin)',
  })
  @Auth([UserRole.ADMIN], 'canManageLevels')
  @Patch('partners/level')
  setLevelForMany(@Body() dto: SetManyPartnersLevelDto) {
    return this.partnerLevelingService.setLevelForMany(dto.userIds, dto);
  }

  @ApiOperation({ summary: "Each level's six targets (Admin/Manager)" })
  @Auth([UserRole.ADMIN, UserRole.MANAGER], 'canViewLevels')
  @Get('targets')
  getTargets() {
    return this.partnerLevelingService.targets();
  }

  @ApiOperation({
    summary:
      "A partner's Level page, as they see it (staff with member details: Admin/Manager)",
  })
  @Auth([UserRole.ADMIN, UserRole.MANAGER], 'canViewLevels')
  @Get('partners/:userId')
  partnerLevel(@Param('userId', new ParseUUIDPipe()) userId: string) {
    return this.partnerLevelingService.getPartnerLevel(userId);
  }

  @ApiOperation({
    summary:
      'Give a partner a level by hand; locked, the monthly evaluation leaves it (Admin)',
  })
  @Auth([UserRole.ADMIN], 'canManageLevels')
  @Patch('partners/:userId/level')
  setPartnerLevel(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: SetPartnerLevelDto,
  ) {
    return this.partnerLevelingService.setPartnerLevel(userId, dto);
  }

  @ApiOperation({
    summary:
      'Change what one metric needs at Level 1, Level 2 and Top Rated (Admin)',
  })
  @Auth([UserRole.ADMIN], 'canManageLevels')
  @Put('targets')
  setTargets(
    @Body() dto: SetMetricTargetsDto,
    @Req() req: { user: { id: string } },
  ) {
    return this.partnerLevelingService.setMetricTargets(
      dto.metric,
      { LEVEL_1: dto.LEVEL_1, LEVEL_2: dto.LEVEL_2, TOP_RATED: dto.TOP_RATED },
      req.user.id,
    );
  }

  @ApiOperation({
    summary: 'Get partner level distribution and statistics',
  })
  @Auth([UserRole.ADMIN, UserRole.MANAGER, UserRole.HR], 'canViewLevels')
  @Get('stats')
  getLevelDistribution() {
    return this.partnerLevelingService.getLevelDistribution();
  }
}
