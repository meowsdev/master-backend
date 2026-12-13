import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ProviderLevelingService } from './provider-leveling.service';
import { UserRole } from '@prisma/client';
import { SetManyProvidersLevelDto, SetMetricTargetsDto, SetProviderLevelDto } from './dto/level-admin.dto';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Provider Leveling')
@Controller('provider-leveling')
export class ProviderLevelingController {
  constructor(
    private readonly providerLevelingService: ProviderLevelingService,
  ) {}

  @ApiOperation({
    summary:
      'Manually trigger monthly provider leveling evaluation (Admin/Manager)',
  })
  @Auth([UserRole.ADMIN, UserRole.MANAGER], 'canManageLevels')
  @Post('trigger')
  triggerLeveling() {
    return this.providerLevelingService.runLevelingProcess();
  }

  @ApiOperation({ summary: "The signed-in provider's level, progress and what the next level needs" })
  @Auth([UserRole.PROVIDER])
  @Get('me')
  myLevel(@Req() req: { user: { id: string } }) {
    return this.providerLevelingService.getMyLevel(req.user.id);
  }

  @ApiOperation({ summary: 'Every provider with their level, for the Levels tab (Admin/Manager)' })
  @Auth([UserRole.ADMIN, UserRole.MANAGER], 'canViewLevels')
  @Get('providers')
  listProviders() {
    return this.providerLevelingService.listProviders();
  }

  @ApiOperation({ summary: 'Give many providers the same level at once; locked, the monthly evaluation leaves them (Admin)' })
  @Auth([UserRole.ADMIN], 'canManageLevels')
  @Patch('providers/level')
  setLevelForMany(@Body() dto: SetManyProvidersLevelDto) {
    return this.providerLevelingService.setLevelForMany(dto.userIds, dto);
  }

  @ApiOperation({ summary: "Each level's six targets (Admin/Manager)" })
  @Auth([UserRole.ADMIN, UserRole.MANAGER], 'canViewLevels')
  @Get('targets')
  getTargets() {
    return this.providerLevelingService.targets();
  }

  @ApiOperation({ summary: "A provider's Level page, as they see it (staff with member details: Admin/Manager)" })
  @Auth([UserRole.ADMIN, UserRole.MANAGER], 'canViewLevels')
  @Get('providers/:userId')
  providerLevel(@Param('userId', new ParseUUIDPipe()) userId: string) {
    return this.providerLevelingService.getProviderLevel(userId);
  }

  @ApiOperation({ summary: "Give a provider a level by hand; locked, the monthly evaluation leaves it (Admin)" })
  @Auth([UserRole.ADMIN], 'canManageLevels')
  @Patch('providers/:userId/level')
  setProviderLevel(@Param('userId', new ParseUUIDPipe()) userId: string, @Body() dto: SetProviderLevelDto) {
    return this.providerLevelingService.setProviderLevel(userId, dto);
  }

  @ApiOperation({ summary: 'Change what one metric needs at Level 1, Level 2 and Top Rated (Admin)' })
  @Auth([UserRole.ADMIN], 'canManageLevels')
  @Put('targets')
  setTargets(@Body() dto: SetMetricTargetsDto, @Req() req: { user: { id: string } }) {
    return this.providerLevelingService.setMetricTargets(dto.metric, { LEVEL_1: dto.LEVEL_1, LEVEL_2: dto.LEVEL_2, TOP_RATED: dto.TOP_RATED }, req.user.id);
  }

  @ApiOperation({
    summary: 'Get provider level distribution and statistics',
  })
  @Auth([UserRole.ADMIN, UserRole.MANAGER, UserRole.HR], 'canViewLevels')
  @Get('stats')
  getLevelDistribution() {
    return this.providerLevelingService.getLevelDistribution();
  }
}
