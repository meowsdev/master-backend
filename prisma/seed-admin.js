/**
 * The owner's admin login (owner, 2026-12-19): makes sure this one number exists as an ADMIN. Nothing else.
 *
 *   pnpm seed            (on the server, from master-backend/, after `pnpm migrate`)
 *
 * Plain JavaScript on purpose: it runs with `node` alone, so it works on a server that installed only the production
 * dependencies (no ts-node there). It reads DATABASE_URL from the environment or from master-backend/.env.
 *
 * Safe to run again and again: an account already there (whichever way its number was stored: +880..., 880...,
 * 01...) is updated, never duplicated. It never deletes anything, never touches another account, and never changes
 * a name, orders or wallet. Signing in is still the OTP sent to the phone; this script sets no password.
 */
const { PrismaClient } = require('@prisma/client');

/** The admin's number. Change this one line, then run `pnpm seed` again. */
const ADMIN_PHONE = '01723289090';

/** "01712345678" -> "+8801712345678", the form the app stores. */
function toStoredPhone(phone) {
  const match = /^(?:\+?880|0)?(1[3-9]\d{8})$/.exec(phone.replace(/[\s-]/g, ''));
  if (!match) throw new Error(`Not a Bangladeshi mobile number: ${phone}`);
  return `+880${match[1]}`;
}

/** Same forms as src/common/phone.ts phoneLookupVariants: the app's own lookup. */
function lookupVariants(stored) {
  const local = stored.slice(4);
  return [stored, `880${local}`, `0${local}`];
}

async function main() {
  const prisma = new PrismaClient();
  try {
    const stored = toStoredPhone(ADMIN_PHONE);
    const matches = await prisma.user.findMany({
      where: { mobileNumber: { in: lookupVariants(stored) } },
      select: { id: true, mobileNumber: true, role: true },
    });
    const existing = matches.find((user) => user.mobileNumber === stored) ?? matches[0];

    if (existing) {
      await prisma.user.update({
        where: { id: existing.id },
        data: { role: 'ADMIN', status: 'ACTIVE', isVerified: true },
      });
      // Worth saying out loud: the account was somebody else's kind before, and its old profile row stays behind.
      const change = existing.role === 'ADMIN' ? 'already an admin, made active' : `role ${existing.role} -> ADMIN`;
      console.log(`${stored}  ${change}`);
    } else {
      await prisma.user.create({
        data: { mobileNumber: stored, role: 'ADMIN', status: 'ACTIVE', isVerified: true },
      });
      console.log(`${stored}  created as ADMIN`);
    }
    console.log('Done. Sign in with the OTP sent to that phone.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error('Seeding the admin failed:', error);
  process.exit(1);
});
