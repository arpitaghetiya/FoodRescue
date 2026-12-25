import { Router, Request, Response } from 'express';
import prisma from '../prisma.js';

const router = Router();

router.get('/public-summary', async (req: Request, res: Response) => {
  try {
    const now = new Date();
    const [
      totalDonations,
      completedDonations,
      activeListingsCount,
      activeDonors,
      registeredNgos,
      verifiedNgos,
    ] = await Promise.all([
      prisma.donation.count(),
      prisma.donation.count({ where: { status: 'COMPLETED' } }),
      prisma.donation.count({
        where: {
          status: 'AVAILABLE',
          collectionDeadline: { gt: now },
        },
      }),
      prisma.user.count({ where: { role: 'DONOR' } }),
      prisma.user.count({ where: { role: 'NGO' } }),
      prisma.ngoProfile.count({ where: { verificationStatus: 'VERIFIED' } }),
    ]);

    res.status(200).json({
      success: true,
      stats: {
        totalDonations,
        completedDonations,
        activeListingsCount,
        activeDonors,
        registeredNgos,
        verifiedNgos,
      },
    });
  } catch (error) {
    console.error('public-summary error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch public summary.' });
  }
});

export default router;
