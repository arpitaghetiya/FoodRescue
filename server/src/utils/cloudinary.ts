import crypto from 'node:crypto';
import { AllowedImageMime } from './imageSanitizer.js';

export const DONATION_PHOTO_FOLDER = 'foodrescue/donations';

export class CloudinaryError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'CloudinaryError';
    this.statusCode = statusCode;
  }
}

export interface CloudinaryConfig {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
}

export function getCloudinaryConfig(): CloudinaryConfig | null {
  const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  const apiKey = (process.env.CLOUDINARY_API_KEY || '').trim();
  const apiSecret = (process.env.CLOUDINARY_API_SECRET || '').trim();

  if (!cloudName || !apiKey || !apiSecret) {
    return null;
  }
  return { cloudName, apiKey, apiSecret };
}

export function isCloudinaryConfigured(): boolean {
  return getCloudinaryConfig() !== null;
}

export function signCloudinaryParams(
  params: Record<string, string | number>,
  apiSecret: string
): string {
  const sorted = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');
  return crypto.createHash('sha1').update(`${sorted}${apiSecret}`).digest('hex');
}

const MIME_TO_EXT: Record<AllowedImageMime, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export interface UploadPhotoOptions {
  config?: CloudinaryConfig | null;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export async function uploadDonationPhoto(
  buffer: Buffer,
  mimeType: AllowedImageMime,
  options: UploadPhotoOptions = {}
): Promise<{ imageUrl: string; photoPublicId: string }> {
  const config = options.config !== undefined ? options.config : getCloudinaryConfig();
  if (!config) {
    throw new CloudinaryError(
      'Photo storage is not configured yet. Please add Cloudinary free-tier keys to enable photo uploads.',
      503
    );
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15000;
  const timestamp = Math.floor(Date.now() / 1000);
  const signParams = {
    folder: DONATION_PHOTO_FOLDER,
    timestamp,
  };
  const signature = signCloudinaryParams(signParams, config.apiSecret);

  const form = new FormData();
  const ext = MIME_TO_EXT[mimeType] || 'jpg';
  const blob = new Blob([new Uint8Array(buffer)], { type: mimeType });
  form.append('file', blob, `donation.${ext}`);
  form.append('api_key', config.apiKey);
  form.append('timestamp', String(timestamp));
  form.append('folder', DONATION_PHOTO_FOLDER);
  form.append('signature', signature);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetchImpl(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/image/upload`,
      {
        method: 'POST',
        body: form,
        signal: controller.signal,
      }
    );
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new CloudinaryError('Photo upload timed out. Please try again.', 504);
    }
    throw new CloudinaryError('Could not reach photo storage service. Please try again.', 502);
  } finally {
    clearTimeout(timer);
  }

  const data: any = await response.json().catch(() => null);
  if (!response.ok || !data?.secure_url || !data?.public_id) {
    throw new CloudinaryError('Photo upload failed. Please try a different JPG, PNG, or WebP photo.', 502);
  }

  const imageUrl = String(data.secure_url);
  const photoPublicId = String(data.public_id);

  if (!isValidCloudinaryUrl(imageUrl) || !photoPublicId.startsWith(`${DONATION_PHOTO_FOLDER}/`)) {
    throw new CloudinaryError('Photo storage returned an unexpected URL.', 502);
  }

  return { imageUrl, photoPublicId };
}

export async function deleteDonationPhoto(
  photoPublicId: string,
  options: UploadPhotoOptions = {}
): Promise<boolean> {
  const config = options.config !== undefined ? options.config : getCloudinaryConfig();
  if (!config || !photoPublicId.startsWith(`${DONATION_PHOTO_FOLDER}/`)) {
    return false;
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8000;
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signCloudinaryParams(
    { public_id: photoPublicId, timestamp },
    config.apiSecret
  );

  const form = new FormData();
  form.append('public_id', photoPublicId);
  form.append('api_key', config.apiKey);
  form.append('timestamp', String(timestamp));
  form.append('signature', signature);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/image/destroy`,
      {
        method: 'POST',
        body: form,
        signal: controller.signal,
      }
    );
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function isValidCloudinaryUrl(urlString: string): boolean {
  try {
    const parsed = new URL(urlString);
    return parsed.protocol === 'https:' && parsed.hostname === 'res.cloudinary.com';
  } catch {
    return false;
  }
}

/**
 * Returns a smaller Cloudinary derivative URL for AI vision checks to save bandwidth.
 */
export function buildCloudinaryResizedUrl(imageUrl: string): string {
  if (!isValidCloudinaryUrl(imageUrl)) {
    throw new CloudinaryError('Invalid donation photo URL.', 400);
  }
  const marker = '/image/upload/';
  const idx = imageUrl.indexOf(marker);
  if (idx === -1) return imageUrl;

  const after = imageUrl.slice(idx + marker.length);
  if (after.startsWith('c_limit,w_640,')) return imageUrl;
  return `${imageUrl.slice(0, idx + marker.length)}c_limit,w_640,q_75,f_jpg/${after}`;
}

export async function downloadCloudinaryImageForAi(
  imageUrl: string,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {}
): Promise<{ buffer: Buffer; mimeType: AllowedImageMime }> {
  const resizedUrl = buildCloudinaryResizedUrl(imageUrl);
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10000;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetchImpl(resizedUrl, { signal: controller.signal });
  } catch {
    throw new CloudinaryError('Could not load uploaded photo for AI check.', 502);
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    throw new CloudinaryError('Could not load uploaded photo for AI check.', 502);
  }

  const contentType = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
  const arrayBuf = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  if (buffer.length > 3 * 1024 * 1024) {
    throw new CloudinaryError('Photo is too large for AI check.', 413);
  }

  const mimeType: AllowedImageMime =
    contentType === 'image/png'
      ? 'image/png'
      : contentType === 'image/webp'
      ? 'image/webp'
      : 'image/jpeg';

  return { buffer, mimeType };
}
