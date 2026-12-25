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
import {
  parseImageDataUrl,
  sanitizeImageBuffer,
  ImageValidationError,
} from '../utils/imageSanitizer.js';
import {
  uploadDonationPhoto,
  deleteDonationPhoto,
  downloadCloudinaryImageForAi,
  isValidCloudinaryUrl,
  CloudinaryError,
} from '../utils/cloudinary.js';
import {
  suggestFoodFromImage,
  checkPhotoMatchesListing,
} from '../utils/photoCheck.js';
import {
  signPhotoToken,
  verifyPhotoToken,
  signPhotoCheckToken,
  verifyPhotoCheckToken,
  normalizeTitleForMatch,
} from '../utils/token.js';
import {
  scoreDonationForNgo,
  isPreferencesConfigured,
} from '../utils/ngoMatching.js';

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
  photoToken: z.string().min(10, 'A real uploaded food photo is required.'),
  photoCheckToken: z.string().min(10, 'Please run the photo check before publishing.'),
  acknowledgeMismatch: z.boolean().optional().default(false),
});

const updateDonationSchema = z.object({
  title: z.string().min(3, 'Title must be at least 3 characters').optional(),
  category: z.string().min(2, 'Category is required').optional(),
  quantity: z.string().min(1, 'Quantity is required').optional(),
  quantityNumeric: z.number().optional(),
  description: z.string().min(5, 'Description must be at least 5 characters').optional(),
  dietaryInfo: z.string().optional(),
  storageRequirement: z.string().optional(),
  preparationDate: z
    .string()
    .refine((val) => !isNaN(Date.parse(val)), { message: 'Invalid preparation date' })
    .optional(),
  collectionDeadline: z
    .string()
    .refine((val) => !isNaN(Date.parse(val)), { message: 'Invalid collection deadline' })
    .optional(),
  pickupLocation: z.string().min(3, 'Pickup location is required').optional(),
  pickupInstructions: z.string().optional(),
});

const photoCheckInputSchema = z.object({
  photoToken: z.string().min(10, 'Uploaded photo token is required.'),
  title: z.string().trim().min(3, 'Title must be at least 3 characters').max(120),
  category: z.string().trim().min(2, 'Category is required').max(60),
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

export const uploadDonationPhotoHandler = async (
  req: AuthenticatedRequest,
  res: Response
): Promise<void> => {
  try {
    if (!req.user || req.user.role !== 'DONOR') {
      res.status(403).json({ success: false, message: 'Only registered Donors can upload food photos.' });
      return;
    }

    const { buffer, mimeType } = parseImageDataUrl(req.body?.imageDataUrl);
    const sanitized = sanitizeImageBuffer(buffer, mimeType);

    const { imageUrl, photoPublicId } = await uploadDonationPhoto(sanitized, mimeType);

    // Run optional Gemini suggestion on the stripped image (zero donor PII sent)
    const aiSuggestion = await suggestFoodFromImage(sanitized, mimeType);

    const photoToken = signPhotoToken({
      donorId: req.user.id,
      imageUrl,
      photoPublicId,
      mimeType,
    });

    res.status(200).json({
      success: true,
      imageUrl,
      photoPublicId,
      photoToken,
      aiSuggestion,
    });
  } catch (error: any) {
    if (error instanceof ImageValidationError || error instanceof CloudinaryError) {
      res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
      return;
    }
    console.error('uploadDonationPhoto error:', error?.name || 'Error');
    res.status(500).json({
      success: false,
      message: 'Failed to process and upload food photo.',
    });
  }
};

export const checkDonationPhotoHandler = async (
  req: AuthenticatedRequest,
  res: Response
): Promise<void> => {
  try {
    if (!req.user || req.user.role !== 'DONOR') {
      res.status(403).json({ success: false, message: 'Only registered Donors can check donation photos.' });
      return;
    }

    const parseResult = photoCheckInputSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({
        success: false,
        message: parseResult.error.errors[0]?.message || 'Invalid photo check input.',
      });
      return;
    }

    const { photoToken, title, category } = parseResult.data;
    let photo;
    try {
      photo = verifyPhotoToken(photoToken);
    } catch {
      res.status(400).json({
        success: false,
        message: 'Uploaded photo session expired. Please upload the photo again.',
      });
      return;
    }

    if (photo.donorId !== req.user.id || !isValidCloudinaryUrl(photo.imageUrl)) {
      res.status(403).json({
        success: false,
        message: 'This uploaded photo does not belong to your account.',
      });
      return;
    }

    let result;
    try {
      const downloaded = await downloadCloudinaryImageForAi(photo.imageUrl);
      result = await checkPhotoMatchesListing(downloaded.buffer, downloaded.mimeType, {
        title,
        category,
      });
    } catch {
      result = {
        matchStatus: 'NOT_CHECKED' as const,
        isFood: null,
        suggestedTitle: null,
        suggestedCategory: null,
        confidence: null,
        reason: null,
        warning: 'Could not run AI photo check right now. You can still post as "not AI-checked".',
        checkedAt: null,
      };
    }

    const checkToken = signPhotoCheckToken({
      donorId: req.user.id,
      photoPublicId: photo.photoPublicId,
      imageUrl: photo.imageUrl,
      titleNormalized: normalizeTitleForMatch(title),
      category,
      suggestedTitle: result.suggestedTitle,
      suggestedCategory: result.suggestedCategory,
      matchStatus: result.matchStatus,
      checkedAt: result.checkedAt,
    });

    res.status(200).json({
      success: true,
      ...result,
      checkToken,
    });
  } catch (error: any) {
    console.error('checkDonationPhoto error:', error?.name || 'Error');
    res.status(500).json({
      success: false,
      message: 'Failed to check donation photo.',
    });
  }
};

export const deleteUnusedDonationPhotoHandler = async (
  req: AuthenticatedRequest,
  res: Response
): Promise<void> => {
  try {
    if (!req.user || req.user.role !== 'DONOR') {
      res.status(403).json({ success: false, message: 'Only registered Donors can remove uploaded photos.' });
      return;
    }

    const rawToken = req.body?.photoToken;
    if (typeof rawToken !== 'string' || !rawToken.trim()) {
      res.status(400).json({ success: false, message: 'Photo token is required.' });
      return;
    }

    let photo;
    try {
      photo = verifyPhotoToken(rawToken);
    } catch {
      res.status(400).json({ success: false, message: 'Invalid or expired photo token.' });
      return;
    }

    if (photo.donorId !== req.user.id) {
      res.status(403).json({ success: false, message: 'Unauthorized to remove this photo.' });
      return;
    }

    const inUse = await prisma.donation.findFirst({
      where: { photoPublicId: photo.photoPublicId },
      select: { id: true },
    });
    if (inUse) {
      res.status(409).json({
        success: false,
        message: 'This photo is already attached to a published listing.',
      });
      return;
    }

    await deleteDonationPhoto(photo.photoPublicId);
    res.status(200).json({ success: true, message: 'Uploaded photo removed.' });
  } catch (error: any) {
    console.error('deleteUnusedDonationPhoto error:', error?.name || 'Error');
    res.status(500).json({ success: false, message: 'Failed to remove uploaded photo.' });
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

    // Verify signed photo upload token (enforces real donor-uploaded photo, no stock URLs)
    let photo;
    try {
      photo = verifyPhotoToken(data.photoToken);
    } catch {
      res.status(400).json({
        success: false,
        message: 'Please upload a real photo of the food before publishing.',
      });
      return;
    }

    if (photo.donorId !== req.user.id || !isValidCloudinaryUrl(photo.imageUrl)) {
      res.status(403).json({
        success: false,
        message: 'Invalid photo upload for this account.',
      });
      return;
    }

    // Verify signed AI check token bound to exact photo, title, and category
    let check;
    try {
      check = verifyPhotoCheckToken(data.photoCheckToken);
    } catch {
      res.status(400).json({
        success: false,
        message: 'Photo check expired. Please click Publish again to re-check your photo.',
      });
      return;
    }

    if (
      check.donorId !== req.user.id ||
      check.photoPublicId !== photo.photoPublicId ||
      check.titleNormalized !== normalizeTitleForMatch(data.title) ||
      check.category !== data.category.trim()
    ) {
      res.status(409).json({
        success: false,
        code: 'PHOTO_CHECK_STALE',
        message: 'Title or category changed after the photo check. Please re-check before publishing.',
      });
      return;
    }

    if (check.matchStatus === 'MISMATCH' && !data.acknowledgeMismatch) {
      res.status(409).json({
        success: false,
        code: 'PHOTO_MISMATCH',
        message:
          'This photo may not match the food name you typed. Choose "Edit & fix" or "Post anyway (flagged for admin)".',
        aiSuggestedTitle: check.suggestedTitle,
        aiSuggestedCategory: check.suggestedCategory,
      });
      return;
    }

    const aiMismatchFlagged = check.matchStatus === 'MISMATCH' && Boolean(data.acknowledgeMismatch);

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
        imageUrl: photo.imageUrl,
        photoPublicId: photo.photoPublicId,
        aiSuggestedTitle: check.suggestedTitle,
        aiSuggestedCategory: check.suggestedCategory,
        aiMatchStatus: check.matchStatus,
        aiMismatchFlagged,
        aiCheckedAt: check.checkedAt ? new Date(check.checkedAt) : null,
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

    const flagNote = aiMismatchFlagged
      ? ' [FLAGGED: AI photo mismatch]'
      : check.matchStatus === 'NOT_CHECKED'
      ? ' [not AI-checked]'
      : '';

    await prisma.activityLog.create({
      data: {
        userId: req.user.id,
        action: aiMismatchFlagged ? 'DONATION_CREATED_FLAGGED' : 'DONATION_CREATED',
        details: `Donor "${req.user.name}" created food listing: "${donation.title}" (${donation.quantity})${flagNote}`,
      },
    });

    res.status(201).json({
      success: true,
      message: aiMismatchFlagged
        ? 'Listing published and flagged for admin review.'
        : check.matchStatus === 'NOT_CHECKED'
        ? 'Listing published (marked as not AI-checked).'
        : 'Food donation listing created successfully!',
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
        aiMatchStatus: true,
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

export const getRecommendedDonations = async (
  req: AuthenticatedRequest,
  res: Response
): Promise<void> => {
  try {
    if (!req.user || req.user.role !== 'NGO') {
      res.status(403).json({
        success: false,
        message: 'Only NGO accounts can access personalized food recommendations.',
      });
      return;
    }

    await expireOutdatedListings();

    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(20, Math.trunc(rawLimit))) : 6;
    const now = new Date();

    const [ngoUser, ngoRequests, available] = await Promise.all([
      prisma.user.findUnique({
        where: { id: req.user.id },
        select: {
          address: true,
          ngoProfile: {
            select: {
              operationalAreas: true,
              preferredCategories: true,
              typicalServingMin: true,
              typicalServingMax: true,
            },
          },
        },
      }),
      prisma.donationRequest.findMany({
        where: { ngoId: req.user.id },
        select: {
          donationId: true,
          status: true,
          donation: { select: { category: true } },
        },
      }),
      prisma.donation.findMany({
        where: {
          status: 'AVAILABLE',
          collectionDeadline: { gt: now },
        },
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
          pickupLocation: true, // Read privately for server-side area scoring ONLY; never returned
          status: true,
          imageUrl: true,
          aiMatchStatus: true,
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
      }),
    ]);

    const pendingDonationIds = new Set(
      ngoRequests
        .filter((r) => r.status === 'PENDING' || r.status === 'APPROVED' || r.status === 'PICKUP_SCHEDULED')
        .map((r) => r.donationId)
    );
    const pastRequestedCategories = Array.from(
      new Set(ngoRequests.map((r) => r.donation?.category).filter((c): c is string => Boolean(c)))
    );

    const matchProfile = {
      operationalAreas: ngoUser?.ngoProfile?.operationalAreas,
      fallbackAddress: ngoUser?.address,
      preferredCategories: ngoUser?.ngoProfile?.preferredCategories,
      typicalServingMin: ngoUser?.ngoProfile?.typicalServingMin,
      typicalServingMax: ngoUser?.ngoProfile?.typicalServingMax,
      pastRequestedCategories,
    };

    const scored = available
      .filter((d) => !pendingDonationIds.has(d.id))
      .map((d) => {
        const match = scoreDonationForNgo(d, matchProfile, now);
        // Strip pickupLocation explicitly before returning to client
        const { pickupLocation: _privateLocation, ...publicDonation } = d;
        return {
          ...publicDonation,
          matchScore: match.score,
          matchReason: match.reason,
          matchBreakdown: match.breakdown,
        };
      })
      .sort((a, b) => {
        if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
        return (
          new Date(a.collectionDeadline).getTime() - new Date(b.collectionDeadline).getTime()
        );
      })
      .slice(0, limit);

    res.status(200).json({
      success: true,
      count: scored.length,
      preferencesConfigured: isPreferencesConfigured(matchProfile),
      engine: 'deterministic-v1',
      recommendations: scored,
    });
  } catch (error) {
    console.error('getRecommendedDonations error:', error);
    res.status(500).json({ success: false, message: 'Failed to calculate recommendations.' });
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
        aiMatchStatus: true,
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

    const parseResult = updateDonationSchema.safeParse(req.body);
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

        // If a donor alters title or category after posting, mark AI match as unchecked
        // (preserving any existing aiMismatchFlagged flag so it cannot be cleared by editing)
        const titleOrCategoryChanged =
          (parsedData.title !== undefined &&
            normalizeTitleForMatch(parsedData.title) !== normalizeTitleForMatch(existing.title)) ||
          (parsedData.category !== undefined && parsedData.category !== existing.category);

        // 3. Guarded update under lock
        const donationUpdate = await tx.donation.updateMany({
          where: isAdmin ? { id } : { id, status: 'AVAILABLE' },
          data: {
            title: parsedData.title,
            category: parsedData.category,
            quantity: parsedData.quantity,
            quantityNumeric: parsedData.quantityNumeric,
            description: parsedData.description,
            dietaryInfo: parsedData.dietaryInfo,
            storageRequirement: parsedData.storageRequirement,
            pickupLocation: parsedData.pickupLocation,
            pickupInstructions: parsedData.pickupInstructions,
            preparationDate: parsedData.preparationDate ? nextPrep : undefined,
            collectionDeadline: parsedData.collectionDeadline ? nextDeadline : undefined,
            ...(titleOrCategoryChanged && !isAdmin
              ? { aiMatchStatus: 'NOT_CHECKED', aiCheckedAt: null }
              : {}),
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
