import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ExpenseItemDto } from '../../order-expense-claim/dto/expense-claim.dto';

/**
 * Admin approving a hold / cancel / Work Complete request, optionally after correcting what the partner wrote (e.g. the client
 * phoned to say they paid more). Every field is optional: an empty body approves the request exactly as sent, so
 * older apps keep working. When clientPaid is sent, the admin's answer replaces the requester's.
 */
export class ApproveStatusRequestDto {
  @ApiPropertyOptional({
    example: true,
    description:
      "The admin's answer: did the client pay (cash, to the partner)?",
  })
  @IsOptional()
  @IsBoolean()
  clientPaid?: boolean;

  @ApiPropertyOptional({
    example: 3000,
    description:
      'How much the client paid, in taka. Required when clientPaid is true.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  clientPaidAmount?: number;

  @ApiPropertyOptional({
    type: [ExpenseItemDto],
    description: 'Cancel only: the parts / costs as the admin approves them.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ExpenseItemDto)
  expenses?: ExpenseItemDto[];

  @ApiPropertyOptional({
    example: 4500,
    description:
      'Work Complete only: the bill as the admin approves it (after checking with the client).',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  billAmount?: number;

  @ApiPropertyOptional({
    example: 100,
    description: 'Work Complete only: the cash tip as the admin approves it.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(5000)
  tipAmount?: number;

  @ApiPropertyOptional({
    example: false,
    description:
      'Work Complete only: the requester gave wrong figures. Sends them a warning and counts it.',
  })
  @IsOptional()
  @IsBoolean()
  flagWrongInfo?: boolean;

  @ApiPropertyOptional({
    example: 'The client said on the phone that they paid ৳3000',
    description: "The admin's note, shown in the status history.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}
