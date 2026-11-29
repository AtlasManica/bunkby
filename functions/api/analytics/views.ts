import {
  createD1AnalyticsAdapter,
  getPublicListingViewCounts,
  normalizeListingIdParam,
} from "../../../shared/analytics";
import { jsonError, jsonOk } from "../../_lib/security";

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
    const url = new URL(request.url);
    const rawListingId = url.searchParams.get("listingId");
    const adapter = createD1AnalyticsAdapter(env.DB);

    if (rawListingId !== null && rawListingId.trim() !== "") {
      const id = normalizeListingIdParam(rawListingId);
      if (!id) {
        return jsonError("Invalid listingId parameter.", 400);
      }
      const counts = await getPublicListingViewCounts(adapter, [id]);
      return jsonOk({
        listingId: id,
        totalViews: counts[String(id)] || 0,
      });
    }

    const counts = await getPublicListingViewCounts(adapter);
    return jsonOk({ counts });
  } catch (error: any) {
    return jsonError(error?.message || "Failed to load public view counts.", 500);
  }
}
