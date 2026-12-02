/**
 * BunkBy Listing Status, Field Protection & Category Normalization Helpers
 *
 * Shared across Express (SQLite) and Cloudflare Pages Functions (D1).
 * Enforces explicit status transition allowlists, moderation locks, and
 * prevents ordinary edits from modifying protected lifecycle/tier fields.
 */

import { parseCatalogUtcTimestampMs } from "./locationCatalog";
import { MarketplaceCategoryKey } from "./seoData";

export const ALLOWED_LISTING_STATUSES = [
  "Active",
  "Inactive",
  "Rented",
  "Expired",
  "Delisted",
  "Hidden",
  "Removed",
] as const;

export type CanonicalListingStatus = (typeof ALLOWED_LISTING_STATUSES)[number];

export const MODERATED_LOCKED_STATUSES = ["Hidden", "Removed"] as const;

export const ALLOWED_LANDLORD_VERIFICATION_STATUSES = [
  "verified",
  "approved",
  "unverified",
  "pending",
  "rejected",
  "suspended",
] as const;

const STATUS_CANONICAL_MAP: Record<string, CanonicalListingStatus> = {
  active: "Active",
  verified: "Active",
  inactive: "Inactive",
  paused: "Inactive",
  delisted: "Delisted",
  rented: "Rented",
  expired: "Expired",
  hidden: "Hidden",
  removed: "Removed",
};

const LANDLORD_ALLOWED_TRANSITIONS: Record<
  CanonicalListingStatus,
  readonly CanonicalListingStatus[]
> = {
  Active: ["Inactive", "Delisted", "Rented"],
  Inactive: ["Active", "Delisted", "Rented"],
  Delisted: ["Active", "Inactive", "Rented"],
  Rented: [],
  Expired: ["Rented"],
  Hidden: [],
  Removed: [],
};

const HOSPITALITY_TYPES = new Set([
  "Lodge / Guesthouse",
  "Hotel",
  "Boutique Hotel",
  "Lodge",
  "Guesthouse",
  "Guest House",
  "Bed & Breakfast",
  "Short-Stay Apartment",
]);

const COMMERCIAL_TYPES = new Set([
  "Commercial",
  "Shop",
  "Warehouse",
  "Table",
  "Office",
]);

const STUDENT_TYPES = new Set([
  "Student Hostel",
  "Boarding House",
  "Single Student Room",
  "Shared Student Room",
]);

export function canonicalizeListingStatus(
  rawStatus: unknown,
  fallback: CanonicalListingStatus | null = null
): CanonicalListingStatus | null {
  const key = String(rawStatus ?? "").trim().toLowerCase();
  if (!key) return fallback;
  return STATUS_CANONICAL_MAP[key] ?? null;
}

export function isModerationLockedStatus(rawStatus: unknown): boolean {
  const canonical = canonicalizeListingStatus(rawStatus, "Active");
  return canonical === "Hidden" || canonical === "Removed";
}

export function isListingExpiredByDate(
  expiryDate: unknown,
  nowMs: number = Date.now()
): boolean {
  if (!expiryDate) return false;
  const parsed = parseCatalogUtcTimestampMs(expiryDate);
  return !Number.isNaN(parsed) && parsed <= nowMs;
}

export function resolveListingCategory(input: {
  category?: unknown;
  propertyType?: unknown;
  tenantType?: unknown;
  existingCategory?: unknown;
}): MarketplaceCategoryKey {
  const explicitCat = String(input.category ?? "").trim().toLowerCase();
  if (
    explicitCat === "residential" ||
    explicitCat === "hospitality" ||
    explicitCat === "commercial" ||
    explicitCat === "student"
  ) {
    return explicitCat;
  }

  const propType = String(input.propertyType ?? "").trim();
  if (HOSPITALITY_TYPES.has(propType)) return "hospitality";
  if (COMMERCIAL_TYPES.has(propType)) return "commercial";
  if (STUDENT_TYPES.has(propType) || String(input.tenantType ?? "").trim() === "Student") {
    return "student";
  }

  const existingCat = String(input.existingCategory ?? "").trim().toLowerCase();
  if (
    existingCat === "residential" ||
    existingCat === "hospitality" ||
    existingCat === "commercial" ||
    existingCat === "student"
  ) {
    return existingCat;
  }

  return "residential";
}

export function validateListingStatusTransition(params: {
  currentStatus: unknown;
  nextStatus: unknown;
  expiryDate?: unknown;
  remainingActiveMs?: unknown;
  isAdmin: boolean;
  nowMs?: number;
}): {
  allowed: boolean;
  normalizedNext?: CanonicalListingStatus;
  statusCode?: number;
  error?: string;
} {
  const {
    currentStatus,
    nextStatus,
    expiryDate,
    remainingActiveMs,
    isAdmin,
    nowMs = Date.now(),
  } = params;
  const rawNext = String(nextStatus ?? "").trim();
  const rawNextLower = rawNext.toLowerCase();

  // Reject legacy alias "verified" as a requested target status; require canonical statuses
  if (!rawNext || rawNextLower === "verified") {
    return {
      allowed: false,
      statusCode: 400,
      error: `Invalid listing status. Allowed values: ${ALLOWED_LISTING_STATUSES.join(", ")}.`,
    };
  }

  const normalizedNext = canonicalizeListingStatus(rawNext, null);
  if (!normalizedNext) {
    return {
      allowed: false,
      statusCode: 400,
      error: `Invalid listing status '${rawNext}'. Allowed values: ${ALLOWED_LISTING_STATUSES.join(", ")}.`,
    };
  }

  const normalizedCurrent = canonicalizeListingStatus(currentStatus, "Active") || "Active";

  if (isAdmin) {
    return { allowed: true, normalizedNext };
  }

  if (isModerationLockedStatus(normalizedCurrent)) {
    return {
      allowed: false,
      statusCode: 403,
      error: `This listing is currently ${normalizedCurrent.toLowerCase()} by BunkBy moderation and cannot be modified without administrator review.`,
    };
  }

  if (
    normalizedNext === "Hidden" ||
    normalizedNext === "Removed" ||
    normalizedNext === "Expired"
  ) {
    return {
      allowed: false,
      statusCode: 403,
      error: `Forbidden: Landlords cannot directly set listing status to ${normalizedNext}.`,
    };
  }

  if (normalizedNext === normalizedCurrent) {
    if (normalizedCurrent === "Active" && isListingExpiredByDate(expiryDate, nowMs)) {
      return {
        allowed: false,
        statusCode: 403,
        error: "Expired listings cannot be reactivated directly.",
      };
    }
    return { allowed: true, normalizedNext };
  }

  const allowedTargets = LANDLORD_ALLOWED_TRANSITIONS[normalizedCurrent] || [];
  if (!allowedTargets.includes(normalizedNext)) {
    return {
      allowed: false,
      statusCode: 403,
      error: `Forbidden: Transition from ${normalizedCurrent} to ${normalizedNext} is not permitted.`,
    };
  }

  if (normalizedNext === "Active") {
    if (isListingExpiredByDate(expiryDate, nowMs)) {
      return {
        allowed: false,
        statusCode: 403,
        error: "Forbidden: Expired listings cannot be reactivated directly. Please renew the listing instead.",
      };
    }
    if (
      remainingActiveMs !== undefined &&
      remainingActiveMs !== null &&
      Number(remainingActiveMs) <= 0
    ) {
      return {
        allowed: false,
        statusCode: 403,
        error: "Forbidden: This listing has no remaining public listing time. Please renew it for a new 30-day period.",
      };
    }
  }

  return { allowed: true, normalizedNext };
}

export function resolveToggleStatusTarget(params: {
  currentStatus: unknown;
  expiryDate?: unknown;
  remainingActiveMs?: unknown;
  isAdmin: boolean;
  nowMs?: number;
}): {
  allowed: boolean;
  nextStatus?: CanonicalListingStatus;
  statusCode?: number;
  error?: string;
} {
  const {
    currentStatus,
    expiryDate,
    remainingActiveMs,
    isAdmin,
    nowMs = Date.now(),
  } = params;
  const normalizedCurrent = canonicalizeListingStatus(currentStatus, "Active") || "Active";

  if (!isAdmin && isModerationLockedStatus(normalizedCurrent)) {
    return {
      allowed: false,
      statusCode: 403,
      error: `This listing is currently ${normalizedCurrent.toLowerCase()} by BunkBy moderation and cannot be reactivated without administrator review.`,
    };
  }

  if (normalizedCurrent === "Active") {
    return { allowed: true, nextStatus: "Inactive" };
  }

  if (normalizedCurrent === "Inactive" || normalizedCurrent === "Delisted") {
    if (!isAdmin && isListingExpiredByDate(expiryDate, nowMs)) {
      return {
        allowed: false,
        statusCode: 403,
        error: "Forbidden: Expired listings cannot be reactivated via toggle-status. Please renew the listing instead.",
      };
    }
    if (
      !isAdmin &&
      remainingActiveMs !== undefined &&
      remainingActiveMs !== null &&
      Number(remainingActiveMs) <= 0
    ) {
      return {
        allowed: false,
        statusCode: 403,
        error: "Forbidden: No remaining active listing time left. Please renew this listing.",
      };
    }
    return { allowed: true, nextStatus: "Active" };
  }

  if (isAdmin) {
    return { allowed: true, nextStatus: "Active" };
  }

  return {
    allowed: false,
    statusCode: 403,
    error: `Forbidden: Listings with status '${normalizedCurrent}' cannot be reactivated via toggle-status.`,
  };
}
