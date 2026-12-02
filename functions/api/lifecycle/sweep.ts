import { cleanupExpiredWhatsAppDispatches, createD1AnalyticsAdapter } from "../../../shared/analytics";
import { runListingLifecycleSweep } from "../../../shared/listingLifecycle";
import { constantTimeEqual } from "../../../shared/auth";
import {
  createD1SharedAdapter,
  getAuthenticatedLandlord,
  jsonError,
  jsonOk,
} from "../../_lib/security";

export async function onRequestPost({
  request,
  env,
}: {
  request: Request;
  env: any;
}) {
  try {
    const cronHeader = request.headers.get("x-cron-secret") || "";
    const cronSecret = String(env.CRON_SECRET || "").trim();
    const isCronAuthorized =
      Boolean(cronSecret) && Boolean(cronHeader) && constantTimeEqual(cronSecret, cronHeader);

    if (!isCronAuthorized) {
      const requester = await getAuthenticatedLandlord(request, env);
      if (!requester || !requester.isAdmin) {
        return jsonError(
          "Forbidden: Administrator or valid cron secret authorization required.",
          403
        );
      }
    }

    const dbAdapter = createD1SharedAdapter(env.DB);
    const analyticsDb = createD1AnalyticsAdapter(env.DB);

    const summary = await runListingLifecycleSweep(dbAdapter);

    const dispatchCleanup = await cleanupExpiredWhatsAppDispatches(analyticsDb);

    return jsonOk({
      success: true,
      lifecycleSweep: summary,
      dispatchCleanup,
    });
  } catch (error: any) {
    return jsonError(error?.message || "Lifecycle sweep failed.", 500);
  }
}
