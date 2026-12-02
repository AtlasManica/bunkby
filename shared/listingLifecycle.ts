/**
 * BunkBy 30-Day Listing Lifecycle, Pause/Resume Clock & Renewal Engine
 *
 * Pure TypeScript shared across Express (SQLite), Cloudflare Pages Functions (D1),
 * and scheduled Cloudflare Workers.
 *
 * All timestamps are handled strictly in UTC (`YYYY-MM-DD HH:MM:SS`) to prevent
 * local-timezone drift across servers, D1, and browsers.
 */

import {
  SharedDbAdapter,
  formatUtcSqlite,
} from "./auth";
import { parseCatalogUtcTimestampMs } from "./locationCatalog";
import {
  CanonicalListingStatus,
  canonicalizeListingStatus,
  isModerationLockedStatus,
} from "./listingStatus";

export const LISTING_PERIOD_DAYS = 30;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const LISTING_PERIOD_MS = LISTING_PERIOD_DAYS * DAY_MS;

export interface RenewalHistoryEntry {
  renewedAt: string;
  previousStatus: string;
  previousExpiryDate: string | null;
  newExpiryDate: string;
  confirmedAvailableAt: string;
}

export interface ListingLifecycleSnapshot {
  status: CanonicalListingStatus;
  publishedAt: string | null;
  expiryDate: string | null;
  pausedAt: string | null;
  lastReactivatedAt: string | null;
  lastRenewedAt: string | null;
  expiredAt: string | null;
  remainingActiveMs: number;
  daysLeft: number;
  elapsedDays: number;
  isExpired: boolean;
  isPaused: boolean;
  isExpiringSoon: boolean;
  renewalCount: number;
  renewalHistory: RenewalHistoryEntry[];
}

export function formatLifecycleUtc(ms: number): string {
  return formatUtcSqlite(ms);
}

export function parseLifecycleUtcMs(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const ms = parseCatalogUtcTimestampMs(value);
  return Number.isNaN(ms) ? null : ms;
}

export function computeInitialListingLifecycle(nowMs: number = Date.now()): {
  verificationStatus: "Active";
  publishedAt: string;
  expiryDate: string;
  remainingActiveMs: number;
} {
  return {
    verificationStatus: "Active",
    publishedAt: formatLifecycleUtc(nowMs),
    expiryDate: formatLifecycleUtc(nowMs + LISTING_PERIOD_MS),
    remainingActiveMs: LISTING_PERIOD_MS,
  };
}

export function parseRenewalHistory(raw: unknown): RenewalHistoryEntry[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Resolves the effective expiry timestamp (ms UTC) for a listing row.
 * - Uses explicit `expiry_date` / `expiryDate` if present.
 * - Falls back to `(published_at || created_at) + 30 days` for legacy rows without an explicit `expiry_date`.
 */
export function resolveEffectiveExpiryMs(listing: any): number | null {
  if (!listing) return null;
  const explicitMs = parseLifecycleUtcMs(listing.expiry_date ?? listing.expiryDate);
  if (explicitMs !== null) return explicitMs;
  const anchorMs = parseLifecycleUtcMs(
    listing.published_at ?? listing.publishedAt ?? listing.created_at ?? listing.createdAt
  );
  if (anchorMs !== null) {
    return anchorMs + LISTING_PERIOD_MS;
  }
  return null;
}

export function computeRemainingActiveMs(
  listing: any,
  nowMs: number = Date.now()
): number {
  const status =
    canonicalizeListingStatus(
      listing?.verification_status ?? listing?.status,
      "Active"
    ) || "Active";

  if (status === "Expired" || status === "Rented" || status === "Hidden" || status === "Removed") {
    return 0;
  }

  if (status === "Inactive" || status === "Delisted") {
    const stored = listing?.remaining_active_ms ?? listing?.remainingActiveMs;
    if (stored !== undefined && stored !== null && Number.isFinite(Number(stored))) {
      return Math.max(0, Math.min(LISTING_PERIOD_MS, Number(stored)));
    }
    const expMs = resolveEffectiveExpiryMs(listing);
    if (expMs !== null) {
      const pauseAnchor =
        parseLifecycleUtcMs(listing?.paused_at ?? listing?.pausedAt) ?? nowMs;
      return Math.max(0, Math.min(LISTING_PERIOD_MS, expMs - pauseAnchor));
    }
    return LISTING_PERIOD_MS;
  }

  const expMs = resolveEffectiveExpiryMs(listing);
  if (expMs === null) return LISTING_PERIOD_MS;
  return Math.max(0, expMs - nowMs);
}

export function computeListingLifecycleSnapshot(
  listing: any,
  nowMs: number = Date.now()
): ListingLifecycleSnapshot {
  const status =
    canonicalizeListingStatus(
      listing?.verification_status ?? listing?.status,
      "Active"
    ) || "Active";
  const publishedAt =
    (listing?.published_at ?? listing?.publishedAt ?? listing?.created_at ?? listing?.createdAt) ||
    null;
  const explicitExpiry = (listing?.expiry_date ?? listing?.expiryDate) || null;
  const effectiveExpMs = resolveEffectiveExpiryMs(listing);
  const remainingActiveMs = computeRemainingActiveMs(listing, nowMs);
  const daysLeft =
    remainingActiveMs > 0 ? Math.max(1, Math.ceil(remainingActiveMs / DAY_MS)) : 0;
  const elapsedDays = Math.max(
    0,
    Math.min(LISTING_PERIOD_DAYS, LISTING_PERIOD_DAYS - daysLeft)
  );
  const isPaused = status === "Inactive";
  const isExpired =
    status === "Expired" ||
    (status === "Active" && effectiveExpMs !== null && effectiveExpMs <= nowMs);
  const isExpiringSoon =
    (status === "Active" || status === "Inactive") &&
    !isExpired &&
    remainingActiveMs > 0 &&
    remainingActiveMs <= 7 * DAY_MS;

  return {
    status: isExpired && status === "Active" ? "Expired" : status,
    publishedAt: publishedAt ? String(publishedAt) : null,
    expiryDate: explicitExpiry
      ? String(explicitExpiry)
      : effectiveExpMs !== null && status === "Active"
      ? formatLifecycleUtc(effectiveExpMs)
      : null,
    pausedAt: listing?.paused_at || listing?.pausedAt || null,
    lastReactivatedAt: listing?.last_reactivated_at || listing?.lastReactivatedAt || null,
    lastRenewedAt: listing?.last_renewed_at || listing?.lastRenewedAt || null,
    expiredAt: listing?.expired_at || listing?.expiredAt || null,
    remainingActiveMs,
    daysLeft,
    elapsedDays,
    isExpired,
    isPaused,
    isExpiringSoon,
    renewalCount: Number(listing?.renewal_count ?? listing?.renewalCount ?? 0) || 0,
    renewalHistory: parseRenewalHistory(listing?.renewal_history ?? listing?.renewalHistory),
  };
}

let lifecycleSchemaChecked = false;
export async function ensureListingLifecycleColumns(
  db: SharedDbAdapter
): Promise<void> {
  if (lifecycleSchemaChecked) {
    // Still verify on new SQLite test instances if schema differs? Check cheaply every call
    // unless caller is long-lived worker; PRAGMA table_info is fast in SQLite/D1.
  }
  try {
    const cols = await db.all<{ name: string }>("PRAGMA table_info(listings)");
    const colNames = new Set(cols.map((c) => c.name));
    if (colNames.size === 0) return;

    const additions: Array<[string, string]> = [
      ["published_at", "TEXT"],
      ["remaining_active_ms", "INTEGER"],
      ["paused_at", "TEXT"],
      ["last_reactivated_at", "TEXT"],
      ["last_renewed_at", "TEXT"],
      ["renewal_count", "INTEGER DEFAULT 0"],
      ["renewal_history", "TEXT"],
      ["expired_at", "TEXT"],
    ];
    for (const [col, def] of additions) {
      if (!colNames.has(col)) {
        await db.run(`ALTER TABLE listings ADD COLUMN ${col} ${def}`);
      }
    }
    await db.run(
      "CREATE INDEX IF NOT EXISTS idx_listings_status_expiry ON listings(verification_status, expiry_date)"
    );
    lifecycleSchemaChecked = true;
  } catch (_) {}
}

export function ownsListingRecord(listing: any, requesterId: number): boolean {
  return (
    listing?.landlord_id !== null &&
    listing?.landlord_id !== undefined &&
    Number(listing.landlord_id) === Number(requesterId)
  );
}

export interface LifecycleActionResult {
  ok: boolean;
  statusCode: number;
  error?: string;
  listingId?: number;
  status?: CanonicalListingStatus;
  lifecycle?: ListingLifecycleSnapshot;
}

/**
 * Temporarily deactivates (Inactive) or marks Rented/Delisted for an owned listing,
 * pausing remaining 30-day public visibility time without consuming paused time.
 */
export async function deactivateListingLifecycle(
  db: SharedDbAdapter,
  params: {
    listingId: number | string;
    requesterId: number;
    isAdmin: boolean;
    targetStatus?: "Inactive" | "Rented" | "Delisted";
    nowMs?: number;
  }
): Promise<LifecycleActionResult> {
  const { listingId, requesterId, isAdmin, nowMs = Date.now() } = params;
  const targetStatus = params.targetStatus || "Inactive";
  await ensureListingLifecycleColumns(db);

  const listing = await db.first<any>("SELECT * FROM listings WHERE id = ?", [listingId]);
  if (!listing) {
    return { ok: false, statusCode: 404, error: "Listing not found." };
  }
  if (!ownsListingRecord(listing, requesterId) && !isAdmin) {
    return {
      ok: false,
      statusCode: 403,
      error: "Forbidden: You do not have permission to modify another landlord's listing.",
    };
  }

  const currentStatus =
    canonicalizeListingStatus(listing.verification_status, "Active") || "Active";

  if (!isAdmin && isModerationLockedStatus(currentStatus)) {
    return {
      ok: false,
      statusCode: 403,
      error: `Forbidden: This listing is currently ${currentStatus.toLowerCase()} by BunkBy moderation and cannot be modified without administrator review.`,
    };
  }

  if (currentStatus === "Expired" && targetStatus !== "Rented" && !isAdmin) {
    return {
      ok: false,
      statusCode: 403,
      error: "This listing has already been delisted after 30 days. Relist it to start a new 30-day period, or mark it as rented.",
    };
  }

  if (currentStatus === "Rented" && targetStatus === "Inactive" && !isAdmin) {
    return {
      ok: false,
      statusCode: 403,
      error: "Rented listings cannot be moved back to Inactive. Use the renewal flow if the property becomes available again.",
    };
  }

  const nowUtc = formatLifecycleUtc(nowMs);
  const publishedAt =
    listing.published_at || listing.created_at || nowUtc;

  let remainingMs = computeRemainingActiveMs(listing, nowMs);
  if (currentStatus === "Active" && remainingMs <= 0 && targetStatus === "Inactive" && !isAdmin) {
    // Clock has reached Day 30 already -> transition to Expired cleanly
    await db.run(
      `UPDATE listings
       SET verification_status = 'Expired',
           published_at = COALESCE(published_at, ?),
           remaining_active_ms = 0,
           expired_at = COALESCE(expired_at, ?)
       WHERE id = ?`,
      [publishedAt, nowUtc, listing.id]
    );
    return {
      ok: false,
      statusCode: 409,
      error: "This listing's 30-day period has just ended and it has been marked Expired. Please renew it for another 30 days.",
    };
  }

  const storedRemaining = targetStatus === "Rented" ? 0 : remainingMs;
  const pausedAt = listing.paused_at || nowUtc;

  await db.run(
    `UPDATE listings
     SET verification_status = ?,
         published_at = COALESCE(published_at, ?),
         remaining_active_ms = ?,
         paused_at = ?,
         expiry_date = NULL
     WHERE id = ?`,
    [targetStatus, publishedAt, storedRemaining, pausedAt, listing.id]
  );

  const updated = await db.first<any>("SELECT * FROM listings WHERE id = ?", [listing.id]);
  return {
    ok: true,
    statusCode: 200,
    listingId: Number(listing.id),
    status: targetStatus,
    lifecycle: computeListingLifecycleSnapshot(updated, nowMs),
  };
}

/**
 * Reactivates a temporarily deactivated (Inactive/Delisted) listing ONLY after:
 * - Ownership is verified
 * - Landlord confirms availability (`confirmAvailability === true`)
 * - Not Hidden or Removed (or Rented / Expired)
 * - Remaining active listing time > 0
 * Resumes the remaining active time cleanly.
 */
export async function reactivateListingLifecycle(
  db: SharedDbAdapter,
  params: {
    listingId: number | string;
    requesterId: number;
    isAdmin: boolean;
    confirmAvailability: boolean;
    nowMs?: number;
  }
): Promise<LifecycleActionResult> {
  const { listingId, requesterId, isAdmin, confirmAvailability, nowMs = Date.now() } = params;
  await ensureListingLifecycleColumns(db);

  const listing = await db.first<any>("SELECT * FROM listings WHERE id = ?", [listingId]);
  if (!listing) {
    return { ok: false, statusCode: 404, error: "Listing not found." };
  }
  if (!ownsListingRecord(listing, requesterId) && !isAdmin) {
    return {
      ok: false,
      statusCode: 403,
      error: "Forbidden: You do not have permission to reactivate another landlord's listing.",
    };
  }

  const currentStatus =
    canonicalizeListingStatus(listing.verification_status, "Active") || "Active";

  if (!isAdmin && isModerationLockedStatus(currentStatus)) {
    return {
      ok: false,
      statusCode: 403,
      error: `Forbidden: This listing is currently ${currentStatus.toLowerCase()} by BunkBy moderation and cannot be reactivated without administrator review.`,
    };
  }

  if (currentStatus === "Rented" || currentStatus === "Expired") {
    return {
      ok: false,
      statusCode: 403,
      error: `Forbidden: ${currentStatus} listings cannot be reactivated directly. Please use the authorised renewal workflow if the property is available again.`,
    };
  }

  if (currentStatus !== "Inactive" && currentStatus !== "Delisted" && currentStatus !== "Active") {
    return {
      ok: false,
      statusCode: 403,
      error: `Forbidden: Cannot reactivate listing from status '${currentStatus}'.`,
    };
  }

  if (!confirmAvailability) {
    return {
      ok: false,
      statusCode: 400,
      error: "Please confirm that this property is still available before reactivating it.",
    };
  }

  const remainingMs = computeRemainingActiveMs(listing, nowMs);
  if (remainingMs <= 0) {
    return {
      ok: false,
      statusCode: 403,
      error: "This listing has no remaining public listing time left. Please renew it for a fresh 30-day period.",
    };
  }

  const nowUtc = formatLifecycleUtc(nowMs);
  const resumedExpiry = formatLifecycleUtc(nowMs + remainingMs);
  const publishedAt = listing.published_at || listing.created_at || nowUtc;

  await db.run(
    `UPDATE listings
     SET verification_status = 'Active',
         published_at = COALESCE(published_at, ?),
         expiry_date = ?,
         remaining_active_ms = ?,
         paused_at = NULL,
         expired_at = NULL,
         last_reactivated_at = ?
     WHERE id = ?`,
    [publishedAt, resumedExpiry, remainingMs, nowUtc, listing.id]
  );

  const updated = await db.first<any>("SELECT * FROM listings WHERE id = ?", [listing.id]);
  return {
    ok: true,
    statusCode: 200,
    listingId: Number(listing.id),
    status: "Active",
    lifecycle: computeListingLifecycleSnapshot(updated, nowMs),
  };
}

/**
 * Authorises renewal of an expired, expiring, inactive, delisted, or vacated listing
 * for a fresh 30-day public period while preserving original publication date,
 * previous expiry dates, renewal history, and all analytics.
 */
export async function renewListingLifecycle(
  db: SharedDbAdapter,
  params: {
    listingId: number | string;
    requesterId: number;
    isAdmin: boolean;
    confirmAvailability: boolean;
    confirmDetails: boolean;
    updates?: {
      title?: string;
      suburb?: string;
      city?: string | null;
      price?: number;
      deposit?: number;
      rent_cycle?: string;
      contact_phone?: string | null;
      landmark?: string | null;
      amenities?: string | string[];
    };
    nowMs?: number;
  }
): Promise<LifecycleActionResult> {
  const {
    listingId,
    requesterId,
    isAdmin,
    confirmAvailability,
    confirmDetails,
    updates,
    nowMs = Date.now(),
  } = params;
  await ensureListingLifecycleColumns(db);

  const listing = await db.first<any>("SELECT * FROM listings WHERE id = ?", [listingId]);
  if (!listing) {
    return { ok: false, statusCode: 404, error: "Listing not found." };
  }
  if (!ownsListingRecord(listing, requesterId) && !isAdmin) {
    return {
      ok: false,
      statusCode: 403,
      error: "Forbidden: You do not have permission to renew another landlord's listing.",
    };
  }

  const currentStatus =
    canonicalizeListingStatus(listing.verification_status, "Active") || "Active";

  if (isModerationLockedStatus(currentStatus) && !isAdmin) {
    return {
      ok: false,
      statusCode: 403,
      error: `Forbidden: This listing is currently ${currentStatus.toLowerCase()} by BunkBy moderation and cannot be renewed without administrator review.`,
    };
  }

  if (!confirmAvailability) {
    return {
      ok: false,
      statusCode: 400,
      error: "Please confirm that the property is still available before renewing.",
    };
  }

  const hasDetailEdits = Boolean(
    updates &&
      (updates.title !== undefined ||
        updates.suburb !== undefined ||
        updates.price !== undefined ||
        updates.deposit !== undefined ||
        updates.rent_cycle !== undefined ||
        updates.contact_phone !== undefined ||
        updates.landmark !== undefined ||
        updates.city !== undefined ||
        updates.amenities !== undefined)
  );
  if (!confirmDetails && !hasDetailEdits) {
    return {
      ok: false,
      statusCode: 400,
      error: "Please confirm or update your property details (price, availability, contact) before renewing.",
    };
  }

  const nextTitle =
    updates?.title !== undefined
      ? String(updates.title).trim()
      : String(listing.title || "").trim();
  const nextSuburb =
    updates?.suburb !== undefined
      ? String(updates.suburb).trim()
      : String(listing.suburb || "").trim();
  const nextPrice =
    updates?.price !== undefined && updates?.price !== null
      ? Number(updates.price)
      : Number(listing.price);

  if (!nextTitle || !nextSuburb) {
    return { ok: false, statusCode: 400, error: "Property title and suburb are required." };
  }
  if (!Number.isFinite(nextPrice) || nextPrice < 0) {
    return { ok: false, statusCode: 400, error: "Please provide a valid non-negative price." };
  }

  const nextCity =
    updates?.city !== undefined ? updates.city || null : listing.city || null;
  const nextDeposit =
    updates?.deposit !== undefined
      ? Number(updates.deposit || 0)
      : Number(listing.deposit || 0);
  if (!Number.isFinite(nextDeposit) || nextDeposit < 0) {
    return { ok: false, statusCode: 400, error: "Deposit cannot be negative." };
  }
  const nextRentCycle =
    updates?.rent_cycle !== undefined
      ? String(updates.rent_cycle || "Month").trim() || "Month"
      : listing.rent_cycle || "Month";
  const nextContactPhone =
    updates?.contact_phone !== undefined
      ? updates.contact_phone || null
      : listing.contact_phone || null;
  const nextLandmark =
    updates?.landmark !== undefined
      ? updates.landmark || null
      : listing.landmark || null;
  const nextAmenities =
    updates?.amenities === undefined
      ? listing.amenities || "[]"
      : typeof updates.amenities === "string"
        ? updates.amenities
        : JSON.stringify(updates.amenities || []);

  const nowUtc = formatLifecycleUtc(nowMs);
  const newExpiryDate = formatLifecycleUtc(nowMs + LISTING_PERIOD_MS);
  const publishedAt = listing.published_at || listing.created_at || nowUtc;
  const history = parseRenewalHistory(listing.renewal_history);
  const previousExpMs = resolveEffectiveExpiryMs(listing);
  const previousExpiryDate =
    listing.expiry_date || (previousExpMs !== null ? formatLifecycleUtc(previousExpMs) : null);

  history.push({
    renewedAt: nowUtc,
    previousStatus: currentStatus,
    previousExpiryDate,
    newExpiryDate,
    confirmedAvailableAt: nowUtc,
  });

  // Cap stored JSON array sensibly while retaining recent full history
  const boundedHistory = history.slice(-50);

  await db.run(
    `UPDATE listings
     SET verification_status = 'Active',
         title = ?,
         suburb = ?,
         city = ?,
         price = ?,
         deposit = ?,
         rent_cycle = ?,
         contact_phone = ?,
         landmark = ?,
         amenities = ?,
         published_at = COALESCE(published_at, ?),
         expiry_date = ?,
         remaining_active_ms = ?,
         paused_at = NULL,
         expired_at = NULL,
         last_renewed_at = ?,
         renewal_count = COALESCE(renewal_count, 0) + 1,
         renewal_history = ?
     WHERE id = ?`,
    [
      nextTitle,
      nextSuburb,
      nextCity,
      nextPrice,
      nextDeposit,
      nextRentCycle,
      nextContactPhone,
      nextLandmark,
      nextAmenities,
      publishedAt,
      newExpiryDate,
      LISTING_PERIOD_MS,
      nowUtc,
      JSON.stringify(boundedHistory),
      listing.id,
    ]
  );

  const updated = await db.first<any>("SELECT * FROM listings WHERE id = ?", [listing.id]);
  return {
    ok: true,
    statusCode: 200,
    listingId: Number(listing.id),
    status: "Active",
    lifecycle: computeListingLifecycleSnapshot(updated, nowMs),
  };
}

export interface LifecycleSweepSummary {
  nowUtc: string;
  scannedActiveCount: number;
  expiredCount: number;
  expiredIds: number[];
}

/**
 * Automated Day 30 automatic expiry sweep.
 *
 * - Safe, idempotent, and bounded (defaults to 200 active rows per invocation).
 * - Never deletes expired listings or alters `published_at`.
 * - Paused (`Inactive`), `Rented`, `Delisted`, `Hidden`, `Removed`, and already `Expired`
 *   rows are NOT expired.
 */
export async function runListingLifecycleSweep(
  db: SharedDbAdapter,
  options?: {
    nowMs?: number;
    batchLimit?: number;
  }
): Promise<LifecycleSweepSummary> {
  const nowMs = typeof options?.nowMs === "number" ? options.nowMs : Date.now();
  const nowUtc = formatLifecycleUtc(nowMs);
  const batchLimit = Math.max(1, Math.min(500, Number(options?.batchLimit || 200)));

  await ensureListingLifecycleColumns(db);

  const summary: LifecycleSweepSummary = {
    nowUtc,
    scannedActiveCount: 0,
    expiredCount: 0,
    expiredIds: [],
  };

  // Query only Active / legacy verified rows (paused Inactive rows NEVER consume time or expire)
  const activeRows = await db.all<any>(
    `SELECT id, verification_status, created_at, published_at, expiry_date, remaining_active_ms
     FROM listings
     WHERE LOWER(COALESCE(NULLIF(TRIM(verification_status), ''), 'Active')) IN ('active', 'verified')
     ORDER BY id ASC
     LIMIT ?`,
    [batchLimit]
  );

  summary.scannedActiveCount = activeRows.length;

  for (const row of activeRows) {
    const expMs = resolveEffectiveExpiryMs(row);
    if (expMs === null) continue;

    const listingId = Number(row.id);
    const publishedAt = row.published_at || row.created_at || nowUtc;
    const expiryIso = row.expiry_date || formatLifecycleUtc(expMs);

    // Day 30 automatic expiry
    if (expMs <= nowMs) {
      const expireRes = await db.run(
        `UPDATE listings
         SET verification_status = 'Expired',
             published_at = COALESCE(published_at, ?),
             expiry_date = COALESCE(expiry_date, ?),
             remaining_active_ms = 0,
             expired_at = COALESCE(expired_at, ?)
         WHERE id = ?
           AND LOWER(COALESCE(NULLIF(TRIM(verification_status), ''), 'Active')) IN ('active', 'verified')`,
        [publishedAt, expiryIso, nowUtc, listingId]
      );
      const expireChanges =
        expireRes && typeof expireRes === "object" && "changes" in expireRes
          ? expireRes.changes
          : undefined;
      if (expireChanges === undefined || expireChanges > 0) {
        summary.expiredCount++;
        summary.expiredIds.push(listingId);
      }
    }
  }

  return summary;
}


