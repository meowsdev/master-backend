import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, ValidateNested } from 'class-validator';
import { PlaceCartOrderDto } from '../../order-placement/dto/place-order.dto';

/**
 * Which way of ordering is paid for before it is placed. Only a package is: a custom request is placed first and
 * paid for later, once the partner and the client have agreed a price (owner, 2026-12-29).
 */
export enum DigitalCheckoutKind {
  /** A package: one or more options of a main service, with a price the catalog already knows. */
  CART = 'CART',
}

/**
 * What the browser sends to start paying for a digital package that does not exist yet (owner, 2026-12-29). It
 * carries the very same order body the ordinary placement endpoint takes, so the order placed once the money
 * arrives goes through exactly the same pricing, checks and dispatch as any other.
 */
export class DigitalCheckoutDto {
  @ApiProperty({ enum: DigitalCheckoutKind })
  @IsEnum(DigitalCheckoutKind)
  kind!: DigitalCheckoutKind;

  @ApiProperty({ type: PlaceCartOrderDto })
  @ValidateNested()
  @Type(() => PlaceCartOrderDto)
  cart!: PlaceCartOrderDto;
}
