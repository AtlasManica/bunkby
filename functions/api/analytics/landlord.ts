import {
  createD1AnalyticsAdapter,
  getLandlordAnalytics,
  normalizeListingIdParam,
} from "../../../shared/analytics";
import { getAuthenticatedLandlord, jsonError, jsonOk } from "../../_lib/security";

export async function onRequestGet({
  request,
  env,
}: {
  request: Request;
  env: any;
}) {
  if (!env?.DB) {
    return jsonError("Database binding not configured.", 500);
  }

  try {
    const requester = await getAuthenticatedLandlord(request, env);
    if (!requester) {
      return jsonError(
        "Unauthorized: Please log in with your landlord account to view property analytics.",
        401
      );
    }

    const url = new URL(request.url);
    const rawListingId = url.searchParams.get("listingId");
    let filterListingId: number | null = null;
    if (rawListingId !== null && rawListingId.trim() !== "") {
      filterListingId = normalizeListingIdParam(rawListingId);
      if (!filterListingId) {
        return jsonError("Invalid listingId parameter.", 400);
      }
    }

    const adapter = createD1AnalyticsAdapter(env.DB);
    const analytics = await getLandlordAnalytics(adapter, {
      requesterId: requester.id,
      isAdmin: requester.isAdmin,
      filterListingId,
    });

    if (analytics.notFound) {
      return jsonError("Listing not found.", 404);
    }
    if (analytics.forbidden) {
      return jsonError(
        "Forbidden: You do not have permission to view analytics for another landlord's property.",
        403
      );
    }

    return jsonOk({
      timezone: analytics.timezone,
      harareDate: analytics.harareDate,
      summary: analytics.summary,
      properties: analytics.properties,
    });
  } catch (error: any) {
    return jsonError(error?.message || "Failed to load property analytics.", 500);
  }
}
