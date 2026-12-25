import { Router } from 'express';
import {
  register,
  login,
  getMe,
  getNgoPreferences,
  updateNgoPreferences,
} from '../controllers/authController.js';
import { authenticate, authorize } from '../middleware/auth.js';
import { loginLimiter, registerLimiter } from '../middleware/rateLimiter.js';

const router = Router();

router.post('/register', registerLimiter, register);
router.post('/login', loginLimiter, login);
router.get('/me', authenticate, getMe);
router.get('/ngo-preferences', authenticate, authorize(['NGO']), getNgoPreferences);
router.put('/ngo-preferences', authenticate, authorize(['NGO']), updateNgoPreferences);

export default router;

