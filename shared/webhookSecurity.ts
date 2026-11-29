/**
 * Meta WhatsApp Cloud API Webhook Signature Verification (X-Hub-Signature-256)
 * Uses Web Crypto API (crypto.subtle) so it runs identically in Cloudflare Pages Functions
 * (Workers runtime) and Node.js 22+ Express servers.
 */

const textEncoder = new TextEncoder();

function toUint8Array(rawBody: Uint8Array | ArrayBuffer | string): Uint8Array {
  if (rawBody instanceof Uint8Array) {
    return rawBody;
  }
  if (rawBody instanceof ArrayBuffer) {
    return new Uint8Array(rawBody);
  }
  return textEncoder.encode(String(rawBody ?? ""));
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function resolveMetaAppSecret(
  envLike?: Record<string, unknown> | null
): string | null {
  if (!envLike) return null;
  const candidate =
    typeof envLike.WHATSAPP_APP_SECRET === "string" && envLike.WHATSAPP_APP_SECRET.trim()
      ? envLike.WHATSAPP_APP_SECRET.trim()
      : typeof envLike.META_APP_SECRET === "string" && envLike.META_APP_SECRET.trim()
      ? envLike.META_APP_SECRET.trim()
      : "";
  return candidate || null;
}

export async function computeMetaWebhookSignature(
  rawBody: Uint8Array | ArrayBuffer | string,
  appSecret: string
): Promise<string> {
  const cleanSecret = String(appSecret || "").trim();
  if (!cleanSecret) {
    throw new Error("Meta App Secret is required to compute webhook signature.");
  }
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(cleanSecret) as unknown as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const bodyBytes = toUint8Array(rawBody);
  const macBuffer = await crypto.subtle.sign(
    "HMAC",
    key,
    bodyBytes as unknown as BufferSource
  );
  return `sha256=${bytesToHex(new Uint8Array(macBuffer))}`;
}

export async function verifyMetaWebhookSignature(
  rawBody: Uint8Array | ArrayBuffer | string,
  signatureHeader: string | null | undefined,
  appSecret: string | null | undefined
): Promise<boolean> {
  const cleanSecret = typeof appSecret === "string" ? appSecret.trim() : "";
  if (!cleanSecret || typeof signatureHeader !== "string") {
    return false;
  }

  const match = signatureHeader.trim().match(/^sha256=([0-9a-f]{64})$/i);
  if (!match) {
    return false;
  }

  const providedHex = match[1].toLowerCase();
  const expectedHeader = await computeMetaWebhookSignature(rawBody, cleanSecret);
  const expectedHex = expectedHeader.slice("sha256=".length);

  return constantTimeEqualHex(providedHex, expectedHex);
}
