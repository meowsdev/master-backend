/*
 * One-off (owner, 2026-12-30): make every option follow its own package on how the price is counted and how long the
 * work takes. Until today the package editor saved these on the package only, while the card, the cart, the quantity
 * limit and the work clock all read the option, so a package switched to "fixed" could keep per-unit options.
 *
 *   node scripts/align-option-units.js          # only reports what does not match
 *   node scripts/align-option-units.js --write  # writes the package's values onto its options
 *
 * Orders already placed keep their own price-unit and duration snapshot and are not touched.
 */
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function main() {
  const write = process.argv.includes('--write');
  const services = await prisma.service.findMany({
    where: { isDeleted: false },
    select: {
      id: true,
      name: true,
      priceUnit: true,
      durationMin: true,
      variants: { where: { isDeleted: false }, select: { id: true, name: true, priceUnit: true, durationMin: true } },
    },
  });

  const mismatched = [];
  for (const service of services) {
    for (const variant of service.variants) {
      const unitDiffers = variant.priceUnit !== service.priceUnit;
      const durationDiffers = (variant.durationMin ?? null) !== (service.durationMin ?? null);
      if (unitDiffers || durationDiffers) mismatched.push({ service, variant, unitDiffers, durationDiffers });
    }
  }

  console.log(`Packages: ${services.length}, options: ${services.reduce((sum, s) => sum + s.variants.length, 0)}`);
  console.log(`Options that do not follow their package: ${mismatched.length}`);
  for (const { service, variant, unitDiffers, durationDiffers } of mismatched) {
    const parts = [];
    if (unitDiffers) parts.push(`unit ${variant.priceUnit} -> ${service.priceUnit}`);
    if (durationDiffers) parts.push(`duration ${variant.durationMin ?? 'none'} -> ${service.durationMin ?? 'none'}`);
    console.log(`  ${service.name} / ${variant.name}: ${parts.join(', ')}`);
  }

  if (!write) {
    console.log(mismatched.length ? '\nNothing written. Run again with --write to apply.' : '\nEverything already matches.');
    return;
  }
  for (const { service, variant } of mismatched) {
    await prisma.serviceVariant.update({
      where: { id: variant.id },
      data: { priceUnit: service.priceUnit, durationMin: service.durationMin },
    });
  }
  console.log(`\nUpdated ${mismatched.length} option(s).`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
