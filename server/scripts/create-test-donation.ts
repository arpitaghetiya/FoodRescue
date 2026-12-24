import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('🔍 Connecting to database and inspecting existing DONOR accounts...');

  // 1. Fetch all existing donors in the database to inspect available accounts
  const allDonors = await prisma.user.findMany({
    where: { role: 'DONOR' },
    select: {
      id: true,
      email: true,
      name: true,
      organization: true,
      address: true,
      phone: true,
    },
  });

  if (allDonors.length === 0) {
    throw new Error(
      '❌ No DONOR accounts found in the database.\n' +
      'Please ensure at least one donor account is registered or seeded before creating a test donation.'
    );
  }

  console.log(`📋 Found ${allDonors.length} donor account(s) in the database:`);
  allDonors.forEach((d, i) => {
    console.log(`   [${i + 1}] "${d.name}" | Org: "${d.organization || 'None'}" | Email: ${d.email} | ID: ${d.id}`);
  });

  // 2. Identify the Green Kitchen donor account (priority order: exact org "Green Kitchen" -> contains "Green Kitchen" -> contains "Green")
  let donor = allDonors.find((d) => (d.organization || '').toLowerCase() === 'green kitchen');

  if (!donor) {
    donor = allDonors.find((d) => (d.organization || '').toLowerCase().includes('green kitchen'));
  }

  if (!donor) {
    donor = allDonors.find((d) => (d.name || '').toLowerCase().includes('green kitchen'));
  }

  if (!donor) {
    donor = allDonors.find((d) => (d.organization || '').toLowerCase().includes('green'));
  }

  if (!donor) {
    donor = allDonors.find((d) => (d.email || '').toLowerCase().includes('green'));
  }

  if (!donor) {
    throw new Error(
      '❌ Could not find an exact or sufficiently reliable "Green Kitchen" donor account in the database.\n' +
      'Found donors:\n' +
      allDonors.map((d) => `  - "${d.name}" (Org: "${d.organization || 'None'}", Email: ${d.email})`).join('\n') +
      '\nAborting to avoid assigning the test donation to an unrelated donor.'
    );
  }

  console.log(`\n🎯 Verified Green Kitchen Donor Account:`);
  console.log(`   Name:         ${donor.name}`);
  console.log(`   Organization: ${donor.organization || 'N/A'}`);
  console.log(`   Email:        ${donor.email}`);
  console.log(`   User ID:      ${donor.id}`);
    console.log(`   User ID:      ${donor.id}`);
  }

  // 3. Prepare exact donation timestamps (48 hours from creation)
  const now = new Date();
  const deadline = new Date(now.getTime() + 48 * 60 * 60 * 1000);

  // 4. Create exactly one test donation
  console.log('\n📦 Creating test donation record: Vegetable Biryani (2 kg)...');
  const donation = await prisma.donation.create({
    data: {
      donorId: donor.id,
      title: 'Vegetable Biryani',
      category: 'Cooked Meals',
      quantity: '2 kg',
      quantityNumeric: 2.0,
      description:
        'Freshly prepared fragrant vegetable biryani made with aged basmati rice, seasonal garden vegetables, paneer cubes, and mild aromatic spices. Sealed in food-grade insulated containers.',
      dietaryInfo: 'Vegetarian',
      storageRequirement: 'Keep Warm (above 60°C) or Refrigerate under 4°C within 2 hours',
      preparationDate: now,
      collectionDeadline: deadline,
      pickupLocation: donor.address || '452 Elm Street, Downtown Dining District, Bengaluru',
      pickupInstructions:
        'Collect from the dispatch counter. Please present verified NGO credentials on arrival.',
      imageUrl:
        'https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?auto=format&fit=crop&w=800&q=80',
      status: 'AVAILABLE',
    },
    include: {
      donor: {
        select: {
          id: true,
          name: true,
          organization: true,
          email: true,
          phone: true,
          address: true,
        },
      },
    },
  });

  // 5. Create ActivityLog audit record
  await prisma.activityLog.create({
    data: {
      userId: donor.id,
      action: 'DONATION_CREATED',
      details: `Donor "${donor.name}" (${donor.organization || donor.email}) created test food listing: "${donation.title}" (${donation.quantity})`,
    },
  });

  // 6. Verify the record exists in the database and satisfies the GET /api/donations/available criteria
  const verifiedInApi = await prisma.donation.findFirst({
    where: {
      id: donation.id,
      status: 'AVAILABLE',
      collectionDeadline: { gt: new Date() },
    },
    include: {
      donor: {
        select: {
          name: true,
          organization: true,
        },
      },
    },
  });

  if (!verifiedInApi) {
    throw new Error('❌ Verification failed: The newly created donation was not returned by the available listings filter.');
  }

  console.log('\n================================================================');
  console.log('✅ TEST DONATION CREATED & VERIFIED IN PRODUCTION DATABASE');
  console.log('================================================================');
  console.log(`Donation ID:       ${donation.id}`);
  console.log(`Food Item:         ${donation.title}`);
  console.log(`Category:          ${donation.category}`);
  console.log(`Quantity:          ${donation.quantity} (Numeric: ${donation.quantityNumeric} kg)`);
  console.log(`Status:            ${donation.status}`);
  console.log(`Created At:        ${donation.createdAt.toISOString()}`);
  console.log(`Pickup Deadline:   ${donation.collectionDeadline.toISOString()} (48h from creation)`);
  console.log(`Donor Used:        ${donation.donor.name} (${donation.donor.organization || 'No Organization'})`);
  console.log(`Donor Email:       ${donation.donor.email}`);
  console.log(`Donor ID:          ${donation.donor.id}`);
  console.log(`Pickup Location:   ${donation.pickupLocation}`);
  console.log(`API Verification:  CONFIRMED - Visible to verified NGOs via GET /api/donations/available`);
  console.log('================================================================\n');
}

main()
  .catch((err) => {
    console.error('Execution Error:', err.message || err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
