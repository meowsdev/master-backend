import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNumber,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';

/**
 * An admin sets a partner's commission on orders from the platform: the platform's share, in percent (10 = 10%).
 * null: the partner follows the global rate again.
 */
export class SetCommissionDto {
  @ValidateIf((_dto, value) => value !== null)
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  commissionRate!: number | null;
}

/** An admin turns a partner's auto-approval (after an hour unanswered) on or off. */
export class SetAutoApproveDto {
  @IsBoolean()
  enabled!: boolean;
}

/** A partner's charge on orders they create themselves, in percent; null follows the admin's one rule again. */
export class SetOwnOrderChargeDto {
  @ValidateIf((_dto, value) => value !== null)
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  rate!: number | null;
}

/**
 * How much THIS partner may owe and still accept work, in taka; null follows the limit every partner shares
 * (PlatformSetting.partnerDueLimit).
 */
export class SetDueLimitDto {
  @ValidateIf((_dto, value) => value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000000)
  dueLimit!: number | null;
}
