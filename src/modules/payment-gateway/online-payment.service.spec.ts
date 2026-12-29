import { OnlinePaymentService } from './online-payment.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { SslcommerzClient } from './sslcommerz.client';
import type { OrderAdvancePaymentService } from '../order-advance-payment/order-advance-payment.service';
import type { DigitalCheckoutService } from '../digital-checkout/digital-checkout.service';
import type { OrderQuoteService } from '../order-quote/order-quote.service';

/*
 * What matters here is that money is only ever counted when the gateway's own validation says so, for the amount
 * the payment was started with, and that two answers about the same payment credit it once.
 */
function build(options: {
  row?: {
    id: string;
    status: string;
    amount: number;
    orderId: string | null;
    purpose: string;
    payerId?: string;
    payload?: unknown;
  } | null;
  validation?: {
    status: string;
    amount: number;
    currency: string;
    cardType: string | null;
  };
  claimed?: number;
}) {
  const row =
    options.row === undefined
      ? {
          id: 'g1',
          status: 'INITIATED',
          amount: 500,
          orderId: 'o1',
          purpose: 'ORDER_ADVANCE',
          payerId: 'u-client',
          payload: null,
        }
      : options.row;
  const updateMany = jest
    .fn()
    .mockResolvedValue({ count: options.claimed ?? 1 });
  const prisma = {
    gatewayPayment: {
      findUnique: jest.fn().mockResolvedValue(row),
      updateMany,
      update: jest.fn().mockResolvedValue({}),
    },
  } as unknown as PrismaService;
  const sslcommerz = {
    validate: jest.fn().mockResolvedValue({
      status: options.validation?.status ?? 'VALID',
      tranId: 'SPTEST',
      amount: options.validation?.amount ?? 500,
      currency: options.validation?.currency ?? 'BDT',
      cardType: options.validation?.cardType ?? 'BKASH-BKash',
      bankTranId: 'BANK1',
    }),
    config: jest.fn().mockReturnValue(null),
  } as unknown as SslcommerzClient;
  const confirmGatewayAdvance = jest.fn().mockResolvedValue({});
  const advance = {
    confirmGatewayAdvance,
  } as unknown as OrderAdvancePaymentService;
  // A digital order is placed only once its money is in; these tests pay for orders that already exist.
  const place = jest.fn().mockResolvedValue({ id: 'o-new' });
  const checkout = {
    place,
    amountFor: jest.fn().mockResolvedValue(500),
  } as unknown as DigitalCheckoutService;
  // "Accept & Pay": settle() accepts the price the money was for, then puts the money against the order.
  const acceptPaidQuote = jest.fn().mockResolvedValue({});
  const quotes = { acceptPaidQuote } as unknown as OrderQuoteService;
  return {
    service: new OnlinePaymentService(
      prisma,
      sslcommerz,
      advance,
      checkout,
      quotes,
    ),
    prisma,
    confirmGatewayAdvance,
    place,
    acceptPaidQuote,
    updateMany,
  };
}

describe('settling an online payment', () => {
  it('counts the money when the gateway says the payment is valid', async () => {
    const { service, confirmGatewayAdvance } = build({});
    await expect(service.settle('SPTEST', 'VAL1')).resolves.toEqual({
      status: 'PAID',
      orderId: 'o1',
    });
    expect(confirmGatewayAdvance).toHaveBeenCalledWith(
      'o1',
      500,
      'SPTEST',
      'BKASH',
    );
  });

  it('counts nothing when the gateway does not call it valid', async () => {
    const { service, confirmGatewayAdvance } = build({
      validation: {
        status: 'FAILED',
        amount: 500,
        currency: 'BDT',
        cardType: null,
      },
    });
    await expect(service.settle('SPTEST', 'VAL1')).resolves.toEqual({
      status: 'FAILED',
      orderId: 'o1',
    });
    expect(confirmGatewayAdvance).not.toHaveBeenCalled();
  });

  it('counts nothing when less was paid than the payment was started with', async () => {
    const { service, confirmGatewayAdvance } = build({
      validation: {
        status: 'VALID',
        amount: 100,
        currency: 'BDT',
        cardType: null,
      },
    });
    await expect(service.settle('SPTEST', 'VAL1')).resolves.toEqual({
      status: 'FAILED',
      orderId: 'o1',
    });
    expect(confirmGatewayAdvance).not.toHaveBeenCalled();
  });

  it('counts nothing when it was paid in another currency', async () => {
    const { service, confirmGatewayAdvance } = build({
      validation: {
        status: 'VALID',
        amount: 500,
        currency: 'USD',
        cardType: null,
      },
    });
    await expect(service.settle('SPTEST', 'VAL1')).resolves.toEqual({
      status: 'FAILED',
      orderId: 'o1',
    });
    expect(confirmGatewayAdvance).not.toHaveBeenCalled();
  });

  it('credits one payment once, however many answers arrive about it', async () => {
    const alreadyPaid = build({
      row: {
        id: 'g1',
        status: 'PAID',
        amount: 500,
        orderId: 'o1',
        purpose: 'ORDER_ADVANCE',
      },
    });
    await expect(alreadyPaid.service.settle('SPTEST', 'VAL1')).resolves.toEqual(
      { status: 'PAID', orderId: 'o1' },
    );
    expect(alreadyPaid.confirmGatewayAdvance).not.toHaveBeenCalled();

    // Two answers at the same time: the second finds nothing left to claim and credits nothing.
    const raced = build({ claimed: 0 });
    await expect(raced.service.settle('SPTEST', 'VAL1')).resolves.toEqual({
      status: 'PAID',
      orderId: 'o1',
    });
    expect(raced.confirmGatewayAdvance).not.toHaveBeenCalled();
  });

  it('refuses to settle a payment it does not know', async () => {
    const { service } = build({ row: null });
    await expect(service.settle('NOPE', 'VAL1')).rejects.toThrow(
      'Unknown payment',
    );
  });
});

/* Pay first, then the order exists (owner, 2026-12-29). */
describe('a digital order paid for before it is placed', () => {
  const checkoutRow = {
    id: 'g2',
    status: 'INITIATED',
    amount: 500,
    orderId: null,
    purpose: 'DIGITAL_CHECKOUT',
    payerId: 'u-client',
    payload: { kind: 'CART', cart: { categoryId: 'c1' } },
  };

  it('places the order once the gateway confirms, and credits the money to it', async () => {
    const { service, place, confirmGatewayAdvance, prisma } = build({
      row: checkoutRow,
    });
    await expect(service.settle('SPTEST', 'VAL1')).resolves.toEqual({
      status: 'PAID',
      orderId: 'o-new',
    });
    expect(place).toHaveBeenCalledWith(checkoutRow.payload, 'u-client');
    // The attempt is tied to the order it just made, so the client is sent back into its chat.
    expect(prisma.gatewayPayment.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { orderId: 'o-new' } }),
    );
    expect(confirmGatewayAdvance).toHaveBeenCalledWith(
      'o-new',
      500,
      'SPTEST',
      expect.any(String),
    );
  });

  it('keeps the money and places nothing when the gateway refuses the payment', async () => {
    const { service, place, confirmGatewayAdvance } = build({
      row: checkoutRow,
      validation: {
        status: 'FAILED',
        amount: 500,
        currency: 'BDT',
        cardType: null,
      },
    });
    await expect(service.settle('SPTEST', 'VAL1')).resolves.toMatchObject({
      status: 'FAILED',
    });
    expect(place).not.toHaveBeenCalled();
    expect(confirmGatewayAdvance).not.toHaveBeenCalled();
  });
});


/*
 * "Accept & Pay" (owner, 2026-12-29): the money accepts the price. The order must have its price before the
 * payment is put against it, so the quote is accepted first and the advance credited second.
 */
describe('a digital price accepted by paying it', () => {
  const quoteRow = {
    id: 'g2',
    status: 'INITIATED',
    amount: 5000,
    orderId: 'o1',
    purpose: 'QUOTE_ACCEPT',
    payerId: 'u-client',
    payload: { quoteId: 'q1' },
  };

  it('accepts the price, then puts the money against the order', async () => {
    const { service, acceptPaidQuote, confirmGatewayAdvance } = build({
      row: quoteRow,
      validation: {
        status: 'VALID',
        amount: 5000,
        currency: 'BDT',
        cardType: 'BKASH-BKash',
      },
    });
    await expect(service.settle('SPTEST', 'VAL1')).resolves.toEqual({
      status: 'PAID',
      orderId: 'o1',
    });
    expect(acceptPaidQuote).toHaveBeenCalledWith('q1', 'u-client');
    expect(confirmGatewayAdvance).toHaveBeenCalledWith(
      'o1',
      5000,
      'SPTEST',
      'BKASH',
    );
  });

  it('keeps the money and leaves the order alone when the price cannot be accepted', async () => {
    const { service, acceptPaidQuote, confirmGatewayAdvance, prisma } = build({
      row: quoteRow,
      validation: {
        status: 'VALID',
        amount: 5000,
        currency: 'BDT',
        cardType: 'BKASH-BKash',
      },
    });
    acceptPaidQuote.mockRejectedValueOnce(new Error('already answered'));
    await expect(service.settle('SPTEST', 'VAL1')).resolves.toEqual({
      status: 'PAID',
      orderId: 'o1',
    });
    expect(confirmGatewayAdvance).not.toHaveBeenCalled();
    expect(
      (prisma as unknown as { gatewayPayment: { update: jest.Mock } })
        .gatewayPayment.update,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          failReason: expect.stringContaining('could not be accepted'),
        }),
      }),
    );
  });
});
