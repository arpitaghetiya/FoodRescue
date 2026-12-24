import prisma from '../prisma.js';
import { acquireDonationLock, setLockTimeout } from './concurrencyHelper.js';

export const EXPIRED_REQUEST_REJECTION_NOTE =
  'Donation collection deadline passed before approval.';

/**
 * Inside an already-locked Donation transaction (acquireDonationLock must already be held),
 * marks an AVAILABLE or REQUESTED donation as EXPIRED if collectionDeadline <= now,
 * and marks all of its PENDING requests REJECTED (in ascending ID order) in the same tx.
 *
 * Returns true if the donation was transitioned to EXPIRED, false otherwise.
 */
export async function expireLockedDonation(
  tx: any,
  donationId: string,
  now: Date
): Promise<boolean> {
  const donationUpdate = await tx.donation.updateMany({
    where: {
      id: donationId,
      status: { in: ['AVAILABLE', 'REQUESTED'] },
      collectionDeadline: { lte: now },
    },
    data: { status: 'EXPIRED' },
  });

  if (donationUpdate.count === 0) {
    return false;
  }

  // Deterministic ascending ID order avoids deadlocks across multiple request rows
  const pendingRequests = await tx.donationRequest.findMany({
    where: {
      donationId,
      status: 'PENDING',
    },
    select: { id: true },
    orderBy: { id: 'asc' },
  });

  if (pendingRequests.length > 0) {
    const pendingIds = pendingRequests.map((r: { id: string }) => r.id);
    await tx.donationRequest.updateMany({
      where: {
        id: { in: pendingIds },
        donationId,
        status: 'PENDING',
      },
      data: {
        status: 'REJECTED',
        donorResponseNote: EXPIRED_REQUEST_REJECTION_NOTE,
      },
    });
  }

  return true;
}

/**
 * Expires all past-deadline AVAILABLE and REQUESTED donations (and rejects their
 * PENDING requests) using one locked transaction per candidate donation in ascending
 * ID order. Never touches APPROVED, PICKUP_SCHEDULED, COLLECTED, or COMPLETED donations.
 */
export async function expireOutdatedListings(): Promise<number> {
  const now = new Date();
  const candidates = await prisma.donation.findMany({
    where: {
      collectionDeadline: { lte: now },
      status: { in: ['AVAILABLE', 'REQUESTED'] },
    },
    select: { id: true },
    orderBy: { id: 'asc' },
  });

  let expiredCount = 0;

  for (const candidate of candidates) {
    try {
      const didExpire = await prisma.$transaction(
        async (tx) => {
          await setLockTimeout(tx);
          await acquireDonationLock(tx, candidate.id);
          // Re-check post-lock using a fresh clock inside the locked transaction
          return await expireLockedDonation(tx, candidate.id, new Date());
        },
        { maxWait: 5000, timeout: 10000 }
      );
      if (didExpire) {
        expiredCount += 1;
      }
    } catch (error: any) {
      // Donation deleted between candidate scan and lock acquisition — safe to skip
      if (error?.statusCode === 404) {
        continue;
      }
      throw error;
    }
  }

  return expiredCount;
}
