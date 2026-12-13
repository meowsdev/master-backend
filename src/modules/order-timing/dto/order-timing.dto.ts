import { ApiProperty } from '@nestjs/swagger';
import { TimeExtensionKind } from '@prisma/client';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { MAX_EXTENSION_MIN, MIN_EXTENSION_MIN } from '../timing-rules';

export class RequestTimeExtensionDto {
  @ApiProperty({
    enum: TimeExtensionKind,
    description: 'ARRIVAL: more time to arrive; WORK: more time to finish',
  })
  @IsEnum(TimeExtensionKind)
  kind!: TimeExtensionKind;

  @ApiProperty({
    example: 120,
    minimum: MIN_EXTENSION_MIN,
    maximum: MAX_EXTENSION_MIN,
  })
  @IsInt()
  @Min(MIN_EXTENSION_MIN)
  @Max(MAX_EXTENSION_MIN)
  minutes!: number;

  @ApiProperty({ example: 'Traffic jam on the road', maxLength: 300 })
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason!: string;
}

export class RespondTimeExtensionDto {
  @ApiProperty({
    description: 'true = accept (the deadline moves), false = decline',
  })
  @IsBoolean()
  accept!: boolean;
}

export class ResolveArrivalDisputeDto {
  @ApiProperty({
    description:
      'true = the partner really did not come (counts against them); false = they did',
  })
  @IsBoolean()
  confirmed!: boolean;
}
