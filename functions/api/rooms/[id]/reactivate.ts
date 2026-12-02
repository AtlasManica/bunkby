import { reactivateListingLifecycle } from "../../../../shared/listingLifecycle";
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

    const confirmAvailability = Boolean(
      body?.confirmAvailability ?? body?.confirm_availability ?? body?.confirmed
    );

    const result = await reactivateListingLifecycle(createD1SharedAdapter(env.DB), {
      listingId: params.id,
      requesterId: requester.id,
      isAdmin: requester.isAdmin,
      confirmAvailability,
    });

    if (!result.ok) {
      return jsonError(result.error || "Failed to reactivate listing.", result.statusCode);
    }

    return jsonOk({
      success: true,
      id: result.listingId,
      status: result.status,
      lifecycle: result.lifecycle,
    });
  } catch (error: any) {
    return jsonError(error?.message || "Failed to reactivate listing.", 500);
  }
}
