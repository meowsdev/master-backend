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
  } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ServicesService } from '../services.service';
import { CreateCategoryDto, UpdateCategoryDto } from '../dto/category.dto';
import { UserRole } from '@prisma/client';
import { Auth } from '../../auth/decorators/auth.decorator';

@ApiTags('Category')
@Controller('category')
export class CategoryController {
  constructor(private readonly categoryService: ServicesService) {}

  @ApiOperation({ summary: 'Create category (ADMIN, MANAGER only)' })
  @Auth([UserRole.ADMIN, UserRole.MANAGER], 'canManageServices')
  @Post('create')
  @HttpCode(HttpStatus.CREATED)
  createCategory(@Body() data: CreateCategoryDto) {
    return this.categoryService.createCategory(data);
  }

  @Get('all')
  @HttpCode(HttpStatus.OK)
  getAllCategory() {
    return this.categoryService.getAllCategory();
  }

  @Get(':identifier')
  @HttpCode(HttpStatus.OK)
  getSingleCategory(@Param('identifier') identifier: string) {
    return this.categoryService.getSingleCategory(identifier);
  }

  @ApiOperation({ summary: 'Update category (ADMIN, MANAGER only)' })
  @Auth([UserRole.ADMIN, UserRole.MANAGER], 'canManageServices')
  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  updateSingleCategory(
    @Param('id') id: string,
    @Body() data: UpdateCategoryDto,
  ) {
    return this.categoryService.updateSingleCategory(id, data);
  }

  @ApiOperation({ summary: 'Delete category (ADMIN, MANAGER only)' })
  @Auth([UserRole.ADMIN, UserRole.MANAGER], 'canManageServices')
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  deleteSingleCategory(@Param('id') id: string) {
    return this.categoryService.deleteSingleCategory(id);
  }
}
