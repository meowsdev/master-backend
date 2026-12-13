import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import {
  assertOnOrder,
  isOrderClient,
  isOrderParty,
  isWorkingPartner,
  mayOpenOrder,
  sideOfOrder,
} from './order-party';

const order = {
  client: { userId: 'cust' },
  partner: { userId: 'prov' },
  specialist: { userId: 'tech' },
};
const as = (id: string, role: UserRole) => ({ id, role });

describe('order-party', () => {
  describe('isWorkingPartner', () => {
    it('accepts the partner and the specialist', () => {
      expect(isWorkingPartner(order, { id: 'prov' })).toBe(true);
      expect(isWorkingPartner(order, { id: 'tech' })).toBe(true);
    });

    it('rejects the client and outsiders', () => {
      expect(isWorkingPartner(order, { id: 'cust' })).toBe(false);
      expect(isWorkingPartner(order, { id: 'nobody' })).toBe(false);
    });

    it('handles an order with no specialist yet', () => {
      expect(
        isWorkingPartner({ partner: { userId: 'prov' } }, { id: 'prov' }),
      ).toBe(true);
      expect(
        isWorkingPartner({ partner: { userId: 'prov' } }, { id: 'tech' }),
      ).toBe(false);
    });

    /* A missing party must never match a missing id. */
    it('does not match when both sides are absent', () => {
      expect(isWorkingPartner({}, { id: undefined as never })).toBe(false);
      expect(isOrderClient({ client: null }, { id: 'cust' })).toBe(false);
    });
  });

  describe('mayOpenOrder', () => {
    it('lets every party and every office role in', () => {
      expect(mayOpenOrder(order, as('cust', UserRole.CLIENT))).toBe(true);
      expect(mayOpenOrder(order, as('prov', UserRole.PARTNER))).toBe(true);
      expect(mayOpenOrder(order, as('tech', UserRole.SPECIALIST))).toBe(true);
      for (const role of [
        UserRole.ADMIN,
        UserRole.MANAGER,
        UserRole.SUPPORT,
        UserRole.HR,
        UserRole.COUNSELOR,
      ])
        expect(mayOpenOrder(order, as('staff', role))).toBe(true);
    });

    it('keeps another partner out', () => {
      expect(mayOpenOrder(order, as('other', UserRole.PARTNER))).toBe(false);
      expect(isOrderParty(order, { id: 'other' })).toBe(false);
    });
  });

  describe('assertOnOrder', () => {
    it('is silent for someone on the order', () => {
      expect(() =>
        assertOnOrder(order, as('cust', UserRole.CLIENT)),
      ).not.toThrow();
    });

    it('throws the wording the copies already used', () => {
      expect(() => assertOnOrder(order, as('x', UserRole.CLIENT))).toThrow(
        ForbiddenException,
      );
      expect(() => assertOnOrder(order, as('x', UserRole.CLIENT))).toThrow(
        'You are not part of this order',
      );
    });
  });

  describe('sideOfOrder', () => {
    it('names each side', () => {
      expect(sideOfOrder(order, as('cust', UserRole.CLIENT))).toBe(
        'CLIENT',
      );
      expect(sideOfOrder(order, as('prov', UserRole.PARTNER))).toBe(
        'PARTNER',
      );
      expect(sideOfOrder(order, as('tech', UserRole.SPECIALIST))).toBe(
        'PARTNER',
      );
      expect(sideOfOrder(order, as('x', UserRole.CLIENT))).toBeNull();
    });

    /* Staff is checked first, so an admin who is also the client acts as staff. */
    it('puts staff before the parties', () => {
      expect(sideOfOrder(order, as('cust', UserRole.ADMIN))).toBe('STAFF');
    });
  });
});
