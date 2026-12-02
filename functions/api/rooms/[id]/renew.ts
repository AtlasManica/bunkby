import { renewListingLifecycle } from "../../../../shared/listingLifecycle";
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
      body?.confirmAvailability ?? body?.confirm_availability
    );
    const confirmDetails = Boolean(
      body?.confirmDetails ?? body?.confirm_details
    );

    const updates: any = {};
    if (body?.title !== undefined) updates.title = body.title;
    if (body?.suburb !== undefined) updates.suburb = body.suburb;
    if (body?.city !== undefined) updates.city = body.city;
    if (body?.price !== undefined) updates.price = body.price;
    if (body?.deposit !== undefined) updates.deposit = body.deposit;
    if (body?.rent_cycle !== undefined || body?.frequency !== undefined) {
      updates.rent_cycle = body.rent_cycle ?? body.frequency;
    }
    if (body?.contact_phone !== undefined || body?.phone !== undefined) {
      updates.contact_phone = body.contact_phone ?? body.phone;
    }
    if (body?.landmark !== undefined) updates.landmark = body.landmark;
    if (body?.amenities !== undefined) updates.amenities = body.amenities;

    const result = await renewListingLifecycle(createD1SharedAdapter(env.DB), {
      listingId: params.id,
      requesterId: requester.id,
      isAdmin: requester.isAdmin,
      confirmAvailability,
      confirmDetails,
      updates: Object.keys(updates).length > 0 ? updates : undefined,
    });

    if (!result.ok) {
      return jsonError(result.error || "Failed to renew listing.", result.statusCode);
    }

    return jsonOk({
      success: true,
      id: result.listingId,
      status: result.status,
      lifecycle: result.lifecycle,
    });
  } catch (error: any) {
    return jsonError(error?.message || "Failed to renew listing.", 500);
  }
}
