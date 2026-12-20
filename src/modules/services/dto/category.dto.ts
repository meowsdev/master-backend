import { ApiProperty } from '@nestjs/swagger';
import { ServiceKind } from '@prisma/client';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class CreateCategoryDto {
  @ApiProperty({ example: 'AC Repair Services' })
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiProperty({ example: 'এসি রিপেয়ার সার্ভিস', required: false })
  @IsString()
  @IsOptional()
  @MaxLength(150)
  nameBn?: string | null;

  /** Left out, it is made from the name. */
  @ApiProperty({ example: 'ac-repair-services', required: false })
  @IsString()
  @IsOptional()
  slug?: string;

  @ApiProperty({
    example: 'All kinds of AC servicing & repair',
    required: false,
  })
  @IsString()
  @IsOptional()
  description?: string;

  @ApiProperty({ example: 'https://example.com/icon.png', required: false })
  @IsString()
  @IsOptional()
  iconUrl?: string;

  /** The top-bar category (ServiceGroup) the new main service sits in. */
  @ApiProperty({ required: false, format: 'uuid' })
  @IsUUID()
  @IsOptional()
  groupId?: string;

  /** Which tab it belongs to (docs/digital-service.md). Left out: HOME, as every category was before. */
  @ApiProperty({
    enum: ServiceKind,
    required: false,
    default: ServiceKind.HOME,
  })
  @IsEnum(ServiceKind)
  @IsOptional()
  kind?: ServiceKind;
}

export class UpdateCategoryDto {
  @ApiProperty({ example: 'AC Repair Services' })
  @IsString()
  @IsOptional()
  name!: string;

  @ApiProperty({ example: 'এসি রিপেয়ার সার্ভিস', required: false })
  @IsString()
  @IsOptional()
  @MaxLength(150)
  nameBn?: string | null;

  @ApiProperty({ example: 'ac-repair-services' })
  @IsString()
  @IsOptional()
  slug!: string;

  @ApiProperty({
    example: 'All kinds of AC servicing & repair',
    required: false,
  })
  @IsString()
  @IsOptional()
  description?: string;

  @ApiProperty({ example: 'https://example.com/icon.png', required: false })
  @IsString()
  @IsOptional()
  iconUrl?: string;

  /** Which tab it belongs to (docs/digital-service.md). Left out: HOME, as every category was before. */
  @ApiProperty({
    enum: ServiceKind,
    required: false,
    default: ServiceKind.HOME,
  })
  @IsEnum(ServiceKind)
  @IsOptional()
  kind?: ServiceKind;
}
