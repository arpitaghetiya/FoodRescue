export const ALLOWED_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type AllowedImageMime = (typeof ALLOWED_IMAGE_MIMES)[number];

export const MIN_IMAGE_BYTES = 1024; // 1 KB minimum to avoid 1x1 dummy pixels
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // 3 MB decoded (~4 MB base64, safely under Vercel 4.5 MB limit)

export class ImageValidationError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ImageValidationError';
    this.statusCode = statusCode;
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_ALLOWED_CHUNKS = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'sRGB',
  'gAMA',
  'cHRM',
]);

export function detectImageMime(buffer: Buffer): AllowedImageMime | null {
  if (buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return 'image/png';
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
}

const DATA_URL_REGEX = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/;

export function parseImageDataUrl(dataUrl: unknown): {
  buffer: Buffer;
  mimeType: AllowedImageMime;
} {
  if (typeof dataUrl !== 'string' || !dataUrl.trim()) {
    throw new ImageValidationError('Please select a real food photo (JPG, PNG, or WebP).');
  }

  const trimmed = dataUrl.trim();
  const match = DATA_URL_REGEX.exec(trimmed);
  if (!match) {
    throw new ImageValidationError(
      'Invalid image format. Only JPG, PNG, and WebP photos are allowed.'
    );
  }

  const declaredMime = match[1] as AllowedImageMime;
  const base64Body = match[2].replace(/\s+/g, '');

  // Quick length bound before decoding full Buffer
  const approxBytes = Math.floor((base64Body.length * 3) / 4);
  if (approxBytes > MAX_IMAGE_BYTES + 16) {
    throw new ImageValidationError('Photo is too large. Please keep it under 3 MB.', 413);
  }

  const buffer = Buffer.from(base64Body, 'base64');
  if (buffer.length < MIN_IMAGE_BYTES) {
    throw new ImageValidationError('Photo is too small. Please upload a clear photo of the food.');
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new ImageValidationError('Photo is too large. Please keep it under 3 MB.', 413);
  }

  const detectedMime = detectImageMime(buffer);
  if (!detectedMime || detectedMime !== declaredMime) {
    throw new ImageValidationError(
      'Image contents do not match a valid JPG, PNG, or WebP photo.'
    );
  }

  return { buffer, mimeType: detectedMime };
}

/**
 * Strips all JPEG metadata segments (APP1-APP15 incl. EXIF/GPS/XMP/IPTC/ICC and COM comments).
 * Preserves SOI, APP0 (JFIF), quantization/Huffman tables, frame headers, and entropy scan data.
 */
export function stripJpegMetadata(buffer: Buffer): Buffer {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    throw new ImageValidationError('Malformed JPEG image.');
  }

  const out: Buffer[] = [buffer.subarray(0, 2)]; // SOI
  let offset = 2;

  while (offset < buffer.length) {
    if (buffer[offset] !== 0xff) {
      throw new ImageValidationError('Malformed JPEG marker structure.');
    }

    // Skip fill bytes (0xFF)
    while (offset < buffer.length && buffer[offset] === 0xff) {
      offset++;
    }
    if (offset >= buffer.length) {
      throw new ImageValidationError('Unexpected end of JPEG image.');
    }

    const marker = buffer[offset];
    offset++;

    // EOI (0xD9)
    if (marker === 0xd9) {
      out.push(Buffer.from([0xff, 0xd9]));
      return Buffer.concat(out);
    }

    // SOS (0xDA): Start of Scan — remainder of file is entropy-coded image data
    if (marker === 0xda) {
      out.push(Buffer.from([0xff, 0xda]));
      out.push(buffer.subarray(offset));
      return Buffer.concat(out);
    }

    // Standalone markers with no payload (RST0-RST7, TEM)
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      out.push(Buffer.from([0xff, marker]));
      continue;
    }

    if (offset + 2 > buffer.length) {
      throw new ImageValidationError('Truncated JPEG segment header.');
    }

    const segmentLength = buffer.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buffer.length) {
      throw new ImageValidationError('Invalid JPEG segment length.');
    }

    // Drop APP1-APP15 (0xE1..0xEF: EXIF, GPS, XMP, IPTC, ICC) and COM (0xFE)
    const shouldDrop = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!shouldDrop) {
      out.push(Buffer.from([0xff, marker]));
      out.push(buffer.subarray(offset, offset + segmentLength));
    }

    offset += segmentLength;
  }

  return Buffer.concat(out);
}

/**
 * Strips PNG metadata chunks (eXIf, tEXt, zTXt, iTXt, tIME, pHYs, iCCP, etc.)
 * using an explicit allowlist of rendering-critical chunks.
 */
export function stripPngMetadata(buffer: Buffer): Buffer {
  if (buffer.length < 16 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new ImageValidationError('Malformed PNG image.');
  }

  const out: Buffer[] = [buffer.subarray(0, 8)];
  let offset = 8;
  let sawIend = false;

  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const chunkEnd = offset + 12 + length;

    if (chunkEnd > buffer.length) {
      throw new ImageValidationError('Truncated PNG chunk.');
    }

    if (PNG_ALLOWED_CHUNKS.has(type)) {
      out.push(buffer.subarray(offset, chunkEnd));
    }

    offset = chunkEnd;
    if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }

  if (!sawIend) {
    throw new ImageValidationError('Malformed PNG image: missing IEND chunk.');
  }

  return Buffer.concat(out);
}

/**
 * Strips WebP EXIF and XMP metadata chunks and updates the RIFF header & VP8X flags.
 */
export function stripWebpMetadata(buffer: Buffer): Buffer {
  if (
    buffer.length < 20 ||
    buffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    buffer.subarray(8, 12).toString('ascii') !== 'WEBP'
  ) {
    throw new ImageValidationError('Malformed WebP image.');
  }

  const keptChunks: Buffer[] = [];
  let offset = 12;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const paddedSize = chunkSize + (chunkSize % 2);
    const chunkEnd = offset + 8 + paddedSize;

    if (offset + 8 + chunkSize > buffer.length) {
      throw new ImageValidationError('Truncated WebP chunk.');
    }

    const effectiveEnd = Math.min(chunkEnd, buffer.length);

    if (chunkId === 'EXIF' || chunkId === 'XMP ') {
      offset = effectiveEnd;
      continue;
    }

    const chunkCopy = Buffer.from(buffer.subarray(offset, effectiveEnd));
    if (chunkId === 'VP8X' && chunkSize >= 10) {
      // Clear XMP (bit 2 = 0x04) and EXIF (bit 3 = 0x08) flags
      chunkCopy[8] = chunkCopy[8] & ~(0x04 | 0x08);
    }

    keptChunks.push(chunkCopy);
    offset = effectiveEnd;
  }

  if (keptChunks.length === 0) {
    throw new ImageValidationError('Malformed WebP image: no image chunks found.');
  }

  const body = Buffer.concat(keptChunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, body]);
}

export function sanitizeImageBuffer(buffer: Buffer, mimeType: AllowedImageMime): Buffer {
  if (mimeType === 'image/jpeg') return stripJpegMetadata(buffer);
  if (mimeType === 'image/png') return stripPngMetadata(buffer);
  if (mimeType === 'image/webp') return stripWebpMetadata(buffer);
  throw new ImageValidationError('Unsupported image type.');
}

/**
 * Helper used in verification tests to check whether metadata markers remain.
 */
export function hasMetadataMarkers(buffer: Buffer, mimeType: AllowedImageMime): boolean {
  if (mimeType === 'image/jpeg') {
    let offset = 2;
    while (offset < buffer.length) {
      if (buffer[offset] !== 0xff) break;
      while (offset < buffer.length && buffer[offset] === 0xff) offset++;
      const marker = buffer[offset++];
      if (marker === 0xda || marker === 0xd9) break;
      if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
      if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) return true;
      const len = buffer.readUInt16BE(offset);
      offset += len;
    }
    return false;
  }

  if (mimeType === 'image/png') {
    let offset = 8;
    while (offset + 12 <= buffer.length) {
      const len = buffer.readUInt32BE(offset);
      const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
      if (!PNG_ALLOWED_CHUNKS.has(type)) return true;
      offset += 12 + len;
      if (type === 'IEND') break;
    }
    return false;
  }

  if (mimeType === 'image/webp') {
    let offset = 12;
    while (offset + 8 <= buffer.length) {
      const id = buffer.subarray(offset, offset + 4).toString('ascii');
      const size = buffer.readUInt32LE(offset + 4);
      if (id === 'EXIF' || id === 'XMP ') return true;
      if (id === 'VP8X' && size >= 1 && (buffer[offset + 8] & (0x04 | 0x08)) !== 0) return true;
      offset += 8 + size + (size % 2);
    }
    return false;
  }

  return false;
}
