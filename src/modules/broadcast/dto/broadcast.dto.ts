import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const AUDIENCE_ROLES = [
  'CLIENT',
  'PARTNER',
  'SPECIALIST',
  'COUNSELOR',
  /** Every office account: admin, manager, support, HR and counselor. */
  'STAFF',
  /** Clients, partners and specialists (what "everyone" has always meant here). */
  'ALL',
  /** Every account of every role, office staff included. */
  'EVERYONE',
] as const;
export const VERIFICATIONS = ['ALL', 'VERIFIED', 'UNVERIFIED'] as const;
/**
 * How reachable someone is right now (owner, 2026-12-19). Two different questions:
 *  - ONLINE / OFFLINE: is an app or page open with working data this minute (the socket)? A notification arrives now.
 *  - LOGGED_IN / LOGGED_OUT: is there still a session at all (a live refresh token)? Logged out means SMS them.
 */
export const PRESENCES = [
  'ALL',
  'ONLINE',
  'OFFLINE',
  'LOGGED_IN',
  'LOGGED_OUT',
] as const;
export const PICK_MODES = ['ALL', 'TOP', 'SELECTED'] as const;
/** Where it lands: the person's Support chat, or their notification bell. */
export const BROADCAST_CHANNELS = ['MESSAGE', 'NOTIFICATION'] as const;
export type BroadcastChannel = (typeof BROADCAST_CHANNELS)[number];
export type AudienceRole = (typeof AUDIENCE_ROLES)[number];
export type Verification = (typeof VERIFICATIONS)[number];
export type PickMode = (typeof PICK_MODES)[number];
export type Presence = (typeof PRESENCES)[number];

/** Who gets a broadcast. Used by the preview and by the broadcast itself. */
export class BroadcastAudienceDto {
  @ApiProperty({ enum: AUDIENCE_ROLES })
  @IsIn(AUDIENCE_ROLES)
  audienceRole!: AudienceRole;

  @ApiPropertyOptional({ enum: VERIFICATIONS, default: 'ALL' })
  @IsOptional()
  @IsIn(VERIFICATIONS)
  verification?: Verification;

  @ApiPropertyOptional({ enum: PRESENCES, default: 'ALL' })
  @IsOptional()
  @IsIn(PRESENCES)
  presence?: Presence;

  @ApiPropertyOptional({ enum: PICK_MODES, default: 'ALL' })
  @IsOptional()
  @IsIn(PICK_MODES)
  pickMode?: PickMode;

  @ApiPropertyOptional({
    description: 'TOP only: how many, by most completed orders',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  topN?: number;

  @ApiPropertyOptional({
    type: [String],
    description: 'SELECTED only: the people to send to',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @IsUUID('all', { each: true })
  includeIds?: string[];

  @ApiPropertyOptional({ type: [String], description: 'People left out' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @IsUUID('all', { each: true })
  excludeIds?: string[];
}

/** The audience plus the message: everything the cost of one send depends on (POST /broadcasts/sms-plan). */
export class BroadcastSmsPlanDto extends BroadcastAudienceDto {
  @ApiPropertyOptional({ enum: BROADCAST_CHANNELS, default: 'MESSAGE' })
  @IsOptional()
  @IsIn(BROADCAST_CHANNELS)
  channel?: BroadcastChannel;

  @ApiProperty()
  @IsString()
  @MaxLength(2000)
  message!: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  viaApp?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  viaSms?: boolean;
}

export class CreateBroadcastDto extends BroadcastAudienceDto {
  @ApiPropertyOptional({ enum: BROADCAST_CHANNELS, default: 'MESSAGE' })
  @IsOptional()
  @IsIn(BROADCAST_CHANNELS)
  channel?: BroadcastChannel;

  @ApiPropertyOptional({ description: 'NOTIFICATION only: its one-line title' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  title?: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  message!: string;

  @ApiPropertyOptional({
    default: true,
    description: "In the person's Support chat",
  })
  @IsOptional()
  @IsBoolean()
  viaApp?: boolean;

  @ApiPropertyOptional({
    default: false,
    description: 'Also send it as an SMS to their mobile (costs money)',
  })
  @IsOptional()
  @IsBoolean()
  viaSms?: boolean;

  /**
   * The admin saw the cost worked out (POST /broadcasts/sms-plan) and pressed OK. Required with viaSms, so no SMS
   * can ever be charged for by a stray request or an older app that never showed the figures (owner, 2026-12-19).
   */
  @ApiPropertyOptional({
    default: false,
    description: 'viaSms only: the admin confirmed the cost shown to them',
  })
  @IsOptional()
  @IsBoolean()
  smsConfirmed?: boolean;

  @ApiPropertyOptional({ description: 'ISO time to send at; empty = now' })
  @IsOptional()
  @IsDateString()
  scheduledAt?: string;
}
