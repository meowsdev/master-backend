import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/** The words of the two panels. Everything is optional: what is left out falls back to the built-in wording. */
export class OrderConfirmNoticeDto {
  @ApiPropertyOptional({
    description: 'Off: the client sees neither panel after confirming an order',
  })
  @IsOptional()
  @IsBoolean()
  isOn?: boolean;

  @ApiPropertyOptional() @IsOptional() @IsString() advanceTitle?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() advanceLead?: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'What the client gets for paying early, one line each',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  benefits?: string[];

  @ApiPropertyOptional() @IsOptional() @IsString() payLabel?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() skipLabel?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() noticeTitle?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() noticeLead?: string;

  @ApiPropertyOptional({
    type: [String],
    description:
      'The points a Home & Field client agrees to, one line each',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  points?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'The points a Digital client agrees to, one line each',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  digitalPoints?: string[];

  @ApiPropertyOptional() @IsOptional() @IsString() agreeLabel?: string;
}

export class SaveOrderConfirmNoticeDto {
  @ApiProperty({ type: OrderConfirmNoticeDto })
  @ValidateNested()
  @Type(() => OrderConfirmNoticeDto)
  notice!: OrderConfirmNoticeDto;

  @ApiPropertyOptional({
    description: 'The advance asked for on an order with no price yet, in taka',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  pricePendingAdvance?: number;

  @ApiPropertyOptional({
    description:
      'The most a client may pay while the order has no price, in taka',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  pricePendingAdvanceMax?: number;
}
