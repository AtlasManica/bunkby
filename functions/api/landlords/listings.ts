import { createD1AnalyticsAdapter, getPublicListingViewCounts } from "../../../shared/analytics";
import { compareListingsNewest } from "../../../shared/listingSearch";
import {
  computeListingLifecycleSnapshot,
  ensureListingLifecycleColumns,
} from "../../../shared/listingLifecycle";
import { canonicalizeListingStatus, resolveListingCategory } from "../../../shared/listingStatus";
import {
  createD1SharedAdapter,
  getAuthenticatedLandlord,
  getLandlordPhoneIdCandidates,
  jsonError,
  jsonOk,
} from "../../_lib/security";

export async function onRequestGet({ request, env }: { request: Request; env: any }) {
  try {
    const requester = await getAuthenticatedLandlord(request, env);
    if (!requester) {
      return jsonError(
        "Unauthorized: Valid landlord authentication token is required.",
        401
      );
    }

    const dbAdapter = createD1SharedAdapter(env.DB);
    await ensureListingLifecycleColumns(dbAdapter);

    const candidates = Array.from(
      new Set([requester.id, ...getLandlordPhoneIdCandidates(String(requester.id))])
    );
    const placeholders = candidates.map(() => "?").join(", ");

    const { results } = await env.DB.prepare(
      `SELECT
         listings.*,
         landlords.full_name as landlordName,
         landlords.verification_status as landlordVerificationStatus
       FROM listings
       LEFT JOIN landlords ON listings.landlord_id = landlords.id
       WHERE listings.landlord_id IN (${placeholders})
       ORDER BY listings.created_at DESC, listings.id DESC`
    )
      .bind(...candidates)
      .all();

    const rows = results || [];
    const listingIds = rows
      .map((r: any) => Number(r.id))
      .filter((id: number) => Number.isInteger(id) && id > 0);
    const viewCounts = await getPublicListingViewCounts(
      createD1AnalyticsAdapter(env.DB),
      listingIds
    );
    const nowMs = Date.now();

    const listings = rows
      .map((row: any) => {
        const { reports_count: _privateReportsCount, ...safeRow } = row;
        const lifecycle = computeListingLifecycleSnapshot(row, nowMs);
        const canonicalStatus =
          canonicalizeListingStatus(row.verification_status, "Active") || "Active";
        return {
          ...safeRow,
          category: resolveListingCategory({
            category: row.category,
            propertyType: row.property_type,
            tenantType: row.tenant_type,
          }),
          businessName: row.business_name || null,
          frequency: row.rent_cycle,
          propertyType: row.property_type,
          tenantType: row.tenant_type,
          amenities:
            typeof row.amenities === "string"
              ? (() => {
                  try {
                    return JSON.parse(row.amenities || "[]");
                  } catch {
                    return [];
                  }
                })()
              : row.amenities || [],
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
          status: canonicalStatus,
          verification_status: canonicalStatus,
          createdAt: row.created_at,
          leadsCount: Number(row.leads_count || 0),
          viewsCount: viewCounts[String(row.id)] || 0,
          isPremium: Boolean(row.is_premium),
          listingTier: row.listing_tier || "free",
          expiryDate: lifecycle.expiryDate,
          publishedAt: lifecycle.publishedAt,
          pausedAt: lifecycle.pausedAt,
          lastReactivatedAt: lifecycle.lastReactivatedAt,
          lastRenewedAt: lifecycle.lastRenewedAt,
          expiredAt: lifecycle.expiredAt,
          remainingActiveMs: lifecycle.remainingActiveMs,
          daysLeft: lifecycle.daysLeft,
          elapsedDays: lifecycle.elapsedDays,
          isExpired: lifecycle.isExpired,
          isPaused: lifecycle.isPaused,
          isExpiringSoon: lifecycle.isExpiringSoon,
          renewalCount: lifecycle.renewalCount,
          renewalHistory: lifecycle.renewalHistory,
        };
      })
      .sort(compareListingsNewest);

    return jsonOk({ listings });
  } catch (error: any) {
    return jsonError(error?.message || "Failed to load landlord listings.", 500);
  }
}
