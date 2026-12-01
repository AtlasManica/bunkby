import {
  createD1AnalyticsAdapter,
  recordPropertyEvent,
} from "../../../shared/analytics";
import { getAuthenticatedLandlord, jsonError, jsonOk } from "../../_lib/security";

export async function onRequestPost({
  request,
  env,
}: {
  request: Request;
  env: any;
}) {
  if (!env?.DB) {
    return jsonError("Database binding not configured.", 500);
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return jsonError("Invalid JSON request body.", 400);
  }

  try {
    // Exclude authenticated admin previews cleanly without storing PII
    let isAdminSession =
      request.headers.get("x-bunkby-admin-preview") === "1" ||
      Boolean(body?.isAdminPreview);

    if (!isAdminSession) {
      try {
        const requester = await getAuthenticatedLandlord(request, env);
        if (requester?.isAdmin) {
          isAdminSession = true;
        }
      } catch (_) {}
    }

    const userAgent = request.headers.get("user-agent");
    const referer = request.headers.get("referer");
    const acceptLang = request.headers.get("accept-language") || "";
    const fallbackEntropy = `${userAgent || "ua"}:${acceptLang}`;

    const adapter = createD1AnalyticsAdapter(env.DB);
    const result = await recordPropertyEvent(adapter, {
      listingId: body?.listingId ?? body?.listing_id,
      eventType: body?.eventType ?? body?.event_type,
      source: "website",
      visitorId: body?.visitorId ?? body?.visitor_id,
      fallbackEntropy,
      userAgent,
      referer,
      isAdminPreview: isAdminSession,
      isAutomated: Boolean(body?.isAutomated),
    });

    if (result.notFound) {
      return jsonError("Listing not found.", 404);
    }
    if (
      result.skippedReason === "invalid_listing_id" ||
      result.skippedReason === "invalid_event_type"
    ) {
      return jsonError("Valid listingId and supported eventType are required.", 400);
    }

    return jsonOk({
      success: true,
      recorded: result.recorded,
      deduplicated: Boolean(result.deduplicated),
      skippedReason: result.skippedReason || null,
    });
  } catch (error: any) {
    return jsonError(error?.message || "Failed to record analytics event.", 500);
  }
}
