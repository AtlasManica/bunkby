/**
 * BunkBy Unified Search Correctness, Eligibility, Location Hierarchy & Rent-Cycle Helpers
 *
 * Pure TypeScript — runs identically in React SPA, Node.js Express (SQLite),
 * and Cloudflare Pages Functions (D1).
 */

import {
  CityDefinition,
  LOCATION_CITIES,
  SuburbDefinition,
  ZIMBABWE_PROVINCES,
  findCityBySlugOrName,
  findProvinceBySlugOrName,
  findSuburbInCity,
  isCatalogListingAvailable,
  matchesSuburbName,
  parseCatalogUtcTimestampMs,
  resolveListingLocation,
  toSlug,
} from "./locationCatalog";
import { MarketplaceCategoryKey, getListingCategoryKey, normalizeListingRow } from "./seoData";

export const RENT_CYCLE_NIGHTS_PER_MONTH = 30;
export const DEFAULT_WHATSAPP_SEARCH_PAGE_SIZE = 5;

export type NormalizedRentCycle = "month" | "night" | "semester" | "hour" | "unknown";

export interface UnifiedSearchFilters {
  category?: "all" | MarketplaceCategoryKey;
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
  cursorCreatedAt?: string;
  cursorId?: number;
  excludeIds?: number[];
}

export interface SearchExecutionOptions {
  pageSize?: number;
  nowMs?: number;
  allowCityFallbackOnEmptySuburb?: boolean;
}

export interface HardenedSearchResult {
  results: any[];
  totalMatching: number;
  nextCursor: {
    tier: number;
    created_at: string;
    id: number;
  } | null;
  hasMore: boolean;
  usedCityFallback: boolean;
  fallbackCityName?: string;
  normalizedFilters: UnifiedSearchFilters;
}

export function publicActiveListingSqlWhere(tableAlias: string = "listings"): string {
  const prefix = tableAlias ? `${tableAlias}.` : "";
  return `LOWER(COALESCE(NULLIF(TRIM(${prefix}verification_status), ''), 'Active')) IN ('active', 'verified')`;
}

export function parseUtcTimestampMs(value: unknown): number {
  return parseCatalogUtcTimestampMs(value);
}

export function isPublicListingEligible(listing: any, nowMs: number = Date.now()): boolean {
  return isCatalogListingAvailable(listing, nowMs);
}

function compareListingIdsDesc(a: any, b: any): number {
  const numA = Number(a?.id);
  const numB = Number(b?.id);
  if (Number.isFinite(numA) && Number.isFinite(numB) && numA !== numB) {
    return numB - numA;
  }
  return String(b?.id ?? "").localeCompare(String(a?.id ?? ""));
}

/**
 * Deterministic Newest-First comparator:
 * 1. Parses SQLite `YYYY-MM-DD HH:MM:SS` as UTC consistently across browsers & servers.
 * 2. Uses `id DESC` as a deterministic tie-breaker for equal timestamps.
 */
export function compareListingsNewest(a: any, b: any): number {
  const rawA = parseUtcTimestampMs(a?.createdAt ?? a?.created_at);
  const rawB = parseUtcTimestampMs(b?.createdAt ?? b?.created_at);
  const timeA = Number.isNaN(rawA) ? 0 : rawA;
  const timeB = Number.isNaN(rawB) ? 0 : rawB;
  if (timeB !== timeA) {
    return timeB - timeA;
  }
  return compareListingIdsDesc(a, b);
}

export function normalizeRentCycle(
  rawCycle: unknown,
  fallbackCategory?: string
): NormalizedRentCycle {
  const str = String(rawCycle ?? "").trim().toLowerCase();
  if (!str) {
    const cat = String(fallbackCategory || "").trim().toLowerCase();
    if (cat === "hospitality") return "night";
    if (cat === "student") return "semester";
    return "month";
  }
  if (str === "month" || str === "monthly" || str === "per month" || str === "mo" || str === "/month") {
    return "month";
  }
  if (
    str === "night" ||
    str === "nightly" ||
    str === "per night" ||
    str === "/night" ||
    str === "daily" ||
    str === "per day" ||
    str === "day"
  ) {
    return "night";
  }
  if (str === "semester" || str === "per semester" || str === "/semester" || str === "term" || str === "per term") {
    return "semester";
  }
  if (str === "hour" || str === "hourly" || str === "per hour" || str === "/hour" || str === "hr") {
    return "hour";
  }
  return "unknown";
}

/**
 * Explicit rent-cycle conversion.
 * - Month <-> Night uses explicit 30-night month standard (`RENT_CYCLE_NIGHTS_PER_MONTH = 30`).
 * - Unsupported/ambiguous conversions (e.g., Semester <-> Month, Hour <-> Month, unknown) return null.
 */
export function convertRentAmount(
  amount: number,
  fromCycle: NormalizedRentCycle,
  toCycle: NormalizedRentCycle
): number | null {
  if (!Number.isFinite(amount)) return null;
  if (fromCycle === "unknown" || toCycle === "unknown") return null;
  if (fromCycle === toCycle) return amount;
  if (fromCycle === "night" && toCycle === "month") {
    return amount * RENT_CYCLE_NIGHTS_PER_MONTH;
  }
  if (fromCycle === "month" && toCycle === "night") {
    return amount / RENT_CYCLE_NIGHTS_PER_MONTH;
  }
  return null;
}

export function resolveReferenceRentCycle(options?: {
  priceCycle?: NormalizedRentCycle;
  category?: string;
}): NormalizedRentCycle {
  if (options?.priceCycle && options.priceCycle !== "unknown") {
    return options.priceCycle;
  }
  const cat = String(options?.category || "").trim().toLowerCase();
  if (cat === "hospitality") return "night";
  if (cat === "student") return "semester";
  return "month";
}

export function getComparableListingPrice(
  listing: any,
  referenceCycle: NormalizedRentCycle = "month"
): number | null {
  const price = Number(listing?.price);
  if (!Number.isFinite(price) || price < 0) return null;
  const listingCycle = normalizeRentCycle(
    listing?.frequency ?? listing?.rent_cycle,
    listing?.category
  );
  return convertRentAmount(price, listingCycle, referenceCycle);
}

export function matchesCycleAwareBudget(
  listing: any,
  filter: {
    minPrice?: number;
    maxPrice?: number;
    priceCycle?: NormalizedRentCycle;
    category?: string;
  }
): boolean {
  const hasMin = filter.minPrice !== undefined && Number.isFinite(filter.minPrice);
  const hasMax = filter.maxPrice !== undefined && Number.isFinite(filter.maxPrice);
  if (!hasMin && !hasMax) return true;

  const targetCycle = resolveReferenceRentCycle({
    priceCycle: filter.priceCycle,
    category: filter.category,
  });
  const comparablePrice = getComparableListingPrice(listing, targetCycle);
  if (comparablePrice === null) {
    return false;
  }
  if (hasMin && comparablePrice < Number(filter.minPrice) - 1e-9) {
    return false;
  }
  if (hasMax && comparablePrice > Number(filter.maxPrice) + 1e-9) {
    return false;
  }
  return true;
}

const CYCLE_ORDER: Record<NormalizedRentCycle, number> = {
  month: 0,
  night: 1,
  semester: 2,
  hour: 3,
  unknown: 4,
};

/**
 * Rent-cycle-aware price comparator for Price Low-to-High & Price High-to-Low.
 * - Comparable listings (e.g. Month & Night converted at 30 nights/month) rank using normalized price.
 * - Unconvertible cycles (Semester, Hour, unknown when comparing against Month) never use invented
 *   conversions and are grouped cleanly after comparable listings.
 */
export function compareListingsByPrice(
  a: any,
  b: any,
  direction: "asc" | "desc",
  activeCategory: string = "all"
): number {
  const refCycle = resolveReferenceRentCycle({ category: activeCategory });
  const compA = getComparableListingPrice(a, refCycle);
  const compB = getComparableListingPrice(b, refCycle);

  if (compA !== null && compB !== null) {
    if (Math.abs(compA - compB) > 1e-9) {
      return direction === "asc" ? compA - compB : compB - compA;
    }
    return compareListingsNewest(a, b);
  }
  if (compA !== null && compB === null) return -1;
  if (compA === null && compB !== null) return 1;

  const cycleA = normalizeRentCycle(a?.frequency ?? a?.rent_cycle, a?.category);
  const cycleB = normalizeRentCycle(b?.frequency ?? b?.rent_cycle, b?.category);
  if (cycleA !== cycleB) {
    return CYCLE_ORDER[cycleA] - CYCLE_ORDER[cycleB];
  }

  const rawA = Number(a?.price || 0);
  const rawB = Number(b?.price || 0);
  if (rawA !== rawB) {
    return direction === "asc" ? rawA - rawB : rawB - rawA;
  }
  return compareListingsNewest(a, b);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeTokenText(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[,/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const PROPERTY_TYPE_ENTRIES: Array<{
  pattern: string;
  propertyType: string;
  category: MarketplaceCategoryKey;
}> = (
  [
    // Student
    { pattern: "single student room", propertyType: "Single Student Room", category: "student" },
    { pattern: "shared student room", propertyType: "Shared Student Room", category: "student" },
    { pattern: "student hostel", propertyType: "Student Hostel", category: "student" },
    { pattern: "student hostels", propertyType: "Student Hostel", category: "student" },
    { pattern: "boarding house", propertyType: "Boarding House", category: "student" },
    { pattern: "boarding houses", propertyType: "Boarding House", category: "student" },
    { pattern: "hostel", propertyType: "Student Hostel", category: "student" },
    { pattern: "hostels", propertyType: "Student Hostel", category: "student" },
    { pattern: "boarding", propertyType: "Boarding House", category: "student" },
    // Hospitality
    { pattern: "lodge / guesthouse", propertyType: "Lodge / Guesthouse", category: "hospitality" },
    { pattern: "boutique hotel", propertyType: "Boutique Hotel", category: "hospitality" },
    { pattern: "short-stay apartment", propertyType: "Short-Stay Apartment", category: "hospitality" },
    { pattern: "short stay apartment", propertyType: "Short-Stay Apartment", category: "hospitality" },
    { pattern: "bed and breakfast", propertyType: "Bed & Breakfast", category: "hospitality" },
    { pattern: "bed & breakfast", propertyType: "Bed & Breakfast", category: "hospitality" },
    { pattern: "b&b", propertyType: "Bed & Breakfast", category: "hospitality" },
    { pattern: "guesthouses", propertyType: "Guesthouse", category: "hospitality" },
    { pattern: "guest houses", propertyType: "Guesthouse", category: "hospitality" },
    { pattern: "guesthouse", propertyType: "Guesthouse", category: "hospitality" },
    { pattern: "guest house", propertyType: "Guesthouse", category: "hospitality" },
    { pattern: "lodges", propertyType: "Lodge", category: "hospitality" },
    { pattern: "lodge", propertyType: "Lodge", category: "hospitality" },
    { pattern: "hotels", propertyType: "Hotel", category: "hospitality" },
    { pattern: "hotel", propertyType: "Hotel", category: "hospitality" },
    // Commercial
    { pattern: "retail storefronts", propertyType: "Shop", category: "commercial" },
    { pattern: "retail storefront", propertyType: "Shop", category: "commercial" },
    { pattern: "retail shops", propertyType: "Shop", category: "commercial" },
    { pattern: "retail shop", propertyType: "Shop", category: "commercial" },
    { pattern: "storefronts", propertyType: "Shop", category: "commercial" },
    { pattern: "storefront", propertyType: "Shop", category: "commercial" },
    { pattern: "shops", propertyType: "Shop", category: "commercial" },
    { pattern: "shop", propertyType: "Shop", category: "commercial" },
    { pattern: "warehouses", propertyType: "Warehouse", category: "commercial" },
    { pattern: "warehouse", propertyType: "Warehouse", category: "commercial" },
    { pattern: "storage", propertyType: "Warehouse", category: "commercial" },
    { pattern: "market stalls", propertyType: "Table", category: "commercial" },
    { pattern: "market stall", propertyType: "Table", category: "commercial" },
    { pattern: "flea markets", propertyType: "Table", category: "commercial" },
    { pattern: "flea market", propertyType: "Table", category: "commercial" },
    { pattern: "stalls", propertyType: "Table", category: "commercial" },
    { pattern: "stall", propertyType: "Table", category: "commercial" },
    { pattern: "booths", propertyType: "Table", category: "commercial" },
    { pattern: "booth", propertyType: "Table", category: "commercial" },
    { pattern: "tables", propertyType: "Table", category: "commercial" },
    { pattern: "table", propertyType: "Table", category: "commercial" },
    { pattern: "office spaces", propertyType: "Commercial", category: "commercial" },
    { pattern: "office space", propertyType: "Commercial", category: "commercial" },
    { pattern: "office suites", propertyType: "Commercial", category: "commercial" },
    { pattern: "office suite", propertyType: "Commercial", category: "commercial" },
    { pattern: "offices", propertyType: "Commercial", category: "commercial" },
    { pattern: "office", propertyType: "Commercial", category: "commercial" },
    // Residential
    { pattern: "townhouse / cluster", propertyType: "Townhouse / Cluster", category: "residential" },
    { pattern: "townhouses", propertyType: "Townhouse / Cluster", category: "residential" },
    { pattern: "townhouse", propertyType: "Townhouse / Cluster", category: "residential" },
    { pattern: "clusters", propertyType: "Townhouse / Cluster", category: "residential" },
    { pattern: "cluster", propertyType: "Townhouse / Cluster", category: "residential" },
    { pattern: "apartments", propertyType: "Apartment / Flat", category: "residential" },
    { pattern: "apartment", propertyType: "Apartment / Flat", category: "residential" },
    { pattern: "flats", propertyType: "Apartment / Flat", category: "residential" },
    { pattern: "flat", propertyType: "Apartment / Flat", category: "residential" },
    { pattern: "bed-sitters", propertyType: "Bed-sitter", category: "residential" },
    { pattern: "bed-sitter", propertyType: "Bed-sitter", category: "residential" },
    { pattern: "bedsitters", propertyType: "Bed-sitter", category: "residential" },
    { pattern: "bedsitter", propertyType: "Bed-sitter", category: "residential" },
    { pattern: "cottages", propertyType: "Cottage", category: "residential" },
    { pattern: "cottage", propertyType: "Cottage", category: "residential" },
    { pattern: "single rooms", propertyType: "Single Room", category: "residential" },
    { pattern: "single room", propertyType: "Single Room", category: "residential" },
    { pattern: "1 bedroom", propertyType: "Single Room", category: "residential" },
    { pattern: "1 bed", propertyType: "Single Room", category: "residential" },
    { pattern: "2 bedrooms", propertyType: "2 rooms", category: "residential" },
    { pattern: "2 bedroom", propertyType: "2 rooms", category: "residential" },
    { pattern: "2 beds", propertyType: "2 rooms", category: "residential" },
    { pattern: "2 rooms", propertyType: "2 rooms", category: "residential" },
    { pattern: "2 room", propertyType: "2 rooms", category: "residential" },
    { pattern: "3 bedrooms", propertyType: "3 rooms", category: "residential" },
    { pattern: "3 bedroom", propertyType: "3 rooms", category: "residential" },
    { pattern: "3 beds", propertyType: "3 rooms", category: "residential" },
    { pattern: "3 rooms", propertyType: "3 rooms", category: "residential" },
    { pattern: "3 room", propertyType: "3 rooms", category: "residential" },
    { pattern: "full houses", propertyType: "Full house", category: "residential" },
    { pattern: "full house", propertyType: "Full house", category: "residential" },
    { pattern: "shared spaces", propertyType: "Shared Space", category: "residential" },
    { pattern: "shared space", propertyType: "Shared Space", category: "residential" },
    { pattern: "house sale", propertyType: "House Sale", category: "residential" },
  ] as Array<{ pattern: string; propertyType: string; category: MarketplaceCategoryKey }>
).sort((a, b) => b.pattern.length - a.pattern.length);

const AMENITY_PATTERNS: Array<{ pattern: string; canonical: string }> = [
  { pattern: "air conditioning", canonical: "Air Conditioning" },
  { pattern: "swimming pool", canonical: "Swimming Pool" },
  { pattern: "borehole water", canonical: "Borehole" },
  { pattern: "reliable water", canonical: "Reliable water" },
  { pattern: "solar backup", canonical: "Solar" },
  { pattern: "solar power", canonical: "Solar" },
  { pattern: "walled & gated", canonical: "Walled & Gated" },
  { pattern: "walled and gated", canonical: "Walled & Gated" },
  { pattern: "own bathroom", canonical: "Ensuite" },
  { pattern: "wi-fi", canonical: "Wifi" },
  { pattern: "wifi", canonical: "Wifi" },
  { pattern: "internet", canonical: "Wifi" },
  { pattern: "fiber", canonical: "Internet" },
  { pattern: "fibre", canonical: "Internet" },
  { pattern: "solar", canonical: "Solar" },
  { pattern: "borehole", canonical: "Borehole" },
  { pattern: "water", canonical: "water" },
  { pattern: "ensuite", canonical: "Ensuite" },
  { pattern: "en-suite", canonical: "Ensuite" },
  { pattern: "generator", canonical: "Generator" },
  { pattern: "pool", canonical: "Swimming Pool" },
  { pattern: "breakfast", canonical: "Breakfast" },
  { pattern: "parking", canonical: "Parking" },
  { pattern: "security", canonical: "Security" },
  { pattern: "walled", canonical: "Walled & Gated" },
  { pattern: "gated", canonical: "Gated" },
  { pattern: "dstv", canonical: "DSTV" },
  { pattern: "shuttle", canonical: "Shuttle" },
  { pattern: "wardrobe", canonical: "wardrobe" },
].sort((a, b) => b.pattern.length - a.pattern.length);

interface LocationTermEntry {
  term: string;
  kind: "suburb" | "city" | "province";
  cityDef?: CityDefinition;
  suburbDef?: SuburbDefinition;
  provinceSlug?: string;
}

const LOCATION_TERMS: LocationTermEntry[] = (() => {
  const entries: LocationTermEntry[] = [];
  const seen = new Set<string>();

  for (const city of LOCATION_CITIES) {
    for (const sub of city.suburbs) {
      const candidates = [sub.name, ...(sub.aliases || [])];
      for (const raw of candidates) {
        const term = normalizeTokenText(raw);
        if (!term || term.length < 3) continue;
        // Skip overly generic words like "suburbs", "industrial", "low density", "town" unless qualified
        if (["suburbs", "industrial", "low density", "sdr"].includes(term)) continue;
        const key = `suburb:${city.slug}:${sub.slug}:${term}`;
        if (!seen.has(key)) {
          seen.add(key);
          entries.push({ term, kind: "suburb", cityDef: city, suburbDef: sub });
        }
      }
    }
    const cityCandidates = [city.name, ...(city.aliases || [])];
    for (const raw of cityCandidates) {
      const term = normalizeTokenText(raw);
      if (!term || term.length < 3) continue;
      const key = `city:${city.slug}:${term}`;
      if (!seen.has(key)) {
        seen.add(key);
        entries.push({ term, kind: "city", cityDef: city });
      }
    }
  }

  for (const prov of ZIMBABWE_PROVINCES) {
    for (const raw of [prov.name, ...(prov.aliases || [])]) {
      const term = normalizeTokenText(raw);
      if (!term || term.length < 4) continue;
      const key = `province:${prov.slug}:${term}`;
      if (!seen.has(key)) {
        seen.add(key);
        entries.push({ term, kind: "province", provinceSlug: prov.slug });
      }
    }
  }

  return entries.sort((a, b) => b.term.length - a.term.length);
})();

function stripRegexOnce(text: string, regex: RegExp): { stripped: string; matched: RegExpMatchArray | null } {
  const match = text.match(regex);
  if (!match) return { stripped: text, matched: null };
  const stripped = text.replace(regex, " ").replace(/\s+/g, " ").trim();
  return { stripped, matched: match };
}

/**
 * Unified Natural-Language Search Parser
 * Extracts category, property type, city, suburb, rent-cycle-aware budget bounds,
 * amenities, and remaining location/keyword tokens consistently for Express & Cloudflare.
 */
export function parseNaturalLanguageSearchQuery(rawQuery: string): UnifiedSearchFilters {
  const clean = String(rawQuery || "").trim();
  const filters: UnifiedSearchFilters = {
    rawQuery: clean,
    category: "all",
    amenities: [],
    keywords: [],
  };

  if (!clean) {
    filters.cleanLocationQuery = "";
    return filters;
  }

  let working = clean
    .replace(/^(?:search|find|show|looking\s+for|i\s+want\s+a|i\s+need\s+a|need\s+a)\s+/i, "")
    .trim();

  // 1. Explicit Rent Cycle keywords
  const nightCycleRes = stripRegexOnce(working, /\b(?:per\s+night|a\s+night|nightly|per\s+day|daily)\b|\/\s*night\b/i);
  if (nightCycleRes.matched) {
    filters.priceCycle = "night";
    working = nightCycleRes.stripped;
  } else {
    const monthCycleRes = stripRegexOnce(working, /\b(?:per\s+month|a\s+month|monthly)\b|\/\s*month\b/i);
    if (monthCycleRes.matched) {
      filters.priceCycle = "month";
      working = monthCycleRes.stripped;
    } else {
      const semCycleRes = stripRegexOnce(working, /\b(?:per\s+semester|a\s+semester|semester|per\s+term)\b|\/\s*semester\b/i);
      if (semCycleRes.matched) {
        filters.priceCycle = "semester";
        working = semCycleRes.stripped;
      } else {
        const hrCycleRes = stripRegexOnce(working, /\b(?:per\s+hour|an?\s+hour|hourly)\b|\/\s*hour\b/i);
        if (hrCycleRes.matched) {
          filters.priceCycle = "hour";
          working = hrCycleRes.stripped;
        }
      }
    }
  }

  // 2. Budget & Price Constraints
  // Range: "between $100 and $250", "$100 - $250", "100 to 250"
  const rangeRes = stripRegexOnce(
    working,
    /(?:between\s+)?\$\s*(\d+)\s*(?:-|to|and)\s*\$?\s*(\d+)(?:\s*(?:usd|dollars?))?\b|\b(\d+)\s*(?:-|to)\s*\$?\s*(\d+)\s*(?:usd|dollars?)?/i
  );
  if (rangeRes.matched) {
    const a = parseInt(rangeRes.matched[1] || rangeRes.matched[3] || "0", 10);
    const b = parseInt(rangeRes.matched[2] || rangeRes.matched[4] || "0", 10);
    if (a > 0 && b > 0) {
      filters.minPrice = Math.min(a, b);
      filters.maxPrice = Math.max(a, b);
      working = rangeRes.stripped;
    }
  }

  // Around / About: "around $150", "about 200"
  if (filters.minPrice === undefined && filters.maxPrice === undefined) {
    const aroundRes = stripRegexOnce(
      working,
      /(?:around|about|approx(?:imately)?|~)\s*\$?\s*(\d+)(?:\s*(?:usd|dollars?))?/i
    );
    if (aroundRes.matched && aroundRes.matched[1]) {
      const target = parseInt(aroundRes.matched[1], 10);
      if (target > 0) {
        filters.minPrice = Math.max(0, Math.floor(target * 0.7));
        filters.maxPrice = Math.ceil(target * 1.3);
        working = aroundRes.stripped;
      }
    }
  }

  // Max price: "under $150", "below 200", "max 180", "<= 150"
  const underRes = stripRegexOnce(
    working,
    /(?:under|below|less\s+than|max(?:imum)?|up\s+to|budget(?:\s+of)?|<=?|=<)\s*\$?\s*(\d+)(?:\s*(?:usd|dollars?))?/i
  );
  if (underRes.matched && underRes.matched[1]) {
    filters.maxPrice = parseInt(underRes.matched[1], 10);
    working = underRes.stripped;
  }

  // Min price: "above $100", "from 150", "min 80", ">= 100"
  const aboveRes = stripRegexOnce(
    working,
    /(?:above|over|more\s+than|min(?:imum)?|at\s+least|from|>=?)\s*\$?\s*(\d+)(?:\s*(?:usd|dollars?))?/i
  );
  if (aboveRes.matched && aboveRes.matched[1]) {
    filters.minPrice = parseInt(aboveRes.matched[1], 10);
    working = aboveRes.stripped;
  }

  // Standalone "$120" or "120 usd"
  if (filters.maxPrice === undefined && filters.minPrice === undefined) {
    const standaloneRes = stripRegexOnce(
      working,
      /\$\s*(\d+)(?:\s*(?:usd|dollars?))?|\b(\d+)\s*(?:usd|dollars?)\b/i
    );
    const val = standaloneRes.matched?.[1] || standaloneRes.matched?.[2];
    if (val) {
      filters.maxPrice = parseInt(val, 10);
      working = standaloneRes.stripped;
    }
  }

  // 3. Property Types (Residential, Hospitality, Commercial, Student)
  for (const entry of PROPERTY_TYPE_ENTRIES) {
    const regex = new RegExp(`(?:^|\\b)${escapeRegex(entry.pattern)}(?:\\b|$)`, "i");
    if (regex.test(working)) {
      filters.propertyType = entry.propertyType;
      filters.category = entry.category;
      working = working.replace(new RegExp(`(?:^|\\b)${escapeRegex(entry.pattern)}(?:\\b|$)`, "gi"), " ").replace(/\s+/g, " ").trim();
      break;
    }
  }

  // 4. Category keywords if property type didn't already set a specific category
  if (filters.category === "all") {
    if (/\b(?:commercials?|commercial\s+(?:propert(?:y|ies)|spaces?))\b/i.test(working)) {
      filters.category = "commercial";
    } else if (/\b(?:students?|student\s+accommodation|campus)\b/i.test(working)) {
      filters.category = "student";
    } else if (/\b(?:hospitality|short\s*stays?|safari)\b/i.test(working)) {
      filters.category = "hospitality";
    } else if (/\b(?:residential|rooms?|rentals?|houses?)\b/i.test(working)) {
      filters.category = "residential";
    }
  }

  // Strip generic category/filler words
  working = working
    .replace(
      /\b(?:commercials?|commercial\s+(?:propert(?:y|ies)|spaces?)|student\s+accommodation|students?|hospitality|residential|rentals?|properties|property|places|listings|spaces?|accommodation|rooms?|houses?|all|available|across|zimbabwe|zim|anywhere|any|locations?|search|find|show|looking|for|in|at|near|around|with|me|pls|please|and|or|the|of|on|to|cheap|affordable|stays?)\b/gi,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();

  // 5. Amenities extraction
  const foundAmenities: string[] = [];
  for (const am of AMENITY_PATTERNS) {
    const regex = new RegExp(`(?:^|\\b)${escapeRegex(am.pattern)}(?:\\b|$)`, "i");
    if (regex.test(working)) {
      if (!foundAmenities.some((existing) => existing.toLowerCase() === am.canonical.toLowerCase())) {
        foundAmenities.push(am.canonical);
      }
      working = working
        .replace(new RegExp(`(?:^|\\b)${escapeRegex(am.pattern)}(?:\\b|$)`, "gi"), " ")
        .replace(/\s+/g, " ")
        .trim();
    }
  }
  filters.amenities = foundAmenities;

  // 6. Location extraction from nationwide catalogue (longest phrase first)
  let locWorking = normalizeTokenText(working);
  let matchedCity: CityDefinition | null = null;
  const matchedSuburbCandidates: Array<{ city: CityDefinition; suburb: SuburbDefinition }> = [];
  let matchedProvinceSlug = "";

  // First pass: detect explicit city names / aliases
  for (const termEntry of LOCATION_TERMS) {
    if (termEntry.kind !== "city" || !termEntry.cityDef) continue;
    const regex = new RegExp(`(?:^|\\b)${escapeRegex(termEntry.term)}(?:\\b|$)`, "i");
    if (regex.test(locWorking)) {
      matchedCity = termEntry.cityDef;
      locWorking = locWorking.replace(new RegExp(`(?:^|\\b)${escapeRegex(termEntry.term)}(?:\\b|$)`, "gi"), " ").replace(/\s+/g, " ").trim();
      break;
    }
  }

  // Second pass: detect suburb names / aliases (preferring city context if matchedCity exists)
  const remainingNorm = normalizeTokenText(working);
  for (const termEntry of LOCATION_TERMS) {
    if (termEntry.kind !== "suburb" || !termEntry.suburbDef || !termEntry.cityDef) continue;
    // Do not treat the city name itself (if identical) as a suburb when city was already matched
    if (matchedCity && normalizeTokenText(matchedCity.name) === termEntry.term) continue;
    const regex = new RegExp(`(?:^|\\b)${escapeRegex(termEntry.term)}(?:\\b|$)`, "i");
    if (regex.test(locWorking) || (!matchedCity && regex.test(remainingNorm))) {
      // Collect all cities that have this suburb so e.g. "Hillside" in "Hillside Bulawayo" resolves cleanly
      for (const c of LOCATION_CITIES) {
        const subInC = findSuburbInCity(c, termEntry.suburbDef.name);
        if (subInC) {
          matchedSuburbCandidates.push({ city: c, suburb: subInC });
        }
      }
      locWorking = locWorking
        .replace(new RegExp(`(?:^|\\b)${escapeRegex(termEntry.term)}(?:\\b|$)`, "gi"), " ")
        .replace(/\s+/g, " ")
        .trim();
      break;
    }
  }

  // Third pass: province
  if (!matchedCity && matchedSuburbCandidates.length === 0) {
    for (const termEntry of LOCATION_TERMS) {
      if (termEntry.kind !== "province" || !termEntry.provinceSlug) continue;
      const regex = new RegExp(`(?:^|\\b)${escapeRegex(termEntry.term)}(?:\\b|$)`, "i");
      if (regex.test(locWorking)) {
        matchedProvinceSlug = termEntry.provinceSlug;
        locWorking = locWorking
          .replace(new RegExp(`(?:^|\\b)${escapeRegex(termEntry.term)}(?:\\b|$)`, "gi"), " ")
          .replace(/\s+/g, " ")
          .trim();
        break;
      }
    }
  }

  if (matchedCity) {
    filters.city = matchedCity.name;
    filters.citySlug = matchedCity.slug;
  }

  if (matchedSuburbCandidates.length > 0) {
    const chosen =
      (matchedCity
        ? matchedSuburbCandidates.find((c) => c.city.slug === matchedCity!.slug)
        : undefined) || matchedSuburbCandidates[0];
    filters.suburb = chosen.suburb.name;
    filters.suburbSlug = chosen.suburb.slug;
    if (!matchedCity) {
      // Keep inferredParentCity strictly separate so suburb search never leaks parent city listings!
      filters.inferredParentCity = chosen.city.name;
    }
  }

  if (matchedProvinceSlug) {
    filters.provinceSlug = matchedProvinceSlug;
  }

  const leftoverTokens = locWorking
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  filters.keywords = leftoverTokens;

  filters.cleanLocationQuery = [filters.suburb, filters.city, ...leftoverTokens]
    .filter(Boolean)
    .join(" ")
    .trim();

  return filters;
}

export function matchesPropertyTypeFilter(
  listing: any,
  requestedType?: string
): boolean {
  const req = String(requestedType || "").trim();
  if (!req || req.toLowerCase() === "all") return true;

  const reqLower = req.toLowerCase();
  const actualRaw = String(listing?.propertyType ?? listing?.property_type ?? "").trim();
  const actualLower = actualRaw.toLowerCase();

  if (actualLower === reqLower) return true;

  if (reqLower === "commercial" || reqLower === "office") {
    return actualLower === "commercial" || actualLower === "office" || actualLower.includes("office");
  }
  if (reqLower === "table") {
    return actualLower === "table" || actualLower.includes("table") || actualLower.includes("stall");
  }
  if (reqLower === "shop") {
    return actualLower === "shop" || actualLower.includes("shop") || actualLower.includes("retail");
  }
  if (reqLower === "warehouse") {
    return actualLower === "warehouse" || actualLower.includes("warehouse") || actualLower.includes("storage");
  }
  if (reqLower === "guesthouse" || reqLower === "guest house") {
    return actualLower === "guesthouse" || actualLower === "guest house" || actualLower === "lodge / guesthouse";
  }
  if (reqLower === "lodge") {
    return actualLower === "lodge" || actualLower === "lodge / guesthouse";
  }
  if (reqLower === "lodge / guesthouse") {
    return actualLower === "lodge / guesthouse" || actualLower === "lodge" || actualLower === "guesthouse" || actualLower === "guest house";
  }
  if (reqLower === "hotel") {
    return actualLower === "hotel" || actualLower === "boutique hotel";
  }
  if (reqLower === "bed & breakfast") {
    return actualLower === "bed & breakfast" || actualLower.includes("breakfast") || actualLower === "b&b";
  }
  if (reqLower === "apartment / flat") {
    return actualLower === "apartment / flat" || actualLower === "apartment" || actualLower === "flat";
  }
  if (reqLower === "townhouse / cluster") {
    return actualLower === "townhouse / cluster" || actualLower === "townhouse" || actualLower === "cluster";
  }
  if (reqLower === "bed-sitter" || reqLower === "bedsitter") {
    return actualLower === "bed-sitter" || actualLower === "bedsitter";
  }
  if (reqLower === "2 rooms") {
    return actualLower === "2 rooms" || actualLower === "2 bedrooms" || actualLower === "2 bedroom";
  }
  if (reqLower === "3 rooms") {
    return actualLower === "3 rooms" || actualLower === "3 bedrooms" || actualLower === "3 bedroom";
  }
  if (reqLower === "full house") {
    return actualLower === "full house" || actualLower === "house";
  }
  return actualLower.includes(reqLower);
}

export function matchesAmenitiesFilter(
  listing: any,
  requiredAmenities?: string[]
): boolean {
  if (!requiredAmenities || requiredAmenities.length === 0) return true;
  const listArr: string[] = Array.isArray(listing?.amenities)
    ? listing.amenities.map((a: unknown) => String(a || "").toLowerCase())
    : typeof listing?.amenities === "string"
    ? (() => {
        try {
          const parsed = JSON.parse(listing.amenities || "[]");
          return Array.isArray(parsed) ? parsed.map((a: unknown) => String(a || "").toLowerCase()) : [listing.amenities.toLowerCase()];
        } catch {
          return [listing.amenities.toLowerCase()];
        }
      })()
    : [];
  const joined = listArr.join(" | ");
  const titleAndLandmark = `${String(listing?.title || "")} ${String(listing?.landmark || "")}`.toLowerCase();

  return requiredAmenities.every((req) => {
    const r = String(req || "").trim().toLowerCase();
    if (!r) return true;
    if (r === "wifi") {
      return joined.includes("wifi") || joined.includes("wi-fi") || joined.includes("internet") || joined.includes("fiber");
    }
    if (r === "water") {
      return joined.includes("water") || joined.includes("borehole");
    }
    if (r === "security") {
      return joined.includes("security") || joined.includes("walled") || joined.includes("gated") || joined.includes("guard");
    }
    return joined.includes(r) || titleAndLandmark.includes(r);
  });
}

function getAllMatchingSuburbDefinitions(suburbNameOrSlug: string): SuburbDefinition[] {
  const matches: SuburbDefinition[] = [];
  for (const city of LOCATION_CITIES) {
    const sub = findSuburbInCity(city, suburbNameOrSlug);
    if (sub) matches.push(sub);
  }
  return matches;
}

function doesListingMatchCityDef(listing: any, targetCity: CityDefinition, resolved: ReturnType<typeof resolveListingLocation>): { matched: boolean; tier: number } {
  if (resolved.city?.slug === targetCity.slug) {
    return { matched: true, tier: 1 };
  }
  const listingCityNorm = normalizeTokenText(listing?.city);
  const targetNames = [targetCity.name, ...(targetCity.aliases || [])].map(normalizeTokenText);
  if (listingCityNorm && targetNames.some((n) => listingCityNorm === n || toSlug(listingCityNorm) === targetCity.slug)) {
    return { matched: true, tier: 1 };
  }
  // If the listing explicitly resolves to a different city (e.g. Mutare CBD vs Harare CBD,
  // or Bulawayo Hillside vs Harare Hillside), do not cross-match it to targetCity via a shared suburb name.
  if (resolved.city && resolved.city.slug !== targetCity.slug) {
    return { matched: false, tier: 99 };
  }
  const listingSuburbNorm = normalizeTokenText(listing?.suburb);
  if (
    listingSuburbNorm &&
    targetCity.suburbs.some((sub) => matchesSuburbName(listingSuburbNorm, sub))
  ) {
    return { matched: true, tier: 1 };
  }
  const secondaryText = normalizeTokenText(
    `${listing?.title || ""} ${listing?.landmark || ""} ${listing?.business_name || listing?.businessName || ""}`
  );
  if (secondaryText && targetNames.some((n) => n.length >= 3 && new RegExp(`(?:^|\\b)${escapeRegex(n)}(?:\\b|$)`, "i").test(secondaryText))) {
    return { matched: true, tier: 2 };
  }
  return { matched: false, tier: 99 };
}

/**
 * Location matching with strict suburb priority & zero parent-city leak:
 * - Tier 1: Exact suburb/alias match (or exact city match when searching a city).
 * - Tier 2: Suburb/city/keyword mention in landmark/title/business_name.
 * - Never returns parent-city listings during a suburb search unless explicitly called
 *   in fallback mode when zero suburb matches exist.
 */
export function matchListingLocation(
  listing: any,
  filters: UnifiedSearchFilters,
  options?: { forceParentCityFallback?: boolean }
): { matched: boolean; tier: number } {
  const resolved = resolveListingLocation(listing);
  const rawCity = normalizeTokenText(listing?.city);
  const rawSuburb = normalizeTokenText(listing?.suburb);
  const rawLandmark = normalizeTokenText(listing?.landmark);
  const rawTitle = normalizeTokenText(listing?.title);
  const rawBiz = normalizeTokenText(listing?.business_name ?? listing?.businessName);

  // Forced parent-city fallback pass (used ONLY when suburb search produced 0 matches)
  if (options?.forceParentCityFallback && filters.suburb) {
    const parentName = filters.city || filters.inferredParentCity || "";
    const parentCity = parentName ? findCityBySlugOrName(parentName) : null;
    if (parentCity) {
      const cityMatch = doesListingMatchCityDef(listing, parentCity, resolved);
      if (cityMatch.matched) {
        return { matched: true, tier: 10 + cityMatch.tier };
      }
    }
    return { matched: false, tier: 99 };
  }

  let bestTier = 1;

  // 1. Suburb filter (takes priority — does NOT automatically return parent city listings)
  if (filters.suburb || filters.suburbSlug) {
    const suburbTarget = filters.suburb || filters.suburbSlug || "";
    const explicitCity = filters.city ? findCityBySlugOrName(filters.city) : null;

    // If user also specified city (e.g., "Hillside Bulawayo"), avoid conflicting cities when city is populated
    if (explicitCity && resolved.city && resolved.city.slug !== explicitCity.slug) {
      const cityMatch = doesListingMatchCityDef(listing, explicitCity, resolved);
      if (!cityMatch.matched) return { matched: false, tier: 99 };
    }

    const candidateSuburbs = explicitCity
      ? (() => {
          const s = findSuburbInCity(explicitCity, suburbTarget);
          return s ? [s] : [];
        })()
      : getAllMatchingSuburbDefinitions(suburbTarget);

    const aliasTerms = Array.from(
      new Set([
        normalizeTokenText(suburbTarget),
        ...candidateSuburbs.flatMap((s) => [s.name, ...(s.aliases || [])].map(normalizeTokenText)),
      ])
    ).filter(Boolean);

    const isExactCatalogSuburb =
      (resolved.suburb && candidateSuburbs.some((s) => s.slug === resolved.suburb!.slug)) ||
      candidateSuburbs.some((s) => matchesSuburbName(listing?.suburb || "", s));

    const isSuburbFieldMatch =
      isExactCatalogSuburb ||
      (rawSuburb &&
        aliasTerms.some(
          (term) =>
            rawSuburb === term ||
            toSlug(rawSuburb) === toSlug(term) ||
            new RegExp(`(?:^|\\b)${escapeRegex(term)}(?:\\b|$)`, "i").test(rawSuburb)
        ));

    if (isSuburbFieldMatch) {
      bestTier = Math.min(bestTier, 1);
    } else {
      const secondaryMatch = aliasTerms.some((term) => {
        const rx = new RegExp(`(?:^|\\b)${escapeRegex(term)}(?:\\b|$)`, "i");
        return rx.test(rawLandmark) || rx.test(rawTitle) || rx.test(rawBiz);
      });
      if (!secondaryMatch) {
        return { matched: false, tier: 99 };
      }
      // Do not match a title mention from an unrelated city if explicitCity wasn't specified but inferredParentCity is known
      if (!explicitCity && filters.inferredParentCity && resolved.city) {
        const parentDef = findCityBySlugOrName(filters.inferredParentCity);
        if (parentDef && resolved.city.slug !== parentDef.slug) {
          return { matched: false, tier: 99 };
        }
      }
      bestTier = 2;
    }
  } else if (filters.city || filters.citySlug) {
    // 2. City / Town / Tourism Destination filter (no suburb filter)
    const targetCity = findCityBySlugOrName(filters.city || filters.citySlug || "");
    if (targetCity) {
      const cityMatch = doesListingMatchCityDef(listing, targetCity, resolved);
      if (!cityMatch.matched) return { matched: false, tier: 99 };
      bestTier = cityMatch.tier;
    } else {
      const cityNeedle = normalizeTokenText(filters.city);
      if (rawCity.includes(cityNeedle) || rawSuburb.includes(cityNeedle)) {
        bestTier = 1;
      } else if (rawLandmark.includes(cityNeedle) || rawTitle.includes(cityNeedle)) {
        bestTier = 2;
      } else {
        return { matched: false, tier: 99 };
      }
    }
  } else if (filters.provinceSlug) {
    const targetProv = findProvinceBySlugOrName(filters.provinceSlug);
    if (!targetProv || resolved.provinceSlug !== targetProv.slug) {
      return { matched: false, tier: 99 };
    }
    bestTier = 1;
  }

  // 3. Leftover free-text keyword tokens (landmarks, unlisted areas like "CBD", business names)
  const keywords = (filters.keywords || []).map(normalizeTokenText).filter((k) => k.length >= 2);
  if (keywords.length > 0) {
    const primaryHaystack = `${rawSuburb} ${rawCity}`;
    const secondaryHaystack = `${rawLandmark} ${rawTitle} ${rawBiz}`;
    const fullHaystack = `${primaryHaystack} ${secondaryHaystack}`;

    for (const kw of keywords) {
      if (!fullHaystack.includes(kw)) {
        return { matched: false, tier: 99 };
      }
    }
    if (!filters.suburb && !filters.city && !filters.provinceSlug) {
      const allInPrimary = keywords.every((kw) => primaryHaystack.includes(kw));
      bestTier = allInPrimary ? 1 : 2;
    }
  }

  return { matched: true, tier: bestTier };
}

/**
 * Website Natural-Language Search Parity Helper
 * Respects the full output of parseNaturalLanguageSearchQuery:
 * category, propertyType, minPrice, maxPrice, priceCycle, amenities,
 * city/suburb/province (with zero parent-city bleed), and leftover keywords.
 */
export function matchesNaturalLanguageSearch(
  listing: any,
  rawQuery: string,
  preParsed?: UnifiedSearchFilters | null
): boolean {
  const trimmed = String(rawQuery || "").trim();
  if (!trimmed) return true;

  const parsed = preParsed ?? parseNaturalLanguageSearchQuery(trimmed);

  const hasCategory = Boolean(parsed.category && parsed.category !== "all");
  const hasPropertyType = Boolean(parsed.propertyType);
  const hasPriceBounds =
    (parsed.minPrice !== undefined && Number.isFinite(parsed.minPrice)) ||
    (parsed.maxPrice !== undefined && Number.isFinite(parsed.maxPrice));
  const hasPriceCycle = Boolean(parsed.priceCycle && parsed.priceCycle !== "unknown");
  const hasAmenities = Boolean(parsed.amenities && parsed.amenities.length > 0);
  const hasLocation = Boolean(parsed.suburb || parsed.city || parsed.provinceSlug);
  const keywords = (parsed.keywords || [])
    .map(normalizeTokenText)
    .filter((k) => k.length >= 2);
  const hasKeywords = keywords.length > 0;

  // 1. Category
  if (hasCategory && getListingCategoryKey(listing) !== parsed.category) {
    return false;
  }

  // 2. Property type
  if (hasPropertyType && !matchesPropertyTypeFilter(listing, parsed.propertyType)) {
    return false;
  }

  // 3. Budget & rent-cycle constraints
  if (hasPriceBounds) {
    if (
      !matchesCycleAwareBudget(listing, {
        minPrice: parsed.minPrice,
        maxPrice: parsed.maxPrice,
        priceCycle: parsed.priceCycle,
        category: hasCategory ? parsed.category : undefined,
      })
    ) {
      return false;
    }
  } else if (hasPriceCycle) {
    const listingCycle = normalizeRentCycle(
      listing?.frequency ?? listing?.rent_cycle,
      listing?.category
    );
    if (listingCycle !== parsed.priceCycle) {
      return false;
    }
  }

  // 4. Amenities
  if (hasAmenities && !matchesAmenitiesFilter(listing, parsed.amenities)) {
    return false;
  }

  // 5. Location hierarchy (strict suburb-first without parent-city bleed)
  if (hasLocation) {
    const locRes = matchListingLocation(listing, {
      city: parsed.city,
      citySlug: parsed.citySlug,
      suburb: parsed.suburb,
      suburbSlug: parsed.suburbSlug,
      inferredParentCity: parsed.inferredParentCity,
      provinceSlug: parsed.provinceSlug,
      keywords: [],
    });
    if (!locRes.matched) {
      return false;
    }
  }

  // 6. Leftover keywords (matches title, business name, location, landmark, landlord name, property type, amenities)
  const amenitiesText = Array.isArray(listing?.amenities)
    ? listing.amenities.join(" ")
    : String(listing?.amenities || "");
  const fullHaystack = normalizeTokenText(
    [
      listing?.title,
      listing?.business_name,
      listing?.businessName,
      listing?.city,
      listing?.suburb,
      listing?.landmark,
      listing?.landlordName,
      listing?.landlord_name,
      listing?.propertyType,
      listing?.property_type,
      amenitiesText,
    ].join(" ")
  );

  if (hasKeywords) {
    for (const kw of keywords) {
      if (!fullHaystack.includes(kw)) {
        return false;
      }
    }
    return true;
  }

  // If at least one structured filter matched above and there are no leftover keywords, it's a match
  if (hasCategory || hasPropertyType || hasPriceBounds || hasPriceCycle || hasAmenities || hasLocation) {
    return true;
  }

  // Generic browse-all phrases (e.g. "all", "all available", "zimbabwe", "properties", "accommodation")
  const normRaw = normalizeTokenText(trimmed);
  if (
    /^(?:all(?:\s+(?:available|properties|listings|locations|stays))?|zimbabwe|zim|properties|property|accommodation|available|anywhere|any)$/.test(
      normRaw
    )
  ) {
    return true;
  }

  // Fallback direct substring match for short/special queries (e.g. 1-char or punctuation)
  return fullHaystack.includes(normRaw);
}

const GENERIC_WHATSAPP_SEARCH_BROWSE_PATTERN =
  /\b(?:all\s+available|all\s+properties|all\s+listings|accommodation|properties|zimbabwe)\b/i;

const EXPLICIT_WHATSAPP_SEARCH_PREFIX_PATTERN =
  /^(?:search|find|show|looking\s+for|i\s+want\s+(?:a|an|to\s+find|to\s+rent)|i\s+need\s+(?:a|an)|need\s+(?:a|an))\b/i;

/**
 * Catalog & Parser-Backed WhatsApp Free-Text Search Intent Detector
 * Replaces hardcoded town/suburb arrays so Express and Cloudflare WhatsApp
 * detect any valid Zimbabwean city, town, suburb, destination, province,
 * alias (e.g. Hre, Byo, Vic Falls, Vumba, Ruwa, Norton, Khumalo),
 * property type, category, or budget without requiring a leading "search".
 */
export function detectWhatsAppSearchIntent(
  rawText: string,
  buttonPayload?: string
): boolean {
  if (buttonPayload) {
    if (
      buttonPayload.startsWith("PAGE_") ||
      buttonPayload.startsWith("SEARCH_") ||
      buttonPayload === "CMD_SEARCH" ||
      buttonPayload === "CMD_SEARCH_MENU"
    ) {
      return true;
    }
  }

  const trimmed = String(rawText || "").trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();

  if (
    lower === "search" ||
    EXPLICIT_WHATSAPP_SEARCH_PREFIX_PATTERN.test(trimmed) ||
    GENERIC_WHATSAPP_SEARCH_BROWSE_PATTERN.test(trimmed)
  ) {
    return true;
  }

  const parsed = parseNaturalLanguageSearchQuery(trimmed);

  // Any catalog-recognized Zimbabwean city, town, suburb, alias, or province
  if (parsed.city || parsed.suburb || parsed.provinceSlug) {
    return true;
  }

  // Any recognized property type or marketplace category
  if (parsed.propertyType || (parsed.category && parsed.category !== "all")) {
    return true;
  }

  // Any explicit budget/price constraint
  if (
    parsed.minPrice !== undefined ||
    parsed.maxPrice !== undefined ||
    /\$\s*\d+/.test(trimmed)
  ) {
    return true;
  }

  return false;
}

function isAfterCursor(
  item: { listing: any; tier: number },
  cursorTier: number,
  cursorCreatedAtMs: number,
  cursorId: number
): boolean {
  if (item.tier > cursorTier) return true;
  if (item.tier < cursorTier) return false;

  const itemTime = (() => {
    const ms = parseUtcTimestampMs(item.listing.createdAt ?? item.listing.created_at);
    return Number.isNaN(ms) ? 0 : ms;
  })();
  if (itemTime < cursorCreatedAtMs) return true;
  if (itemTime > cursorCreatedAtMs) return false;

  return Number(item.listing.id) < cursorId;
}

/**
 * Executes unified search, eligibility gating, rent-cycle budget check,
 * tiered suburb-prioritized location matching, UTC-safe deterministic sorting,
 * and duplicate-free / skip-free pagination.
 */
export function executeHardenedListingSearch(
  rawRows: any[],
  rawFilters: UnifiedSearchFilters,
  options: SearchExecutionOptions = {}
): HardenedSearchResult {
  const pageSize = Math.max(1, options.pageSize ?? DEFAULT_WHATSAPP_SEARCH_PAGE_SIZE);
  const nowMs = options.nowMs ?? Date.now();
  const normalizedFilters: UnifiedSearchFilters = {
    ...rawFilters,
    category: (rawFilters.category || "all").toLowerCase() as UnifiedSearchFilters["category"],
    amenities: rawFilters.amenities || [],
    keywords: rawFilters.keywords || [],
  };

  // Step 1: Normalize and apply strict mandatory eligibility gate (`Active`/`verified`, not expired)
  const eligibleListings = (rawRows || [])
    .map((row) => {
      const norm = normalizeListingRow(row);
      if (!norm) return null;
      return {
        ...row,
        ...norm,
        id: row?.id ?? norm.id,
        created_at: row?.created_at ?? norm.createdAt,
        createdAt: norm.createdAt ?? row?.created_at,
        landlord_name: row?.landlord_name ?? row?.landlordName ?? norm.landlordName,
      };
    })
    .filter((item) => item && isPublicListingEligible(item, nowMs));

  const runMatchPass = (forceParentCityFallback: boolean) => {
    const matched: Array<{ listing: any; tier: number }> = [];
    for (const listing of eligibleListings) {
      if (normalizedFilters.category && normalizedFilters.category !== "all") {
        if (getListingCategoryKey(listing) !== normalizedFilters.category) {
          continue;
        }
      }
      if (!matchesPropertyTypeFilter(listing, normalizedFilters.propertyType)) {
        continue;
      }
      if (
        !matchesCycleAwareBudget(listing, {
          minPrice: normalizedFilters.minPrice,
          maxPrice: normalizedFilters.maxPrice,
          priceCycle: normalizedFilters.priceCycle,
          category: normalizedFilters.category === "all" ? undefined : normalizedFilters.category,
        })
      ) {
        continue;
      }
      if (!matchesAmenitiesFilter(listing, normalizedFilters.amenities)) {
        continue;
      }
      const locRes = matchListingLocation(listing, normalizedFilters, {
        forceParentCityFallback,
      });
      if (!locRes.matched) continue;

      matched.push({ listing, tier: locRes.tier });
    }

    matched.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      return compareListingsNewest(a.listing, b.listing);
    });
    return matched;
  };

  let usedCityFallback = false;
  let fallbackCityName: string | undefined;
  let orderedMatches = runMatchPass(false);

  if (
    orderedMatches.length === 0 &&
    options.allowCityFallbackOnEmptySuburb &&
    normalizedFilters.suburb
  ) {
    const parentName = normalizedFilters.city || normalizedFilters.inferredParentCity;
    if (parentName) {
      const fallbackMatches = runMatchPass(true);
      if (fallbackMatches.length > 0) {
        orderedMatches = fallbackMatches;
        usedCityFallback = true;
        fallbackCityName = parentName;
      }
    }
  }

  const totalMatching = orderedMatches.length;
  if (totalMatching === 0) {
    return {
      results: [],
      totalMatching: 0,
      nextCursor: null,
      hasMore: false,
      usedCityFallback,
      fallbackCityName,
      normalizedFilters,
    };
  }

  const seenSet = new Set((normalizedFilters.excludeIds || []).map((id) => Number(id)));
  const useCursor = Boolean(
    normalizedFilters.cursorCreatedAt && normalizedFilters.cursorId !== undefined
  );
  const cursorTier = Number(normalizedFilters.cursorTier ?? 1);
  const cursorCreatedAtRaw = parseUtcTimestampMs(normalizedFilters.cursorCreatedAt);
  const cursorCreatedAtMs = Number.isNaN(cursorCreatedAtRaw) ? 0 : cursorCreatedAtRaw;
  const cursorId = Number(normalizedFilters.cursorId || 0);

  let remainingCandidates = orderedMatches.filter(
    (entry) => !seenSet.has(Number(entry.listing.id))
  );

  if (useCursor) {
    remainingCandidates = remainingCandidates.filter((entry) =>
      isAfterCursor(entry, cursorTier, cursorCreatedAtMs, cursorId)
    );
  } else if (normalizedFilters.offset && normalizedFilters.offset > 0 && seenSet.size === 0) {
    remainingCandidates = remainingCandidates.slice(normalizedFilters.offset);
  }

  const pageSlice = remainingCandidates.slice(0, pageSize);
  const results = pageSlice.map((entry) => entry.listing);
  const lastEntry = pageSlice.length > 0 ? pageSlice[pageSlice.length - 1] : null;
  const nextCursor = lastEntry
    ? {
        tier: lastEntry.tier,
        created_at: String(lastEntry.listing.created_at || lastEntry.listing.createdAt || ""),
        id: Number(lastEntry.listing.id),
      }
    : null;

  const hasMore = remainingCandidates.length > pageSlice.length;

  return {
    results,
    totalMatching,
    nextCursor,
    hasMore,
    usedCityFallback,
    fallbackCityName,
    normalizedFilters,
  };
}
