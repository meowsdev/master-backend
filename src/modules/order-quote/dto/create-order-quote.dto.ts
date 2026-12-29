import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export const QUOTE_ITEM_TYPES = ['PARTS', 'TOOLS', 'LABOUR', 'OTHER'] as const;
export type QuoteItemType = (typeof QUOTE_ITEM_TYPES)[number];

/**
 * One line of a price (quotation). `label` and `amount` are all an old client sends. A quotation line can also say
 * what kind it is, what it is for, how many at what price (then the amount is worked out from them), and whether it
 * may not be needed (listed, but not counted in the total).
 */
export class OrderQuoteItemDto {
  @ApiProperty({ example: 'Compressor repair (labour)' })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  label!: string;

  @ApiProperty({ example: 1500, minimum: 1 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(1_000_000)
  amount!: number;

  @ApiPropertyOptional({ enum: QUOTE_ITEM_TYPES })
  @IsOptional()
  @IsIn(QUOTE_ITEM_TYPES)
  type?: QuoteItemType;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  purpose?: string;

  @ApiPropertyOptional({ minimum: 0.01 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100_000)
  quantity?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  unitPrice?: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isOptional?: boolean;
}

export class CreateOrderQuoteDto {
  @ApiProperty({ type: [OrderQuoteItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => OrderQuoteItemDto)
  items!: OrderQuoteItemDto[];

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  /**
   * Digital orders only (owner, 2026-12-12): a new delivery deadline sent with the price. The order's date moves
   * to it at once, so the client sees the deadline they are accepting. Refused on a Home & Field order, whose
   * visit day is moved with a schedule change instead.
   */
  @ApiPropertyOptional({ example: '2027-02-10' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'deadline must be YYYY-MM-DD' })
  deadline?: string;

  /**
   * Digital orders only (owner, 2026-12-29): how many free revisions the offer includes, the way a Fiverr custom
   * offer names them. It lands on the order, so the client accepts a price and a number of rounds together.
   * Left out, the order keeps what it already had (the option's number, or the platform default).
   */
  @ApiPropertyOptional({ example: 3, minimum: 0, maximum: 20 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  freeRevisions?: number;
}
