import {
  createD1SharedAdapter,
  extractAuthToken,
  getAuthenticatedLandlord,
  jsonOk,
  revokeLandlordSessionByToken,
} from "../../_lib/security";

export async function onRequestPost({
  request,
  env,
}: {
  request: Request;
  env: any;
}) {
  try {
    const token = extractAuthToken(request);
    if (token && env?.DB) {
      await revokeLandlordSessionByToken(createD1SharedAdapter(env.DB), token);
    }
    const landlord = await getAuthenticatedLandlord(request, env);
    if (landlord && env?.DB) {
      await env.DB.prepare("UPDATE landlords SET auth_token = NULL WHERE id = ?")
        .bind(landlord.id)
        .run();
    }
  } catch (_) {}
  return jsonOk({ success: true, message: "Logged out successfully" });
}
