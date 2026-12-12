import { BadRequestException } from '@nestjs/common';
import { assertDeliveryLink } from '../order-delivery/order-delivery.service';

/**
 * A digital order's Work Complete (owner, 2026-12-12):
 * - the whole payment is online, so cash is refused (there is nobody on site to hand money to);
 * - the finished work comes with its drive / document link, saved as the order's delivery;
 * - there are no parts to buy, so no costs are reported (owner, 2026-12-12).
 * Home & Field completions never reach this check.
 */
export function assertDigitalCompletion(dto: {
  paymentMode: string;
  deliveryLink?: string;
  expenses?: Array<{ amount: number }>;
}): void {
  if (dto.paymentMode !== 'ONLINE')
    throw new BadRequestException(
      'ডিজিটাল সার্ভিসের পেমেন্ট সম্পূর্ণ অনলাইনে হয়: অনলাইন পেমেন্ট বেছে নিন',
    );
  if (dto.expenses?.some((item) => item.amount > 0))
    throw new BadRequestException(
      'ডিজিটাল কাজে বাড়তি খরচ (পার্টস) যোগ করা যায় না',
    );
  assertDeliveryLink(dto.deliveryLink);
}
