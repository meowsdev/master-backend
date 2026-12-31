import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { VISIT_RETENTION_DAYS } from '../profile-visit-stats.service';

export class ProfileArrivalQueryDto {
  @ApiPropertyOptional({
    description:
      'The visit the short link started, so the click and the arrival are the same person, not two numbers.',
  })
  @IsOptional()
  @IsUUID()
  v?: string;
}

export class ProfileStatsQueryDto {
  @ApiPropertyOptional({
    default: 30,
    description: `How many days back, 1 to ${VISIT_RETENTION_DAYS}.`,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(VISIT_RETENTION_DAYS)
  days?: number;
}

export class SetDiscoverableDto {
  @ApiProperty({
    description:
      'On: clients find this partner in the directory. Off: they do not, though the public page still opens.',
  })
  @IsBoolean()
  isDiscoverable!: boolean;
}
