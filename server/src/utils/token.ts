import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

const isProduction = process.env.NODE_ENV === 'production';
const rawJwtSecret = process.env.JWT_SECRET;

if (isProduction) {
  if (!rawJwtSecret || rawJwtSecret === 'foodrescue_jwt_default_secret_dev' || rawJwtSecret.length < 32) {
    throw new Error(
      'CRITICAL SECURITY CONFIGURATION ERROR: A strong JWT_SECRET environment variable (minimum 32 characters) is required in production.'
    );
  }
}

const JWT_SECRET = rawJwtSecret || 'foodrescue_jwt_default_secret_dev';

// Domain-separated secret so photo tokens can never verify as login tokens (and vice versa)
const PHOTO_TOKEN_SECRET = crypto
  .createHash('sha256')
  .update(`${JWT_SECRET}:foodrescue-photo-v1`)
  .digest('hex');

export interface TokenPayload {
  userId: string;
  email: string;
  role: string;
}

export type PhotoMatchStatus = 'MATCH' | 'MISMATCH' | 'NOT_CHECKED';

export interface PhotoTokenPayload {
  purpose: 'donation_photo';
  donorId: string;
  imageUrl: string;
  photoPublicId: string;
  mimeType: string;
}

export interface PhotoCheckTokenPayload {
  purpose: 'photo_ai_check';
  donorId: string;
  photoPublicId: string;
  imageUrl: string;
  titleNormalized: string;
  category: string;
  suggestedTitle: string | null;
  suggestedCategory: string | null;
  matchStatus: PhotoMatchStatus;
  checkedAt: string | null;
}

export const normalizeTitleForMatch = (title: string): string =>
  title.trim().replace(/\s+/g, ' ').toLowerCase();

export const signToken = (payload: TokenPayload): string => {
  return jwt.sign(payload, JWT_SECRET, {
    expiresIn: (process.env.JWT_EXPIRES_IN || '7d') as any,
  });
};

export const verifyToken = (token: string): TokenPayload => {
  return jwt.verify(token, JWT_SECRET) as TokenPayload;
};

export const signPhotoToken = (payload: Omit<PhotoTokenPayload, 'purpose'>): string => {
  return jwt.sign({ ...payload, purpose: 'donation_photo' }, PHOTO_TOKEN_SECRET, {
    expiresIn: '2h',
  });
};

export const verifyPhotoToken = (token: string): PhotoTokenPayload => {
  const decoded = jwt.verify(token, PHOTO_TOKEN_SECRET) as Partial<PhotoTokenPayload>;
  if (
    decoded.purpose !== 'donation_photo' ||
    typeof decoded.donorId !== 'string' ||
    typeof decoded.imageUrl !== 'string' ||
    typeof decoded.photoPublicId !== 'string' ||
    typeof decoded.mimeType !== 'string'
  ) {
    throw new Error('Invalid photo upload token.');
  }
  return decoded as PhotoTokenPayload;
};

export const signPhotoCheckToken = (payload: Omit<PhotoCheckTokenPayload, 'purpose'>): string => {
  return jwt.sign({ ...payload, purpose: 'photo_ai_check' }, PHOTO_TOKEN_SECRET, {
    expiresIn: '2h',
  });
};

export const verifyPhotoCheckToken = (token: string): PhotoCheckTokenPayload => {
  const decoded = jwt.verify(token, PHOTO_TOKEN_SECRET) as Partial<PhotoCheckTokenPayload>;
  if (
    decoded.purpose !== 'photo_ai_check' ||
    typeof decoded.donorId !== 'string' ||
    typeof decoded.photoPublicId !== 'string' ||
    typeof decoded.imageUrl !== 'string' ||
    typeof decoded.titleNormalized !== 'string' ||
    typeof decoded.category !== 'string' ||
    !['MATCH', 'MISMATCH', 'NOT_CHECKED'].includes(String(decoded.matchStatus))
  ) {
    throw new Error('Invalid photo verification token.');
  }
  return decoded as PhotoCheckTokenPayload;
};
