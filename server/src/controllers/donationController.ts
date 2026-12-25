import { Response } from 'express';
import { z } from 'zod';
import prisma from '../prisma.js';
import { AuthenticatedRequest } from '../middleware/auth.js';
import {
  validateDonationCancellation,
  ConflictError,
} from '../utils/stateMachine.js';
import {
  acquireDonationLock,
  setLockTimeout,
  mapConcurrencyError,
} from '../utils/concurrencyHelper.js';
import { expireOutdatedListings } from '../utils/expirationHelper.js';
import {
  extractSmartListingDraft,
  smartListingInputSchema,
  SmartListingError,
} from '../utils/smartListing.js';

const donationSchema = z.object({
  title: z.string().min(3, 'Title must be at least 3 characters'),
  category: z.string().min(2, 'Category is required'),
  quantity: z.string().min(1, 'Quantity is required'),
  quantityNumeric: z.number().optional().default(1),
  description: z.string().min(5, 'Description must be at least 5 characters'),
  dietaryInfo: z.string().optional(),
  storageRequirement: z.string().optional(),
  preparationDate: z.string().refine((val) => !isNaN(Date.parse(val)), {
    message: 'Invalid preparation date',
  }),
  collectionDeadline: z.string().refine((val) => !isNaN(Date.parse(val)), {
    message: 'Invalid collection deadline',
  }),
  pickupLocation: z.string().min(3, 'Pickup location is required'),
  pickupInstructions: z.string().optional(),
  imageUrl: z.string().optional(),
});

export const parseSmartListing = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    if (!req.user || req.user.role !== 'DONOR') {
      res.status(403).json({ success: false, message: 'Only registered Donors can use AI smart listing.' });
      return;
    }

    const parseResult = smartListingInputSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({
        success: false,
        message: parseResult.error.errors[0]?.message || 'Please enter a valid food description.',
      });
      return;
    }

    const result = await extractSmartListingDraft(parseResult.data.text);
    res.status(200).json({
      success: true,
      ...result,
    });
  } catch (error: any) {
    if (error instanceof SmartListingError) {
      res.status(error.statusCode).json({
        success: false,
        message: error.message,
        isDailyQuota: error.isDailyQuota || undefined,
      });
      return;
    }
    console.error('parseSmartListing error:', error?.name || 'Error');
    res.status(502).json({
      success: false,
      message: 'AI smart listing failed. Please fill in the form manually.',
    });
  }
};

export const createDonation = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    if (!req.user || req.user.role !== 'DONOR') {
      res.status(403).json({ success: false, message: 'Only registered Donors can create food donations.' });
      return;
    }

    const parseResult = donationSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({
        success: false,
        message: parseResult.error.errors[0]?.message || 'Validation error',
        errors: parseResult.error.errors,
      });
      return;
    }

    const data = parseResult.data;
    const prepDate = new Date(data.preparationDate);
    const deadlineDate = new Date(data.collectionDeadline);
    const now = new Date();

    if (deadlineDate <= now) {
      res.status(400).json({
        success: false,
        message: 'Collection deadline must be in the future.',
      });
      return;
    }

    if (deadlineDate <= prepDate) {
      res.status(400).json({
        success: false,
        message: 'Collection deadline must be after the preparation date.',
      });
      return;
    }

    const donation = await prisma.donation.create({
      data: {
        donorId: req.user.id,
        title: data.title,
        category: data.category,
        quantity: data.quantity,
        quantityNumeric: data.quantityNumeric || 1,
        description: data.description,
        dietaryInfo: data.dietaryInfo || 'Standard Food Safety Compliant',
        storageRequirement: data.storageRequirement || 'Ambient',
        preparationDate: prepDate,
        collectionDeadline: deadlineDate,
        pickupLocation: data.pickupLocation,
        pickupInstructions: data.pickupInstructions || null,
        imageUrl: data.imageUrl || null,
        status: 'AVAILABLE',
      },
      include: {
        donor: {
          select: {
            id: true,
            name: true,
            organization: true,
            phone: true,
            email: true,
          },
        },
      },
    });

    await prisma.activityLog.create({
      data: {
        userId: req.user.id,
        action: 'DONATION_CREATED',
        details: `Donor "${req.user.name}" created food listing: "${donation.title}" (${donation.quantity})`,
      },
    });

    res.status(201).json({
      success: true,
      message: 'Food donation listing created successfully!',
      donation,
    });
  } catch (error) {
    console.error('createDonation error:', error);
    res.status(500).json({ success: false, message: 'Failed to create food donation listing.' });
  }
};

export const getAvailableDonations = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    await expireOutdatedListings();

    const { search, category, location } = req.query;

    const whereClause: any = {
      status: 'AVAILABLE',
      collectionDeadline: { gt: new Date() },
    };

    if (category && category !== 'ALL') {
      whereClause.category = String(category);
    }

    if (search && String(search).trim() !== '') {
      const q = String(search).trim().toLowerCase();
      whereClause.OR = [
        { title: { contains: q } },
        { description: { contains: q } },
        { pickupLocation: { contains: q } },
      ];
    }

    if (location && String(location).trim() !== '') {
      whereClause.pickupLocation = { contains: String(location).trim() };
    }

    const donations = await prisma.donation.findMany({
      where: whereClause,
      select: {
        id: true,
        donorId: true,
        title: true,
        category: true,
        quantity: true,
        quantityNumeric: true,
        description: true,
        dietaryInfo: true,
        storageRequirement: true,
        preparationDate: true,
        collectionDeadline: true,
        status: true,
        imageUrl: true,
        createdAt: true,
        updatedAt: true,
        donor: {
          select: {
            id: true,
            name: true,
            organization: true,
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    res.status(200).json({
      success: true,
      count: donations.length,
      donations,
    });
  } catch (error) {
    console.error('getAvailableDonations error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve available donations.' });
  }
};

export const getMyDonations = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    if (!req.user || req.user.role !== 'DONOR') {
      res.status(403).json({ success: false, message: 'Only donors can access their listings.' });
      return;
    }

    await expireOutdatedListings();

    const donations = await prisma.donation.findMany({
      where: { donorId: req.user.id },
      include: {
        requests: {
          include: {
            ngo: {
              select: {
                id: true,
                name: true,
                organization: true,
                phone: true,
                email: true,
                ngoProfile: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.status(200).json({
      success: true,
      count: donations.length,
      donations,
    });
  } catch (error) {
    console.error('getMyDonations error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve donor listings.' });
  }
};

export const getDonationById = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    await expireOutdatedListings();

    const { id } = req.params;
    const donation = await prisma.donation.findUnique({
      where: { id },
      select: {
        id: true,
        donorId: true,
        title: true,
        category: true,
        quantity: true,
        quantityNumeric: true,
        description: true,
        dietaryInfo: true,
        storageRequirement: true,
        preparationDate: true,
        collectionDeadline: true,
        status: true,
        imageUrl: true,
        createdAt: true,
        updatedAt: true,
        donor: {
          select: {
            id: true,
            name: true,
            organization: true,
          },
        },
      },
    });

    if (!donation) {
      res.status(404).json({ success: false, message: 'Donation listing not found.' });
      return;
    }

    res.status(200).json({
      success: true,
      donation,
    });
  } catch (error) {
    console.error('getDonationById error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch donation details.' });
  }
};

export const updateDonation = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const parseResult = donationSchema.partial().safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({
        success: false,
        message: parseResult.error.errors[0]?.message || 'Validation error',
      });
      return;
    }

    const { id } = req.params;
    const isAdmin = req.user.role === 'ADMIN';
    const parsedData = parseResult.data;

    const updated = await prisma.$transaction(
      async (tx) => {
        // Set bounded lock timeout (re-throws on failure)
        await setLockTimeout(tx);

        // 1. Acquire PostgreSQL row lock on Donation FIRST (shared locking protocol)
        await acquireDonationLock(tx, id);

        // 2. Re-read Donation under lock
        const existing = await tx.donation.findUnique({ where: { id } });

        if (!existing) {
          const err = new Error('Donation not found.');
          (err as any).statusCode = 404;
          throw err;
        }

        if (existing.donorId !== req.user!.id && !isAdmin) {
          const err = new Error('Unauthorized to modify this donation.');
          (err as any).statusCode = 403;
          throw err;
        }

        if (existing.status !== 'AVAILABLE' && !isAdmin) {
          const err = new Error(
            `Cannot edit listing when status is "${existing.status}". Only AVAILABLE listings can be edited.`
          );
          (err as any).statusCode = 400;
          throw err;
        }

        const nextPrep = parsedData.preparationDate
          ? new Date(parsedData.preparationDate)
          : existing.preparationDate;
        const nextDeadline = parsedData.collectionDeadline
          ? new Date(parsedData.collectionDeadline)
          : existing.collectionDeadline;

        if (parsedData.preparationDate || parsedData.collectionDeadline) {
          if (nextDeadline <= nextPrep) {
            const err = new Error('Collection deadline must be after the preparation date.');
            (err as any).statusCode = 400;
            throw err;
          }
          if (parsedData.collectionDeadline && !isAdmin && nextDeadline <= new Date()) {
            const err = new Error('Collection deadline must be in the future.');
            (err as any).statusCode = 400;
            throw err;
          }
        }

        // 3. Guarded update under lock
        const donationUpdate = await tx.donation.updateMany({
          where: isAdmin ? { id } : { id, status: 'AVAILABLE' },
          data: {
            ...parsedData,
            preparationDate: parsedData.preparationDate ? nextPrep : undefined,
            collectionDeadline: parsedData.collectionDeadline ? nextDeadline : undefined,
          },
        });

        if (donationUpdate.count === 0) {
          throw new ConflictError('Cannot edit donation: listing status changed concurrently.');
        }

        return await tx.donation.findUnique({ where: { id } });
      },
      { maxWait: 5000, timeout: 10000 }
    );

    res.status(200).json({
      success: true,
      message: 'Donation updated successfully.',
      donation: updated,
    });
  } catch (error: any) {
    mapConcurrencyError(error, res, 'Failed to update donation.', 'UPDATE_DONATION');
  }
};

export const cancelDonation = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const { id } = req.params;

    const updatedDonation = await prisma.$transaction(
      async (tx) => {
        // Set bounded lock timeout if supported
        await setLockTimeout(tx);

        // 1. Acquire PostgreSQL row lock on Donation FIRST (shared locking protocol)
        await acquireDonationLock(tx, id);

        // 2. Re-read Donation under lock
        const donation = await tx.donation.findUnique({
          where: { id },
          include: { donor: true },
        });

        if (!donation) {
          const err = new Error('Donation listing not found.');
          (err as any).statusCode = 404;
          throw err;
        }

        const isDonor = donation.donorId === req.user!.id;
        const isAdmin = req.user!.role === 'ADMIN';

        const validation = validateDonationCancellation(donation.status, isDonor, isAdmin);
        if (!validation.allowed) {
          const err = new Error(validation.error);
          (err as any).statusCode = validation.statusCode;
          throw err;
        }

        // 3. Lock & update Donation first (guarded)
        const donationUpdate = await tx.donation.updateMany({
          where: {
            id,
            status: { in: ['AVAILABLE', 'REQUESTED', 'APPROVED', 'PICKUP_SCHEDULED'] },
          },
          data: { status: 'CANCELLED' },
        });

        if (donationUpdate.count === 0) {
          throw new ConflictError('Cannot cancel donation: listing status changed concurrently.');
        }

        // 4. Update active requests second in deterministic ascending ID order
        const activeRequests = await tx.donationRequest.findMany({
          where: {
            donationId: id,
            status: { in: ['PENDING', 'APPROVED', 'PICKUP_SCHEDULED'] },
          },
          select: { id: true },
          orderBy: { id: 'asc' },
        });

        if (activeRequests.length > 0) {
          const activeIds = activeRequests.map((r: { id: string }) => r.id);
          await tx.donationRequest.updateMany({
            where: {
              id: { in: activeIds },
            },
            data: {
              status: 'CANCELLED',
              donorResponseNote: 'Donation was cancelled by donor or administrator.',
            },
          });
        }

        // 5. Log activity inside tx
        await tx.activityLog.create({
          data: {
            userId: req.user!.id,
            action: 'DONATION_CANCELLED',
            details: `Donation "${donation.title}" was cancelled by ${req.user!.name} (${req.user!.role}).`,
          },
        });

        return await tx.donation.findUnique({
          where: { id },
        });
      },
      { maxWait: 5000, timeout: 10000 }
    );

    res.status(200).json({
      success: true,
      message: 'Donation cancelled successfully.',
      donation: updatedDonation,
    });
  } catch (error: any) {
    mapConcurrencyError(error, res, 'Failed to cancel donation.', 'CANCEL_DONATION');
  }
};

