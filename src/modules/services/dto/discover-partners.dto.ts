import { ApiPropertyOptional } from '@nestjs/swagger';
import { ServiceKind } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
} from 'class-validator';

export class DiscoverPartnersQueryDto {
  @ApiPropertyOptional({ description: 'Filter by specific service ID' })
  @IsOptional()
  @IsUUID()
  serviceId?: string;

  @ApiPropertyOptional({ description: 'Filter by category ID' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({
    enum: ServiceKind,
    description:
      'Only partners who do this kind of work. Left out, both kinds are answered.',
  })
  @IsOptional()
  @IsEnum(ServiceKind)
  kind?: ServiceKind;

  @ApiPropertyOptional({ example: 23.8103, description: 'Client Latitude' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  latitude?: number;

  @ApiPropertyOptional({ example: 90.4125, description: 'Client Longitude' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  longitude?: number;

  @ApiPropertyOptional({
    example: 25,
    default: 25,
    description: 'Filter radius in kilometers',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  radiusKm?: number;

  @ApiPropertyOptional({ description: 'Search by partner name or bio' })
  @IsOptional()
  @IsString()
  search?: string;
}
