import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

/** Admin turning down a partner's / specialist's hold or cancel request: why. */
export class RejectStatusRequestDto {
  @ApiProperty({ example: 'কাজ শেষ করুন, client অপেক্ষা করছেন' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note!: string;
}
