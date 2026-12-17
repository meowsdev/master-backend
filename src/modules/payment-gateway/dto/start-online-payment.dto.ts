import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Min } from 'class-validator';

export class StartOnlinePaymentDto {
  @ApiProperty({
    example: 500,
    description:
      'How much to pay now, in taka. Never more than the order allows.',
  })
  @IsInt()
  @Min(1)
  amount!: number;
}
