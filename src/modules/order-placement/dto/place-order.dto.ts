import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { OrderQuoteItemDto } from '../../order-quote/dto/create-order-quote.dto';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPhoneNumber,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  MinLength,
  Min,
  ValidateNested,
  IsIn,
  ValidateIf,
} from 'class-validator';

/** Staff's Unassigned order, kept on hold (follow-up later) or as cancelled (owner, 2026-12-08). */
export const UNASSIGNED_STATUSES = ['HOLD', 'CANCELLED'] as const;
export type UnassignedStatus = (typeof UNASSIGNED_STATUSES)[number];

export class AnswerDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  questionId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  optionId!: string;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  count?: number;
}

/** What affects the price. Shared by the live quote and the final order. */
export class QuoteOrderDto {
  /** The chosen sub-service (the "problem"); its main service is derived from it. */
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  serviceId!: string;

  @ApiPropertyOptional({
    minimum: 1,
    default: 1,
    description:
      'Units (ACs, fans, ...) when the sub-service is priced per unit',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  quantity?: number;

  @ApiPropertyOptional({ type: [AnswerDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => AnswerDto)
  answers?: AnswerDto[];
}

/** Deliberately has no price field: the backend works the price out itself. */
export class PlaceOrderDto extends QuoteOrderDto {
  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  /** Home & Field: required (the service refuses the order without it). Digital: no place at all. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  districtId?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  upazilaId?: number;

  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  addressDetail?: string;

  @ApiProperty({ example: '2026-11-20' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'scheduledDate must be YYYY-MM-DD',
  })
  scheduledDate!: string;

  /** The visit window. A digital order has none: its date is the delivery deadline. */
  @ApiPropertyOptional({ example: '09:00 AM - 11:00 AM' })
  @IsOptional()
  @IsString()
  timeSlot?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  imageUrls?: string[];
}

/** The admin's New order form asks who a number is before the order is placed. */
export class CustomerLookupQueryDto {
  @ApiProperty({ example: '+8801712345678' })
  @IsPhoneNumber()
  phone!: string;
}

/** An order an admin places for a customer who did not order through the app. */
export class AdminPlaceOrderDto extends PlaceOrderDto {
  @ApiProperty({
    example: '+8801712345678',
    description:
      'The customer; created as a customer account if the number is new',
  })
  @IsPhoneNumber()
  customerPhone!: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  customerName?: string;
}

/** Bounds for a custom order's price, in BDT: stops a typo like 250000 instead of 2500. */
export const MIN_CUSTOM_ORDER_PRICE = 1;
export const MAX_CUSTOM_ORDER_PRICE = 200000;

/** Bounds for the work time staff give a custom order: 15 minutes to 24 hours. */
export const MIN_ORDER_DURATION_MIN = 15;
export const MAX_ORDER_DURATION_MIN = 24 * 60;

/**
 * An admin's order for a service that is not in the catalog: the admin types the main service, the sub-service,
 * the details and the price. Everything else (customer, place, time) is the same as any admin order.
 */
export class AdminCustomOrderDto {
  @ApiProperty({
    example: '+8801712345678',
    description:
      'The customer; created as a customer account if the number is new',
  })
  @IsPhoneNumber()
  customerPhone!: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  customerName?: string;

  @ApiProperty({ example: 'Generator', maxLength: 100 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  mainServiceName!: string;

  @ApiProperty({ example: 'Generator servicing', maxLength: 200 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  subServiceName!: string;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      "Optional: the catalog main service the problem belongs to (the Services tab's Custom card). Given, the order is that main service's custom request, like a customer's own: its chat tab and only providers of that service. Left out, the hidden custom service as before",
  })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({
    enum: UNASSIGNED_STATUSES,
    description:
      "Staff only (the + menu's Unassigned): no provider is asked and none hears of it. HOLD: kept on hold until staff send it to a provider (the visit's day is chosen then), with a follow-up time for the counselor. CANCELLED: kept as a cancelled order. Given, scheduledDate / timeSlot are not asked",
  })
  @IsOptional()
  @IsIn(UNASSIGNED_STATUSES)
  unassignedStatus?: UnassignedStatus;

  @ApiPropertyOptional({ maxLength: 300, description: 'Why it is held or cancelled (needed for CANCELLED)' })
  @ValidateIf((dto: AdminCustomOrderDto) => dto.unassignedStatus === 'CANCELLED' || dto.unassignedReason !== undefined)
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  unassignedReason?: string;

  @ApiPropertyOptional({ example: '2026-12-10', description: 'HOLD: the day the counselor follows up with the customer' })
  @ValidateIf((dto: AdminCustomOrderDto) => dto.unassignedStatus === 'HOLD')
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'followUpDate must be YYYY-MM-DD' })
  followUpDate?: string;

  @ApiPropertyOptional({ example: '09:00 AM - 11:00 AM', description: 'HOLD: the follow-up time slot (it starts at the slot start)' })
  @ValidateIf((dto: AdminCustomOrderDto) => dto.unassignedStatus === 'HOLD')
  @IsString()
  followUpSlot?: string;

  @ApiPropertyOptional({
    example: 2500,
    minimum: MIN_CUSTOM_ORDER_PRICE,
    maximum: MAX_CUSTOM_ORDER_PRICE,
    description:
      'Optional: left out, the order waits for a price, which the provider sends after the visit (like a customer custom order)',
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_CUSTOM_ORDER_PRICE)
  @Max(MAX_CUSTOM_ORDER_PRICE)
  price?: number;

  @ApiPropertyOptional({
    example: 180,
    minimum: MIN_ORDER_DURATION_MIN,
    maximum: MAX_ORDER_DURATION_MIN,
    description:
      'Optional: how long the work should take, in minutes (the form asks in hours)',
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_ORDER_DURATION_MIN)
  @Max(MAX_ORDER_DURATION_MIN)
  durationMin?: number;

  /** Home & Field: required. A digital order has no place at all (owner, 2026-12-12); the service checks it. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  districtId?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  upazilaId?: number;

  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  addressDetail?: string;

  /** Not asked for an Unassigned order (unassignedStatus): its visit day is chosen when staff send it to a provider. */
  @ApiProperty({ example: '2026-11-20' })
  @ValidateIf((dto: AdminCustomOrderDto) => !dto.unassignedStatus)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'scheduledDate must be YYYY-MM-DD',
  })
  scheduledDate!: string;

  @ApiProperty({ example: '09:00 AM - 11:00 AM' })
  @ValidateIf((dto: AdminCustomOrderDto) => !dto.unassignedStatus)
  @IsString()
  timeSlot!: string;
}

/** One option in the cart. */
export class CartItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  variantId!: string;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  quantity?: number;
}

/** A cart of one main service's options. Shared by the live quote and the order. */
export class QuoteCartDto {
  @ApiProperty({
    format: 'uuid',
    description: 'The main service (chat) the cart belongs to',
  })
  @IsUUID()
  categoryId!: string;

  @ApiProperty({ type: [CartItemDto] })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => CartItemDto)
  items!: CartItemDto[];

  @ApiPropertyOptional({ type: [AnswerDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => AnswerDto)
  answers?: AnswerDto[];
}

/**
 * Where and when: the same for a cart order and a custom order.
 *
 * The place is optional here for one reason only: a digital order has none (owner, 2026-12-12) — nobody goes
 * anywhere. Every Home & Field order is still refused without a valid district, upazila and address; that check
 * moved one step in, to the service (`resolvePlace`), where the order's kind is known.
 */
export class OrderPlaceFieldsDto {
  @ApiPropertyOptional({ description: 'Home & Field: required. Digital: left out' })
  @IsOptional()
  @IsInt()
  districtId?: number;

  @ApiPropertyOptional({ description: 'Home & Field: required. Digital: left out' })
  @IsOptional()
  @IsInt()
  upazilaId?: number;

  @ApiPropertyOptional({ maxLength: 300, description: 'Home & Field: required. Digital: left out' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  addressDetail?: string;

  @ApiProperty({ example: '2026-11-20' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'scheduledDate must be YYYY-MM-DD',
  })
  scheduledDate!: string;

  /**
   * The visit window. A digital order has none (docs/digital-service.md): its scheduledDate is the delivery
   * deadline. A Home & Field order without one is still refused, by assertValidSchedule, with the same message.
   */
  @ApiPropertyOptional({ example: '09:00 AM - 11:00 AM' })
  @IsOptional()
  @IsString()
  timeSlot?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  imageUrls?: string[];
}

/** Deliberately has no price field: the backend works the price out itself. */
export class PlaceCartOrderDto extends OrderPlaceFieldsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  categoryId!: string;

  @ApiProperty({ type: [CartItemDto] })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => CartItemDto)
  items!: CartItemDto[];

  @ApiPropertyOptional({ type: [AnswerDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => AnswerDto)
  answers?: AnswerDto[];

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;
}

/** The customer's Custom card: a problem not in the catalog. No price; the provider quotes after a free visit. */
export class CustomerCustomOrderDto extends OrderPlaceFieldsDto {
  @ApiProperty({
    format: 'uuid',
    description: 'The main service the problem belongs to',
  })
  @IsUUID()
  categoryId!: string;

  @ApiProperty({ maxLength: 1000 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  description!: string;
}

/** A cart an admin orders for a customer, identified by phone number (created as a customer if new). */
export class AdminPlaceCartOrderDto extends PlaceCartOrderDto {
  @ApiProperty({
    example: '+8801712345678',
    description:
      'The customer; created as a customer account if the number is new',
  })
  @IsPhoneNumber()
  customerPhone!: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  customerName?: string;
}

/**
 * The + button's Quotation (a provider or an admin): a custom order made with its first price, item by item, for
 * the customer to accept in the order chat. The same customer, service and place as a custom order, but no fixed
 * price: the order's price is the quotation the customer accepts.
 */
export class QuotationOrderDto extends OmitType(AdminCustomOrderDto, [
  'price',
  'unassignedStatus',
  'unassignedReason',
  'followUpDate',
  'followUpSlot',
] as const) {
  @ApiProperty({ type: [OrderQuoteItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => OrderQuoteItemDto)
  items!: OrderQuoteItemDto[];

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
