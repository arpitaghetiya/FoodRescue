export interface CompressedPhotoResult {
  dataUrl: string;
  width: number;
  height: number;
  originalBytes: number;
  compressedBytes: number;
}

const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_RAW_BYTES = 12 * 1024 * 1024; // 12 MB pre-compression limit
const MAX_DIMENSION = 1280;
const JPEG_QUALITY = 0.8;

/**
 * Resizes and re-encodes an image via HTML <canvas> as JPEG.
 * Re-encoding through <canvas> removes EXIF, GPS location, camera model, and XMP metadata
 * before the photo ever leaves the donor's browser.
 */
export async function compressAndStripPhoto(file: File): Promise<CompressedPhotoResult> {
  if (!ALLOWED_TYPES.has(file.type)) {
    throw new Error('Please choose a JPG, PNG, or WebP photo of the food.');
  }

  if (file.size === 0) {
    throw new Error('Selected file is empty. Please pick another photo.');
  }

  if (file.size > MAX_RAW_BYTES) {
    throw new Error('Original photo is too large (max 12 MB). Please take a smaller photo.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read this image. Please try another photo.'));
      el.src = objectUrl;
    });

    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (!natW || !natH) {
      throw new Error('Invalid image dimensions.');
    }

    const scale = Math.min(1, MAX_DIMENSION / Math.max(natW, natH));
    const targetW = Math.max(1, Math.round(natW * scale));
    const targetH = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Your browser could not process this photo.');
    }

    // Fill white background so transparent PNGs become clean JPEGs
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    // Try standard quality, step down once if still large (> 2 MB data URL body)
    let dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
    if (dataUrl.length > 2.6 * 1024 * 1024) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.65);
    }

    const base64Part = dataUrl.split(',')[1] || '';
    const compressedBytes = Math.floor((base64Part.length * 3) / 4);

    if (compressedBytes < 1024) {
      throw new Error('Compressed photo is too small. Please choose a clearer food photo.');
    }

    if (compressedBytes > 3 * 1024 * 1024) {
      throw new Error('Compressed photo is still over 3 MB. Please crop or take a smaller photo.');
    }

    return {
      dataUrl,
      width: targetW,
      height: targetH,
      originalBytes: file.size,
      compressedBytes,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function formatBytesKb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
