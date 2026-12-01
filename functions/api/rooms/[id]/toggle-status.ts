import {
  getAuthenticatedLandlord,
  jsonError,
  jsonOk,
} from "../../../_lib/security";
import { resolveToggleStatusTarget } from "../../../../shared/listingStatus";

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
    const listing: any = await env.DB.prepare(
      "SELECT id, landlord_id, verification_status, expiry_date FROM listings WHERE id = ?"
    )
      .bind(id)
      .first();

    if (!listing) {
      return jsonError("Listing not found", 404);
    }

    let bodyToken: unknown;
    try {
      const parsedBody: any = await request.clone().json();
      bodyToken = parsedBody?.token;
    } catch (_) {}

    const requester = await getAuthenticatedLandlord(request, env, bodyToken);
    if (!requester) {
      return jsonError(
        "Unauthorized: Valid landlord authentication token is required.",
        401
      );
    }
    const ownsListing =
      listing.landlord_id !== null &&
      listing.landlord_id !== undefined &&
      Number(requester.id) === Number(listing.landlord_id);
    if (!ownsListing && !requester.isAdmin) {
      return jsonError(
        "Forbidden: You do not have permission to modify this listing.",
        403
      );
    }

    const transition = resolveToggleStatusTarget({
      currentStatus: listing.verification_status,
      expiryDate: listing.expiry_date,
      isAdmin: requester.isAdmin,
    });
    if (!transition.allowed || !transition.nextStatus) {
      return jsonError(
        transition.error || "Status transition not permitted.",
        transition.statusCode || 403
      );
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
