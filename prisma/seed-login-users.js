/**
 * The owner's login accounts (owner request, 2026-12-05): makes sure these five numbers exist with these roles.
 *
 *   pnpm seed            (on the server, from master-backend/, after `pnpm migrate`)
 *
 * Plain JavaScript on purpose: it runs with `node` alone, so it works on a server that installed only the production
 * dependencies (no ts-node there). It reads DATABASE_URL from the environment or from master-backend/.env.
 *
 * Safe to run again and again: an existing account (whichever way its number was stored: +880..., 880..., 01...) is
 * updated, never duplicated. It sets the role, ACTIVE and verified, and adds the profile row that role needs. It never
 * deletes anything and never changes a name, orders, wallet or other data. People still sign in only with the OTP
 * sent to their phone; this script sets no password.
 */
const { PrismaClient } = require('@prisma/client');

/** Change this list to add or change a login account, then run `pnpm seed` again. */
const LOGIN_USERS = [
  { phone: '01705623328', role: 'ADMIN' },
  { phone: '01723289090', role: 'ADMIN' },
  { phone: '01793483159', role: 'PROVIDER' },
  { phone: '01844909222', role: 'TECHNICIAN' },
  { phone: '01844909228', role: 'CUSTOMER' },
];

/** "01712345678" → "+8801712345678", the form the app stores. */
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

async function upsertLoginUser(prisma, { phone, role }) {
  const stored = toStoredPhone(phone);
  const matches = await prisma.user.findMany({
    where: { mobileNumber: { in: lookupVariants(stored) } },
    select: { id: true, mobileNumber: true, role: true },
  });
  const existing = matches.find((user) => user.mobileNumber === stored) ?? matches[0];

  const user = existing
    ? await prisma.user.update({
        where: { id: existing.id },
        data: { role, status: 'ACTIVE', isVerified: true },
        select: { id: true, mobileNumber: true },
      })
    : await prisma.user.create({
        data: { mobileNumber: stored, role, status: 'ACTIVE', isVerified: true },
        select: { id: true, mobileNumber: true },
      });

  // The profile row each role's screens hang off (the same rows signing up / switching role makes).
  if (role === 'CUSTOMER') {
    await prisma.customerProfile.upsert({ where: { userId: user.id }, update: {}, create: { userId: user.id } });
  }
  if (role === 'PROVIDER') {
    await prisma.providerProfile.upsert({ where: { userId: user.id }, update: {}, create: { userId: user.id } });
  }
  if (role === 'TECHNICIAN') {
    await prisma.technicianProfile.upsert({ where: { userId: user.id }, update: {}, create: { userId: user.id } });
  }

  const change = !existing ? 'created' : existing.role === role ? 'already there, made active' : `role ${existing.role} -> ${role}`;
  console.log(`  ${user.mobileNumber}  ${role.padEnd(10)}  ${change}`);
  return user;
}

/** The seeded technician joins the seeded provider's team, but only if they are not in a team yet. */
async function joinTechnicianToProvider(prisma, providerUser, technicianUser) {
  const provider = await prisma.providerProfile.findUnique({ where: { userId: providerUser.id }, select: { id: true } });
  const joined = await prisma.technicianProfile.updateMany({
    where: { userId: technicianUser.id, providerAgencyId: null },
    data: { providerAgencyId: provider.id },
  });
  if (joined.count > 0) console.log(`  technician ${technicianUser.mobileNumber} joined provider ${providerUser.mobileNumber}'s team`);
}

async function main() {
  const prisma = new PrismaClient();
  try {
    console.log('Seeding login accounts...');
    const users = {};
    for (const entry of LOGIN_USERS) users[entry.phone] = await upsertLoginUser(prisma, entry);

    const provider = LOGIN_USERS.find((entry) => entry.role === 'PROVIDER');
    const technician = LOGIN_USERS.find((entry) => entry.role === 'TECHNICIAN');
    if (provider && technician) await joinTechnicianToProvider(prisma, users[provider.phone], users[technician.phone]);

    console.log(`Done: ${LOGIN_USERS.length} accounts ready. They sign in with the OTP sent to their phone.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error('Seeding login accounts failed:', error);
  process.exit(1);
});
