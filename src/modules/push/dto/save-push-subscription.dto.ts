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

/**
 * The mobile app's own address: the device token FCM gave it. It is not a URL
 * and it carries no keys of its own — Google holds the device, and the server
 * signs the send with its service-account key instead (docs/push-notifications.md).
 */
export class SaveDeviceTokenDto {
  @ApiProperty({ description: "The phone's FCM device token" })
  @IsString()
  @MaxLength(500)
  token!: string;

  @ApiPropertyOptional({
    description: 'Which phone it is, so a person can tell their devices apart',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  platform?: string;
}
