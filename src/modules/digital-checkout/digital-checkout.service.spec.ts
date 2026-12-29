import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  DEFAULT_DIGITAL_BOOKING_FEE,
  DigitalCheckoutService,
} from './digital-checkout.service';
import { DigitalCheckoutKind } from './dto/digital-checkout.dto';
import type { OrderPlacementService } from '../order-placement/order-placement.service';
import type { PrismaService } from '../../prisma/prisma.service';

/*
 * A digital order is never written down before its money is in (owner, 2026-12-29). What matters here is the
 * amount each kind costs to start, that a Home & Field order can never come through this door, and that the
 * order is placed through the very same service every other order goes through.
 */
function build(options: { kind?: string; fee?: number | null } = {}) {
  const prisma = {
    serviceCategory: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.kind === undefined ? { kind: 'DIGITAL' } : options.kind === 'MISSING' ? null : { kind: options.kind },
        ),
    },
    platformSetting: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.fee === undefined ? { pricePendingAdvance: 500 } : options.fee === null ? null : { pricePendingAdvance: options.fee },
        ),
    },
  } as unknown as PrismaService;
  const placeCartOrder = jest.fn().mockResolvedValue({ order: { id: 'o-cart' } });
  const placeClientCustomOrder = jest
    .fn()
    .mockResolvedValue({ order: { id: 'o-custom' } });
  const placement = {
    quoteCart: jest.fn().mockResolvedValue({ lines: [], total: 7500 }),
    placeCartOrder,
    placeClientCustomOrder,
  } as unknown as OrderPlacementService;
  return {
    service: new DigitalCheckoutService(prisma, placement),
    placeCartOrder,
    placeClientCustomOrder,
  };
}

const cart = {
  kind: DigitalCheckoutKind.CART,
  cart: { categoryId: 'c1', items: [{ variantId: 'v1' }] },
} as never;
const custom = {
  kind: DigitalCheckoutKind.CUSTOM,
  custom: { categoryId: 'c1', description: 'a logo' },
} as never;

describe('what a digital order costs to start', () => {
  it('a package is paid in full, at the price the catalog worked out', async () => {
    const { service } = build();
    await expect(service.amountFor(cart)).resolves.toBe(7500);
  });

  it('a custom request pays the booking fee the admin set', async () => {
    const { service } = build();
    await expect(service.amountFor(custom)).resolves.toBe(500);
  });

  it('falls back to the built-in fee when no setting is saved', async () => {
    const { service } = build({ fee: null });
    await expect(service.amountFor(custom)).resolves.toBe(
      DEFAULT_DIGITAL_BOOKING_FEE,
    );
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

  it('places a custom request through the ordinary custom placement', async () => {
    const { service, placeClientCustomOrder } = build();
    await expect(service.place(custom, 'u-client')).resolves.toEqual({
      id: 'o-custom',
    });
    expect(placeClientCustomOrder).toHaveBeenCalled();
  });

  it('refuses an attempt that carries nothing to place', async () => {
    const { service } = build();
    await expect(service.place(null, 'u-client')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
