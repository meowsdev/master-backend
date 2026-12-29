import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DigitalCheckoutService } from './digital-checkout.service';
import { DigitalCheckoutKind } from './dto/digital-checkout.dto';
import type { OrderPlacementService } from '../order-placement/order-placement.service';
import type { PrismaService } from '../../prisma/prisma.service';

/*
 * A digital package is never written down before its money is in (owner, 2026-12-29). What matters here is the
 * amount it costs to start, that a Home & Field order can never come through this door, and that the order is
 * placed through the very same service every other order goes through. A custom request is not paid for up
 * front at all, so it never reaches this service.
 */
function build(options: { kind?: string } = {}) {
  const prisma = {
    serviceCategory: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.kind === undefined ? { kind: 'DIGITAL' } : options.kind === 'MISSING' ? null : { kind: options.kind },
        ),
    },
  } as unknown as PrismaService;
  const placeCartOrder = jest.fn().mockResolvedValue({ order: { id: 'o-cart' } });
  const placement = {
    quoteCart: jest.fn().mockResolvedValue({ lines: [], total: 7500 }),
    placeCartOrder,
  } as unknown as OrderPlacementService;
  return { service: new DigitalCheckoutService(prisma, placement), placeCartOrder };
}

const cart = {
  kind: DigitalCheckoutKind.CART,
  cart: { categoryId: 'c1', items: [{ variantId: 'v1' }] },
} as never;

describe('what a digital package costs to start', () => {
  it('a package is paid in full, at the price the catalog worked out', async () => {
    const { service } = build();
    await expect(service.amountFor(cart)).resolves.toBe(7500);
  });

  it('refuses a Home & Field order: those are placed first and paid for after', async () => {
    const { service } = build({ kind: 'HOME' });
    await expect(service.amountFor(cart)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('refuses a service that is not there', async () => {
    const { service } = build({ kind: 'MISSING' });
    await expect(service.amountFor(cart)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('placing the order once the money is in', () => {
  it('places a package through the ordinary cart placement, as the payer', async () => {
    const { service, placeCartOrder } = build();
    await expect(service.place(cart, 'u-client')).resolves.toEqual({
      id: 'o-cart',
    });
    expect(placeCartOrder).toHaveBeenCalledWith(
      expect.objectContaining({ categoryId: 'c1' }),
      { id: 'u-client', role: 'CLIENT' },
    );
  });

  it('refuses an attempt that carries nothing to place', async () => {
    const { service } = build();
    await expect(service.place(null, 'u-client')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
