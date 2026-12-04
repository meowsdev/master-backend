import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { ASSIGNMENT_MODES } from './assign-order.dto';
import type { AssignmentMode } from './assign-order.dto';

/** An admin giving a running order (nobody arrived yet) to another provider. */
export class ReassignOrderDto {
  /** A provider profile id (not a user id), as in the assignable-providers list. */
  @ApiProperty()
  @IsUUID()
  providerId!: string;

  /** ASSIGN: theirs at once, the old provider removed now. OFFER: moves only when they accept. */
  @ApiProperty({ enum: ASSIGNMENT_MODES })
  @IsIn(ASSIGNMENT_MODES)
  mode!: AssignmentMode;

  @ApiProperty({ example: 'প্রোভাইডার ৩ ঘণ্টা লেট, ফোন ধরছেন না' })
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason!: string;
}
