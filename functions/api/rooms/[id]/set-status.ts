import {
  deactivateListingLifecycle,
  ensureListingLifecycleColumns,
  ownsListingRecord,
  reactivateListingLifecycle,
} from "../../../../shared/listingLifecycle";
import { validateListingStatusTransition } from "../../../../shared/listingStatus";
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
    let body: any = {};
    try {
      body = await request.json();
    } catch (_) {}

    const status = body?.status;
    if (!status) {
      return jsonError("Missing status parameter", 400);
    }

    const dbAdapter = createD1SharedAdapter(env.DB);
    await ensureListingLifecycleColumns(dbAdapter);

    const existingListing: any = await env.DB.prepare("SELECT * FROM listings WHERE id = ?")
      .bind(params.id)
      .first();
    if (!existingListing) {
      return jsonError("Listing not found", 404);
    }

    const requester = await getAuthenticatedLandlord(request, env, body?.token);
    if (!requester) {
      return jsonError(
        "Unauthorized: Valid landlord authentication token is required.",
        401
      );
    }
    if (!ownsListingRecord(existingListing, requester.id) && !requester.isAdmin) {
      return jsonError(
        "Forbidden: You do not have permission to change this listing status.",
        403
      );
    }

    const transition = validateListingStatusTransition({
      currentStatus: existingListing.verification_status,
      nextStatus: status,
      expiryDate: existingListing.expiry_date,
      remainingActiveMs: existingListing.remaining_active_ms,
      isAdmin: requester.isAdmin,
    });
    if (!transition.allowed || !transition.normalizedNext) {
      return jsonError(
        transition.error || "Status transition not permitted.",
        transition.statusCode || 403
      );
    }

    if (
      transition.normalizedNext === "Inactive" ||
      transition.normalizedNext === "Rented" ||
      transition.normalizedNext === "Delisted"
    ) {
      const res = await deactivateListingLifecycle(dbAdapter, {
        listingId: params.id,
        requesterId: requester.id,
        isAdmin: requester.isAdmin,
        targetStatus: transition.normalizedNext,
      });
      if (!res.ok) return jsonError(res.error || "Failed to update status.", res.statusCode);
      return jsonOk({ success: true, status: res.status, lifecycle: res.lifecycle });
    }

    if (transition.normalizedNext === "Active" && !requester.isAdmin) {
      const res = await reactivateListingLifecycle(dbAdapter, {
        listingId: params.id,
        requesterId: requester.id,
        isAdmin: false,
        confirmAvailability: body?.confirmAvailability ?? body?.confirm_availability ?? true,
      });
      if (!res.ok) return jsonError(res.error || "Failed to reactivate listing.", res.statusCode);
      return jsonOk({ success: true, status: res.status, lifecycle: res.lifecycle });
    }

    await env.DB.prepare("UPDATE listings SET verification_status = ? WHERE id = ?")
      .bind(transition.normalizedNext, params.id)
      .run();

    return jsonOk({ success: true, status: transition.normalizedNext });
  } catch (error: any) {
    return jsonError(error?.message || "Failed to update listing status.", 500);
  }
}
