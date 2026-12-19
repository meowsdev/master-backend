import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
} from 'class-validator';

export class PayDueCashDto {
  @ApiProperty({ description: 'How much was paid (any amount up to the due)' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  amount!: number;
}

export class DecideDueCashDto {
  @ApiProperty({
    description: 'true: the cash came (the due goes down); false: it did not',
  })
  @IsBoolean()
  isReceived!: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}
