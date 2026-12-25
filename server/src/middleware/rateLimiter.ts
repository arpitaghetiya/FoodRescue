import { Request } from 'express';
import net from 'node:net';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';

// Limit configuration constants
export const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const LOGIN_MAX_ATTEMPTS = 10;

export const REGISTER_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const REGISTER_MAX_ATTEMPTS = 5;

export const AI_DRAFT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const AI_DRAFT_MAX_ATTEMPTS = 10;

export const PHOTO_UPLOAD_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const PHOTO_UPLOAD_MAX_ATTEMPTS = 15;

export const PHOTO_CHECK_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const PHOTO_CHECK_MAX_ATTEMPTS = 20;

/**
 * Custom client IP key generator:
 * 1. If process.env.VERCEL === '1': reads x-real-ip (one value, trimmed).
 *    If net.isIP says it is valid, uses it.
 * 2. Otherwise (local or any non-Vercel host): ignores all forwarding headers and uses req.socket.remoteAddress.
 * 3. If on Vercel and the header is missing or invalid: logs one warning (never logs the IP), falls back
 *    to req.socket.remoteAddress.
 *    Note: on Vercel this is a shared proxy address, so all affected users share one counter.
 * 4. Passes the final value through the library's ipKeyGenerator (IPv6-safe, default /56 subnet).
 */
export function resolveClientIpKey(req: Request): string {
  let resolvedIp: string | undefined;

  if (process.env.VERCEL === '1') {
    const rawHeader = req.headers['x-real-ip'];
    const candidate = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    const trimmed = typeof candidate === 'string' ? candidate.trim() : '';

    if (trimmed && net.isIP(trimmed)) {
      resolvedIp = trimmed;
    } else {
      console.warn('[rate-limit] Vercel environment detected but x-real-ip header is missing or invalid. Falling back to remoteAddress.');
      // on Vercel this is a shared proxy address, so all affected users share one counter.
      resolvedIp = req.socket?.remoteAddress;
    }
  } else {
    // Non-Vercel host or local development: ignore all forwarding headers
    resolvedIp = req.socket?.remoteAddress;
  }

  const finalIp = resolvedIp || '127.0.0.1';
  return ipKeyGenerator(finalIp);
}

// Disable ONLY xForwardedForHeader validation since trust proxy is intentionally
// unset and Vercel's x-real-ip is handled explicitly above. All other validations remain active.
const limiterValidation = {
  xForwardedForHeader: false,
};

export const loginLimiter = rateLimit({
  windowMs: LOGIN_WINDOW_MS,
  limit: LOGIN_MAX_ATTEMPTS,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: resolveClientIpKey,
  validate: limiterValidation,
  message: {
    success: false,
    message: 'Too many failed login attempts. Please try again in a few minutes.',
  },
});

export const registerLimiter = rateLimit({
  windowMs: REGISTER_WINDOW_MS,
  limit: REGISTER_MAX_ATTEMPTS,
  skipSuccessfulRequests: false,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: resolveClientIpKey,
  validate: limiterValidation,
  message: {
    success: false,
    message: 'Too many registration attempts. Please try again in a few minutes.',
  },
});

export const aiDraftLimiter = rateLimit({
  windowMs: AI_DRAFT_WINDOW_MS,
  limit: AI_DRAFT_MAX_ATTEMPTS,
  skipSuccessfulRequests: false,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const userId = (req as { user?: { id?: string } }).user?.id;
    if (userId) return `donor:${userId}`;
    return resolveClientIpKey(req);
  },
  validate: limiterValidation,
  message: {
    success: false,
    message: 'You have reached the AI smart listing limit (10 per 15 minutes). Please fill in the form manually.',
  },
});

export const photoUploadLimiter = rateLimit({
  windowMs: PHOTO_UPLOAD_WINDOW_MS,
  limit: PHOTO_UPLOAD_MAX_ATTEMPTS,
  skipSuccessfulRequests: false,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const userId = (req as { user?: { id?: string } }).user?.id;
    if (userId) return `donor-photo-upload:${userId}`;
    return resolveClientIpKey(req);
  },
  validate: limiterValidation,
  message: {
    success: false,
    message: 'Too many photo uploads (limit: 15 per 15 minutes). Please wait a few minutes and try again.',
  },
});

export const photoCheckLimiter = rateLimit({
  windowMs: PHOTO_CHECK_WINDOW_MS,
  limit: PHOTO_CHECK_MAX_ATTEMPTS,
  skipSuccessfulRequests: false,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const userId = (req as { user?: { id?: string } }).user?.id;
    if (userId) return `donor-photo-check:${userId}`;
    return resolveClientIpKey(req);
  },
  validate: limiterValidation,
  message: {
    success: false,
    message: 'Too many photo checks (limit: 20 per 15 minutes). Please try again in a few minutes.',
  },
});

