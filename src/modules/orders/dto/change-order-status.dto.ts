import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderStatus } from '@prisma/client';
import { IsBoolean, IsEnum, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * One change from an order's status box: either a new status, or hold / resume (onHold). Always with the reason.
 */
export class ChangeOrderStatusDto {
  @ApiPropertyOptional({ enum: OrderStatus, example: OrderStatus.CANCELLED })
  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  @ApiPropertyOptional({ example: true, description: 'true = hold, false = resume' })
  @IsOptional()
  @IsBoolean()
  onHold?: boolean;

  @ApiProperty({ example: 'কাস্টমার বাসায় নেই, পরে আসতে বলেছেন' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}
