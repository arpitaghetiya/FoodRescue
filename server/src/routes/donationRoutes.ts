import express, { Router } from 'express';
import {
  createDonation,
  getAvailableDonations,
  getRecommendedDonations,
  getMyDonations,
  getDonationById,
  updateDonation,
  cancelDonation,
  parseSmartListing,
  uploadDonationPhotoHandler,
  checkDonationPhotoHandler,
  deleteUnusedDonationPhotoHandler,
} from '../controllers/donationController.js';
import { authenticate, authorize } from '../middleware/auth.js';
import {
  aiDraftLimiter,
  photoUploadLimiter,
  photoCheckLimiter,
} from '../middleware/rateLimiter.js';

const router = Router();
const photoUploadJsonParser = express.json({ limit: '4mb' });

// Public / NGO browsing route
router.get('/available', getAvailableDonations);

// NGO deterministic recommendations (MUST stay above /:id)
router.get('/recommended', authenticate, authorize(['NGO']), getRecommendedDonations);

// Donor-specific AI & photo routes (MUST stay above /:id)
router.post('/ai-draft', authenticate, authorize(['DONOR']), aiDraftLimiter, parseSmartListing);
router.post(
  '/photo-upload',
  authenticate,
  authorize(['DONOR']),
  photoUploadLimiter,
  photoUploadJsonParser,
  uploadDonationPhotoHandler
);
router.post(
  '/photo-check',
  authenticate,
  authorize(['DONOR']),
  photoCheckLimiter,
  checkDonationPhotoHandler
);
router.delete('/photo', authenticate, authorize(['DONOR']), deleteUnusedDonationPhotoHandler);
router.post('/', authenticate, authorize(['DONOR']), createDonation);
router.get('/my', authenticate, authorize(['DONOR']), getMyDonations);

// Detail, edit, cancel
router.get('/:id', getDonationById);
router.put('/:id', authenticate, updateDonation);
router.delete('/:id', authenticate, cancelDonation);

export default router;
