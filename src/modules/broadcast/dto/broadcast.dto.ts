import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const AUDIENCE_ROLES = [
  'CUSTOMER',
  'PROVIDER',
  'TECHNICIAN',
  'ALL',
] as const;
export const VERIFICATIONS = ['ALL', 'VERIFIED', 'UNVERIFIED'] as const;
export const PICK_MODES = ['ALL', 'TOP', 'SELECTED'] as const;
export type AudienceRole = (typeof AUDIENCE_ROLES)[number];
export type Verification = (typeof VERIFICATIONS)[number];
export type PickMode = (typeof PICK_MODES)[number];

/** Who gets a broadcast. Used by the preview and by the broadcast itself. */
export class BroadcastAudienceDto {
  @ApiProperty({ enum: AUDIENCE_ROLES })
  @IsIn(AUDIENCE_ROLES)
  audienceRole!: AudienceRole;

  @ApiPropertyOptional({ enum: VERIFICATIONS, default: 'ALL' })
  @IsOptional()
  @IsIn(VERIFICATIONS)
  verification?: Verification;

  @ApiPropertyOptional({ enum: PICK_MODES, default: 'ALL' })
  @IsOptional()
  @IsIn(PICK_MODES)
  pickMode?: PickMode;

  @ApiPropertyOptional({
    description: 'TOP only: how many, by most completed orders',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  topN?: number;

  @ApiPropertyOptional({
    type: [String],
    description: 'SELECTED only: the people to send to',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @IsUUID('all', { each: true })
  includeIds?: string[];

  @ApiPropertyOptional({ type: [String], description: 'People left out' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @IsUUID('all', { each: true })
  excludeIds?: string[];
}

export class CreateBroadcastDto extends BroadcastAudienceDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  message!: string;

  @ApiPropertyOptional({
    default: true,
    description: "In the person's Support chat",
  })
  @IsOptional()
  @IsBoolean()
  viaApp?: boolean;

  @ApiPropertyOptional({
    default: false,
    description: 'SMS (waits until a gateway exists)',
  })
  @IsOptional()
  @IsBoolean()
  viaSms?: boolean;

  @ApiPropertyOptional({ description: 'ISO time to send at; empty = now' })
  @IsOptional()
  @IsDateString()
  scheduledAt?: string;
}
