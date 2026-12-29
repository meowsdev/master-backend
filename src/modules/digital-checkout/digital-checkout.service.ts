import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { CatalogLevel, Prisma, ServiceKind, UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { OrderPlacementService } from '../order-placement/order-placement.service';
import {
  DigitalCheckoutDto,
  DigitalCheckoutKind,
} from './dto/digital-checkout.dto';

/** The purpose written on the payment attempt, beside ORDER_ADVANCE. */
export const DIGITAL_CHECKOUT = 'DIGITAL_CHECKOUT';

/**
 * A digital package is paid for first, then the order exists (owner, 2026-12-29).
 *
 * The catalog already knows what a package costs, so the client pays the whole of it and the order is born paid.
 * Nothing is written to the orders table until the gateway confirms the money: until then the order lives as the
 * `payload` of its payment attempt, and `OnlinePaymentService.settle()` asks this service to place it.
 *
 * A **custom** digital request does not come through here (owner, 2026-12-29): it is placed with no payment at
 * all, the client and the partner talk it over in the chat, and the money is asked for once a price is agreed.
 * A Home & Field order never comes through here either: it is placed first and paid for afterwards, as always.
 */
@Injectable()
export class DigitalCheckoutService {
  private readonly logger = new Logger(DigitalCheckoutService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly placement: OrderPlacementService,
  ) {}

  /**
   * What this package will cost to start, and a check that it really is a digital one. Throws exactly the same
   * errors the placement endpoint throws, so a broken order is refused before the client is sent to the gateway
   * rather than after they have paid.
   */
  async amountFor(body: DigitalCheckoutDto): Promise<number> {
    const dto = body.cart;
    if (!dto) throw new BadRequestException('The cart is missing');
    await this.assertDigitalCategory(dto.categoryId);
    const quote = await this.placement.quoteCart(dto);
    const total = Math.floor(quote.total);
    if (total < 1)
      throw new BadRequestException('This order has nothing to pay for');
    return total;
  }

  /** The order the client paid for, placed now that the money is in. */
  async place(payload: Prisma.JsonValue, payerId: string) {
    const body = payload as unknown as DigitalCheckoutDto | null;
    if (body?.kind !== DigitalCheckoutKind.CART || !body.cart)
      throw new BadRequestException('Nothing to place');
    const placed = await this.placement.placeCartOrder(body.cart, {
      id: payerId,
      role: UserRole.CLIENT,
    });
    return placed.order;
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
        'Only a digital package is paid for before it is placed',
      );
  }
}
