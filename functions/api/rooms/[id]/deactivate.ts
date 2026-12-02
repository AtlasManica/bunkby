import { deactivateListingLifecycle } from "../../../../shared/listingLifecycle";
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

    const requester = await getAuthenticatedLandlord(request, env, body?.token);
    if (!requester) {
      return jsonError(
        "Unauthorized: Valid landlord authentication token is required.",
        401
      );
    }

    const rawReason = String(body?.targetStatus || body?.status || body?.reason || "")
      .trim()
      .toLowerCase();
    const targetStatus: "Inactive" | "Rented" | "Delisted" =
      rawReason === "rented"
        ? "Rented"
        : rawReason === "delisted"
        ? "Delisted"
        : "Inactive";

    const result = await deactivateListingLifecycle(createD1SharedAdapter(env.DB), {
      listingId: params.id,
      requesterId: requester.id,
      isAdmin: requester.isAdmin,
      targetStatus,
    });

    if (!result.ok) {
      return jsonError(result.error || "Failed to deactivate listing.", result.statusCode);
    }

    return jsonOk({
      success: true,
      id: result.listingId,
      status: result.status,
      lifecycle: result.lifecycle,
    });
  } catch (error: any) {
    return jsonError(error?.message || "Failed to deactivate listing.", 500);
  }
}
