/**
 * Shared BunkBy Property Analytics Engine
 * Compatible with Cloudflare D1 (Workers) and Node.js SQLite (better-sqlite3 adapter).
 * Uses Africa/Harare (UTC+02:00) calendar boundaries for daily/weekly/monthly reporting.
 */

export type PropertyEventType = "view" | "whatsapp_click" | "phone_click" | "share";
export type PropertyEventSource = "website" | "whatsapp";

export const SUPPORTED_EVENT_TYPES: readonly PropertyEventType[] = [
  "view",
  "whatsapp_click",
  "phone_click",
  "share",
] as const;

export const SUPPORTED_EVENT_SOURCES: readonly PropertyEventSource[] = [
  "website",
  "whatsapp",
] as const;

export const HARARE_OFFSET_MS = 2 * 60 * 60 * 1000; // Africa/Harare is UTC+02:00 year-round (no DST)
export const VIEW_DEDUPE_WINDOW_MINUTES = 30;
export const VIEW_DEDUPE_WINDOW_MS = VIEW_DEDUPE_WINDOW_MINUTES * 60 * 1000;
export const CLICK_DEBOUNCE_WINDOW_MS = 3000;

export interface AnalyticsDbAdapter {
  first<T = any>(sql: string, params?: any[]): Promise<T | null>;
  all<T = any>(sql: string, params?: any[]): Promise<T[]>;
  run(sql: string, params?: any[]): Promise<{ changes?: number; lastRowId?: number } | void>;
}

export function createD1AnalyticsAdapter(d1: any): AnalyticsDbAdapter {
  return {
    async first<T = any>(sql: string, params: any[] = []): Promise<T | null> {
      const stmt = d1.prepare(sql);
      const bound = params.length > 0 ? stmt.bind(...params) : stmt;
      const row = await bound.first();
      return (row as T) ?? null;
    },
    async all<T = any>(sql: string, params: any[] = []): Promise<T[]> {
      const stmt = d1.prepare(sql);
      const bound = params.length > 0 ? stmt.bind(...params) : stmt;
      const res = await bound.all();
      return ((res?.results || []) as T[]) ?? [];
    },
    async run(sql: string, params: any[] = []) {
      const stmt = d1.prepare(sql);
      const bound = params.length > 0 ? stmt.bind(...params) : stmt;
      const res = await bound.run();
      return {
        changes: typeof res?.meta?.changes === "number" ? res.meta.changes : undefined,
        lastRowId: typeof res?.meta?.last_row_id === "number" ? res.meta.last_row_id : undefined,
      };
    },
  };
}

export interface PropertyAnalyticsMetrics {
  listingId: number;
  title: string;
  suburb: string;
  city: string;
  status: string;
  totalViews: number;
  websiteViews: number;
  whatsappViews: number;
  whatsappPendingDispatches: number;
  whatsappFailedDispatches: number;
  uniqueVisitors: number;
  viewsToday: number;
  websiteViewsToday: number;
  whatsappViewsToday: number;
  uniqueVisitorsToday: number;
  views7d: number;
  websiteViews7d: number;
  whatsappViews7d: number;
  uniqueVisitors7d: number;
  views30d: number;
  websiteViews30d: number;
  whatsappViews30d: number;
  uniqueVisitors30d: number;
  whatsappClicks: number;
  whatsappClicksToday: number;
  whatsappClicks7d: number;
  whatsappClicks30d: number;
  phoneClicks: number;
  phoneClicksToday: number;
  phoneClicks7d: number;
  phoneClicks30d: number;
  shares: number;
  sharesToday: number;
  shares7d: number;
  shares30d: number;
}

export interface PortfolioAnalyticsSummary {
  propertyCount: number;
  totalViews: number;
  websiteViews: number;
  whatsappViews: number;
  whatsappPendingDispatches: number;
  whatsappFailedDispatches: number;
  uniqueVisitors: number;
  viewsToday: number;
  websiteViewsToday: number;
  whatsappViewsToday: number;
  uniqueVisitorsToday: number;
  views7d: number;
  websiteViews7d: number;
  whatsappViews7d: number;
  uniqueVisitors7d: number;
  views30d: number;
  websiteViews30d: number;
  whatsappViews30d: number;
  uniqueVisitors30d: number;
  whatsappClicks: number;
  whatsappClicksToday: number;
  whatsappClicks7d: number;
  whatsappClicks30d: number;
  phoneClicks: number;
  phoneClicksToday: number;
  phoneClicks7d: number;
  phoneClicks30d: number;
  shares: number;
  sharesToday: number;
  shares7d: number;
  shares30d: number;
}

export interface HarareAnalyticsWindows {
  nowUtc: string;
  harareDate: string;
  todayStartUtc: string;
  last7dStartUtc: string;
  last30dStartUtc: string;
  viewDedupeCutoffUtc: string;
  clickDebounceCutoffUtc: string;
}

/**
 * Formats a UTC millisecond timestamp as SQLite CURRENT_TIMESTAMP style: "YYYY-MM-DD HH:MM:SS"
 */
export function formatSqliteUtcTimestamp(utcMs: number): string {
  const d = new Date(utcMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

/**
 * Computes UTC SQLite boundaries aligned to Africa/Harare midnight (UTC+02:00).
 * Keeping predicates on created_at unwrapped (`created_at >= ?`) preserves B-tree index usage.
 */
export function getHarareAnalyticsWindows(nowMs = Date.now()): HarareAnalyticsWindows {
  const harareWallMs = nowMs + HARARE_OFFSET_MS;
  const harareDateObj = new Date(harareWallMs);
  const harareYear = harareDateObj.getUTCFullYear();
  const harareMonth = harareDateObj.getUTCMonth();
  const harareDay = harareDateObj.getUTCDate();

  const harareDate = `${harareYear}-${String(harareMonth + 1).padStart(2, "0")}-${String(harareDay).padStart(2, "0")}`;
  const harareMidnightAsUtcMs = Date.UTC(harareYear, harareMonth, harareDay, 0, 0, 0) - HARARE_OFFSET_MS;
  const last7dStartMs = harareMidnightAsUtcMs - 6 * 24 * 60 * 60 * 1000;
  const last30dStartMs = harareMidnightAsUtcMs - 29 * 24 * 60 * 60 * 1000;

  return {
    nowUtc: formatSqliteUtcTimestamp(nowMs),
    harareDate,
    todayStartUtc: formatSqliteUtcTimestamp(harareMidnightAsUtcMs),
    last7dStartUtc: formatSqliteUtcTimestamp(last7dStartMs),
    last30dStartUtc: formatSqliteUtcTimestamp(last30dStartMs),
    viewDedupeCutoffUtc: formatSqliteUtcTimestamp(nowMs - VIEW_DEDUPE_WINDOW_MS),
    clickDebounceCutoffUtc: formatSqliteUtcTimestamp(nowMs - CLICK_DEBOUNCE_WINDOW_MS),
  };
}

export async function ensurePropertyViewEventsTable(db: AnalyticsDbAdapter): Promise<void> {
  try {
    await db.run(`
      CREATE TABLE IF NOT EXISTS property_view_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        listing_id INTEGER NOT NULL,
        visitor_id TEXT NOT NULL,
        event_type TEXT NOT NULL CHECK(event_type IN ('view', 'whatsapp_click', 'phone_click', 'share')),
        source TEXT NOT NULL DEFAULT 'website',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `);
    const cols = await db.all<{ name: string }>("PRAGMA table_info(property_view_events)");
    const colNames = cols.map((c) => c.name);
    if (colNames.length > 0 && !colNames.includes("source")) {
      await db.run(
        "ALTER TABLE property_view_events ADD COLUMN source TEXT NOT NULL DEFAULT 'website'"
      );
    }
    await db.run(
      "CREATE INDEX IF NOT EXISTS idx_pve_listing_event ON property_view_events(listing_id, event_type, created_at)"
    );
    await db.run(
      "CREATE INDEX IF NOT EXISTS idx_pve_listing_event_source ON property_view_events(listing_id, event_type, source, created_at)"
    );
    await db.run(
      "CREATE INDEX IF NOT EXISTS idx_pve_created_at ON property_view_events(created_at)"
    );
    await db.run(
      "CREATE INDEX IF NOT EXISTS idx_pve_visitor ON property_view_events(visitor_id, listing_id, event_type, created_at)"
    );
  } catch (_) {
    // Table & indexes may already be provisioned in remote D1
  }
}

export type WhatsAppDispatchStatus = "pending" | "sent" | "delivered" | "read" | "failed";

export interface MetaWebhookStatusEvent {
  messageId: string;
  status: string;
  recipientId?: string;
  timestamp?: string;
  errorDetail?: string;
}

export async function ensureWhatsAppOutboundDispatchesTable(
  db: AnalyticsDbAdapter
): Promise<void> {
  try {
    await db.run(`
      CREATE TABLE IF NOT EXISTS whatsapp_outbound_dispatches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        meta_message_id TEXT UNIQUE,
        recipient_phone TEXT NOT NULL,
        visitor_id TEXT NOT NULL,
        listing_id INTEGER NOT NULL,
        item_type TEXT NOT NULL DEFAULT 'listing_card',
        delivery_status TEXT NOT NULL DEFAULT 'pending'
          CHECK (delivery_status IN ('pending', 'sent', 'delivered', 'read', 'failed')),
        accepted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        delivered_at DATETIME,
        read_at DATETIME,
        failed_at DATETIME,
        error_detail TEXT,
        impression_recorded INTEGER NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await db.run(
      "CREATE INDEX IF NOT EXISTS idx_wa_dispatches_listing_status_created ON whatsapp_outbound_dispatches(listing_id, delivery_status, created_at)"
    );
    await db.run(
      "CREATE INDEX IF NOT EXISTS idx_wa_dispatches_recipient_created ON whatsapp_outbound_dispatches(recipient_phone, created_at)"
    );
  } catch (_) {
    // Table & indexes may already exist in remote D1
  }
}

const BOT_OR_CRAWLER_UA_REGEX =
  /googlebot|google-inspectiontool|adsbot-google|bingbot|slurp|duckduckbot|baiduspider|yandexbot|sogou|exabot|facebot|facebookexternalhit|ia_archiver|twitterbot|rogerbot|linkedinbot|embedly|quora link preview|showyoubot|outbrain|pinterest\/0\.|developers\.google\.com\/\+\/web\/snippet|slackbot|vkshare|w3c_validator|redditbot|applebot|whatsapp|flipboard|tumblr|bitlybot|skypeuripreview|nuzzel|discordbot|qwantify|pinterestbot|bitrix link preview|xing-contenttabreceiver|chrome-lighthouse|petalbot|semrushbot|ahrefsbot|mj12bot|dotbot|bytespider|gptbot|claudebot|headlesschrome|phantomjs|puppeteer|playwright|selenium|webdriver|curl\/|wget\/|python-requests|python-urllib|go-http-client|axios\/|node-fetch|undici|postmanruntime|insomnia|httpie/i;

export function isAutomatedOrCrawlerTraffic(params: {
  userAgent?: string | null;
  isAdminPreview?: boolean;
  isAutomated?: boolean;
  referer?: string | null;
}): boolean {
  const ua = String(params.userAgent || "").trim();
  if (params.isAdminPreview || params.isAutomated) return true;
  if (ua && BOT_OR_CRAWLER_UA_REGEX.test(ua)) return true;

  const ref = String(params.referer || "").toLowerCase();
  if (ref.includes("/admin.html") || ref.includes("preview=1") || ref.includes("notrack=1")) {
    return true;
  }
  return false;
}

export function normalizeListingIdParam(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw > 0 ? raw : null;
  }
  const str = String(raw ?? "").trim();
  if (!/^\d+$/.test(str)) return null;
  const parsed = Number(str);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function sanitizeVisitorId(raw: unknown): string | null {
  const clean = String(raw ?? "").trim();
  if (!clean) return null;
  if (!/^[a-zA-Z0-9_-]{8,96}$/.test(clean)) return null;
  return clean;
}

/**
 * Generates an opaque, privacy-conscious visitor identifier without storing raw IPs or PII.
 * Uses Web Crypto SHA-256 when synthesizing a fallback ID from ephemeral non-PII hints.
 */
export async function resolveAnonymousVisitorId(
  suppliedVisitorId: unknown,
  fallbackEntropy: string
): Promise<string> {
  const clean = sanitizeVisitorId(suppliedVisitorId);
  if (clean) return clean;

  const seed = fallbackEntropy || `${Date.now()}:${Math.random()}`;
  try {
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(`bunkby_anon_vid:${seed}`)
      );
      const hex = Array.from(new Uint8Array(digest))
        .slice(0, 16)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      return `anon_${hex}`;
    }
  } catch (_) {}

  // Safe non-PII fallback
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `anon_${(hash >>> 0).toString(16).padStart(8, "0")}_${Math.floor(Date.now() / 86400000)}`;
}

/**
 * Derives a pseudonymous opaque WhatsApp visitor_id using HMAC-SHA256
 * so raw phone numbers are never stored inside property_view_events.
 */
export async function deriveWhatsAppVisitorId(
  rawPhone: string,
  secretMaterial?: string
): Promise<string> {
  const digits = String(rawPhone || "").replace(/\D/g, "");
  const canonical =
    digits.startsWith("0") && digits.length === 10 && digits[1] === "7"
      ? `263${digits.slice(1)}`
      : digits.length === 9 && digits.startsWith("7")
      ? `263${digits}`
      : digits;

  const secret = (secretMaterial || "").trim() || "bunkby_wa_visitor_key_v1";
  const enc = new TextEncoder();
  try {
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const key = await crypto.subtle.importKey(
        "raw",
        enc.encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const sig = await crypto.subtle.sign(
        "HMAC",
        key,
        enc.encode(`wa_visitor_v1:${canonical}`)
      );
      const hex = Array.from(new Uint8Array(sig))
        .slice(0, 16)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      return `wa_${hex}`;
    }
  } catch (_) {}

  let h = 2166136261;
  const input = `${secret}:${canonical}`;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `wa_${(h >>> 0).toString(16).padStart(8, "0")}`;
}

export function normalizePhoneCandidates(rawPhone: string): number[] {
  const digits = String(rawPhone || "").replace(/\D/g, "");
  if (!digits) return [];

  const candidates: number[] = [];
  const pushUnique = (val: number) => {
    if (Number.isSafeInteger(val) && val >= 1000000 && !candidates.includes(val)) {
      candidates.push(val);
    }
  };

  pushUnique(Number(digits));
  if (digits.startsWith("263") && digits.length === 12) {
    pushUnique(Number(digits.slice(3)));
  } else if (digits.startsWith("0") && digits.length === 10 && digits[1] === "7") {
    pushUnique(Number(digits.slice(1)));
    pushUnique(Number(`263${digits.slice(1)}`));
  } else if (digits.length === 9 && digits.startsWith("7")) {
    pushUnique(Number(`263${digits}`));
  }

  return candidates;
}

export function listingBelongsToLandlord(
  listing: { landlord_id?: number | string | null; contact_phone?: string | null },
  ownerCandidates: number[]
): boolean {
  if (ownerCandidates.length === 0) return false;
  if (listing.landlord_id !== null && listing.landlord_id !== undefined && String(listing.landlord_id).trim() !== "") {
    const lid = Number(listing.landlord_id);
    if (ownerCandidates.includes(lid)) return true;
  }
  // WhatsApp or legacy listings with matching contact_phone only when landlord_id is unset
  if (listing.landlord_id === null || listing.landlord_id === undefined || String(listing.landlord_id).trim() === "") {
    const contactCandidates = normalizePhoneCandidates(String(listing.contact_phone || ""));
    if (contactCandidates.some((c) => ownerCandidates.includes(c))) {
      return true;
    }
  }
  return false;
}

export interface RecordEventResult {
  recorded: boolean;
  deduplicated?: boolean;
  skippedReason?: string;
  notFound?: boolean;
  eventType?: PropertyEventType;
  source?: PropertyEventSource;
  listingId?: number;
}

export async function recordPropertyEvent(
  db: AnalyticsDbAdapter,
  params: {
    listingId: unknown;
    eventType: unknown;
    source?: PropertyEventSource;
    bypassBotCheck?: boolean;
    visitorId?: unknown;
    fallbackEntropy?: string;
    userAgent?: string | null;
    referer?: string | null;
    isAdminPreview?: boolean;
    isAutomated?: boolean;
    nowMs?: number;
  }
): Promise<RecordEventResult> {
  const listingId = normalizeListingIdParam(params.listingId);
  if (!listingId) {
    return { recorded: false, skippedReason: "invalid_listing_id" };
  }

  const eventTypeRaw = String(params.eventType || "").trim() as PropertyEventType;
  if (!SUPPORTED_EVENT_TYPES.includes(eventTypeRaw)) {
    return { recorded: false, skippedReason: "invalid_event_type" };
  }

  const eventSource: PropertyEventSource =
    params.source === "whatsapp" ? "whatsapp" : "website";

  if (
    !(params.bypassBotCheck && eventSource === "whatsapp") &&
    isAutomatedOrCrawlerTraffic({
      userAgent: params.userAgent,
      isAdminPreview: params.isAdminPreview,
      isAutomated: params.isAutomated,
      referer: params.referer,
    })
  ) {
    return {
      recorded: false,
      skippedReason: params.isAdminPreview ? "admin_preview" : "bot_or_automated",
      eventType: eventTypeRaw,
      source: eventSource,
      listingId,
    };
  }

  const listing = await db.first<{ id: number; verification_status?: string }>(
    "SELECT id, verification_status FROM listings WHERE id = ?",
    [listingId]
  );
  if (!listing) {
    return {
      recorded: false,
      notFound: true,
      listingId,
      eventType: eventTypeRaw,
      source: eventSource,
    };
  }

  const normalizedStatus = String(listing.verification_status || "Active").trim().toLowerCase();
  if (
    normalizedStatus === "delisted" ||
    normalizedStatus === "hidden" ||
    normalizedStatus === "removed"
  ) {
    return {
      recorded: false,
      skippedReason: "listing_unavailable",
      listingId,
      eventType: eventTypeRaw,
      source: eventSource,
    };
  }

  await ensurePropertyViewEventsTable(db);

  const visitorId = await resolveAnonymousVisitorId(
    params.visitorId,
    params.fallbackEntropy || `${listingId}:${params.userAgent || eventSource}`
  );
  const nowMs = typeof params.nowMs === "number" ? params.nowMs : Date.now();
  const windows = getHarareAnalyticsWindows(nowMs);

  // Enforce deduplication window on repeated `view` events from same visitor on same property
  if (eventTypeRaw === "view") {
    const recentView = await db.first<{ id: number }>(
      `SELECT id FROM property_view_events
       WHERE listing_id = ? AND visitor_id = ? AND event_type = 'view' AND created_at >= ?
       LIMIT 1`,
      [listingId, visitorId, windows.viewDedupeCutoffUtc]
    );
    if (recentView) {
      return {
        recorded: false,
        deduplicated: true,
        skippedReason: "deduplicated_view",
        listingId,
        eventType: eventTypeRaw,
        source: eventSource,
      };
    }
  } else {
    // Prevent accidental rapid double-tap duplicates within 3 seconds
    const recentClick = await db.first<{ id: number }>(
      `SELECT id FROM property_view_events
       WHERE listing_id = ? AND visitor_id = ? AND event_type = ? AND created_at >= ?
       LIMIT 1`,
      [listingId, visitorId, eventTypeRaw, windows.clickDebounceCutoffUtc]
    );
    if (recentClick) {
      return {
        recorded: false,
        deduplicated: true,
        skippedReason: "debounced_click",
        listingId,
        eventType: eventTypeRaw,
        source: eventSource,
      };
    }
  }

  await db.run(
    `INSERT INTO property_view_events (listing_id, visitor_id, event_type, source, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [listingId, visitorId, eventTypeRaw, eventSource, windows.nowUtc]
  );

  return {
    recorded: true,
    listingId,
    eventType: eventTypeRaw,
    source: eventSource,
  };
}

/**
 * Retention Policy for `whatsapp_outbound_dispatches`:
 * - Pending/sent dispatches (`delivery_status IN ('pending', 'sent') AND impression_recorded = 0`)
 *   are retained for 14 days so delayed Meta delivery callbacks can still be matched.
 * - Completed/terminal dispatches (`delivery_status IN ('delivered', 'read', 'failed')`)
 *   are retained for 30 days to support recent 30-day delivery/failure reporting.
 *   Historical delivered impressions remain permanently in `property_view_events` (`source = 'whatsapp'`).
 * - Expired rows (including raw `recipient_phone` PII) are pruned in bounded batches
 *   (`LIMIT batchSize`) using standard D1/SQLite subqueries, keeping cleanup safe, repeatable, and non-blocking.
 */
export const DISPATCH_PENDING_RETENTION_DAYS = 14;
export const DISPATCH_TERMINAL_RETENTION_DAYS = 30;
export const DISPATCH_CLEANUP_DEFAULT_BATCH_SIZE = 200;

export function normalizeWhatsAppPhoneForCompare(rawPhone: string | null | undefined): string {
  const withoutPrefix = String(rawPhone || "")
    .replace(/^whatsapp:/i, "")
    .trim();
  let digits = withoutPrefix.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("00") && digits.length > 10) {
    digits = digits.slice(2);
  }
  if (digits.startsWith("0") && digits.length === 10 && digits[1] === "7") {
    return `263${digits.slice(1)}`;
  }
  if (digits.length === 9 && digits.startsWith("7")) {
    return `263${digits}`;
  }
  return digits;
}

function maskPhoneForDiagnostic(rawPhone: string | null | undefined): string {
  const digits = normalizeWhatsAppPhoneForCompare(rawPhone);
  if (!digits) return "unknown";
  if (digits.length <= 6) return "***";
  return `${digits.slice(0, 4)}***${digits.slice(-3)}`;
}

export async function cleanupExpiredWhatsAppDispatches(
  db: AnalyticsDbAdapter,
  options?: {
    pendingRetentionDays?: number;
    terminalRetentionDays?: number;
    batchSize?: number;
    nowMs?: number;
  }
): Promise<{
  deletedPendingStale: number;
  deletedTerminal: number;
  totalDeleted: number;
}> {
  const nowMs = typeof options?.nowMs === "number" ? options.nowMs : Date.now();
  const pendingDays = Math.max(
    1,
    Math.floor(options?.pendingRetentionDays ?? DISPATCH_PENDING_RETENTION_DAYS)
  );
  const terminalDays = Math.max(
    1,
    Math.floor(options?.terminalRetentionDays ?? DISPATCH_TERMINAL_RETENTION_DAYS)
  );
  const batchSize = Math.max(
    1,
    Math.min(1000, Math.floor(options?.batchSize ?? DISPATCH_CLEANUP_DEFAULT_BATCH_SIZE))
  );

  const cutoffPendingUtc = formatSqliteUtcTimestamp(
    nowMs - pendingDays * 24 * 60 * 60 * 1000
  );
  const cutoffTerminalUtc = formatSqliteUtcTimestamp(
    nowMs - terminalDays * 24 * 60 * 60 * 1000
  );

  let deletedPendingStale = 0;
  let deletedTerminal = 0;

  try {
    const resPending = (await db.run(
      `DELETE FROM whatsapp_outbound_dispatches
       WHERE id IN (
         SELECT id FROM whatsapp_outbound_dispatches
         WHERE delivery_status IN ('pending', 'sent')
           AND impression_recorded = 0
           AND created_at < ?
         ORDER BY created_at ASC
         LIMIT ?
       )`,
      [cutoffPendingUtc, batchSize]
    )) as { changes?: number } | void;
    if (resPending && typeof resPending.changes === "number") {
      deletedPendingStale = resPending.changes;
    }

    const remainingBudget = batchSize - deletedPendingStale;
    if (remainingBudget > 0) {
      const resTerminal = (await db.run(
        `DELETE FROM whatsapp_outbound_dispatches
         WHERE id IN (
           SELECT id FROM whatsapp_outbound_dispatches
           WHERE delivery_status IN ('delivered', 'read', 'failed')
             AND created_at < ?
           ORDER BY created_at ASC
           LIMIT ?
         )`,
        [cutoffTerminalUtc, remainingBudget]
      )) as { changes?: number } | void;
      if (resTerminal && typeof resTerminal.changes === "number") {
        deletedTerminal = resTerminal.changes;
      }
    }
  } catch (_) {
    // Non-blocking: ignore if table is absent or temporarily locked
  }

  return {
    deletedPendingStale,
    deletedTerminal,
    totalDeleted: deletedPendingStale + deletedTerminal,
  };
}

/**
 * Records an outbound WhatsApp listing-card dispatch lifecycle record.
 * - Never records simulated Express responses (`simulated === true`).
 * - Never records gallery/header/footer items (`itemType !== "listing_card"`).
 * - HTTP 200 Meta API acceptance records `delivery_status = 'pending'` ONLY (no impression).
 * - Actual impressions are recorded later ONLY upon verified Meta `delivered` webhook.
 */
export async function recordWhatsAppOutboundDispatch(
  db: AnalyticsDbAdapter,
  params: {
    listingId: unknown;
    recipientPhone: string;
    visitorId: string;
    itemType: string;
    metaMessageId?: string | null;
    status: "pending" | "failed";
    errorDetail?: string | null;
    simulated?: boolean;
    nowMs?: number;
  }
): Promise<{ recorded: boolean; reason?: string; status?: "pending" | "failed" }> {
  if (params.simulated) {
    return { recorded: false, reason: "simulated_send" };
  }
  if (params.itemType !== "listing_card") {
    return { recorded: false, reason: "not_listing_card" };
  }
  const listingId = normalizeListingIdParam(params.listingId);
  if (!listingId) {
    return { recorded: false, reason: "invalid_listing_id" };
  }

  const recipient = (
    normalizeWhatsAppPhoneForCompare(params.recipientPhone) ||
    String(params.recipientPhone || "").replace(/\D/g, "")
  ).slice(0, 32);
  const visitorId = sanitizeVisitorId(params.visitorId) || (await resolveAnonymousVisitorId(params.visitorId, `${listingId}:wa`));
  const nowMs = typeof params.nowMs === "number" ? params.nowMs : Date.now();
  const nowUtc = formatSqliteUtcTimestamp(nowMs);

  await ensureWhatsAppOutboundDispatchesTable(db);

  if (params.status === "pending") {
    const cleanMsgId = String(params.metaMessageId || "").trim();
    if (!cleanMsgId) {
      return { recorded: false, reason: "missing_meta_message_id" };
    }
    await db.run(
      `INSERT OR IGNORE INTO whatsapp_outbound_dispatches (
         meta_message_id, recipient_phone, visitor_id, listing_id, item_type,
         delivery_status, accepted_at, impression_recorded, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'listing_card', 'pending', ?, 0, ?, ?)`,
      [cleanMsgId, recipient, visitorId, listingId, nowUtc, nowUtc, nowUtc]
    );
    await cleanupExpiredWhatsAppDispatches(db, { batchSize: 100, nowMs }).catch(() => {});
    return { recorded: true, status: "pending" };
  }

  const cleanErr = params.errorDetail ? String(params.errorDetail).slice(0, 300) : null;
  await db.run(
    `INSERT INTO whatsapp_outbound_dispatches (
       meta_message_id, recipient_phone, visitor_id, listing_id, item_type,
       delivery_status, accepted_at, failed_at, error_detail, impression_recorded, created_at, updated_at
     ) VALUES (NULL, ?, ?, ?, 'listing_card', 'failed', ?, ?, ?, 0, ?, ?)`,
    [recipient, visitorId, listingId, nowUtc, nowUtc, cleanErr, nowUtc, nowUtc]
  );
  await cleanupExpiredWhatsAppDispatches(db, { batchSize: 100, nowMs }).catch(() => {});
  return { recorded: true, status: "failed" };
}

export interface RecipientMismatchDiagnostic {
  messageIdPrefix: string;
  status: string;
  expectedPhoneMasked: string;
  actualPhoneMasked: string;
}

/**
 * Processes verified Meta delivery status webhook events (`sent`, `delivered`, `read`, `failed`).
 * Only `delivered` for an eligible `listing_card` dispatch whose listing is active
 * (not Delisted/Hidden/Removed) and whose recipient matches creates a single WhatsApp impression
 * (`property_view_events`, `source = 'whatsapp'`).
 * Duplicate `delivered` receipts, `read` receipts, and `failed` receipts never create duplicate impressions.
 */
export async function processMetaDeliveryStatusUpdates(
  db: AnalyticsDbAdapter,
  statuses: MetaWebhookStatusEvent[],
  nowMs = Date.now()
): Promise<{
  processedCount: number;
  deliveredImpressionsRecorded: number;
  sentUpdated: number;
  readUpdated: number;
  failedUpdated: number;
  ignoredCount: number;
  recipientMismatchCount: number;
  recipientMismatches: RecipientMismatchDiagnostic[];
  unavailableSkippedCount: number;
}> {
  const summary = {
    processedCount: 0,
    deliveredImpressionsRecorded: 0,
    sentUpdated: 0,
    readUpdated: 0,
    failedUpdated: 0,
    ignoredCount: 0,
    recipientMismatchCount: 0,
    recipientMismatches: [] as RecipientMismatchDiagnostic[],
    unavailableSkippedCount: 0,
  };

  if (!Array.isArray(statuses) || statuses.length === 0) {
    return summary;
  }

  await ensureWhatsAppOutboundDispatchesTable(db);
  const nowUtc = formatSqliteUtcTimestamp(nowMs);

  for (const st of statuses) {
    const cleanMsgId = String(st?.messageId || "").trim();
    const statusLower = String(st?.status || "").toLowerCase().trim();
    if (!cleanMsgId || !statusLower) {
      summary.ignoredCount++;
      continue;
    }

    const row = await db.first<{
      id: number;
      recipient_phone: string;
      listing_id: number;
      visitor_id: string;
      item_type: string;
      delivery_status: string;
      impression_recorded: number;
    }>(
      `SELECT id, recipient_phone, listing_id, visitor_id, item_type, delivery_status, impression_recorded
       FROM whatsapp_outbound_dispatches
       WHERE meta_message_id = ?
       LIMIT 1`,
      [cleanMsgId]
    );

    if (!row) {
      summary.ignoredCount++;
      continue;
    }

    // Validate Meta recipient_id against stored dispatch recipient_phone when provided
    const callbackRecipientNorm = normalizeWhatsAppPhoneForCompare(st.recipientId);
    const storedRecipientNorm = normalizeWhatsAppPhoneForCompare(row.recipient_phone);
    if (
      callbackRecipientNorm &&
      storedRecipientNorm &&
      callbackRecipientNorm !== storedRecipientNorm
    ) {
      summary.recipientMismatchCount++;
      summary.ignoredCount++;
      summary.recipientMismatches.push({
        messageIdPrefix: cleanMsgId.slice(0, 16),
        status: statusLower,
        expectedPhoneMasked: maskPhoneForDiagnostic(row.recipient_phone),
        actualPhoneMasked: maskPhoneForDiagnostic(st.recipientId),
      });
      continue;
    }

    summary.processedCount++;

    if (statusLower === "sent") {
      const res = (await db.run(
        `UPDATE whatsapp_outbound_dispatches
         SET delivery_status = 'sent', updated_at = ?
         WHERE id = ? AND delivery_status = 'pending'`,
        [nowUtc, row.id]
      )) as { changes?: number } | void;
      if (res && typeof res.changes === "number" && res.changes > 0) summary.sentUpdated++;
    } else if (statusLower === "delivered") {
      if (row.item_type !== "listing_card") {
        summary.ignoredCount++;
        continue;
      }
      // Atomic DB claim ensures duplicate 'delivered' webhooks for the same message_id never double-count
      const claim = (await db.run(
        `UPDATE whatsapp_outbound_dispatches
         SET delivery_status = CASE WHEN delivery_status IN ('pending', 'sent') THEN 'delivered' ELSE delivery_status END,
             delivered_at = COALESCE(delivered_at, ?),
             impression_recorded = 1,
             updated_at = ?
         WHERE id = ? AND item_type = 'listing_card' AND impression_recorded = 0`,
        [nowUtc, nowUtc, row.id]
      )) as { changes?: number } | void;
      if (claim && claim.changes === 1) {
        const eventRes = await recordPropertyEvent(db, {
          listingId: Number(row.listing_id),
          eventType: "view",
          source: "whatsapp",
          bypassBotCheck: true,
          visitorId: row.visitor_id,
          nowMs,
        });
        if (eventRes.recorded) {
          summary.deliveredImpressionsRecorded++;
        } else if (eventRes.notFound || eventRes.skippedReason === "listing_unavailable") {
          summary.unavailableSkippedCount++;
          summary.ignoredCount++;
          const skipTag = eventRes.notFound ? "skipped:not_found" : "skipped:listing_unavailable";
          try {
            await db.run(
              `UPDATE whatsapp_outbound_dispatches
               SET impression_recorded = 0,
                   error_detail = COALESCE(error_detail, ?),
                   updated_at = ?
               WHERE id = ?`,
              [skipTag, nowUtc, row.id]
            );
          } catch (_) {}
        }
      }
    } else if (statusLower === "read") {
      // A read receipt updates read state only and NEVER creates another impression
      const res = (await db.run(
        `UPDATE whatsapp_outbound_dispatches
         SET read_at = COALESCE(read_at, ?),
             delivery_status = CASE WHEN delivery_status IN ('pending', 'sent', 'delivered') THEN 'read' ELSE delivery_status END,
             updated_at = ?
         WHERE id = ?`,
        [nowUtc, nowUtc, row.id]
      )) as { changes?: number } | void;
      if (res && typeof res.changes === "number" && res.changes > 0) summary.readUpdated++;
    } else if (statusLower === "failed") {
      const errDetail = st.errorDetail ? String(st.errorDetail).slice(0, 300) : null;
      const res = (await db.run(
        `UPDATE whatsapp_outbound_dispatches
         SET delivery_status = CASE WHEN impression_recorded = 0 THEN 'failed' ELSE delivery_status END,
             failed_at = COALESCE(failed_at, ?),
             error_detail = COALESCE(?, error_detail),
             updated_at = ?
         WHERE id = ?`,
        [nowUtc, errDetail, nowUtc, row.id]
      )) as { changes?: number } | void;
      if (res && typeof res.changes === "number" && res.changes > 0) summary.failedUpdated++;
    } else {
      summary.ignoredCount++;
    }
  }

  if (summary.processedCount > 0) {
    await cleanupExpiredWhatsAppDispatches(db, { batchSize: 100, nowMs }).catch(() => {});
  }

  return summary;
}

function createZeroPropertyMetrics(listing: any): PropertyAnalyticsMetrics {
  return {
    listingId: Number(listing.id),
    title: String(listing.business_name || listing.title || `Listing #${listing.id}`),
    suburb: String(listing.suburb || ""),
    city: String(listing.city || ""),
    status: String(listing.verification_status || "Active"),
    totalViews: 0,
    websiteViews: 0,
    whatsappViews: 0,
    whatsappPendingDispatches: 0,
    whatsappFailedDispatches: 0,
    uniqueVisitors: 0,
    viewsToday: 0,
    websiteViewsToday: 0,
    whatsappViewsToday: 0,
    uniqueVisitorsToday: 0,
    views7d: 0,
    websiteViews7d: 0,
    whatsappViews7d: 0,
    uniqueVisitors7d: 0,
    views30d: 0,
    websiteViews30d: 0,
    whatsappViews30d: 0,
    uniqueVisitors30d: 0,
    whatsappClicks: 0,
    whatsappClicksToday: 0,
    whatsappClicks7d: 0,
    whatsappClicks30d: 0,
    phoneClicks: 0,
    phoneClicksToday: 0,
    phoneClicks7d: 0,
    phoneClicks30d: 0,
    shares: 0,
    sharesToday: 0,
    shares7d: 0,
    shares30d: 0,
  };
}

function createZeroPortfolioSummary(propertyCount = 0): PortfolioAnalyticsSummary {
  return {
    propertyCount,
    totalViews: 0,
    websiteViews: 0,
    whatsappViews: 0,
    whatsappPendingDispatches: 0,
    whatsappFailedDispatches: 0,
    uniqueVisitors: 0,
    viewsToday: 0,
    websiteViewsToday: 0,
    whatsappViewsToday: 0,
    uniqueVisitorsToday: 0,
    views7d: 0,
    websiteViews7d: 0,
    whatsappViews7d: 0,
    uniqueVisitors7d: 0,
    views30d: 0,
    websiteViews30d: 0,
    whatsappViews30d: 0,
    uniqueVisitors30d: 0,
    whatsappClicks: 0,
    whatsappClicksToday: 0,
    whatsappClicks7d: 0,
    whatsappClicks30d: 0,
    phoneClicks: 0,
    phoneClicksToday: 0,
    phoneClicks7d: 0,
    phoneClicks30d: 0,
    shares: 0,
    sharesToday: 0,
    shares7d: 0,
    shares30d: 0,
  };
}

export interface LandlordAnalyticsResult {
  forbidden?: boolean;
  notFound?: boolean;
  timezone: "Africa/Harare";
  harareDate: string;
  summary: PortfolioAnalyticsSummary;
  properties: PropertyAnalyticsMetrics[];
}

export async function getLandlordAnalytics(
  db: AnalyticsDbAdapter,
  params: {
    requesterId: number;
    isAdmin: boolean;
    filterListingId?: number | null;
    nowMs?: number;
  }
): Promise<LandlordAnalyticsResult> {
  const nowMs = typeof params.nowMs === "number" ? params.nowMs : Date.now();
  const windows = getHarareAnalyticsWindows(nowMs);
  const ownerCandidates = normalizePhoneCandidates(String(params.requesterId));

  let ownedListings: any[] = [];

  if (params.filterListingId) {
    const targetListing = await db.first<any>(
      "SELECT id, title, business_name, suburb, city, landlord_id, contact_phone, verification_status FROM listings WHERE id = ?",
      [params.filterListingId]
    );
    if (!targetListing) {
      return {
        notFound: true,
        timezone: "Africa/Harare",
        harareDate: windows.harareDate,
        summary: createZeroPortfolioSummary(0),
        properties: [],
      };
    }
    if (!params.isAdmin && !listingBelongsToLandlord(targetListing, ownerCandidates)) {
      return {
        forbidden: true,
        timezone: "Africa/Harare",
        harareDate: windows.harareDate,
        summary: createZeroPortfolioSummary(0),
        properties: [],
      };
    }
    ownedListings = [targetListing];
  } else if (params.isAdmin) {
    // When viewing their own dashboard without a specific listing filter, return admin's own properties
    // plus if admin has none or wants full platform overview, query owned first; wait:
    // For landlord dashboard consistency: return requester's own properties (or all if requester is admin and owns none? Let's keep requester's properties + if admin wants any specific listing via filterListingId they have full access!)
    const allListings = await db.all<any>(
      "SELECT id, title, business_name, suburb, city, landlord_id, contact_phone, verification_status FROM listings WHERE COALESCE(verification_status, 'Active') != 'Removed' ORDER BY id DESC"
    );
    ownedListings = allListings.filter((l) => listingBelongsToLandlord(l, ownerCandidates));
  } else {
    if (ownerCandidates.length === 0) {
      return {
        timezone: "Africa/Harare",
        harareDate: windows.harareDate,
        summary: createZeroPortfolioSummary(0),
        properties: [],
      };
    }
    const placeholders = ownerCandidates.map(() => "?").join(", ");
    const candidateRows = await db.all<any>(
      `SELECT id, title, business_name, suburb, city, landlord_id, contact_phone, verification_status
       FROM listings
       WHERE COALESCE(verification_status, 'Active') != 'Removed'
         AND (landlord_id IN (${placeholders}) OR landlord_id IS NULL)
       ORDER BY id DESC`,
      ownerCandidates
    );
    ownedListings = candidateRows.filter((row) => listingBelongsToLandlord(row, ownerCandidates));
  }

  if (ownedListings.length === 0) {
    return {
      timezone: "Africa/Harare",
      harareDate: windows.harareDate,
      summary: createZeroPortfolioSummary(0),
      properties: [],
    };
  }

  const metricsMap = new Map<number, PropertyAnalyticsMetrics>();
  const listingIds: number[] = [];
  for (const row of ownedListings) {
    const lid = Number(row.id);
    listingIds.push(lid);
    metricsMap.set(lid, createZeroPropertyMetrics(row));
  }

  const summary = createZeroPortfolioSummary(ownedListings.length);

  try {
    await ensurePropertyViewEventsTable(db);
    const idPlaceholders = listingIds.map(() => "?").join(", ");
    const perListingSql = `
      SELECT
        listing_id,
        SUM(CASE WHEN event_type = 'view' THEN 1 ELSE 0 END) AS total_views,
        SUM(CASE WHEN event_type = 'view' AND COALESCE(source, 'website') != 'whatsapp' THEN 1 ELSE 0 END) AS website_views,
        SUM(CASE WHEN event_type = 'view' AND source = 'whatsapp' THEN 1 ELSE 0 END) AS whatsapp_views,
        COUNT(DISTINCT CASE WHEN event_type = 'view' THEN visitor_id END) AS unique_visitors,
        SUM(CASE WHEN event_type = 'view' AND created_at >= ? THEN 1 ELSE 0 END) AS views_today,
        SUM(CASE WHEN event_type = 'view' AND COALESCE(source, 'website') != 'whatsapp' AND created_at >= ? THEN 1 ELSE 0 END) AS website_views_today,
        SUM(CASE WHEN event_type = 'view' AND source = 'whatsapp' AND created_at >= ? THEN 1 ELSE 0 END) AS whatsapp_views_today,
        COUNT(DISTINCT CASE WHEN event_type = 'view' AND created_at >= ? THEN visitor_id END) AS unique_visitors_today,
        SUM(CASE WHEN event_type = 'view' AND created_at >= ? THEN 1 ELSE 0 END) AS views_7d,
        SUM(CASE WHEN event_type = 'view' AND COALESCE(source, 'website') != 'whatsapp' AND created_at >= ? THEN 1 ELSE 0 END) AS website_views_7d,
        SUM(CASE WHEN event_type = 'view' AND source = 'whatsapp' AND created_at >= ? THEN 1 ELSE 0 END) AS whatsapp_views_7d,
        COUNT(DISTINCT CASE WHEN event_type = 'view' AND created_at >= ? THEN visitor_id END) AS unique_visitors_7d,
        SUM(CASE WHEN event_type = 'view' AND created_at >= ? THEN 1 ELSE 0 END) AS views_30d,
        SUM(CASE WHEN event_type = 'view' AND COALESCE(source, 'website') != 'whatsapp' AND created_at >= ? THEN 1 ELSE 0 END) AS website_views_30d,
        SUM(CASE WHEN event_type = 'view' AND source = 'whatsapp' AND created_at >= ? THEN 1 ELSE 0 END) AS whatsapp_views_30d,
        COUNT(DISTINCT CASE WHEN event_type = 'view' AND created_at >= ? THEN visitor_id END) AS unique_visitors_30d,
        SUM(CASE WHEN event_type = 'whatsapp_click' THEN 1 ELSE 0 END) AS whatsapp_clicks,
        SUM(CASE WHEN event_type = 'whatsapp_click' AND created_at >= ? THEN 1 ELSE 0 END) AS whatsapp_clicks_today,
        SUM(CASE WHEN event_type = 'whatsapp_click' AND created_at >= ? THEN 1 ELSE 0 END) AS whatsapp_clicks_7d,
        SUM(CASE WHEN event_type = 'whatsapp_click' AND created_at >= ? THEN 1 ELSE 0 END) AS whatsapp_clicks_30d,
        SUM(CASE WHEN event_type = 'phone_click' THEN 1 ELSE 0 END) AS phone_clicks,
        SUM(CASE WHEN event_type = 'phone_click' AND created_at >= ? THEN 1 ELSE 0 END) AS phone_clicks_today,
        SUM(CASE WHEN event_type = 'phone_click' AND created_at >= ? THEN 1 ELSE 0 END) AS phone_clicks_7d,
        SUM(CASE WHEN event_type = 'phone_click' AND created_at >= ? THEN 1 ELSE 0 END) AS phone_clicks_30d,
        SUM(CASE WHEN event_type = 'share' THEN 1 ELSE 0 END) AS shares,
        SUM(CASE WHEN event_type = 'share' AND created_at >= ? THEN 1 ELSE 0 END) AS shares_today,
        SUM(CASE WHEN event_type = 'share' AND created_at >= ? THEN 1 ELSE 0 END) AS shares_7d,
        SUM(CASE WHEN event_type = 'share' AND created_at >= ? THEN 1 ELSE 0 END) AS shares_30d
      FROM property_view_events
      WHERE listing_id IN (${idPlaceholders})
      GROUP BY listing_id
    `;

    const windowParams = [
      windows.todayStartUtc,
      windows.todayStartUtc,
      windows.todayStartUtc,
      windows.todayStartUtc,
      windows.last7dStartUtc,
      windows.last7dStartUtc,
      windows.last7dStartUtc,
      windows.last7dStartUtc,
      windows.last30dStartUtc,
      windows.last30dStartUtc,
      windows.last30dStartUtc,
      windows.last30dStartUtc,
      windows.todayStartUtc,
      windows.last7dStartUtc,
      windows.last30dStartUtc,
      windows.todayStartUtc,
      windows.last7dStartUtc,
      windows.last30dStartUtc,
      windows.todayStartUtc,
      windows.last7dStartUtc,
      windows.last30dStartUtc,
      ...listingIds,
    ];

    const perListingRows = await db.all<any>(perListingSql, windowParams);

    for (const r of perListingRows) {
      const m = metricsMap.get(Number(r.listing_id));
      if (!m) continue;
      m.totalViews = Number(r.total_views || 0);
      m.websiteViews = Number(r.website_views || 0);
      m.whatsappViews = Number(r.whatsapp_views || 0);
      m.uniqueVisitors = Number(r.unique_visitors || 0);
      m.viewsToday = Number(r.views_today || 0);
      m.websiteViewsToday = Number(r.website_views_today || 0);
      m.whatsappViewsToday = Number(r.whatsapp_views_today || 0);
      m.uniqueVisitorsToday = Number(r.unique_visitors_today || 0);
      m.views7d = Number(r.views_7d || 0);
      m.websiteViews7d = Number(r.website_views_7d || 0);
      m.whatsappViews7d = Number(r.whatsapp_views_7d || 0);
      m.uniqueVisitors7d = Number(r.unique_visitors_7d || 0);
      m.views30d = Number(r.views_30d || 0);
      m.websiteViews30d = Number(r.website_views_30d || 0);
      m.whatsappViews30d = Number(r.whatsapp_views_30d || 0);
      m.uniqueVisitors30d = Number(r.unique_visitors_30d || 0);
      m.whatsappClicks = Number(r.whatsapp_clicks || 0);
      m.whatsappClicksToday = Number(r.whatsapp_clicks_today || 0);
      m.whatsappClicks7d = Number(r.whatsapp_clicks_7d || 0);
      m.whatsappClicks30d = Number(r.whatsapp_clicks_30d || 0);
      m.phoneClicks = Number(r.phone_clicks || 0);
      m.phoneClicksToday = Number(r.phone_clicks_today || 0);
      m.phoneClicks7d = Number(r.phone_clicks_7d || 0);
      m.phoneClicks30d = Number(r.phone_clicks_30d || 0);
      m.shares = Number(r.shares || 0);
      m.sharesToday = Number(r.shares_today || 0);
      m.shares7d = Number(r.shares_7d || 0);
      m.shares30d = Number(r.shares_30d || 0);

      summary.totalViews += m.totalViews;
      summary.websiteViews += m.websiteViews;
      summary.whatsappViews += m.whatsappViews;
      summary.viewsToday += m.viewsToday;
      summary.websiteViewsToday += m.websiteViewsToday;
      summary.whatsappViewsToday += m.whatsappViewsToday;
      summary.views7d += m.views7d;
      summary.websiteViews7d += m.websiteViews7d;
      summary.whatsappViews7d += m.whatsappViews7d;
      summary.views30d += m.views30d;
      summary.websiteViews30d += m.websiteViews30d;
      summary.whatsappViews30d += m.whatsappViews30d;
      summary.whatsappClicks += m.whatsappClicks;
      summary.whatsappClicksToday += m.whatsappClicksToday;
      summary.whatsappClicks7d += m.whatsappClicks7d;
      summary.whatsappClicks30d += m.whatsappClicks30d;
      summary.phoneClicks += m.phoneClicks;
      summary.phoneClicksToday += m.phoneClicksToday;
      summary.phoneClicks7d += m.phoneClicks7d;
      summary.phoneClicks30d += m.phoneClicks30d;
      summary.shares += m.shares;
      summary.sharesToday += m.sharesToday;
      summary.shares7d += m.shares7d;
      summary.shares30d += m.shares30d;
    }

    // Portfolio-level distinct unique visitor counts across all owned listings
    const portfolioDistinct = await db.first<any>(
      `SELECT
         COUNT(DISTINCT CASE WHEN event_type = 'view' THEN visitor_id END) AS unique_visitors,
         COUNT(DISTINCT CASE WHEN event_type = 'view' AND created_at >= ? THEN visitor_id END) AS unique_visitors_today,
         COUNT(DISTINCT CASE WHEN event_type = 'view' AND created_at >= ? THEN visitor_id END) AS unique_visitors_7d,
         COUNT(DISTINCT CASE WHEN event_type = 'view' AND created_at >= ? THEN visitor_id END) AS unique_visitors_30d
       FROM property_view_events
       WHERE listing_id IN (${idPlaceholders})`,
      [windows.todayStartUtc, windows.last7dStartUtc, windows.last30dStartUtc, ...listingIds]
    );

    if (portfolioDistinct) {
      summary.uniqueVisitors = Number(portfolioDistinct.unique_visitors || 0);
      summary.uniqueVisitorsToday = Number(portfolioDistinct.unique_visitors_today || 0);
      summary.uniqueVisitors7d = Number(portfolioDistinct.unique_visitors_7d || 0);
      summary.uniqueVisitors30d = Number(portfolioDistinct.unique_visitors_30d || 0);
    }
  } catch (_) {
    // Gracefully return zero metrics if property_view_events is empty or unavailable
  }

  try {
    await ensureWhatsAppOutboundDispatchesTable(db);
    const idPlaceholders = listingIds.map(() => "?").join(", ");
    const dispatchRows = await db.all<any>(
      `SELECT
         listing_id,
         SUM(CASE WHEN delivery_status IN ('pending', 'sent') AND impression_recorded = 0 THEN 1 ELSE 0 END) AS pending_dispatches,
         SUM(CASE WHEN delivery_status = 'failed' THEN 1 ELSE 0 END) AS failed_dispatches
       FROM whatsapp_outbound_dispatches
       WHERE item_type = 'listing_card' AND listing_id IN (${idPlaceholders})
       GROUP BY listing_id`,
      listingIds
    );
    for (const r of dispatchRows) {
      const m = metricsMap.get(Number(r.listing_id));
      if (!m) continue;
      m.whatsappPendingDispatches = Number(r.pending_dispatches || 0);
      m.whatsappFailedDispatches = Number(r.failed_dispatches || 0);
      summary.whatsappPendingDispatches += m.whatsappPendingDispatches;
      summary.whatsappFailedDispatches += m.whatsappFailedDispatches;
    }
  } catch (_) {
    // Gracefully return zero dispatch counts if table is unavailable
  }

  return {
    timezone: "Africa/Harare",
    harareDate: windows.harareDate,
    summary,
    properties: listingIds.map((id) => metricsMap.get(id)!),
  };
}

/**
 * Public-safe aggregate total views per listing.
 * Never returns visitor_id, click logs, or private landlord metrics.
 */
export async function getPublicListingViewCounts(
  db: AnalyticsDbAdapter,
  listingIds?: number[]
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  try {
    if (Array.isArray(listingIds)) {
      const cleanIds = listingIds.filter((id) => Number.isInteger(id) && id > 0);
      if (cleanIds.length === 0) return counts;
      const placeholders = cleanIds.map(() => "?").join(", ");
      const rows = await db.all<{ listing_id: number; total_views: number }>(
        `SELECT listing_id, COUNT(*) AS total_views
         FROM property_view_events
         WHERE event_type = 'view' AND listing_id IN (${placeholders})
         GROUP BY listing_id`,
        cleanIds
      );
      for (const r of rows) {
        counts[String(r.listing_id)] = Number(r.total_views || 0);
      }
      return counts;
    }

    const rows = await db.all<{ listing_id: number; total_views: number }>(
      `SELECT listing_id, COUNT(*) AS total_views
       FROM property_view_events
       WHERE event_type = 'view'
       GROUP BY listing_id`
    );
    for (const r of rows) {
      counts[String(r.listing_id)] = Number(r.total_views || 0);
    }
  } catch (_) {
    // Return empty zero-default map if table does not exist yet
  }
  return counts;
}

/**
 * WhatsApp Analytics Command Parser & Verification Helpers
 */
export type WhatsAppAnalyticsCommand =
  | { kind: "PORTFOLIO_ALL" }
  | { kind: "TODAY" }
  | { kind: "WEEKLY" }
  | { kind: "MONTHLY" }
  | { kind: "PROPERTY"; listingId: number }
  | { kind: "PROPERTY_HELP" };

export function parseWhatsAppAnalyticsCommand(
  rawText: string,
  buttonPayload?: string | null
): WhatsAppAnalyticsCommand | null {
  const payload = String(buttonPayload || "").trim().toUpperCase();
  if (payload === "CMD_MY_STATS" || payload === "CMD_STATS") return { kind: "PORTFOLIO_ALL" };
  if (payload === "CMD_TODAY_STATS") return { kind: "TODAY" };
  if (payload === "CMD_WEEKLY_REPORT") return { kind: "WEEKLY" };
  if (payload === "CMD_MONTHLY_REPORT") return { kind: "MONTHLY" };
  if (payload.startsWith("CMD_PROPERTY_STATS_")) {
    const id = normalizeListingIdParam(payload.replace("CMD_PROPERTY_STATS_", ""));
    if (id) return { kind: "PROPERTY", listingId: id };
  }

  const clean = String(rawText || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!clean) return null;

  if (
    clean === "my stats" ||
    clean === "stats" ||
    clean === "analytics" ||
    clean === "my analytics" ||
    clean === "property report" ||
    clean === "my report"
  ) {
    return { kind: "PORTFOLIO_ALL" };
  }

  if (clean === "today stats" || clean === "today report" || clean === "daily stats" || clean === "daily report") {
    return { kind: "TODAY" };
  }

  if (clean === "weekly report" || clean === "weekly stats" || clean === "7 day report" || clean === "7 days stats") {
    return { kind: "WEEKLY" };
  }

  if (clean === "monthly report" || clean === "monthly stats" || clean === "30 day report" || clean === "30 days stats") {
    return { kind: "MONTHLY" };
  }

  if (clean === "property stats" || clean === "property report") {
    return { kind: "PROPERTY_HELP" };
  }

  const propMatch = clean.match(/^(?:property\s+stats|property\s+report|stats|analytics)\s+#?(\d+)$/);
  if (propMatch) {
    const id = normalizeListingIdParam(propMatch[1]);
    if (id) return { kind: "PROPERTY", listingId: id };
  }

  return null;
}

export interface VerifiedWhatsAppLandlord {
  authorized: boolean;
  landlordId?: number;
  name?: string;
  isAdmin?: boolean;
  verificationStatus?: string;
  reason?: "NOT_FOUND" | "UNVERIFIED_OR_UNLINKED" | "SUSPENDED";
}

export async function verifyWhatsAppAnalyticsLandlord(
  db: AnalyticsDbAdapter,
  rawPhone: string
): Promise<VerifiedWhatsAppLandlord> {
  const candidates = normalizePhoneCandidates(rawPhone);
  if (candidates.length === 0) {
    return { authorized: false, reason: "NOT_FOUND" };
  }

  const placeholders = candidates.map(() => "?").join(", ");
  const rows = await db.all<any>(
    `SELECT id, full_name, verification_status, account_pin FROM landlords WHERE id IN (${placeholders})`,
    candidates
  );

  if (!rows || rows.length === 0) {
    return { authorized: false, reason: "NOT_FOUND" };
  }

  let bestAuthorized: VerifiedWhatsAppLandlord | null = null;
  let hasSuspended = false;
  let fallbackUnauthorized: any = null;

  for (const row of rows) {
    const status = String(row.verification_status || "pending").toLowerCase().trim();
    const fullName = String(row.full_name || "");
    const isAdmin = status === "admin";

    if (status === "suspended" || status === "banned" || status === "removed") {
      hasSuspended = true;
      continue;
    }

    const hasPin = Boolean(row.account_pin && String(row.account_pin).trim().length > 0);
    const isVerifiedBadge = status === "verified" || status === "approved";

    if (isAdmin || isVerifiedBadge || hasPin) {
      const candidate: VerifiedWhatsAppLandlord = {
        authorized: true,
        landlordId: Number(row.id),
        name: fullName || "Landlord",
        isAdmin,
        verificationStatus: status,
      };
      if (isAdmin) {
        return candidate;
      }
      if (!bestAuthorized || isVerifiedBadge) {
        bestAuthorized = candidate;
      }
    } else if (!fallbackUnauthorized) {
      fallbackUnauthorized = row;
    }
  }

  if (bestAuthorized) {
    return bestAuthorized;
  }

  if (hasSuspended && !fallbackUnauthorized) {
    return { authorized: false, reason: "SUSPENDED" };
  }

  const fallback = fallbackUnauthorized || rows[0];
  return {
    authorized: false,
    landlordId: Number(fallback.id),
    name: String(fallback.full_name || ""),
    verificationStatus: String(fallback.verification_status || "pending").toLowerCase().trim(),
    reason: "UNVERIFIED_OR_UNLINKED",
  };
}

export function formatWhatsAppPropertyReport(
  prop: PropertyAnalyticsMetrics,
  focus: "ALL" | "TODAY" | "WEEKLY" | "MONTHLY" = "ALL"
): string {
  const header = `BUNKBY PROPERTY REPORT\n\nYour property: *${prop.title}* (#${prop.listingId})`;

  const todayBlock =
    `Today:\n` +
    `- Total Views: ${prop.viewsToday} (Web: ${prop.websiteViewsToday} | WhatsApp: ${prop.whatsappViewsToday})\n` +
    `- Unique visitors: ${prop.uniqueVisitorsToday}\n` +
    `- WhatsApp clicks: ${prop.whatsappClicksToday}\n` +
    `- Phone clicks: ${prop.phoneClicksToday}\n` +
    `- Shares: ${prop.sharesToday}`;

  const weeklyBlock =
    `Last 7 days:\n` +
    `- Total Views: ${prop.views7d} (Web: ${prop.websiteViews7d} | WhatsApp: ${prop.whatsappViews7d})\n` +
    `- Unique visitors: ${prop.uniqueVisitors7d}\n` +
    `- WhatsApp clicks: ${prop.whatsappClicks7d}\n` +
    `- Phone clicks: ${prop.phoneClicks7d}\n` +
    `- Shares: ${prop.shares7d}`;

  const monthlyBlock =
    `Last 30 days:\n` +
    `- Total Views: ${prop.views30d} (Web: ${prop.websiteViews30d} | WhatsApp: ${prop.whatsappViews30d})\n` +
    `- Unique visitors: ${prop.uniqueVisitors30d}\n` +
    `- WhatsApp clicks: ${prop.whatsappClicks30d}\n` +
    `- Phone clicks: ${prop.phoneClicks30d}\n` +
    `- Shares: ${prop.shares30d}`;

  const allTimeLine =
    `All-time total: ${prop.totalViews} views ` +
    `(Website: ${prop.websiteViews} | WhatsApp delivered: ${prop.whatsappViews} | ${prop.uniqueVisitors} unique visitors)\n` +
    `WhatsApp dispatches: ${prop.whatsappViews} delivered | ${prop.whatsappPendingDispatches} pending | ${prop.whatsappFailedDispatches} failed`;

  if (focus === "TODAY") {
    return `${header}\n\n${todayBlock}\n\n${allTimeLine}`;
  }
  if (focus === "WEEKLY") {
    return `${header}\n\n${weeklyBlock}\n\n${allTimeLine}`;
  }
  if (focus === "MONTHLY") {
    return `${header}\n\n${monthlyBlock}\n\n${allTimeLine}`;
  }

  return `${header}\n\n${todayBlock}\n\n${weeklyBlock}\n\n${monthlyBlock}\n\n${allTimeLine}`;
}

export function formatWhatsAppPortfolioReport(
  result: LandlordAnalyticsResult,
  focus: "ALL" | "TODAY" | "WEEKLY" | "MONTHLY" = "ALL"
): string {
  const { summary, properties } = result;
  if (properties.length === 0) {
    return (
      `BUNKBY PROPERTY REPORT\n\n` +
      `You currently have no listings under your account.\n` +
      `Reply *LIST* to publish a property on BunkBy.`
    );
  }

  if (properties.length === 1) {
    return formatWhatsAppPropertyReport(properties[0], focus);
  }

  const header = `BUNKBY PROPERTY REPORT\n\nPortfolio Overview (${summary.propertyCount} properties)`;

  const todayBlock =
    `Today:\n` +
    `- Total Views: ${summary.viewsToday} (Web: ${summary.websiteViewsToday} | WhatsApp: ${summary.whatsappViewsToday})\n` +
    `- Unique visitors: ${summary.uniqueVisitorsToday}\n` +
    `- WhatsApp clicks: ${summary.whatsappClicksToday}\n` +
    `- Phone clicks: ${summary.phoneClicksToday}\n` +
    `- Shares: ${summary.sharesToday}`;

  const weeklyBlock =
    `Last 7 days:\n` +
    `- Total Views: ${summary.views7d} (Web: ${summary.websiteViews7d} | WhatsApp: ${summary.whatsappViews7d})\n` +
    `- Unique visitors: ${summary.uniqueVisitors7d}\n` +
    `- WhatsApp clicks: ${summary.whatsappClicks7d}\n` +
    `- Phone clicks: ${summary.phoneClicks7d}\n` +
    `- Shares: ${summary.shares7d}`;

  const monthlyBlock =
    `Last 30 days:\n` +
    `- Total Views: ${summary.views30d} (Web: ${summary.websiteViews30d} | WhatsApp: ${summary.whatsappViews30d})\n` +
    `- Unique visitors: ${summary.uniqueVisitors30d}\n` +
    `- WhatsApp clicks: ${summary.whatsappClicks30d}\n` +
    `- Phone clicks: ${summary.phoneClicks30d}\n` +
    `- Shares: ${summary.shares30d}`;

  let propLines = `By property:\n`;
  for (const p of properties.slice(0, 8)) {
    const periodViews =
      focus === "TODAY" ? p.viewsToday : focus === "WEEKLY" ? p.views7d : focus === "MONTHLY" ? p.views30d : p.totalViews;
    const periodWeb =
      focus === "TODAY" ? p.websiteViewsToday : focus === "WEEKLY" ? p.websiteViews7d : focus === "MONTHLY" ? p.websiteViews30d : p.websiteViews;
    const periodWa =
      focus === "TODAY" ? p.whatsappViewsToday : focus === "WEEKLY" ? p.whatsappViews7d : focus === "MONTHLY" ? p.whatsappViews30d : p.whatsappViews;
    propLines += `- *#${p.listingId}* ${p.title}: ${periodViews} views (Web ${periodWeb} / WA ${periodWa}), ${p.whatsappClicks} WA clicks, ${p.phoneClicks} calls\n`;
  }
  propLines += `\nReply *PROPERTY STATS [ID]* (e.g. *PROPERTY STATS ${properties[0].listingId}*) for a single property breakdown.`;

  const dispatchLine = `WhatsApp dispatches: ${summary.whatsappViews} delivered | ${summary.whatsappPendingDispatches} pending | ${summary.whatsappFailedDispatches} failed`;

  if (focus === "TODAY") {
    return `${header}\n\n${todayBlock}\n\n${dispatchLine}\n\n${propLines}`;
  }
  if (focus === "WEEKLY") {
    return `${header}\n\n${weeklyBlock}\n\n${dispatchLine}\n\n${propLines}`;
  }
  if (focus === "MONTHLY") {
    return `${header}\n\n${monthlyBlock}\n\n${dispatchLine}\n\n${propLines}`;
  }

  return (
    `${header}\n\n${todayBlock}\n\n${weeklyBlock}\n\n${monthlyBlock}\n\n` +
    `All-time total: ${summary.totalViews} views (Website: ${summary.websiteViews} | WhatsApp delivered: ${summary.whatsappViews} | ${summary.uniqueVisitors} unique visitors)\n` +
    `${dispatchLine}\n\n${propLines}`
  );
}
