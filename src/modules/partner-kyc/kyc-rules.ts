import { KycStatus, Prisma, UserStatus } from '@prisma/client';
import { join } from 'path';

/**
 * Who may get orders: a partner whose KYC is approved, one an admin marked auto-verified (isAutoVerified, mainly
 * company employees: owner 2026-12-09), or one who was working before KYC was required and is still inside their grace
 * period (kycGraceUntil). New partners have no grace: no orders until an admin approves them. A caller that does not
 * read isAutoVerified gets the old rule. A partner side that staff blocked or banned (partnerStatus, owner
 * 2026-12-09) never may; a caller that does not read partnerStatus gets the old rule.
 */
export function kycAllowsOrders(
  partner: {
    kycGraceUntil: Date | null;
    kyc: { status: KycStatus } | null;
    isAutoVerified?: boolean;
    partnerStatus?: UserStatus;
  },
  now = new Date(),
): boolean {
  if (
    partner.partnerStatus !== undefined &&
    partner.partnerStatus !== UserStatus.ACTIVE
  )
    return false;
  if (partner.isAutoVerified === true) return true;
  if (partner.kyc?.status === KycStatus.APPROVED) return true;
  return partner.kycGraceUntil !== null && partner.kycGraceUntil > now;
}

/** The same rule as a database filter, for picking who is offered an order. */
export const kycAllowsOrdersWhere = (
  now = new Date(),
): Prisma.PartnerProfileWhereInput => ({
  partnerStatus: UserStatus.ACTIVE,
  OR: [
    { isAutoVerified: true },
    { kyc: { status: KycStatus.APPROVED } },
    { kycGraceUntil: { gt: now } },
  ],
});

/**
 * A partner account, whichever side the person is on right now: partners, plus clients who are partners too (one
 * number, both sides, switched with Switch Account) or who applied to be one (sent a KYC). A stray partner row on a
 * plain client is not one.
 */
export const partnerAccountWhere = (): Prisma.PartnerProfileWhereInput => ({
  OR: [
    { user: { role: 'PARTNER' } },
    {
      user: { role: 'CLIENT' },
      // A partner whose partner side was blocked / banned is moved to the client side, and is still one.
      OR: [
        { kyc: { isNot: null } },
        { kycGraceUntil: { not: null } },
        { isAutoVerified: true },
        { partnerStatus: { not: UserStatus.ACTIVE } },
      ],
    },
  ],
});

/**
 * NID pictures and the partner's photo live here, outside the public `uploads` folder: nothing serves this folder,
 * so a file is reachable only through GET /partner-kyc/files/:key, which checks who is asking.
 *
 * Under the tests it is a folder of its own. A test writes fixture pictures here and removes them afterwards, and
 * it must never be able to reach a real partner's NID (owner, 2026-12-19). `jest` is the only thing that sets
 * NODE_ENV to "test"; `npm start`, the build and production all use private-uploads as before.
 */
export const KYC_FILE_DIR = join(
  process.cwd(),
  process.env.NODE_ENV === 'test' ? 'private-uploads-test' : 'private-uploads',
  'kyc',
);
// .pdf is for a digital partner's CV only (docs/digital-service.md); the picture fields still ask for pictures.
export const KYC_FILE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.pdf'];

/** A file key is "<the uploader's user id>_<random>.<ext>": the owner is part of the name and cannot be forged. */
const KEY_PATTERN = /^([0-9a-f-]{36})_[0-9a-f-]{36}\.(jpg|jpeg|png|webp|pdf)$/i;

export function kycFileOwner(key: string): string | null {
  return KEY_PATTERN.exec(key)?.[1] ?? null;
}

/** Bangladeshi mobile in the form the app stores: +8801XXXXXXXXX. null when it is not one. */
export function normalizeBdMobile(phone: string): string | null {
  const match = /^(?:\+?880|0)?(1[3-9]\d{8})$/.exec(
    phone.replace(/[\s-]/g, ''),
  );
  return match ? `+880${match[1]}` : null;
}

/** A Bangladeshi NID number: 10 (smart card), 13 or 17 digits (older cards). */
export const isValidNid = (nid: string) => /^(\d{10}|\d{13}|\d{17})$/.test(nid);
