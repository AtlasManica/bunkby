/**
 * Shared WhatsApp Contacts CRM, Confirmed Dispatch Tracking, and Log Redaction Helpers.
 * Privacy-by-design: never leaks WhatsApp contacts on public APIs and redacts PINs/OTPs/tokens/free-text from diagnostic logs.
 */

import {
  SharedDbAdapter,
  findLandlordByPhone,
  formatUtcSqlite,
  normalizeCanonicalWhatsAppPhone,
} from "./auth";

export type MarketingConsentStatus = "not_asked" | "opted_in" | "opted_out";

export async function ensureWhatsAppContactsTable(db: SharedDbAdapter): Promise<void> {
  try {
    await db.run(`
      CREATE TABLE IF NOT EXISTS whatsapp_contacts (
        phone_number TEXT PRIMARY KEY,
        profile_name TEXT,
        first_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_interaction_type TEXT,
        interaction_count INTEGER NOT NULL DEFAULT 1,
        source TEXT NOT NULL DEFAULT 'whatsapp',
        landlord_id INTEGER REFERENCES landlords(id) ON DELETE SET NULL,
        marketing_consent INTEGER NOT NULL DEFAULT 0,
        marketing_consent_status TEXT NOT NULL DEFAULT 'not_asked'
          CHECK (marketing_consent_status IN ('not_asked', 'opted_in', 'opted_out')),
        marketing_consent_updated_at DATETIME,
        marketing_consent_source TEXT,
        wa_session_cipher TEXT,
        recent_dispatched_ids TEXT,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await db.run(
      "CREATE INDEX IF NOT EXISTS idx_whatsapp_contacts_last_seen ON whatsapp_contacts(last_seen_at DESC)"
    );
    await db.run(
      "CREATE INDEX IF NOT EXISTS idx_whatsapp_contacts_landlord ON whatsapp_contacts(landlord_id)"
    );
    await db.run(
      "CREATE INDEX IF NOT EXISTS idx_whatsapp_contacts_consent ON whatsapp_contacts(marketing_consent_status)"
    );

    const cols = await db.all<{ name: string }>("PRAGMA table_info(whatsapp_contacts)");
    const colNames = cols.map((c) => c.name);
    if (colNames.length > 0) {
      if (!colNames.includes("marketing_consent_updated_at")) {
        await db.run(
          "ALTER TABLE whatsapp_contacts ADD COLUMN marketing_consent_updated_at DATETIME"
        );
      }
      if (!colNames.includes("marketing_consent_source")) {
        await db.run(
          "ALTER TABLE whatsapp_contacts ADD COLUMN marketing_consent_source TEXT"
        );
      }
      if (!colNames.includes("wa_session_cipher")) {
        await db.run("ALTER TABLE whatsapp_contacts ADD COLUMN wa_session_cipher TEXT");
      }
      if (!colNames.includes("recent_dispatched_ids")) {
        await db.run("ALTER TABLE whatsapp_contacts ADD COLUMN recent_dispatched_ids TEXT");
      }
      // Preserve existing contact data when upgrading legacy columns
      if (colNames.includes("marketing_consent_at")) {
        await db.run(
          `UPDATE whatsapp_contacts
           SET marketing_consent_updated_at = COALESCE(marketing_consent_updated_at, marketing_consent_at)
           WHERE marketing_consent_at IS NOT NULL`
        );
      }
      if (colNames.includes("last_dispatched_listings")) {
        await db.run(
          `UPDATE whatsapp_contacts
           SET recent_dispatched_ids = COALESCE(recent_dispatched_ids, last_dispatched_listings)
           WHERE last_dispatched_listings IS NOT NULL`
        );
      }
    }
  } catch (_) {}
}

export async function upsertWhatsAppContact(
  db: SharedDbAdapter,
  params: {
    rawPhone: string;
    profileName?: string | null;
    interactionType?: string | null;
    nowMs?: number;
  }
): Promise<string> {
  const canonicalPhone = normalizeCanonicalWhatsAppPhone(params.rawPhone);
  if (!canonicalPhone) return "";

  await ensureWhatsAppContactsTable(db);
  const nowUtc = formatUtcSqlite(
    typeof params.nowMs === "number" ? params.nowMs : Date.now()
  );
  const cleanName = params.profileName
    ? String(params.profileName).trim().slice(0, 120) || null
    : null;
  const cleanInteraction = params.interactionType
    ? String(params.interactionType).trim().slice(0, 80)
    : "message";

  let existingLandlordId: number | null = null;
  try {
    const landlord = await findLandlordByPhone(db, canonicalPhone);
    if (landlord?.id) {
      existingLandlordId = Number(landlord.id);
    }
  } catch (_) {}

  await db.run(
    `INSERT INTO whatsapp_contacts (
       phone_number, profile_name, first_seen_at, last_seen_at,
       last_interaction_type, interaction_count, source, landlord_id,
       marketing_consent, marketing_consent_status, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 1, 'whatsapp', ?, 0, 'not_asked', ?, ?)
     ON CONFLICT(phone_number) DO UPDATE SET
       profile_name = COALESCE(NULLIF(excluded.profile_name, ''), whatsapp_contacts.profile_name),
       last_seen_at = excluded.last_seen_at,
       last_interaction_type = excluded.last_interaction_type,
       interaction_count = whatsapp_contacts.interaction_count + 1,
       landlord_id = COALESCE(whatsapp_contacts.landlord_id, excluded.landlord_id),
       updated_at = excluded.updated_at`,
    [
      canonicalPhone,
      cleanName,
      nowUtc,
      nowUtc,
      cleanInteraction,
      existingLandlordId,
      nowUtc,
      nowUtc,
    ]
  );

  return canonicalPhone;
}

export async function linkWhatsAppContactToLandlord(
  db: SharedDbAdapter,
  rawPhone: string,
  landlordId: number,
  nowMs = Date.now()
): Promise<void> {
  const canonicalPhone = normalizeCanonicalWhatsAppPhone(rawPhone);
  if (!canonicalPhone || !landlordId) return;
  await ensureWhatsAppContactsTable(db);
  const nowUtc = formatUtcSqlite(nowMs);
  await db.run(
    `INSERT INTO whatsapp_contacts (
       phone_number, first_seen_at, last_seen_at, last_interaction_type,
       interaction_count, source, landlord_id, created_at, updated_at
     ) VALUES (?, ?, ?, 'landlord_link', 1, 'whatsapp', ?, ?, ?)
     ON CONFLICT(phone_number) DO UPDATE SET
       landlord_id = excluded.landlord_id,
       updated_at = excluded.updated_at`,
    [canonicalPhone, nowUtc, nowUtc, landlordId, nowUtc, nowUtc]
  );
}

export async function updateWhatsAppMarketingConsent(
  db: SharedDbAdapter,
  rawPhone: string,
  status: "opted_in" | "opted_out",
  source = "whatsapp",
  nowMs = Date.now()
): Promise<void> {
  const canonicalPhone = normalizeCanonicalWhatsAppPhone(rawPhone);
  if (!canonicalPhone) return;
  await ensureWhatsAppContactsTable(db);
  const nowUtc = formatUtcSqlite(nowMs);
  const consentFlag = status === "opted_in" ? 1 : 0;
  await db.run(
    `UPDATE whatsapp_contacts
     SET marketing_consent = ?,
         marketing_consent_status = ?,
         marketing_consent_updated_at = ?,
         marketing_consent_source = ?,
         updated_at = ?
     WHERE phone_number = ?`,
    [consentFlag, status, nowUtc, source.slice(0, 60), nowUtc, canonicalPhone]
  );
}

export async function appendConfirmedDispatchedListings(
  db: SharedDbAdapter,
  rawPhone: string,
  listingIds: number[],
  nowMs = Date.now()
): Promise<void> {
  const canonicalPhone = normalizeCanonicalWhatsAppPhone(rawPhone);
  const validNew = listingIds.filter((id) => Number.isInteger(id) && id > 0);
  if (!canonicalPhone || validNew.length === 0) return;

  await ensureWhatsAppContactsTable(db);
  const existing = await db.first<{ recent_dispatched_ids?: string | null }>(
    "SELECT recent_dispatched_ids FROM whatsapp_contacts WHERE phone_number = ?",
    [canonicalPhone]
  );

  let current: number[] = [];
  if (existing?.recent_dispatched_ids) {
    try {
      const parsed = JSON.parse(existing.recent_dispatched_ids);
      if (Array.isArray(parsed)) {
        current = parsed
          .map((n) => Number(n))
          .filter((n) => Number.isInteger(n) && n > 0);
      }
    } catch (_) {}
  }

  // Keep most recently delivered first, unique, max 50 entries
  const merged = Array.from(new Set([...validNew.slice().reverse(), ...current])).slice(
    0,
    50
  );
  const nowUtc = formatUtcSqlite(nowMs);
  await db.run(
    `INSERT INTO whatsapp_contacts (
       phone_number, first_seen_at, last_seen_at, last_interaction_type,
       interaction_count, source, recent_dispatched_ids, created_at, updated_at
     ) VALUES (?, ?, ?, 'listing_dispatch', 1, 'whatsapp', ?, ?, ?)
     ON CONFLICT(phone_number) DO UPDATE SET
       recent_dispatched_ids = excluded.recent_dispatched_ids,
       updated_at = excluded.updated_at`,
    [canonicalPhone, nowUtc, nowUtc, JSON.stringify(merged), nowUtc, nowUtc]
  );
}

export async function getConfirmedDispatchedListings(
  db: SharedDbAdapter,
  rawPhone: string
): Promise<number[]> {
  const canonicalPhone = normalizeCanonicalWhatsAppPhone(rawPhone);
  if (!canonicalPhone) return [];
  try {
    const row = await db.first<{ recent_dispatched_ids?: string | null }>(
      "SELECT recent_dispatched_ids FROM whatsapp_contacts WHERE phone_number = ?",
      [canonicalPhone]
    );
    if (!row?.recent_dispatched_ids) return [];
    const parsed = JSON.parse(row.recent_dispatched_ids);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    return [];
  }
}

const SENSITIVE_DIAGNOSTIC_STEPS = new Set([
  "AWAITING_REG_PIN",
  "AWAITING_REG_PIN_CONFIRM",
  "AWAITING_LANDLORD_PIN_AUTH",
  "AWAITING_UNPINNED_OTP",
]);

/**
 * Redacts sensitive secrets (PINs, OTP codes, auth tokens, bearer strings) and report free-text
 * before persisting into whatsapp_diagnostic_events.
 */
export function redactDiagnosticText(
  rawText: string | null | undefined,
  options?: {
    sessionStep?: string | null;
    isReportInput?: boolean;
  }
): string {
  const text = String(rawText || "").trim();
  if (!text) return "";

  const step = String(options?.sessionStep || "").trim().toUpperCase();
  if (SENSITIVE_DIAGNOSTIC_STEPS.has(step)) {
    return "[REDACTED_CREDENTIAL_INPUT]";
  }

  if (options?.isReportInput || step === "AWAITING_REPORT_DETAILS") {
    return `[REPORT_DETAILS_REDACTED len=${text.length}]`;
  }

  // Standalone 4-8 digit strings (including spaced/dashed variants like "123 456" or "12-34")
  // could be PINs or 6-digit OTP/reset codes
  const compactDigits = text.replace(/[\s-]+/g, "");
  if (/^\d{4,8}$/.test(compactDigits)) {
    return "[REDACTED_NUMERIC_CODE]";
  }

  let redacted = text
    // Bearer / hex tokens
    .replace(/\bBearer\s+[A-Za-z0-9_.-]{8,}\b/gi, "Bearer [REDACTED_TOKEN]")
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, "[REDACTED_TOKEN]")
    // Keyword-labeled PIN/OTP/reset/secret values
    .replace(
      /\b(pin|otp|reset\s*code|verification\s*code|code|password|passcode|token|secret)\s*(?:is|:|=|\s)+\s*([A-Za-z0-9_-]{3,64})\b/gi,
      "$1:[REDACTED]"
    );

  if (redacted.length > 240) {
    redacted = `${redacted.slice(0, 240)}...[truncated]`;
  }
  return redacted;
}
