import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class RequestScheduleChangeDto {
  @ApiProperty({
    example: '2026-12-14',
    description: 'The new visit day (YYYY-MM-DD, Dhaka calendar)',
  })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Date must be YYYY-MM-DD' })
  scheduledDate!: string;

  @ApiPropertyOptional({
    example: '03:00 PM - 04:00 PM',
    description:
      'One of the hour windows from the options endpoint. Home & Field: required. Digital: left out — only the delivery deadline day moves.',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  timeSlot?: string;

  @ApiPropertyOptional({
    example: 'I will not be at home at that time',
    description: 'Why the time is changing',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class RespondScheduleChangeDto {
  @ApiProperty({
    example: true,
    description: 'true approves the new time, false turns it down',
  })
  @IsBoolean()
  approve!: boolean;

  @ApiPropertyOptional({
    example: 'I am not free at that time',
    description: 'A note, kept with the answer',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}
