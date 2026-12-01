import { normalizeListingRow, isListingAvailable } from "../../../../shared/seoData";
import { createD1AnalyticsAdapter, getPublicListingViewCounts } from "../../../../shared/analytics";
import { isModerationLockedStatus, resolveListingCategory } from "../../../../shared/listingStatus";
import { getAuthenticatedLandlord, jsonError } from "../../../_lib/security";

export async function onRequestGet({ env, params }: { env: any; params: { id: string } }) {
  try {
    const id = String(params?.id || "").trim();
    const row = await env.DB.prepare(`
      SELECT
        listings.*,
        landlords.full_name as landlordName,
        landlords.verification_status as landlordVerificationStatus
      FROM listings
      LEFT JOIN landlords ON listings.landlord_id = landlords.id
      WHERE listings.id = ?
    `)
      .bind(id)
      .first();

    if (!row) {
      return new Response(JSON.stringify({ error: "Listing not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    const mapped = normalizeListingRow(row);
    const available = isListingAvailable(mapped);

    if (!available) {
      return new Response(
        JSON.stringify({
          available: false,
          listing: {
            id: mapped.id,
            title: mapped.title,
            city: mapped.city,
            suburb: mapped.suburb,
            propertyType: mapped.propertyType,
            category: mapped.category,
            status: mapped.status,
          },
        }),
        {
          status: 410,
          headers: { "Content-Type": "application/json" },
        }
      );
    }

    const numericId = Number(mapped.id);
    const viewCounts = Number.isInteger(numericId) && numericId > 0
      ? await getPublicListingViewCounts(createD1AnalyticsAdapter(env.DB), [numericId])
      : {};
    const viewsCount = viewCounts[String(mapped.id)] || 0;

    return new Response(JSON.stringify({ available: true, listing: { ...mapped, viewsCount } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (error: any) {
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}

export async function onRequestPut({ request, env, params }: { request: Request; env: any; params: any }) {
  try {
    const id = params.id;
    let body: any;
    try {
      body = await request.json();
    } catch {
      return jsonError("Invalid JSON request body.", 400);
    }

    const {
      title,
      suburb,
      price,
      image_url,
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
    } = body || {};

    // Server-side ownership / existence check
    const existingListing = await env.DB.prepare("SELECT * FROM listings WHERE id = ?").bind(id).first();
    if (!existingListing) {
      return jsonError("Listing not found", 404);
    }

    const requester = await getAuthenticatedLandlord(request, env, body?.token);
    if (!requester) {
      return jsonError("Unauthorized: Valid landlord authentication token is required.", 401);
    }
    const ownsListing =
      existingListing.landlord_id !== null &&
      existingListing.landlord_id !== undefined &&
      Number(requester.id) === Number(existingListing.landlord_id);
    if (!ownsListing && !requester.isAdmin) {
      return jsonError("Forbidden: You do not have permission to modify another landlord's listing.", 403);
    }

    if (!requester.isAdmin && isModerationLockedStatus(existingListing.verification_status)) {
      return jsonError(
        `Forbidden: This listing is currently ${String(existingListing.verification_status).toLowerCase()} by BunkBy moderation and cannot be modified without administrator review.`,
        403
      );
    }

    const resolvedTitle =
      title !== undefined ? String(title).trim() : String(existingListing.title || "").trim();
    const resolvedSuburb =
      suburb !== undefined ? String(suburb).trim() : String(existingListing.suburb || "").trim();
    const resolvedPrice =
      price !== undefined && price !== null && String(price).trim() !== ""
        ? Number(price)
        : Number(existingListing.price);

    if (!resolvedTitle || !resolvedSuburb) {
      return jsonError("Property title and suburb are required.", 400);
    }
    if (!Number.isFinite(resolvedPrice) || resolvedPrice < 0) {
      return jsonError("Please provide a valid non-negative price.", 400);
    }

    const resolvedCategory = resolveListingCategory({
      category,
      propertyType: property_type !== undefined ? property_type : existingListing.property_type,
      tenantType: tenant_type !== undefined ? tenant_type : existingListing.tenant_type,
      existingCategory: existingListing.category,
    });
    const resolvedBusinessName =
      business_name !== undefined || businessName !== undefined
        ? business_name || businessName || null
        : existingListing.business_name || null;
    const resolvedImageUrl =
      typeof image_url === "string" && image_url.trim().length > 0
        ? image_url.trim()
        : existingListing.image_url || null;

    // Stringify amenities if it's an array for SQLite text storage
    const amenitiesStr =
      amenities === undefined
        ? existingListing.amenities || "[]"
        : typeof amenities === "string"
          ? amenities
          : JSON.stringify(amenities || []);

    // Protected fields (verification_status, is_premium, listing_tier, expiry_date, landlord_id)
    // are intentionally excluded from ordinary editing so Expired/Rented/Delisted/Hidden/Removed
    // listings cannot be reactivated or promoted through PUT /api/rooms/:id.
    await env.DB.prepare(`
      UPDATE listings SET
        title = ?, suburb = ?, price = ?, image_url = ?, landmark = ?, city = ?, deposit = ?, property_type = ?, tenant_type = ?, rent_cycle = ?, contact_method = ?, contact_phone = ?, amenities = ?,
        category = ?, business_name = ?
      WHERE id = ?
    `).bind(
      resolvedTitle,
      resolvedSuburb,
      resolvedPrice,
      resolvedImageUrl,
      landmark !== undefined ? landmark || null : existingListing.landmark || null,
      city !== undefined ? city || null : existingListing.city || null,
      deposit !== undefined ? Number(deposit || 0) : Number(existingListing.deposit || 0),
      property_type !== undefined ? property_type || null : existingListing.property_type || null,
      tenant_type !== undefined ? tenant_type || null : existingListing.tenant_type || null,
      rent_cycle !== undefined ? rent_cycle || "Month" : existingListing.rent_cycle || "Month",
      contact_method !== undefined ? contact_method || null : existingListing.contact_method || null,
      contact_phone !== undefined ? contact_phone || null : existingListing.contact_phone || null,
      amenitiesStr,
      resolvedCategory,
      resolvedBusinessName,
      id
    ).run();

    return new Response(
      JSON.stringify({
        success: true,
        status: existingListing.verification_status,
        isPremium: Boolean(existingListing.is_premium),
        listingTier: existingListing.listing_tier || "free",
        expiryDate: existingListing.expiry_date || null,
      }),
      { headers: { "Content-Type": "application/json" } }
    );
  } catch (error: any) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

export async function onRequestDelete({ request, env, params }: { request: Request; env: any; params: any }) {
  try {
    const id = params.id;
    const existingListing = await env.DB.prepare("SELECT * FROM listings WHERE id = ?").bind(id).first();
    if (!existingListing) {
      return jsonError("Listing not found", 404);
    }

    const requester = await getAuthenticatedLandlord(request, env);
    if (!requester) {
      return jsonError("Unauthorized: Valid landlord authentication token is required.", 401);
    }
    const ownsListing =
      existingListing.landlord_id !== null &&
      existingListing.landlord_id !== undefined &&
      Number(requester.id) === Number(existingListing.landlord_id);
    if (!ownsListing && !requester.isAdmin) {
      return jsonError("Forbidden: You do not have permission to delete another landlord's listing.", 403);
    }

    if (!requester.isAdmin && isModerationLockedStatus(existingListing.verification_status)) {
      return jsonError(
        `Forbidden: This listing is currently ${String(existingListing.verification_status).toLowerCase()} by BunkBy moderation and cannot be deleted without administrator review.`,
        403
      );
    }

    let hasReportHistory = false;
    try {
      const reportRef = await env.DB.prepare("SELECT id FROM listing_reports WHERE listing_id = ? LIMIT 1").bind(id).first();
      const actionRef = await env.DB.prepare("SELECT id FROM listing_moderation_actions WHERE listing_id = ? LIMIT 1").bind(id).first();
      hasReportHistory = Boolean(reportRef || actionRef);
    } catch (_) {}

    if (hasReportHistory || requester.isAdmin) {
      const nextStatus = requester.isAdmin ? "Removed" : "Delisted";
      await env.DB.prepare("UPDATE listings SET verification_status = ? WHERE id = ?")
        .bind(nextStatus, id)
        .run();
      if (requester.isAdmin) {
        try {
          await env.DB.prepare(
            `INSERT INTO listing_moderation_actions (
               listing_id, report_id, admin_id, admin_name, action_type,
               previous_listing_status, new_listing_status, reason, notes
             ) VALUES (?, NULL, ?, ?, 'remove_listing', ?, 'Removed', 'Admin removal', 'Removed via listing endpoint (report history preserved)')`
          )
            .bind(id, requester.id, requester.name, existingListing.verification_status || "Active")
            .run();
        } catch (_) {}
      }
      return new Response(JSON.stringify({ success: true, preservedHistory: true, status: nextStatus }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    await env.DB.prepare("DELETE FROM listings WHERE id = ?").bind(id).run();
    return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } });
  } catch (error: any) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}
