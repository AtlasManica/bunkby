/**
 * Shared BunkBy Property Analytics Engine
 * Compatible with Cloudflare D1 (Workers) and Node.js SQLite (better-sqlite3 adapter).
 * Uses Africa/Harare (UTC+02:00) calendar boundaries for daily/weekly/monthly reporting.
 */

export type PropertyEventType = "view" | "whatsapp_click" | "phone_click" | "share";

export const SUPPORTED_EVENT_TYPES: readonly PropertyEventType[] = [
  "view",
  "whatsapp_click",
  "phone_click",
  "share",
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
  uniqueVisitors: number;
  viewsToday: number;
  uniqueVisitorsToday: number;
  views7d: number;
  uniqueVisitors7d: number;
  views30d: number;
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
  uniqueVisitors: number;
  viewsToday: number;
  uniqueVisitorsToday: number;
  views7d: number;
  uniqueVisitors7d: number;
  views30d: number;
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
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await db.run(
      "CREATE INDEX IF NOT EXISTS idx_pve_listing_event ON property_view_events(listing_id, event_type, created_at)"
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
  listingId?: number;
}

export async function recordPropertyEvent(
  db: AnalyticsDbAdapter,
  params: {
    listingId: unknown;
    eventType: unknown;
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

  if (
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
      listingId,
    };
  }

  const listing = await db.first<{ id: number; verification_status?: string }>(
    "SELECT id, verification_status FROM listings WHERE id = ?",
    [listingId]
  );
  if (!listing) {
    return { recorded: false, notFound: true, listingId, eventType: eventTypeRaw };
  }

  const status = String(listing.verification_status || "Active");
  if (status === "Hidden" || status === "Removed") {
    return {
      recorded: false,
      skippedReason: "listing_unavailable",
      listingId,
      eventType: eventTypeRaw,
    };
  }

  await ensurePropertyViewEventsTable(db);

  const visitorId = await resolveAnonymousVisitorId(
    params.visitorId,
    params.fallbackEntropy || `${listingId}:${params.userAgent || "unknown"}`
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
      };
    }
  }

  await db.run(
    `INSERT INTO property_view_events (listing_id, visitor_id, event_type, created_at)
     VALUES (?, ?, ?, ?)`,
    [listingId, visitorId, eventTypeRaw, windows.nowUtc]
  );

  return {
    recorded: true,
    listingId,
    eventType: eventTypeRaw,
  };
}

function createZeroPropertyMetrics(listing: any): PropertyAnalyticsMetrics {
  return {
    listingId: Number(listing.id),
    title: String(listing.business_name || listing.title || `Listing #${listing.id}`),
    suburb: String(listing.suburb || ""),
    city: String(listing.city || ""),
    status: String(listing.verification_status || "Active"),
    totalViews: 0,
    uniqueVisitors: 0,
    viewsToday: 0,
    uniqueVisitorsToday: 0,
    views7d: 0,
    uniqueVisitors7d: 0,
    views30d: 0,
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
    uniqueVisitors: 0,
    viewsToday: 0,
    uniqueVisitorsToday: 0,
    views7d: 0,
    uniqueVisitors7d: 0,
    views30d: 0,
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
    const idPlaceholders = listingIds.map(() => "?").join(", ");
    const perListingSql = `
      SELECT
        listing_id,
        SUM(CASE WHEN event_type = 'view' THEN 1 ELSE 0 END) AS total_views,
        COUNT(DISTINCT CASE WHEN event_type = 'view' THEN visitor_id END) AS unique_visitors,
        SUM(CASE WHEN event_type = 'view' AND created_at >= ? THEN 1 ELSE 0 END) AS views_today,
        COUNT(DISTINCT CASE WHEN event_type = 'view' AND created_at >= ? THEN visitor_id END) AS unique_visitors_today,
        SUM(CASE WHEN event_type = 'view' AND created_at >= ? THEN 1 ELSE 0 END) AS views_7d,
        COUNT(DISTINCT CASE WHEN event_type = 'view' AND created_at >= ? THEN visitor_id END) AS unique_visitors_7d,
        SUM(CASE WHEN event_type = 'view' AND created_at >= ? THEN 1 ELSE 0 END) AS views_30d,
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
      windows.last7dStartUtc,
      windows.last7dStartUtc,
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
      m.uniqueVisitors = Number(r.unique_visitors || 0);
      m.viewsToday = Number(r.views_today || 0);
      m.uniqueVisitorsToday = Number(r.unique_visitors_today || 0);
      m.views7d = Number(r.views_7d || 0);
      m.uniqueVisitors7d = Number(r.unique_visitors_7d || 0);
      m.views30d = Number(r.views_30d || 0);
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
      summary.viewsToday += m.viewsToday;
      summary.views7d += m.views7d;
      summary.views30d += m.views30d;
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

  const propMatch = clean.match(/^(?:property\s+stats|property\s+report|stats|analytics|report)\s+#?(\d+)$/);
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
    `- Views: ${prop.viewsToday}\n` +
    `- Unique visitors: ${prop.uniqueVisitorsToday}\n` +
    `- WhatsApp clicks: ${prop.whatsappClicksToday}\n` +
    `- Phone clicks: ${prop.phoneClicksToday}\n` +
    `- Shares: ${prop.sharesToday}`;

  const weeklyBlock =
    `Last 7 days:\n` +
    `- Views: ${prop.views7d}\n` +
    `- Unique visitors: ${prop.uniqueVisitors7d}\n` +
    `- WhatsApp clicks: ${prop.whatsappClicks7d}\n` +
    `- Phone clicks: ${prop.phoneClicks7d}\n` +
    `- Shares: ${prop.shares7d}`;

  const monthlyBlock =
    `Last 30 days:\n` +
    `- Views: ${prop.views30d}\n` +
    `- Unique visitors: ${prop.uniqueVisitors30d}\n` +
    `- WhatsApp clicks: ${prop.whatsappClicks30d}\n` +
    `- Phone clicks: ${prop.phoneClicks30d}\n` +
    `- Shares: ${prop.shares30d}`;

  const allTimeLine = `All-time total: ${prop.totalViews} views (${prop.uniqueVisitors} unique visitors)`;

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
    `- Views: ${summary.viewsToday}\n` +
    `- Unique visitors: ${summary.uniqueVisitorsToday}\n` +
    `- WhatsApp clicks: ${summary.whatsappClicksToday}\n` +
    `- Phone clicks: ${summary.phoneClicksToday}\n` +
    `- Shares: ${summary.sharesToday}`;

  const weeklyBlock =
    `Last 7 days:\n` +
    `- Views: ${summary.views7d}\n` +
    `- Unique visitors: ${summary.uniqueVisitors7d}\n` +
    `- WhatsApp clicks: ${summary.whatsappClicks7d}\n` +
    `- Phone clicks: ${summary.phoneClicks7d}\n` +
    `- Shares: ${summary.shares7d}`;

  const monthlyBlock =
    `Last 30 days:\n` +
    `- Views: ${summary.views30d}\n` +
    `- Unique visitors: ${summary.uniqueVisitors30d}\n` +
    `- WhatsApp clicks: ${summary.whatsappClicks30d}\n` +
    `- Phone clicks: ${summary.phoneClicks30d}\n` +
    `- Shares: ${summary.shares30d}`;

  let propLines = `By property:\n`;
  for (const p of properties.slice(0, 8)) {
    const periodViews =
      focus === "TODAY" ? p.viewsToday : focus === "WEEKLY" ? p.views7d : focus === "MONTHLY" ? p.views30d : p.totalViews;
    propLines += `- *#${p.listingId}* ${p.title}: ${periodViews} views, ${p.whatsappClicks} WA, ${p.phoneClicks} calls\n`;
  }
  propLines += `\nReply *PROPERTY STATS [ID]* (e.g. *PROPERTY STATS ${properties[0].listingId}*) for a single property breakdown.`;

  if (focus === "TODAY") {
    return `${header}\n\n${todayBlock}\n\n${propLines}`;
  }
  if (focus === "WEEKLY") {
    return `${header}\n\n${weeklyBlock}\n\n${propLines}`;
  }
  if (focus === "MONTHLY") {
    return `${header}\n\n${monthlyBlock}\n\n${propLines}`;
  }

  return (
    `${header}\n\n${todayBlock}\n\n${weeklyBlock}\n\n${monthlyBlock}\n\n` +
    `All-time total: ${summary.totalViews} views (${summary.uniqueVisitors} unique visitors)\n\n${propLines}`
  );
}
