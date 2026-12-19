import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, IsUrl, MaxLength } from 'class-validator';

/** Exactly what the browser's own `PushSubscription.toJSON()` holds, flattened. */
export class SavePushSubscriptionDto {
  @ApiProperty({ description: "The browser's push address" })
  @IsString()
  @MaxLength(500)
  @IsUrl({ require_tld: false, protocols: ['https'] })
  endpoint!: string;

  @ApiProperty({ description: "The browser's public key for this address" })
  @IsString()
  @MaxLength(255)
  p256dh!: string;

  @ApiProperty({ description: 'The secret that goes with it' })
  @IsString()
  @MaxLength(255)
  auth!: string;
}

export class RemovePushSubscriptionDto {
  @ApiPropertyOptional({
    description: 'The address to forget. Left out: every browser of mine.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  endpoint?: string;
}
