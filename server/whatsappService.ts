import type { Database } from "better-sqlite3";
import type { MetaWebhookStatusEvent } from "../shared/analytics";
import {
  DEFAULT_WHATSAPP_SEARCH_PAGE_SIZE,
  executeHardenedListingSearch,
  NormalizedRentCycle,
  parseNaturalLanguageSearchQuery,
  publicActiveListingSqlWhere,
  UnifiedSearchFilters,
} from "../shared/listingSearch";

export interface WhatsAppMessagePayload {
  messaging_product: "whatsapp";
  recipient_type: "individual";
  to: string;
  type: "text" | "image" | "interactive";
  text?: {
    preview_url?: boolean;
    body: string;
  };
  image?: {
    link?: string;
    id?: string;
    caption?: string;
  };
  interactive?: {
    type: "button" | "list";
    header?: {
      type: "text" | "image";
      text?: string;
      image?: { link: string };
    };
    body: {
      text: string;
    };
    footer?: {
      text: string;
    };
    action: {
      button?: string;
      buttons?: Array<{
        type: "reply";
        reply: {
          id: string;
          title: string;
        };
      }>;
      sections?: Array<{
        title: string;
        rows: Array<{
          id: string;
          title: string;
          description?: string;
        }>;
      }>;
    };
  };
}

export interface ParsedWhatsAppInput {
  phone: string;
  name?: string;
  messageId?: string;
  type: "text" | "interactive" | "image" | "button" | "unknown";
  text: string;
  buttonPayload?: string;
  mediaId?: string;
  mimeType?: string;
  isStatusUpdate?: boolean;
  statuses?: MetaWebhookStatusEvent[];
}

export const SEARCH_PAGE_SIZE = DEFAULT_WHATSAPP_SEARCH_PAGE_SIZE;

export interface SearchFilters {
  category?: "residential" | "hospitality" | "commercial" | "student" | "all";
  city?: string;
  citySlug?: string;
  suburb?: string;
  suburbSlug?: string;
  inferredParentCity?: string;
  provinceSlug?: string;
  propertyType?: string;
  minPrice?: number;
  maxPrice?: number;
  priceCycle?: NormalizedRentCycle;
  amenities?: string[];
  keywords?: string[];
  rawQuery?: string;
  cleanLocationQuery?: string;
  offset?: number;
  cursorTier?: number;
  cursorIsPremium?: number;
  cursorCreatedAt?: string;
  cursorId?: number;
  excludeIds?: number[];
}

export interface PaginatedSearchResult {
  results: any[];
  totalMatching: number;
  nextCursor: {
    tier: number;
    is_premium: number;
    created_at: string;
    id: number;
  } | null;
  hasMore: boolean;
  usedCityFallback?: boolean;
  fallbackCityName?: string;
}

/**
 * Parses incoming Meta WhatsApp Cloud API webhook request bodies
 * as well as legacy/custom JSON payloads.
 */
export function parseIncomingWhatsAppWebhook(
  body: any,
  options?: { strictMetaOnly?: boolean }
): ParsedWhatsAppInput | null {
  if (!body) return null;

  // Meta Cloud API structure: entry[].changes[].value
  if (body.entry && Array.isArray(body.entry)) {
    const collectedStatuses: MetaWebhookStatusEvent[] = [];
    for (const entryItem of body.entry) {
      if (!Array.isArray(entryItem?.changes)) continue;
      for (const ch of entryItem.changes) {
        const val = ch?.value;
        if (val?.statuses && Array.isArray(val.statuses)) {
          for (const st of val.statuses) {
            if (!st) continue;
            const errObj = Array.isArray(st.errors) ? st.errors[0] : undefined;
            const errDetail = errObj
              ? `Meta Code ${errObj.code || "ERR"}: ${errObj.title || errObj.message || "Delivery failed"}`
              : undefined;
            collectedStatuses.push({
              messageId: String(st.id || "").trim(),
              status: String(st.status || "").trim(),
              recipientId: st.recipient_id ? String(st.recipient_id).trim() : "",
              timestamp: st.timestamp ? String(st.timestamp) : undefined,
              errorDetail: errDetail,
            });
          }
        }
      }
    }

    if (collectedStatuses.length > 0) {
      return {
        phone: collectedStatuses[0].recipientId || "",
        type: "unknown",
        text: "",
        isStatusUpdate: true,
        statuses: collectedStatuses,
      };
    }

    const change = body.entry[0]?.changes?.[0]?.value;
    if (!change) return null;

    const contact = change.contacts?.[0];
    const message = change.messages?.[0];

    if (!message) return null;

    const senderPhone = message.from || contact?.wa_id || "";
    const senderName = contact?.profile?.name || "BunkBy User";
    const messageType = message.type || "text";

    let textContent = "";
    let buttonPayload: string | undefined;
    let mediaId: string | undefined;
    let mimeType: string | undefined;

    if (messageType === "text") {
      textContent = message.text?.body || "";
    } else if (messageType === "interactive") {
      const interactive = message.interactive;
      if (interactive?.type === "button_reply") {
        buttonPayload = interactive.button_reply?.id;
        textContent = interactive.button_reply?.title || "";
      } else if (interactive?.type === "list_reply") {
        buttonPayload = interactive.list_reply?.id;
        textContent = interactive.list_reply?.title || "";
      }
    } else if (messageType === "button") {
      buttonPayload = message.button?.payload;
      textContent = message.button?.text || "";
    } else if (messageType === "image") {
      mediaId = message.image?.id;
      mimeType = message.image?.mime_type;
      textContent = message.image?.caption || "";
    }

    return {
      phone: senderPhone.replace(/^whatsapp:/i, "").trim(),
      name: senderName,
      messageId: message.id,
      type: messageType,
      text: (textContent || buttonPayload || "").trim(),
      buttonPayload,
      mediaId,
      mimeType,
      isStatusUpdate: false
    };
  }

  if (options?.strictMetaOnly) {
    return null;
  }

  // Fallback for local dev / simulator payloads: { phone, text }
  const rawPhone = body.phone || body.from || body.phoneNumber || body.phone_number || body.From || "";
  const rawText = body.text || body.message || body.body || body.Body || "";

  if (rawPhone) {
    return {
      phone: String(rawPhone).replace(/^whatsapp:/i, "").trim(),
      name: body.name || "BunkBy User",
      type: "text",
      text: String(rawText).trim(),
      isStatusUpdate: false
    };
  }

  return null;
}

export function parseNaturalLanguageQuery(query: string): SearchFilters {
  return parseNaturalLanguageSearchQuery(query);
}

/**
 * Hardened database-backed paginated search returning at most `SEARCH_PAGE_SIZE` (5) listings per call.
 * Enforces mandatory Active/verified + non-expired eligibility, rent-cycle-aware budget matching,
 * suburb-prioritized location hierarchy without parent-city bleed, and deterministic UTC + id DESC ordering.
 */
export function searchListingsPaginated(
  db: Database,
  filters: SearchFilters,
  pageSize = SEARCH_PAGE_SIZE,
  options?: { allowCityFallbackOnEmptySuburb?: boolean; nowMs?: number }
): PaginatedSearchResult {
  const safeLimit = Math.max(1, Math.min(pageSize, SEARCH_PAGE_SIZE));

  try {
    const rawRows = db
      .prepare(
        `
      SELECT
        listings.*,
        landlords.full_name as landlord_name,
        landlords.verification_status as landlordVerificationStatus
      FROM listings
      LEFT JOIN landlords ON listings.landlord_id = landlords.id
      WHERE ${publicActiveListingSqlWhere("listings")}
      ORDER BY listings.created_at DESC, listings.id DESC
    `
      )
      .all() as any[];

    const unifiedFilters: UnifiedSearchFilters = {
      ...filters,
      cursorTier: filters.cursorTier ?? (filters.cursorIsPremium ? Number(filters.cursorIsPremium) : undefined),
    };

    const res = executeHardenedListingSearch(rawRows, unifiedFilters, {
      pageSize: safeLimit,
      nowMs: options?.nowMs,
      allowCityFallbackOnEmptySuburb: options?.allowCityFallbackOnEmptySuburb ?? true,
    });

    return {
      results: res.results,
      totalMatching: res.totalMatching,
      nextCursor: res.nextCursor
        ? {
            tier: res.nextCursor.tier,
            is_premium: res.nextCursor.tier,
            created_at: res.nextCursor.created_at,
            id: res.nextCursor.id,
          }
        : null,
      hasMore: res.hasMore,
      usedCityFallback: res.usedCityFallback,
      fallbackCityName: res.fallbackCityName,
    };
  } catch (err) {
    console.error("Error executing searchListingsPaginated:", err);
    return { results: [], totalMatching: 0, nextCursor: null, hasMore: false };
  }
}

/**
 * Queries the real SQLite database using extracted filters (capped at pageSize, default 5)
 */
export function searchListings(db: Database, filters: SearchFilters, limit = SEARCH_PAGE_SIZE): any[] {
  return searchListingsPaginated(db, filters, limit).results;
}

/**
 * Encodes pagination state safely into `PAGE_{offset}_{cat}:{subtype}_{query}` (<= 256 chars for Meta buttons)
 * preserving spaces and multi-word locations like "Mount Pleasant".
 */
export function encodeSearchPaginationId(
  offset: number,
  category?: string,
  propertyType?: string,
  query?: string
): string {
  const baseCat = (category || "all").toLowerCase().slice(0, 12);
  const cleanSub = (propertyType || "").replace(/[_:]/g, " ").trim().slice(0, 24);
  const catToken = cleanSub ? `${baseCat}:${cleanSub}` : baseCat;
  const cleanQ = (query || "").trim().replace(/\s+/g, " ").slice(0, 80);
  const encodedQ = cleanQ ? encodeURIComponent(cleanQ).replace(/_/g, "%5F") : "";
  const id = `PAGE_${Math.max(0, Math.floor(offset))}_${catToken}_${encodedQ}`;
  return id.slice(0, 256);
}

/**
 * Parses `PAGE_{offset}_{cat}:{subtype}_{query}` payloads losslessly.
 */
export function parseSearchPaginationId(payload: string): {
  offset: number;
  category: string;
  propertyType: string;
  query: string;
} | null {
  if (!payload || !payload.startsWith("PAGE_")) return null;
  const parts = payload.split("_");
  const offset = Math.max(0, parseInt(parts[1] || "0", 10) || 0);
  const catRaw = parts[2] || "";
  const colonIdx = catRaw.indexOf(":");
  const candCat = (colonIdx >= 0 ? catRaw.slice(0, colonIdx) : catRaw).toLowerCase();
  const candSub = colonIdx >= 0 ? catRaw.slice(colonIdx + 1) : "";

  const knownCats = ["residential", "hospitality", "commercial", "student", "all"];
  if (knownCats.includes(candCat)) {
    const rawQ = parts.slice(3).join("_");
    let query = rawQ;
    try {
      query = decodeURIComponent(rawQ);
    } catch (_) {}
    return {
      offset,
      category: candCat === "all" ? "" : candCat,
      propertyType: candSub,
      query: query.trim()
    };
  }

  const rawLegacyQ = parts.slice(2).join("_");
  let legacyQuery = rawLegacyQ;
  try {
    legacyQuery = decodeURIComponent(rawLegacyQ);
  } catch (_) {}
  return {
    offset,
    category: "",
    propertyType: "",
    query: legacyQuery.trim()
  };
}

/**
 * Resolves the public image URL for a listing photograph.
 * Handles HTTP/HTTPS URLs as well as base64 images served via /api/listings/:id/photo
 */
/**
 * Checks whether an image URL or data URI represents a branding logo, company watermark,
 * icon, or non-photographic graphic placeholder rather than an authentic room/property photo.
 * Note: Never use generic standard JFIF/EXIF headers (like standard /9j/4AAQSkZJRg...) which
 * are shared by millions of legitimate camera photographs.
 */
export function isBrandingOrLogoImage(rawImage: string): boolean {
  if (!rawImage) return false;
  const trimmed = rawImage.trim();
  const lower = trimmed.toLowerCase();

  // 1. Explicit company/branding asset paths, filenames, and URL keywords
  if (
    lower.includes("logo") ||
    lower.includes("bunkby-logo") ||
    lower.includes("bunkbylogo") ||
    lower.includes("watermark") ||
    lower.includes("favicon") ||
    lower.includes("brand-mark")
  ) {
    return true;
  }

  // 2. Exact match check for known static placeholder/branding assets in D1:
  // Listing #4's specific branding placeholder graphic (exact byte length: 114,275 bytes, base64 length: 152,368 chars, sha256: fba8ec567cb5f69b...)
  // Listing #4's specific graphic placeholder (SHA256: fba8ec567cb5f69b..., length: 152391 chars, ends with repetitive pattern)
  if (
    lower.includes("fba8ec567cb5f69b") ||
    (trimmed.length === 152391 && (trimmed.includes("AIiIAiIgCIiAIiIAiIg") || trimmed.includes("IiIAiIgCIiAIiIAiIg"))) ||
    trimmed.endsWith("IiIAiIgCIiAIiIAiIgCIiAIiIAiIgCIiA/9k=") ||
    trimmed.endsWith("AIiIAiIgCIiAIiIAiIgCIiAIiIAiIgCIiA/9k=")
  ) {
    return true;
  }

  return false;
}

export function resolvePublicOrigin(baseUrl?: string): string {
  const fallback = "https://bunkby.com";
  if (!baseUrl) return fallback;
  try {
    const u = new URL(baseUrl);
    if (u.hostname && u.hostname !== "localhost" && u.hostname !== "127.0.0.1") {
      return `https://${u.host}`.replace(/\/+$/, "");
    }
  } catch (_) {}
  return fallback;
}

export function extractValidListingImages(rawImage: unknown): string[] {
  if (!rawImage || typeof rawImage !== "string") return [];
  const raw = rawImage.trim();
  if (!raw) return [];

  let candidates: string[] = [];
  if (raw.startsWith("[")) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        candidates = parsed.map((item: any) => String(item || "").trim()).filter(Boolean);
      }
    } catch (_) {
      candidates = [raw];
    }
  } else {
    candidates = [raw];
  }

  return candidates.filter((img) => Boolean(img) && !isBrandingOrLogoImage(img));
}

export function getListingPhotoUrl(listing: any, baseUrl: string): string | null {
  if (!listing) return null;

  const validPhotos = extractValidListingImages(listing.image_url);
  const raw = validPhotos[0] || "";
  if (!raw) return null;

  const publicOrigin = resolvePublicOrigin(baseUrl);

  // If it is already a public HTTP/HTTPS URL, use it directly (upgrade bunkby.com HTTP to HTTPS)
  if (raw.startsWith("https://")) {
    return raw;
  }
  if (raw.startsWith("http://")) {
    try {
      const u = new URL(raw);
      if (u.hostname === "bunkby.com" || u.hostname.endsWith(".bunkby.com")) {
        return `https://${u.host}${u.pathname}${u.search}`;
      }
    } catch (_) {}
    return raw;
  }

  // If it's a data URI, point to our public HTTPS photo endpoint with .jpg suffix
  if (raw.startsWith("data:") && listing.id !== undefined && listing.id !== null) {
    return `${publicOrigin}/api/rooms/${encodeURIComponent(String(listing.id))}/photo.jpg`;
  }

  // If it's a relative asset path, resolve against public HTTPS origin
  if (raw.startsWith("/")) {
    return `${publicOrigin}${raw}`;
  }

  return null;
}

/**
 * Builds Meta WhatsApp Cloud API Outbound Message Payloads
 */
export function createTextMessage(to: string, text: string, previewUrl = false): WhatsAppMessagePayload {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: to.replace(/\D/g, ""),
    type: "text",
    text: {
      body: text,
      preview_url: previewUrl
    }
  };
}

export function createImageMessage(to: string, imageUrl: string, caption?: string): WhatsAppMessagePayload {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: to.replace(/\D/g, ""),
    type: "image",
    image: {
      link: imageUrl,
      caption: caption || ""
    }
  };
}

export function createButtonMessage(
  to: string,
  bodyText: string,
  buttons: Array<{ id: string; title: string }>,
  headerText?: string,
  footerText?: string
): WhatsAppMessagePayload {
  // WhatsApp Meta Cloud API restricts quick reply buttons to at most 3
  const safeButtons = buttons.slice(0, 3).map(b => ({
    type: "reply" as const,
    reply: {
      id: b.id.slice(0, 256),
      title: b.title.slice(0, 20) // Meta max 20 chars
    }
  }));

  const payload: WhatsAppMessagePayload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: to.replace(/\D/g, ""),
    type: "interactive",
    interactive: {
      type: "button",
      body: {
        text: bodyText
      },
      action: {
        buttons: safeButtons
      }
    }
  };

  if (headerText && payload.interactive) {
    payload.interactive.header = {
      type: "text",
      text: headerText
    };
  }

  if (footerText && payload.interactive) {
    payload.interactive.footer = {
      text: footerText
    };
  }

  return payload;
}

export function createListMessage(
  to: string,
  headerText: string,
  bodyText: string,
  buttonText: string,
  sections: Array<{ title: string; rows: Array<{ id: string; title: string; description?: string }> }>,
  footerText?: string
): WhatsAppMessagePayload {
  const payload: WhatsAppMessagePayload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: to.replace(/\D/g, ""),
    type: "interactive",
    interactive: {
      type: "list",
      header: {
        type: "text",
        text: headerText
      },
      body: {
        text: bodyText
      },
      action: {
        button: buttonText.slice(0, 20),
        sections: sections.map(s => ({
          title: s.title.slice(0, 24),
          rows: s.rows.slice(0, 10).map(r => ({
            id: r.id.slice(0, 200),
            title: r.title.slice(0, 24),
            description: r.description ? r.description.slice(0, 72) : undefined
          }))
        }))
      }
    }
  };

  if (footerText && payload.interactive) {
    payload.interactive.footer = {
      text: footerText
    };
  }

  return payload;
}

/**
 * Builds a WhatsApp Listing Card with real photograph and formatted caption
 */
export function buildListingCard(
  listing: any,
  baseUrl: string,
  toPhone: string,
  resultNumber?: number
): WhatsAppMessagePayload {
  const isHospitality = listing.category === "hospitality" || [
    "Lodge / Guesthouse", "Hotel", "Lodge", "Guesthouse", "Guest House", "Bed & Breakfast"
  ].includes(listing.property_type);
  const isCommercial = listing.category === "commercial" || [
    "Commercial", "Shop", "Warehouse", "Table", "Office"
  ].includes(listing.property_type);
  const isStudent = listing.category === "student" || [
    "Student Hostel", "Boarding House", "Single Student Room", "Shared Student Room"
  ].includes(listing.property_type) || listing.tenant_type === "Student";

  const cycle = listing.rent_cycle || (isHospitality ? "Night" : isStudent ? "Semester" : "Month");
  const validPhotos = extractValidListingImages(listing.image_url);
  const photoUrl = getListingPhotoUrl(listing, baseUrl);
  const publicOrigin = resolvePublicOrigin(baseUrl);
  const listingUrl = `${publicOrigin}/listing/${encodeURIComponent(String(listing.id))}`;
  const numPrefix = resultNumber ? `${resultNumber}. ` : "";

  const rawDigits = String(listing.contact_phone || "").replace(/\D/g, "");
  let displayPhone = listing.contact_phone || "Contact on BunkBy";
  let waDigits = rawDigits;
  if (rawDigits.startsWith("263")) {
    displayPhone = `+${rawDigits}`;
    waDigits = rawDigits;
  } else if (rawDigits.startsWith("0") && rawDigits.length >= 9) {
    displayPhone = `+263${rawDigits.slice(1)}`;
    waDigits = `263${rawDigits.slice(1)}`;
  } else if (rawDigits.length === 9) {
    displayPhone = `+263${rawDigits}`;
    waDigits = `263${rawDigits}`;
  } else if (rawDigits.length > 0 && !displayPhone.startsWith("+")) {
    displayPhone = `+${rawDigits}`;
  }
  const waContactLink = waDigits ? `https://wa.me/${waDigits}` : null;

  let headerText = "";
  if (isHospitality) {
    headerText += `🏨 *${numPrefix}${listing.business_name || listing.title}*\n`;
    if (listing.business_name && listing.title && listing.business_name !== listing.title) {
      headerText += `"${listing.title}"\n`;
    }
    headerText += `✨ *${listing.property_type || "Hospitality & Guest Stay"}*\n\n`;
  } else if (isCommercial) {
    headerText += `🏢 *${numPrefix}${listing.title}*\n`;
    headerText += `🏷️ *${listing.property_type || "Commercial Property"}*\n\n`;
  } else if (isStudent) {
    headerText += `🎓 *${numPrefix}${listing.title}*\n`;
    headerText += `🏷️ *${listing.property_type || "Student Accommodation"}*\n\n`;
  } else {
    headerText += `🏠 *${numPrefix}${listing.title}*\n`;
    headerText += `🏷️ *${listing.property_type || "Residential Rental"}*\n\n`;
  }

  headerText += `📍 *Location:* ${listing.suburb}, ${listing.city || "Harare"}`;
  if (listing.landmark) {
    headerText += ` (${String(listing.landmark).slice(0, 70)})`;
  }
  headerText += `\n`;

  headerText += `💰 *Rate:* $${listing.price} / ${cycle}`;
  if (!isHospitality && listing.deposit !== undefined && listing.deposit !== null) {
    headerText += ` (Deposit: $${listing.deposit})`;
  }
  headerText += `\n`;

  if (listing.tenant_type && !isHospitality) {
    headerText += `👤 *Seeking:* ${listing.tenant_type}\n`;
  }

  const amenitiesArr: string[] = Array.isArray(listing.amenities)
    ? listing.amenities
    : (() => {
        try { return JSON.parse(listing.amenities || "[]"); } catch { return []; }
      })();

  let extraSection = "";
  if (amenitiesArr.length > 0) {
    extraSection += `\n✨ *Key Amenities:*\n`;
    for (const am of amenitiesArr.slice(0, 4)) {
      extraSection += `• ${am}\n`;
    }
  }
  if (listing.description) {
    const cleanDesc = String(listing.description).trim().replace(/\s+/g, " ");
    if (cleanDesc) {
      extraSection += `\n📝 ${cleanDesc.slice(0, 140)}${cleanDesc.length > 140 ? "..." : ""}\n`;
    }
  }

  let footerText = `\n📞 *Direct Host/Landlord:* ${displayPhone}\n`;
  if (waContactLink) {
    footerText += `💬 *Chat directly:* ${waContactLink}\n`;
  }
  if (validPhotos.length > 1) {
    footerText += `📸 *Gallery:* ${validPhotos.length} photos available (reply *photos ${listing.id}* to view all here!)\n`;
  }
  footerText += `🔗 *Full Gallery & Details:* ${listingUrl}\n`;
  footerText += `🚩 *Report issue:* Reply *REPORT ${listing.id}*`;

  let caption = `${headerText}${extraSection}${footerText}`;
  if (photoUrl && caption.length > 1020) {
    caption = `${headerText}${footerText}`;
    if (caption.length > 1020) {
      const maxHeaderLen = Math.max(80, 1020 - footerText.length - 4);
      caption = `${headerText.slice(0, maxHeaderLen)}...\n${footerText}`;
    }
  }

  // If a real photo exists, send as an image message with caption
  if (photoUrl) {
    return createImageMessage(toPhone, photoUrl, caption);
  }

  // Fallback to text message if listing genuinely has no photograph
  return createTextMessage(toPhone, caption, true);
}

/**
 * Builds a concise WhatsApp Search Result Card (no bulky descriptions or image uploads).
 * Users can open the direct link for full website details & photo gallery, or reply `photos <id>`.
 */
export function buildConciseSearchCard(
  listing: any,
  baseUrl: string,
  toPhone: string,
  resultNumber?: number
): WhatsAppMessagePayload {
  const isHospitality = listing.category === "hospitality" || [
    "Lodge / Guesthouse", "Hotel", "Lodge", "Guesthouse", "Guest House", "Bed & Breakfast"
  ].includes(listing.property_type);
  const isCommercial = listing.category === "commercial" || [
    "Commercial", "Shop", "Warehouse", "Table", "Office"
  ].includes(listing.property_type);
  const isStudent = listing.category === "student" || [
    "Student Hostel", "Boarding House", "Single Student Room", "Shared Student Room"
  ].includes(listing.property_type) || listing.tenant_type === "Student";

  const icon = isHospitality ? "🏨" : isCommercial ? "🏢" : isStudent ? "🎓" : "🏠";
  const defaultType = isHospitality ? "Hospitality Stay" : isCommercial ? "Commercial Space" : isStudent ? "Student Accommodation" : "Residential Rental";
  const cycle = listing.rent_cycle || (isHospitality ? "Night" : isStudent ? "Semester" : "Month");
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const listingUrl = `${cleanBase}/?listing=${listing.id}`;

  const titleText = String(isHospitality ? (listing.business_name || listing.title) : listing.title || "Property Listing").slice(0, 72);
  const numPrefix = resultNumber ? `${resultNumber}. ` : "";

  const amenitiesArr: string[] = Array.isArray(listing.amenities)
    ? listing.amenities
    : (() => {
        try { return JSON.parse(listing.amenities || "[]"); } catch { return []; }
      })();
  const summaryParts: string[] = [];
  if (listing.landmark) summaryParts.push(String(listing.landmark).slice(0, 45));
  if (amenitiesArr.length > 0) summaryParts.push(amenitiesArr.slice(0, 3).join(", "));
  const summaryLine = summaryParts.length > 0 ? summaryParts.join(" · ") : `${listing.property_type || defaultType} in ${listing.suburb}`;

  const rawDigits = String(listing.contact_phone || "").replace(/\D/g, "");
  const displayPhone = rawDigits.startsWith("263")
    ? `+${rawDigits}`
    : rawDigits.startsWith("0") && rawDigits.length >= 9
    ? `+263${rawDigits.slice(1)}`
    : (listing.contact_phone || "See link");

  const cardText =
    `${icon} *${numPrefix}${titleText}*\n` +
    `🏷️ ${listing.property_type || defaultType} • 📍 ${listing.suburb}, ${listing.city || "Harare"}\n` +
    `💰 *$${listing.price} / ${cycle}*\n` +
    `✨ ${summaryLine}\n` +
    `📞 ${displayPhone} • 🔗 ${listingUrl}`;

  return createTextMessage(toPhone, cardText, false);
}

async function uploadMediaUrlOrDataToMeta(
  source: string,
  token: string,
  phoneId: string
): Promise<string | null> {
  if (!source || !token || !phoneId) return null;
  try {
    let fileBlob: Blob | null = null;
    let mimeType = "image/jpeg";
    const normalized = source.trim();

    if (normalized.startsWith("data:")) {
      const match = normalized.match(/^data:([a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+)(?:;[a-zA-Z0-9=_-]+)*;base64,([\s\S]+)$/i);
      if (!match) return null;
      mimeType = match[1];
      const buffer = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
      fileBlob = new Blob([buffer], { type: mimeType });
    } else if (normalized.startsWith("http://") || normalized.startsWith("https://")) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);
      try {
        const resp = await fetch(normalized, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (!resp.ok) return null;
        const arrBuf = await resp.arrayBuffer();
        mimeType = resp.headers.get("content-type") || "image/jpeg";
        fileBlob = new Blob([arrBuf], { type: mimeType });
      } catch {
        clearTimeout(timeoutId);
        return null;
      }
    }

    if (!fileBlob || fileBlob.size === 0) return null;
    const ext = mimeType.includes("png") ? "png" : mimeType.includes("webp") ? "webp" : "jpg";
    const formData = new FormData();
    formData.append("messaging_product", "whatsapp");
    formData.append("type", mimeType);
    formData.append("file", fileBlob, `property.${ext}`);

    const uploadRes = await fetch(`https://graph.facebook.com/v26.0/${phoneId}/media`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`
      },
      body: formData
    });
    if (!uploadRes.ok) return null;
    const uploadData: any = await uploadRes.json();
    return uploadData.id || null;
  } catch {
    return null;
  }
}

/**
 * Sends messages to Meta's WhatsApp Cloud API
 * Gracefully logs and returns payload if credentials are not configured yet.
 */
export async function sendWhatsAppMessage(
  payload: WhatsAppMessagePayload,
  config?: {
    accessToken?: string;
    phoneNumberId?: string;
    businessAccountId?: string;
    rawPhoto?: string | null;
  }
): Promise<{ success: boolean; data?: any; error?: string; simulated?: boolean }> {
  const token = config?.accessToken || process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneId = config?.phoneNumberId || process.env.WHATSAPP_PHONE_NUMBER_ID;

  // If credentials are NOT provided, return simulated success for testing mode
  if (!token || !phoneId) {
    return {
      success: true,
      simulated: true,
      data: {
        status: "simulated_local",
        message: "Meta credentials not set. Message constructed successfully.",
        payload
      }
    };
  }

  const endpoint = `https://graph.facebook.com/v26.0/${phoneId}/messages`;
  const sanitizedRecipient = payload.to ? `${String(payload.to).slice(0, 4)}***${String(payload.to).slice(-3)}` : "unknown";
  console.log(`[WhatsApp Outbound] Attempting Meta dispatch to recipient: ${sanitizedRecipient}, payload type: ${payload.type}`);

  let outboundPayload: WhatsAppMessagePayload = payload;
  if (payload.type === "image" && (config?.rawPhoto || payload.image?.link)) {
    const source = config?.rawPhoto || payload.image?.link || "";
    const mediaId = await uploadMediaUrlOrDataToMeta(source, token, phoneId);
    if (mediaId) {
      outboundPayload = {
        ...payload,
        image: {
          id: mediaId,
          caption: (payload.image?.caption || "").slice(0, 1024)
        }
      };
    } else if (payload.image?.caption && payload.image.caption.length > 1024) {
      outboundPayload = {
        ...payload,
        image: {
          ...payload.image,
          caption: payload.image.caption.slice(0, 1024)
        }
      };
    }
  }

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(outboundPayload)
    });

    const data: any = await response.json();

    if (!response.ok && outboundPayload.type === "image" && outboundPayload.image?.caption) {
      console.warn(`[WhatsApp Outbound Image Fallback] Retrying as text for ${sanitizedRecipient}: HTTP ${response.status}`);
      const fallbackPayload = createTextMessage(outboundPayload.to, outboundPayload.image.caption, true);
      const fallbackRes = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(fallbackPayload)
      });
      const fallbackData: any = await fallbackRes.json();
      if (fallbackRes.ok) {
        return { success: true, data: fallbackData };
      }
    }

    if (!response.ok) {
      const codePart = data.error?.code ? `(Meta Code ${data.error.code}) ` : "";
      const errorMsg = `${codePart}${data.error?.message || `HTTP ${response.status}: Failed to dispatch WhatsApp message`}`;
      console.error(`[WhatsApp Outbound Failed] Meta error for ${sanitizedRecipient}: ${errorMsg}`);
      return {
        success: false,
        error: errorMsg
      };
    }

    console.log(`[WhatsApp Outbound Accepted] Meta API accepted message for ${sanitizedRecipient}, ID: ${data.messages?.[0]?.id || "acknowledged"}`);
    return {
      success: true,
      data
    };
  } catch (err: any) {
    const networkMsg = err.message || "Network error dispatching Meta WhatsApp request";
    console.error(`[WhatsApp Outbound Error] Network failure for ${sanitizedRecipient}: ${networkMsg}`);
    return {
      success: false,
      error: networkMsg
    };
  }
}
