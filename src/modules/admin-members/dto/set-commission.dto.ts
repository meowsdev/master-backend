import { Type } from 'class-transformer';
import { IsBoolean, IsNumber, Max, Min, ValidateIf } from 'class-validator';

/**
 * An admin sets a provider's commission on orders from the platform: the platform's share, in percent (10 = 10%).
 * null: the provider follows the global rate again.
 */
export class SetCommissionDto {
  @ValidateIf((_dto, value) => value !== null)
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  commissionRate!: number | null;
}

/** An admin turns a provider's auto-approval (after an hour unanswered) on or off. */
export class SetAutoApproveDto {
  @IsBoolean()
  enabled!: boolean;
}

/** A provider's charge on orders they create themselves, in percent; null follows the admin's one rule again. */
export class SetOwnOrderChargeDto {
  @ValidateIf((_dto, value) => value !== null)
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  rate!: number | null;
}
