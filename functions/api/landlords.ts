import {
  createD1SharedAdapter,
  createLandlordSession,
  ensureLandlordAuthColumns,
  findLandlordByPhone,
  getAuthenticatedLandlord,
  getLandlordPhoneIdCandidates,
  hashPinPbkdf2,
  jsonError,
  jsonOk,
  needsPinHashUpgrade,
  revokeAllLandlordSessions,
  verifyAndConsumeLandlordPinResetCode,
  verifyPinWebCrypto,
} from "../_lib/security";
import { normalizeCanonicalWhatsAppPhone } from "../../shared/auth";
import { linkWhatsAppContactToLandlord } from "../../shared/whatsappContacts";

function resolveLandlordRole(landlord: any): "Admin" | "Landlord" {
  return String(landlord?.verification_status || "").toLowerCase().trim() === "admin"
    ? "Admin"
    : "Landlord";
}

export async function onRequestGet({ env }: { env: any }) {
  try {
    const { results } = await env.DB.prepare(
      "SELECT id, full_name, verification_status FROM landlords"
    ).all();
    return jsonOk({ landlords: results || [] });
  } catch (error: any) {
    return jsonError(error?.message || "Failed to load landlords", 500);
  }
}

export async function onRequestPost({
  request,
  env,
}: {
  request: Request;
  env: any;
}) {
  try {
    await ensureLandlordAuthColumns(env.DB);
    const dbAdapter = createD1SharedAdapter(env.DB);
    const body: any = await request.json();
    const { action, name, phone, pin, newPin, resetCode } = body || {};

    if (!action || !phone) {
      return jsonError("Missing action or phone parameter.", 400);
    }

    const cleanName = String(name || "").trim();
    const canonicalPhone = normalizeCanonicalWhatsAppPhone(String(phone));
    const phoneId = Number(canonicalPhone || String(phone).replace(/\D/g, ""));
    if (!phoneId || phoneId < 1000000) {
      return jsonError("Please enter a valid phone number with digits.", 400);
    }

    if (action === "login") {
      const landlord: any = await findLandlordByPhone(env.DB, String(phone));

      if (!landlord) {
        return jsonError(
          "No account found with this phone number. Please Create an Account first.",
          404,
          { success: false, code: "ACCOUNT_NOT_FOUND" }
        );
      }

      const statusLower = String(landlord.verification_status || "").toLowerCase().trim();
      if (statusLower === "suspended" || statusLower === "banned" || statusLower === "removed") {
        return jsonError(
          "This landlord account has been suspended. Please contact BunkBy support.",
          403,
          { success: false, code: "ACCOUNT_SUSPENDED" }
        );
      }

      // Block claiming unpinned legacy accounts by phone number or name alone
      if (!landlord.account_pin || String(landlord.account_pin).trim() === "") {
        return jsonError(
          "This account does not have a Security PIN yet. For your security, please verify ownership via WhatsApp one-time reset code to set your PIN.",
          403,
          { success: false, code: "UNPINNED_OWNERSHIP_VERIFICATION_REQUIRED" }
        );
      }

      if (!pin || String(pin).trim().length < 4) {
        return jsonError(
          "A 4-digit Security PIN is required to access your landlord account.",
          401,
          { success: false, code: "PIN_REQUIRED" }
        );
      }

      const storedPin = String(landlord.account_pin);
      const valid = await verifyPinWebCrypto(String(pin), storedPin);
      if (!valid) {
        return jsonError(
          "Incorrect Security PIN. Please verify your PIN or use Account Recovery.",
          401,
          { success: false, code: "INVALID_PIN" }
        );
      }

      if (needsPinHashUpgrade(storedPin)) {
        const upgradedHash = await hashPinPbkdf2(String(pin));
        await env.DB.prepare("UPDATE landlords SET account_pin = ?, auth_token = NULL WHERE id = ?")
          .bind(upgradedHash, landlord.id)
          .run();
      } else {
        try {
          await env.DB.prepare("UPDATE landlords SET auth_token = NULL WHERE id = ?")
            .bind(landlord.id)
            .run();
        } catch (_) {}
      }

      const session = await createLandlordSession(dbAdapter, {
        landlordId: Number(landlord.id),
        sessionType: "web",
        whatsappPhone: canonicalPhone || null,
      });

      return jsonOk({
        success: true,
        token: session.rawToken,
        hasPin: true,
        sessionExpiresAt: session.expiresAt,
        landlord: {
          id: landlord.id,
          name: landlord.full_name,
          full_name: landlord.full_name,
          phone: String(landlord.id),
          isVerified:
            landlord.verification_status === "approved" ||
            landlord.verification_status === "verified",
          status: landlord.verification_status,
          verification_status: landlord.verification_status,
          role: resolveLandlordRole(landlord),
        },
      });
    }

    if (action === "signup") {
      if (!cleanName || cleanName.length < 2) {
        return jsonError("Your full name is required to create an account.", 400);
      }

      const existing = await findLandlordByPhone(env.DB, String(phone));
      if (existing) {
        return jsonError(
          "An account already exists with this phone number. Please Log In.",
          400,
          { success: false, code: "ALREADY_EXISTS" }
        );
      }

      const cleanPin = String(pin || "").trim();
      if (!/^\d{4,8}$/.test(cleanPin)) {
        return jsonError(
          "A 4 to 8 digit Security PIN is required to protect your account.",
          400,
          { success: false, code: "PIN_REQUIRED" }
        );
      }

      const hashedPin = await hashPinPbkdf2(cleanPin);

      await env.DB.prepare(
        "INSERT INTO landlords (id, full_name, account_pin, auth_token, verification_status) VALUES (?, ?, ?, NULL, 'pending')"
      )
        .bind(phoneId, cleanName, hashedPin)
        .run();

      try {
        await linkWhatsAppContactToLandlord(dbAdapter, canonicalPhone || String(phone), phoneId);
      } catch (_) {}

      const session = await createLandlordSession(dbAdapter, {
        landlordId: phoneId,
        sessionType: "web",
        whatsappPhone: canonicalPhone || null,
      });

      return jsonOk(
        {
          success: true,
          token: session.rawToken,
          hasPin: true,
          sessionExpiresAt: session.expiresAt,
          landlord: {
            id: phoneId,
            name: cleanName,
            full_name: cleanName,
            phone: String(phoneId),
            isVerified: false,
            status: "pending",
            verification_status: "pending",
            role: "Landlord",
          },
        },
        201
      );
    }

    if (action === "recover" || action === "reset_pin") {
      const landlord: any = await findLandlordByPhone(env.DB, String(phone));
      if (!landlord) {
        return jsonError("No landlord account found with this phone number.", 404, {
          success: false,
          code: "ACCOUNT_NOT_FOUND",
        });
      }

      const cleanNewPin = String(newPin || pin || "").trim();
      if (!/^\d{4,8}$/.test(cleanNewPin)) {
        return jsonError("New Security PIN must be 4 to 8 digits.", 400, {
          success: false,
          code: "INVALID_NEW_PIN",
        });
      }

      const verification = await verifyAndConsumeLandlordPinResetCode(
        env.DB,
        Number(landlord.id),
        String(resetCode || "")
      );
      if (!verification.ok) {
        return jsonError(
          verification.error || "Invalid or expired reset code.",
          verification.status || 400,
          {
            success: false,
            code: verification.code || "INVALID_RESET_CODE",
          }
        );
      }

      const hashedNewPin = await hashPinPbkdf2(cleanNewPin);
      await env.DB.prepare(
        "UPDATE landlords SET account_pin = ?, auth_token = NULL WHERE id = ?"
      )
        .bind(hashedNewPin, landlord.id)
        .run();

      // Invalidate ALL existing web & WhatsApp sessions on PIN reset
      await revokeAllLandlordSessions(dbAdapter, Number(landlord.id));

      const session = await createLandlordSession(dbAdapter, {
        landlordId: Number(landlord.id),
        sessionType: "web",
        whatsappPhone: canonicalPhone || null,
      });

      return jsonOk({
        success: true,
        message: "Security PIN updated successfully. Previous sessions were signed out and you are now logged in.",
        token: session.rawToken,
        hasPin: true,
        sessionExpiresAt: session.expiresAt,
        landlord: {
          id: landlord.id,
          name: landlord.full_name,
          full_name: landlord.full_name,
          phone: String(landlord.id),
          isVerified:
            landlord.verification_status === "approved" ||
            landlord.verification_status === "verified",
          status: landlord.verification_status,
          verification_status: landlord.verification_status,
          role: resolveLandlordRole(landlord),
        },
      });
    }

    if (action === "set_pin") {
      const requester = await getAuthenticatedLandlord(request, env, body?.token);
      const targetCandidates = getLandlordPhoneIdCandidates(String(phone));
      if (!requester || !targetCandidates.includes(requester.id)) {
        return jsonError("Authentication required to update PIN.", 401);
      }
      const cleanNewPin = String(pin || "").trim();
      if (!/^\d{4,8}$/.test(cleanNewPin)) {
        return jsonError("PIN must be 4 to 8 digits.", 400);
      }
      const hashed = await hashPinPbkdf2(cleanNewPin);
      await env.DB.prepare(
        "UPDATE landlords SET account_pin = ?, auth_token = NULL WHERE id = ?"
      )
        .bind(hashed, requester.id)
        .run();

      // Revoke all old sessions, then issue fresh web session for this caller
      await revokeAllLandlordSessions(dbAdapter, requester.id);
      const nextSession = await createLandlordSession(dbAdapter, {
        landlordId: requester.id,
        sessionType: "web",
        whatsappPhone: canonicalPhone || null,
      });

      return jsonOk({
        success: true,
        token: nextSession.rawToken,
        sessionExpiresAt: nextSession.expiresAt,
        message: "Security PIN updated and previous sessions signed out.",
      });
    }

    return jsonError("Invalid action", 400);
  } catch (error: any) {
    return jsonError(error?.message || "Authentication server error", 500);
  }
}
