import { PrismaClient, UserRole, PartnerLevel } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Setting up Demo Partner Account...');

  const partnerPhone = '+8801700000003';

  const partnerUser = await prisma.user.upsert({
    where: { mobileNumber: partnerPhone },
    update: {
      name: 'Master Expert Partner',
      email: 'partner@master.com',
      role: UserRole.PARTNER,
      status: 'ACTIVE',
      isVerified: true,
    },
    create: {
      mobileNumber: partnerPhone,
      name: 'Master Expert Partner',
      email: 'partner@master.com',
      role: UserRole.PARTNER,
      status: 'ACTIVE',
      isVerified: true,
    },
  });

  const partnerProfile = await prisma.partnerProfile.upsert({
    where: { userId: partnerUser.id },
    update: {
      bio: 'Certified Master HVAC, Electrical & Technical Service Partner with 5+ years experience.',
      rating: 4.9,
      totalCompletedOrders: 38,
      level: PartnerLevel.TOP_RATED,
      experienceYears: 5,
      isAvailable: true,
      walletBalance: 5000.00,
      monthlyEarnings: 45000.00,
      isBlockedForNegative: false,
    },
    create: {
      userId: partnerUser.id,
      bio: 'Certified Master HVAC, Electrical & Technical Service Partner with 5+ years experience.',
      rating: 4.9,
      totalCompletedOrders: 38,
      level: PartnerLevel.TOP_RATED,
      experienceYears: 5,
      isAvailable: true,
      walletBalance: 5000.00,
      monthlyEarnings: 45000.00,
      isBlockedForNegative: false,
    },
  });

  // Assign this partner to recent orders so they can manage them in dashboard
  const updatedOrders = await prisma.order.updateMany({
    data: {
      partnerId: partnerProfile.id,
    },
  });

  console.log(`✅ Partner Account Ready!`);
  console.log(`📱 Mobile Number: ${partnerPhone} (or 01700000003)`);
  console.log(`👤 Name: ${partnerUser.name}`);
  console.log(`💼 Role: ${partnerUser.role}`);
  console.log(`💰 Wallet Balance: ৳${partnerProfile.walletBalance}`);
  console.log(`⭐ Rating: ${partnerProfile.rating} (${partnerProfile.level})`);
  console.log(`📦 Linked to ${updatedOrders.count} orders for testing`);
}

main()
  .catch((e) => {
    console.error('❌ Error setting up partner:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
