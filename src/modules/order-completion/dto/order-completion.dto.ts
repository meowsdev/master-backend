import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ExpenseItemDto } from '../../order-expense-claim/dto/expense-claim.dto';

export const COMPLETION_PAYMENT_MODES = ['CASH', 'ONLINE'] as const;
export const ONLINE_PAYMENT_METHODS = ['BKASH', 'NAGAD', 'CARD'] as const;
/** Upper bound for a tip, in BDT; stops a typo like 100000 from being charged. */
export const MAX_TIP_AMOUNT = 5000;

export class CompleteOrderDto {
  @ApiProperty({ enum: COMPLETION_PAYMENT_MODES })
  @IsIn(COMPLETION_PAYMENT_MODES)
  paymentMode!: (typeof COMPLETION_PAYMENT_MODES)[number];

  /** Cash only: what the client handed over as a tip. An online tip is paid in the app, not reported here. */
  @ApiPropertyOptional({ example: 100, minimum: 0, maximum: MAX_TIP_AMOUNT })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_TIP_AMOUNT)
  tipAmount?: number;

  /**
   * Cash only: the bill the job was finished for (the form shows the order's bill, the worker may change it). Left
   * out by older apps: the order's bill is used. The admin checks it with the client before approving.
   */
  @ApiPropertyOptional({ example: 4500, minimum: 0, maximum: 1_000_000 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  billAmount?: number;

  /** What was done, in the partner's / specialist's words; shown in the order's status history. Optional for older apps. */
  @ApiPropertyOptional({
    example: 'The compressor capacitor was replaced, the AC is cooling.',
  })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note?: string;

  /** Parts / costs spent on the job ("extra costs"). Optional; they go to an admin for approval. */
  @ApiPropertyOptional({ type: [ExpenseItemDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ExpenseItemDto)
  expenses?: ExpenseItemDto[];

  /**
   * Digital orders only, and required for them: the finished work's drive / document link. It is saved as the
   * order's delivery, which the client can open once they have paid. Ignored for a Home & Field order.
   */
  @ApiPropertyOptional({
    example: 'https://drive.google.com/file/d/abc123/view',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(500)
  deliveryLink?: string;

  /** What was delivered, if it differs from the completion note. */
  @ApiPropertyOptional({
    example: 'The source files and the PNG have been delivered.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  deliveryNote?: string;
}

export class FinishRevisionDto {
  /** Why the order came back after it was completed, in the partner's / specialist's words. */
  @ApiProperty({
    example: 'Gas pressure was low; the first service missed a small leak.',
  })
  @IsString()
  @MinLength(5)
  @MaxLength(1000)
  reason!: string;

  /** Was the first job's quality the cause? Kept for the partner's quality record. */
  @ApiProperty({ example: true })
  @IsBoolean()
  wasQualityIssue!: boolean;

  /** Needed only when extra charges were approved during the revision (money is still due). */
  @ApiPropertyOptional({ enum: COMPLETION_PAYMENT_MODES })
  @IsOptional()
  @IsIn(COMPLETION_PAYMENT_MODES)
  paymentMode?: (typeof COMPLETION_PAYMENT_MODES)[number];

  /** Parts / costs of the extra charges billed in this revision. Optional; they go to an admin for approval. */
  @ApiPropertyOptional({ type: [ExpenseItemDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ExpenseItemDto)
  expenses?: ExpenseItemDto[];
}

export class PayOnlineDto {
  @ApiProperty({ enum: ONLINE_PAYMENT_METHODS })
  @IsIn(ONLINE_PAYMENT_METHODS)
  method!: (typeof ONLINE_PAYMENT_METHODS)[number];

  @ApiPropertyOptional({ example: 100, minimum: 0, maximum: MAX_TIP_AMOUNT })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_TIP_AMOUNT)
  tipAmount?: number;
}
