import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsOptional, ValidateIf, ValidateNested } from 'class-validator';
import {
  ClientCustomOrderDto,
  PlaceCartOrderDto,
} from '../../order-placement/dto/place-order.dto';

/** Which of the client's two ways of ordering is being paid for. */
export enum DigitalCheckoutKind {
  /** A package: one or more options of a main service, with a price the catalog already knows. */
  CART = 'CART',
  /** A custom request: no price yet, so a booking fee is paid to start it. */
  CUSTOM = 'CUSTOM',
}

/**
 * What the browser sends to start paying for a digital order that does not exist yet (owner, 2026-12-29). It
 * carries the very same order body the ordinary placement endpoints take, so the order placed once the money
 * arrives goes through exactly the same pricing, checks and dispatch as any other.
 */
export class DigitalCheckoutDto {
  @ApiProperty({ enum: DigitalCheckoutKind })
  @IsEnum(DigitalCheckoutKind)
  kind!: DigitalCheckoutKind;

  @ApiPropertyOptional({ type: PlaceCartOrderDto })
  @ValidateIf((body: DigitalCheckoutDto) => body.kind === DigitalCheckoutKind.CART)
  @ValidateNested()
  @Type(() => PlaceCartOrderDto)
  cart?: PlaceCartOrderDto;

  @ApiPropertyOptional({ type: ClientCustomOrderDto })
  @ValidateIf((body: DigitalCheckoutDto) => body.kind === DigitalCheckoutKind.CUSTOM)
  @ValidateNested()
  @Type(() => ClientCustomOrderDto)
  @IsOptional()
  custom?: ClientCustomOrderDto;
}
