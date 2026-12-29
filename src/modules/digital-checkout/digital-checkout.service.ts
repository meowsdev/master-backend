import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { CatalogLevel, Prisma, ServiceKind, UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { OrderPlacementService } from '../order-placement/order-placement.service';
import { SETTINGS_ID } from '../order-confirm-flow/order-confirm-flow.service';
import {
  DigitalCheckoutDto,
  DigitalCheckoutKind,
} from './dto/digital-checkout.dto';

/** The booking fee a custom digital request starts with, when no admin has set one. */
export const DEFAULT_DIGITAL_BOOKING_FEE = 300;

/** The purpose written on the payment attempt, beside ORDER_ADVANCE. */
export const DIGITAL_CHECKOUT = 'DIGITAL_CHECKOUT';

/**
 * Pay first, then the order exists (owner, 2026-12-29).
 *
 * A digital job is done and handed over online, so there is nothing to collect at a door afterwards: the money
 * comes first or the order is never placed at all. That is the whole of this service.
 *
 *  - a **package** is paid in full: the catalog already knows the price, so the client pays it and the order is
 *    born paid;
 *  - a **custom request** has no price yet, so the client pays the booking fee an admin set
 *    (`PlatformSetting.pricePendingAdvance`, ৳300 unless changed) to start it. It is an advance, not a charge:
 *    it comes off the bill the partner later agrees with them.
 *
 * Nothing is written to the orders table until the gateway confirms the money. Until then the order lives as the
 * `payload` of its payment attempt, and `OnlinePaymentService.settle()` asks this service to place it.
 *
 * A Home & Field order never comes through here: it is placed first and paid for afterwards, exactly as always.
 */
@Injectable()
export class DigitalCheckoutService {
  private readonly logger = new Logger(DigitalCheckoutService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly placement: OrderPlacementService,
  ) {}

  /** The booking fee for a custom request, as the admin set it. */
  async bookingFee(): Promise<number> {
    try {
      const row = await this.prisma.platformSetting.findUnique({
        where: { id: SETTINGS_ID },
        select: { pricePendingAdvance: true },
      });
      return Math.max(1, row?.pricePendingAdvance ?? DEFAULT_DIGITAL_BOOKING_FEE);
    } catch {
      return DEFAULT_DIGITAL_BOOKING_FEE;
    }
  }

  /**
   * What this order will cost to start, and a check that it really is a digital one. Throws exactly the same
   * errors the placement endpoints throw, so a broken order is refused before the client is sent to the gateway
   * rather than after they have paid.
   */
  async amountFor(body: DigitalCheckoutDto): Promise<number> {
    if (body.kind === DigitalCheckoutKind.CART) {
      const dto = body.cart;
      if (!dto) throw new BadRequestException('The cart is missing');
      await this.assertDigitalCategory(dto.categoryId);
      const quote = await this.placement.quoteCart(dto);
      const total = Math.floor(quote.total);
      if (total < 1)
        throw new BadRequestException('This order has nothing to pay for');
      return total;
    }
    const dto = body.custom;
    if (!dto) throw new BadRequestException('The request is missing');
    await this.assertDigitalCategory(dto.categoryId);
    return await this.bookingFee();
  }

  /** The order the client paid for, placed now that the money is in. */
  async place(payload: Prisma.JsonValue, payerId: string) {
    const body = payload as unknown as DigitalCheckoutDto | null;
    if (!body?.kind) throw new BadRequestException('Nothing to place');
    const user = { id: payerId, role: UserRole.CLIENT };
    const placed =
      body.kind === DigitalCheckoutKind.CART
        ? await this.placement.placeCartOrder(
            body.cart ?? this.missing('cart'),
            user,
          )
        : await this.placement.placeClientCustomOrder(
            body.custom ?? this.missing('request'),
            user,
          );
    return placed.order;
  }

  private missing(what: string): never {
    throw new BadRequestException(`The ${what} is missing`);
  }

  /** Only a digital main service is paid for up front; a Home & Field one is refused here. */
  private async assertDigitalCategory(categoryId: string) {
    const category = await this.prisma.serviceCategory.findFirst({
      where: {
        id: categoryId,
        level: CatalogLevel.MAIN_SERVICE,
        isActive: true,
        isDeleted: false,
      },
      select: { kind: true },
    });
    if (!category) throw new NotFoundException('Service not found');
    if (category.kind !== ServiceKind.DIGITAL)
      throw new BadRequestException(
        'Only a digital order is paid for before it is placed',
      );
  }
}
