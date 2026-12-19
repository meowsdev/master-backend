import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { ASSIGNMENT_MODES } from './assign-order.dto';
import type { AssignmentMode } from './assign-order.dto';

/** An admin giving a running order (nobody arrived yet) to another partner. */
export class ReassignOrderDto {
  /** A partner profile id (not a user id), as in the assignable-partners list. */
  @ApiProperty()
  @IsUUID()
  partnerId!: string;

  /** ASSIGN: theirs at once, the old partner removed now. OFFER: moves only when they accept. */
  @ApiProperty({ enum: ASSIGNMENT_MODES })
  @IsIn(ASSIGNMENT_MODES)
  mode!: AssignmentMode;

  @ApiProperty({
    example: 'The partner is 3 hours late and not answering the phone',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason!: string;
}
