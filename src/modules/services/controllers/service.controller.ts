import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ServicesService } from '../services.service';
import { CreateServiceDto, UpdateServiceDto } from '../dto/service.dto';
import { DiscoverProvidersQueryDto } from '../dto/discover-providers.dto';
import { UserRole } from '@prisma/client';
import { Auth } from '../../auth/decorators/auth.decorator';

@ApiTags('Service')
@Controller('service')
export class ServiceController {
  constructor(private readonly service: ServicesService) {}

  @ApiOperation({ summary: 'Create service (ADMIN, MANAGER only)' })
  @Auth([UserRole.ADMIN, UserRole.MANAGER], 'canManageServices')
  @Post('create')
  @HttpCode(HttpStatus.CREATED)
  createService(@Body() data: CreateServiceDto) {
    return this.service.createService(data);
  }

  @Get('popular')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get popular/trending services across all categories',
  })
  getPopularServices() {
    return this.service.getAllServices(undefined, undefined, true);
  }

  @Get('all')
  @HttpCode(HttpStatus.OK)
  getAllServices(
    @Query('categoryId') categoryId?: string,
    @Query('search') search?: string,
    @Query('isPopular') isPopular?: string,
  ) {
    const popularBool =
      isPopular === 'true' ? true : isPopular === 'false' ? false : undefined;
    return this.service.getAllServices(categoryId, search, popularBool);
  }

  @Get('providers/discover')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Discover providers with GPS distance (Haversine) and rating filter',
  })
  discoverProviders(@Query() query: DiscoverProvidersQueryDto) {
    return this.service.discoverProviders(query);
  }

  @Get(':id')
  @HttpCode(HttpStatus.OK)
  getSingleService(@Param('id') id: string) {
    return this.service.getSingleService(id);
  }

  @ApiOperation({ summary: 'Update service (ADMIN, MANAGER only)' })
  @Auth([UserRole.ADMIN, UserRole.MANAGER], 'canManageServices')
  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  updateSingleService(@Param('id') id: string, @Body() data: UpdateServiceDto) {
    return this.service.updateSingleService(id, data);
  }

  @ApiOperation({ summary: 'Delete service (ADMIN, MANAGER only)' })
  @Auth([UserRole.ADMIN, UserRole.MANAGER], 'canManageServices')
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  deleteSingleService(@Param('id') id: string) {
    return this.service.deleteSingleService(id);
  }
}
