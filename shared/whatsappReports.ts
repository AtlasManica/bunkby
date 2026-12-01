/**
 * Shared WhatsApp Listing Report Submission & Schema Helper
 * Compatible with Cloudflare D1 (Workers) and Node.js SQLite (better-sqlite3).
 */

import {
  SharedDbAdapter,
  bytesToHex,
  formatUtcSqlite,
  normalizeCanonicalWhatsAppPhone,
} from "./auth";

const textEncoder = new TextEncoder();
const RATE_LIMIT_MAX_PER_15M = 5;

export async function ensureListingReportsSourceColumn(
  db: SharedDbAdapter
): Promise<void> {
  try {
    const cols = await db.all<{ name: string }>("PRAGMA table_info(listing_reports)");
    const colNames = cols.map((c) => c.name);
    if (colNames.length > 0 && !colNames.includes("source")) {
      await db.run(
        "ALTER TABLE listing_reports ADD COLUMN source TEXT NOT NULL DEFAULT 'website'"
      );
    }
    await db.run(
      "CREATE INDEX IF NOT EXISTS idx_listing_reports_source_created ON listing_reports(source, status, created_at DESC)"
    );
  } catch (_) {}
}

async function computeWaReportHash(
  secretEnv: string | undefined,
  domain: string,
  value: string
): Promise<string> {
  const secret = (secretEnv || "").trim() || "bunkby_wa_report_hash_dev_v1";
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    textEncoder.encode(`${domain}:${value}`)
  );
  return bytesToHex(new Uint8Array(sig));
}

export interface WhatsAppReportSubmissionResult {
  ok: boolean;
  reportId?: number | null;
  listingTitle?: string;
  code?:
    | "INVALID_LISTING_ID"
    | "NOT_DISPATCHED"
    | "REASON_TOO_SHORT"
    | "LISTING_UNAVAILABLE"
    | "RATE_LIMITED"
    | "DUPLICATE_REPORT"
    | "DB_ERROR";
  userMessage: string;
}

export async function submitWhatsAppListingReport(
  db: SharedDbAdapter,
  params: {
    listingId: number;
    reporterPhone: string;
    reporterName?: string | null;
    reasonText: string;
    hashSecret?: string;
    dispatchedListingIds: number[];
    nowMs?: number;
  }
): Promise<WhatsAppReportSubmissionResult> {
  const cleanListingId = Number(params.listingId);
  if (!Number.isInteger(cleanListingId) || cleanListingId <= 0) {
    return {
      ok: false,
      code: "INVALID_LISTING_ID",
      userMessage:
        "⚠️ Invalid listing ID. Please use a numeric listing ID from a property card we sent you (for example: *REPORT 42*).",
    };
  }

  if (!params.dispatchedListingIds.includes(cleanListingId)) {
    return {
      ok: false,
      code: "NOT_DISPATCHED",
      userMessage:
        `❌ Listing *#${cleanListingId}* was not recently sent to you in this WhatsApp chat.\n\n` +
        `Please search for properties first, then reply *REPORT [ID]* on a property card you received.`,
    };
  }

  const cleanDetails = String(params.reasonText || "").trim().slice(0, 1000);
  if (cleanDetails.length < 5) {
    return {
      ok: false,
      code: "REASON_TOO_SHORT",
      userMessage:
        "⚠️ Please provide a brief explanation (at least 5 characters) describing the issue with this listing, or reply *CANCEL* to go back.",
    };
  }

  try {
    await ensureListingReportsSourceColumn(db);

    const listing = await db.first<any>(
      "SELECT id, title, business_name, suburb, city, verification_status FROM listings WHERE id = ?",
      [cleanListingId]
    );

    const status = String(listing?.verification_status || "");
    if (
      !listing ||
      status === "Removed" ||
      status === "Hidden" ||
      status === "Delisted"
    ) {
      return {
        ok: false,
        code: "LISTING_UNAVAILABLE",
        userMessage:
          `❌ Listing *#${cleanListingId}* is no longer active on BunkBy.`,
      };
    }

    const canonicalPhone =
      normalizeCanonicalWhatsAppPhone(params.reporterPhone) ||
      String(params.reporterPhone || "").replace(/\D/g, "");
    const cleanName = params.reporterName
      ? String(params.reporterName).trim().slice(0, 100) || null
      : null;

    const reporterTokenHash = await computeWaReportHash(
      params.hashSecret,
      "reporter",
      `wa:${canonicalPhone}`
    );
    const rateHash = await computeWaReportHash(
      params.hashSecret,
      "ip",
      `wa:${canonicalPhone}`
    );

    const nowMs = typeof params.nowMs === "number" ? params.nowMs : Date.now();
    const rateWindowCutoff = formatUtcSqlite(nowMs - 15 * 60 * 1000);
    const ipExpiresAt = formatUtcSqlite(nowMs + 30 * 24 * 60 * 60 * 1000);
    const nowUtc = formatUtcSqlite(nowMs);

    const rateRow = await db.first<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt
       FROM listing_reports
       WHERE ip_hash = ? AND created_at > ?`,
      [rateHash, rateWindowCutoff]
    );
    if (Number(rateRow?.cnt || 0) >= RATE_LIMIT_MAX_PER_15M) {
      return {
        ok: false,
        code: "RATE_LIMITED",
        userMessage:
          "⏳ You have submitted several reports recently. Please wait a few minutes before submitting another report.",
      };
    }

    const existingOpen = await db.first<{ id: number }>(
      `SELECT id
       FROM listing_reports
       WHERE listing_id = ?
         AND reporter_token_hash = ?
         AND status IN ('pending', 'under_review')
       LIMIT 1`,
      [cleanListingId, reporterTokenHash]
    );
    if (existingOpen) {
      return {
        ok: false,
        code: "DUPLICATE_REPORT",
        userMessage:
          `ℹ️ You already have an open report for *#${cleanListingId}* under review by our moderation team.`,
      };
    }

    const insertRes = await db.run(
      `INSERT INTO listing_reports (
         listing_id, reason, details, reporter_name, reporter_phone,
         reporter_token_hash, ip_hash, ip_hash_expires_at, status, source, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'whatsapp', ?)`,
      [
        cleanListingId,
        "Reported via WhatsApp",
        cleanDetails,
        cleanName,
        canonicalPhone || null,
        reporterTokenHash,
        rateHash,
        ipExpiresAt,
        nowUtc,
      ]
    );

    try {
      await db.run(
        "UPDATE listings SET reports_count = COALESCE(reports_count, 0) + 1 WHERE id = ?",
        [cleanListingId]
      );
    } catch (_) {}

    const listingTitle = String(
      listing.business_name || listing.title || `Listing #${cleanListingId}`
    );

    const insertedId =
      insertRes && typeof insertRes === "object" && "lastRowId" in insertRes
        ? (insertRes.lastRowId ?? null)
        : null;

    return {
      ok: true,
      reportId: insertedId,
      listingTitle,
      userMessage:
        `✅ *Report Submitted (#${cleanListingId})*\n\n` +
        `Thank you for helping keep BunkBy safe. Our moderation team has received your report for *${listingTitle}* and will review it promptly.`,
    };
  } catch (err: any) {
    const msg = String(err?.message || "");
    if (msg.includes("UNIQUE constraint failed")) {
      return {
        ok: false,
        code: "DUPLICATE_REPORT",
        userMessage: `ℹ️ You already have an open report for *#${cleanListingId}* under review.`,
      };
    }
    return {
      ok: false,
      code: "DB_ERROR",
      userMessage:
        "⚠️ Unable to submit your report right now. Please try again in a moment.",
    };
  }
}
