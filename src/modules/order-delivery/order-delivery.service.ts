import {
  BadRequestException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  OrderStatus,
  PaymentStatus,
  Prisma,
  RevisionStatus,
  ServiceKind,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { OrderCompletionService } from '../order-completion/order-completion.service';
import { OrderNotifierService } from '../notifications/order-notifier.service';
import { isOrderStaff } from '../auth/role-policy';
import {
  AddOrderDeliveryDto,
  MAX_DELIVERY_LINK,
} from './dto/order-delivery.dto';
import {
  assertOnOrder,
  isOrderClient,
  isWorkingPartner,
  ORDER_PARTY_SELECT,
} from '../../common/order-party';
import { loadOrderOrThrow } from '../../common/load-order';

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
  // Set once the order was settled: after that a revision is the warranty one, finished with "Revision Done".
  completedAt: true,
  revisions: { select: { id: true, revisionStatus: true } },
  ...ORDER_PARTY_SELECT,
} as const;

type LoadedOrder = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

/** The work can be handed over while the order runs, and again after it closed (a corrected file). */
const DELIVERABLE_STATUSES: OrderStatus[] = [
  OrderStatus.IN_PROGRESS,
  OrderStatus.COMPLETED,
];

export const isWebLink = (value: string) =>
  /^https?:\/\/\S+$/i.test(value.trim());

/**
 * The link is open once the order is paid in full. Until then the client sees that the delivery arrived, with the
 * note and the time, but not the link itself (owner, 2026-12-12: the user gets no access to it until the payment
 * is complete).
 */
export const isDeliveryPaid = (order: {
  paymentStatus: PaymentStatus;
  dueAmount: Prisma.Decimal | number;
}) =>
  order.paymentStatus === PaymentStatus.PAID || Number(order.dueAmount) <= 0;

/**
 * Digital work is handed over as a link. The partner (or the specialist on the order, or staff) sends it; whoever is
 * on the order sees that it arrived. Only the client's view is locked: everyone working on the order, and staff,
 * always see the link. Home & Field orders never use this: they are finished on site.
 */
@Injectable()
export class OrderDeliveryService {
  private readonly logger = new Logger(OrderDeliveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifier?: OrderNotifierService,
    @Optional()
    @Inject(forwardRef(() => OrderCompletionService))
    private readonly completion?: OrderCompletionService,
  ) {}

  /** One order's deliveries, newest first, already masked for whoever asks. */
  async list(orderId: string, actor: Actor) {
    const order = await this.loadOrder(orderId);
    assertOnOrder(order, actor);
    const rows = await this.prisma.orderDelivery.findMany({
      where: { orderId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        link: true,
        note: true,
        createdAt: true,
        createdById: true,
      },
    });
    const isLocked = this.isLockedFor(order, actor);
    return {
      /** True only for the client of an unpaid order: the links are hidden but the deliveries are not. */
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

  /** The partner / specialist on the order (or staff) hands the finished work over. */
  async add(orderId: string, dto: AddOrderDeliveryDto, actor: Actor) {
    const order = await this.loadOrder(orderId);
    if (!this.mayAdd(order, actor))
      throw new ForbiddenException(
        'Only the partner or specialist handling this order can deliver the work',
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
    // Sending the work is the completion request on a digital order: the client then pays from the card, and
    // that payment completes the order (owner, 2026-12-12).
    await this.askForPayment(order, actor);
    return created;
  }

  /**
   * Digital only: the worker handed the work over, so the order starts waiting for the client's online payment
   * (the same state "Work Complete" puts it in). Best effort — the link is saved either way: staff sending a link do not
   * complete anybody's work, an order already waiting stays as it is, and an unverified client, an open revision
   * or a price still being agreed simply leave the order running, to be finished the usual way.
   */
  private async askForPayment(order: LoadedOrder, actor: Actor) {
    if (!this.completion) return;
    if (order.orderStatus !== OrderStatus.IN_PROGRESS) return;
    if (!isWorkingPartner(order, actor)) return;
    // Already paid for once: this is the 7-day warranty, which the partner closes with "Revision Done".
    if (order.completedAt) return;
    try {
      // The work was sent back before it was accepted and has now been redone: that revision is over.
      await this.closeRevisionBeforePayment(order);
      await this.completion.requestOnlinePaymentForDelivery(order.id, actor);
    } catch (error) {
      this.logger.warn(
        `Order ${order.id} keeps running after its delivery: ${(error as Error).message}`,
      );
    }
  }

  /** A revision asked for before the work was accepted ends when the redone work is sent (owner, 2026-12-12). */
  private async closeRevisionBeforePayment(order: LoadedOrder) {
    const open = order.revisions
      .filter(
        (revision) =>
          revision.revisionStatus === RevisionStatus.REQUESTED ||
          revision.revisionStatus === RevisionStatus.ACCEPTED,
      )
      .map((revision) => revision.id);
    if (open.length === 0) return;
    await this.prisma.serviceRevision.updateMany({
      where: { id: { in: open } },
      data: {
        revisionStatus: RevisionStatus.COMPLETED,
        completedAt: new Date(),
      },
    });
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
      to: ['CLIENT', 'COUNSELOR'],
      text: 'The work files / link have been sent',
      body: isDeliveryPaid(order)
        ? 'You can open the link from the chat.'
        : `The link opens once the ৳${due} payment is complete.`,
      exceptUserId,
    });
  }

  private async loadOrder(orderId: string): Promise<LoadedOrder> {
    const order = await loadOrderOrThrow(this.prisma, orderId, ORDER_SELECT);
    if (order.serviceKind !== ServiceKind.DIGITAL)
      throw new BadRequestException(
        'Only a digital order is delivered as a link',
      );
    return order;
  }

  private isLockedFor(order: LoadedOrder, actor: Actor) {
    if (isDeliveryPaid(order)) return false;
    // Everyone working on the order, and staff, see their own work; only the client waits for the payment.
    return isOrderClient(order, actor) && !isOrderStaff(actor.role);
  }

  private mayAdd(order: LoadedOrder, actor: Actor) {
    return isOrderStaff(actor.role) || isWorkingPartner(order, actor);
  }
}

/** A delivery link must be a real web link: a bare file name helps nobody and cannot be opened. */
export function assertDeliveryLink(raw: string | undefined): string {
  const link = (raw ?? '').trim();
  if (!isWebLink(link) || link.length > MAX_DELIVERY_LINK)
    throw new BadRequestException(
      'The work link has to be a full link starting with http:// or https://',
    );
  return link;
}
