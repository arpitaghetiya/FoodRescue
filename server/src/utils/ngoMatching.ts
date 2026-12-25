import { z } from 'zod';
import { DONATION_CATEGORIES } from './smartListing.js';

export const ngoPreferencesSchema = z
  .object({
    operationalAreas: z.string().trim().max(300).optional().nullable(),
    preferredCategories: z
      .array(z.enum(DONATION_CATEGORIES))
      .max(DONATION_CATEGORIES.length)
      .optional(),
    typicalServingMin: z.number().int().min(1).max(100000).optional().nullable(),
    typicalServingMax: z.number().int().min(1).max(100000).optional().nullable(),
  })
  .refine(
    (data) =>
      data.typicalServingMin == null ||
      data.typicalServingMax == null ||
      data.typicalServingMax >= data.typicalServingMin,
    { message: 'Maximum serving capacity must be at least the minimum capacity.' }
  );

export interface NgoMatchProfile {
  operationalAreas?: string | null;
  fallbackAddress?: string | null;
  preferredCategories?: string | null; // comma-separated
  typicalServingMin?: number | null;
  typicalServingMax?: number | null;
  pastRequestedCategories?: string[];
}

export interface DonationForMatching {
  id: string;
  category: string;
  quantity: string;
  quantityNumeric?: number | null;
  pickupLocation: string;
  collectionDeadline: Date | string;
}

export interface DonationMatchScore {
  score: number; // 0..100
  reason: string; // concise single-line summary
  breakdown: {
    location: number; // 0..35
    category: number; // 0..30
    quantity: number; // 0..20
    urgency: number; // 0..15
  };
}

const LOCATION_STOP_WORDS = new Set([
  'area',
  'areas',
  'block',
  'city',
  'district',
  'east',
  'floor',
  'from',
  'india',
  'lane',
  'main',
  'metro',
  'near',
  'north',
  'opposite',
  'part',
  'phase',
  'road',
  'south',
  'state',
  'street',
  'west',
  'with',
]);

export function parsePreferredCategories(raw?: string | null): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const validSet = new Set<string>(DONATION_CATEGORIES);
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((c) => c.trim())
        .filter((c) => validSet.has(c))
    )
  );
}

export function serializePreferredCategories(list?: string[] | null): string | null {
  if (!list || list.length === 0) return null;
  const validSet = new Set<string>(DONATION_CATEGORIES);
  const clean = Array.from(new Set(list.map((c) => c.trim()).filter((c) => validSet.has(c))));
  return clean.length > 0 ? clean.join(',') : null;
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractAreaPhrases(raw?: string | null): { phrases: string[]; tokens: string[] } {
  if (!raw || typeof raw !== 'string') return { phrases: [], tokens: [] };
  const phrases = raw
    .split(/[,;/|\n]+/)
    .map((part) => normalizeText(part))
    .filter((p) => p.length >= 3 && p !== 'metropolitan area');

  const tokens = Array.from(
    new Set(
      phrases
        .flatMap((p) => p.split(' '))
        .filter((t) => t.length >= 4 && !LOCATION_STOP_WORDS.has(t))
    )
  );

  return { phrases, tokens };
}

/**
 * Extracts a numeric serving/quantity estimate from text (e.g. "40 plates" -> 40, "2 dozen" -> 24).
 */
export function parseNumericQuantity(quantityText: string, fallbackNumeric?: number | null): number | null {
  if (typeof quantityText === 'string') {
    const m = /(\d+(?:\.\d+)?)\s*(dozen|plates?|meals?|boxes?|servings?|packets?|kg|liters?|litres?|l|pcs?|pieces?|bags?|loaves?|bottles?)?/i.exec(
      quantityText
    );
    if (m) {
      const value = Number(m[1]);
      if (Number.isFinite(value) && value > 0) {
        const unit = (m[2] || '').toLowerCase();
        return unit === 'dozen' ? value * 12 : value;
      }
    }
  }
  if (typeof fallbackNumeric === 'number' && Number.isFinite(fallbackNumeric) && fallbackNumeric > 0) {
    return fallbackNumeric;
  }
  return null;
}

/**
 * Deterministic NGO-to-donation recommendation scorer (0–100).
 * Runs entirely locally with zero Gemini or external API dependency.
 * Never returns donor pickupLocation or PII in the explanation.
 */
export function scoreDonationForNgo(
  donation: DonationForMatching,
  ngo: NgoMatchProfile,
  now: Date = new Date()
): DonationMatchScore {
  const highlights: Array<{ pts: number; text: string }> = [];

  // 1. Location / operational area match (0..35)
  const areaSource = ngo.operationalAreas?.trim() || ngo.fallbackAddress?.trim() || '';
  const { phrases, tokens } = extractAreaPhrases(areaSource);
  const pickupNorm = normalizeText(donation.pickupLocation || '');
  let locationPts = 10; // Neutral baseline when NGO has no area configured

  if (phrases.length > 0 && pickupNorm) {
    const phraseHit = phrases.find((p) => pickupNorm.includes(p));
    if (phraseHit) {
      locationPts = 35;
      highlights.push({ pts: 35, text: 'Matches your service area' });
    } else {
      const tokenHit = tokens.find((t) => pickupNorm.split(' ').includes(t));
      if (tokenHit) {
        locationPts = 20;
        highlights.push({ pts: 20, text: 'Near your listed area' });
      } else {
        locationPts = 0;
      }
    }
  }

  // 2. Category preference or past claim history (0..30)
  const preferredCats = parsePreferredCategories(ngo.preferredCategories);
  const historyCats = new Set(ngo.pastRequestedCategories || []);
  let categoryPts = 15; // Neutral baseline when no preference or history exists

  if (preferredCats.length > 0) {
    if (preferredCats.includes(donation.category)) {
      categoryPts = 30;
      highlights.push({ pts: 30, text: `Matches ${donation.category} preference` });
    } else {
      categoryPts = 0;
    }
  } else if (historyCats.size > 0) {
    if (historyCats.has(donation.category)) {
      categoryPts = 22;
      highlights.push({ pts: 22, text: `Similar to ${donation.category} you requested before` });
    } else {
      categoryPts = 8;
    }
  }

  // 3. Quantity fit against NGO capacity range (0..20)
  const qty = parseNumericQuantity(donation.quantity, donation.quantityNumeric);
  const hasMin = typeof ngo.typicalServingMin === 'number' && ngo.typicalServingMin > 0;
  const hasMax = typeof ngo.typicalServingMax === 'number' && ngo.typicalServingMax > 0;
  let quantityPts = 12; // Neutral baseline when no capacity configured

  if ((hasMin || hasMax) && qty !== null) {
    const min = hasMin ? ngo.typicalServingMin! : 0;
    const max = hasMax ? ngo.typicalServingMax! : Number.POSITIVE_INFINITY;
    if (qty >= min && qty <= max) {
      quantityPts = 20;
      highlights.push({ pts: 20, text: `Fits your capacity (${donation.quantity})` });
    } else if (qty >= min * 0.5 && qty <= max * 1.5) {
      quantityPts = 10;
    } else {
      quantityPts = 3;
    }
  }

  // 4. Urgency based on deadline (0..15)
  const deadlineMs = new Date(donation.collectionDeadline).getTime();
  const hoursLeft = (deadlineMs - now.getTime()) / (1000 * 60 * 60);
  let urgencyPts = 2;

  if (hoursLeft <= 3) {
    urgencyPts = 15;
    highlights.push({ pts: 15, text: 'Urgent pickup (under 3h left)' });
  } else if (hoursLeft <= 6) {
    urgencyPts = 12;
    highlights.push({ pts: 12, text: 'Pickup needed soon (under 6h left)' });
  } else if (hoursLeft <= 12) {
    urgencyPts = 8;
    highlights.push({ pts: 8, text: 'Best picked up today' });
  } else if (hoursLeft <= 24) {
    urgencyPts = 4;
  }

  const totalScore = Math.min(100, Math.max(0, locationPts + categoryPts + quantityPts + urgencyPts));

  // Build concise one-line explanation from top 2 positive factors
  highlights.sort((a, b) => b.pts - a.pts);
  const topReasons = highlights.slice(0, 2).map((h) => h.text);
  const reason = topReasons.length > 0 ? topReasons.join(' · ') : 'Available now for pickup';

  return {
    score: totalScore,
    reason,
    breakdown: {
      location: locationPts,
      category: categoryPts,
      quantity: quantityPts,
      urgency: urgencyPts,
    },
  };
}

export function isPreferencesConfigured(ngo: NgoMatchProfile): boolean {
  const hasAreas = Boolean(
    ngo.operationalAreas &&
      ngo.operationalAreas.trim() &&
      ngo.operationalAreas.trim().toLowerCase() !== 'metropolitan area'
  );
  const hasCats = parsePreferredCategories(ngo.preferredCategories).length > 0;
  const hasQty = typeof ngo.typicalServingMin === 'number' || typeof ngo.typicalServingMax === 'number';
  return hasAreas || hasCats || hasQty;
}
