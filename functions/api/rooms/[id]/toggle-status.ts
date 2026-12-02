import {
  deactivateListingLifecycle,
  ensureListingLifecycleColumns,
  ownsListingRecord,
  reactivateListingLifecycle,
} from "../../../../shared/listingLifecycle";
import { resolveToggleStatusTarget } from "../../../../shared/listingStatus";
import {
  createD1SharedAdapter,
  getAuthenticatedLandlord,
  jsonError,
  jsonOk,
} from "../../../_lib/security";

export async function onRequestPost({
  request,
  env,
  params,
}: {
  request: Request;
  env: any;
  params: { id: string };
}) {
  try {
    const id = params.id;
    const dbAdapter = createD1SharedAdapter(env.DB);
    await ensureListingLifecycleColumns(dbAdapter);

    const listing: any = await env.DB.prepare(
      "SELECT * FROM listings WHERE id = ?"
    )
      .bind(id)
      .first();

    if (!listing) {
      return jsonError("Listing not found", 404);
    }

    let parsedBody: any = {};
    try {
      parsedBody = await request.clone().json();
    } catch (_) {}

    const requester = await getAuthenticatedLandlord(request, env, parsedBody?.token);
    if (!requester) {
      return jsonError(
        "Unauthorized: Valid landlord authentication token is required.",
        401
      );
    }
    if (!ownsListingRecord(listing, requester.id) && !requester.isAdmin) {
      return jsonError(
        "Forbidden: You do not have permission to modify this listing.",
        403
      );
    }

    const transition = resolveToggleStatusTarget({
      currentStatus: listing.verification_status,
      expiryDate: listing.expiry_date,
      remainingActiveMs: listing.remaining_active_ms,
      isAdmin: requester.isAdmin,
    });
    if (!transition.allowed || !transition.nextStatus) {
      return jsonError(
        transition.error || "Status transition not permitted.",
        transition.statusCode || 403
      );
    }

    if (transition.nextStatus === "Inactive") {
      const res = await deactivateListingLifecycle(dbAdapter, {
        listingId: id,
        requesterId: requester.id,
        isAdmin: requester.isAdmin,
        targetStatus: "Inactive",
      });
      if (!res.ok) return jsonError(res.error || "Failed to deactivate listing.", res.statusCode);
      return jsonOk({ success: true, status: res.status, lifecycle: res.lifecycle });
    }

    if (transition.nextStatus === "Active" && !requester.isAdmin) {
      const curLower = String(listing.verification_status || "").toLowerCase().trim();
      const confirmed =
        parsedBody?.confirmAvailability !== undefined || parsedBody?.confirm_availability !== undefined
          ? Boolean(parsedBody?.confirmAvailability ?? parsedBody?.confirm_availability)
          : curLower === "delisted";
      const res = await reactivateListingLifecycle(dbAdapter, {
        listingId: id,
        requesterId: requester.id,
        isAdmin: false,
        confirmAvailability: confirmed,
      });
      if (!res.ok) return jsonError(res.error || "Failed to reactivate listing.", res.statusCode);
      return jsonOk({ success: true, status: res.status, lifecycle: res.lifecycle });
    }

    await env.DB.prepare(
      "UPDATE listings SET verification_status = ? WHERE id = ?"
    )
      .bind(transition.nextStatus, id)
      .run();

    return jsonOk({ success: true, status: transition.nextStatus });
  } catch (error: any) {
    return jsonError(error?.message || "Failed to toggle listing status.", 500);
  }
}
