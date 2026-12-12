import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  OrderStatus,
  PaymentStatus,
  Prisma,
  ServiceKind,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { OrderNotifierService } from '../notifications/order-notifier.service';
import { isOrderStaff } from '../auth/role-policy';
import { AddOrderDeliveryDto, MAX_DELIVERY_LINK } from './dto/order-delivery.dto';

interface Actor {
  id: string;
  role: UserRole;
}

const ORDER_SELECT = {
  id: true,
  serviceKind: true,
  orderStatus: true,
  paymentStatus: true,
  dueAmount: true,
  customer: { select: { userId: true } },
  provider: { select: { userId: true } },
  technician: { select: { userId: true } },
} as const;

type LoadedOrder = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

/** The work can be handed over while the order runs, and again after it closed (a corrected file). */
const DELIVERABLE_STATUSES: OrderStatus[] = [
  OrderStatus.IN_PROGRESS,
  OrderStatus.COMPLETED,
];

export const isWebLink = (value: string) => /^https?:\/\/\S+$/i.test(value.trim());

/**
 * The link is open once the order is paid in full. Until then the customer sees that the delivery arrived, with the
 * note and the time, but not the link itself (owner, 2026-12-12: "পেমেন্ট কমপ্লিট না করা পর্যন্ত ইউজার সেটার
 * অ্যাক্সেস পাবে না").
 */
export const isDeliveryPaid = (order: {
  paymentStatus: PaymentStatus;
  dueAmount: Prisma.Decimal | number;
}) => order.paymentStatus === PaymentStatus.PAID || Number(order.dueAmount) <= 0;

/**
 * Digital work is handed over as a link. The provider (or the technician on the order, or staff) sends it; whoever is
 * on the order sees that it arrived. Only the customer's view is locked: everyone working on the order, and staff,
 * always see the link. Home & Field orders never use this: they are finished on site.
 */
@Injectable()
export class OrderDeliveryService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  /** One order's deliveries, newest first, already masked for whoever asks. */
  async list(orderId: string, actor: Actor) {
    const order = await this.loadOrder(orderId);
    this.assertOnOrder(order, actor);
    const rows = await this.prisma.orderDelivery.findMany({
      where: { orderId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, link: true, note: true, createdAt: true, createdById: true },
    });
    const isLocked = this.isLockedFor(order, actor);
    return {
      /** True only for the customer of an unpaid order: the links are hidden but the deliveries are not. */
      isLocked,
      dueAmount: Number(order.dueAmount),
      canAdd: this.mayAdd(order, actor),
      items: rows.map((row) => ({
        id: row.id,
        note: row.note,
        createdAt: row.createdAt,
        isMine: row.createdById === actor.id,
        link: isLocked ? null : row.link,
      })),
    };
  }

  /** The provider / technician on the order (or staff) hands the finished work over. */
  async add(orderId: string, dto: AddOrderDeliveryDto, actor: Actor) {
    const order = await this.loadOrder(orderId);
    if (!this.mayAdd(order, actor))
      throw new ForbiddenException(
        'Only the provider or technician handling this order can deliver the work',
      );
    if (!DELIVERABLE_STATUSES.includes(order.orderStatus))
      throw new BadRequestException(
        'The work can be delivered only while the order is in progress or after it is completed',
      );
    const link = assertDeliveryLink(dto.link);
    const created = await this.prisma.orderDelivery.create({
      data: {
        orderId,
        link,
        note: dto.note?.trim() ? dto.note.trim().slice(0, 500) : null,
        createdById: actor.id,
      },
      select: { id: true, note: true, createdAt: true },
    });
    this.announce(order, actor.id);
    return created;
  }

  /**
   * The link sent with Work Complete (the completion service already checked who the actor is and that the order
   * may be completed), so a digital order never completes without its delivery.
   */
  async recordFromCompletion(
    orderId: string,
    delivery: { link: string; note?: string },
    actor: Actor,
  ) {
    const link = assertDeliveryLink(delivery.link);
    const created = await this.prisma.orderDelivery.create({
      data: {
        orderId,
        link,
        note: delivery.note?.trim() ? delivery.note.trim().slice(0, 500) : null,
        createdById: actor.id,
      },
      select: { id: true, createdAt: true },
    });
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: ORDER_SELECT,
    });
    if (order) this.announce(order, actor.id);
    return created;
  }

  private announce(order: LoadedOrder, exceptUserId: string) {
    const due = Number(order.dueAmount);
    void this.notifier?.notifyOrder(order.id, {
      to: ['CUSTOMER', 'COUNSELOR'],
      text: 'কাজের ফাইল / লিঙ্ক পাঠানো হয়েছে',
      body: isDeliveryPaid(order)
        ? 'লিঙ্কটি চ্যাট থেকে খুলতে পারবেন।'
        : `পেমেন্ট ৳${due} সম্পন্ন হলে লিঙ্কটি খুলবে।`,
      exceptUserId,
    });
  }

  private async loadOrder(orderId: string): Promise<LoadedOrder> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: ORDER_SELECT,
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.serviceKind !== ServiceKind.DIGITAL)
      throw new BadRequestException(
        'Only a digital order is delivered as a link',
      );
    return order;
  }

  private isLockedFor(order: LoadedOrder, actor: Actor) {
    if (isDeliveryPaid(order)) return false;
    // Everyone working on the order, and staff, see their own work; only the customer waits for the payment.
    return order.customer?.userId === actor.id && !isOrderStaff(actor.role);
  }

  private mayAdd(order: LoadedOrder, actor: Actor) {
    if (isOrderStaff(actor.role)) return true;
    return (
      order.provider?.userId === actor.id ||
      order.technician?.userId === actor.id
    );
  }

  private assertOnOrder(order: LoadedOrder, actor: Actor) {
    const isOnOrder =
      order.customer?.userId === actor.id ||
      order.provider?.userId === actor.id ||
      order.technician?.userId === actor.id;
    if (!isOnOrder && !isOrderStaff(actor.role))
      throw new ForbiddenException('You are not part of this order');
  }
}

/** A delivery link must be a real web link: a bare file name helps nobody and cannot be opened. */
export function assertDeliveryLink(raw: string | undefined): string {
  const link = (raw ?? '').trim();
  if (!isWebLink(link) || link.length > MAX_DELIVERY_LINK)
    throw new BadRequestException(
      'কাজের লিঙ্কটি http:// বা https:// দিয়ে শুরু হওয়া একটি পূর্ণ লিঙ্ক হতে হবে',
    );
  return link;
}
