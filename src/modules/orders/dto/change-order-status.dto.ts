import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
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
import { OrderFollowUpDto } from '../../order-assignment/dto/assign-order.dto';

/**
 * One change from an order's status box: either a new status, or hold / resume (onHold). Always with the reason.
 */
export class ChangeOrderStatusDto {
  @ApiPropertyOptional({ enum: OrderStatus, example: OrderStatus.CANCELLED })
  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  @ApiPropertyOptional({
    example: true,
    description: 'true = hold, false = resume',
  })
  @IsOptional()
  @IsBoolean()
  onHold?: boolean;

  @ApiProperty({ example: 'The client is not at home, asked us to come later' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional({
    example: true,
    description:
      'Hold / cancel: did the client pay anything (cash, to the partner)? Optional, so older apps keep working.',
  })
  @IsOptional()
  @IsBoolean()
  clientPaid?: boolean;

  @ApiPropertyOptional({
    example: 500,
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
    description:
      'Cancel only: parts / costs spent on the job. They go to an admin for approval.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ExpenseItemDto)
  expenses?: ExpenseItemDto[];

  @ApiPropertyOptional({
    type: OrderFollowUpDto,
    description:
      'Hold of a running order: the day and slot to follow up with the client (the app requires it; optional here so older apps keep working).',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => OrderFollowUpDto)
  followUp?: OrderFollowUpDto;
}
