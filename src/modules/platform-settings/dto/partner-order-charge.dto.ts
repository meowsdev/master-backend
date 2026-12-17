import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsNumber, Max, Min } from 'class-validator';

/** The admin's rule for orders partners create: charge them or not, and at what percent (10 = 10%). */
export class PartnerOrderChargeDto {
  @IsBoolean()
  enabled!: boolean;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  rate!: number;
}

/** The global commission on orders from the platform, in percent (50 = 50%). */
export class PlatformOrderCommissionDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  rate!: number;
}

/** How much a partner may owe and still accept work, in taka. 0 = any due stops them. */
export class PartnerDueLimitDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000000)
  limit!: number;
}
