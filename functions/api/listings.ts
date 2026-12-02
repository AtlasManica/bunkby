import { createD1AnalyticsAdapter, getPublicListingViewCounts } from "../../shared/analytics";
import {
  compareListingsNewest,
  isPublicListingEligible,
  publicActiveListingSqlWhere,
} from "../../shared/listingSearch";
import {
  computeInitialListingLifecycle,
  ensureListingLifecycleColumns,
} from "../../shared/listingLifecycle";
import { resolveListingCategory } from "../../shared/listingStatus";
import { createD1SharedAdapter, getAuthenticatedLandlord, jsonError } from "../_lib/security";

export async function onRequestGet({ env }) {
  try {
    const { results } = await env.DB.prepare(`
      SELECT 
        listings.*, 
        landlords.full_name as landlordName,
        landlords.verification_status as landlordVerificationStatus
      FROM listings 
      LEFT JOIN landlords ON listings.landlord_id = landlords.id 
      WHERE ${publicActiveListingSqlWhere("listings")}
      ORDER BY listings.created_at DESC, listings.id DESC
    `).all();

    const eligibleRows = (results || []).filter((row: any) => isPublicListingEligible(row));

    const listingIds = eligibleRows
      .map((r: any) => Number(r.id))
      .filter((id: number) => Number.isInteger(id) && id > 0);
    const viewCounts = await getPublicListingViewCounts(createD1AnalyticsAdapter(env.DB), listingIds);

    const mappedListings = eligibleRows
      .map((row: any) => {
        const { reports_count: _privateReportsCount, ...publicRow } = row;
        return {
          ...publicRow,
          category: row.category || (
            ["Lodge / Guesthouse", "Hotel", "Lodge", "Guesthouse", "Bed & Breakfast"].includes(row.property_type)
              ? "hospitality"
              : ["Commercial", "Shop", "Warehouse", "Table"].includes(row.property_type)
              ? "commercial"
              : ["Student Hostel", "Boarding House", "Single Student Room", "Shared Student Room"].includes(row.property_type) || row.tenant_type === "Student"
              ? "student"
              : "residential"
          ),
          businessName: row.business_name || null,
          frequency: row.rent_cycle,
          propertyType: row.property_type,
          tenantType: row.tenant_type,
          amenities: typeof row.amenities === "string" ? JSON.parse(row.amenities || "[]") : (row.amenities || []),
          contactMethod: row.contact_method,
          phone: row.contact_phone,
          isVerifiedLandlord: Boolean(
            row.landlordVerificationStatus === "verified" ||
              row.landlordVerificationStatus === "approved"
          ),
          images: (() => {
            if (!row.image_url) return [];
            const str = String(row.image_url).trim();
            if (str.startsWith("[")) {
              try {
                const arr = JSON.parse(str);
                if (Array.isArray(arr)) return arr;
              } catch (_) {}
            }
            return [str];
          })(),
          status: row.verification_status,
          createdAt: row.created_at,
          leadsCount: row.leads_count,
          viewsCount: viewCounts[String(row.id)] || 0,
          isPremium: Boolean(row.is_premium),
          listingTier: row.listing_tier || (row.is_premium ? "paid" : "free"),
          expiryDate: row.expiry_date
        };
      })
      .sort(compareListingsNewest);

    return new Response(JSON.stringify({ listings: mappedListings }), { headers: { "Content-Type": "application/json" } });
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

const DISALLOWED_PLACEHOLDER_IMAGE_IDS = [
  "photo-1522771739844-6a9f6d5f14af",
  "photo-1586023492125-27b2c045efd7",
  "photo-1598928506311-c55ded91a20c",
  "photo-1505691938895-1758d7feb511",
  "photo-1560185007-cde436f6a4d0",
  "photo-1566073771259-6a8506099945",
  "photo-1497366216548-37526070297c",
];

function extractRealListingImages(rawImageUrl: unknown, rawImages: unknown): string[] {
  const collected: string[] = [];
  if (Array.isArray(rawImages)) {
    for (const item of rawImages) {
      if (typeof item === "string" && item.trim()) collected.push(item.trim());
    }
  }
  if (collected.length === 0 && typeof rawImageUrl === "string" && rawImageUrl.trim()) {
    const trimmed = rawImageUrl.trim();
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (typeof item === "string" && item.trim()) collected.push(item.trim());
          }
        }
      } catch (_) {}
    } else {
      collected.push(trimmed);
    }
  }
  return collected.filter(
    (img) =>
      (img.startsWith("data:image/") || img.startsWith("https://") || img.startsWith("http://") || img.startsWith("/")) &&
      !DISALLOWED_PLACEHOLDER_IMAGE_IDS.some((id) => img.includes(id))
  );
}

export async function onRequestPost({ request, env }) {
  try {
    let data: any;
    try {
      data = await request.json();
    } catch {
      return jsonError("Invalid JSON request body.", 400);
    }

    const requester = await getAuthenticatedLandlord(request, env, data?.token);
    if (!requester) {
      return jsonError(
        "Unauthorized: Valid landlord authentication token is required to publish a listing.",
        401
      );
    }

    const {
      title,
      suburb,
      price,
      image_url,
      images,
      landmark,
      city,
      deposit,
      property_type,
      tenant_type,
      rent_cycle,
      contact_method,
      contact_phone,
      amenities,
      category,
      business_name,
      businessName,
    } = data || {};

    const cleanTitle = String(title || "").trim();
    const cleanSuburb = String(suburb || "").trim();
    const numericPrice = Number(price);
    if (!cleanTitle || !cleanSuburb || !Number.isFinite(numericPrice) || numericPrice < 0) {
      return jsonError("Title, suburb, and a valid non-negative price are required.", 400);
    }

    const realImages = extractRealListingImages(image_url, images);
    if (realImages.length === 0) {
      return new Response(
        JSON.stringify({
          error: "At least one real property photo is required to publish a listing.",
          code: "IMAGE_REQUIRED",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
    const sanitizedImageUrl = realImages.length > 1 ? JSON.stringify(realImages) : realImages[0];

    const resolvedCategory = resolveListingCategory({
      category,
      propertyType: property_type,
      tenantType: tenant_type,
    });
    const resolvedBusinessName = business_name || businessName || null;

    // Server-controlled fields: never trust client-supplied landlord_id, verification_status,
    // is_premium, listing_tier, or expiry_date. Start the 30-day public listing clock now.
    await ensureListingLifecycleColumns(createD1SharedAdapter(env.DB));
    const initialLifecycle = computeInitialListingLifecycle();
    const ownerLandlordId = requester.id;
    const initialVerificationStatus = initialLifecycle.verificationStatus;
    const resolvedIsPremium = 0;
    const resolvedTier = "free";
    const resolvedExpiry = initialLifecycle.expiryDate;

    // Amenities stringified as checklist
    const amenitiesStr = typeof amenities === "string" ? amenities : JSON.stringify(amenities || []);

    // Dynamic column check to safely support both migrated and unmigrated D1 databases
    let cols = ["title", "suburb", "price", "landlord_id", "verification_status", "image_url", "landmark", "city", "deposit", "property_type", "tenant_type", "rent_cycle", "contact_method", "contact_phone", "amenities"];
    try {
      const tableInfo = await env.DB.prepare("PRAGMA table_info(listings)").all();
      const existingCols = (tableInfo?.results || []).map((c: any) => c.name);
      if (existingCols.includes("category")) cols.push("category");
      if (existingCols.includes("business_name")) cols.push("business_name");
      if (existingCols.includes("is_premium")) cols.push("is_premium");
      if (existingCols.includes("listing_tier")) cols.push("listing_tier");
      if (existingCols.includes("expiry_date")) cols.push("expiry_date");
      if (existingCols.includes("published_at")) cols.push("published_at");
      if (existingCols.includes("remaining_active_ms")) cols.push("remaining_active_ms");
    } catch (_) {}

    const valuesMap: Record<string, any> = {
      title: cleanTitle,
      suburb: cleanSuburb,
      price: numericPrice,
      landlord_id: ownerLandlordId,
      verification_status: initialVerificationStatus,
      image_url: sanitizedImageUrl,
      landmark: landmark || null,
      city: city || null,
      deposit: Number(deposit || 0),
      property_type: property_type || null,
      tenant_type: tenant_type || null,
      rent_cycle: rent_cycle || "Month",
      contact_method: contact_method || null,
      contact_phone: contact_phone || null,
      amenities: amenitiesStr,
      category: resolvedCategory,
      business_name: resolvedBusinessName,
      is_premium: resolvedIsPremium,
      listing_tier: resolvedTier,
      expiry_date: resolvedExpiry,
      published_at: initialLifecycle.publishedAt,
      remaining_active_ms: initialLifecycle.remainingActiveMs,
    };

    const targetCols = cols.filter((c) => valuesMap[c] !== undefined);
    const placeholders = targetCols.map(() => "?").join(", ");
    const bindValues = targetCols.map((c) => valuesMap[c]);

    const result = await env.DB.prepare(`
      INSERT INTO listings (${targetCols.join(", ")})
      VALUES (${placeholders})
    `).bind(...bindValues).run();

    return new Response(
      JSON.stringify({
        success: true,
        id: result.meta.last_row_id,
        landlord_id: ownerLandlordId,
        status: initialVerificationStatus,
        isPremium: false,
        listingTier: resolvedTier,
        publishedAt: initialLifecycle.publishedAt,
        expiryDate: resolvedExpiry,
        remainingActiveMs: initialLifecycle.remainingActiveMs,
        daysLeft: 30,
      }),
      { status: 201, headers: { "Content-Type": "application/json" } }
    );
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}
