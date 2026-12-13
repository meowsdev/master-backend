import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

/** Admin turning down a partner's / specialist's hold or cancel request: why. */
export class RejectStatusRequestDto {
  @ApiProperty({ example: 'Finish the work, the client is waiting' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note!: string;
}
