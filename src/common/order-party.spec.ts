import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import {
  assertOnOrder,
  isOrderCustomer,
  isOrderParty,
  isWorkingPartner,
  mayOpenOrder,
  sideOfOrder,
} from './order-party';

const order = {
  customer: { userId: 'cust' },
  provider: { userId: 'prov' },
  technician: { userId: 'tech' },
};
const as = (id: string, role: UserRole) => ({ id, role });

describe('order-party', () => {
  describe('isWorkingPartner', () => {
    it('accepts the provider and the technician', () => {
      expect(isWorkingPartner(order, { id: 'prov' })).toBe(true);
      expect(isWorkingPartner(order, { id: 'tech' })).toBe(true);
    });

    it('rejects the customer and outsiders', () => {
      expect(isWorkingPartner(order, { id: 'cust' })).toBe(false);
      expect(isWorkingPartner(order, { id: 'nobody' })).toBe(false);
    });

    it('handles an order with no technician yet', () => {
      expect(
        isWorkingPartner({ provider: { userId: 'prov' } }, { id: 'prov' }),
      ).toBe(true);
      expect(
        isWorkingPartner({ provider: { userId: 'prov' } }, { id: 'tech' }),
      ).toBe(false);
    });

    /* A missing party must never match a missing id. */
    it('does not match when both sides are absent', () => {
      expect(isWorkingPartner({}, { id: undefined as never })).toBe(false);
      expect(isOrderCustomer({ customer: null }, { id: 'cust' })).toBe(false);
    });
  });

  describe('mayOpenOrder', () => {
    it('lets every party and every office role in', () => {
      expect(mayOpenOrder(order, as('cust', UserRole.CUSTOMER))).toBe(true);
      expect(mayOpenOrder(order, as('prov', UserRole.PROVIDER))).toBe(true);
      expect(mayOpenOrder(order, as('tech', UserRole.TECHNICIAN))).toBe(true);
      for (const role of [
        UserRole.ADMIN,
        UserRole.MANAGER,
        UserRole.SUPPORT,
        UserRole.HR,
        UserRole.COUNSELOR,
      ])
        expect(mayOpenOrder(order, as('staff', role))).toBe(true);
    });

    it('keeps another provider out', () => {
      expect(mayOpenOrder(order, as('other', UserRole.PROVIDER))).toBe(false);
      expect(isOrderParty(order, { id: 'other' })).toBe(false);
    });
  });

  describe('assertOnOrder', () => {
    it('is silent for someone on the order', () => {
      expect(() =>
        assertOnOrder(order, as('cust', UserRole.CUSTOMER)),
      ).not.toThrow();
    });

    it('throws the wording the copies already used', () => {
      expect(() => assertOnOrder(order, as('x', UserRole.CUSTOMER))).toThrow(
        ForbiddenException,
      );
      expect(() => assertOnOrder(order, as('x', UserRole.CUSTOMER))).toThrow(
        'You are not part of this order',
      );
    });
  });

  describe('sideOfOrder', () => {
    it('names each side', () => {
      expect(sideOfOrder(order, as('cust', UserRole.CUSTOMER))).toBe(
        'CUSTOMER',
      );
      expect(sideOfOrder(order, as('prov', UserRole.PROVIDER))).toBe(
        'PROVIDER',
      );
      expect(sideOfOrder(order, as('tech', UserRole.TECHNICIAN))).toBe(
        'PROVIDER',
      );
      expect(sideOfOrder(order, as('x', UserRole.CUSTOMER))).toBeNull();
    });

    /* Staff is checked first, so an admin who is also the customer acts as staff. */
    it('puts staff before the parties', () => {
      expect(sideOfOrder(order, as('cust', UserRole.ADMIN))).toBe('STAFF');
    });
  });
});
