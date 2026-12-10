import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { MAX_TIP_AMOUNT } from '../../order-completion/dto/order-completion.dto';

/**
 * What a hand-made bKash payment is for. ORDER_ADVANCE also covers the customer's "Pay Now" on a due, which is
 * the same thing: money taken off an order's due before it is settled.
 */
export const MANUAL_PAYMENT_PURPOSES = [
  'ORDER_COMPLETION',
  'ORDER_ADVANCE',
  'PROVIDER_DUE',
] as const;
export type ManualPaymentPurpose = (typeof MANUAL_PAYMENT_PURPOSES)[number];

export const MANUAL_PAYMENT_STATUSES = [
  'PENDING',
  'APPROVED',
  'REJECTED',
] as const;
export type ManualPaymentStatus = (typeof MANUAL_PAYMENT_STATUSES)[number];

export class SubmitManualPaymentDto {
  @ApiProperty({ enum: MANUAL_PAYMENT_PURPOSES })
  @IsIn(MANUAL_PAYMENT_PURPOSES)
  purpose!: ManualPaymentPurpose;

  /** The order the money is for. Left out for a provider's due. */
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  orderId?: string;

  /** The bill part of what was sent, without the tip. */
  @ApiProperty({ example: 4500, minimum: 1 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(10_000_000)
  amount!: number;

  /** A tip sent with it; order completion only. */
  @ApiPropertyOptional({ example: 100, minimum: 0, maximum: MAX_TIP_AMOUNT })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_TIP_AMOUNT)
  tipAmount?: number;

  /** The bKash number the money was sent from: 11 digits starting with 01. */
  @ApiProperty({ example: '01712345678' })
  @IsString()
  @Matches(/^01\d{9}$/, {
    message: 'যে নাম্বার থেকে টাকা পাঠিয়েছেন সেটি ১১ ডিজিটের হতে হবে (01...)',
  })
  senderNumber!: string;

  /** The TrxID bKash gave for the send money. */
  @ApiProperty({ example: 'CL7A4B2XYZ' })
  @IsString()
  @MinLength(4)
  @MaxLength(40)
  transactionId!: string;

  /** The uploaded screenshot of the send money (POST /uploads/payment-proof). */
  @ApiProperty({ example: '/uploads/payment-proofs/abc.jpg' })
  @IsString()
  @MinLength(4)
  @MaxLength(500)
  screenshotUrl!: string;

  @ApiPropertyOptional({ example: 'বিকাশ অ্যাপ থেকে পাঠিয়েছি' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class ReviewManualPaymentDto {
  /** Why it was rejected; told to the payer. Not needed when approving. */
  @ApiPropertyOptional({ example: 'এই TrxID-তে কোনো টাকা আসেনি' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reviewNote?: string;
}
