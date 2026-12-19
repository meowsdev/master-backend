import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

/** Put a running order on hold (with the reason) or resume it. */
export class SetOrderHoldDto {
  @ApiProperty({ example: true, description: 'true = hold, false = resume' })
  @IsBoolean()
  onHold!: boolean;

  @ApiPropertyOptional({
    example: 'The parts are delayed',
    description: 'Required when holding',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}
